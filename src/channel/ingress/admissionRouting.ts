import type { ChannelEvent, ChannelsRepository } from '../types.js';

export function orphanSession(repository: ChannelsRepository, event: ChannelEvent): boolean {
  if (repository.getConnection(event.connection_id)?.agent_id !== null) return false;
  return (
    event.admission_session_id !== null &&
    !repository.listBindings().some((binding) => binding.session_id === event.admission_session_id)
  );
}

export function sameConversation(
  repository: ChannelsRepository,
  event: ChannelEvent,
  bindingId: number | null,
): boolean {
  if (bindingId === event.binding_id) return true;
  if (bindingId === null || event.binding_id === null) return false;
  const sessionId = repository.getBinding(event.binding_id)?.session_id;
  return !!sessionId && repository.getBinding(bindingId)?.session_id === sessionId;
}
