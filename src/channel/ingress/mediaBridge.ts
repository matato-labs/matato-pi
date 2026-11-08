import type { ChannelEvent } from '../eventTypes.ts';

import type { ChannelMediaWorker, ChannelsRepository, NewRecord } from '../types.ts';

import type { Connection } from '../connectionTypes.ts';

import { createMediaStore } from './mediaStore.ts';

import { createMediaTransport } from './mediaTransport.ts';

import { createMediaWorker } from './mediaWorker.ts';

import type { MediaEvent, MediaPayload, MediaRepository } from './mediaTypes.ts';

export interface ChannelMediaDependencies {
  repository: ChannelsRepository;
  root: string;

  /**
   * Reads only the credential belonging to the requested connection snapshot.
   * @param connection - Pinned connection identity and generation.
   * @returns Matching credential, or null if stale or unavailable.
   */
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

function mediaRepository(repo: ChannelsRepository): MediaRepository {
  return {
    /**
     * Runs media state changes atomically in channel storage.
     * @param operation - Synchronous work to commit together.
     * @returns Operation result.
     * @throws {Error} If the operation or transaction fails.
     */
    transaction: (operation) => repo.transaction(operation),

    /**
     * Converts persisted channel state to the media worker's event shape.
     * @param id - Channel event ID.
     * @returns Media event, or null if missing.
     */
    getEvent(id) {
      const event = repo.getEvent(id);

      return event ? mediaEvent(event) : null;
    },

    /**
     * Lists preparing events and all events with owned artifacts.
     * @returns Events requiring media recovery or cleanup.
     */
    listMediaEvents: () =>
      repo
        .listEvents()
        .filter(
          (event) => event.state === 'preparing' || Object.keys(event.media_artifacts).length > 0,
        )
        .map(mediaEvent),

    /**
     * Maps media state updates back to persisted channel fields.
     * @param id - Channel event ID.
     * @param value - Media fields to replace.
     * @throws {Error} If persistence fails.
     */
    updateEvent(id, value) {
      const changes: Partial<NewRecord<ChannelEvent>> = {};

      if (value.state !== undefined) changes.state = value.state;
      if (value.error !== undefined) changes.error = value.error;
      if (value.preparedInput !== undefined) changes.prepared_input = value.preparedInput;
      if (value.mediaArtifacts !== undefined) changes.media_artifacts = value.mediaArtifacts;
      repo.updateEvent(id, changes);
    },
  };
}

/**
 * Bridges channel persistence and epoch-pinned credentials to the bootstrap-owned media service.
 * @param dependencies - Channel repository, private media root and pinned credential lookup.
 * @returns Media lifecycle API with required cleanup; preparation launches without waiting for downloads.
 */
export function createChannelMedia(
  dependencies: ChannelMediaDependencies,
): Required<ChannelMediaWorker> {
  const repo = dependencies.repository;
  const worker = createMediaWorker({
    repository: mediaRepository(repo),
    files: createMediaStore(dependencies.root),
    transport: createMediaTransport({
      /**
       * Reads a token only while connection generation and credential identity remain unchanged.
       * @param id - Connection ID.
       * @param epoch - Pinned connection generation.
       * @returns Matching credential, or null if stale or unavailable.
       */
      async getToken(id, epoch) {
        const connection = repo.getConnection(id);

        if (!connection?.enabled || connection.state !== 'connected' || connection.epoch !== epoch)
          return null;

        const token = await dependencies.token(connection);

        return sameCredential(repo.getConnection(id), connection) ? token : null;
      },
    }),
    authority: {
      /**
       * Checks enabled connection, active owned binding and both pinned generations.
       * @param event - Media event being prepared.
       * @returns Authorized connection identity, or null when stale or revoked.
       */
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
    /**
     * Reserves and launches preparation unless the bridge is stopped.
     * @param id - Pending event ID.
     * @returns Resolves after the reservation attempt.
     * @throws {Error} If reservation persistence fails.
     */
    async prepare(id) {
      if (!stopped) worker.prepare(id);
    },
    /**
     * Aborts owned jobs, recovers interrupted media and permits new work.
     * @returns Resolves after recovery.
     * @throws {Error} If recovery persistence fails.
     */
    async recover() {
      await worker.recover();
      stopped = false;
    },
    /**
     * Waits for current preparation jobs.
     * @returns Resolves after jobs settle.
     * @throws {Error} If preparation persistence failed.
     */
    flush: worker.flush,

    /**
     * Fences new work and recovers interrupted preparations.
     * @returns Resolves after recovery.
     * @throws {Error} If recovery persistence fails.
     */
    async stop() {
      stopped = true;
      await worker.recover();
    },
    /**
     * Reclaims incomplete candidates while retaining conversation history files.
     * @param eventId - Event whose attachment ownership is checked.
     * @returns Resolves after cleanup.
     * @throws {Error} If cleanup persistence fails.
     */
    cleanup: worker.cleanup,
  };
}
