#!/usr/bin/env node
import { createInterface } from 'node:readline';
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';

const sessionIndex = process.argv.indexOf('--session');
const sessionFile = sessionIndex < 0 ? null : process.argv[sessionIndex + 1];
const entries =
  sessionFile && existsSync(sessionFile)
    ? readFileSync(sessionFile, 'utf8')
        .trim()
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line))
    : [];
const sessionId = entries[0]?.id ?? randomUUID();
const messages = entries.filter((entry) => entry.type === 'message').map((entry) => entry.message);
let parentId = entries.at(-1)?.type === 'session' ? null : (entries.at(-1)?.id ?? null);
let model = { id: 'fixture', provider: 'test', name: 'Fixture model', reasoning: true };
const thinkingIndex = process.argv.indexOf('--thinking');
let thinkingLevel = thinkingIndex < 0 ? 'off' : process.argv[thinkingIndex + 1];
let streamTimer;
let dialogId;
const emit = (value) => process.stdout.write(`${JSON.stringify(value)}\n`);

function append(message) {
  messages.push(message);

  const entry = {
    type: 'message',
    id: randomUUID(),
    parentId,
    timestamp: new Date().toISOString(),
    message,
  };

  parentId = entry.id;

  if (sessionFile) appendFileSync(sessionFile, `${JSON.stringify(entry)}\n`);

  emit({ type: 'message_end', message });
}

function prompt(message) {
  emit({ type: 'agent_start' });
  append({ role: 'user', content: [{ type: 'text', text: message }], timestamp: Date.now() });

  if (process.env.PI_BOT_GROUP_FIXTURE === '1') {
    reply('Fixture group reply: Reviewed the request and recorded the next step.');

    return;
  }

  if (message === 'Hold for peer fixture') return;
  if (message === 'Stream parity fixture') {
    streamReply();

    return;
  }
  if (message === 'Request input parity fixture') {
    dialogId = randomUUID();
    emit({
      type: 'extension_ui_request',
      id: dialogId,
      method: 'input',
      title: 'Fixture needs a decision',
      placeholder: 'Type a fixture response',
    });

    return;
  }

  reply(`Fixture reply: ${message}`);
}

function reply(text) {
  const message = {
    role: 'assistant',
    content: [{ type: 'text', text }],
    stopReason: 'stop',
    timestamp: Date.now(),
  };

  emit({ type: 'message_start', message: { ...message, content: [] } });
  emit({
    type: 'message_update',
    assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: text },
  });
  finish(message);
}

function finish(message) {
  append(message);
  emit({ type: 'agent_end' });
  emit({ type: 'agent_settled' });
}

function streamReply() {
  const message = {
    role: 'assistant',
    content: [{ type: 'text', text: 'Fixture stream: first chunk' }],
    stopReason: 'stop',
    timestamp: Date.now(),
  };
  const delta = (text) =>
    emit({
      type: 'message_update',
      assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: text },
    });

  emit({ type: 'message_start', message: { ...message, content: [] } });
  emit({
    type: 'message_update',
    assistantMessageEvent: {
      type: 'thinking_delta',
      contentIndex: 1,
      delta: 'Checking the response before sending the final answer.',
    },
  });
  delta(message.content[0].text);
  // Delayed protocol chunks let native tests observe partial text before message_end.
  streamTimer = setTimeout(() => {
    message.content[0].text += ' + second chunk';
    delta(' + second chunk');
    streamTimer = setTimeout(() => {
      message.content[0].text += ' + complete';
      finish(message);
      streamTimer = undefined;
    }, 2500);
  }, 2500);
}

const handlers = {
  get_state: () => ({
    model,
    thinkingLevel,
    sessionFile,
    sessionId,
    isStreaming: false,
    isCompacting: false,
  }),
  get_messages: () => ({ messages }),
  get_commands: () => ({
    commands: [{ name: 'help', description: 'Fixture help', source: 'extension' }],
  }),
  get_available_models: () => ({ models: [model] }),
  get_available_thinking_levels: () => ({ levels: ['off', 'low', 'high'] }),
  set_model: (command) => {
    model = { ...model, provider: command.provider, id: command.modelId };

    return model;
  },
  set_thinking_level: (command) => {
    thinkingLevel = command.level;

    return { level: thinkingLevel };
  },
};

createInterface({ input: process.stdin }).on('line', (line) => {
  const command = JSON.parse(line);

  if (command.type === 'extension_ui_response') {
    if (command.id === dialogId) {
      dialogId = undefined;
      setImmediate(() =>
        reply(
          command.cancelled ? 'Fixture dialog cancelled' : `Fixture decision: ${command.value}`,
        ),
      );
    }

    return;
  }

  const data = handlers[command.type]?.(command) ?? {};

  emit({ type: 'response', id: command.id, command: command.type, success: true, data });

  if (['prompt', 'follow_up', 'steer'].includes(command.type))
    setImmediate(() => prompt(command.message));
  if (command.type === 'abort') {
    clearTimeout(streamTimer);
    dialogId = undefined;
    emit({ type: 'agent_settled' });
  }
});
