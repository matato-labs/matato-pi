import type { SessionLifecycle } from './lifecycle.js';

import type { SessionsRepository } from './types.js';

interface DeletionContext {
  repository: SessionsRepository;
  lifecycle: SessionLifecycle;

  /**
   * Record uncertain session state when deletion cannot safely finish.
   * @param id - The session ID.
   */
  interrupted(id: string): void;

  /**
   * Notify consumers after session deletion.
   */
  deleted(): void;
}

/**
 * Preflight deletion, stop the runtime, and remove session metadata with commit-time checks.
 * @param id - The session ID.
 * @param context - The repository, runtime lifecycle, and deletion callbacks.
 * @throws An error for a referenced or stopping session, failed shutdown, or failed deletion.
 */
export async function deleteSession(id: string, context: DeletionContext): Promise<void> {
  const { repository, lifecycle } = context;
  // Preflight rejects illegal deletes without aborting referenced work; SQL rechecks at commit.

  repository.assertDeletable(id);
  if (lifecycle.stopping.has(id)) throw new Error('Session is stopping');

  lifecycle.stopping.add(id);

  try {
    await lifecycle.stopRuntime(id);
    repository.delete(id);
    lifecycle.offlineFeedback.delete(id);
    context.deleted();
  } catch (error) {
    context.interrupted(id);
    throw error;
  } finally {
    lifecycle.stopping.delete(id);
  }
}
