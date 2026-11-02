import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { RemoteConnections } from '../src/domain/desktopConnections/index.js';
import type { RemoteInput, RemotePreferences } from '../src/shared/desktop.js';
import { openDatabase, type AppDatabase } from '../src/storage/database.js';
import { createDesktopConnectionsRepository } from '../src/storage/desktopConnectionsRepository.js';
import { desktopConnections } from '../src/storage/schema.js';

let directory: string;
let database: AppDatabase;
let registry: RemoteConnections;
const local: RemotePreferences = { activeId: 'local', remotes: [] };
const remote = { name: 'Office', origin: 'https://office.example' };

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'pi-remotes-'));
  database = openDatabase(join(directory, 'app.sqlite'));
  registry = new RemoteConnections(createDesktopConnectionsRepository(database));
});

afterEach(async () => {
  vi.useRealTimers();
  database.close();
  await rm(directory, { recursive: true, force: true });
});

test('fresh migrated database defaults to Local without a connection file', async () => {
  expect(await registry.load()).toEqual(local);
  expect((await readdir(directory)).every((file) => file.startsWith('app.sqlite'))).toBe(true);
});

test('audit dates preserve creation and change only when connection fields change', async () => {
  vi.useFakeTimers();
  const created = '2026-06-01T10:00:00.000Z';
  const updated = '2026-06-02T11:00:00.000Z';
  vi.setSystemTime(new Date(created));
  const entry = (await registry.save(remote)).remotes[0]!;
  const rows = () => database.db.select().from(desktopConnections).all();
  expect(rows()).toEqual([{ ...entry, created_at: created, updated_at: created }]);

  vi.setSystemTime(new Date(updated));
  await registry.select(entry.id);
  await registry.save(entry);
  expect(rows()).toEqual([{ ...entry, created_at: created, updated_at: created }]);

  await registry.save({ ...entry, name: 'Work' });
  expect(rows()).toEqual([{ ...entry, name: 'Work', created_at: created, updated_at: updated }]);
  await registry.save({ name: 'Home', origin: 'https://home.example' });
  expect(rows()[0]).toEqual({
    ...entry,
    name: 'Work',
    created_at: created,
    updated_at: updated,
  });
  expect(rows()[1]).toMatchObject({ created_at: updated, updated_at: updated });
});

test('CRUD and selection survive reopening the Local database', async () => {
  const entry = (await registry.save({ name: ' Office ', origin: 'https://OFFICE.example:8443/' }))
    .remotes[0]!;
  expect(entry).toEqual({
    id: expect.stringMatching(/^[0-9a-f-]{36}$/),
    name: 'Office',
    origin: 'https://office.example:8443',
  });
  await registry.select(entry.id);
  database.close();
  database = openDatabase(join(directory, 'app.sqlite'));
  registry = new RemoteConnections(createDesktopConnectionsRepository(database));
  expect(await registry.load()).toEqual({ activeId: entry.id, remotes: [entry] });
  expect((await registry.save({ ...entry, name: 'Work' })).remotes[0]?.name).toBe('Work');
  await registry.select('local');
  expect(await registry.remove(entry.id)).toEqual(local);
  expect(await new RemoteConnections(createDesktopConnectionsRepository(database)).load()).toEqual(
    local,
  );
});

test('returned snapshots cannot change persisted records', async () => {
  const saved = await registry.save(remote);
  saved.remotes[0]!.origin = 'https://changed.example';
  registry.value.remotes.length = 0;
  expect(registry.value.remotes[0]?.origin).toBe(remote.origin);
});

test('concurrent writes are serialized without losing records', async () => {
  await Promise.all(
    Array.from({ length: 20 }, (_, index) =>
      registry.save({ name: `Remote ${index}`, origin: `https://remote${index}.example` }),
    ),
  );
  expect(registry.value.remotes).toHaveLength(20);
  const [first, second] = registry.value.remotes;
  await Promise.all([
    registry.select(first!.id),
    registry.select(second!.id),
    registry.remove(first!.id),
  ]);
  expect(registry.value.activeId).toBe(second!.id);
  expect(registry.value.remotes).toHaveLength(19);
});

test('active and loaded origins are protected, including a failed selection write', async () => {
  const entry = (await registry.save(remote)).remotes[0]!;
  await expect(
    registry.save({ ...entry, origin: 'https://other.example' }, entry.id),
  ).rejects.toThrow('Switch away');
  await registry.select(entry.id);
  await expect(registry.save({ ...entry, origin: 'https://other.example' })).rejects.toThrow(
    'Switch away',
  );
  await expect(registry.remove(entry.id)).rejects.toThrow('Switch away');
  await registry.select('local');
  expect(
    (await registry.save({ ...entry, origin: 'https://other.example' })).remotes[0]?.origin,
  ).toBe('https://other.example');
});

test('Local recovery can repair or delete a saved target that failed to load', async () => {
  const entry = (await registry.save(remote)).remotes[0]!;
  await registry.select(entry.id);
  expect(
    (await registry.save({ ...entry, origin: 'https://fixed.example' }, 'local')).remotes[0]
      ?.origin,
  ).toBe('https://fixed.example');
  expect(await registry.remove(entry.id, 'local')).toEqual(local);
});

test.each(['missing', 'local'])(
  'cannot remove or edit implicit or absent record %s',
  async (id) => {
    await expect(registry.remove(id)).rejects.toThrow();
    await expect(registry.save({ ...remote, id })).rejects.toThrow();
    if (id !== 'local') await expect(registry.select(id)).rejects.toThrow('does not exist');
    expect(registry.value).toEqual(local);
  },
);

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
])('rejects unsafe origin %s', async (origin) => {
  await expect(registry.save({ name: 'Office', origin })).rejects.toThrow('HTTPS origin');
  expect(await registry.load()).toEqual(local);
});

test.each([
  { name: '', origin: remote.origin },
  { name: '   ', origin: remote.origin },
  { name: ' Local ', origin: remote.origin },
  { name: 'Office\nLocal', origin: remote.origin },
  { name: 'x'.repeat(101), origin: remote.origin },
  { name: 'Office', origin: 'x'.repeat(2049) },
  { id: '', ...remote },
  { id: 'x'.repeat(129), ...remote },
  { id: '../bad', ...remote },
  { name: 123, origin: remote.origin },
  { ...remote, extra: true },
  null,
])('validates untrusted save input %#', async (input) => {
  await expect(registry.save(input as RemoteInput)).rejects.toThrow();
  expect(await registry.load()).toEqual(local);
});

test('rejects duplicate normalized names and origins without changing storage', async () => {
  await registry.save(remote);
  await expect(
    registry.save({ name: ' office ', origin: 'https://other.example' }),
  ).rejects.toThrow('unique');
  await expect(
    registry.save({ name: 'Other', origin: 'https://OFFICE.example:443/' }),
  ).rejects.toThrow('unique');
  expect((await registry.load()).remotes).toHaveLength(1);
});

test('database write failure preserves memory and storage, and allows retry', async () => {
  await registry.save(remote);
  const previous = registry.value;
  database.sqlite.exec(
    "CREATE TRIGGER fail_connections BEFORE INSERT ON desktop_connections WHEN NEW.name = 'Other' BEGIN SELECT RAISE(ABORT, 'write failed'); END",
  );
  await expect(registry.save({ name: 'Other', origin: 'https://other.example' })).rejects.toThrow(
    'write failed',
  );
  expect(registry.value).toEqual(previous);
  expect(await registry.load()).toEqual(previous);
  database.sqlite.exec('DROP TRIGGER fail_connections');
  expect(
    (await registry.save({ name: 'Other', origin: 'https://other.example' })).remotes,
  ).toHaveLength(2);
});

test('invalid database records block writes without replacing data', async () => {
  database.sqlite.prepare('INSERT INTO desktop_workspace VALUES (1, ?)').run('missing');
  await expect(registry.load()).rejects.toThrow('Active remote');
  await expect(registry.save(remote)).rejects.toThrow('Active remote');
  expect(database.sqlite.prepare('SELECT active_id FROM desktop_workspace').get()).toEqual({
    active_id: 'missing',
  });
});

test('limits the registry to fifty connections', async () => {
  for (let index = 0; index < 50; index++)
    await registry.save({ name: `Remote ${index}`, origin: `https://remote${index}.example` });
  await expect(
    registry.save({ name: 'Overflow', origin: 'https://overflow.example' }),
  ).rejects.toThrow('Invalid');
  expect((await registry.load()).remotes).toHaveLength(50);
});
