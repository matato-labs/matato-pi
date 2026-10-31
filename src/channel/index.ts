import { createChannelApi } from './channelApi.js';

import { createConnections } from './connections.js';

import { ChannelAuthority } from './authority.js';

import { ChannelIngress } from './ingress.js';

import { ChannelMessaging } from './messaging.js';

import { ChannelRuntime } from './runtime.js';

import type { ChannelsDependencies, Connection, ProviderSink } from './types.js';

export * from './types.js';
export type { ConfigureConnection } from './connections.js';
export type { ChannelAction } from './messaging.js';

/**
 * Creates one channel owner per database using bootstrap-injected output adapters.
 * @param dependencies - Repository, sessions, secrets, providers and optional media services.
 * @returns Channel lifecycle, configuration, ingress, messaging and status API.
 */
export function createChannels(dependencies: ChannelsDependencies) {
  const { repository: repo } = dependencies;
  const connections = createConnections({
    ...dependencies,
    sink,
    revoked: (connection) => runtime.revoke(connection),
  });
  const authority = new ChannelAuthority({
    repository: repo,
    sessions: dependencies.sessions,
    connections,
  });
  const ingress = new ChannelIngress({
    repository: repo,
    authority,
    providers: dependencies.providers,
    retired: (bindingId) => runtime.retireBinding(bindingId),
  });
  const messaging = new ChannelMessaging({ repository: repo, authority });
  const runtime = new ChannelRuntime({ dependencies, authority, connections, ingress, messaging });

  function sink(connection: Connection): ProviderSink {
    return {
      receive: (event) => ingress.receiveEvent(connection.id, connection.epoch, event),
      updateCursor: (cursor) => {
        const current = repo.getConnection(connection.id);

        if (current?.state === 'connected' && current.epoch === connection.epoch)
          repo.updateConnection(current.id, { cursor });
      },
      current: async () => (await connections.token(connection)) !== null,
      failed: () => {
        connections.fail(connection);
      },
      answerInteraction: (token, event, answer) =>
        ingress.answerInteraction(connection, token, event, answer),
    };
  }

  return createChannelApi({ runtime, ingress, messaging, connections, repository: repo });
}

export type Channels = ReturnType<typeof createChannels>;
