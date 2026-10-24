import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { createServer, type IncomingHttpHeaders } from "node:http";
import { once } from "node:events";
import { Value } from "typebox/value";
import {
  assignmentStatusTool,
  coordinateBotsTool,
  listBotsTool,
  listThreadsTool,
} from "../extensions/coordination.ts";

type Call = { method: string; path: string; headers: IncomingHttpHeaders; body: string };
const calls: Array<Call> = [];
let status = 200;
let response = '{"requestId":"request1","outcome":"queued","threadId":"thread1"}';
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
const originalEnv = {
  PI_BOT_URL: process.env.PI_BOT_URL,
  PI_BOT_TOKEN: process.env.PI_BOT_TOKEN,
  PI_BOT_SESSION_ID: process.env.PI_BOT_SESSION_ID,
};
const token = "privateBearerValue";
const sessionId = "privateSessionValue";
let baseUrl = "";
before(async () => {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address !== "string");
  baseUrl = `http://127.0.0.1:${address.port}`;
  process.env.PI_BOT_URL = baseUrl;
  process.env.PI_BOT_TOKEN = token;
  process.env.PI_BOT_SESSION_ID = sessionId;
});
after(async () => {
  globalThis.fetch = originalFetch;
  for (const key of ["PI_BOT_URL", "PI_BOT_TOKEN", "PI_BOT_SESSION_ID"] as const) {
    if (originalEnv[key] === undefined) delete process.env[key];
    else process.env[key] = originalEnv[key];
  }
  server.close();
  await once(server, "close");
});
const brief = { bot_ids: ["teammate"], message: "Review this change" };

test("direct tools use host URL, capability headers, defaults and receipt without claiming completion", async () => {
  const result = await coordinateBotsTool.execute("call", brief);
  const call = calls.at(-1)!;
  assert.equal(call.method, "POST");
  assert.equal(call.path, "/api/internal/coordinate-bots");
  assert.equal(call.headers.authorization, `Bearer ${token}`);
  assert.equal(call.headers["x-pi-bot-session"], sessionId);
  assert.equal(call.headers["content-type"], "application/json");
  assert.equal(
    call.body,
    JSON.stringify({ thread: "standing", reply: "resume", consult: false, ...brief }),
  );
  assert.deepEqual(result.content, [{ type: "text", text: response }]);
  await listBotsTool.execute("list", {});
  assert.equal(calls.at(-1)!.path, "/api/internal/agents");
  await listThreadsTool.execute("threads", {});
  assert.equal(calls.at(-1)!.path, "/api/internal/threads");
  assert.equal(calls.at(-1)!.method, "GET");
  assert.equal(calls.at(-1)!.headers.authorization, `Bearer ${token}`);
});

test("forwards every optional field, including unsupported group_id for explicit server rejection", async () => {
  const options = {
    ...brief,
    group_id: "room",
    reason: "Need review",
    rework: true,
    thread: "new" as const,
    in_my_folder: false,
    reply: "none" as const,
    consult: true,
    done_when: "Tests pass",
  };
  await coordinateBotsTool.execute("call", options);
  assert.deepEqual(JSON.parse(calls.at(-1)!.body), options);
  await coordinateBotsTool.execute("call", {
    ...brief,
    rework: false,
    in_my_folder: true,
    consult: false,
  });
  assert.deepEqual(JSON.parse(calls.at(-1)!.body), {
    thread: "standing",
    reply: "resume",
    consult: false,
    ...brief,
    rework: false,
    in_my_folder: true,
  });
});

test("status encodes request IDs, preserves zero wait, and omits absent query fields", async () => {
  await assignmentStatusTool.execute("status", {});
  assert.equal(calls.at(-1)!.path, "/api/internal/assignment-status");
  await assignmentStatusTool.execute("status", { id: "request /?&", wait_ms: 0 });
  const url = new URL(calls.at(-1)!.path, baseUrl);
  assert.equal(url.searchParams.get("id"), "request /?&");
  assert.equal(url.searchParams.get("wait_ms"), "0");
  assert.equal(calls.at(-1)!.method, "GET");
});

test("schemas match upstream bounds and reject impersonation, extra fields and camelCase aliases", () => {
  const schema = coordinateBotsTool.parameters;
  assert(Value.Check(schema, brief));
  assert(
    Value.Check(schema, {
      bot_ids: ["a", "b", "c", "d"],
      message: "x".repeat(4000),
      reason: "x".repeat(200),
      done_when: "x".repeat(1000),
    }),
  );
  for (const patch of [
    { bot_ids: [] },
    { bot_ids: ["a", "a"] },
    { bot_ids: ["a", "b", "c", "d", "e"] },
    { bot_ids: [1] },
    { message: "" },
    { message: "x".repeat(4001) },
    { reason: "x".repeat(201) },
    { done_when: "x".repeat(1001) },
    { thread: "latest" },
    { reply: "wait" },
    { rework: "true" },
    { consult: "false" },
    { in_my_folder: 1 },
    { group_id: 1 },
    { sender_id: "another" },
    { botIds: ["a"] },
  ])
    assert.equal(Value.Check(schema, { ...brief, ...patch }), false, JSON.stringify(patch));
  assert.equal(Value.Check(schema, { bot_ids: ["a"] }), false);
  for (const waitMs of [0, 240_000])
    assert(Value.Check(assignmentStatusTool.parameters, { wait_ms: waitMs }));
  for (const waitMs of [-1, 240_001, 1.5, "10"])
    assert.equal(Value.Check(assignmentStatusTool.parameters, { wait_ms: waitMs }), false);
  assert.equal(Value.Check(assignmentStatusTool.parameters, { id: 1 }), false);
  assert.equal(Value.Check(listBotsTool.parameters, { sender: "other" }), false);
  assert.equal(Value.Check(listThreadsTool.parameters, { bot_id: "other" }), false);
});

test("each missing credential fails closed without even invoking fetch", async () => {
  let count = 0;
  globalThis.fetch = async () => {
    count++;
    throw new Error("must not fetch");
  };
  try {
    for (const key of ["PI_BOT_URL", "PI_BOT_TOKEN", "PI_BOT_SESSION_ID"] as const) {
      const value = process.env[key];
      delete process.env[key];
      await assert.rejects(coordinateBotsTool.execute("call", brief), /No request sent/);
      process.env[key] = value;
    }
    assert.equal(count, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("HTTP failures are not retried and cannot disclose server error bodies or credentials", async () => {
  try {
    for (const code of [401, 403, 422, 500]) {
      status = code;
      response = `secret ${token} ${sessionId} ${baseUrl}/private`;
      const count = calls.length;
      await assert.rejects(coordinateBotsTool.execute("call", brief), (error: Error) => {
        assert.match(error.message, new RegExp(`HTTP ${code}`));
        assert.match(error.message, /Delivery may have occurred/);
        assert(!error.message.includes(token));
        assert(!error.message.includes(sessionId));
        assert(!error.message.includes(baseUrl));
        return true;
      });
      assert.equal(calls.length, count + 1);
    }
  } finally {
    status = 200;
    response = "{}";
  }
});

test("redirects fail without following or resending a mutation", async () => {
  status = 307;
  location = `${baseUrl}/credential-sink`;
  const count = calls.length;
  try {
    await assert.rejects(
      coordinateBotsTool.execute("call", brief),
      /redirect.*No retry.*Delivery may have occurred/,
    );
    assert.equal(calls.length, count + 1);
  } finally {
    status = 200;
    location = "";
  }
});

test("pre-cancellation sends no mutation; response cancellation and timeout have uncertain delivery, no retries or leaked causes", async (context) => {
  const count = calls.length;
  await assert.rejects(
    coordinateBotsTool.execute("call", brief, AbortSignal.abort()),
    /cancellation.*Delivery may have occurred/,
  );
  assert.equal(calls.length, count);
  const timeout = context.mock.method(AbortSignal, "timeout", () =>
    AbortSignal.abort(new Error(`timeout ${token}`)),
  );
  await assert.rejects(
    coordinateBotsTool.execute("call", brief),
    /timeout.*Delivery may have occurred/,
  );
  assert.equal(calls.length, count);
  timeout.mock.restore();

  let attempts = 0;
  globalThis.fetch = async (_input, init) => {
    attempts++;
    assert.equal(init?.redirect, "error");
    return new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.error(new Error(`${token} ${sessionId} ${baseUrl}`));
        },
      }),
    );
  };
  try {
    await assert.rejects(coordinateBotsTool.execute("call", brief), (error: Error) => {
      assert.match(error.message, /Delivery may have occurred/);
      assert(!error.message.includes(token));
      assert(!error.message.includes(sessionId));
      assert(!error.message.includes(baseUrl));
      return true;
    });
    assert.equal(attempts, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("cancellation or timeout after POST receipt never resends potentially delivered work", async (context) => {
  for (const mode of ["cancel", "timeout"]) {
    const controller = new AbortController();
    const timeout =
      mode === "timeout"
        ? context.mock.method(AbortSignal, "timeout", () => controller.signal)
        : undefined;
    const count = calls.length;
    onReceipt = () => controller.abort(new Error(`private cause ${token}`));
    try {
      await assert.rejects(
        coordinateBotsTool.execute(
          "call",
          brief,
          mode === "cancel" ? controller.signal : undefined,
        ),
        (error: Error) => {
          assert.match(error.message, /No retry was made.*Delivery may have occurred/);
          assert(!error.message.includes(token));
          return true;
        },
      );
      assert.equal(calls.length, count + 1);
      assert.equal(calls.at(-1)!.method, "POST");
    } finally {
      onReceipt = undefined;
      timeout?.mock.restore();
    }
  }
});

test("external long-poll timeout allows the full requested wait plus transport margin", async (context) => {
  let timeoutMs = 0;
  context.mock.method(AbortSignal, "timeout", (delay: number) => {
    timeoutMs = delay;
    return new AbortController().signal;
  });
  await assignmentStatusTool.execute("status", { wait_ms: 240_000 });
  assert.equal(timeoutMs, 255_000);
});

test("invalid credential-bearing URLs and network exceptions never leak causes or retry", async () => {
  let attempts = 0;
  globalThis.fetch = async () => {
    attempts++;
    throw new Error(`${baseUrl} ${token} ${sessionId}`);
  };
  try {
    process.env.PI_BOT_URL = `http://user:${token}@127.0.0.1:1`;
    await assert.rejects(listBotsTool.execute("list", {}), /configuration/);
    assert.equal(attempts, 0);
    process.env.PI_BOT_URL = baseUrl;
    await assert.rejects(coordinateBotsTool.execute("call", brief), (error: Error) => {
      assert(!error.message.includes(token));
      assert(!error.message.includes(sessionId));
      assert(!error.message.includes(baseUrl));
      return true;
    });
    assert.equal(attempts, 1);
  } finally {
    process.env.PI_BOT_URL = baseUrl;
    globalThis.fetch = originalFetch;
  }
});

test("response text is bounded and echoed credentials are redacted", async () => {
  response = `${token} ${sessionId} ${"x".repeat(50_000)}`;
  try {
    const result = await listBotsTool.execute("list", {});
    const text = result.content[0].text;
    assert(text.length < 16_100);
    assert.match(text, /Response truncated/);
    assert(!text.includes(token));
    assert(!text.includes(sessionId));
  } finally {
    response = "{}";
  }
});
