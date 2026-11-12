import type { RawData, WebSocket } from 'ws';
import { expect, test, vi } from 'vitest';

import { applySessionChange } from '../src/shared/sessionProtocol.ts';
import { parseSessionEvent } from '../src/shared/sessionValidation.ts';

import type { Sessions } from '../src/domain/sessions/index.ts';
import type { PiEvent, RuntimeStart, SessionListener } from '../src/domain/sessions/types.ts';
import type { Snapshot, SnapshotEvent } from '../src/ui/apiTypes.ts';
import { createSnapshots, sendSnapshot, type LiveSocket } from '../src/server/api/events.ts';
import { apiFixture } from './apiFixture.ts';
import { sessionMetadata } from '../src/server/api/sessionMetadata.ts';

function nextFrame(socket: WebSocket): Promise<SnapshotEvent> {
  return new Promise((resolve) =>
    socket.once('message', (data: RawData) =>
      resolve(JSON.parse(data.toString()) as SnapshotEvent),
    ),
  );
}

async function openEvents(app: Awaited<ReturnType<typeof apiFixture>>['app'], sessionId: string) {
  let first!: Promise<SnapshotEvent>;
  const socket = await app.injectWS(
    `/api/ui/events?session_id=${sessionId}`,
    {},
    {
      onInit: (client) => {
        first = nextFrame(client);
      },
    },
  );

  return { socket, first };
}

async function closeEvents(app: Awaited<ReturnType<typeof apiFixture>>['app'], socket: WebSocket) {
  const closed = new Promise<void>((resolve) => socket.once('close', () => resolve()));
  const serverSocket = [...app.websocketServer.clients][0];

  socket.close();
  serverSocket.terminate();
  await closed;
}

type EmitEvent = (event: PiEvent) => Promise<Extract<SnapshotEvent, { type: 'change' }>>;

async function streamText(emit: EmitEvent): Promise<void> {
  await emit({ type: 'agent_start' });
  await emit({ type: 'message_start', message: { role: 'assistant' } });
  await emit({
    type: 'message_update',
    assistantMessageEvent: { type: 'text_start', contentIndex: 0 },
  });
  await emit({
    type: 'message_update',
    assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: 'Hello' },
  });
  const text = await emit({
    type: 'message_update',
    assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: ' 世界' },
  });

  expect(text.change.partial?.blocks[0]).toEqual({ type: 'text', delta: ' 世界' });

  await emit({
    type: 'message_update',
    assistantMessageEvent: { type: 'thinking_delta', contentIndex: 1, delta: 'Reason' },
  });
  await emit({
    type: 'message_update',
    assistantMessageEvent: { type: 'thinking_end', contentIndex: 1, content: 'Final reasoning' },
  });
}

async function streamTools(emit: EmitEvent): Promise<void> {
  await emit({
    type: 'message_update',
    assistantMessageEvent: {
      type: 'toolcall_start',
      contentIndex: 2,
      id: 'tool',
      toolName: 'bash',
    },
  });
  const args = await emit({
    type: 'message_update',
    assistantMessageEvent: { type: 'toolcall_delta', contentIndex: 2, delta: '{"command":' },
  });

  expect(args.change).not.toHaveProperty('tools');
  expect(args.change.partial?.blocks).toEqual({});

  await emit({
    type: 'message_update',
    assistantMessageEvent: {
      type: 'toolcall_end',
      contentIndex: 2,
      toolCall: { id: 'tool', name: 'bash', arguments: { command: 'pwd' } },
    },
  });
  await emit({
    type: 'message_end',
    message: {
      role: 'assistant',
      content: [
        { type: 'text', text: 'Hello 世界' },
        { type: 'toolCall', id: 'tool', name: 'bash', arguments: { command: 'pwd' } },
      ],
    },
  });
  await emit({ type: 'tool_execution_start', toolCallId: 'tool', toolName: 'bash' });
  await emit({
    type: 'tool_execution_update',
    toolCallId: 'tool',
    partialResult: { content: [{ type: 'text', text: '/tmp' }] },
  });
  const result = await emit({
    type: 'tool_execution_update',
    toolCallId: 'tool',
    partialResult: { content: [{ type: 'text', text: '/tmp/work' }] },
  });

  expect(result.change).not.toHaveProperty('tools');

  await emit({
    type: 'tool_execution_end',
    toolCallId: 'tool',
    result: { content: [{ type: 'text', text: '/tmp/work' }] },
  });
}

async function streamHints(emit: EmitEvent): Promise<void> {
  for (const event of [
    { type: 'extension_ui_request', id: 'editor', method: 'set_editor_text', text: 'Draft' },
    { type: 'extension_ui_request', id: 'title', method: 'setTitle', title: 'Title' },
    {
      type: 'extension_ui_request',
      id: 'status',
      method: 'setStatus',
      statusKey: 'work',
      statusText: 'Busy',
    },
    {
      type: 'extension_ui_request',
      id: 'widget',
      method: 'setWidget',
      widgetKey: 'work',
      widgetLines: ['Line'],
    },
    {
      type: 'extension_ui_request',
      id: 'notice',
      method: 'notify',
      message: 'Warning',
      notifyType: 'warning',
    },
    { type: 'extension_ui_request', id: 'confirm', method: 'confirm', title: 'Continue?' },
  ] satisfies Array<PiEvent>)
    await emit(event);
}

type ApplyNext = (work: () => void | Promise<void>) => ReturnType<EmitEvent>;

async function streamCommands(sessions: Sessions, id: string, applyNext: ApplyNext): Promise<void> {
  await applyNext(() =>
    sessions.respond(id, {
      type: 'extension_ui_response',
      id: 'confirm',
      confirmed: true,
    }),
  );
  await applyNext(() => {
    sessions.rename(id, 'Renamed');
  });
  await applyNext(async () => {
    await sessions.command(id, { type: 'set_thinking_level', level: 'high' });
  });
}

test('normal streaming sends semantic deltas and reproduces the authoritative view without snapshot reads', async () => {
  const { app, services, pi, repository } = await apiFixture();
  const start = vi.spyOn(pi, 'start');
  const session = await services.sessions.createForAgent(
    services.agents.create({ name: 'Events fixture' }).id,
  );
  const runtime = start.mock.calls[0]![0] as RuntimeStart;
  const readSnapshot = services.sessions.snapshot;
  const snapshotReads = vi.spyOn(services.sessions, 'snapshot');
  const { socket, first } = await openEvents(app, session.id);
  const initial = await first;

  expect(initial.type).toBe('snapshot');
  if (initial.type !== 'snapshot') throw new Error('Missing baseline');

  let current: Snapshot = initial;
  const frames: Array<SnapshotEvent> = [];

  socket.on('message', (data: RawData) => {
    const frame = parseSessionEvent(data.toString(), session.id);

    if (frame) frames.push(frame);
  });
  snapshotReads.mockClear();

  const applyNext = async (work: () => void | Promise<void>) => {
    const next = nextFrame(socket);

    await work();

    const frame = await next;

    expect(frame.type).toBe('change');
    if (frame.type !== 'change') throw new Error('Expected an incremental change');

    current = applySessionChange(current, frame);
    const authoritative = readSnapshot(session.id);

    expect(current.view).toEqual(services.sessions.displayView(session.id, authoritative.view));
    expect(current.metadata).toEqual(sessionMetadata(services.sessions.get(session.id)!));
    expect(current.sequence).toBe(authoritative.sequence);

    return frame;
  };
  const emit = (event: PiEvent) => applyNext(() => runtime.onEvent(event));

  await streamText(emit);
  await streamTools(emit);
  await emit({ type: 'queue_update', steering: ['Steer'], followUp: ['Runtime next'] });
  await applyNext(() => {
    services.sessions.submitTurn(session.id, 'queued-web', 'web', { message: 'Durable next' });
  });

  expect(current.view.queue).toEqual({
    steering: ['Steer'],
    followUp: ['Runtime next', 'Durable next'],
  });

  await streamHints(emit);

  await streamCommands(services.sessions, session.id, applyNext);
  await emit({ type: 'extension_error', error: 'Extension failed' });

  const writes = vi.spyOn(repository, 'update');
  await emit({
    type: 'message_update',
    assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: 'Unchanged status' },
  });

  expect(writes).not.toHaveBeenCalled();

  const process = start.mock.results[0]!.value;
  vi.spyOn(process, 'request').mockResolvedValueOnce({
    type: 'response',
    success: false,
    error: 'Rejected',
  });
  await applyNext(async () => {
    await services.sessions.command(session.id, { type: 'set_thinking_level', level: 'low' });
  });
  expect(current.view.error).toBe('Rejected');
  await applyNext(() => runtime.onFailure?.('Transport failed'));
  expect(current.view.status).toBe('interrupted');
  const exited = nextFrame(socket);
  runtime.onExit('Process exited');
  expect(await exited).toMatchObject({
    type: 'change',
    change: { fields: { error: 'Process exited' } },
  });
  expect(snapshotReads).not.toHaveBeenCalled();
  expect(frames.every((frame) => !('view' in frame))).toBe(true);

  await closeEvents(app, socket);
});

test('delayed updates retain captured state and recovery uses the actual snapshot sequence', async () => {
  const { app, services } = await apiFixture();
  const session = await services.sessions.createForAgent(
    services.agents.create({ name: 'Delayed' }).id,
    { start: false },
  );
  let snapshot = services.sessions.snapshot(session.id);
  const reads = vi.spyOn(services.sessions, 'snapshot').mockImplementation(() => snapshot);
  let listener: SessionListener = () => {};
  const unsubscribe = vi.fn();

  vi.spyOn(services.sessions, 'subscribe').mockImplementation((_id, callback) => {
    listener = callback;

    return unsubscribe;
  });

  const { socket, first } = await openEvents(app, session.id);

  await first;
  reads.mockClear();
  snapshot = { sequence: 7, view: { ...snapshot.view, title: 'Future' } };

  const change = nextFrame(socket);
  await listener({
    sessionId: session.id,
    sequence: 1,
    update: { type: 'view_changed' },
    change: { fields: { title: 'Captured' } },
  });

  expect(await change).toMatchObject({
    type: 'change',
    sequence: 1,
    change: { fields: { title: 'Captured' } },
  });
  expect(reads).not.toHaveBeenCalled();

  const recovery = nextFrame(socket);
  await listener({ sessionId: session.id, sequence: 4, update: { type: 'resync' } });

  expect(await recovery).toMatchObject({
    type: 'snapshot',
    sequence: 7,
    view: { title: 'Future' },
  });
  await listener({
    sessionId: session.id,
    sequence: 5,
    update: { type: 'view_changed' },
    change: { fields: { title: 'Stale' } },
  });

  expect(reads).toHaveBeenCalledOnce();
  await closeEvents(app, socket);

  expect(unsubscribe).toHaveBeenCalledOnce();
});

test('slow and oversized websocket consumers are closed rather than buffered without bounds', async () => {
  const { services } = await apiFixture();
  const session = await services.sessions.createForAgent(
    services.agents.create({ name: 'Events fixture' }).id,
    {
      start: false,
    },
  );
  const snapshot = createSnapshots(services.sessions).get(session.id) satisfies Snapshot;
  const socket: LiveSocket = {
    readyState: 1,
    bufferedAmount: 8 * 1024 * 1024,
    send: vi.fn(),
    close: vi.fn(),
    terminate: vi.fn(),
  };

  await sendSnapshot(socket, { ...snapshot, type: 'snapshot', session_id: session.id });

  expect(socket.send).not.toHaveBeenCalled();
  expect(socket.close).toHaveBeenCalledWith(1013, 'Reconnect to resynchronize');
  expect(socket.terminate).toHaveBeenCalledOnce();
});
