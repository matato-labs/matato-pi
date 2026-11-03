import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach } from 'vitest';

import { createMediaStore } from '../../../src/channel/ingress/mediaStore.ts';
import { createMediaWorker } from '../../../src/channel/ingress/mediaWorker.ts';
import type {
  MediaAttachment,
  MediaConnection,
  MediaEvent,
  MediaEventChanges,
  MediaRepository,
  MediaResponse,
  MediaTransport,
} from '../../../src/channel/ingress/mediaTypes.ts';

const roots: Array<string> = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/**
 * Creates a media directory that is removed after the test.
 * @returns The temporary directory path.
 */
export function temporaryRoot(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'channelsMedia')));

  roots.push(root);

  return root;
}

/**
 * Creates a promise that the test resolves explicitly.
 * @returns The promise and its resolver.
 */
export function deferred<T>() {
  let resolve: (value: T) => void = () => {};
  const promise = new Promise<T>((done) => {
    resolve = done;
  });

  return { promise, resolve };
}

/**
 * Builds a Discord attachment descriptor.
 * @param changes - Fields that replace the defaults.
 * @returns The attachment descriptor.
 */
export function attachment(changes: Partial<MediaAttachment> = {}): MediaAttachment {
  return {
    provider: 'discord',
    channel_id: '9',
    message_id: '100',
    id: '50',
    url: 'https://cdn.discordapp.com/attachments/9/50/file',
    ...changes,
  };
}

/**
 * Builds a pending media event with one attachment.
 * @param changes - Fields that replace the defaults.
 * @returns The media event.
 */
export function mediaEvent(changes: Partial<MediaEvent> = {}): MediaEvent {
  return {
    id: 1,
    connectionId: 1,
    bindingId: 2,
    connectionEpoch: 1,
    bindingEpoch: 1,
    state: 'pending',
    preparedInput: null,
    mediaArtifacts: {},
    error: null,
    payload: {
      channel_key: '9',
      external_message_key: '100',
      text: 'caption',
      metadata: { attachments: [attachment()] },
    },
    ...changes,
  };
}

/** Stores cloned media events for isolated worker tests. */
export class MemoryMediaRepository implements MediaRepository {
  events = new Map<number, MediaEvent>();

  /**
   * Reads an isolated copy of an event.
   * @param id - Event identifier.
   * @returns The cloned event, or null when absent.
   */
  getEvent(id: number): MediaEvent | null {
    return structuredClone(this.events.get(id) ?? null);
  }

  /**
   * Reads isolated copies of all stored events.
   * @returns The cloned events.
   */
  listMediaEvents(): Array<MediaEvent> {
    return [...this.events.values()].map((event) => structuredClone(event));
  }

  /**
   * Applies cloned changes to an existing event.
   * @param id - Event identifier.
   * @param changes - Fields to update.
   * @returns Nothing.
   */
  updateEvent(id: number, changes: MediaEventChanges): void {
    const event = this.events.get(id);

    if (!event) throw new Error('missing event');

    this.events.set(id, { ...event, ...structuredClone(changes) });
  }

  /**
   * Runs an operation without persistence or rollback simulation.
   * @param operation - Work to run synchronously.
   * @returns The operation result.
   */
  transaction<T>(operation: () => T): T {
    return operation();
  }
}

/**
 * Builds a single-chunk media response.
 * @param data - Download body.
 * @param status - HTTP status code.
 * @returns The streaming response.
 */
export function response(data: Uint8Array | string, status = 200): MediaResponse {
  return {
    status,
    body: (async function* () {
      yield Buffer.from(data);
    })(),
    close() {},
  };
}

/**
 * Creates a media worker with temporary storage and controlled authority.
 * @param download - Transport implementation for attachment downloads.
 * @returns The worker, dependencies, and event controls.
 */
export function fixture(
  download: MediaTransport['download'] = async () => response('private file'),
) {
  const root = temporaryRoot();
  const files = createMediaStore(root);
  const repository = new MemoryMediaRepository();

  repository.events.set(1, mediaEvent());

  let authorized = true;
  let connection: MediaConnection = { id: 1, provider: 'discord', epoch: 1 };
  const transport: MediaTransport = {
    download,
    getTelegramFile: async (id, fileId) => {
      void id;

      return { file_id: fileId, file_path: 'docs/server.pdf', file_size: 10 };
    },
  };
  const dependencies = {
    files,
    repository,
    transport,
    authority: { authorize: () => (authorized ? connection : null) },
  };
  const worker = createMediaWorker(dependencies);

  return {
    root,
    files,
    repository,
    transport,
    worker,
    dependencies,
    event: () => repository.getEvent(1)!,
    revoke: () => {
      authorized = false;
    },
    telegram: () => {
      connection = { id: 1, provider: 'telegram', epoch: 1 };
    },
    attach(items: Array<MediaAttachment>) {
      const event = repository.getEvent(1)!;

      repository.events.set(1, {
        ...event,
        payload: { ...event.payload, metadata: { attachments: items } },
      });
    },
  };
}
