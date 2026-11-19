import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { JsonObject } from "@earendil-works/pi-ai";

import { loadTools, setEnvironment } from "./toolFixture.ts";

export const token = "syntheticBridgeCredential";
export const session = "syntheticSessionContext";
export const secretKey = " service /?#% 🔐 ";
export const webhookId = "12345678-1234-4234-8234-123456789abc";
export const automation = {
  job_name: "Review",
  schedule: "0 9 * * *",
  user_prompt: "Review changes",
};
export const destination = {
  connection_id: 17,
  channel_key: "42",
  thread_key: "99",
  guild_key: "7",
};
export type Scenario = { name: string; args: JsonObject };
type Call = { method: string; path: string; headers: IncomingHttpHeaders; body: string };

async function listen(server: Server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();

  assert(address && typeof address !== "string");
  return `http://127.0.0.1:${address.port}`;
}

async function close(server: Server) {
  const closed = once(server, "close");

  server.close();
  server.closeAllConnections();
  await closed;
}

export async function bridgeFixture() {
  const root = await mkdtemp(join(tmpdir(), "registered-bridge-"));
  const state = {
    calls: new Array<Call>(),
    attempts: 0,
    foreignCalls: 0,
    status: 200,
    response: '{"ok":true}',
    location: "",
    onReceipt: undefined as (() => void) | undefined,
  };
  const server = createServer(async (req, res) => {
    const chunks: Array<Buffer> = [];

    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    state.calls.push({
      method: req.method!,
      path: req.url!,
      headers: req.headers,
      body: Buffer.concat(chunks).toString(),
    });
    if (state.onReceipt) return state.onReceipt();

    res.writeHead(state.status, {
      "Content-Type": "application/json",
      ...(state.location ? { Location: state.location } : {}),
    });
    res.end(state.status === 204 ? undefined : state.response);
  });
  const foreign = createServer((_req, res) => {
    state.foreignCalls++;
    res.end("Credentials must never reach this server.");
  });
  const base = await listen(server);
  const foreignUrl = await listen(foreign);
  const restoreEnvironment = setEnvironment({
    PORT: new URL(base).port,
    MATATO_PI_BRIDGE_TOKEN: token,
    MATATO_PI_SESSION_ID: session,
    MATATO_PI_AGENT_ID: "42",
    WEB_APP_URL: foreignUrl,
  });
  const tools = await loadTools(root, [
    "automations",
    "bot-messages",
    "channels",
    "webhooks",
    "secrets",
    "browser",
  ]);
  const originalFetch = globalThis.fetch;

  globalThis.fetch = (input, init) => {
    state.attempts++;
    const url = new URL(String(input));

    assert(["127.0.0.1", "localhost"].includes(url.hostname));
    assert.equal(url.port, new URL(base).port);
    // Automations use localhost; map only that hostname to avoid IPv6 listener differences.
    return originalFetch(
      url.hostname === "localhost" ? new URL(url.pathname + url.search, base) : input,
      init,
    );
  };

  return {
    tools,
    state,
    base,
    foreignUrl,
    async dispose() {
      globalThis.fetch = originalFetch;
      restoreEnvironment();
      await Promise.all([close(server), close(foreign)]);
      await rm(root, { recursive: true, force: true });
    },
  };
}
