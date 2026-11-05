import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { createServer, type IncomingHttpHeaders } from "node:http";
import { once } from "node:events";

import type { TSchema } from "typebox";
import { Value } from "typebox/value";

import memoryExtension, {
  memorySearchTool,
  memoryCreateTool,
  memoryUpdateTool,
  memoryDeleteTool,
  type MemoryRecord,
} from "../extensions/memory.ts";

const id = "7c207390-92ca-4cf6-932c-b1e0047b10d2";
const otherId = "039d19fb-8dad-40d6-abd8-e67fbe7cd873";
const memory: MemoryRecord = {
  id,
  agent_id: 3,
  source_session_id: "origin-session",
  scope: "private",
  text: "Prefer short status reports.",
  revision: 1,
  inserted_at: "2026-01-01T00:00:00.000Z",
  updated_at: "2026-01-01T00:00:00.000Z",
};
const calls: Array<{ method: string; path: string; headers: IncomingHttpHeaders; body: string }> =
  [];
let status = 200;
let response = "";
let location = "";
let onReceipt: (() => void) | undefined;
const server = createServer(async (req, res) => {
  const chunks: Array<Buffer> = [];

  for await (const chunk of req) chunks.push(Buffer.from(chunk));

  calls.push({
    method: req.method!,
    path: req.url!,
    headers: req.headers,
    body: Buffer.concat(chunks).toString(),
  });

  if (onReceipt) {
    onReceipt();
    return;
  }

  res.writeHead(status, {
    "Content-Type": "application/json",
    ...(location ? { Location: location } : {}),
  });
  res.end(response);
});
const originalFetch = globalThis.fetch;
const keys = [
  "PORT",
  "MATATO_PI_SESSION_ID",
  "MATATO_PI_BRIDGE_TOKEN",
  "MATATO_PI_AGENT_ID",
] as const;
const originalEnv = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
const token = "private-bridge-token";
const sessionId = "private-session-id";
let port = "";

function searchReceipt(records = [memory], fallback = false) {
  return JSON.stringify({
    memories: records,
    total: records.length,
    matched: fallback ? 0 : records.length,
    fallback,
  });
}

before(async () => {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();

  assert(address && typeof address !== "string");
  port = String(address.port);
});
beforeEach(() => {
  process.env.PORT = port;
  process.env.MATATO_PI_SESSION_ID = sessionId;
  process.env.MATATO_PI_BRIDGE_TOKEN = token;
  process.env.MATATO_PI_AGENT_ID = "3";
  globalThis.fetch = originalFetch;
  status = 200;
  response = searchReceipt();
  location = "";
  onReceipt = undefined;
});
after(async () => {
  globalThis.fetch = originalFetch;
  for (const key of keys) {
    if (originalEnv[key] === undefined) delete process.env[key];
    else process.env[key] = originalEnv[key];
  }
  server.closeAllConnections();
  server.close();
  await once(server, "close");
});

test("extension registers exactly the four public tools", () => {
  const names: Array<string> = [];

  memoryExtension({
    registerTool: (tool) => {
      names.push(tool.name);
    },
  } as Parameters<typeof memoryExtension>[0]);
  assert.deepEqual(names, ["memorySearch", "memoryCreate", "memoryUpdate", "memoryDelete"]);
});

test("search browses own private and global recent records with a bounded default", async () => {
  const result = await memorySearchTool.execute("browse", {});
  const call = calls.at(-1)!;

  assert.equal(result.isError, false);
  assert.deepEqual(JSON.parse(result.content[0].text), JSON.parse(response));
  assert.equal(call.method, "GET");
  assert.equal(call.path, "/api/internal/memories?limit=5");
  assert.equal(call.headers.authorization, `Bearer ${token}`);
  assert.equal(call.headers["x-matato-pi-session"], sessionId);
  assert.equal(call.body, "");
  await memorySearchTool.execute("blank", { query: " \n " });
  assert.equal(calls.at(-1)!.path, call.path);
});

test("default search accepts both visible scopes and rejects a foreign private receipt", async () => {
  response = searchReceipt([memory, { ...memory, id: otherId, scope: "global", agent_id: 9 }]);
  assert.equal((await memorySearchTool.execute("both", {})).isError, false);
  response = searchReceipt([{ ...memory, agent_id: 9 }]);
  assert.equal((await memorySearchTool.execute("foreign", {})).isError, true);
  response = searchReceipt([{ ...memory, scope: "global" }]);
  assert.equal(
    (await memorySearchTool.execute("private-only", { scope: "private" })).isError,
    true,
  );
});

test("query is encoded, global scope is explicit, and lexical fallback stays explicit", async () => {
  response = searchReceipt([{ ...memory, scope: "global" }], true);
  const result = await memorySearchTool.execute("search", {
    query: " reports /?& ",
    scope: "global",
    limit: 10,
  });
  const url = new URL(calls.at(-1)!.path, "http://127.0.0.1");

  assert.equal(result.isError, false);
  assert.equal(url.searchParams.get("query"), "reports /?&");
  assert.equal(url.searchParams.get("scope"), "global");
  assert.equal(url.searchParams.get("limit"), "10");
  assert.deepEqual(JSON.parse(result.content[0].text), JSON.parse(response));
  response = searchReceipt([]);
  assert.equal((await memorySearchTool.execute("empty", {})).isError, false);
});

test("create/update/delete send only the contract fields and validate receipts", async () => {
  response = JSON.stringify({ memory });
  assert.equal((await memoryCreateTool.execute("create", { text: memory.text })).isError, false);
  assert.equal(calls.at(-1)!.method, "POST");
  assert.equal(calls.at(-1)!.path, "/api/internal/memories");
  assert.deepEqual(JSON.parse(calls.at(-1)!.body), { text: memory.text, scope: "private" });
  response = JSON.stringify({ memory: { ...memory, scope: "global" } });
  assert.equal(
    (await memoryCreateTool.execute("global", { text: memory.text, scope: "global" })).isError,
    false,
  );
  assert.deepEqual(JSON.parse(calls.at(-1)!.body), { text: memory.text, scope: "global" });

  const text = "Prefer detailed incident reports.";

  response = JSON.stringify({ memory: { ...memory, text, revision: 2 } });
  assert.equal(
    (await memoryUpdateTool.execute("update", { id, revision: 1, text })).isError,
    false,
  );
  assert.equal(calls.at(-1)!.method, "PATCH");
  assert.equal(calls.at(-1)!.path, `/api/internal/memories/${id}`);
  assert.deepEqual(JSON.parse(calls.at(-1)!.body), { revision: 1, text });
  response = JSON.stringify({ id, deleted: true, revision: 2 });
  assert.equal((await memoryDeleteTool.execute("delete", { id, revision: 2 })).isError, false);
  assert.equal(calls.at(-1)!.method, "DELETE");
  assert.deepEqual(JSON.parse(calls.at(-1)!.body), { revision: 2 });
});

function assertStrictFields(schema: TSchema, params: object) {
  assert(Value.Check(schema, params));
  for (const field of [
    "agent_id",
    "owner",
    "permission",
    "allowGlobal",
    "token",
    "session_id",
    "scopeOverride",
  ]) {
    assert.equal(Value.Check(schema, { ...params, [field]: "forged" }), false);
  }
}

test("strict schemas reject identity, permission, unsupported fields and invalid bounds", () => {
  assertStrictFields(memorySearchTool.parameters, {});
  assertStrictFields(memoryCreateTool.parameters, { text: "fact" });
  assertStrictFields(memoryUpdateTool.parameters, { id, revision: 1, text: "fact" });
  assertStrictFields(memoryDeleteTool.parameters, { id, revision: 1 });
  for (const limit of [0, 11, 1.5, "5"])
    assert.equal(Value.Check(memorySearchTool.parameters, { limit }), false);
  assert(Value.Check(memorySearchTool.parameters, { limit: 1, query: "x".repeat(256) }));
  assert.equal(Value.Check(memorySearchTool.parameters, { query: "x".repeat(257) }), false);
  assert.equal(Value.Check(memoryCreateTool.parameters, { text: "fact", scope: "team" }), false);
  for (const revision of [0, -1, 1.1, Number.MAX_SAFE_INTEGER + 1]) {
    assert.equal(Value.Check(memoryDeleteTool.parameters, { id, revision }), false);
  }
  assert.equal(
    Value.Check(memoryUpdateTool.parameters, { id: "../other", revision: 1, text: "fact" }),
    false,
  );
  assert.equal(
    Value.Check(memoryUpdateTool.parameters, { id, revision: 1, text: "fact", scope: "global" }),
    false,
  );
});

test("runtime rejects invalid fields and UTF-8 overflow without HTTP, while exact byte bounds work", async () => {
  const count = calls.length;

  for (const text of ["", "   ", "x".repeat(2049), "é".repeat(1025), "😀".repeat(513)]) {
    const result = await memoryCreateTool.execute("invalid", { text });

    assert.equal(result.isError, true);
    assert.match(result.content[0].text, /No request sent/);
  }
  assert.equal(
    (await memorySearchTool.execute("invalid", { query: "é".repeat(129) })).isError,
    true,
  );
  assert.equal((await memorySearchTool.execute("invalid", { limit: 11 })).isError, true);
  assert.equal(
    (
      await memoryDeleteTool.execute("invalid", { id, revision: 1, owner: 2 } as {
        id: string;
        revision: number;
      })
    ).isError,
    true,
  );
  assert.equal(calls.length, count);

  for (const text of ["x".repeat(2048), "é".repeat(1024), "😀".repeat(512)]) {
    response = JSON.stringify({ memory: { ...memory, text } });
    assert.equal((await memoryCreateTool.execute("boundary", { text })).isError, false);
  }
  response = searchReceipt([]);
  assert.equal(
    (await memorySearchTool.execute("boundary", { query: "é".repeat(128) })).isError,
    false,
  );
});

async function assertInvalidHostContext(key: (typeof keys)[number]) {
  const saved = process.env[key];

  for (const value of [
    "",
    "\ninvalid",
    ...(key === "PORT" ? ["0", "65536", "4@remote", "4000/path", "1.5"] : []),
  ]) {
    process.env[key] = value;
    const result = await memorySearchTool.execute("bad-host", {});

    assert.equal(result.isError, true);
    assert.match(result.content[0].text, /No request sent/);
  }
  if (key !== "PORT") {
    delete process.env[key];
    assert.equal((await memorySearchTool.execute("missing", {})).isError, true);
  }
  process.env[key] = saved;
}

test("all missing or malformed host context fails closed without HTTP", async () => {
  const count = calls.length;

  for (const key of keys) await assertInvalidHostContext(key);
  assert.equal(calls.length, count);
});

test("missing PORT uses the established loopback default and never sends agent identity", async () => {
  delete process.env.PORT;
  globalThis.fetch = async (input, init) => {
    assert.equal(String(input), "http://127.0.0.1:4000/api/internal/memories?limit=5");
    assert.equal(init?.redirect, "error");
    assert(!JSON.stringify(init).includes("agent_id"));
    return new Response(searchReceipt());
  };
  assert.equal((await memorySearchTool.execute("default", {})).isError, false);
});

test("HTTP errors retain actionable status, hide response bodies and never retry mutations", async () => {
  for (const code of [401, 403, 404, 409, 422, 500]) {
    status = code;
    response = `${token} ${sessionId} server-private-body`;
    const count = calls.length;
    const result = await memoryUpdateTool.execute("error", {
      id,
      revision: 1,
      text: "corrected fact",
    });
    const text = result.content[0].text;

    assert.equal(result.isError, true);
    assert.match(text, new RegExp(`HTTP ${code}`));
    assert(!text.includes(token));
    assert(!text.includes(sessionId));
    assert(!text.includes("server-private-body"));
    if (code === 403) assert.match(text, /host message checkbox.*CURRENT user turn.*do not retry/);
    if (code === 409) assert.match(text, /revision conflict.*Search/);
    assert.equal(calls.length, count + 1);
  }
});

test("false deletion, mismatched IDs/revisions and malformed receipts never confirm success", async () => {
  for (const receipt of [
    { id, deleted: false, revision: 1 },
    { id: otherId, deleted: true, revision: 1 },
    { id, deleted: true, revision: 2 },
    {},
  ]) {
    response = JSON.stringify(receipt);
    assert.equal((await memoryDeleteTool.execute("no-op", { id, revision: 1 })).isError, true);
  }
  for (const record of [
    memory,
    { ...memory, id: otherId, revision: 2 },
    { ...memory, revision: 2, text: "wrong" },
  ]) {
    response = JSON.stringify({ memory: record });
    assert.equal(
      (await memoryUpdateTool.execute("mismatch", { id, revision: 1, text: memory.text })).isError,
      true,
    );
  }
  response = JSON.stringify({ memory: { ...memory, scope: "global" } });
  assert.equal((await memoryCreateTool.execute("mismatch", { text: memory.text })).isError, true);
  response = `not-json ${token}`;
  const result = await memorySearchTool.execute("invalid-json", {});

  assert.equal(result.isError, true);
  assert(!result.content[0].text.includes(token));
});

test("search rejects excess records, invalid records and out-of-scope leakage", async () => {
  for (const body of [
    searchReceipt(Array.from({ length: 6 }, () => memory)),
    searchReceipt([{ ...memory, scope: "global" }]),
    searchReceipt([{ ...memory, revision: 0 }]),
    searchReceipt([{ ...memory, text: "é".repeat(2048) }]),
    JSON.stringify({ memories: [memory], total: 0, matched: 1, fallback: false }),
  ]) {
    response = body;
    assert.equal(
      (await memorySearchTool.execute("invalid-search", { scope: "private" })).isError,
      true,
    );
  }
});

test("responses redact echoed host credentials and reject oversized streams, cancelling readers", async () => {
  response = searchReceipt([{ ...memory, text: `Prior value ${token} ${sessionId}` }]);
  const result = await memorySearchTool.execute("redact", {});

  assert.equal(result.isError, false);
  assert(!result.content[0].text.includes(token));
  assert(!result.content[0].text.includes(sessionId));
  assert.match(result.content[0].text, /\[redacted\]/);
  let cancelled = false;

  globalThis.fetch = async () =>
    new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode("x".repeat(50_001)));
        },
        cancel() {
          cancelled = true;
        },
      }),
    );
  const oversized = await memorySearchTool.execute("oversized", {});

  assert.equal(oversized.isError, true);
  assert.match(oversized.content[0].text, /exceeds 50000/);
  assert(cancelled);
});

test("stream limits include all chunks and accept an exact 50000-byte receipt", async () => {
  const body = searchReceipt([]);
  const padded = body + " ".repeat(50_000 - Buffer.byteLength(body));
  let cancelled = false;

  globalThis.fetch = async () => new Response(padded);
  assert.equal((await memorySearchTool.execute("exact-bound", {})).isError, false);
  globalThis.fetch = async () =>
    new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(padded));
          controller.enqueue(new Uint8Array([32]));
        },
        cancel() {
          cancelled = true;
        },
      }),
    );
  assert.equal((await memorySearchTool.execute("chunks-overflow", {})).isError, true);
  assert(cancelled);
  globalThis.fetch = async () => new Response(null);
  const missing = await memoryCreateTool.execute("missing-receipt", { text: "fact" });

  assert.equal(missing.isError, true);
  assert.match(missing.content[0].text, /Missing memory receipt/);
});

test("redaction handles JSON-escaped credentials and checks output expansion", async () => {
  const escapedToken = 'bridge-"quoted\\value';

  process.env.MATATO_PI_BRIDGE_TOKEN = escapedToken;
  response = searchReceipt([{ ...memory, text: `Value ${escapedToken}` }]);
  const escaped = await memorySearchTool.execute("escaped-credential", {});

  assert.equal(escaped.isError, false);
  assert(!escaped.content[0].text.includes("quoted"));
  assert.match(escaped.content[0].text, /\[redacted\]/);
  process.env.MATATO_PI_BRIDGE_TOKEN = "x";
  response = searchReceipt(
    Array.from({ length: 10 }, () => ({ ...memory, text: "x".repeat(2048) })),
  );
  const expanded = await memorySearchTool.execute("expanded", { limit: 10 });

  assert.equal(expanded.isError, true);
  assert.match(expanded.content[0].text, /exceeds 50000/);
});

test("redirects and cancellation after receipt never resend mutations", async (context) => {
  status = 307;
  location = `http://127.0.0.1:${port}/redirect-target`;
  const count = calls.length;

  assert.equal((await memoryCreateTool.execute("redirect", { text: "fact" })).isError, true);
  assert.equal(calls.length, count + 1);
  status = 200;
  location = "";

  for (const mode of ["cancel", "timeout"]) {
    const controller = new AbortController();
    const timer =
      mode === "timeout"
        ? context.mock.method(AbortSignal, "timeout", () => controller.signal)
        : undefined;
    const count = calls.length;

    onReceipt = () => controller.abort(new Error(token));
    const result = await memoryCreateTool.execute(
      "abort",
      { text: "fact" },
      mode === "cancel" ? controller.signal : undefined,
    );

    assert.equal(result.isError, true);
    assert.match(result.content[0].text, /No retry.*may have occurred/);
    assert(!result.content[0].text.includes(token));
    assert.equal(calls.length, count + 1);
    timer?.mock.restore();
    onReceipt = undefined;
  }
});

test("pre-cancellation sends nothing and network/stream errors cannot forge safe error messages", async () => {
  const count = calls.length;

  assert.equal(
    (await memoryDeleteTool.execute("preabort", { id, revision: 1 }, AbortSignal.abort())).isError,
    true,
  );
  assert.equal(calls.length, count);
  let attempts = 0;

  for (const streamFailure of [false, true]) {
    globalThis.fetch = async () => {
      attempts++;
      const error = new Error(`Memory API HTTP 403 ${token}`);

      if (!streamFailure) throw error;
      return new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.error(error);
          },
        }),
      );
    };
    const result = await memoryCreateTool.execute("network", { text: "fact" });

    assert.equal(result.isError, true);
    assert(!result.content[0].text.includes(token));
    assert.match(result.content[0].text, /No retry/);
  }
  assert.equal(attempts, 2);
});
