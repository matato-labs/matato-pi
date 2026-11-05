import assert from "node:assert/strict";
import { after, beforeEach, test } from "node:test";

import type {
  ExtensionAPI,
  ExtensionContext,
  ToolCallEvent,
  ToolDefinition,
} from "@earendil-works/pi-coding-agent";

import memoryExtension, { createMemoryTools, type MemoryRecord } from "../extensions/memory.ts";

const memory: MemoryRecord = {
  id: "7c207390-92ca-4cf6-932c-b1e0047b10d2",
  agent_id: 3,
  source_session_id: "origin-session",
  scope: "private",
  text: "Prefer short status reports.",
  revision: 1,
  inserted_at: "2026-01-01T00:00:00.000Z",
  updated_at: "2026-01-01T00:00:00.000Z",
};
const originalFetch = globalThis.fetch;
const keys = [
  "PORT",
  "MATATO_PI_AGENT_ID",
  "MATATO_PI_SESSION_ID",
  "MATATO_PI_BRIDGE_TOKEN",
] as const;
const originalEnv = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
let calls = 0;

beforeEach(() => {
  process.env.PORT = "4000";
  process.env.MATATO_PI_AGENT_ID = "3";
  process.env.MATATO_PI_SESSION_ID = "session";
  process.env.MATATO_PI_BRIDGE_TOKEN = "bridge-token";
  calls = 0;
  globalThis.fetch = async () => {
    calls++;
    return new Response(
      JSON.stringify({ memories: [memory], total: 1, matched: 1, fallback: false }),
    );
  };
});

after(() => {
  globalThis.fetch = originalFetch;
  for (const key of keys) {
    if (originalEnv[key] === undefined) delete process.env[key];
    else process.env[key] = originalEnv[key];
  }
});

test("extension registers exactly the four public tools", () => {
  const names: Array<string> = [];
  const pi: Pick<ExtensionAPI, "registerTool" | "on"> = {
    registerTool: (tool) => {
      names.push(tool.name);
      assert.equal(tool.executionMode, "sequential");
    },
    on: () => () => {},
  };

  memoryExtension(pi as ExtensionAPI);
  assert.deepEqual(names, ["memorySearch", "memoryCreate", "memoryUpdate", "memoryDelete"]);
});

type Hook = (
  event: ToolCallEvent,
  context: ExtensionContext,
) => void | { block?: boolean; reason?: string };

function registeredExtension() {
  const hooks = new Map<string, Hook>();
  const registered = createMemoryTools();
  const pi: Pick<ExtensionAPI, "registerTool" | "on"> = {
    registerTool: (tool) => {
      assert.equal(tool.executionMode, "sequential");
      if (tool.name === "memorySearch")
        registered.memorySearchTool = tool as ToolDefinition as typeof registered.memorySearchTool;
      if (tool.name === "memoryUpdate")
        registered.memoryUpdateTool = tool as ToolDefinition as typeof registered.memoryUpdateTool;
      if (tool.name === "memoryDelete")
        registered.memoryDeleteTool = tool as ToolDefinition as typeof registered.memoryDeleteTool;
    },
    on: (name, handler) => {
      hooks.set(name, handler as Hook);
      return () => {};
    },
  };

  memoryExtension(pi as ExtensionAPI);
  return { hooks, registered };
}

function invokeHook(
  hooks: Map<string, Hook>,
  name: string,
  { reference = 1, toolName = "memoryDelete" } = {},
) {
  return hooks.get(name)!(
    { type: "tool_call", toolName, toolCallId: "call", input: { reference } },
    {} as ExtensionContext,
  );
}

test("registered preflight rejects same-response guesses and permits the next turn", async () => {
  const { hooks, registered } = registeredExtension();

  invokeHook(hooks, "before_agent_start");
  invokeHook(hooks, "turn_start");
  assert.equal(invokeHook(hooks, "tool_call")?.block, true);
  assert.equal((await registered.memorySearchTool.execute("first-search", {})).isError, false);
  assert.equal(invokeHook(hooks, "tool_call")?.block, true);
  const count = calls;

  assert.equal(
    (await registered.memoryDeleteTool.execute("execute-guard", { reference: 1 })).isError,
    true,
  );
  assert.equal(calls, count);
  invokeHook(hooks, "turn_start");
  assert.equal(invokeHook(hooks, "tool_call"), undefined);
  assert.equal(
    invokeHook(hooks, "tool_call", { reference: 99, toolName: "memoryUpdate" })?.block,
    true,
  );
  assert.equal(
    invokeHook(hooks, "tool_call", { reference: 99, toolName: "memorySearch" }),
    undefined,
  );
});

test("registered lifecycle hooks expire references without resetting the counter", async () => {
  const { hooks, registered } = registeredExtension();
  let previous = 0;

  for (const name of ["before_agent_start", "session_start", "session_shutdown", "session_tree"]) {
    const receipt = await registered.memorySearchTool.execute("search", {});
    const reference = (
      JSON.parse(receipt.content[0].text) as { memories: Array<{ reference: number }> }
    ).memories[0]!.reference;

    assert(reference > previous);
    invokeHook(hooks, "turn_start");
    assert.equal(invokeHook(hooks, "tool_call", { reference }), undefined);
    invokeHook(hooks, name);
    const count = calls;

    assert.equal(invokeHook(hooks, "tool_call", { reference })?.block, true);
    assert.equal(
      (await registered.memoryDeleteTool.execute("expired", { reference })).isError,
      true,
    );
    assert.equal(calls, count);
    previous = reference;
  }
});

test("a new prompt prevents an in-flight search from restoring old references", async () => {
  const { hooks, registered } = registeredExtension();
  let finish: (receipt: Response) => void = () => assert.fail("missing search");

  globalThis.fetch = () =>
    new Promise<Response>((resolve) => {
      finish = resolve;
    });
  const pending = registered.memorySearchTool.execute("old-prompt", {});

  invokeHook(hooks, "before_agent_start");
  finish(
    new Response(JSON.stringify({ memories: [memory], total: 1, matched: 1, fallback: false })),
  );
  assert.equal((await pending).isError, true);
  invokeHook(hooks, "turn_start");
  assert.equal(invokeHook(hooks, "tool_call")?.block, true);
  assert.equal(calls, 0);
});

test("turn snapshots reject guessed same-response references before execution", async () => {
  const tools = createMemoryTools();

  tools.beginTurn();
  assert.equal(tools.guardMutation(1), false);
  assert.equal((await tools.memorySearchTool.execute("lookup", {})).isError, false);
  assert.equal(tools.guardMutation(1), false);
  tools.beginTurn();
  assert.equal(tools.guardMutation(1), true);
  tools.clearReferences();
  assert.equal(tools.guardMutation(1), false);
});
