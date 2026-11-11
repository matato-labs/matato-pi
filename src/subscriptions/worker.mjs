import { createWriteStream } from 'node:fs';
import { isBuiltin } from 'node:module';

import { init, parse } from 'es-module-lexer';
import { pathToFileURL } from 'node:url';

// Scripts retain user-level Node access; import validation is not a sandbox.
async function validate() {
  await init;
  let source = '';
  process.stdin.setEncoding('utf8');
  for await (const chunk of process.stdin) {
    source += chunk;
    if (Buffer.byteLength(source) > 65_536) throw new Error('Script exceeds limits');
  }
  const [imports] = parse(source);
  for (const entry of imports) {
    if (entry.d === -2) continue; // import.meta is not an import.
    if (!entry.n || !isBuiltin(entry.n)) throw new Error('Unsupported import');
  }
}

if (process.argv[2] === '--validate') {
  try {
    await validate();
    process.exit(0);
  } catch {
    process.exit(1);
  }
}

const output = createWriteStream('', { fd: 3, autoClose: false });
const controller = new AbortController();
let pending;
let started = false;
let buffer = Buffer.alloc(0);

function send(message) {
  const frame = JSON.stringify(message) + '\n';
  if (Buffer.byteLength(frame) > 32_768) throw new Error('Invalid subscription frame');
  output.write(frame);
}

function fail() {
  process.exitCode = 1;
  process.exit(1);
}

function textValue(value, limit) {
  if (typeof value !== 'string' || Buffer.byteLength(value) > limit)
    throw new Error('Invalid subscription event');
  return value;
}

async function emit(event) {
  if (pending || controller.signal.aborted) throw new Error('Subscription emit unavailable');
  if (!event || !event.id) throw new Error('Invalid subscription event');
  const message = {
    type: 'event',
    event: {
      id: textValue(event.id, 256),
      text: textValue(event.text, 16_384),
      ...(event.checkpoint === undefined ? {} : { checkpoint: textValue(event.checkpoint, 4096) }),
    },
  };
  return new Promise((resolve, reject) => {
    pending = { resolve, reject };
    try {
      send(message);
    } catch (error) {
      pending = undefined;
      reject(error);
    }
  });
}

async function receive(message) {
  if (message.type === 'ack' && pending) {
    const ack = pending;
    pending = undefined;
    ack.resolve();
    return;
  }
  if (message.type === 'stop') {
    controller.abort();
    if (pending) {
      pending.reject(new Error('Subscription stopped'));
      pending = undefined;
    }
    return;
  }
  if (message.type !== 'start' || started) return fail();
  started = true;
  await run(message);
}

async function run(message) {
  try {
    const script = await import(pathToFileURL(message.artifact).href);
    if (typeof script.run !== 'function') return fail();
    send({ type: 'ready' });
    await script.run({
      signal: controller.signal,
      checkpoint: message.checkpoint,
      config: message.config,
      emit,
    });
    // An unawaited emit must still receive its durable acknowledgement.
    if (pending)
      await new Promise((resolve, reject) => {
        const original = pending;
        pending = {
          resolve: () => {
            original.resolve();
            resolve();
          },
          reject,
        };
      });
    output.end(() => process.exit(0));
  } catch {
    fail();
  }
}

process.stdin.on('data', (chunk) => {
  buffer = Buffer.concat([buffer, chunk]);
  while (buffer.length) {
    const newline = buffer.indexOf(10);
    if (newline < 0) {
      if (buffer.length > 32_768) fail();
      break;
    }
    if (newline + 1 > 32_768) return fail();
    const frame = buffer.subarray(0, newline).toString('utf8');
    buffer = buffer.subarray(newline + 1);
    try {
      void receive(JSON.parse(frame)).catch(fail);
    } catch {
      fail();
    }
  }
});
output.on('error', fail);
process.stdin.on('error', fail);
process.stdin.on('end', fail);
process.on('uncaughtException', fail);
process.on('unhandledRejection', fail);
