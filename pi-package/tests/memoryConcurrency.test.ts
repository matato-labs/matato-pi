import assert from "node:assert/strict";
import { fork, spawnSync, type ChildProcess } from "node:child_process";
import { once } from "node:events";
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
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";

import type { JsonObject } from "@earendil-works/pi-ai";

type WorkerResult = { ok: boolean; text: string };
const path = "global/topic.md";

async function memoryFixture(context: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "registered-memory-"));
  const children: Array<ChildProcess> = [];

  context.after(async () => {
    await Promise.all(
      children.map(async (child) => {
        if (child.exitCode !== null || child.signalCode !== null) return;
        const exited = once(child, "exit");

        child.kill("SIGKILL");
        await exited;
      }),
    );
    await rm(root, { recursive: true, force: true });
  });
  await mkdir(join(root, "global"));

  return {
    root,
    async worker() {
      const child = fork(new URL("./memoryWorker.ts", import.meta.url), [], {
        execArgv: ["--experimental-strip-types"],
        env: { ...process.env, MATATO_PI_MEMORY_DIR: root, MATATO_PI_AGENT_ID: "42" },
        stdio: ["ignore", "ignore", "inherit", "ipc"],
      });

      children.push(child);
      const [ready] = await once(child, "message");

      assert.equal(ready, "ready");
      return {
        child,
        mutate(params: JsonObject): Promise<WorkerResult> {
          const result = once(child, "message");

          child.send({ type: "mutate", params });
          return result.then(([message]: Array<WorkerResult>) => message);
        },
        cancel() {
          child.send({ type: "cancel" });
        },
      };
    },
  };
}

async function holdLock(root: string) {
  const lock = await open(join(root, ".memory.lock"), "a", 0o600);
  const result = spawnSync("flock", ["--exclusive", "3"], {
    stdio: ["ignore", "ignore", "inherit", lock.fd],
  });

  assert.equal(result.status, 0);
  return lock;
}

async function waitForFlock(child: ChildProcess) {
  const deadline = Date.now() + 5000;

  while (Date.now() < deadline) {
    const pids = (await readFile(`/proc/${child.pid}/task/${child.pid}/children`, "utf8"))
      .trim()
      .split(/\s+/)
      .filter(Boolean);
    const names = await Promise.all(
      pids.map((pid) => readFile(`/proc/${pid}/comm`, "utf8").catch(() => "")),
    );

    if (names.some((name) => name.trim() === "flock")) return;
    await delay(10);
  }
  assert.fail("Memory worker did not start its real flock process");
}

for (const oldText of ["old fact", ""]) {
  test(
    `independent registered workers select one ${oldText ? "stale-edit" : "creation"} winner`,
    { timeout: 30_000 },
    async (context) => {
      const fixture = await memoryFixture(context);
      const target = join(fixture.root, path);
      const initial = "old fact\nunrelated\n";

      if (oldText) await writeFile(target, initial);
      const workers = await Promise.all([fixture.worker(), fixture.worker()]);
      const results = await Promise.all(
        workers.map((worker, index) =>
          worker.mutate({ path, oldText, newText: `winner-${index}` }),
        ),
      );

      assert.equal(results.filter(({ ok }) => ok).length, 1, JSON.stringify(results));
      assert.match(results.find(({ ok }) => !ok)!.text, /Memory conflict/);
      const winner = results.findIndex(({ ok }) => ok);

      assert.equal(
        await readFile(target, "utf8"),
        oldText ? `winner-${winner}\nunrelated\n` : `winner-${winner}`,
      );
      assert.equal((await stat(target)).mode & 0o777, 0o600);
      assert.deepEqual(await readdir(join(fixture.root, "global")), ["topic.md"]);
    },
  );
}

test(
  "independent disjoint edits preserve both facts and literal replacement text",
  { timeout: 30_000 },
  async (context) => {
    const fixture = await memoryFixture(context);

    await writeFile(join(fixture.root, path), "first old\nsecond old\n");
    const workers = await Promise.all([fixture.worker(), fixture.worker()]);
    const replacement = "literal $& $$ $` $'";
    const results = await Promise.all([
      workers[0].mutate({ path, oldText: "first old", newText: replacement }),
      workers[1].mutate({ path, oldText: "second old", newText: "second new" }),
    ]);

    assert(
      results.every(({ ok }) => ok),
      JSON.stringify(results),
    );
    assert.equal(await readFile(join(fixture.root, path), "utf8"), `${replacement}\nsecond new\n`);
  },
);

test(
  "real flock blocks a registered mutation until the external descriptor closes",
  { timeout: 30_000 },
  async (context) => {
    const fixture = await memoryFixture(context);

    await writeFile(join(fixture.root, path), "old fact");
    const lock = await holdLock(fixture.root);

    try {
      const worker = await fixture.worker();
      let completed = false;
      const pending = worker
        .mutate({ path, oldText: "old fact", newText: "new fact" })
        .then((result) => {
          completed = true;
          return result;
        });

      await waitForFlock(worker.child);
      await delay(75);
      assert.equal(completed, false);
      assert.equal(await readFile(join(fixture.root, path), "utf8"), "old fact");
      await lock.close();
      assert.equal((await pending).ok, true);
      assert.equal(await readFile(join(fixture.root, path), "utf8"), "new fact");
    } finally {
      await lock.close();
    }
  },
);

test(
  "cancelling a worker waiting on real flock changes nothing and releases its descriptor",
  { timeout: 30_000 },
  async (context) => {
    const fixture = await memoryFixture(context);

    await writeFile(join(fixture.root, path), "old fact");
    const lock = await holdLock(fixture.root);

    try {
      const worker = await fixture.worker();
      const pending = worker.mutate({ path, oldText: "old fact", newText: "cancelled fact" });

      await waitForFlock(worker.child);
      worker.cancel();
      const result = await pending;

      assert.equal(result.ok, false);
      assert.match(result.text, /cancelled|abort/i);
      assert.equal(await readFile(join(fixture.root, path), "utf8"), "old fact");
    } finally {
      await lock.close();
    }

    const worker = await fixture.worker();

    assert.equal(
      (await worker.mutate({ path, oldText: "old fact", newText: "new fact" })).ok,
      true,
    );
    assert.equal(await readFile(join(fixture.root, path), "utf8"), "new fact");
  },
);

test(
  "path traversal, foreign bot scopes and symlinks reject otherwise valid edits",
  { timeout: 30_000 },
  async (context) => {
    const fixture = await memoryFixture(context);
    const target = join(fixture.root, path);

    const foreign = join(fixture.root, "bots/43/topic.md");
    const traversed = join(fixture.root, "topic.md");
    const original = "unique fact\nkeep this fact\n";

    await mkdir(dirname(foreign), { recursive: true });
    await Promise.all([target, foreign, traversed].map((file) => writeFile(file, original)));
    await symlink(target, join(fixture.root, "global/link.md"));
    await symlink(join(fixture.root, "global"), join(fixture.root, "global/linked"));
    const invalidPaths: Array<[string, RegExp]> = [
      ["/global/topic.md", /Invalid memory path or bot scope\./],
      ["global/../topic.md", /Invalid memory path or bot scope\./],
      ["bots/43/topic.md", /Invalid memory path or bot scope\./],
      ["global/link.md", /without symbolic links\./],
      ["global/linked/topic.md", /without symbolic links\./],
    ];

    for (const [invalid, expected] of invalidPaths) {
      const worker = await fixture.worker();
      const result = await worker.mutate({
        path: invalid,
        oldText: "unique fact",
        newText: "changed fact",
      });

      assert.equal(result.ok, false, invalid);
      assert.match(result.text, expected);
      assert.deepEqual(
        await Promise.all([target, foreign, traversed].map((file) => readFile(file, "utf8"))),
        [original, original, original],
      );
    }
    const contents = await readdir(join(fixture.root, "global"));

    assert(!contents.some((name) => name.startsWith(".memory-")));
  },
);

test("ambiguous edits preserve the original facts", { timeout: 30_000 }, async (context) => {
  const fixture = await memoryFixture(context);
  const target = join(fixture.root, path);

  await writeFile(target, "repeat repeat");
  const worker = await fixture.worker();
  const result = await worker.mutate({ path, oldText: "repeat", newText: "changed" });

  assert.equal(result.ok, false);
  assert.match(result.text, /Memory conflict: oldText is missing or ambiguous/);
  assert.equal(await readFile(target, "utf8"), "repeat repeat");
});
