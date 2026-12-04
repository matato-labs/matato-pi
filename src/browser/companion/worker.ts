import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Writable } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import WebSocket from 'ws';
import { ProcessOwnership } from '../../pi/processOwnership.ts';

const limit = 16 * 1024 * 1024;
const endpoint = 'ws+unix:///run/matato-browser/worker.sock:/worker/' + hostname();

async function launch(owner: ProcessOwnership, socket: WebSocket): Promise<Writable> {
  const directory = await mkdtemp(
    join(tmpdir(), 'matato-pi-browser-' + owner.environment.MATATO_PI_PROCESS_OWNER_ID + '-'),
  );
  // Chromium uses TMPDIR in Unix socket names. The full ownership prefix will not fit.
  await mkdir('/tmp/session', { mode: 0o700 });
  const child = spawn(
    '/usr/lib/chromium/chromium',
    [
      '--headless',
      '--disable-gpu',
      '--disable-background-networking',
      '--disable-component-update',
      '--disable-sync',
      '--disable-breakpad',
      '--disable-crash-reporter',
      '--no-first-run',
      '--renderer-process-limit=8',
      '--remote-debugging-pipe',
      '--proxy-server=socks5://127.0.0.1:1080',
      '--proxy-bypass-list=<-loopback>',
      '--user-data-dir=' + join(directory, 'profile'),
      'about:blank',
    ],
    {
      detached: true,
      stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'],
      env: {
        HOME: directory,
        TMPDIR: '/tmp/session',
        LANG: 'C.UTF-8',
        PATH: '/usr/bin',
        ...owner.environment,
      },
    },
  );
  const input = child.stdio[3];
  const output = child.stdio[4];
  if (!input || !output || !('write' in input)) throw new Error('Missing browser pipe');
  input.on('error', () => socket.terminate());
  output.on('error', () => socket.terminate());
  child.on('error', () => socket.terminate());

  let pieces: Array<Buffer> = [];
  let length = 0;
  output.on('data', (chunk: Buffer) => {
    let start = 0;
    while (start < chunk.length && socket.readyState === WebSocket.OPEN) {
      const delimiter = chunk.indexOf(0, start);
      const piece = chunk.subarray(start, delimiter < 0 ? chunk.length : delimiter);
      length += piece.length;
      if (length > limit || socket.bufferedAmount > limit) return socket.terminate();
      pieces.push(piece);
      if (delimiter < 0) return;
      socket.send(Buffer.concat(pieces, length));
      pieces = [];
      length = 0;
      start = delimiter + 1;
    }
  });
  child.once('exit', () => {
    if (socket.readyState === WebSocket.OPEN) socket.send('exited');
  });
  return input;
}

async function serve(): Promise<void> {
  const socket = new WebSocket(endpoint, {
    perMessageDeflate: false,
    maxPayload: limit,
    handshakeTimeout: 5000,
  });
  const owner = new ProcessOwnership();
  const watchdog = setTimeout(() => socket.terminate(), 20_000).unref();
  socket.on('ping', () => watchdog.refresh());
  let started: Promise<Writable> | undefined;
  let stopping = false;
  const ended = new Promise<void>((resolve) => socket.once('close', () => resolve()));
  socket.on('error', () => socket.terminate());
  socket.on('message', (data: Buffer, binary) => {
    if (stopping) return;
    const command = binary ? 'cdp' : data.toString();
    if (command === 'start' && !started) {
      started = launch(owner, socket);
      void started
        .then(() => {
          if (socket.readyState === WebSocket.OPEN) socket.send('ready');
        })
        .catch(() => socket.terminate());
    } else if (command === 'stop') {
      stopping = true;
      void cleanup()
        .then(() => {
          if (socket.readyState === WebSocket.OPEN) {
            socket.send('clean');
            socket.close();
          }
        })
        .catch(() => process.exit(1));
    } else if (binary && started) {
      void started
        .then((input) => {
          if (input.writableLength > limit || data.includes(0)) return socket.terminate();
          input.write(data);
          input.write('\0');
        })
        .catch(() => socket.terminate());
    } else {
      socket.terminate();
    }
  });

  let cleaning: Promise<void> | undefined;
  function cleanup(): Promise<void> {
    return (cleaning ??= (async () => {
      if (!started) return;
      await started.catch(() => {});
      await owner.kill();
      await owner.cleanArtifacts();
      await rm('/tmp/session', { recursive: true, force: true });
    })());
  }
  await ended;
  clearTimeout(watchdog);
  stopping = true;
  await cleanup();
}

// A new channel always certifies the previous process and its temporary profile are gone.
// If cleanup fails, exit. Docker terminates the dedicated PID namespace and drops tmpfs.
if (process.getuid?.() === 0) throw new Error('The browser worker must not be root');
for (;;) {
  await serve();
  await delay(250);
}
