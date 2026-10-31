import { join } from 'node:path';

import { afterEach, expect, onTestFinished, test, vi } from 'vitest';

import { openDatabase } from '../src/storage/database.js';
import type { QueryMeasurement, QueryObserver } from '../src/storage/queryMetrics.js';
import { configuration } from '../src/storage/schema.js';
import { temporaryDirectory } from './storageFixtures.js';

function fixture(onQuery?: QueryObserver) {
  const measurements: Array<QueryMeasurement> = [];
  const database = openDatabase(':memory:', {
    onQuery: onQuery ?? ((measurement) => measurements.push(measurement)),
  });

  onTestFinished(() => {
    database.close();
  });

  return { ...database, measurements };
}

afterEach(() => vi.restoreAllMocks());

test('the optional observer preserves the database factory interface and excludes startup validation', () => {
  const database = openDatabase(':memory:');

  onTestFinished(() => {
    database.close();
  });

  expect(Object.keys(database)).toEqual(['db', 'sqlite', 'close']);
  expect(database.sqlite.prepare<[], { value: number }>('SELECT 1 AS value').get()).toEqual({
    value: 1,
  });
  expect(fixture().measurements).toEqual([]);
});

test('Drizzle and raw queries share execution observations without SQL, parameters, or errors', () => {
  const { db, sqlite, measurements } = fixture();
  const value = 'private token never publish';
  const row = { key: 'private key', value, inserted_at: '2026-10-29', updated_at: '2026-10-29' };

  expect(db.insert(configuration).values(row).run().changes).toBe(1);
  expect(
    sqlite.prepare<[string], typeof row>('SELECT * FROM configuration WHERE key = ?').get(row.key),
  ).toEqual(row);
  expect(db.select().from(configuration).all()).toEqual([row]);
  expect(() => db.insert(configuration).values(row).run()).toThrow();
  expect(measurements.map(({ operation, failed }) => ({ operation, failed }))).toEqual([
    { operation: 'run', failed: false },
    { operation: 'get', failed: false },
    { operation: 'all', failed: false },
    { operation: 'run', failed: true },
  ]);

  for (const measurement of measurements) {
    expect(Object.keys(measurement).sort()).toEqual(['elapsedMs', 'failed', 'operation']);
    expect(Number.isFinite(measurement.elapsedMs)).toBe(true);
    expect(measurement.elapsedMs).toBeGreaterThan(0);
  }

  const serialized = JSON.stringify(measurements);

  for (const privateText of [value, row.key, 'configuration', 'SELECT', 'INSERT', 'UNIQUE']) {
    expect(serialized).not.toContain(privateText);
  }

  expect(db.select().from(configuration).all()).toEqual([row]);
});

test('durations cover native execution and failures rather than preparation or observer work', () => {
  let clock = 0;
  const measurements: Array<QueryMeasurement> = [];
  const { sqlite } = fixture((measurement) => {
    measurements.push(measurement);
    clock += 100;
  });

  vi.spyOn(performance, 'now').mockImplementation(() => clock);

  const failure = new Error('private SQL failure');

  sqlite.function('queryCost', () => {
    clock += 7;

    return 'retained';
  });
  sqlite.function('queryFailure', () => {
    clock += 11;

    throw failure;
  });

  const statement = sqlite.prepare<[], { value: string }>('SELECT queryCost() AS value');

  expect(measurements).toEqual([]);

  clock += 200;

  expect(statement.get()).toEqual({ value: 'retained' });
  expect(statement.all()).toEqual([{ value: 'retained' }]);

  try {
    sqlite.prepare('SELECT queryFailure()').get();

    expect.unreachable('native error must be preserved');
  } catch (error) {
    expect(error).toBe(failure);
  }

  expect(measurements).toEqual([
    { operation: 'get', elapsedMs: 7, failed: false },
    { operation: 'all', elapsedMs: 7, failed: false },
    { operation: 'get', elapsedMs: 11, failed: true },
  ]);
  expect(measurements.reduce((total, measurement) => total + measurement.elapsedMs, 0)).toBe(25);
  expect(Math.max(...measurements.map((measurement) => measurement.elapsedMs))).toBe(11);
});

test('SQL compilation failures are reported once without recording successful preparations', () => {
  const { sqlite, measurements } = fixture();

  sqlite.prepare('SELECT 1');

  expect(() => sqlite.prepare('SELECT privateColumn FROM privateMissingTable')).toThrow();
  expect(measurements).toEqual([
    { operation: 'prepare', elapsedMs: expect.any(Number), failed: true },
  ]);
});

test('native statement identity, bindings, fluent modes, and receiver semantics remain intact', () => {
  const { sqlite } = fixture();
  const named = sqlite.prepare<{ value: string }, { value: string }>('SELECT @value AS value');
  const row: { value: string } | undefined = named.get({ value: 'named' });

  expect(row).toEqual({ value: 'named' });

  const bound = sqlite.prepare<[value?: string], { value: string }>('SELECT ? AS value');

  expect(bound.bind('bound')).toBe(bound);
  expect(bound.get()).toEqual({ value: 'bound' });
  expect(bound.database).toBe(sqlite);
  expect(bound.source).toBe('SELECT ? AS value');
  expect(bound.reader).toBe(true);
  expect(bound.columns()).toMatchObject([{ name: 'value' }]);
  expect(bound.pluck()).toBe(bound);
  expect(bound.get()).toBe('bound');
  expect(bound.pluck(false).raw()).toBe(bound);
  expect(bound.all()).toEqual([['bound']]);
  expect(bound.raw(false).expand()).toBe(bound);
  expect(bound.get()).toEqual({ $: { value: 'bound' } });

  const integers = sqlite.prepare<[], { value: bigint }>('SELECT 9007199254740993 AS value');

  expect(integers.safeIntegers()).toBe(integers);
  expect(integers.get()).toEqual({ value: 9007199254740993n });

  const other = sqlite.prepare<{ value: string }, { value: string }>(
    'SELECT upper(@value) AS value',
  );

  expect(named.get.call(other, { value: 'receiver' })).toEqual({ value: 'RECEIVER' });
});

test('raw transaction variants preserve arguments, return values, nested savepoints, and rollback', () => {
  const { sqlite, measurements } = fixture();

  sqlite.exec('CREATE TEMP TABLE observedRows (value TEXT UNIQUE)');
  measurements.length = 0;

  const insert = sqlite.prepare<[string]>('INSERT INTO observedRows VALUES (?)');
  const transaction = sqlite.transaction((value: string) => {
    expect(sqlite.inTransaction).toBe(true);

    return insert.run(value).changes;
  });

  expect(transaction('default')).toBe(1);
  expect(transaction.deferred('deferred')).toBe(1);
  expect(transaction.immediate('immediate')).toBe(1);
  expect(transaction.exclusive('exclusive')).toBe(1);
  expect(() =>
    sqlite.transaction(() => {
      insert.run('rolled back');
      transaction('default');
    })(),
  ).toThrow();
  expect(sqlite.inTransaction).toBe(false);
  expect(measurements.filter((measurement) => measurement.operation === 'run')).toHaveLength(6);
  expect(measurements.filter((measurement) => measurement.failed)).toHaveLength(1);
  expect(
    sqlite.prepare<[], { value: string }>('SELECT value FROM observedRows ORDER BY rowid').all(),
  ).toEqual(['default', 'deferred', 'immediate', 'exclusive'].map((value) => ({ value })));
});

test('Drizzle transactions and cached statements retain all committed records and observations', () => {
  const { db, sqlite, measurements } = fixture();
  const insert = db
    .insert(configuration)
    .values({ key: 'drizzle', value: 'preserved', inserted_at: 'now', updated_at: 'now' })
    .prepare();

  expect(db.transaction(() => insert.run()).changes).toBe(1);

  const update = sqlite.prepare<[string]>(
    "UPDATE configuration SET value = ? WHERE key = 'drizzle'",
  );

  for (let index = 0; index < 100; index++) expect(update.run(String(index)).changes).toBe(1);

  expect(() =>
    db.transaction(() => {
      update.run('must roll back');
      insert.run();
    }),
  ).toThrow();
  expect(measurements).toHaveLength(103);
  expect(measurements.filter((measurement) => measurement.failed)).toHaveLength(1);
  expect(db.select({ value: configuration.value }).from(configuration).all()).toEqual([
    { value: '99' },
  ]);
});

test('iterator timing sums native steps, excludes consumer delays, and emits only at completion', () => {
  const { sqlite, measurements } = fixture();
  let clock = 0;

  vi.spyOn(performance, 'now').mockImplementation(() => clock);
  sqlite.function('queryStep', (value: number) => {
    clock += 3;

    return value;
  });

  const statement = sqlite.prepare<[], { value: number }>(
    'WITH rows(value) AS (VALUES (1), (2)) SELECT queryStep(value) AS value FROM rows',
  );
  const iterator = statement.iterate();

  expect(iterator[Symbol.iterator]()).toBe(iterator);
  expect(iterator.next()).toEqual({ value: { value: 1 }, done: false });
  expect(statement.busy).toBe(true);
  expect(measurements).toEqual([]);

  clock += 1000;

  expect(iterator.next()).toEqual({ value: { value: 2 }, done: false });

  clock += 1000;

  expect(iterator.next().done).toBe(true);
  expect(statement.busy).toBe(false);
  expect(measurements).toEqual([{ operation: 'iterate', elapsedMs: 6, failed: false }]);

  iterator.next();
  iterator.return?.();

  expect(measurements).toHaveLength(1);
});

test('iteration retains native early-return cleanup, empty results, and execution failures', () => {
  const { sqlite, measurements } = fixture();
  const statement = sqlite.prepare<[], { value: number }>('SELECT 1 AS value UNION ALL SELECT 2');

  for (const row of statement.iterate()) {
    expect(row).toEqual({ value: 1 });

    break;
  }

  expect(statement.busy).toBe(false);
  expect([...statement.iterate()]).toEqual([{ value: 1 }, { value: 2 }]);
  expect([...sqlite.prepare('SELECT 1 WHERE 0').iterate()]).toEqual([]);

  const failure = new Error('private iteration failure');

  sqlite.function('queryStep', (value: number) => {
    if (value === 2) throw failure;

    return value;
  });

  const failing = sqlite.prepare('SELECT queryStep(1) AS value UNION ALL SELECT queryStep(2)');
  const iterator = failing.iterate();

  expect(iterator.next().value).toEqual({ value: 1 });
  expect(() => iterator.next()).toThrow(failure);
  expect(failing.busy).toBe(false);

  iterator.return?.();

  expect(() => sqlite.prepare('SELECT ?').iterate()).toThrow();
  expect(measurements.map(({ operation, failed }) => ({ operation, failed }))).toEqual([
    { operation: 'iterate', failed: false },
    { operation: 'iterate', failed: false },
    { operation: 'iterate', failed: false },
    { operation: 'iterate', failed: true },
    { operation: 'iterate', failed: true },
  ]);
});

test('exec and pragma retain returns and failures and count each public execution once', () => {
  const { sqlite, measurements } = fixture();

  expect(
    sqlite.exec(
      "CREATE TEMP TABLE observedRows (value TEXT); INSERT INTO observedRows VALUES ('kept')",
    ),
  ).toBe(sqlite);
  expect(sqlite.pragma('foreign_keys', { simple: true })).toBe(1);
  expect(sqlite.pragma('foreign_keys')).toEqual([{ foreign_keys: 1 }]);
  expect(() =>
    sqlite.exec("INSERT INTO observedRows VALUES ('also kept'); SELECT privateMissingColumn"),
  ).toThrow();
  expect(() => sqlite.pragma('privateMissingPragma =')).toThrow();
  expect(measurements.map(({ operation, failed }) => ({ operation, failed }))).toEqual([
    { operation: 'exec', failed: false },
    { operation: 'pragma', failed: false },
    { operation: 'pragma', failed: false },
    { operation: 'exec', failed: true },
    { operation: 'pragma', failed: true },
  ]);
  expect(sqlite.prepare('SELECT value FROM observedRows').all()).toEqual([
    { value: 'kept' },
    { value: 'also kept' },
  ]);
});

test('observer failures cannot roll back writes or replace native errors', () => {
  const { sqlite } = fixture(() => {
    throw new Error('diagnostics offline');
  });

  sqlite.exec('CREATE TEMP TABLE observedRows (value TEXT)');

  expect(
    sqlite.transaction(() => sqlite.prepare('INSERT INTO observedRows VALUES (?)').run('kept'))()
      .changes,
  ).toBe(1);
  expect(sqlite.prepare('SELECT value FROM observedRows').get()).toEqual({ value: 'kept' });

  const failure = new Error('original failure');

  sqlite.function('queryFailure', () => {
    throw failure;
  });

  try {
    sqlite.prepare('SELECT queryFailure()').get();

    expect.unreachable('native error must be preserved');
  } catch (error) {
    expect(error).toBe(failure);
  }
});

test('opening an existing database with diagnostics preserves data and adopted table roots', () => {
  const path = join(temporaryDirectory(), 'observed.sqlite3');
  const original = openDatabase(path);

  original.sqlite
    .prepare("INSERT INTO configuration VALUES (?, ?, 'now', 'now')")
    .run('retained', 'private value');

  const roots = original.sqlite
    .prepare('SELECT name, rootpage FROM sqlite_master ORDER BY name')
    .all();

  original.close();

  const measurements: Array<QueryMeasurement> = [];
  const adopted = openDatabase(path, { onQuery: (measurement) => measurements.push(measurement) });

  onTestFinished(() => {
    adopted.close();
  });

  expect(measurements).toEqual([]);
  expect(
    adopted.sqlite.prepare('SELECT name, rootpage FROM sqlite_master ORDER BY name').all(),
  ).toEqual(roots);
  expect(adopted.db.select({ value: configuration.value }).from(configuration).all()).toEqual([
    { value: 'private value' },
  ]);
  expect(measurements).toHaveLength(2);
});
