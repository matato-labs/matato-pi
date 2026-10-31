import { mkdtempSync, rmSync } from 'node:fs';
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
export function temporaryRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'channelsMedia'));
  roots.push(root);
  return root;
}

export function deferred<T>() {
  let resolve: (value: T) => void = () => {};
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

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

export class MemoryMediaRepository implements MediaRepository {
  events = new Map<number, MediaEvent>();
  getEvent(id: number): MediaEvent | null {
    return structuredClone(this.events.get(id) ?? null);
  }
  listMediaEvents(): Array<MediaEvent> {
    return [...this.events.values()].map((event) => structuredClone(event));
  }
  updateEvent(id: number, changes: MediaEventChanges): void {
    const event = this.events.get(id);
    if (!event) throw new Error('missing event');
    this.events.set(id, { ...event, ...structuredClone(changes) });
  }
  transaction<T>(operation: () => T): T {
    return operation();
  }
}

export function response(data: Uint8Array | string, status = 200): MediaResponse {
  return {
    status,
    body: (async function* () {
      yield Buffer.from(data);
    })(),
    close() {},
  };
}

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
