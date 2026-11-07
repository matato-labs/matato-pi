import type { ChannelsRepository } from '../types.js';

/**
 * Scans admission until no further durable progress is observed.
 * @param ports - Repository, scheduling and current worker state.
 * @returns Resolves when current work is idle or stopped.
 */
export async function flushAdmission(ports: {
  repository: ChannelsRepository;
  tick: () => Promise<void>;
  stopped: () => boolean;
  jobs: () => Array<Promise<void>>;
}): Promise<void> {
  const progress = () =>
    JSON.stringify(
      ports.repository
        .listEvents()
        .map((event) => [event.id, event.state, event.turn_id, event.prepared_input]),
    );
  let idleScans = 0;

  while (!ports.stopped()) {
    const before = progress();

    await ports.tick();
    await Promise.all(ports.jobs());
    idleScans = before === progress() ? idleScans + 1 : 0;

    const pending = ports.repository.listEvents([
      'pending',
      'media_failed',
      'running',
      'uncertain',
    ]).length;

    if (idleScans >= Math.max(1, Math.ceil(pending / 4))) return;
  }
}
