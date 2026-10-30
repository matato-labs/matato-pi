import type { SessionLifecycle } from './lifecycle.js';
import type { SessionsRepository } from './types.js';

interface DeletionContext {
  repository: SessionsRepository;
  lifecycle: SessionLifecycle;
  interrupted(id: string): void;
  deleted(): void;
}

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
