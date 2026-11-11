import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, expect, it } from 'vitest';

import type {
  JsonValue,
  SubscriptionEvent,
  SubscriptionWorker,
} from '../domain/subscriptions/index.ts';

import { createScriptArtifacts, createSubscriptionRunner } from './index.ts';

function deferred<T>() {
  let resolve: (value: T) => void = () => {};
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

let directory: string;
let workspace: string;
let workers: Array<SubscriptionWorker>;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'subscription-runner-'));
  workspace = join(directory, 'workspace');
  await mkdir(workspace);
  workers = [];
});

afterEach(async () => {
  await Promise.all(workers.map((worker) => worker.stop()));
  await rm(directory, { recursive: true, force: true });
});

async function start(
  source: string,
  onEvent: (event: SubscriptionEvent) => Promise<void> = async () => {},
  context: { config?: JsonValue; checkpoint?: string | null } = {},
) {
  await writeFile(join(workspace, 'script.mjs'), source);
  const artifacts = createScriptArtifacts(workspace, join(directory, 'artifacts'));
  const artifact = await artifacts.snapshot('script.mjs');
  const exit = deferred<string | undefined>();
  const worker = await createSubscriptionRunner().start({
    artifact,
    config: context.config ?? {},
    checkpoint: context.checkpoint ?? null,
    onEvent,
    onExit: exit.resolve,
  });
  workers.push(worker);
  return { worker, exit: exit.promise, artifact };
}

it('waits for durable acknowledgement before the next emit and passes context', async () => {
  const first = deferred<SubscriptionEvent>();
  const second = deferred<SubscriptionEvent>();
  const acknowledgement = deferred<void>();
  let count = 0;
  const { exit } = await start(
    `
    export async function run({ config, checkpoint, emit }) {
      console.log('not protocol');
      console.error('secret diagnostic');
      await emit({ id: 'first', text: JSON.stringify({ config, checkpoint }), checkpoint: 'next' });
      await emit({ id: 'second', text: 'done' });
    }
  `,
    async (event) => {
      if (++count === 1) {
        first.resolve(event);
        await acknowledgement.promise;
      } else second.resolve(event);
    },
    { config: { answer: 42 }, checkpoint: 'previous' },
  );
  expect(await first.promise).toEqual({
    id: 'first',
    text: '{"config":{"answer":42},"checkpoint":"previous"}',
    checkpoint: 'next',
  });
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(count).toBe(1);
  acknowledgement.resolve();
  expect(await second.promise).toEqual({ id: 'second', text: 'done' });
  expect(await exit).toBeUndefined();
});

it('rejects concurrent emits while allowing the first acknowledged emit to finish', async () => {
  const events: Array<SubscriptionEvent> = [];
  const { exit } = await start(
    `
    export async function run({ emit }) {
      const first = emit({ id: 'first', text: 'one' });
      try {
        await emit({ id: 'concurrent', text: 'two' });
        throw new Error('Concurrent emit unexpectedly succeeded');
      } catch (error) {
        if (error.message !== 'Subscription emit unavailable') throw error;
      }
      await first;
      await emit({ id: 'last', text: 'three' });
    }
  `,
    async (event) => {
      events.push(event);
    },
  );
  expect(await exit).toBeUndefined();
  expect(events.map((event) => event.id)).toEqual(['first', 'last']);
});

it('waits for acknowledgement of an unawaited final emit', async () => {
  const admitted = deferred<void>();
  const acknowledgement = deferred<void>();
  let exited = false;
  const { exit } = await start(
    "export function run({ emit }) { void emit({ id: 'last', text: 'durable' }); }",
    async () => {
      admitted.resolve();
      await acknowledgement.promise;
    },
  );
  void exit.then(() => {
    exited = true;
  });
  await admitted.promise;
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(exited).toBe(false);
  acknowledgement.resolve();
  expect(await exit).toBeUndefined();
});

it('fails safely on an unawaited concurrent emit rejection', async () => {
  const events: Array<SubscriptionEvent> = [];
  const { exit } = await start(
    `
    export function run({ emit }) {
      void emit({ id: 'first', text: 'one' });
      void emit({ id: 'concurrent', text: 'two' });
    }
    `,
    async (event) => {
      events.push(event);
    },
  );
  expect(await exit).toBe('Subscription worker failed');
  expect(events.map((event) => event.id)).not.toContain('concurrent');
  expect(events.length).toBeLessThanOrEqual(1);
});

it('stops with an acknowledgement pending and confirms exit', async () => {
  const admitted = deferred<void>();
  const acknowledgement = deferred<void>();
  const { worker, exit } = await start(
    "export async function run({ emit }) { await emit({ id: 'first', text: 'one' }); }",
    async () => {
      admitted.resolve();
      await acknowledgement.promise;
    },
  );
  await admitted.promise;
  await worker.stop();
  expect(await exit).toBeUndefined();
  acknowledgement.resolve();
});

it('rejects an acknowledgement failure without sending another event or leaking the error', async () => {
  let count = 0;
  const { exit } = await start(
    `
    export async function run({ emit }) {
      await emit({ id: 'first', text: 'first' });
      await emit({ id: 'second', text: 'second' });
    }
  `,
    async () => {
      count++;
      throw new Error('durability-token-secret');
    },
  );
  expect(await exit).toBe('Subscription worker failed');
  expect(count).toBe(1);
});

it('stops by aborting the script and waits for confirmed process exit', async () => {
  const marker = join(directory, 'aborted');
  const { worker, exit } = await start(
    `
    import { writeFileSync } from 'node:fs';
    export async function run({ signal, config }) {
      await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
      writeFileSync(config.marker, 'aborted');
    }
  `,
    undefined,
    { config: { marker } },
  );
  await worker.stop();
  expect(await readFile(marker, 'utf8')).toBe('aborted');
  expect(await exit).toBeUndefined();
  await worker.stop();
});

it('kills an uncooperative script and confirms exit before stop resolves', async () => {
  const { worker, exit } = await start('export async function run() { while (true) {} }');
  await worker.stop();
  expect(await exit).toBeUndefined();
});

it.each(['throw new Error("secret-from-script");', 'process.abort();', 'process.exit(12);'])(
  'sanitizes crashes: %s',
  async (body) => {
    // A fast crash can happen before the ready frame reaches the parent.
    const failure = await start(`export async function run() { ${body} }`).then(
      ({ exit }) => exit,
      (error: Error) => error.message,
    );
    expect(failure).toBe('Subscription worker failed');
  },
);

it.each([
  "{ id: 'x'.repeat(257), text: 'text' }",
  "{ id: '', text: 'text' }",
  "{ id: 'x', text: 'é'.repeat(8193) }",
  "{ id: 'x', text: 'text', checkpoint: 'x'.repeat(4097) }",
  "{ id: 'x', text: 'text', checkpoint: {} }",
  "{ id: 'x', text: String.fromCharCode(0).repeat(16000) }",
])('rejects oversized or invalid events: %s', async (event) => {
  let count = 0;
  const { exit } = await start(
    `export async function run({ emit }) { await emit(${event}); }`,
    async () => {
      count++;
    },
  );
  expect(await exit).toBe('Subscription worker failed');
  expect(count).toBe(0);
});

it('does not inherit application credentials, runtime injection, or proxy environment', async () => {
  const previous = { ...process.env };
  process.env.MATATO_BRIDGE_TOKEN = 'bridge-token';
  process.env.AWS_SECRET_ACCESS_KEY = 'aws-token';
  process.env.HTTPS_PROXY = 'https://user:password@example.test';
  // NODE_OPTIONS is stripped before spawn, including injected preload code.
  process.env.NODE_OPTIONS = '--import=/does-not-exist.mjs';
  try {
    const events: Array<SubscriptionEvent> = [];
    const { exit } = await start(
      `
      export async function run({ emit }) {
        await emit({ id: 'env', text: JSON.stringify(process.env) });
      }
    `,
      async (event) => {
        events.push(event);
      },
    );
    expect(await exit).toBeUndefined();
    const env = JSON.parse(events[0].text) as Record<string, string>;
    expect(env.ELECTRON_RUN_AS_NODE).toBe('1');
    for (const key of Object.keys(env))
      expect(['ELECTRON_RUN_AS_NODE', 'SystemRoot', 'WINDIR', 'TEMP', 'TMP']).toContain(key);
  } finally {
    process.env = previous;
  }
});

it('bounds raw protocol frames independently of script stdout', async () => {
  // A fast protocol failure can happen before the ready frame reaches the parent.
  const failure = await start(`
    import { writeSync } from 'node:fs';
    export async function run() {
      console.log('x'.repeat(100000));
      console.error('secret'.repeat(100000));
      writeSync(3, 'x'.repeat(40000));
      await new Promise(() => {});
    }
  `).then(
    ({ exit }) => exit,
    (error: Error) => error.message,
  );
  expect(failure).toBe('Subscription worker failed');
});

it('round-trips the maximum checkpoint and text sizes', async () => {
  const checkpoint = 'x'.repeat(4096);
  const events: Array<SubscriptionEvent> = [];
  const { exit } = await start(
    `
    export async function run({ checkpoint, emit }) {
      await emit({ id: 'x'.repeat(256), text: 'x'.repeat(16384), checkpoint });
    }
  `,
    async (event) => {
      events.push(event);
    },
    { checkpoint },
  );
  expect(await exit).toBeUndefined();
  expect(events[0].checkpoint).toBe(checkpoint);
  expect(events[0].id).toHaveLength(256);
  expect(events[0].text).toHaveLength(16384);
});

it('rejects oversized startup frames before creating a process', async () => {
  await expect(
    createSubscriptionRunner().start({
      artifact: join(directory, 'script.mjs'),
      config: 'x'.repeat(33_000),
      checkpoint: null,
      onEvent: async () => {},
      onExit: () => {},
    }),
  ).rejects.toThrow('Subscription worker failed');
});

it('runs the pinned version after workspace source changes', async () => {
  const events: Array<SubscriptionEvent> = [];
  const started = await start(
    `
    export async function run({ emit }) { await emit({ id: 'old', text: 'old version' }); }
  `,
    async (event) => {
      events.push(event);
    },
  );
  expect(await started.exit).toBeUndefined();
  await writeFile(join(workspace, 'script.mjs'), 'throw new Error("new version");');
  const exited = deferred<string | undefined>();
  const worker = await createSubscriptionRunner().start({
    artifact: started.artifact,
    config: {},
    checkpoint: null,
    onEvent: async (event) => {
      events.push(event);
    },
    onExit: exited.resolve,
  });
  workers.push(worker);
  expect(await exited.promise).toBeUndefined();
  expect(events.map((event) => event.text)).toEqual(['old version', 'old version']);
});
