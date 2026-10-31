import { useEffect, useRef, useState } from 'react';

import {
  api,
  type Model,
  type SessionRecord,
  type SessionView,
  type ThinkingLevel,
} from '../api.js';

import { promptError, restoreQueue } from '../components/composer.js';

import { useAction } from '../components/common.js';

import { activeStatus } from '../components/transcript.js';

import { useSession } from './useSession.js';

function savedDraft(id: string): string {
  try {
    return localStorage.getItem(`pi-draft:${id}`) || '';
  } catch {
    return '';
  }
}

function useDraft(id: string, view?: SessionView) {
  const [draft, updateDraft] = useState(() => savedDraft(id));
  const current = useRef(draft);
  const hint = useRef<string | null>(null);

  /**
   * Update the current draft and save it when browser storage is available.
   * @param value - Replacement editor text.
   * @returns Nothing; storage failures preserve the in-memory draft.
   */
  const setDraft = (value: string) => {
    current.current = value;
    updateDraft(value);

    try {
      if (value) localStorage.setItem(`pi-draft:${id}`, value);
      else localStorage.removeItem(`pi-draft:${id}`);
    } catch {
      /* Keep the in-memory draft when browser storage is disabled. */
    }
  };

  useEffect(() => {
    if (!view?.editor_text || view.editor_text.id === hint.current) return;

    hint.current = view.editor_text.id;
    setDraft(view.editor_text.text);
  }, [view?.editor_text]);

  return { draft, current, setDraft };
}

function useSessionModels(id: string, view?: SessionView) {
  const [models, setModels] = useState<Array<Model>>([]);
  const [levels, setLevels] = useState<Array<ThinkingLevel>>([]);
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  const offline = !view || ['stopped', 'interrupted', 'failed', 'starting'].includes(view.status);

  useEffect(() => {
    if (offline) {
      setModels([]);
      setLevels([]);

      return;
    }

    let cancelled = false;

    setError('');
    api
      .models(id)
      .then((result) => {
        if (!cancelled) {
          setModels(result.models);
          setLevels(result.thinking_levels ?? []);
        }
      })
      .catch((error: Error) => {
        if (!cancelled) setError(error.message);
      });

    return () => {
      cancelled = true;
    };
  }, [id, offline, revision]);

  /**
   * Reload model choices and supported thinking levels.
   * @returns Nothing.
   */
  const reload = () => setRevision((value) => value + 1);

  return { models, levels, error, reload };
}

/**
 * Retain the selected model even when it is absent from the available catalog.
 * @param models - Available model choices.
 * @param model - Current session model, if known.
 * @returns The original choices or a new list prefixed with the current model.
 */
export function withCurrentModel(models: Array<Model>, model?: Model | null): Array<Model> {
  if (!model) return models;

  return models.some((item) => item.provider === model.provider && item.id === model.id)
    ? models
    : [model, ...models];
}

interface ConversationState {
  session: ReturnType<typeof useSession>;
  view: SessionView | undefined;
  draft: ReturnType<typeof useDraft>;
  catalog: ReturnType<typeof useSessionModels>;
  action: ReturnType<typeof useAction>;
}

function runActions(id: string, { session, view, draft, action }: ConversationState) {
  /**
   * Submit the current draft as a prompt or a queued follow-up.
   * @returns Nothing; action feedback records asynchronous failures.
   */
  const send = () => {
    const message = draft.current.current.trim();

    if (!message || !view) return;

    const validation = promptError(message);

    if (validation) {
      action.setError(validation);

      return;
    }

    const original = draft.current.current;

    void action.run(async () => {
      const type = activeStatus(view.status) ? 'follow_up' : 'prompt';
      await api.command(id, { type, message });

      if (draft.current.current === original) draft.setDraft('');

      await session.refresh();
    });
  };

  /**
   * Reopen Pi and refresh the session view.
   * @returns Nothing; action feedback records asynchronous failures.
   */
  const resume = () =>
    void action.run(async () => {
      await api.openSession(id);
      await session.refresh();
    });

  /**
   * Stop Pi and refresh the preserved conversation state.
   * @returns Nothing; action feedback records asynchronous failures.
   */
  const stop = () =>
    void action.run(async () => {
      await api.stopSession(id);
      await session.refresh();
    });

  /**
   * Abort the run and restore its queue before the current draft.
   * @returns Nothing; action feedback records asynchronous failures.
   */
  const abort = () =>
    void action.run(async () => {
      if (!view) return;

      await api.command(id, { type: 'abort' });
      draft.setDraft(restoreQueue(view, draft.current.current));
      await session.refresh();
    });

  return { send, resume, stop, abort };
}

function modelActions(id: string, { session, catalog, action }: ConversationState) {
  /**
   * Change the session model and reload supported thinking levels.
   * @param value - Provider and model ID separated by the first slash.
   * @returns Nothing; action feedback records validation or request failures.
   */
  const setModel = (value: string) =>
    void action.run(async () => {
      const separator = value.indexOf('/');

      if (separator < 1) throw new Error('Select a valid model.');

      await api.command(id, {
        type: 'set_model',
        provider: value.slice(0, separator),
        modelId: value.slice(separator + 1),
      });
      await session.refresh();
      catalog.reload();
    });

  /**
   * Set the thinking level and refresh session state.
   * @param level - Thinking level supported by the selected model.
   * @returns Nothing; action feedback records asynchronous failures.
   */
  const setThinking = (level: ThinkingLevel) =>
    void action.run(async () => {
      await api.command(id, { type: 'set_thinking_level', level });
      await session.refresh();
    });

  return { setModel, setThinking };
}

/**
 * Coordinate live session state, persisted drafts, and guarded conversation actions.
 * @param id - Conversation ID; mount a new hook instance when it changes.
 * @param onMetadata - Receive refreshed conversation metadata.
 * @returns Session state, draft controls, model catalog, feedback, and run actions.
 */
export function useConversation(id: string, onMetadata: (metadata: SessionRecord) => void) {
  const session = useSession(id);
  const view = session.snapshot?.view;
  const draft = useDraft(id, view);
  const catalog = useSessionModels(id, view);
  const action = useAction();
  const state = { session, view, draft, catalog, action };

  useEffect(() => {
    if (session.snapshot?.metadata) onMetadata(session.snapshot.metadata);
  }, [session.snapshot?.metadata, onMetadata]);

  useEffect(() => {
    document.title = view?.title || session.snapshot?.metadata?.name || 'Pi Bot';

    return () => {
      document.title = 'Pi Bot';
    };
  }, [view?.title, session.snapshot?.metadata?.name]);

  return { ...state, ...runActions(id, state), ...modelActions(id, state) };
}
