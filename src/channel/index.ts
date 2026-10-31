import { createConnections } from './connections.js';
import { ChannelAuthority } from './authority.js';
import { ChannelIngress } from './ingress.js';
import { ChannelMessaging } from './messaging.js';
import { ChannelRuntime } from './runtime.js';
import type { ChannelsDependencies, Connection, ProviderSink } from './types.js';
export * from './types.js';
export type { ConfigureConnection } from './connections.js';
export type { ChannelAction } from './messaging.js';

/** One owner per database. Bootstrap injects output adapters; the domain never opens them. */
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
  return {
    start: () => runtime.start(),
    stop: () => runtime.stop(),
    close: () => runtime.stop(),
    tick: () => runtime.tick(),
    recover: () => runtime.recover(),
    flush: () => runtime.flush(),
    receiveEvent: ingress.receiveEvent.bind(ingress),
    resetBinding: ingress.resetBinding.bind(ingress),
    messageDestinations: messaging.messageDestinations.bind(messaging),
    sendMessage: messaging.sendMessage.bind(messaging),
    completeTurn: messaging.completeTurn.bind(messaging),
    reserveContinuation: messaging.reserveContinuation.bind(messaging),
    messageStatus: messaging.messageStatus.bind(messaging),
    performAction: messaging.performAction.bind(messaging),
    channelStatus: messaging.channelStatus.bind(messaging),
    configureConnection: connections.configure.bind(connections),
    saveIntegration: connections.save.bind(connections),
    connect: connections.connect.bind(connections),
    disconnect: connections.disconnect.bind(connections),
    listConnections: repo.listConnections,
    listBindings: repo.listBindings,
    listDeliveries: (limit = 50) =>
      repo
        .listDeliveries()
        .reverse()
        .slice(0, Math.min(100, Math.max(1, limit))),
    status: repo.getConnection,
    deliveryStatus: repo.getDelivery,
  };
}
export type Channels = ReturnType<typeof createChannels>;
