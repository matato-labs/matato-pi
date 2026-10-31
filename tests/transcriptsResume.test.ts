import { afterEach, expect, test, vi } from 'vitest';

import { appendFileSync, readFileSync } from 'node:fs';

import type {
  JsonValue,
  PiPort,
  RpcCommand,
  RpcData,
  RpcResponse,
} from '../src/domain/sessions/index.js';
import { PiProcess } from '../src/pi/process.js';
import { sessionFixture } from './sessionsFixture.js';

const fixtures: Array<ReturnType<typeof sessionFixture>> = [];

afterEach(async () => {
  await Promise.all(fixtures.splice(0).map((value) => value.close()));
});

function fixture() {
  const state: RpcData = {};
  const requested = vi.fn<(command: RpcCommand) => void>();
  const pi: PiPort = {
    close: async () => {},
    discoverModels: async () => [],
    start: (options) => ({
      request: async (command): Promise<RpcResponse> => {
        requested(command);

        if (command.type === 'get_state')
          return {
            type: 'response',
            success: true,
            data: {
              sessionFile: options.session.session_file,
              sessionId: options.session.pi_session_id!,
              ...state,
            },
          };
        if (command.type === 'get_messages')
          return {
            type: 'response',
            success: true,
            data: { messages: [{ role: 'user', content: 'live initial' }] },
          };

        return {
          type: 'response',
          success: true,
          data: { commands: [{ name: 'fixture:command' }] },
        };
      },
      respond: async () => {},
      setGeneration: () => {},
      stop: async () => options.onExit('Stopped'),
    }),
  };
  const value = sessionFixture({ pi, autoStart: false });

  fixtures.push(value);

  return { ...value, state, requested };
}

const message = (id: string, parentId: string | null, content: string): JsonValue => ({
  type: 'message',
  id,
  parentId,
  message: { role: 'assistant', content: [{ type: 'text', text: content }] },
});

test('a new transcript still discovers live initial messages and commands', async () => {
  const { sessions, requested } = fixture();
  const session = await sessions.create();

  expect(sessions.snapshot(session.id).view).toMatchObject({
    messages: [{ role: 'user', content: 'live initial' }],
    commands: [{ name: 'fixture:command' }],
    status: 'settled',
  });
  expect(requested.mock.calls.map(([command]) => command.type)).toEqual([
    'get_state',
    'get_messages',
    'get_commands',
  ]);
});

test.each(['compaction', 'branch_summary'])(
  'resume uses the saved branch through %s, not native compacted context, and keeps discovered state authoritative',
  async (type) => {
    const { sessions, transcripts, state, requested } = fixture();
    const session = await sessions.create();

    await sessions.stop(session.id);

    const file = session.session_file!;
    const entries: Array<JsonValue> = [
      message('root', null, 'root'),
      {
        type: 'model_change',
        id: 'model',
        parentId: 'root',
        provider: 'fixture',
        modelId: 'saved-model',
      },
      { type: 'thinking_level_change', id: 'thinking', parentId: 'model', thinkingLevel: 'low' },
      message('abandoned', 'thinking', 'abandoned'),
      {
        type,
        id: 'summary',
        parentId: type === 'compaction' ? 'abandoned' : 'thinking',
        summary: 'Native context summary',
        firstKeptEntryId: 'abandoned',
        tokensBefore: 1000,
        fromId: 'abandoned',
      },
      message('selected', 'summary', 'selected'),
    ];

    appendFileSync(file, entries.map((entry) => JSON.stringify(entry)).join('\n') + '\n');

    const before = readFileSync(file, 'utf8');
    const offline = sessions.snapshot(session.id).view;

    expect(offline.model?.id).toBe('saved-model');
    expect(offline.thinking_level).toBe('low');
    expect(offline.messages.map((entry) => entry.content)).toEqual(
      (type === 'compaction' ? ['root', 'abandoned', 'selected'] : ['root', 'selected']).map(
        (text) => [{ type: 'text', text }],
      ),
    );

    Object.assign(state, {
      model: { id: 'live-model', provider: 'fixture' },
      thinkingLevel: 'high',
      isCompacting: type === 'compaction',
      isStreaming: type === 'branch_summary',
    });
    requested.mockClear();

    const read = vi.spyOn(transcripts, 'read');
    const opened = await sessions.open(session.id);

    expect(read).toHaveBeenCalledTimes(1);
    expect(opened.view.messages).toEqual(offline.messages);
    expect(opened.view).toMatchObject({
      model: state.model,
      thinking_level: 'high',
      status: type === 'compaction' ? 'compacting' : 'working',
      commands: [{ name: 'fixture:command' }],
      session_file: file,
      session_id: session.pi_session_id,
    });
    expect(requested.mock.calls.map(([command]) => command.type)).toEqual([
      'get_state',
      'get_commands',
    ]);
    expect(readFileSync(file, 'utf8')).toBe(before);

    await sessions.stop(session.id);
    appendFileSync(file, JSON.stringify(message('new-branch', 'root', 'new branch')) + '\n');

    expect((await sessions.open(session.id)).view.messages.map((entry) => entry.content)).toEqual([
      [{ type: 'text', text: 'root' }],
      [{ type: 'text', text: 'new branch' }],
    ]);
    expect(requested.mock.calls.some(([command]) => command.type === 'get_messages')).toBe(false);
  },
);

test.each(['sessionId', 'sessionFile'] as const)(
  'saved history does not bypass discovered %s validation',
  async (key) => {
    const { sessions, state, requested } = fixture();
    const session = await sessions.create();
    const other = await sessions.create();

    await sessions.stop(session.id);

    const file = session.session_file!;
    const before = readFileSync(file, 'utf8');

    state[key] = key === 'sessionId' ? 'not-the-owned-id' : other.session_file!;
    requested.mockClear();

    await expect(sessions.open(session.id)).rejects.toThrow(
      key === 'sessionId'
        ? 'Pi changed the session identity'
        : 'Pi changed the session transcript identity',
    );
    expect(requested.mock.calls.map(([command]) => command.type)).toEqual(['get_state']);
    expect(readFileSync(file, 'utf8')).toBe(before);
    expect(sessions.get(session.id)).toMatchObject({
      session_file: file,
      pi_session_id: session.pi_session_id,
    });
  },
);

test('an individual live event above 16 MiB still fails closed before public-view capping', async () => {
  const onEvent = vi.fn();
  const onFailure = vi.fn();
  const child = new PiProcess({
    executable: process.execPath,
    args: [
      '-e',
      `process.stdin.once('data', () => process.stdout.write(JSON.stringify({
        type: 'message_end', message: { role: 'assistant', content: 'x'.repeat(16_777_216) }
      }) + '\\n'));`,
    ],
    cwd: process.cwd(),
    environment: {},
    timeoutMs: 10_000,
    shutdownGraceMs: 10,
    onEvent,
    onFailure,
    onExit: () => {},
  });

  try {
    await expect(child.request({ type: 'get_state' })).rejects.toThrow('overlong protocol record');
    expect(onEvent).not.toHaveBeenCalled();
    expect(onFailure).toHaveBeenCalledTimes(1);
    await expect(child.request({ type: 'get_state' })).rejects.toThrow('overlong protocol record');
  } finally {
    await child.stop();
  }
});
