import assert from "node:assert/strict";
import { fork, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
  mkdtemp,
  mkdir,
  open,
  readFile,
  readdir,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";

import type { Static } from "typebox";

import memoryExtension, { memoryMutateTool } from "../extensions/memory.ts";

type Mutation = Static<typeof memoryMutateTool.parameters>;
type Result = { ok: boolean; error?: string };

async function fixture(run: (root: string) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), "markdown-memory-test-"));

  try {
    await mkdir(join(root, "global"));
    await run(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

async function startWorker(root: string, args: Array<string> = []) {
  const child = fork(new URL("./memoryWorker.ts", import.meta.url), args, {
    execArgv: ["--experimental-strip-types"],
    env: { ...process.env, MATATO_PI_MEMORY_DIR: root, MATATO_PI_AGENT_ID: "42" },
    stdio: ["ignore", "ignore", "inherit", "ipc"],
  });

  const timeout = setTimeout(() => child.kill("SIGKILL"), 20_000);

  timeout.unref();
  child.once("exit", () => clearTimeout(timeout));
  await once(child, "message");

  return child;
}

async function worker(root: string, args: Array<string> = []) {
  const child = await startWorker(root, args);

  return (params: Mutation) => {
    const result = once(child, "message");

    child.send(params);
    return result.then(([message]: Array<Result>) => message);
  };
}

async function concurrent(root: string, mutations: Array<Mutation>) {
  const workers = await Promise.all(mutations.map(() => worker(root)));

  return Promise.all(workers.map((run, index) => run(mutations[index])));
}

const path = "global/topic.md";

test("replacement preserves literal dollar sequences", async () => {
  await fixture(async (root) => {
    await writeFile(join(root, path), "before OLD after");
    const run = await worker(root);
    const newText = "literal $& $$ $` $'";

    assert.deepEqual(await run({ path, oldText: "OLD", newText }), { ok: true });
    assert.equal(await readFile(join(root, path), "utf8"), `before ${newText} after`);
  });
});

// Workers load the registered tool in independent Node processes; all data is synthetic.
test(
  "cross-process disjoint edits retain every change in the same Markdown file",
  { timeout: 30_000 },
  async () => {
    await fixture(async (root) => {
      const mutations = Array.from({ length: 6 }, (_, index) => ({
        path,
        oldText: `fact-${index}: old`,
        newText: `fact-${index}: new`,
      }));

      await writeFile(join(root, path), mutations.map(({ oldText }) => oldText).join("\n"));
      const results = await concurrent(root, mutations);

      assert(
        results.every(({ ok }) => ok),
        JSON.stringify(results),
      );
      assert.equal(
        await readFile(join(root, path), "utf8"),
        mutations.map(({ newText }) => newText).join("\n"),
      );
      assert.deepEqual((await readdir(join(root, "global"))).sort(), ["topic.md"]);
    });
  },
);

test(
  "cross-process forget and unrelated edit preserve the unrelated fact",
  { timeout: 30_000 },
  async () => {
    await fixture(async (root) => {
      await writeFile(join(root, path), "forget this fact\nkeep this fact\n");
      const results = await concurrent(root, [
        { path, oldText: "forget this fact\n", newText: "" },
        { path, oldText: "keep this fact", newText: "updated unrelated fact" },
      ]);

      assert(
        results.every(({ ok }) => ok),
        JSON.stringify(results),
      );
      assert.equal(await readFile(join(root, path), "utf8"), "updated unrelated fact\n");
    });
  },
);

test(
  "cross-process stale edits fail instead of overwriting the winner",
  { timeout: 30_000 },
  async () => {
    await fixture(async (root) => {
      await writeFile(join(root, path), "shared old fact\nunrelated\n");
      const results = await concurrent(root, [
        { path, oldText: "shared old fact", newText: "first update" },
        { path, oldText: "shared old fact", newText: "second update" },
      ]);

      assert.equal(results.filter(({ ok }) => ok).length, 1);
      assert.match(results.find(({ ok }) => !ok)!.error!, /Memory conflict/);
      const staleForget = await (
        await worker(root)
      )({ path, oldText: "shared old fact", newText: "" });

      assert.equal(staleForget.ok, false);
      assert.match(staleForget.error!, /Memory conflict/);
      assert.equal(
        await readFile(join(root, path), "utf8"),
        `${results[0].ok ? "first" : "second"} update\nunrelated\n`,
      );
    });
  },
);

test("a stale correction cannot resurrect a forgotten fact", { timeout: 30_000 }, async () => {
  await fixture(async (root) => {
    await writeFile(join(root, path), "old fact\n");
    assert((await (await worker(root))({ path, oldText: "old fact\n", newText: "" })).ok);
    const stale = await (
      await worker(root)
    )({ path, oldText: "old fact\n", newText: "corrected fact\n" });

    assert.equal(stale.ok, false);
    assert.match(stale.error!, /Memory conflict/);
    await assert.rejects(readFile(join(root, path)), { code: "ENOENT" });
  });
});

test(
  "simultaneous creation cannot replace an existing file; new paths are private",
  { timeout: 30_000 },
  async () => {
    await fixture(async (root) => {
      const nested = "users/discord/123/preferences/writing.md";
      const results = await concurrent(root, [
        { path: nested, oldText: "", newText: "first fact" },
        { path: nested, oldText: "", newText: "second fact" },
      ]);

      assert.equal(results.filter(({ ok }) => ok).length, 1);
      assert.match(results.find(({ ok }) => !ok)!.error!, /Memory conflict/);
      assert.equal(
        await readFile(join(root, nested), "utf8"),
        results[0].ok ? "first fact" : "second fact",
      );
      for (const directory of [
        "users",
        "users/discord",
        "users/discord/123",
        "users/discord/123/preferences",
      ]) {
        assert.equal((await stat(join(root, directory))).mode & 0o777, 0o700);
      }
      assert.equal((await stat(join(root, nested))).mode & 0o777, 0o600);
    });
  },
);

test(
  "an externally held flock blocks mutation until its descriptor closes",
  { timeout: 30_000 },
  async () => {
    await fixture(async (root) => {
      await writeFile(join(root, path), "old fact");
      const lock = await open(join(root, ".memory.lock"), "a", 0o600);

      assert.equal(
        spawnSync("flock", ["-x", "3"], { stdio: ["ignore", "ignore", "inherit", lock.fd] }).status,
        0,
      );
      try {
        const run = await worker(root);
        let completed = false;
        const pending = run({ path, oldText: "old fact", newText: "new fact" }).then((result) => {
          completed = true;
          return result;
        });

        await delay(150);
        assert.equal(completed, false);
        assert.equal(await readFile(join(root, path), "utf8"), "old fact");
        await lock.close();
        assert((await pending).ok);
        assert.equal(await readFile(join(root, path), "utf8"), "new fact");
      } finally {
        await lock.close();
      }
    });
  },
);

test(
  "invalid scopes, ambiguous edits, and symbolic links fail without changing facts",
  { timeout: 30_000 },
  async () => {
    await fixture(async (root) => {
      await writeFile(join(root, path), "repeat repeat");
      await symlink(join(root, "global"), join(root, "alias"));
      await symlink(join(root, path), join(root, "global", "link.md"));
      await symlink(join(root, "global"), join(root, "global", "linked"));
      for (const invalid of [
        "../outside.md",
        "/global/topic.md",
        "global/../topic.md",
        "bots/43/topic.md",
        "users/discord/../topic.md",
        "alias/topic.md",
        "global/link.md",
        "global/linked/topic.md",
        path,
      ]) {
        const result = await (
          await worker(root)
        )({ path: invalid, oldText: "repeat", newText: "changed" });

        assert.equal(result.ok, false, invalid);
      }
      assert.equal(await readFile(join(root, path), "utf8"), "repeat repeat");
    });
  },
);

test(
  "a paused process keeps its lock; killing it releases the lock without stale-lock cleanup",
  { timeout: 30_000 },
  async () => {
    await fixture(async (root) => {
      await writeFile(join(root, path), "old fact");
      const holder = await startWorker(root, ["--hold-lock"]);
      const exited = once(holder, "exit");

      try {
        holder.kill("SIGSTOP");
        const run = await worker(root);
        let completed = false;
        const pending = run({ path, oldText: "old fact", newText: "new fact" }).then((result) => {
          completed = true;
          return result;
        });

        await delay(150);
        assert.equal(completed, false);
        assert.equal(await readFile(join(root, path), "utf8"), "old fact");
        holder.kill("SIGKILL");
        await exited;
        assert((await pending).ok);
        assert.equal(await readFile(join(root, path), "utf8"), "new fact");
        assert((await stat(join(root, ".memory.lock"))).isFile());
      } finally {
        holder.kill("SIGKILL");
        await exited;
      }
    });
  },
);

test(
  "missing flock and cancellation while waiting never mutate or fall back",
  { timeout: 30_000 },
  async () => {
    await fixture(async (root) => {
      await writeFile(join(root, path), "old fact");
      const unavailable = await (
        await worker(root, ["--no-flock"])
      )({ path, oldText: "old fact", newText: "new fact" });

      assert.equal(unavailable.ok, false);
      assert.match(unavailable.error!, /Linux flock is required/);
      const lock = await open(join(root, ".memory.lock"), "a", 0o600);

      assert.equal(
        spawnSync("flock", ["-x", "3"], { stdio: ["ignore", "ignore", "inherit", lock.fd] }).status,
        0,
      );
      try {
        const cancelled = await (
          await worker(root, ["--cancel-wait"])
        )({ path, oldText: "old fact", newText: "new fact" });

        assert.equal(cancelled.ok, false);
        assert.equal(await readFile(join(root, path), "utf8"), "old fact");
      } finally {
        await lock.close();
      }
      assert((await (await worker(root))({ path, oldText: "old fact", newText: "new fact" })).ok);
    });
  },
);

test("package registers memoryMutate and skill requires it for all mutations", async () => {
  const registered: Array<string> = [];

  memoryExtension({
    registerTool: (tool) => {
      registered.push(tool.name);
    },
  });
  assert.deepEqual(registered, ["memoryMutate"]);
  const manifest = JSON.parse(
    await readFile(new URL("../package.json", import.meta.url), "utf8"),
  ) as { pi: { extensions: Array<string> } };

  assert(manifest.pi.extensions.includes("./extensions/memory.ts"));
  const skill = await readFile(new URL("../skills/memory/SKILL.md", import.meta.url), "utf8");

  assert.match(skill, /Use `memoryMutate` for ALL mutations/);
  assert.match(skill, /do not fall back to direct writes/);
  assert.match(skill, /Never delete or replace `\.memory\.lock`/);
});
