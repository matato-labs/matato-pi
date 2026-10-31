import * as fs from 'node:fs/promises';
import { mkdtemp, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { RemoteConnections } from '../src/desktop/remoteConnections.js';
import { remoteChannels } from '../src/desktop/remoteContract.js';
import type { RemoteInput, RemotePreferences } from '../src/desktop/remoteContract.js';

vi.mock('node:fs/promises', async (importOriginal) => {
  const original = await importOriginal<typeof fs>();
  return { ...original, rename: vi.fn(original.rename), writeFile: vi.fn(original.writeFile) };
});

let directory: string;
let file: string;
let registry: RemoteConnections;

const local: RemotePreferences = { version: 1, activeId: 'local', remotes: [] };
const remote = { id: 'saved-id', name: 'Office', origin: 'https://office.example' };

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'pi-remotes-'));
  file = join(directory, 'remotes.json');
  registry = new RemoteConnections(file);
});

afterEach(async () => {
  vi.clearAllMocks();
  await rm(directory, { recursive: true, force: true });
});

test('contract channels remain browser-safe constants', () => {
  expect(remoteChannels).toEqual({
    state: 'remotes:state',
    save: 'remotes:save',
    remove: 'remotes:remove',
    connect: 'remotes:connect',
    open: 'remotes:open',
  });
});

test('missing preferences use implicit Local without writing a file', async () => {
  expect(await registry.load()).toEqual(local);
  expect(registry.value).toEqual(local);
  expect(await readdir(directory)).toEqual([]);
});

test('save, select, rename, switch back, and remove survive reloads', async () => {
  const saved = await registry.save({ name: ' Office ', origin: 'https://OFFICE.example:8443/' });
  const entry = saved.remotes[0]!;
  expect(entry).toEqual({
    id: expect.stringMatching(/^[0-9a-f-]{36}$/),
    name: 'Office',
    origin: 'https://office.example:8443',
  });
  expect(saved.activeId).toBe('local');
  expect((await stat(file)).mode & 0o777).toBe(0o600);
  expect((await registry.select(entry.id)).activeId).toBe(entry.id);
  expect(await new RemoteConnections(file).load()).toEqual(registry.value);

  const renamed = await registry.save({ ...entry, name: 'Work' });
  expect(renamed.remotes[0]?.name).toBe('Work');
  await registry.select('local');
  expect(await registry.remove(entry.id)).toEqual(local);
  expect(await new RemoteConnections(file).load()).toEqual(local);
  expect(await readdir(directory)).toEqual(['remotes.json']);
});

test('returned values cannot mutate registry state', async () => {
  const saved = await registry.save({ name: remote.name, origin: remote.origin });
  saved.remotes[0]!.origin = 'https://changed.example';
  const snapshot = registry.value;
  snapshot.remotes.length = 0;
  expect(registry.value.remotes[0]?.origin).toBe(remote.origin);
});

test('serialized concurrent saves and selections do not lose updates', async () => {
  const saves = Array.from({ length: 20 }, (_, index) =>
    registry.save({ name: `Remote ${index}`, origin: `https://remote${index}.example` }),
  );
  const results = await Promise.all(saves);
  expect(results.map((result) => result.remotes.length)).toEqual(
    Array.from({ length: 20 }, (_, index) => index + 1),
  );
  const first = registry.value.remotes[0]!;
  const second = registry.value.remotes[1]!;
  await Promise.all([
    registry.select(first.id),
    registry.select(second.id),
    registry.remove(first.id),
  ]);
  expect(registry.value.activeId).toBe(second.id);
  expect(registry.value.remotes).toHaveLength(19);
  expect(await new RemoteConnections(file).load()).toEqual(registry.value);
});

test('active origins and active removal require an explicit switch away', async () => {
  const saved = await registry.save({ name: remote.name, origin: remote.origin });
  const entry = saved.remotes[0]!;
  await registry.select(entry.id);
  const previous = await readFile(file, 'utf8');
  await expect(registry.save({ ...entry, origin: 'https://other.example' })).rejects.toThrow(
    'Switch away',
  );
  await expect(registry.remove(entry.id)).rejects.toThrow('Switch away');
  expect(await readFile(file, 'utf8')).toBe(previous);
  await registry.select('local');
  expect(
    (await registry.save({ ...entry, origin: 'https://other.example' })).remotes[0]?.origin,
  ).toBe('https://other.example');
});

test('protects a loaded origin independently of the persisted selection', async () => {
  const saved = await registry.save({ name: remote.name, origin: remote.origin });
  const entry = saved.remotes[0]!;
  const contents = await readFile(file, 'utf8');
  await expect(
    registry.save({ ...entry, origin: 'https://other.example' }, entry.id),
  ).rejects.toThrow('Switch away');
  expect(await readFile(file, 'utf8')).toBe(contents);
  expect(registry.value.activeId).toBe('local');
  expect(
    (
      await registry.save(
        { ...entry, name: 'Renamed', origin: 'https://OFFICE.example:443/' },
        entry.id,
      )
    ).remotes[0],
  ).toMatchObject({ name: 'Renamed', origin: remote.origin });
});

test('unknown and implicit Local entries cannot be edited or removed', async () => {
  await registry.load();
  await expect(registry.select('missing')).rejects.toThrow('does not exist');
  await expect(registry.remove('missing')).rejects.toThrow('does not exist');
  await expect(registry.remove('local')).rejects.toThrow('Switch away');
  await expect(registry.save({ ...remote, id: 'missing' })).rejects.toThrow('does not exist');
  await expect(registry.save({ ...remote, id: 'local' })).rejects.toThrow('Invalid');
  expect(await readdir(directory)).toEqual([]);
});

test.each([
  'http://office.example',
  'ftp://office.example',
  'https://user:password@office.example',
  'https://@office.example',
  'https://office.example?token=secret',
  'https://office.example?',
  'https://office.example#fragment',
  'https://office.example#',
  'https://office.example/path',
  'https://office.example/../',
  'https://office.example\\',
  'not a URL',
  ' https://office.example ',
  'https://office.example:99999',
])('rejects non-origin input %s without writing', async (origin) => {
  await expect(registry.save({ name: 'Office', origin })).rejects.toThrow('HTTPS origin');
  expect(registry.value).toEqual(local);
  expect(await readdir(directory)).toEqual([]);
});

test.each([
  { name: '', origin: remote.origin },
  { name: '   ', origin: remote.origin },
  { name: ' Local ', origin: remote.origin },
  { name: 'Office\nLocal', origin: remote.origin },
  { name: 'x'.repeat(101), origin: remote.origin },
  { name: 'Office', origin: 'x'.repeat(2049) },
  { id: '', name: 'Office', origin: remote.origin },
  { id: 'x'.repeat(129), name: 'Office', origin: remote.origin },
  { id: '../bad', name: 'Office', origin: remote.origin },
  { name: 123, origin: remote.origin },
  { name: 'Office', origin: remote.origin, extra: true },
  null,
])('validates untrusted save input %#', async (input) => {
  await expect(registry.save(input as RemoteInput)).rejects.toThrow();
  expect(await readdir(directory)).toEqual([]);
});

test('rejects normalized duplicate names and origins, then continues processing', async () => {
  await registry.save({ name: remote.name, origin: remote.origin });
  const previous = await readFile(file, 'utf8');
  await expect(
    registry.save({ name: ' office ', origin: 'https://other.example' }),
  ).rejects.toThrow('unique');
  await expect(
    registry.save({ name: 'Other', origin: 'https://OFFICE.example:443/' }),
  ).rejects.toThrow('unique');
  expect(await readFile(file, 'utf8')).toBe(previous);
  expect(
    (await registry.save({ name: 'Other', origin: 'https://other.example' })).remotes,
  ).toHaveLength(2);
});

const invalidFiles = [
  '{broken',
  'null',
  '[]',
  '{}',
  JSON.stringify({ ...local, version: 2 }),
  JSON.stringify({ ...local, version: '1' }),
  JSON.stringify({ ...local, activeId: 'missing' }),
  JSON.stringify({ ...local, extra: true }),
  JSON.stringify({ ...local, remotes: [null] }),
  JSON.stringify({ ...local, remotes: [{ ...remote, id: 'local' }] }),
  JSON.stringify({ ...local, remotes: [{ ...remote, id: '../bad' }] }),
  JSON.stringify({ ...local, remotes: [{ ...remote, name: 1 }] }),
  JSON.stringify({ ...local, remotes: [{ ...remote, name: ' ' }] }),
  JSON.stringify({ ...local, remotes: [{ ...remote, origin: 'http://office.example' }] }),
  JSON.stringify({
    ...local,
    remotes: [remote, { ...remote, name: 'Other', origin: 'https://other.example' }],
  }),
  JSON.stringify({
    ...local,
    remotes: [
      remote,
      { ...remote, id: 'other', name: ' office ', origin: 'https://other.example' },
    ],
  }),
  JSON.stringify({
    ...local,
    remotes: [
      remote,
      { ...remote, id: 'other', name: 'Other', origin: 'https://OFFICE.example:443/' },
    ],
  }),
  JSON.stringify({
    ...local,
    remotes: Array.from({ length: 51 }, (_, index) => ({
      id: `id${index}`,
      name: `Remote ${index}`,
      origin: `https://remote${index}.example`,
    })),
  }),
];

test.each(invalidFiles)(
  'invalid existing data %# blocks all persistence without overwriting',
  async (text) => {
    await writeFile(file, text);
    await expect(registry.load()).rejects.toThrow('Invalid remote preferences');
    await expect(registry.save({ name: remote.name, origin: remote.origin })).rejects.toThrow(
      'Invalid remote preferences',
    );
    await expect(registry.select('local')).rejects.toThrow('Invalid remote preferences');
    await expect(registry.remove(remote.id)).rejects.toThrow('Invalid remote preferences');
    expect(await readFile(file, 'utf8')).toBe(text);
    expect(registry.value).toEqual(local);
    expect(await readdir(directory)).toEqual(['remotes.json']);
  },
);

test('read errors are not treated as missing preferences', async () => {
  await mkdir(file);
  await expect(registry.load()).rejects.toThrow('Cannot read remote preferences');
  await expect(registry.save({ name: remote.name, origin: remote.origin })).rejects.toThrow(
    'Cannot read remote preferences',
  );
  expect((await stat(file)).isDirectory()).toBe(true);
});

test.each(['rename', 'writeFile'] as const)(
  'failed atomic %s preserves memory and disk, removes temp, and permits retry',
  async (operation) => {
    await registry.save({ name: remote.name, origin: remote.origin });
    const previous = registry.value;
    const contents = await readFile(file, 'utf8');
    vi.mocked(fs[operation]).mockRejectedValueOnce(new Error('injected failure'));

    await expect(registry.save({ name: 'Other', origin: 'https://other.example' })).rejects.toThrow(
      'Cannot save remote preferences',
    );
    expect(registry.value).toEqual(previous);
    expect(await readFile(file, 'utf8')).toBe(contents);
    expect(await readdir(directory)).toEqual(['remotes.json']);
    expect(
      (await registry.save({ name: 'Other', origin: 'https://other.example' })).remotes,
    ).toHaveLength(2);
  },
);

test('accepts fifty remotes but rejects adding a fifty-first', async () => {
  const remotes = Array.from({ length: 50 }, (_, index) => ({
    id: `id${index}`,
    name: `Remote ${index}`,
    origin: `https://remote${index}.example`,
  }));
  await writeFile(file, JSON.stringify({ ...local, remotes }));
  expect((await registry.load()).remotes).toHaveLength(50);
  const previous = await readFile(file, 'utf8');
  await expect(
    registry.save({ name: 'Overflow', origin: 'https://overflow.example' }),
  ).rejects.toThrow('Invalid');
  expect(await readFile(file, 'utf8')).toBe(previous);
  expect(registry.value.remotes).toHaveLength(50);
});

test('a failed reload preserves the last good memory but blocks subsequent writes', async () => {
  await registry.save({ name: remote.name, origin: remote.origin });
  const previous = registry.value;
  await writeFile(file, '{broken');
  await expect(registry.load()).rejects.toThrow('Invalid remote preferences');
  expect(registry.value).toEqual(previous);
  await expect(registry.select('local')).rejects.toThrow('Invalid remote preferences');
  expect(await readFile(file, 'utf8')).toBe('{broken');
});
