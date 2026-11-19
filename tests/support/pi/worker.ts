import { randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { setTimeout } from 'node:timers/promises';

import type {
  DialogResponse,
  JsonObject,
  Message,
  RpcData,
  ThinkingLevel,
} from '../../../src/domain/sessions/types.ts';
import { mockModel, type MockCommand, type MockTurn, type PiScenario } from './scenario.ts';
import { performRequests, performTools } from './requests.ts';
import { writeWire } from './wire.ts';

function argument(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  return index === -1 ? undefined : process.argv[index + 1];
}

const configured = JSON.parse(readFileSync(argument('--mock-scenario')!, 'utf8')) as PiScenario;
const applicationSessionId = process.env.MATATO_PI_SESSION_ID ?? null;
const scenario = { ...configured, ...configured.sessions?.[applicationSessionId ?? ''] };
const logPath = argument('--mock-log')!;
const sessionFile = argument('--session');
const entries = sessionFile
  ? readFileSync(sessionFile, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as JsonObject)
  : [];
const sessionId = typeof entries[0]?.id === 'string' ? entries[0].id : null;
const messages = entries
  .filter((entry) => entry.type === 'message')
  .map((entry) => entry.message as Message);
const lastEntry = entries.at(-1);
let parentId =
  lastEntry?.type !== 'session' && typeof lastEntry?.id === 'string' ? lastEntry.id : null;
let turnIndex = 0;
let active: MockTurn | undefined;
let model = scenario.models?.[0] ?? mockModel;
let thinkingLevel = (argument('--thinking') ?? 'off') as ThinkingLevel;

function emit(record: object): void {
  process.stdout.write(`${JSON.stringify(record)}\n`);
}

function log(record: object): void {
  appendFileSync(logPath, `${JSON.stringify(record)}\n`);
}

function respond(command: MockCommand, data: RpcData = {}): void {
  emit({ type: 'response', command: command.type, id: command.id, success: true, data });
}

function save(message: Message): void {
  const entry = { type: 'message', id: randomUUID(), parentId, message };
  messages.push(message);
  if (sessionFile)
    appendFileSync(
      sessionFile,
      `${JSON.stringify({ ...entry, timestamp: new Date().toISOString() })}\n`,
    );
  parentId = entry.id;
}

async function finish(turn: MockTurn): Promise<void> {
  const text = turn.text ?? 'Mock Pi response';
  const message: Message = {
    role: 'assistant',
    content: [{ type: 'text', text }],
    stopReason: 'stop',
  };
  const records = [
    { type: 'message_start', message: { ...message, content: [] } },
    {
      type: 'message_update',
      assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: text },
    },
    { type: 'message_end', message },
    { type: 'agent_end' },
    { type: 'agent_settled' },
  ];
  if (turn.wire) {
    save(message);
    await writeWire(records, turn.wire);
  } else {
    records.slice(0, 2).forEach(emit);
    save(message);
    records.slice(2).forEach(emit);
  }
  active = undefined;
}

async function prompt(
  command: Extract<MockCommand, { type: 'prompt' | 'steer' | 'follow_up' }>,
): Promise<void> {
  const turn = scenario.turns?.[turnIndex++] ?? {};
  if (turn.exitCode !== undefined) process.exit(turn.exitCode);
  if (turn.error) {
    emit({ type: 'response', id: command.id, success: false, error: turn.error });
    return;
  }

  active = turn;
  if (!turn.dropAcknowledgement) respond(command, { disposition: 'started' });
  emit({ type: 'agent_start' });
  const message: Message = { role: 'user', content: command.message };
  save(message);
  emit({ type: 'message_end', message });
  for (const event of turn.events ?? []) emit(event);
  await performTools(turn.tools, log);
  if (turn.requests?.length) await performRequests(turn.requests, log);
  await Promise.all(
    (turn.concurrentRequests ?? []).map((request) => performRequests([request], log)),
  );
  if (turn.wire === 'malformedJson') return writeWire([], turn.wire);
  if (!turn.hold) await finish(turn);
}

async function waitForDiscovery(command: MockCommand): Promise<void> {
  if (command.type !== 'get_state' || !scenario.discoveryGate) return;

  const deadline = Date.now() + 5000;
  while (!existsSync(scenario.discoveryGate)) {
    if (Date.now() >= deadline) throw new Error('Discovery gate was not released');
    await setTimeout(10);
  }
}

async function handle(command: MockCommand): Promise<void> {
  log({ type: 'command', pid: process.pid, command });
  await waitForDiscovery(command);
  const override = scenario.responses?.[command.type];
  if (override) {
    emit({ type: 'response', command: command.type, id: command.id, ...override });
    return;
  }
  if (command.type === 'prompt' || command.type === 'steer' || command.type === 'follow_up')
    return prompt(command);
  if (command.type === 'abort') {
    active = undefined;
    emit({ type: 'agent_settled', aborted: true });
    return respond(command);
  }
  const result = commandData(command);
  if (result) return respond(command, result);
  emit({
    type: 'response',
    id: command.id,
    success: false,
    error: `Unsupported mock command: ${command.type}`,
  });
}

function commandData(command: MockCommand): RpcData | undefined {
  if (command.type === 'set_model') model = { provider: command.provider, id: command.modelId };
  if (command.type === 'set_thinking_level') thinkingLevel = command.level;

  const data: Partial<Record<MockCommand['type'], RpcData>> = {
    get_state: {
      sessionFile,
      ...(sessionId ? { sessionId } : {}),
      isStreaming: Boolean(active),
      isCompacting: false,
      model,
      thinkingLevel,
    },
    get_messages: { messages },
    get_commands: { commands: [] },
    get_available_models: { models: scenario.models ?? [mockModel] },
    get_available_thinking_levels: { levels: ['off', 'high'] },
    set_model: { ...model },
    set_thinking_level: { level: thinkingLevel },
    set_session_name: {},
  };
  return data[command.type];
}

log({
  type: 'start',
  pid: process.pid,
  args: process.argv.slice(2),
  sessionId: applicationSessionId,
});

function failWorker(error: Error): void {
  process.stderr.write(`${error.message}\n`);
  process.exit(1);
}

process.stdout.on('error', failWorker);
const input = createInterface({ input: process.stdin });
input.on('line', (line) => {
  const command = JSON.parse(line) as MockCommand | DialogResponse;
  if (command.type === 'extension_ui_response') {
    if (active) void finish(active).catch(failWorker);
    return;
  }
  void handle(command).catch(failWorker);
});
input.on('close', () => {
  if (!active?.finishOnClose) process.exit(0);

  void finish(active)
    .then(() => process.stdout.write('', () => process.exit(0)))
    .catch(failWorker);
});
