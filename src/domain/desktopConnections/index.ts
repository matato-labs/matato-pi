import { randomUUID } from 'node:crypto';

import { Ajv } from 'ajv';

import type { RemoteInput, RemotePreferences } from '../../shared/desktop.js';

export interface ConnectionsRepository {
  read(): RemotePreferences;
  write(value: RemotePreferences): void;
}

const idSchema = { type: 'string', minLength: 1, maxLength: 128, pattern: '^[A-Za-z0-9_-]+$' };
const fields = {
  id: idSchema,
  name: { type: 'string', minLength: 1, maxLength: 100 },
  origin: { type: 'string', minLength: 1, maxLength: 2048 },
};
const validator = new Ajv();
const validInput = validator.compile<RemoteInput>({
  type: 'object',
  properties: fields,
  required: ['name', 'origin'],
  additionalProperties: false,
});
const validPreferences = validator.compile<RemotePreferences>({
  type: 'object',
  properties: {
    activeId: idSchema,
    remotes: {
      type: 'array',
      maxItems: 50,
      items: {
        type: 'object',
        properties: fields,
        required: ['id', 'name', 'origin'],
        additionalProperties: false,
      },
    },
  },
  required: ['activeId', 'remotes'],
  additionalProperties: false,
});

function normalizedInput(input: RemoteInput): RemoteInput {
  if (!validInput(input)) throw new Error('Invalid remote connection.');
  if (
    !input.name.trim() ||
    input.name.trim().toLowerCase() === 'local' ||
    /\p{Cc}/u.test(input.name) ||
    input.id === 'local'
  ) {
    throw new Error('Invalid remote connection.');
  }

  return { ...input, name: input.name.trim(), origin: normalizedOrigin(input.origin) };
}

function normalizedOrigin(origin: string) {
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    throw new Error('Remote origin must be an HTTPS origin.');
  }

  if (url.protocol !== 'https:' || !/^https:\/\/[^/?#\\@\s]+\/?$/i.test(origin)) {
    throw new Error('Remote origin must be an HTTPS origin.');
  }

  return url.origin;
}

function checkedPreferences(value: RemotePreferences): RemotePreferences {
  if (!validPreferences(value)) throw new Error('Invalid remote preferences.');

  const remotes = value.remotes.map((remote) => ({ ...remote, ...normalizedInput(remote) }));
  const ids = new Set(remotes.map((remote) => remote.id));
  const names = new Set(remotes.map((remote) => remote.name.toLowerCase()));
  const origins = new Set(remotes.map((remote) => remote.origin));
  if (
    ids.size !== remotes.length ||
    names.size !== remotes.length ||
    origins.size !== remotes.length
  ) {
    throw new Error('Remote connections must have unique IDs, names, and origins.');
  }
  if (value.activeId !== 'local' && !ids.has(value.activeId)) {
    throw new Error('Active remote connection does not exist.');
  }

  return { ...value, remotes };
}

export class RemoteConnections {
  private preferences: RemotePreferences = { activeId: 'local', remotes: [] };
  private loaded = false;
  private queue: Promise<void> = Promise.resolve();

  constructor(private readonly repository: ConnectionsRepository) {}

  get value(): RemotePreferences {
    return structuredClone(this.preferences);
  }

  load(): Promise<RemotePreferences> {
    return this.serialized(async () => {
      await this.read();
      return this.value;
    });
  }

  save(input: RemoteInput, loadedId?: string | null): Promise<RemotePreferences> {
    return this.update((next) => {
      const remote = normalizedInput(input);
      const existing = next.remotes.find((entry) => entry.id === remote.id);
      if (remote.id && !existing) throw new Error('Remote connection does not exist.');
      if (
        existing &&
        existing.id === (loadedId ?? next.activeId) &&
        existing.origin !== remote.origin
      ) {
        throw new Error('Switch away from this remote connection before changing its origin.');
      }

      const saved = { ...remote, id: existing?.id ?? randomUUID() };
      next.remotes = existing
        ? next.remotes.map((entry) => (entry.id === existing.id ? saved : entry))
        : [...next.remotes, saved];
    });
  }

  remove(id: string, loadedId?: string | null): Promise<RemotePreferences> {
    return this.update((next) => {
      if (id === 'local' || id === (loadedId ?? next.activeId)) {
        throw new Error('Switch away from this connection before removing it.');
      }
      if (!next.remotes.some((entry) => entry.id === id)) {
        throw new Error('Remote connection does not exist.');
      }
      next.remotes = next.remotes.filter((entry) => entry.id !== id);
      if (next.activeId === id) next.activeId = 'local';
    });
  }

  select(id: string): Promise<RemotePreferences> {
    return this.update((next) => {
      if (id !== 'local' && !next.remotes.some((entry) => entry.id === id)) {
        throw new Error('Remote connection does not exist.');
      }
      next.activeId = id;
    });
  }

  private serialized(operation: () => Promise<RemotePreferences>): Promise<RemotePreferences> {
    const result = this.queue.then(operation);
    this.queue = result.then(
      () => {},
      () => {},
    );
    return result;
  }

  private async read(): Promise<void> {
    this.loaded = false;
    this.preferences = checkedPreferences(this.repository.read());
    this.loaded = true;
  }

  private update(change: (next: RemotePreferences) => void): Promise<RemotePreferences> {
    return this.serialized(async () => {
      if (!this.loaded) await this.read();
      const next = this.value;
      change(next);
      const checked = checkedPreferences(next);
      this.repository.write(checked);
      this.preferences = checked;
      return this.value;
    });
  }
}
