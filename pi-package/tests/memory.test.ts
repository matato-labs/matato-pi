import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { createServer, type IncomingHttpHeaders } from "node:http";
import { once } from "node:events";

import { createMemoryTools, type MemoryRecord } from "../extensions/memory.ts";

let tools = createMemoryTools();
let { memorySearchTool, memoryCreateTool, memoryUpdateTool, memoryDeleteTool } = tools;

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

async function currentReference(record = memory) {
  const savedResponse = response;
  const savedStatus = status;

  response = searchReceipt([record]);
  status = 200;
  const receipt = await memorySearchTool.execute("lookup", {});

  response = savedResponse;
  status = savedStatus;
  assert.equal(receipt.isError, false);
  return (JSON.parse(receipt.content[0].text) as { memories: Array<{ reference: number }> })
    .memories[0]!.reference;
}

before(async () => {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();

  assert(address && typeof address !== "string");
  port = String(address.port);
});
beforeEach(() => {
  tools = createMemoryTools();
  ({ memorySearchTool, memoryCreateTool, memoryUpdateTool, memoryDeleteTool } = tools);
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

test("search browses own private and global recent records with a bounded default", async () => {
  const result = await memorySearchTool.execute("browse", {});
  const call = calls.at(-1)!;

  assert.equal(result.isError, false);
  assert.deepEqual(JSON.parse(result.content[0].text), {
    ...JSON.parse(response),
    memories: [{ ...memory, reference: 1 }],
  });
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
  const count = calls.length;

  assert.equal(
    (await memorySearchTool.execute("private-only", { scope: "private" } as object)).isError,
    true,
  );
  assert.equal(calls.length, count);
});

test("query is encoded, both scopes use fixed five, and no match stays empty", async () => {
  response = searchReceipt([]);
  const result = await memorySearchTool.execute("search", {
    query: " reports /?& ",
  });
  const url = new URL(calls.at(-1)!.path, "http://127.0.0.1");

  assert.equal(result.isError, false);
  assert.equal(url.searchParams.get("query"), "reports /?&");
  assert.equal(url.searchParams.get("scope"), null);
  assert.equal(url.searchParams.get("limit"), "5");
  assert.equal(url.searchParams.size, 2);
  assert.deepEqual(JSON.parse(result.content[0].text), JSON.parse(response));
  response = searchReceipt([]);
  assert.equal((await memorySearchTool.execute("empty", {})).isError, false);
});

for (const scenario of [
  { name: "query miss", query: "reports details", total: 2, matched: 0, hint: true },
  { name: "omitted query", query: undefined, total: 2, matched: 0, hint: false },
  { name: "empty query", query: "", total: 2, matched: 0, hint: false },
  { name: "blank query", query: " \n ", total: 2, matched: 0, hint: false },
  { name: "no visible records", query: "reports", total: 0, matched: 0, hint: false },
  { name: "successful query", query: "reports", total: 2, matched: 1, hint: false },
]) {
  test(`search recovery hint: ${scenario.name}`, async () => {
    const receipt = {
      memories: scenario.matched ? [memory] : [],
      total: scenario.total,
      matched: scenario.matched,
      fallback: false,
    };

    response = JSON.stringify(receipt);
    const count = calls.length;
    const result = await memorySearchTool.execute("recovery", { query: scenario.query });
    const searchHint =
      "No query terms matched together. Try one distinctive subject word or a shorter query, or explicitly omit query to browse up to five recent visible records. Browse results do not establish the requested subject; answer UNKNOWN without clear supporting evidence for its subject and qualifiers.";

    assert.equal(result.isError, false);
    assert.equal(calls.length, count + 1);
    assert.deepEqual(JSON.parse(result.content[0].text), {
      ...receipt,
      memories: receipt.memories.map((record) => ({ ...record, reference: 1 })),
      ...(scenario.hint ? { searchHint } : {}),
    });
    const url = new URL(calls.at(-1)!.path, "http://127.0.0.1");

    assert.equal(url.searchParams.get("query"), scenario.query?.trim() || null);
  });
}

test("zero-match recovery preserves cached numeric references without allocating new ones", async () => {
  const reference = await currentReference();

  response = JSON.stringify({ memories: [], total: 1, matched: 0, fallback: false });
  const count = calls.length;
  const result = await memorySearchTool.execute("miss", { query: "unmatched subject" });

  assert.equal(result.isError, false);
  assert.equal(calls.length, count + 1);
  assert.equal(tools.guardMutation(reference), true);
  assert.equal(await currentReference(), reference);
  assert.equal(await currentReference({ ...memory, id: otherId }), reference + 1);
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
    (await memoryUpdateTool.execute("update", { reference: await currentReference(), text }))
      .isError,
    false,
  );
  assert.equal(calls.at(-1)!.method, "PATCH");
  assert.equal(calls.at(-1)!.path, `/api/internal/memories/${id}`);
  assert.deepEqual(JSON.parse(calls.at(-1)!.body), { revision: 1, text });
  response = JSON.stringify({ id, deleted: true, revision: 2 });
  assert.equal(
    (
      await memoryDeleteTool.execute("delete", {
        reference: await currentReference({ ...memory, text, revision: 2 }),
      })
    ).isError,
    false,
  );
  assert.equal(calls.at(-1)!.method, "DELETE");
  assert.deepEqual(JSON.parse(calls.at(-1)!.body), { revision: 2 });
});

test("runtime rejects invalid fields and UTF-8 overflow without HTTP, while exact byte bounds work", async () => {
  const count = calls.length;

  for (const text of [
    "",
    "   ",
    "x".repeat(2049),
    "é".repeat(1025),
    "😀".repeat(513),
    "x\0",
    "\ud800",
  ]) {
    const result = await memoryCreateTool.execute("invalid", { text });

    assert.equal(result.isError, true);
    assert.match(result.content[0].text, /No request sent/);
  }
  assert.equal(
    (await memorySearchTool.execute("invalid", { query: "é".repeat(129) })).isError,
    true,
  );
  assert.equal((await memorySearchTool.execute("invalid", { limit: 11 } as object)).isError, true);
  for (const query of ["x\0", "\udfff"])
    assert.equal((await memorySearchTool.execute("invalid", { query })).isError, true);
  assert.equal(
    (
      await memoryDeleteTool.execute("invalid", { reference: 1, owner: 2 } as {
        reference: number;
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
    const reference = await currentReference();
    const count = calls.length;
    const result = await memoryUpdateTool.execute("error", {
      reference,
      text: "corrected fact",
    });
    const text = result.content[0].text;

    assert.equal(result.isError, true);
    assert.match(text, new RegExp(`HTTP ${code}`));
    assert(!text.includes(token));
    assert(!text.includes(sessionId));
    assert(!text.includes("server-private-body"));
    if (code === 403) assert.match(text, /host message checkbox.*CURRENT user turn.*do not retry/);
    if (code === 409) assert.match(text, /duplicate or revision conflict.*Search/);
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
    assert.equal(
      (await memoryDeleteTool.execute("no-op", { reference: await currentReference() })).isError,
      true,
    );
  }
  for (const record of [
    memory,
    { ...memory, id: otherId, revision: 2 },
    { ...memory, revision: 2, text: "wrong" },
  ]) {
    response = JSON.stringify({ memory: record });
    assert.equal(
      (
        await memoryUpdateTool.execute("mismatch", {
          reference: await currentReference(),
          text: memory.text,
        })
      ).isError,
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
    searchReceipt([{ ...memory, agent_id: 9 }]),
    searchReceipt([{ ...memory, revision: 0 }]),
    searchReceipt([{ ...memory, text: "é".repeat(2048) }]),
    JSON.stringify({ memories: [memory], total: 0, matched: 1, fallback: false }),
  ]) {
    response = body;
    assert.equal((await memorySearchTool.execute("invalid-search", {})).isError, true);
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
    Array.from({ length: 5 }, (_, index) => ({
      ...memory,
      id: `7c207390-92ca-4cf6-932c-b1e0047b10d${index}`,
      text: "x".repeat(2048),
    })),
  );
  const expanded = await memorySearchTool.execute("expanded", {});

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

test("references are local, monotonic and stable only for identical record metadata", async () => {
  const first = await currentReference();

  assert.equal(await currentReference(), first);
  const other = await currentReference({ ...memory, id: otherId });

  assert(other > first);
  assert.equal(await currentReference(), first);
  const revised = await currentReference({ ...memory, revision: 2 });

  assert(revised > other);
  assert.equal(tools.guardMutation(first), false);
  const changed = await currentReference({ ...memory, revision: 2, text: "changed metadata" });

  assert(changed > revised);
  assert.equal(tools.guardMutation(revised), false);
  const isolated = createMemoryTools();
  const count = calls.length;

  assert.equal(
    (await isolated.memoryDeleteTool.execute("isolated", { reference: changed })).isError,
    true,
  );
  assert.equal(calls.length, count);
  tools.clearReferences();
  assert.equal(tools.guardMutation(changed), false);
  assert((await currentReference()) > changed);
});

async function assertUnknownReferences() {
  for (const reference of [1, 2, 999]) {
    const result = await memoryUpdateTool.execute("unknown", { reference, text: "correction" });

    assert.equal(result.isError, true);
    assert.match(result.content[0].text, /memorySearch first.*No request sent/);
    assert.equal((await memoryDeleteTool.execute("unknown", { reference })).isError, true);
  }
}

test("unknown references and rejected search receipts never enable mutation HTTP", async () => {
  for (const body of [
    searchReceipt([{ ...memory, agent_id: 9 }]),
    searchReceipt([memory, { ...memory, id: otherId, revision: 0 }]),
    searchReceipt([memory, memory]),
    searchReceipt([memory], true),
    "not-json",
  ]) {
    response = body;
    assert.equal((await memorySearchTool.execute("bad", {})).isError, true);
    const count = calls.length;

    await assertUnknownReferences();
    assert.equal(calls.length, count);
  }
  response = JSON.stringify({ memory });
  assert.equal((await memoryCreateTool.execute("create", { text: memory.text })).isError, false);
  const count = calls.length;

  assert.equal((await memoryDeleteTool.execute("created-id", { reference: 1 })).isError, true);
  assert.equal(calls.length, count);
});

test("all mutation outcomes consume references and retain canonical receipts", async () => {
  const scenarios = [200, 401, 403, 404, 409, 500].flatMap((outcome) =>
    ["update", "delete"].map((operation) => ({ outcome, operation })),
  );

  for (const { outcome, operation } of scenarios) {
    const reference = await currentReference();

    status = outcome;
    response =
      operation === "update"
        ? JSON.stringify({ memory: { ...memory, text: "changed", revision: 2 } })
        : JSON.stringify({ id, deleted: true, revision: 1 });
    const receipt =
      operation === "update"
        ? await memoryUpdateTool.execute("change", { reference, text: "changed" })
        : await memoryDeleteTool.execute("change", { reference });

    assert.equal(receipt.isError, outcome !== 200);
    if (outcome === 200) assert(receipt.content[0].text.includes(id));
    const count = calls.length;

    assert.equal((await memoryDeleteTool.execute("reuse", { reference })).isError, true);
    assert.equal(calls.length, count);
    status = 200;
  }
  const reference = await currentReference();

  response = JSON.stringify({ id, deleted: false, revision: 1 });
  assert.equal((await memoryDeleteTool.execute("noop", { reference })).isError, true);
  assert.equal(tools.guardMutation(reference), false);
});

test("network uncertainty invalidates references and concurrent searches cannot restore them", async () => {
  const reference = await currentReference();
  let resolveReceipt: (response: Response) => void = () => assert.fail("missing pending search");

  globalThis.fetch = () =>
    new Promise<Response>((resolve) => {
      resolveReceipt = resolve;
    });
  const pending = memorySearchTool.execute("pending", {});

  globalThis.fetch = async () => {
    throw new Error(token);
  };
  assert.equal(
    (await memoryUpdateTool.execute("uncertain", { reference, text: "changed" })).isError,
    true,
  );
  resolveReceipt(new Response(searchReceipt()));
  assert.equal((await pending).isError, true);
  assert.equal(tools.guardMutation(reference), false);
  globalThis.fetch = originalFetch;
  const fresh = await currentReference();

  assert(fresh > reference);
  status = 409;
  response = "duplicate";
  assert.equal(
    (await memoryUpdateTool.execute("stale-cas", { reference: fresh, text: "changed" })).isError,
    true,
  );
  assert.deepEqual(JSON.parse(calls.at(-1)!.body), { revision: 1, text: "changed" });
  assert.equal(tools.guardMutation(fresh), false);
});

test("duplicate create is truthful, redacted and never retried", async () => {
  status = 409;
  response = `duplicate ${token}`;
  const count = calls.length;
  const receipt = await memoryCreateTool.execute("duplicate", { text: memory.text });

  assert.equal(receipt.isError, true);
  assert.match(receipt.content[0].text, /duplicate or revision conflict.*No automatic retry/);
  assert(!receipt.content[0].text.includes(token));
  assert.equal(calls.length, count + 1);
});

test("pre-cancellation sends nothing and network/stream errors cannot forge safe error messages", async () => {
  const reference = await currentReference();
  const count = calls.length;

  assert.equal(
    (await memoryDeleteTool.execute("preabort", { reference }, AbortSignal.abort())).isError,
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
