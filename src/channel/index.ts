import { createChannelApi } from './channelApi.ts';

import { createConnections } from './connections.ts';

import { ChannelAuthority } from './authority.ts';

import { ChannelIngress } from './ingress.ts';

import { ChannelMessaging } from './messaging.ts';

import { ChannelRuntime } from './runtime.ts';

import type { ChannelsDependencies } from './types.ts';

import type { Connection } from './connectionTypes.ts';

import type { ProviderSink } from './providerTypes.ts';

export * from './types.ts';
export type { ConfigureConnection } from './connections.ts';
export type { ChannelAction } from './messaging.ts';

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
