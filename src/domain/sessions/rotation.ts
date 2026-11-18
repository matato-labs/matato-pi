import { randomBytes, randomUUID } from 'node:crypto';

import { needsSessionRotation } from './tokenUsage.ts';

import type { SessionsService } from './service.ts';

import type { Session, TranscriptsPort, TurnInput } from './types.ts';

/** Replace only the Pi session so bot routes and queued turn identities remain stable. */
export async function rotateSession(
  service: SessionsService,
  transcripts: TranscriptsPort,
  id: string,
  input: TurnInput,
): Promise<void> {
  const runtime = service.runtimes.get(id);

  if (runtime?.turnId !== null) return;
  if (!['settled', 'interrupted'].includes(runtime.view.status)) return;
  if (!needsSessionRotation(runtime.view, input.message, input.images)) return;

  const prior = service.required(id);

  if (['history', 'automation'].includes(prior.source) || !prior.session_file) return;

  await service.stopRuntime(id);
  service.assertOpen();
  service.profileFor(service.required(id));

  if (service.stopping.has(id) || service.abortBarriers.has(id)) return;

  replaceTranscript(service, transcripts, prior);
  service.changed();
  await service.open(id);
}

/** Replace the standing transcript without opening or reading it. */
export async function resetForAgent(
  service: SessionsService,
  transcripts: TranscriptsPort,
  agentId: number,
): Promise<void> {
  service.assertOpen();

  const session = service.repo.forAgent(agentId);

  if (!session) throw new Error('Session not found');
  service.profileFor(session);

  await service.stop(session.id, () => {
    const prior = service.required(session.id);

    if (prior.session_file) replaceTranscript(service, transcripts, prior);
    service.offlineFeedback.delete(session.id);
  });
}

function replaceTranscript(
  service: SessionsService,
  transcripts: TranscriptsPort,
  prior: Session,
): void {
  const id = prior.id;
  const historyId = randomBytes(9).toString('base64url');
  const piId = randomUUID();
  const file = transcripts.create(historyId, piId);

  try {
    service.repo.transaction(() => {
      if (service.required(id).session_file !== prior.session_file)
        throw new Error('Session changed during rotation');

      service.repo.update(id, { session_file: file, pi_session_id: piId, status: 'idle' });
      service.repo.insert({
        ...prior,
        id: historyId,
        source: 'history',
        status: 'stopped',
        pinned_at: null,
        archived_at: service.now(),
      });
    });
  } catch (error) {
    transcripts.removeCreated(file);
    throw error;
  }
}
