import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { createServer, type IncomingHttpHeaders } from "node:http";
import { once } from "node:events";

import { Value } from "typebox/value";

import { deleteBotTool } from "../extensions/bot-messages.ts";

type Call = { method: string; path: string; headers: IncomingHttpHeaders; body: string };

const calls: Array<Call> = [];
let status = 200;
let response = "{}";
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
  PORT: process.env.PORT,
  MATATO_PI_SESSION_ID: process.env.MATATO_PI_SESSION_ID,
  MATATO_PI_BRIDGE_TOKEN: process.env.MATATO_PI_BRIDGE_TOKEN,
};
const sessionId = "privateSessionValue";
const token = "privateBridgeCredential";
let baseUrl = "";

before(async () => {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");

  const address = server.address();

  assert(address && typeof address !== "string");
  baseUrl = `http://127.0.0.1:${address.port}`;
  process.env.PORT = String(address.port);
  process.env.MATATO_PI_SESSION_ID = sessionId;
  process.env.MATATO_PI_BRIDGE_TOKEN = token;
});
after(async () => {
  globalThis.fetch = originalFetch;

  for (const key of ["PORT", "MATATO_PI_SESSION_ID", "MATATO_PI_BRIDGE_TOKEN"] as const) {
    if (originalEnv[key] === undefined) delete process.env[key];
    else process.env[key] = originalEnv[key];
  }

  server.close();
  await once(server, "close");
});

test("delete_bot uses authenticated DELETE with no body, self by default, and clear 204 text", async () => {
  status = 204;

  try {
    for (const bot_id of [undefined, "42"]) {
      const count = calls.length;
      const result = await deleteBotTool.execute("delete", { bot_id });
      const call = calls.at(-1)!;

      assert.equal(calls.length, count + 1);
      assert.equal(call.method, "DELETE");
      assert.equal(call.path, `/api/internal/agents/${bot_id ?? "self"}`);
      assert.equal(call.headers.authorization, `Bearer ${token}`);
      assert.equal(call.headers["x-matato-pi-session"], sessionId);
      assert.equal(call.headers["content-type"], undefined);
      assert.equal(call.body, "");
      assert.equal(
        result.content[0].text,
        "Bot deleted. Its work stopped; the bot, its conversations, and its automations are hidden. All records and files are retained.",
      );
    }
  } finally {
    status = 200;
  }

  assert.equal(deleteBotTool.name, "delete_bot");
  assert.match(deleteBotTool.description, /only when the user explicitly requests removal/);
  assert.match(
    deleteBotTool.description,
    /Stops its running and queued work and hides the bot, its conversations, and its automations/,
  );
  assert.match(deleteBotTool.description, /All records and files are retained/);
  assert.doesNotMatch(deleteBotTool.description, /permanent|irreversible|restore/i);
  assert(Value.Check(deleteBotTool.parameters, {}));
  assert(Value.Check(deleteBotTool.parameters, { bot_id: "42" }));
  for (const invalid of [
    { bot_id: 42 },
    { bot_id: "self" },
    { bot_id: "0" },
    { bot_id: "01" },
    { bot_id: "-1" },
    { bot_id: "1.5" },
    { bot_id: "../settings" },
    { bot_id: "A name" },
    { bot_id: " 42" },
    { bot_id: "" },
    { force: true },
  ])
    assert.equal(Value.Check(deleteBotTool.parameters, invalid), false);
});

test("delete_bot bounds and redacts rejection details without retries or uncertain advice", async () => {
  const previousResponse = response;

  try {
    for (const code of [400, 401, 403, 404, 409, 422, 429]) {
      status = code;
      response = `${token} ${sessionId} ${"x".repeat(50_000)}`;
      const count = calls.length;

      await assert.rejects(deleteBotTool.execute("delete", { bot_id: "42" }), (error: Error) => {
        assert.match(error.message, new RegExp(`Bot deletion rejected \\(HTTP ${code}\\)`));
        assert.match(error.message, /\[redacted\] \[redacted\]/);
        assert.match(error.message, /Response truncated at 16000 bytes/);
        assert(error.message.length < 16_200);
        assert(!error.message.includes(token));
        assert(!error.message.includes(sessionId));
        assert.doesNotMatch(error.message, /may have occurred/);
        return true;
      });
      assert.equal(calls.length, count + 1);
    }
    response = `${"x".repeat(15_990)}${token}`;
    await assert.rejects(deleteBotTool.execute("delete", {}), (error: Error) => {
      assert.match(error.message, /\[redacted\]\n\[Response truncated/);
      assert(!error.message.includes(token.slice(0, 10)));
      return true;
    });
  } finally {
    status = 200;
    response = previousResponse;
  }
});

test("delete_bot uncertain HTTP, redirect, network and cancellation failures advise confirming absence, never retry", async () => {
  const previousResponse = response;

  try {
    for (const code of [500, 503, 307]) {
      status = code;
      location = `${baseUrl}/redirect-target`;
      response = `${token} ${sessionId}`;
      const count = calls.length;

      await assert.rejects(deleteBotTool.execute("delete", {}), (error: Error) => {
        assert.match(error.message, /No retry was made.*confirm the bot is absent/);
        assert(!error.message.includes(token));
        assert(!error.message.includes(sessionId));
        return true;
      });
      assert.equal(calls.length, count + 1);
    }
    let attempts = 0;
    globalThis.fetch = async () => {
      attempts++;
      throw new Error(`${token} ${sessionId}`);
    };
    await assert.rejects(
      deleteBotTool.execute("delete", {}),
      /No retry was made.*confirm the bot is absent/,
    );
    assert.equal(attempts, 1);
    globalThis.fetch = originalFetch;
    const count = calls.length;
    await assert.rejects(
      deleteBotTool.execute("delete", {}, AbortSignal.abort()),
      /No retry was made.*confirm the bot is absent/,
    );
    assert.equal(calls.length, count);
  } finally {
    globalThis.fetch = originalFetch;
    status = 200;
    location = "";
    response = previousResponse;
  }
});

test("delete_bot cancellation and timeout after receipt never retry uncertain deletion", async (context) => {
  for (const mode of ["cancel", "timeout"]) {
    const controller = new AbortController();
    const timeout =
      mode === "timeout"
        ? context.mock.method(AbortSignal, "timeout", () => controller.signal)
        : undefined;
    const count = calls.length;
    onReceipt = () => controller.abort(new Error(`private ${token} ${sessionId}`));

    try {
      await assert.rejects(
        deleteBotTool.execute(
          "delete",
          { bot_id: "42" },
          mode === "cancel" ? controller.signal : undefined,
        ),
        (error: Error) => {
          assert.match(error.message, /No retry was made.*confirm the bot is absent/);
          assert(!error.message.includes(token));
          assert(!error.message.includes(sessionId));
          return true;
        },
      );
      assert.equal(calls.length, count + 1);
      assert.equal(calls.at(-1)!.method, "DELETE");
      assert.equal(calls.at(-1)!.body, "");
    } finally {
      onReceipt = undefined;
      timeout?.mock.restore();
    }
  }
});

test("delete_bot preserves rejection when the error body cannot be read", async () => {
  let attempts = 0;
  globalThis.fetch = async () => {
    attempts++;
    return new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.error(new Error(`${token} ${sessionId}`));
        },
      }),
      { status: 409 },
    );
  };
  try {
    await assert.rejects(deleteBotTool.execute("delete", {}), {
      message:
        "Bot deletion rejected (HTTP 409). No retry was made.\nValidation details unavailable.",
    });
    assert.equal(attempts, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
