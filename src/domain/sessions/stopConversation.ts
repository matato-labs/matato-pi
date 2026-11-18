import { archiveTranscript } from './rotation.ts';

import { unfinishedStatuses } from './turns.ts';

import type { SessionsService } from './service.ts';

/** Stop a conversation and optionally reset its transcript under the same admission barrier. */
export async function stopConversation(
  service: SessionsService,
  id: string,
  mode: 'stop' | 'reset',
): Promise<void> {
  service.required(id);
  if (service.stopping.has(id)) throw new Error('Session is stopping');

  service.stopping.add(id);

  try {
    try {
      await service.stopRuntime(id);
      cancelUnfinished(service, id);
      service.repo.update(id, { status: 'stopped' });
    } catch (error) {
      service.interruptSession(id);
      throw error;
    }

    try {
      if (mode === 'reset') resetTranscript(service, id);
    } finally {
      service.publish(id, { type: 'resync' });
      service.changed();
    }
  } finally {
    service.stopping.delete(id);
  }
}

function cancelUnfinished(service: SessionsService, id: string): void {
  for (const turn of service.repo.pendingTurns(id)) {
    if (!unfinishedStatuses.includes(turn.status)) continue;

    service.changeTurn(
      turn.id,
      { status: 'cancelled', error: 'Session stopped' },
      unfinishedStatuses,
    );
  }
}

function resetTranscript(service: SessionsService, id: string): void {
  const prior = service.required(id);

  // Leave the replacement uncreated so a retry has nothing to archive.
  if (prior.session_file) archiveTranscript(service.repo, prior, service.now(), null);
  service.offlineFeedback.delete(id);
  service.streaming.clearHints(id);
}
