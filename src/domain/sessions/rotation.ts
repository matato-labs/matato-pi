import { randomBytes, randomUUID } from 'node:crypto';

import { needsSessionRotation } from './tokenUsage.ts';

import type { SessionsService } from './service.ts';

import type { Session, SessionsRepository, TranscriptsPort, TurnInput } from './types.ts';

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

function replaceTranscript(
  service: SessionsService,
  transcripts: TranscriptsPort,
  prior: Session,
): void {
  const piId = randomUUID();
  const file = transcripts.create(randomBytes(9).toString('base64url'), piId);

  try {
    archiveTranscript(service.repo, prior, service.now(), { file, piId });
  } catch (error) {
    transcripts.removeCreated(file);
    throw error;
  }
}

/** Preserve the transcript by transferring its metadata to an archived session. */
export function archiveTranscript(
  repo: SessionsRepository,
  prior: Session,
  archivedAt: string,
  replacement: { file: string; piId: string } | null,
): void {
  const id = prior.id;

  repo.transaction(() => {
    const current = repo.get(id);

    if (!current || current.session_file !== prior.session_file)
      throw new Error('Session transcript changed');

    repo.update(id, {
      session_file: replacement?.file ?? null,
      pi_session_id: replacement?.piId ?? null,
      status: replacement ? 'idle' : 'stopped',
    });
    repo.insert({
      ...prior,
      id: randomBytes(9).toString('base64url'),
      source: 'history',
      status: 'stopped',
      pinned_at: null,
      archived_at: archivedAt,
    });

    if (!replacement && current.unread_turn_ids.length) repo.markRead(id, current.unread_turn_ids);
  });
}
