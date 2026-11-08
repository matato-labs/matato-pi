import { useEffect, useRef, useState } from 'react';

import { api } from '../api.ts';
import { type SessionRecord, type SessionView } from '../apiTypes.ts';

import { promptError, restoreQueue } from '../components/composer.tsx';

import { useAction } from '../components/common.tsx';

import { activeStatus } from '../components/transcript.tsx';

import { useSession } from './useSession.ts';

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

interface ConversationState {
  session: ReturnType<typeof useSession>;
  view: SessionView | undefined;
  draft: ReturnType<typeof useDraft>;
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

  /** Remove a queued message, optionally restoring it before the current draft. */
  const removeQueued = (turnId: string, edit: boolean) =>
    action.run(async () => {
      const turn = view?.queued_turns?.find((entry) => entry.id === turnId);

      if (!turn) return;

      await api.cancelQueued(id, turnId);

      if (edit) draft.setDraft([turn.message, draft.current.current].filter(Boolean).join('\n\n'));

      await session.refresh();
    });

  return { send, stop, abort, removeQueued };
}

/**
 * Coordinate live session state, persisted drafts, and guarded conversation actions.
 * @param id - Conversation ID; mount a new hook instance when it changes.
 * @param onMetadata - Receive refreshed conversation metadata.
 * @param readOnly - Prevent command discovery from starting an archived bot.
 * @returns Session state, draft controls, feedback, and run actions.
 */
export function useConversation(
  id: string,
  onMetadata: (metadata: SessionRecord) => void,
  readOnly = false,
) {
  const session = useSession(id);
  const view = session.snapshot?.view;
  const draft = useDraft(id, view);
  const action = useAction();
  const state = { session, view, draft, action };
  const needsCommands =
    !readOnly && !!view && draft.draft.startsWith('/') && !view.commands?.length;

  useEffect(() => {
    if (!needsCommands) return;

    void action.run(async () => {
      await api.openSession(id);
      await session.refresh();
    });
  }, [id, needsCommands]);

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
