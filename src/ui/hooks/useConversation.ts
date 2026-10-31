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
  return { models, levels, error, reload: () => setRevision((value) => value + 1) };
}
export function withCurrentModel(models: Array<Model>, model?: Model | null): Array<Model> {
  if (!model) return models;
  return models.some((item) => item.provider === model.provider && item.id === model.id)
    ? models
    : [model, ...models];
}
export function useConversation(id: string, onMetadata: (metadata: SessionRecord) => void) {
  const session = useSession(id);
  const view = session.snapshot?.view;
  const draft = useDraft(id, view);
  const catalog = useSessionModels(id, view);
  const action = useAction();
  useEffect(() => {
    if (session.snapshot?.metadata) onMetadata(session.snapshot.metadata);
  }, [session.snapshot?.metadata, onMetadata]);
  useEffect(() => {
    document.title = view?.title || session.snapshot?.metadata?.name || 'Pi Bot';
    return () => {
      document.title = 'Pi Bot';
    };
  }, [view?.title, session.snapshot?.metadata?.name]);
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
  const resume = () =>
    void action.run(async () => {
      await api.openSession(id);
      await session.refresh();
    });
  const stop = () =>
    void action.run(async () => {
      await api.stopSession(id);
      await session.refresh();
    });
  const abort = () =>
    void action.run(async () => {
      if (!view) return;
      await api.command(id, { type: 'abort' });
      draft.setDraft(restoreQueue(view, draft.current.current));
      await session.refresh();
    });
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
  const setThinking = (level: ThinkingLevel) =>
    void action.run(async () => {
      await api.command(id, { type: 'set_thinking_level', level });
      await session.refresh();
    });
  return {
    session,
    view,
    draft,
    catalog,
    action,
    send,
    resume,
    stop,
    abort,
    setModel,
    setThinking,
  };
}
