import { useEffect, useMemo, useState } from 'react';

import type { SessionView, Snapshot } from '../apiTypes.ts';
import { displayDocumentPrompt } from '../../shared/attachments.ts';
import { sessionDisplayTextBytes } from '../../shared/sessionProtocol.ts';
import { activeStatus, displayMessageText, messageText } from '../components/transcript.tsx';

const inactiveRunStatuses = ['failed', 'stopped', 'interrupted'];

interface PendingTurn {
  message: string;
  baseline: Snapshot;
  followUp: boolean;
  recover: () => void;
  confirm?: () => void;
}

function matchesPrompt(echo: string, prompt: string, raw = echo): boolean {
  const text = echo.trim().replace(/\s+/g, ' ');
  const message = prompt.replace(/\s+/g, ' ');

  if (text === message) return true;

  // A capped echo can end up to three bytes early at a UTF-8 character boundary.
  const capped = new TextEncoder().encode(raw).length >= sessionDisplayTextBytes - 3;

  return capped && !!text && message.startsWith(text);
}

function confirmedTurn(snapshot: Snapshot, turn: PendingTurn): boolean {
  const end = turn.baseline.history?.end ?? turn.baseline.view.messages.length;
  const offset = Math.max(0, end - (snapshot.history?.start ?? 0));
  const echoed = snapshot.view.messages
    .slice(offset)
    .some(
      (message) =>
        message.role === 'user' &&
        matchesPrompt(displayMessageText(message), turn.message, messageText(message)),
    );

  if (echoed) return true;
  // After interruption, older queued work may start before we see the new queue entry.
  const resuming = turn.baseline.view.status === 'interrupted';
  if (!turn.followUp && !resuming && !inactiveRunStatuses.includes(snapshot.view.status))
    return false;

  const previous = new Set(turn.baseline.view.queued_turns?.map((entry) => entry.id));

  return !!snapshot.view.queued_turns?.some(
    (entry) =>
      !previous.has(entry.id) &&
      matchesPrompt(displayDocumentPrompt(entry.message), turn.message, entry.message),
  );
}

function failedTurn(snapshot: Snapshot, turn: PendingTurn): boolean {
  if (snapshot.sequence <= turn.baseline.sequence) return false;

  const { view } = snapshot;
  const baseline = turn.baseline.view;
  const newError =
    view.error !== baseline.error || view.editor_text?.id !== baseline.editor_text?.id;

  return (
    (!!view.error && newError) ||
    (view.status !== baseline.status && inactiveRunStatuses.includes(view.status))
  );
}

function pendingView(view: SessionView, turn: PendingTurn): SessionView {
  if (turn.followUp)
    return {
      ...view,
      queue: {
        steering: view.queue?.steering ?? [],
        followUp: [...(view.queue?.followUp ?? []), turn.message],
      },
    };

  const previous = new Set(turn.baseline.view.queued_turns?.map((entry) => entry.id));
  const queued = view.queued_turns ?? [];
  const index = queued.findIndex(
    (entry) =>
      !previous.has(entry.id) &&
      matchesPrompt(displayDocumentPrompt(entry.message), turn.message, entry.message),
  );
  const followUp = view.queue?.followUp ?? [];

  // A starting prompt is already in the transcript, not a second queued follow-up.
  const queueIndex = index < 0 ? -1 : followUp.length - queued.length + index;

  return {
    ...view,
    status: 'working',
    error: null,
    messages: [...view.messages, { role: 'user', content: turn.message }],
    queue: {
      steering: view.queue?.steering ?? [],
      followUp: followUp.filter((_, index) => index !== queueIndex),
    },
    queued_turns: queued.filter((_, queuedIndex) => queuedIndex !== index),
  };
}

/** Keep send feedback local until the live conversation confirms or rejects the turn. */
export function useOptimisticTurn(snapshot: Snapshot | null) {
  const [turn, setTurn] = useState<PendingTurn | null>(null);
  const confirmed = !!snapshot && !!turn && confirmedTurn(snapshot, turn);
  const failed = !!snapshot && !!turn && failedTurn(snapshot, turn);
  const pending = !!turn && !confirmed && !failed;
  const view = useMemo(
    () => (snapshot && turn && pending ? pendingView(snapshot.view, turn) : snapshot?.view),
    [snapshot, turn, pending],
  );

  useEffect(() => {
    if (!turn || pending) return;
    if (confirmed) turn.confirm?.();
    else if (failed) turn.recover();
    setTurn(null);
  }, [turn, pending, failed, confirmed]);

  return {
    view,
    pending,
    begin: (message: string, recover: () => void, confirm?: () => void) => {
      if (!snapshot) return;
      setTurn({
        message,
        baseline: snapshot,
        followUp: activeStatus(snapshot.view.status),
        recover,
        confirm,
      });
    },
    cancel: () => setTurn(null),
  };
}
