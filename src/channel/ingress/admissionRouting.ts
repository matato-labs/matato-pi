import type { ChannelEvent } from '../eventTypes.ts';

import type { ChannelsRepository } from '../types.ts';

/**
 * Detects disposable startup sessions for connections without an assigned agent.
 * @param repository - Connection and binding storage.
 * @param event - Event with a reserved admission session identity.
 * @returns Whether no binding owns the reserved session and it is disposable.
 */
export function orphanSession(repository: ChannelsRepository, event: ChannelEvent): boolean {
  if (repository.getConnection(event.connection_id)?.agent_id !== null) return false;

  return (
    event.admission_session_id !== null &&
    !repository.listBindings().some((binding) => binding.session_id === event.admission_session_id)
  );
}

/**
 * Compares routes by binding identity or their shared session identity.
 * @param repository - Binding storage for session lookup.
 * @param event - Reference event.
 * @param bindingId - Candidate binding identity, or null if unbound.
 * @returns Whether both routes belong to the same conversation.
 */
export function sameConversation(
  repository: ChannelsRepository,
  event: ChannelEvent,
  bindingId: number | null,
): boolean {
  if (bindingId === event.binding_id) return true;
  if (bindingId === null || event.binding_id === null) return false;

  const binding = repository.getBinding(bindingId);
  const connection = repository.getConnection(event.connection_id);

  if (connection?.agent_id != null && binding?.connection_id === connection.id) return true;

  const sessionId = repository.getBinding(event.binding_id)?.session_id;

  return !!sessionId && binding?.session_id === sessionId;
}
