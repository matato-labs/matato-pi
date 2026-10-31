import type { ChannelEvent, ChannelsRepository, Connection, NewRecord } from '../types.js';
import { createMediaStore } from './mediaStore.ts';
import { createMediaTransport } from './mediaTransport.ts';
import { createMediaWorker } from './mediaWorker.ts';
import type { MediaEvent, MediaPayload, MediaRepository } from './mediaTypes.ts';

export interface ChannelMediaDependencies {
  repository: ChannelsRepository;
  root: string;
  token(connection: Connection): Promise<string | null>;
}

function mediaEvent(event: ChannelEvent): MediaEvent {
  return {
    id: event.id,
    connectionId: event.connection_id,
    bindingId: event.binding_id,
    connectionEpoch: event.connection_epoch,
    bindingEpoch: event.binding_epoch,
    state: event.state,
    preparedInput: event.prepared_input,
    error: event.error,
    mediaArtifacts: event.media_artifacts as Record<string, boolean>,
    payload: {
      channel_key: event.payload.channel_key,
      external_message_key: event.payload.external_message_key ?? '',
      text: event.payload.text,
      source_channel_key: event.payload.source_channel_key as string | undefined,
      metadata: event.payload.metadata as MediaPayload['metadata'],
    },
  };
}

function currentConnection(repo: ChannelsRepository, event: MediaEvent): Connection | null {
  const connection = repo.getConnection(event.connectionId);
  if (
    !connection?.enabled ||
    connection.state !== 'connected' ||
    connection.epoch !== event.connectionEpoch
  )
    return null;
  return connection;
}

function sameCredential(current: Connection | undefined, before: Connection): boolean {
  if (!current?.enabled) return false;
  return (
    current.state === 'connected' &&
    current.epoch === before.epoch &&
    current.secret_ref === before.secret_ref &&
    current.credential_fingerprint === before.credential_fingerprint &&
    current.provider === before.provider &&
    current.bot_id === before.bot_id
  );
}

// Bootstrap owns this adapter. Domain only consumes the returned lifecycle port.
export function createChannelMedia(dependencies: ChannelMediaDependencies): {
  prepare(id: number): Promise<void>;
  recover(): Promise<void>;
  flush(): Promise<void>;
  stop(): Promise<void>;
  cleanup(id: number): Promise<void>;
} {
  const repo = dependencies.repository;
  const repository: MediaRepository = {
    transaction: (operation) => repo.transaction(operation),
    getEvent(id) {
      const event = repo.getEvent(id);
      return event ? mediaEvent(event) : null;
    },
    listMediaEvents: () =>
      repo
        .listEvents()
        .filter(
          (event) => event.state === 'preparing' || Object.keys(event.media_artifacts).length > 0,
        )
        .map(mediaEvent),
    updateEvent(id, value) {
      const changes: Partial<NewRecord<ChannelEvent>> = {};
      if (value.state !== undefined) changes.state = value.state;
      if (value.error !== undefined) changes.error = value.error;
      if (value.preparedInput !== undefined) changes.prepared_input = value.preparedInput;
      if (value.mediaArtifacts !== undefined) changes.media_artifacts = value.mediaArtifacts;
      repo.updateEvent(id, changes);
    },
  };
  const worker = createMediaWorker({
    repository,
    files: createMediaStore(dependencies.root),
    transport: createMediaTransport({
      async getToken(id, epoch) {
        const connection = repo.getConnection(id);
        if (!connection?.enabled || connection.state !== 'connected' || connection.epoch !== epoch)
          return null;
        const token = await dependencies.token(connection);
        return sameCredential(repo.getConnection(id), connection) ? token : null;
      },
    }),
    authority: {
      authorize(event) {
        const connection = currentConnection(repo, event);
        const binding = event.bindingId === null ? undefined : repo.getBinding(event.bindingId);
        if (
          !connection ||
          !binding ||
          binding.state !== 'active' ||
          binding.connection_id !== connection.id ||
          binding.epoch !== event.bindingEpoch
        )
          return null;
        return { id: connection.id, provider: connection.provider, epoch: connection.epoch };
      },
    },
  });
  let stopped = false;
  return {
    async prepare(id) {
      if (!stopped) worker.prepare(id);
    },
    async recover() {
      await worker.recover();
      stopped = false;
    },
    flush: worker.flush,
    async stop() {
      stopped = true;
      await worker.recover();
    },
    cleanup: worker.cleanup,
  };
}
