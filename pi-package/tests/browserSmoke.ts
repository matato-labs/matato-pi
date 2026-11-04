import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline";
import { promisify } from "node:util";
import { once } from "node:events";
import { mkdtemp, readdir, rm, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import {
  createAgentSession,
  createMcpExtension,
  createToolSearchExtension,
  DefaultResourceLoader,
  SessionManager,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";

const owner = process.env.MATATO_PI_PROCESS_OWNER_ID ?? randomUUID();
process.env.MATATO_PI_PROCESS_OWNER_ID = owner;
const directory = await mkdtemp(join(tmpdir(), "matato-pi-browser-smoke-"));
const server = createServer((_request, response) => {
  response.setHeader("Content-Type", "text/html");
  response.end(`<!doctype html><title>Turn game</title>
    <label>Order <input aria-label="Order" id="order"></label>
    <button onclick="document.querySelector('output').textContent='Turn '+(++turn)+': '+order.value">Submit turn</button>
    <output>Turn 0</output><script>let turn=0;
    order.addEventListener('keydown',e=>{if(e.key==='Enter')document.querySelector('button').click()});
    </script>`);
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
const address = server.address();
assert(address && typeof address !== "string");
const url = `http://127.0.0.1:${address.port}`;

async function createWorker() {
  const loader = new DefaultResourceLoader({
    cwd: directory,
    agentDir: directory,
    additionalExtensionPaths: [
      resolve(process.env.MATATO_PI_BROWSER_PACKAGE ?? "../dist/piPackage"),
    ],
    extensionFactories: [createToolSearchExtension(), createMcpExtension()],
    noSkills: true,
    noPromptTemplates: true,
    noThemes: true,
  });
  await loader.reload();
  assert.deepEqual(loader.getExtensions().errors, []);

  const { session } = await createAgentSession({
    cwd: directory,
    agentDir: directory,
    resourceLoader: loader,
    settingsManager: SettingsManager.inMemory({ defaultTools: ["tool_search"] }),
    sessionManager: SessionManager.inMemory(),
  });
  await session.bindExtensions({ onError: (error) => console.error(error) });
  for (const name of (await readdir(tmpdir())).filter((entry) =>
    entry.startsWith(`matato-pi-browser-${owner}-`),
  ))
    assert.equal((await stat(join(tmpdir(), name))).mode & 0o777, 0o700);
  const search = session.agent.state.tools.find((tool) => tool.name === "tool_search");
  assert(search);
  const discovery = await search.execute("discover", {
    query: "matato-pi-browser browser navigate",
    limit: 5,
  });
  for (
    let attempt = 0;
    attempt < 100 &&
    !session.getAllTools().some((tool) => tool.name.startsWith("mcp__matato_pi_browser__"));
    attempt++
  )
    await delay(100);
  const names = session.getAllTools().map((tool) => tool.name);
  assert(
    names.some((name) => name === "mcp__matato_pi_browser__browser_navigate"),
    JSON.stringify({ discovery, names }),
  );
  session.setActiveToolsByName(names);

  async function call(name: string, args: object = {}, signal?: AbortSignal) {
    const tool = session.agent.state.tools.find(
      (candidate) => candidate.name === `mcp__matato_pi_browser__${name}`,
    );
    assert(tool, `Missing ${name}`);
    const result = await tool.execute(`smoke-${name}`, args, signal);
    const text = result.content
      .filter((part) => part.type === "text")
      .map((part) => part.text)
      .join("\n");
    assert(!result.isError, text);
    return text;
  }
  return {
    call,
    async close() {
      await session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
      session.dispose();
    },
  };
}

async function processTree() {
  const { stdout } = await promisify(execFile)("ps", ["-eo", "pid=,ppid=,pgid=,stat=,comm="]);
  return stdout
    .trim()
    .split("\n")
    .map((line) => {
      const [pid, parent, group, state, command] = line.trim().split(/\s+/);
      return {
        pid: Number(pid),
        parent: Number(parent),
        group: Number(group),
        state: state!,
        command: command!,
      };
    })
    .filter((entry) => !entry.state.startsWith("Z") && entry.command !== "ps");
}

async function descendants() {
  const tree = await processTree();
  const owned = new Set([process.pid]);
  for (let count = -1; count !== owned.size;) {
    count = owned.size;
    tree.forEach((entry) => {
      if (owned.has(entry.parent)) owned.add(entry.pid);
    });
  }
  return tree.filter((entry) => entry.pid !== process.pid && owned.has(entry.pid));
}

async function stopFixture() {
  process.on("SIGTERM", () => {});
  const worker = await createWorker();
  await worker.call("browser_navigate", { url });
  const pids = (await descendants()).map((entry) => entry.pid);
  createInterface({ input: process.stdin }).on("line", (line) => {
    const command = JSON.parse(line) as { id: string; type: string };
    console.log(
      JSON.stringify({
        id: command.id,
        type: "response",
        command: command.type,
        success: true,
        data: { sessionId: JSON.stringify({ pids, owner }) },
      }),
    );
  });
  // Intentionally keep the server alive after stdin closes to exercise forced worker cleanup.
}

if (process.argv.includes("--stop-fixture")) {
  await stopFixture();
} else {
  const workers: Array<Awaited<ReturnType<typeof createWorker>>> = [];
  try {
    const first = await createWorker();
    workers.push(first);
    assert(!(await descendants()).some((entry) => /brave|chrome|chromium/.test(entry.command)));
    console.log("Production package registered through Pi MCP; lazy browser launch verified");
    await first.call("browser_navigate", { url });
    let snapshot = await first.call("browser_snapshot");
    assert.match(snapshot, /Turn 0/);
    const { stdout: environments } = await promisify(execFile)(
      "ps",
      ["axeww", "-o", "pid=,stat=,command="],
      { maxBuffer: 16 * 1024 * 1024 },
    );
    for (const entry of await descendants()) {
      assert(
        environments
          .split("\n")
          .some(
            (line) =>
              Number(line.trim().split(/\s+/)[0]) === entry.group &&
              (line.includes(`MATATO_PI_PROCESS_OWNER_ID=${owner}`) ||
                line.includes(`matato-pi-browser-${owner}-`)),
          ),
        `Missing ownership marker on ${entry.command} (${entry.pid}) group ${entry.group}`,
      );
    }
    const input = snapshot.match(/textbox "Order" \[ref=([^\]]+)\]/)?.[1];
    assert(input, snapshot);
    await first.call("browser_type", { target: input, text: "12", element: "Order" });
    snapshot = await first.call("browser_snapshot");
    const button = snapshot.match(/button "Submit turn" \[ref=([^\]]+)\]/)?.[1];
    assert(button, snapshot);
    await first.call("browser_click", { target: button, element: "Submit turn" });
    snapshot = await first.call("browser_snapshot");
    assert.match(snapshot, /Turn 1: 12/);
    await first.call("browser_type", { target: input, text: "7", element: "Order" });
    await first.call("browser_press_key", { key: "Enter" });
    snapshot = await first.call("browser_snapshot");
    assert.match(snapshot, /Turn 2: 7/);
    await first.call("browser_evaluate", {
      function: "() => { document.cookie = 'worker=first'; return document.cookie; }",
    });
    const second = await createWorker();
    workers.push(second);
    await second.call("browser_navigate", { url });
    snapshot = await second.call("browser_snapshot");
    assert.match(snapshot, /Turn 0/);
    assert(
      !(await second.call("browser_evaluate", { function: "() => document.cookie" })).includes(
        "worker=first",
      ),
    );
    const controller = new AbortController();
    const waiting = first.call("browser_wait_for", { text: "Never appears" }, controller.signal);
    await delay(200);
    controller.abort();
    await assert.rejects(waiting);
    // Cancellation does not undo the two completed turns or replay the click.
    snapshot = await first.call("browser_snapshot");
    assert.match(snapshot, /Turn 2: 7/);
    console.log(
      "PASS navigation, inspect, type, click, keyboard, turn state, two-worker cookie isolation, cancellation without replay",
    );
  } finally {
    const owned = await descendants();
    for (const worker of workers) await worker.close();
    let survivors = owned;
    for (let attempt = 0; attempt < 50 && survivors.length; attempt++) {
      await delay(100);
      const live = new Set((await processTree()).map((entry) => entry.pid));
      survivors = owned.filter((entry) => live.has(entry.pid));
    }
    assert.deepEqual(survivors, [], "Owned MCP/browser processes survived shutdown");
    // This standalone SDK harness has no PiProcess host to perform post-exit artifact cleanup.
    for (const name of (await readdir(tmpdir())).filter((entry) =>
      entry.startsWith(`matato-pi-browser-${owner}-`),
    ))
      await rm(join(tmpdir(), name), { recursive: true, force: true });
    server.close();
    await rm(directory, { recursive: true, force: true });
  }
  console.log("PASS orderly MCP shutdown");
}
