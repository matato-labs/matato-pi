import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { discoverAndLoadExtensions } from "@earendil-works/pi-coding-agent";

import { callTool, loadTools, resultText } from "./toolFixture.ts";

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
  "extensions/browser.ts": [],
  "extensions/memory.ts": ["memoryMutate"],
  "extensions/pdf.ts": [
    "pdf_text",
    "pdf_tables",
    "pdf_merge",
    "pdf_split",
    "pdf_rotate",
    "pdf_watermark",
    "pdf_create",
    "pdf_fill",
    "pdf_encrypt",
    "pdf_decrypt",
    "pdf_images",
    "pdf_ocr",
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

test("SDK loads eight extensions and browser MCP", { concurrency: false }, async () => {
  const root = await mkdtemp(join(tmpdir(), "matato-pi-extension-smoke-"));
  const browserEnvironment = Object.entries(process.env).filter(
    ([key]) =>
      key.startsWith("MATATO_PI_BROWSER_") ||
      key.startsWith("PLAYWRIGHT_MCP_") ||
      key === "MATATO_PI_PROCESS_OWNER_ID",
  );

  try {
    for (const [key] of browserEnvironment) delete process.env[key];

    const cwd = join(root, "cwd");
    const agentDir = join(root, "agent");

    await mkdir(cwd);
    await mkdir(agentDir);

    // Load registrations only; do not bind a session or start MCP processes.
    const loaded = await discoverAndLoadExtensions([packageRoot], cwd, agentDir);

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

    const servers = loaded.runtime.mcpServers.list();

    assert.deepEqual(
      servers.map(({ name, extensionPath }) => ({ name, extensionPath })),
      [{ name: "matato-pi-browser", extensionPath: join(packageRoot, "extensions/browser.ts") }],
    );

    const { config } = servers[0];

    assert("command" in config);
    assert.equal(config.command, "node");
    assert(config.args);
    assert.match(config.args[0], /@playwright\/mcp\/cli\.js$/);
    assert(existsSync(config.args[0]));
    assert(config.args.includes("--user-data-dir"));
    assert(config.args.includes("--sandbox"));
    assert(!config.args.includes("--executable-path"));
    assert.equal(config.exposure, "deferred");
    assert.deepEqual(config.env, { PLAYWRIGHT_MCP_HEADLESS: "false" });
  } finally {
    for (const [key, value] of browserEnvironment) process.env[key] = value;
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
