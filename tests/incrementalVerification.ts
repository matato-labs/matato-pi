// Run: npx tsx tests/incrementalVerification.ts [browser|scenario|visibilityProbe]
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import WebSocket from 'ws';

import { applyEvent, hydrate, newView } from '../src/domain/sessions/state.ts';
import { SessionStreaming } from '../src/domain/sessions/streaming.ts';
import type { PiEvent, SessionRecord } from '../src/domain/sessions/types.ts';
import type { Snapshot } from '../src/shared/apiTypes.ts';
import { applySessionChange } from '../src/shared/sessionProtocol.ts';
import { parseSessionEvent } from '../src/shared/sessionValidation.ts';
import { createApplication } from '../src/server/bootstrap.ts';
import { createPi } from '../src/pi/index.ts';
import { createSecretStoreFixture } from './secretStoreFixture.ts';

const baselineCommit = '9bf1a68df9723bed78795510f03999e80182fc54';

const median = (values: Array<number>) =>
  values.sort((a, b) => a - b)[Math.floor(values.length / 2)]!;
const metadata: SessionRecord = {
  id: 'verify',
  agent_id: 1,
  name: 'Verification',
  status: 'working',
  session_file: null,
  pi_session_id: null,
  source: 'general',
  pinned_at: null,
  archived_at: null,
  last_activity_at: null,
  created_at: '2026-01-01',
  updated_at: '2026-01-01',
  unread_turn_ids: [],
};

async function benchmark() {
  const directory = await mkdtemp(join(tmpdir(), 'incrementalHead-'));
  try {
    const source = execFileSync('git', ['show', `${baselineCommit}:src/server/api/view.ts`], {
      encoding: 'utf8',
    });
    await writeFile(join(directory, 'view.ts'), source);
    const head: typeof import('../src/domain/sessions/presentation.ts') = await import(
      pathToFileURL(join(directory, 'view.ts')).href
    );
    console.log(
      JSON.stringify({
        head: baselineCommit,
        node: process.version,
        events: 100,
        repeats: 5,
        timing:
          'median milliseconds per 100 events; excludes initial baseline, transport, React, database and common applyEvent',
      }),
    );
    let expectedBytes: number | undefined;
    for (const count of [0, 100, 1000, 5000]) {
      const samples = Array.from({ length: 5 }, () => measure(count, head.viewSnapshot));
      expectedBytes ??= samples[0]!.newBytes;
      assert(samples.every((sample) => sample.newBytes === expectedBytes));
      console.log(
        JSON.stringify({
          historyMessages: count,
          oldBytes: samples[0]!.oldBytes,
          newBytes: samples[0]!.newBytes,
          oldServerMs: median(samples.map((s) => s.oldServer)),
          newServerMs: median(samples.map((s) => s.newServer)),
          oldClientMs: median(samples.map((s) => s.oldClient)),
          newClientMs: median(samples.map((s) => s.newClient)),
        }),
      );
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

function measure(
  count: number,
  fullView: typeof import('../src/domain/sessions/presentation.ts').viewSnapshot,
) {
  const streaming = new SessionStreaming();
  let view = hydrate(
    newView(),
    Array.from({ length: count }, () => ({ role: 'assistant', content: 'history界'.repeat(128) })),
  );
  streaming.capture(
    'verify',
    0,
    { type: 'snapshot', snapshot: { sequence: 0, view } },
    { view, queued: [] },
  );
  let client: Snapshot = { sequence: 0, view: streaming.view('verify', view), metadata };
  const history = client.view.messages;
  const result = {
    oldBytes: 0,
    newBytes: 0,
    oldServer: 0,
    newServer: 0,
    oldClient: 0,
    newClient: 0,
  };
  for (let sequence = 1; sequence <= 100; sequence++) {
    const event: PiEvent = {
      type: 'message_update',
      assistantMessageEvent: {
        type: sequence % 2 ? 'text_delta' : 'thinking_delta',
        contentIndex: sequence % 2,
        delta: 'chunk界',
      },
    };
    view = applyEvent(view, event);
    let start = performance.now();
    // HEAD lifecycle.snapshot structured-clones the view before HEAD viewSnapshot converts it.
    const oldWire = JSON.stringify({
      type: 'change',
      session_id: 'verify',
      sequence,
      metadata,
      view: fullView(structuredClone(view), { notices: [] }),
    });
    result.oldServer += performance.now() - start;
    start = performance.now();
    const change = streaming.capture(
      'verify',
      sequence,
      { type: 'event', event },
      { view, queued: [] },
    );
    const newWire = JSON.stringify({
      type: 'change',
      session_id: 'verify',
      sequence,
      change,
      metadata: streaming.metadata('verify', metadata),
    });
    result.newServer += performance.now() - start;
    result.oldBytes += Buffer.byteLength(oldWire);
    result.newBytes += Buffer.byteLength(newWire);
    start = performance.now();
    const oldClient = JSON.parse(oldWire) as Snapshot;
    result.oldClient += performance.now() - start;
    start = performance.now();
    const parsed = parseSessionEvent(newWire, 'verify');
    assert(parsed?.type === 'change');
    client = applySessionChange(client, parsed);
    result.newClient += performance.now() - start;
    assert.equal(client.view.messages, history);
    if (sequence === 100) assert.deepEqual(client.view, oldClient.view);
  }
  return result;
}

async function browserFixture() {
  const directory = await mkdtemp(join(tmpdir(), 'incrementalBrowser-'));
  const fixture = await readFile('tests/fixtures/piRpc.mjs', 'utf8');
  const replacement = `function streamReply() {
    const delta = (type, contentIndex, delta) => emit({ type: 'message_update', assistantMessageEvent: { type, contentIndex, delta } });
    emit({ type: 'message_start', message: { role: 'assistant', content: [] } });
    delta('thinking_delta', 0, 'Independent streamed thinking');
    delta('text_delta', 1, 'Independent first text');
    streamTimer = setTimeout(() => {
      delta('thinking_delta', 0, ' plus second thinking');
      delta('text_delta', 1, ' plus second text');
      emit({ type: 'message_update', assistantMessageEvent: { type: 'toolcall_start', contentIndex: 2, id: 'verifyTool', toolName: 'bash' } });
      emit({ type: 'message_update', assistantMessageEvent: { type: 'toolcall_end', contentIndex: 2, toolCall: { id: 'verifyTool', name: 'bash', arguments: { command: 'echo independent' } } } });
      emit({ type: 'tool_execution_start', toolCallId: 'verifyTool', toolName: 'bash' });
      emit({ type: 'tool_execution_update', toolCallId: 'verifyTool', partialResult: { content: [{ type: 'text', text: 'Independent tool partial' }] } });
      streamTimer = setTimeout(() => {
        emit({ type: 'tool_execution_end', toolCallId: 'verifyTool', result: { content: [{ type: 'text', text: 'Independent tool complete' }] } });
        finish({ role: 'assistant', content: [{ type: 'text', text: 'Independent final answer' }], stopReason: 'stop' });
      }, 6000);
    }, 6000);
  }

`;
  await writeFile(
    join(directory, 'pi.mjs'),
    fixture.slice(0, fixture.indexOf('function streamReply()')) +
      replacement +
      fixture.slice(fixture.indexOf('const handlers =')),
  );
  const application = createApplication({
    port: Number(process.env.VERIFY_PORT ?? 4187),
    dataDirectory: directory,
    sessionDirectory: join(directory, 'sessions'),
    uiDirectory: resolve('dist/ui'),
    startWorkers: false,
    telemetryEndpoint: '',
    secretStore: createSecretStoreFixture(),
    pi: createPi({
      executable: process.execPath,
      executableArgs: [join(directory, 'pi.mjs')],
      workingDirectory: directory,
    }),
  });
  const backend = await application.start();
  backend.services.sessions.start();
  const agent = backend.services.agents.create({ name: 'Independent verification' });
  const session = await backend.services.sessions.createForAgent(agent.id);
  backend.services.sessions.rename(session.id, 'Independent stream');
  const socket = new WebSocket(
    `${backend.url.replace('http:', 'ws:')}/api/ui/events?session_id=${session.id}`,
  );
  let snapshot: Snapshot | undefined;
  socket.on('message', (wire) => {
    const event = parseSessionEvent(wire.toString(), session.id);
    if (event?.type === 'snapshot') snapshot = event;
    if (event?.type === 'change' && snapshot) {
      snapshot = applySessionChange(snapshot, event);
      console.log('WIRE', JSON.stringify(event));
      if (
        snapshot.view.status === 'settled' &&
        snapshot.view.messages.at(-1)?.role === 'assistant'
      ) {
        assert.equal(
          snapshot.view.tools?.verifyTool?.result?.content[0]?.text,
          'Independent tool complete',
        );
        assert.deepEqual(
          snapshot.view,
          backend.services.sessions.displayView(
            session.id,
            backend.services.sessions.snapshot(session.id).view,
          ),
        );
        console.log('WIRE FINAL EQUIVALENCE PASS');
      }
    }
  });
  console.log(`Independent fixture ready: ${backend.url}/sessions/${session.id}`);
  for (const signal of ['SIGINT', 'SIGTERM'] as const)
    process.once(signal, () => {
      socket.close();
      void application
        .close()
        .then(() => rm(directory, { recursive: true, force: true }))
        .then(() => process.exit(0));
    });
}

if (['scenario', 'visibilityProbe'].includes(process.argv[2] ?? '')) {
  const probe = process.argv[2] === 'visibilityProbe';
  console.log(
    JSON.stringify(
      {
        name: probe
          ? 'Independent partial text visibility probe'
          : 'Independent thinking and final streaming smoke',
        steps: [
          { action: 'expect', text: 'Independent stream' },
          { action: 'fill', target: 'textbox "Message"', value: 'Stream parity fixture' },
          { action: 'click', target: 'button "Send"' },
          { action: 'expect', text: 'Independent streamed thinking' },
          ...(probe
            ? [{ action: 'expect', text: 'Independent first text' }]
            : [
                { action: 'expect', text: 'plus second thinking' },
                { action: 'expect', text: 'Independent final answer' },
              ]),
        ],
      },
      null,
      2,
    ),
  );
} else if (process.argv[2] === 'browser') await browserFixture();
else await benchmark();
