import type { ChannelsRepository } from './types.ts';

import type { Connection } from './connectionTypes.ts';

/**
 * Retires legacy target routes without deleting conversation history.
 * @param repository - Connection and binding storage.
 * @param connection - Connection being resumed.
 */
export function discardLegacyTarget(repository: ChannelsRepository, connection: Connection): void {
  repository.transaction(() => {
    const legacy = 'target_channel_id' in connection.config;

    for (const binding of repository.listBindings(connection.id))
      if (binding.state === 'active' && (legacy || binding.scope_key === 'target'))
        repository.updateBinding(binding.id, { state: 'retired' });
    if (!legacy && !connection.allowed_destination_ids.length) return;

    const { target_channel_id: ignoredTarget, ...config } = connection.config;

    void ignoredTarget;
    repository.updateConnection(connection.id, { config, allowed_destination_ids: [] });
  });
}
