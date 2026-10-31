import type { Binding, ChannelsRepository, Connection } from './types.js';

export function targetBinding(
  repository: ChannelsRepository,
  connection: Connection,
): Binding | undefined {
  const target = connection.config.target_channel_id;
  if (typeof target !== 'string') return undefined;
  return repository
    .listBindings(connection.id)
    .find(
      (binding) =>
        binding.state === 'active' &&
        binding.scope_key === 'target' &&
        binding.channel_key === target &&
        binding.thread_key === '',
    );
}
