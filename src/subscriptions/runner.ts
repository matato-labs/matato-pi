import type { ChildProcess } from 'node:child_process';
import { isAbsolute } from 'node:path';

import type { JsonValue, SubscriptionRunnerStart } from '../domain/subscriptions/index.ts';

import { spawnWorker } from './process.ts';
import { eventValue, failure, frame, readFrames } from './protocol.ts';

function waitForExit(child: ChildProcess, milliseconds: number): Promise<boolean> {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve(true);
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      child.off('exit', exited);
      resolve(false);
    }, milliseconds);
    function exited() {
      clearTimeout(timer);
      resolve(true);
    }
    child.once('exit', exited);
  });
}

async function stopChild(child: ChildProcess, send: (message: JsonValue) => void): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  send({ type: 'stop' });
  if (await waitForExit(child, 250)) return;
  child.kill('SIGKILL');
  if (!(await waitForExit(child, 2000))) throw new Error('Subscription worker exit not confirmed');
}

function launch(input: SubscriptionRunnerStart, initial: string) {
  const child = spawnWorker();
  let failed = false;
  let stopping = false;
  let pending = false;
  let ready = false;
  let settleReady: () => void;
  let rejectReady: (error: Error) => void;
  const started = new Promise<void>((resolve, reject) => {
    settleReady = resolve;
    rejectReady = reject;
  });
  const send = (message: JsonValue) => {
    if (child.stdin?.writable && !child.stdin.destroyed) child.stdin.write(frame(message));
  };
  const fail = () => {
    if (failed) return;
    failed = true;
    child.kill('SIGKILL');
  };
  const startup = setTimeout(fail, 5000);
  const acceptEvent = (message: { [key: string]: JsonValue }) => {
    if (message.type !== 'event' || !ready || pending || stopping) return fail();
    const event = eventValue(message.event);
    pending = true;
    void Promise.resolve()
      .then(() => input.onEvent(event))
      .then(() => {
        pending = false;
        if (!stopping) send({ type: 'ack' });
      })
      .catch(fail);
  };
  const receive = (message: JsonValue) => {
    if (!message || typeof message !== 'object' || Array.isArray(message)) return fail();
    if (failed) return;
    if (message.type === 'ready' && !ready) {
      ready = true;
      clearTimeout(startup);
      settleReady();
      return;
    }
    acceptEvent(message);
  };
  const parser = readFrames(receive, fail);
  let eof: ReturnType<typeof setTimeout> | undefined;
  child.stdio[3]?.on('data', parser);
  child.stdio[3]?.on('error', fail);
  child.stdio[3]?.on('end', () => {
    parser.end();
    eof = setTimeout(fail, 250);
  });
  child.stdin?.on('error', fail);
  // An error is not proof of exit. Keep startup ownership until close confirms cleanup.
  child.on('error', fail);
  child.once('close', (code) => {
    clearTimeout(startup);
    clearTimeout(eof);
    if (!ready) rejectReady(new Error(failure));
    input.onExit(!ready || failed || (!stopping && code !== 0) ? failure : undefined);
  });
  try {
    child.stdin?.write(initial);
  } catch {
    fail();
  }
  return {
    started,
    async stop() {
      stopping = true;
      await stopChild(child, send);
    },
  };
}

export function createSubscriptionRunner() {
  return {
    async start(input: SubscriptionRunnerStart) {
      if (!isAbsolute(input.artifact) || !input.artifact.endsWith('.mjs')) throw new Error(failure);
      if (
        input.checkpoint !== null &&
        (typeof input.checkpoint !== 'string' || Buffer.byteLength(input.checkpoint) > 4096)
      )
        throw new Error(failure);
      const initial = frame({
        type: 'start',
        artifact: input.artifact,
        config: input.config,
        checkpoint: input.checkpoint,
      });
      const worker = launch(input, initial);
      await worker.started;
      return { stop: worker.stop };
    },
  };
}
