import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';

const fileIndex = process.argv.indexOf('--session');
const file = fileIndex >= 0 ? process.argv[fileIndex + 1] : null;
const entries = file ? readFileSync(file, 'utf8').trim().split('\n').map(JSON.parse) : [];

if (process.env.FIXTURE_ENV)
  writeFileSync(
    process.env.FIXTURE_ENV,
    JSON.stringify({
      environment: process.env,
      arguments: process.argv.slice(2),
      cwd: process.cwd(),
    }),
  );

const header = entries[0];
const messages = entries.filter((entry) => entry.type === 'message').map((entry) => entry.message);
let parent = entries.at(-1)?.type === 'session' ? null : entries.at(-1)?.id;
const emit = (value) => process.stdout.write(JSON.stringify(value) + '\n');
const respond = (cmd, data = {}) => emit({ type: 'response', id: cmd.id, success: true, data });

function save(message) {
  messages.push(message);

  if (!file) return;

  const id = randomUUID();

  appendFileSync(
    file,
    JSON.stringify({
      type: 'message',
      id,
      parentId: parent,
      timestamp: new Date().toISOString(),
      message,
    }) + '\n',
  );
  parent = id;
}

function finish(reason = 'stop') {
  const message = {
    role: 'assistant',
    content: [{ type: 'text', text: 'x'.repeat(50000) }],
    stopReason: reason,
  };

  save(message);
  emit({ type: 'message_end', message });
  emit({ type: 'agent_end' });
  emit({ type: 'agent_settled' });
}

function prompt(cmd) {
  if (process.env.FIXTURE_LOG) appendFileSync(process.env.FIXTURE_LOG, JSON.stringify(cmd) + '\n');
  // Fixture control words describe the user body; keep the wire log intact for transport tests.
  cmd = {
    ...cmd,
    message: cmd.message.replace(
      /^\[MATATO_PI_HOST_CONTEXT\]\n[^\n]*\n\[\/MATATO_PI_HOST_CONTEXT\]\n\n/,
      '',
    ),
  };
  if (specialPrompt(cmd)) return;
  if (cmd.message !== 'noAck')
    respond(cmd, { disposition: cmd.message === 'handled' ? 'handled' : 'started' });
  if (['handled', 'ackOnly'].includes(cmd.message)) return;

  emit({ type: 'agent_start' });

  const user = { role: 'user', content: cmd.message };

  save(user);
  emit({ type: 'message_end', message: user });

  if (waitingPrompt(cmd)) return;

  finish(cmd.message === 'deferred' ? 'deferred' : 'stop');
}

function waitingPrompt(cmd) {
  if (cmd.message === 'hints') emitHints();
  if (cmd.message === 'dialog') {
    emit({ type: 'extension_ui_request', id: 'dialog1', method: 'confirm', title: 'Proceed?' });

    return true;
  }
  if (cmd.message === 'child') {
    const child = spawn(
      process.execPath,
      ['-e', 'process.on("SIGTERM",()=>{});setInterval(()=>{},1000)'],
      {
        stdio: 'ignore',
      },
    );

    writeFileSync(process.env.FIXTURE_CHILD, String(child.pid));

    return true;
  }

  return ['wait', 'noAck'].includes(cmd.message);
}

function emitHints() {
  for (let index = 0; index < 160; index++)
    emit({
      type: 'extension_ui_request',
      id: `editor${index}`,
      method: 'set_editor_text',
      text: `draft ${index}`,
    });

  emit({ type: 'extension_ui_request', id: 'title', method: 'setTitle', title: 'Fixture title' });
}

function specialPrompt(cmd) {
  if (cmd.message === 'reject') {
    emit({ type: 'response', id: cmd.id, success: false, error: 'rejected' });

    return true;
  }
  if (cmd.message === 'crash') process.exit(3);
  if (cmd.message === 'badRecord') {
    process.stdout.write('[]\n');

    return true;
  }

  return false;
}

function command(cmd) {
  const data = {
    get_state: {
      sessionFile: file,
      sessionId: header?.id,
      isStreaming: false,
      isCompacting: false,
      thinkingLevel: 'off',
    },
    get_messages: { messages },
    get_commands: { commands: [{ name: 'skill:review' }] },
    get_available_models: { models: [{ id: 'test', provider: 'fixture' }] },
    get_available_thinking_levels: { levels: ['off', 'high'] },
  };

  if (data[cmd.type]) return respond(cmd, data[cmd.type]);
  if (cmd.type === 'extension_ui_response') return finish();
  if (cmd.type === 'prompt') return prompt(cmd);
  if (cmd.type === 'abort') {
    emit({ type: 'agent_settled', aborted: true });
    setImmediate(() => respond(cmd));

    return;
  }

  respond(cmd);

  if (cmd.type === 'steer') finish();
}

let buffer = '';

process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buffer += chunk;

  const lines = buffer.split('\n');

  buffer = lines.pop();

  for (const line of lines) if (line) command(JSON.parse(line));
});
process.stdin.on('end', () => process.exit(0));
