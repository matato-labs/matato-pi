import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import {
  createAgentSession,
  DefaultResourceLoader,
  SessionManager,
} from "@earendil-works/pi-coding-agent";

import { callTool, loadTools, resultText, setEnvironment } from "./toolFixture.ts";

const packageRoot = fileURLToPath(new URL("../", import.meta.url));
const expectedTools: Record<string, Array<string>> = {
  "extensions/automations.ts": [
    "automationList",
    "automationGet",
    "automationCreate",
    "automationUpdate",
    "automationDelete",
  ],
  "extensions/bot-messages.ts": [
    "create_bot",
    "update_bot",
    "delete_bot",
    "list_bots",
    "send_bot_message",
    "bot_message_status",
    "list_threads",
  ],
  "extensions/channels.ts": [
    "channelStatus",
    "channelAction",
    "messageDestinations",
    "messageSend",
    "messageStatus",
  ],
  "extensions/browser.ts": [
    "browser_navigate",
    "browser_snapshot",
    "browser_take_screenshot",
    "browser_click",
    "browser_type",
    "browser_press_key",
    "browser_tabs",
  ],
  "extensions/memory.ts": ["memoryMutate"],
  "extensions/pdf.ts": [
    "pdf_text",
    "pdf_merge",
    "pdf_split",
    "pdf_rotate",
    "pdf_watermark",
    "pdf_create",
    "pdf_fill",
    "pdf_encrypt",
    "pdf_decrypt",
  ],
  "extensions/secrets.ts": ["getSecret"],
  "extensions/webhooks.ts": [
    "webhookList",
    "webhookCreate",
    "webhookUpdate",
    "webhookDelete",
    "webhookRotate",
  ],
};

test("SDK loads eight extensions and native browser tools", { concurrency: false }, async () => {
  const root = await mkdtemp(join(tmpdir(), "matato-pi-extension-smoke-"));
  const restoreEnvironment = setEnvironment({
    PORT: "43210",
    MATATO_PI_BRIDGE_TOKEN: "disposableBridgeToken",
    MATATO_PI_SESSION_ID: "disposableSession",
  });

  try {
    const cwd = join(root, "cwd");
    const agentDir = join(root, "agent");

    await mkdir(cwd);
    await mkdir(agentDir);

    const resourceLoader = new DefaultResourceLoader({
      cwd,
      agentDir,
      additionalExtensionPaths: [packageRoot],
      disabledBuiltinExtensions: ["mcp", "codemode", "tool-search"],
    });
    await resourceLoader.reload();
    const loaded = resourceLoader.getExtensions();

    assert.deepEqual(loaded.errors, []);
    assert.equal(loaded.extensions.length, 8);
    assert.deepEqual(
      Object.fromEntries(
        loaded.extensions.map((extension) => [
          relative(packageRoot, extension.path),
          [...extension.tools.keys()],
        ]),
      ),
      expectedTools,
    );

    assert.deepEqual(loaded.runtime.mcpServers.list(), []);

    const { session } = await createAgentSession({
      cwd,
      agentDir,
      resourceLoader,
      sessionManager: SessionManager.inMemory(cwd),
    });

    try {
      assert.deepEqual(
        session.getActiveToolNames().filter((name) => name.startsWith("browser_")),
        expectedTools["extensions/browser.ts"],
      );
    } finally {
      session.dispose();
    }
  } finally {
    restoreEnvironment();
    await rm(root, { recursive: true, force: true });
  }
});

test("memory persists create, edit, and delete", { concurrency: false }, async () => {
  const root = await mkdtemp(join(tmpdir(), "matato-pi-memory-smoke-"));
  const previousMemoryDir = process.env.MATATO_PI_MEMORY_DIR;

  try {
    process.env.MATATO_PI_MEMORY_DIR = root;
    const tools = await loadTools(root, ["memory"]);

    const path = "global/smoke.md";
    const target = join(root, path);
    const original = "# Smoke memory\nFavorite color: blue\nKeep this fact.\n";
    const edited = "# Smoke memory\nFavorite color: green\nKeep this fact.\n";

    resultText(await callTool(tools, "memoryMutate", { path, oldText: "", newText: original }));
    assert.equal(await readFile(target, "utf8"), original);

    resultText(
      await callTool(tools, "memoryMutate", {
        path,
        oldText: "Favorite color: blue",
        newText: "Favorite color: green",
      }),
    );
    assert.equal(await readFile(target, "utf8"), edited);

    resultText(await callTool(tools, "memoryMutate", { path, oldText: edited, newText: "" }));
    await assert.rejects(readFile(target, "utf8"), { code: "ENOENT" });
  } finally {
    if (previousMemoryDir === undefined) delete process.env.MATATO_PI_MEMORY_DIR;
    else process.env.MATATO_PI_MEMORY_DIR = previousMemoryDir;

    await rm(root, { recursive: true, force: true });
  }
});
