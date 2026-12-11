import { randomUUID } from 'node:crypto';

import type { SessionsService } from './service.ts';

/** A new user prompt can resume a queue fenced by a previous worker, without replaying its turn. */
export async function submitWebPrompt(
  service: SessionsService,
  id: string,
  message: string,
  type: 'prompt' | 'follow_up' | 'steer',
): Promise<void> {
  await service.open(id);
  const runtime = service.runtimes.get(id);
  const source = `web:${randomUUID()}`;
  const orphan =
    type === 'prompt' &&
    runtime?.turnId === null &&
    ['settled', 'interrupted'].includes(runtime.view.status) &&
    service.repo.uncertainAdmission(id);

  if (!orphan) {
    service.submitTurn(id, source, 'web', { message });
    return;
  }

  // Do not release the reservation if the new prompt fails validation or persistence.
  const { queued, released } = service.repo.transaction(() => ({
    queued: service.enqueue(id, source, 'web', { message }),
    released: service.repo.changeTurn(
      orphan.id,
      { status: 'cancelled', error: orphan.error ?? 'Previous execution outcome unknown' },
      ['uncertain'],
    ),
  }));
  service.notifyTurn(released);
  service.notifyTurn(queued);
  service.requestDispatch(id);
}
