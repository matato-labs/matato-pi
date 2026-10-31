import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import * as filesystem from 'node:fs';
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { JsonValue, Session } from '../src/domain/sessions/index.js';
import { createTranscripts } from '../src/storage/transcripts.js';

vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<typeof filesystem>();

  return { ...fs, readSync: vi.fn(fs.readSync), readFileSync: vi.fn(fs.readFileSync) };
});

const roots: Array<string> = [];
const header = { type: 'session', version: 3, id: 'saved-pi-id' };

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'transcripts-'));

  roots.push(root);

  const sessionRoot = join(root, 'history');

  mkdirSync(sessionRoot);

  const transcripts = createTranscripts({ sessionRoot, storageRoot: root });
  const file = transcripts.create('abcdefghijkl', header.id);
  const session: Session = {
    id: 'abcdefghijkl',
    name: 'Bot',
    session_file: file,
    pi_session_id: header.id,
    agent_id: 1,
    source: 'general',
    status: 'stopped',
    pinned_at: null,
    archived_at: null,
    last_activity_at: null,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
  };

  return {
    file,
    session,
    read: () => transcripts.read(session),
    save: (entries: Array<JsonValue>) =>
      writeFileSync(file, entries.map((entry) => JSON.stringify(entry)).join('\n') + '\n'),
  };
}

const message = (id: string, parentId: string | null, content: string): JsonValue => ({
  type: 'message',
  id,
  parentId,
  message: { role: 'assistant', content },
});

beforeEach(() => vi.clearAllMocks());

afterEach(() => roots.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true })));

test('reads a growing chain above 32 MiB in bounded chunks and retains every capped branch message without writing', () => {
  const value = fixture();

  for (let index = 0; index < 680; index++)
    appendFileSync(
      value.file,
      JSON.stringify(
        message(`m${index}`, index ? `m${index - 1}` : null, `${index}:` + 'x'.repeat(50_000)),
      ) + '\n',
    );

  const before = statSync(value.file);

  expect(before.size).toBeGreaterThan(33_554_432);

  const view = value.read();

  expect(view.messages).toHaveLength(680);
  expect(view.messages[0]?.content).toBe('0:' + 'x'.repeat(23_998));
  expect(view.messages[679]?.content).toBe('679:' + 'x'.repeat(23_996));
  expect(view.session_id).toBe(header.id);
  expect(view.status).toBe('stopped');
  expect(readFileSync).not.toHaveBeenCalled();
  expect(vi.mocked(readSync).mock.calls.every(([, buffer]) => buffer.byteLength <= 65_536)).toBe(
    true,
  );
  expect(statSync(value.file)).toMatchObject({ size: before.size, mtimeMs: before.mtimeMs });

  appendFileSync(value.file, JSON.stringify(message('selected', 'm0', 'selected')) + '\n');
  vi.clearAllMocks();

  const selected = value.read();

  expect(selected.messages.map((entry) => entry.content)).toEqual([
    '0:' + 'x'.repeat(23_998),
    'selected',
  ]);
  expect(readSync).toHaveBeenCalledTimes(Math.ceil(statSync(value.file).size / 65_536) + 2);
});

test.each([2, 3])(
  'version %i restores only the final persisted branch and its model and thinking level',
  (version) => {
    const value = fixture();

    value.save([
      { ...header, version },
      message('root', null, 'root'),
      {
        type: 'model_change',
        id: 'model',
        parentId: 'root',
        provider: 'fixture',
        modelId: 'selected',
      },
      { type: 'thinking_level_change', id: 'thinking', parentId: 'model', thinkingLevel: 'high' },
      message('abandoned', 'thinking', 'abandoned'),
      {
        type: 'model_change',
        id: 'unused',
        parentId: 'abandoned',
        provider: 'fixture',
        modelId: 'unused',
      },
      message('leaf', 'thinking', 'selected'),
    ]);

    const view = value.read();

    expect(view.messages.map((entry) => entry.content)).toEqual(['root', 'selected']);
    expect(view.model).toEqual({ provider: 'fixture', id: 'selected' });
    expect(view.thinking_level).toBe('high');
  },
);

test.each([
  ['mismatched ownership', [{ ...header, id: 'other' }]],
  ['unsupported version', [{ ...header, version: 4 }]],
  ['missing header', [message('root', null, 'root')]],
  [
    'duplicate IDs on abandoned branches',
    [
      header,
      message('bad', null, 'one'),
      message('bad', null, 'two'),
      message('leaf', null, 'selected'),
    ],
  ],
  [
    'cycle on an abandoned branch',
    [header, message('a', 'b', 'one'), message('b', 'a', 'two'), message('leaf', null, 'selected')],
  ],
  [
    'missing parent on an abandoned branch',
    [header, message('bad', 'absent', 'bad'), message('leaf', null, 'selected')],
  ],
  ['missing ID', [header, { type: 'message', message: { role: 'assistant', content: 'bad' } }]],
  ['empty ID', [header, message('', null, 'bad')]],
  ['invalid parent type', [header, { type: 'message', id: 'bad', parentId: 7 }]],
  ['empty parent ID', [header, message('bad', '', 'bad')]],
  ['invalid entry type', [header, { type: 7 }]],
  ['invalid entry shape', [header, []]],
] satisfies Array<[string, Array<JsonValue>]>)(
  'rejects %s without changing the transcript',
  (_name, entries) => {
    const value = fixture();

    value.save(entries);

    const before = statSync(value.file);

    expect(value.read).toThrow('Saved transcript is unavailable or invalid');
    expect(statSync(value.file)).toMatchObject({ size: before.size, mtimeMs: before.mtimeMs });
  },
);

test('checks invalid JSON even on an abandoned branch and accepts forward parent references in an acyclic tree', () => {
  const value = fixture();

  value.save([
    header,
    message('early', 'root', 'earlier child'),
    message('root', null, 'root'),
    message('last', 'early', 'last'),
  ]);

  expect(value.read().messages.map((entry) => entry.content)).toEqual([
    'root',
    'earlier child',
    'last',
  ]);

  appendFileSync(value.file, '{broken}\n' + JSON.stringify(message('valid', null, 'valid')) + '\n');

  expect(value.read).toThrow('invalid');
});

test('preserves UTF-8 across chunks, CRLF, blank lines and an unterminated final record', () => {
  const value = fixture();
  const text = 'é'.repeat(32_750) + '🙂tail';

  writeFileSync(
    value.file,
    `\r\n${JSON.stringify(header)}\r\n \t\r\n${JSON.stringify(message('large', null, text))}\r\n${JSON.stringify(message('leaf', 'large', '末尾🙂'))}`,
  );

  expect(value.read().messages.map((entry) => entry.content)).toEqual([
    'é'.repeat(12_000),
    '末尾🙂',
  ]);
});

test('keeps legacy version 1 chronological records without tree IDs and preserves interrupted state', () => {
  const value = fixture();

  value.save([
    { ...header, version: 1 },
    { type: 'message', message: { role: 'user', content: 'first' } },
    { type: 'message', message: { role: 'assistant', content: 'second' } },
  ]);
  value.session.status = 'working';

  expect(value.read()).toMatchObject({
    status: 'interrupted',
    interrupted: true,
    messages: [{ content: 'first' }, { content: 'second' }],
  });
});

test('retains supported large image records while omitting image data and capping tools in the public view', () => {
  const value = fixture();

  value.save([
    header,
    {
      type: 'message',
      id: 'image',
      parentId: null,
      message: {
        role: 'user',
        content: [{ type: 'image', data: 'x'.repeat(14_000_000), mimeType: 'image/png' }],
      },
    },
    {
      type: 'message',
      id: 'call',
      parentId: 'image',
      message: {
        role: 'assistant',
        content: [
          {
            type: 'toolCall',
            id: 'tool',
            name: 'exec',
            arguments: { command: 'x'.repeat(50_000) },
          },
        ],
      },
    },
    {
      type: 'message',
      id: 'result',
      parentId: 'call',
      message: {
        role: 'toolResult',
        toolCallId: 'tool',
        content: [{ type: 'text', text: 'y'.repeat(50_000) }],
      },
    },
  ]);

  const view = value.read();

  expect(view.messages[0]?.content).toEqual([]);
  expect(view.tools['tool']?.args).toHaveLength(24_000);
  expect(view.tools['tool']?.result?.content).toEqual([{ type: 'text', text: 'y'.repeat(24_000) }]);
});

test.each([33_554_432, 33_554_433])('bounds each record at 32 MiB: %i bytes', (size) => {
  const value = fixture();
  const record = { type: 'custom', id: 'large', parentId: null, data: '' };

  record.data = 'x'.repeat(size - JSON.stringify(record).length);
  appendFileSync(value.file, JSON.stringify(record) + '\n');

  const before = statSync(value.file);

  if (size === 33_554_432) expect(value.read().messages).toEqual([]);
  else expect(value.read).toThrow('invalid');

  expect(statSync(value.file)).toMatchObject({ size: before.size, mtimeMs: before.mtimeMs });
});
