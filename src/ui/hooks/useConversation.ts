import { useEffect, useRef, useState } from 'react';

import { api, type SessionRecord, type SessionView } from '../api.js';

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

function useMemoryPermission(id: string) {
  const [allowed, setAllowed] = useState(false);
  const current = useRef(false);
  const set = (value: boolean) => {
    current.current = value;
    setAllowed(value);
  };

  useEffect(() => set(false), [id]);

  return { allowed, current, set };
}

interface ConversationState {
  session: ReturnType<typeof useSession>;
  view: SessionView | undefined;
  draft: ReturnType<typeof useDraft>;
  action: ReturnType<typeof useAction>;
  memoryPermission: ReturnType<typeof useMemoryPermission>;
}

function runActions(
  id: string,
  { session, view, draft, action, memoryPermission }: ConversationState,
) {
  /**
   * Submit the current draft as a prompt or a queued follow-up.
   * @returns Nothing; action feedback records asynchronous failures.
   */
  const send = () => {
    const allowGlobalMemoryWrite = memoryPermission.current.current;
    memoryPermission.set(false);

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
      await api.command(id, {
        type,
        message,
        ...(allowGlobalMemoryWrite ? { allow_global_memory_write: true } : {}),
      });

      if (draft.current.current === original) draft.setDraft('');

      await session.refresh();
    });
  };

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
  const abort = () => {
    memoryPermission.set(false);
    void action.run(async () => {
      if (!view) return;

      await api.command(id, { type: 'abort' });
      draft.setDraft(restoreQueue(view, draft.current.current));
      await session.refresh();
    });
  };

  return { send, stop, abort };
}

/**
 * Coordinate live session state, persisted drafts, and guarded conversation actions.
 * @param id - Conversation ID; mount a new hook instance when it changes.
 * @param onMetadata - Receive refreshed conversation metadata.
 * @returns Session state, draft controls, feedback, and run actions.
 */
export function useConversation(id: string, onMetadata: (metadata: SessionRecord) => void) {
  const session = useSession(id);
  const view = session.snapshot?.view;
  const draft = useDraft(id, view);
  const action = useAction();
  const memoryPermission = useMemoryPermission(id);
  const state = { session, view, draft, action, memoryPermission };

  useEffect(() => {
    if (session.snapshot?.metadata) onMetadata(session.snapshot.metadata);
  }, [session.snapshot?.metadata, onMetadata]);

  useEffect(() => {
    document.title = view?.title || session.snapshot?.metadata?.name || 'Matato Pi';

    return () => {
      document.title = 'Matato Pi';
    };
  }, [view?.title, session.snapshot?.metadata?.name]);

  return { ...state, ...runActions(id, state) };
}
