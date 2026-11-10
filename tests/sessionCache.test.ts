import { afterEach, expect, test, vi } from 'vitest';

import {
  createSessionCacheWriter,
  readSessionCache,
  writeSessionCache,
} from '../src/ui/hooks/sessionCache.ts';
import { sessionView } from './uiFixtures.ts';

interface CacheRow {
  id: string;
  text: string;
  savedAt: number;
  observedAt?: number;
}

function request<Result>(result: Result) {
  return { result, error: new Error('Storage failed'), onsuccess: () => {}, onerror: () => {} };
}

// Only the IndexedDB operations used by sessionCache are modeled; parsing and persistence stay real.
function fakeIndexedDb() {
  const rows = new Map<string, CacheRow>();
  const close = vi.fn();
  const failures = { open: false, read: false, write: false };
  const deleted: Array<string> = [];
  const store = {
    get(id: string) {
      const read = request(rows.get(id));
      queueMicrotask(() => (failures.read ? read.onerror() : read.onsuccess()));

      return read;
    },
    put(row: CacheRow) {
      if (!failures.write) rows.set(row.id, row);
    },
    delete(id: string) {
      deleted.push(id);
      rows.delete(id);
    },
    createIndex: vi.fn(),
    index: vi.fn(() => ({
      openKeyCursor: vi.fn(() => {
        const ordered = [...rows.values()].sort((a, b) => b.savedAt - a.savedAt);
        let index = 0;
        const cursor = request<{ key: number; primaryKey: string; continue: () => void } | null>(
          null,
        );
        const advance = () => {
          const row = ordered[index++];
          cursor.result = row
            ? { key: row.savedAt, primaryKey: row.id, continue: () => queueMicrotask(advance) }
            : null;
          cursor.onsuccess();
        };
        queueMicrotask(advance);

        return cursor;
      }),
    })),
  };
  const database = {
    close,
    onversionchange: () => {},
    createObjectStore: vi.fn(() => store),
    transaction: vi.fn(() => {
      const transaction = {
        objectStore: () => store,
        error: new Error('Quota exceeded'),
        oncomplete: () => {},
        onabort: () => {},
        onerror: () => {},
      };
      setTimeout(() => (failures.write ? transaction.onabort() : transaction.oncomplete()), 0);

      return transaction;
    }),
  };
  let initialized = false;
  const open = vi.fn(() => {
    const opening = { ...request(database), onupgradeneeded: () => {}, onblocked: () => {} };
    queueMicrotask(() => {
      if (failures.open) return opening.onerror();
      if (!initialized) {
        initialized = true;
        opening.onupgradeneeded();
      }
      opening.onsuccess();
    });

    return opening;
  });
  vi.stubGlobal('indexedDB', { open });

  return { rows, close, failures, deleted, database, store, open };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

test('the writer saves immediately and coalesces updates within a fixed window', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const cache = fakeIndexedDb();
  const writer = createSessionCacheWriter('chat');
  writer.schedule(sessionView({ messages: [{ role: 'assistant', content: 'Old' }] }));
  await vi.advanceTimersByTimeAsync(400);
  writer.schedule(sessionView({ messages: [{ role: 'assistant', content: 'Latest' }] }));
  expect(cache.open).toHaveBeenCalledOnce();
  expect(cache.rows.get('chat')?.text).toContain('Old');
  await vi.advanceTimersByTimeAsync(100);
  await vi.runAllTimersAsync();
  expect(cache.open).toHaveBeenCalledTimes(2);
  expect((await readSessionCache('chat'))?.messages).toEqual([
    { role: 'assistant', content: 'Latest' },
  ]);
});

test('the real writer flushes pending history immediately without a duplicate timer write', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const cache = fakeIndexedDb();
  const writer = createSessionCacheWriter('chat');
  writer.flush();
  expect(cache.open).not.toHaveBeenCalled();
  writer.schedule(sessionView({ messages: [{ role: 'assistant', content: 'Old' }] }));
  writer.schedule(sessionView({ messages: [{ role: 'assistant', content: 'Leaving' }] }));
  writer.flush();
  await vi.advanceTimersByTimeAsync(0);

  expect(cache.rows.get('chat')?.text).toContain('Leaving');
  expect(cache.rows.get('chat')?.text).not.toContain('Old');
  expect(cache.open).toHaveBeenCalledTimes(2);
  writer.flush();
  await vi.runAllTimersAsync();
  expect(cache.open).toHaveBeenCalledTimes(2);
  expect(cache.close).toHaveBeenCalledTimes(2);
});

test('partial-only updates do not serialize or write completed history again', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const cache = fakeIndexedDb();
  const writer = createSessionCacheWriter('chat');
  const content = vi.fn(() => 'Completed');
  const view = sessionView({
    messages: [
      {
        role: 'assistant',
        get content() {
          return content();
        },
      },
    ],
  });
  writer.schedule(view);
  await vi.runAllTimersAsync();
  const reads = content.mock.calls.length;
  for (let index = 0; index < 100; index++) {
    writer.schedule({ ...view, partial: { blocks: { 0: { type: 'text', content: `${index}` } } } });
  }
  await vi.runAllTimersAsync();
  expect(cache.open).toHaveBeenCalledOnce();
  expect(content).toHaveBeenCalledTimes(reads);
});

test('oversized history is serialized and encoded only once across spaced partial-only updates', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const cache = fakeIndexedDb();
  const writer = createSessionCacheWriter('chat');
  const view = sessionView({
    messages: [{ role: 'assistant', content: '€'.repeat(6 * 1024 * 1024) }],
  });
  const serialize = vi.spyOn(JSON, 'stringify');
  const encode = vi.spyOn(TextEncoder.prototype, 'encode');
  writer.schedule(view);
  for (let index = 0; index < 3; index++) {
    await vi.advanceTimersByTimeAsync(600);
    writer.schedule({ ...view, partial: { blocks: { 0: { type: 'text', content: `${index}` } } } });
  }
  writer.flush();
  await vi.runAllTimersAsync();

  expect(serialize).toHaveBeenCalledOnce();
  expect(encode).toHaveBeenCalledOnce();
  expect(cache.open).not.toHaveBeenCalled();
  expect(cache.rows.size).toBe(0);
});

test.each(['open', 'write'] as const)(
  'an unchanged transcript retries after a transient %s failure',
  async (failure) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const cache = fakeIndexedDb();
    cache.failures[failure] = true;
    const writer = createSessionCacheWriter('chat');
    const view = sessionView();
    writer.schedule(view);
    await vi.runAllTimersAsync();
    expect(cache.rows.size).toBe(0);
    cache.failures[failure] = false;
    writer.schedule({ ...view, partial: { blocks: { 0: { type: 'text', content: 'Retry' } } } });
    await vi.runAllTimersAsync();
    expect(cache.open).toHaveBeenCalledTimes(2);
    expect(cache.rows.has('chat')).toBe(true);
  },
);

test('round-trips only completed transcript fields and creates the cache schema', async () => {
  const cache = fakeIndexedDb();
  const view = sessionView({
    status: 'working',
    title: 'Live title',
    partial: { blocks: { 0: { type: 'text', content: 'Unfinished secret' } } },
    dialog: { id: 'dialog', method: 'confirm', title: 'Confirm' },
    tools: {
      tool: { id: 'tool', name: 'bash', args: 'pwd', status: 'done', error: false, result: null },
    },
    tool_order: ['tool'],
  });
  await writeSessionCache('chat', view);
  const restored = await readSessionCache('chat');

  expect(restored).toEqual({
    status: 'stopped',
    messages: view.messages,
    tools: view.tools,
    tool_order: ['tool'],
  });
  expect(cache.rows.get('chat')?.text).not.toContain('Unfinished secret');
  expect(cache.open).toHaveBeenCalledWith('pi-session-cache-v1', 1);
  expect(cache.database.createObjectStore).toHaveBeenCalledWith('transcripts', { keyPath: 'id' });
  expect(cache.store.createIndex).toHaveBeenCalledWith('savedAt', 'savedAt');
  expect(cache.close).toHaveBeenCalledTimes(2);
});

test.each([
  'not json',
  JSON.stringify({ type: 'snapshot', sequence: 0, session_id: 'other', view: sessionView() }),
  JSON.stringify({
    type: 'snapshot',
    sequence: 0,
    view: { status: 'stopped', messages: 'invalid' },
  }),
  JSON.stringify({ type: 'change', sequence: 1, change: { fields: { title: 'Not history' } } }),
])('ignores corrupt, mismatched, or non-snapshot records: %s', async (text) => {
  const cache = fakeIndexedDb();
  cache.rows.set('chat', { id: 'chat', text, savedAt: 1 });

  await expect(readSessionCache('chat')).resolves.toBeNull();
  expect(cache.close).toHaveBeenCalledOnce();
});

test('missing records, read errors, open errors, and unavailable IndexedDB degrade to a cache miss', async () => {
  const cache = fakeIndexedDb();
  await expect(readSessionCache('missing')).resolves.toBeNull();
  cache.failures.read = true;
  await expect(readSessionCache('chat')).resolves.toBeNull();
  expect(cache.close).toHaveBeenCalledTimes(2);
  cache.failures.open = true;
  await expect(readSessionCache('chat')).resolves.toBeNull();
  await expect(writeSessionCache('chat', sessionView())).resolves.toBe(false);
  vi.stubGlobal('indexedDB', undefined);
  await expect(readSessionCache('chat')).resolves.toBeNull();
  await expect(writeSessionCache('chat', sessionView())).resolves.toBe(false);
});

test('an aborted write does not reject and closes the database', async () => {
  const cache = fakeIndexedDb();
  cache.failures.write = true;

  await expect(writeSessionCache('chat', sessionView())).resolves.toBe(false);
  expect(cache.close).toHaveBeenCalledOnce();
  expect(cache.rows.size).toBe(0);
});

test('keeps the five most recently saved sessions and refreshes an existing session timestamp', async () => {
  const cache = fakeIndexedDb();
  for (let index = 0; index < 6; index++) {
    vi.spyOn(Date, 'now').mockReturnValue(index);
    await writeSessionCache(`chat-${index}`, sessionView());
  }
  expect([...cache.rows.keys()]).toEqual(['chat-1', 'chat-2', 'chat-3', 'chat-4', 'chat-5']);
  expect(cache.deleted).toEqual(['chat-0']);

  vi.spyOn(Date, 'now').mockReturnValue(10);
  await writeSessionCache(
    'chat-1',
    sessionView({ messages: [{ role: 'assistant', content: 'Updated' }] }),
  );
  vi.spyOn(Date, 'now').mockReturnValue(11);
  await writeSessionCache('chat-6', sessionView());
  expect(cache.rows.has('chat-1')).toBe(true);
  expect(cache.rows.has('chat-2')).toBe(false);
  expect((await readSessionCache('chat-1'))?.messages[0]?.content).toBe('Updated');
  expect(cache.rows.size).toBe(5);
});

test('skips oversized UTF-8 transcripts before opening storage', async () => {
  const cache = fakeIndexedDb();
  await expect(
    writeSessionCache(
      'chat',
      sessionView({ messages: [{ role: 'assistant', content: '€'.repeat(6 * 1024 * 1024) }] }),
    ),
  ).resolves.toBe('oversized');

  expect(cache.open).not.toHaveBeenCalled();
  expect(cache.rows.size).toBe(0);
});
