import type { SessionsService } from './service.ts';

import type { SessionLifecycle } from './lifecycle.ts';

import type { Session, SessionsRepository } from './types.ts';

/** Fence every owned session until the caller commits deletion. */
export async function withAgentDeletion(
  service: SessionsService,
  agentId: number,
  operation: () => Promise<void>,
): Promise<void> {
  const owned = service.repo.list().filter((session) => session.agent_id === agentId);

  if (owned.some((session) => service.stopping.has(session.id)))
    throw new Error('Session is stopping');

  for (const session of owned) service.stopping.add(session.id);

  try {
    for (const session of owned) await service.stopRuntime(session.id);

    await operation();
  } catch (error) {
    for (const session of owned)
      if (service.repo.get(session.id)) service.interruptSession(session.id);

    throw error;
  } finally {
    releaseAgentSessions(service, owned);
  }
}

function releaseAgentSessions(service: SessionsService, owned: Array<Session>): void {
  for (const session of owned) {
    service.stopping.delete(session.id);
    if (!service.repo.get(session.id)) service.offlineFeedback.delete(session.id);
  }

  service.deleted();
}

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
