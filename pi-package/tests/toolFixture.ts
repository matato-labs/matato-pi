import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  runToolCall,
  type AgentTool,
  type AgentToolCallOutcome,
} from "@earendil-works/pi-agent-core";
import type { AssistantMessage, JsonObject } from "@earendil-works/pi-ai";
import {
  discoverAndLoadExtensions,
  ExtensionRunner,
  ModelRegistry,
  ModelRuntime,
  SessionManager,
  wrapRegisteredTools,
} from "@earendil-works/pi-coding-agent";

const assistantMessage: AssistantMessage = {
  role: "assistant",
  content: [],
  api: "openai-completions",
  provider: "openai",
  model: "synthetic",
  stopReason: "toolUse",
  timestamp: 0,
  usage: {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 0,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  },
};

export async function loadTools(root: string, extensions: Array<string>) {
  const agentDir = join(root, "agent");

  await mkdir(agentDir, { recursive: true });
  const loaded = await discoverAndLoadExtensions(
    extensions.map((name) => fileURLToPath(new URL(`../extensions/${name}.ts`, import.meta.url))),
    root,
    agentDir,
  );

  assert.deepEqual(loaded.errors, []);
  const modelRuntime = await ModelRuntime.create({
    authPath: join(agentDir, "auth.json"),
    modelsPath: null,
    modelsStorePath: join(agentDir, "models"),
    refreshOnCreate: false,
    allowModelNetwork: false,
  });
  const runner = new ExtensionRunner(
    loaded.extensions,
    loaded.runtime,
    root,
    SessionManager.inMemory(root),
    new ModelRegistry(modelRuntime),
  );

  return wrapRegisteredTools(
    loaded.extensions.flatMap((extension) => [...extension.tools.values()]),
    runner,
  );
}

export function callTool(
  tools: Array<AgentTool>,
  name: string,
  args: JsonObject,
  { signal, id = "host-call" }: { signal?: AbortSignal; id?: string } = {},
) {
  return runToolCall(
    { type: "toolCall", id, name, arguments: args },
    { tools, assistantMessage, context: { messages: [] }, signal },
  );
}

export function resultText(outcome: AgentToolCallOutcome, isError = false) {
  assert.equal(outcome.isError, isError, JSON.stringify(outcome.result));
  assert.equal(outcome.result.content.length, 1);
  const content = outcome.result.content[0];

  assert.equal(content.type, "text");
  return content.text;
}

export function setEnvironment(values: Record<string, string | undefined>) {
  const saved = Object.fromEntries(Object.keys(values).map((key) => [key, process.env[key]]));
  const apply = (entries: Record<string, string | undefined>) => {
    for (const [key, value] of Object.entries(entries)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  };

  apply(values);
  return () => apply(saved);
}
