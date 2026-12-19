import assert from 'node:assert/strict';
import { fork, spawnSync, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import {
  mkdir,
  mkdtemp,
  open,
  readFile,
  readdir,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { After, Given, When, Then } from '@cucumber/cucumber';
import { callLocal } from './localFixture.ts';
import { setTimeout as delay } from 'node:timers/promises';

import type { JsonObject } from '../../../src/domain/sessions/index.ts';

type WorkerResult = { ok: boolean; text: string };
const path = 'global/topic.md';

async function memoryFixture() {
  const root = await mkdtemp(join(tmpdir(), 'registered-memory-'));
  const children: Array<ChildProcess> = [];

  async function close() {
    await Promise.all(
      children.map(async (child) => {
        if (child.exitCode !== null || child.signalCode !== null) return;
        const exited = once(child, 'exit');

        child.kill('SIGKILL');
        await exited;
      }),
    );
    await rm(root, { recursive: true, force: true });
  }
  await mkdir(join(root, 'global'));

  return {
    root,
    close,
    async worker() {
      const child = fork(new URL('./memoryWorker.ts', import.meta.url), [root], {
        execArgv: ['--experimental-strip-types'],
        stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
      });

      children.push(child);
      const [ready] = await once(child, 'message');

      assert.equal(ready, 'ready');
      return {
        child,
        mutate(params: JsonObject): Promise<WorkerResult> {
          const result = once(child, 'message');

          child.send({ type: 'mutate', params });
          return result.then(([message]: Array<WorkerResult>) => message);
        },
        cancel() {
          child.send({ type: 'cancel' });
        },
      };
    },
  };
}

async function holdLock(root: string) {
  const lock = await open(join(root, '.memory.lock'), 'a', 0o600);
  const result = spawnSync('flock', ['--exclusive', '3'], {
    stdio: ['ignore', 'ignore', 'inherit', lock.fd],
  });

  assert.equal(result.status, 0);
  return lock;
}

async function waitForFlock(child: ChildProcess) {
  const deadline = Date.now() + 5000;

  while (Date.now() < deadline) {
    const pids = (await readFile(`/proc/${child.pid}/task/${child.pid}/children`, 'utf8'))
      .trim()
      .split(/\s+/)
      .filter(Boolean);
    const names = await Promise.all(
      pids.map((pid) => readFile(`/proc/${pid}/comm`, 'utf8').catch(() => '')),
    );

    if (names.some((name) => name.trim() === 'flock')) return;
    await delay(10);
  }
  assert.fail('Memory worker did not start its real flock process');
}

type Fixture = Awaited<ReturnType<typeof memoryFixture>>;
interface MemoryWorld {
  fixture: Fixture;
  oldText: string;
  results: Array<WorkerResult>;
  worker: Awaited<ReturnType<Fixture['worker']>>;
  lock: Awaited<ReturnType<typeof holdLock>>;
  pending: Promise<WorkerResult>;
}

Given('a private MCP memory directory', async function (this: MemoryWorld) {
  this.fixture = await memoryFixture();
});

After({ tags: '@localMemory' }, async function (this: MemoryWorld) {
  await this.lock?.close();
  await this.fixture?.close();
});

const smoke = 'global/smoke.md';
const preference = (color: string) =>
  '# Smoke memory\nFavorite color: ' + color + '\nKeep this fact.\n';

When('the bot stores a color preference', async function (this: MemoryWorld) {
  await callLocal(this.fixture.root, 'memoryMutate', {
    path: smoke,
    oldText: '',
    newText: preference('blue'),
  });
});

Then(
  'memory contains the {string} preference and the unrelated fact',
  async function (this: MemoryWorld, color: string) {
    assert.equal(await readFile(join(this.fixture.root, smoke), 'utf8'), preference(color));
  },
);

When('the bot changes the preference to green', async function (this: MemoryWorld) {
  await callLocal(this.fixture.root, 'memoryMutate', {
    path: smoke,
    oldText: 'Favorite color: blue',
    newText: 'Favorite color: green',
  });
});

When('the bot forgets the entire memory', async function (this: MemoryWorld) {
  await callLocal(this.fixture.root, 'memoryMutate', {
    path: smoke,
    oldText: preference('green'),
    newText: '',
  });
});

Then('the memory file is gone', async function (this: MemoryWorld) {
  await assert.rejects(readFile(join(this.fixture.root, smoke)), { code: 'ENOENT' });
});

When(
  'independent MCP workers race to {word} a memory',
  async function (this: MemoryWorld, action: string) {
    const { fixture } = this;
    const oldText = action === 'edit' ? 'old fact' : '';
    this.oldText = oldText;
    const target = join(fixture.root, path);
    const initial = 'old fact\nunrelated\n';

    if (oldText) await writeFile(target, initial);
    const workers = await Promise.all([fixture.worker(), fixture.worker()]);
    this.results = await Promise.all(
      workers.map((worker, index) => worker.mutate({ path, oldText, newText: `winner-${index}` })),
    );
  },
);

Then('only one private memory change succeeds', async function (this: MemoryWorld) {
  const { fixture, results, oldText } = this;
  const target = join(fixture.root, path);
  assert.equal(results.filter(({ ok }) => ok).length, 1, JSON.stringify(results));
  assert.match(results.find(({ ok }) => !ok)!.text, /Memory conflict/);
  const winner = results.findIndex(({ ok }) => ok);

  assert.equal(
    await readFile(target, 'utf8'),
    oldText ? `winner-${winner}\nunrelated\n` : `winner-${winner}`,
  );
  assert.equal((await stat(target)).mode & 0o777, 0o600);
  assert.deepEqual(await readdir(join(fixture.root, 'global')), ['topic.md']);
});

const replacement = "literal $& $$ $` $'";
When('independent MCP workers edit different facts', async function (this: MemoryWorld) {
  const { fixture } = this;
  await writeFile(join(fixture.root, path), 'first old\nsecond old\n');
  const workers = await Promise.all([fixture.worker(), fixture.worker()]);
  this.results = await Promise.all([
    workers[0].mutate({ path, oldText: 'first old', newText: replacement }),
    workers[1].mutate({ path, oldText: 'second old', newText: 'second new' }),
  ]);
});

Then('both changes persist with literal replacement text', async function (this: MemoryWorld) {
  const { fixture, results } = this;
  assert(
    results.every(({ ok }) => ok),
    JSON.stringify(results),
  );
  assert.equal(await readFile(join(fixture.root, path), 'utf8'), `${replacement}\nsecond new\n`);
});

When('an external lock blocks the memory change', async function (this: MemoryWorld) {
  const { fixture } = this;
  await writeFile(join(fixture.root, path), 'old fact');
  this.lock = await holdLock(fixture.root);
  const worker = await fixture.worker();
  let completed = false;
  this.worker = worker;
  this.pending = worker
    .mutate({ path, oldText: 'old fact', newText: 'new fact' })
    .then((result) => {
      completed = true;
      return result;
    });

  await waitForFlock(worker.child);
  await delay(75);
  assert.equal(completed, false);
  assert.equal(await readFile(join(fixture.root, path), 'utf8'), 'old fact');
});

Then('the memory change completes only after release', async function (this: MemoryWorld) {
  const { fixture, lock, pending } = this;
  await lock.close();
  assert.equal((await pending).ok, true);
  assert.equal(await readFile(join(fixture.root, path), 'utf8'), 'new fact');
});

When('the waiting memory change is cancelled', async function (this: MemoryWorld) {
  const { worker, pending } = this;
  worker.cancel();
  const result = await pending;

  assert.equal(result.ok, false);
  assert.match(result.text, /cancelled|abort/i);
});

Then('the original memory remains editable', async function (this: MemoryWorld) {
  const { fixture, lock } = this;
  assert.equal(await readFile(join(fixture.root, path), 'utf8'), 'old fact');
  await lock.close();
  const worker = await fixture.worker();

  assert.equal((await worker.mutate({ path, oldText: 'old fact', newText: 'new fact' })).ok, true);
  assert.equal(await readFile(join(fixture.root, path), 'utf8'), 'new fact');
});

Given('a memory with symlinks and foreign copies', async function (this: MemoryWorld) {
  const { fixture } = this;
  const target = join(fixture.root, path);

  const foreign = join(fixture.root, 'bots/43/topic.md');
  const traversed = join(fixture.root, 'topic.md');
  const original = 'unique fact\nkeep this fact\n';

  await mkdir(dirname(foreign), { recursive: true });
  await Promise.all([target, foreign, traversed].map((file) => writeFile(file, original)));
  await symlink(target, join(fixture.root, 'global/link.md'));
  await symlink(join(fixture.root, 'global'), join(fixture.root, 'global/linked'));
});

Then(
  'traversal, foreign bot edits and symlink edits cannot change any copy',
  { timeout: 30000 },
  async function (this: MemoryWorld) {
    const { fixture } = this;
    const target = join(fixture.root, path);

    const foreign = join(fixture.root, 'bots/43/topic.md');
    const traversed = join(fixture.root, 'topic.md');
    const original = 'unique fact\nkeep this fact\n';
    const invalidPaths: Array<[string, RegExp]> = [
      ['/global/topic.md', /Invalid memory path or bot scope\./],
      ['global/../topic.md', /Invalid memory path or bot scope\./],
      ['bots/43/topic.md', /Invalid memory path or bot scope\./],
      ['global/link.md', /without symbolic links\./],
      ['global/linked/topic.md', /without symbolic links\./],
    ];

    for (const [invalid, expected] of invalidPaths) {
      const worker = await fixture.worker();
      const result = await worker.mutate({
        path: invalid,
        oldText: 'unique fact',
        newText: 'changed fact',
      });

      assert.equal(result.ok, false, invalid);
      assert.match(result.text, expected);
      assert.deepEqual(
        await Promise.all([target, foreign, traversed].map((file) => readFile(file, 'utf8'))),
        [original, original, original],
      );
    }
    const contents = await readdir(join(fixture.root, 'global'));

    assert(!contents.some((name) => name.startsWith('.memory-')));
  },
);

When('a bot tries to edit repeated memory text', async function (this: MemoryWorld) {
  const { fixture } = this;
  const target = join(fixture.root, path);

  await writeFile(target, 'repeat repeat');
  const worker = await fixture.worker();
  this.results = [await worker.mutate({ path, oldText: 'repeat', newText: 'changed' })];
});

Then('the conflict preserves both occurrences', async function (this: MemoryWorld) {
  const target = join(this.fixture.root, path);
  const [result] = this.results;
  assert.equal(result.ok, false);
  assert.match(result.text, /Memory conflict: oldText is missing or ambiguous/);
  assert.equal(await readFile(target, 'utf8'), 'repeat repeat');
});
