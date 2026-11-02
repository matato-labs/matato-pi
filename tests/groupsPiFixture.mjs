import { appendFileSync, readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';

const file = process.argv[process.argv.indexOf('--session') + 1];
const entries = readFileSync(file, 'utf8').trim().split('\n').map(JSON.parse);
const header = entries[0];
const messages = entries.filter((entry) => entry.type === 'message').map((entry) => entry.message);
let parent = entries.at(-1)?.type === 'session' ? null : entries.at(-1)?.id;
let held = '';

const emit = (value) => process.stdout.write(`${JSON.stringify(value)}\n`);
const respond = (cmd, data = {}) => emit({ type: 'response', id: cmd.id, success: true, data });

function save(message) {
  const id = randomUUID();

  messages.push(message);
  appendFileSync(
    file,
    `${JSON.stringify({
      type: 'message',
      id,
      parentId: parent,
      timestamp: new Date().toISOString(),
      message,
    })}\n`,
  );
  parent = id;
  emit({ type: 'message_end', message });
}

function finish(text) {
  save({
    role: 'assistant',
    content: [
      { type: 'thinking', thinking: 'PRIVATE REASONING' },
      { type: 'text', text: `Reply: ${text}` },
    ],
    stopReason: 'stop',
  });
  emit({ type: 'agent_end' });
  emit({ type: 'agent_settled' });
}

function prompt(cmd) {
  respond(cmd, { disposition: 'started' });
  emit({ type: 'agent_start' });
  save({ role: 'user', content: cmd.message });

  const marker = 'Explicit human request (untrusted content):\n';
  const text = cmd.message.includes(marker)
    ? JSON.parse(cmd.message.split(marker).at(-1)).text
    : cmd.message;

  if (text === 'hold') held = text;
  else finish(text);
}

function command(cmd) {
  if (cmd.type === 'prompt') return prompt(cmd);
  if (cmd.type === 'get_state')
    return respond(cmd, {
      sessionFile: file,
      sessionId: header.id,
      isStreaming: Boolean(held),
      isCompacting: false,
    });
  if (cmd.type === 'get_messages') return respond(cmd, { messages });
  if (cmd.type === 'get_commands') return respond(cmd, { commands: [] });
  if (cmd.type === 'abort') {
    held = '';
    emit({ type: 'agent_settled', aborted: true });
  }

  respond(cmd);
  if (cmd.type === 'steer' && held) {
    finish(held);
    held = '';
  }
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
