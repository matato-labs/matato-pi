import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { createServer, type IncomingHttpHeaders } from "node:http";
import { once } from "node:events";

import { Value } from "typebox/value";

import {
  botMessageStatusTool,
  createBotTool,
  updateBotTool,
  sendBotMessageTool,
  listBotsTool,
  listThreadsTool,
} from "../extensions/bot-messages.ts";

type Call = { method: string; path: string; headers: IncomingHttpHeaders; body: string };

const calls: Array<Call> = [];
let status = 200;
let response = '{"messageId":"message1","outcome":"queued","threadId":"thread1"}';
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

const brief = { bot_ids: ["teammate"], message: "Review this change" };

test("direct tools use loopback and PORT with authenticated session routing", async () => {
  assert.equal(sendBotMessageTool.name, "send_bot_message");
  assert.equal(botMessageStatusTool.name, "bot_message_status");

  const result = await sendBotMessageTool.execute("call", brief);
  const call = calls.at(-1)!;

  assert.equal(call.method, "POST");
  assert.equal(call.path, "/api/internal/bot-messages");
  assert.equal(call.headers.authorization, `Bearer ${token}`);
  assert.equal(call.headers["x-matato-pi-session"], sessionId);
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

test("update_bot patches self or an exact bot ID with only specified attributes", async () => {
  for (const bot_id of [undefined, "42"]) {
    await updateBotTool.execute("update", {
      bot_id,
      name: "Renamed",
      instructions: "New instructions",
      model: null,
    });
    const call = calls.at(-1)!;

    assert.equal(call.method, "PATCH");
    assert.equal(call.path, `/api/internal/agents/${bot_id ?? "self"}`);
    assert.equal(call.headers.authorization, `Bearer ${token}`);
    assert.equal(call.headers["x-matato-pi-session"], sessionId);
    assert.deepEqual(JSON.parse(call.body), {
      name: "Renamed",
      instructions: "New instructions",
      model: null,
    });
  }

  assert(Value.Check(updateBotTool.parameters, { instructions: "", thinking_level: null }));
  for (const invalid of [
    { bot_id: "../settings" },
    { bot_id: "0" },
    { thinking_level: "invalid" },
    { parent_id: 1 },
  ]) {
    assert.equal(Value.Check(updateBotTool.parameters, invalid), false);
  }
});

test("update_bot returns redacted validation errors and does not retry uncertain updates", async () => {
  try {
    status = 422;
    response = JSON.stringify({ errors: { name: ["cannot be blank"] }, token, sessionId });
    let before = calls.length;

    await assert.rejects(updateBotTool.execute("update", { name: " " }), (error: Error) => {
      assert.match(error.message, /Bot update rejected.*HTTP 422/);
      assert.match(error.message, /cannot be blank/);
      assert(!error.message.includes(token));
      assert(!error.message.includes(sessionId));
      return true;
    });
    assert.equal(calls.length, before + 1);

    status = 500;
    before = calls.length;
    await assert.rejects(
      updateBotTool.execute("update", { name: "New" }),
      /update may have occurred/,
    );
    assert.equal(calls.length, before + 1);
  } finally {
    status = 200;
    response = '{"messageId":"message1","outcome":"queued","threadId":"thread1"}';
  }
});

test("create_bot sends independent bot settings through the authenticated bridge", async () => {
  const params = {
    name: "Reviewer",
    instructions: "Review changes without editing files.",
    model: "provider/model",
    thinking_level: "high",
  } as const;
  const result = await createBotTool.execute("create", params);
  const call = calls.at(-1)!;

  assert.equal(createBotTool.name, "create_bot");
  assert.equal(call.method, "POST");
  assert.equal(call.path, "/api/internal/agents");
  assert.equal(call.headers.authorization, `Bearer ${token}`);
  assert.equal(call.headers["x-matato-pi-session"], sessionId);
  assert.deepEqual(JSON.parse(call.body), params);
  assert.deepEqual(result.content, [{ type: "text", text: response }]);
  assert(Value.Check(createBotTool.parameters, { name: "Independent" }));
  assert(Value.Check(createBotTool.parameters, params));

  for (const invalid of [
    {},
    { name: "" },
    { name: "x".repeat(121) },
    { name: "Bot", parent_id: 1 },
    { name: "Bot", thinking_level: "invalid" },
  ])
    assert.equal(Value.Check(createBotTool.parameters, invalid), false);
});

test("create_bot exposes blank, duplicate and oversized validation errors without retrying", async () => {
  const previousResponse = response;
  const cases = [
    { params: { name: "   " }, errors: { name: ["Name must not be blank"] } },
    { params: { name: "Reviewer" }, errors: { name: ["Name already exists"] } },
    {
      params: { name: "Reviewer", instructions: "x".repeat(65_537) },
      errors: { instructions: ["Instructions exceed 65536 bytes"] },
    },
  ];

  status = 422;

  try {
    for (const { params, errors } of cases) {
      response = JSON.stringify({ errors });
      const count = calls.length;

      await assert.rejects(createBotTool.execute("create", params), (error: Error) => {
        assert.equal(
          error.message,
          `Bot creation rejected (HTTP 422). No retry was made.\n${response}`,
        );
        assert.doesNotMatch(error.message, /may have occurred|list_bots|bot_message_status/);

        return true;
      });
      assert.equal(calls.length, count + 1);
      assert.deepEqual(JSON.parse(calls.at(-1)!.body), params);
    }
  } finally {
    status = 200;
    response = previousResponse;
  }
});

test("create_bot bounds and redacts confirmed 4xx details", async () => {
  const previousResponse = response;
  response = JSON.stringify({ errors: { name: [`${token} ${sessionId} ${"x".repeat(50_000)}`] } });

  try {
    for (const code of [400, 401, 403, 409, 422, 429]) {
      status = code;
      const count = calls.length;

      await assert.rejects(createBotTool.execute("create", { name: "Bot" }), (error: Error) => {
        assert.match(error.message, new RegExp(`rejected \\(HTTP ${code}\\)`));
        assert.match(error.message, /\[redacted\] \[redacted\]/);
        assert.match(error.message, /Response truncated at 16000 bytes/);
        assert(error.message.length < 16_200);
        assert(!error.message.includes(token));
        assert(!error.message.includes(sessionId));
        assert.doesNotMatch(error.message, /may have occurred|list_bots|bot_message_status/);

        return true;
      });
      assert.equal(calls.length, count + 1);
    }
  } finally {
    status = 200;
    response = previousResponse;
  }
});

test("create_bot redacts credentials split by the response size limit", async () => {
  const previousResponse = response;
  status = 422;

  try {
    for (const secret of [token, sessionId]) {
      response = `${"x".repeat(15_990)}${secret}`;
      const count = calls.length;

      await assert.rejects(createBotTool.execute("create", { name: "Bot" }), (error: Error) => {
        assert.match(error.message, /\[redacted\]\n\[Response truncated/);
        assert(!error.message.includes(secret.slice(0, 10)));

        return true;
      });
      assert.equal(calls.length, count + 1);
    }
  } finally {
    status = 200;
    response = previousResponse;
  }
});

test("create_bot keeps confirmed rejection when reading the error body fails", async () => {
  let attempts = 0;

  globalThis.fetch = async () => {
    attempts++;

    return new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.error(new Error(`${token} ${sessionId}`));
        },
      }),
      { status: 422 },
    );
  };

  try {
    await assert.rejects(createBotTool.execute("create", { name: "Bot" }), {
      message:
        "Bot creation rejected (HTTP 422). No retry was made.\nValidation details unavailable.",
    });
    assert.equal(attempts, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("uncertain bot creation does not retry or suggest message status", async () => {
  status = 500;
  const count = calls.length;

  try {
    await assert.rejects(createBotTool.execute("create", { name: "Bot" }), (error: Error) => {
      assert.match(error.message, /HTTP 500.*No retry was made.*may have occurred; use list_bots/);
      assert.doesNotMatch(error.message, /rejected|bot_message_status/);

      return true;
    });
    assert.equal(calls.length, count + 1);
  } finally {
    status = 200;
  }
});

test("create_bot network errors retain uncertain creation advice without leaking causes or retrying", async () => {
  let attempts = 0;

  globalThis.fetch = async () => {
    attempts++;

    throw new Error(`${token} ${sessionId}`);
  };

  try {
    await assert.rejects(createBotTool.execute("create", { name: "Bot" }), (error: Error) => {
      assert.match(error.message, /No retry was made.*may have occurred; use list_bots/);
      assert.doesNotMatch(error.message, /rejected|bot_message_status/);
      assert(!error.message.includes(token));
      assert(!error.message.includes(sessionId));

      return true;
    });
    assert.equal(attempts, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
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

  await sendBotMessageTool.execute("call", options);
  assert.deepEqual(JSON.parse(calls.at(-1)!.body), options);
  await sendBotMessageTool.execute("call", {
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

test("status encodes message IDs, preserves zero wait, and omits absent query fields", async () => {
  response = '{"messages":[{"messageId":"message1","outcome":"queued"}]}';

  const result = await botMessageStatusTool.execute("status", {});

  assert.deepEqual(result.content, [{ type: "text", text: response }]);
  assert.equal(calls.at(-1)!.path, "/api/internal/bot-messages");
  await botMessageStatusTool.execute("status", { id: "message /?&", wait_ms: 0 });

  const url = new URL(calls.at(-1)!.path, baseUrl);

  assert.equal(url.searchParams.get("id"), "message /?&");
  assert.equal(url.searchParams.get("wait_ms"), "0");
  assert.equal(calls.at(-1)!.method, "GET");
});

test("schemas match upstream bounds and reject impersonation, extra fields and camelCase aliases", () => {
  const schema = sendBotMessageTool.parameters;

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
    assert(Value.Check(botMessageStatusTool.parameters, { wait_ms: waitMs }));
  for (const waitMs of [-1, 240_001, 1.5, "10"])
    assert.equal(Value.Check(botMessageStatusTool.parameters, { wait_ms: waitMs }), false);

  assert.equal(Value.Check(botMessageStatusTool.parameters, { id: 1 }), false);
  assert.equal(Value.Check(listBotsTool.parameters, { sender: "other" }), false);
  assert.equal(Value.Check(listThreadsTool.parameters, { bot_id: "other" }), false);
});

test("missing session identity or bridge credentials fail without invoking fetch", async () => {
  let count = 0;

  globalThis.fetch = async () => {
    count++;

    throw new Error("must not fetch");
  };

  try {
    for (const key of ["MATATO_PI_SESSION_ID", "MATATO_PI_BRIDGE_TOKEN"] as const) {
      const original = process.env[key];

      delete process.env[key];
      await assert.rejects(sendBotMessageTool.execute("call", brief), /No request sent/);
      process.env[key] = original;
    }

    assert.equal(count, 0);
  } finally {
    process.env.MATATO_PI_SESSION_ID = sessionId;
    process.env.MATATO_PI_BRIDGE_TOKEN = token;
    globalThis.fetch = originalFetch;
  }
});

test("missing PORT defaults to loopback port 4000", async () => {
  const port = process.env.PORT;

  globalThis.fetch = async (input) => {
    assert.equal(String(input), "http://127.0.0.1:4000/api/internal/agents");

    return new Response("{}");
  };

  try {
    delete process.env.PORT;
    await listBotsTool.execute("list", {});
  } finally {
    process.env.PORT = port;
    globalThis.fetch = originalFetch;
  }
});

test("HTTP failures are not retried and cannot disclose server error bodies", async () => {
  try {
    for (const code of [401, 403, 422, 500]) {
      status = code;
      response = `private ${token} ${sessionId} ${baseUrl}/private`;

      const count = calls.length;

      await assert.rejects(sendBotMessageTool.execute("call", brief), (error: Error) => {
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
  location = `${baseUrl}/redirect-target`;

  const count = calls.length;

  try {
    await assert.rejects(
      sendBotMessageTool.execute("call", brief),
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
    sendBotMessageTool.execute("call", brief, AbortSignal.abort()),
    /cancellation.*Delivery may have occurred/,
  );
  assert.equal(calls.length, count);

  const timeout = context.mock.method(AbortSignal, "timeout", () =>
    AbortSignal.abort(new Error(`timeout ${sessionId}`)),
  );

  await assert.rejects(
    sendBotMessageTool.execute("call", brief),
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
    await assert.rejects(sendBotMessageTool.execute("call", brief), (error: Error) => {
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

    onReceipt = () => controller.abort(new Error(`private cause ${sessionId}`));

    try {
      await assert.rejects(
        sendBotMessageTool.execute(
          "call",
          brief,
          mode === "cancel" ? controller.signal : undefined,
        ),
        (error: Error) => {
          assert.match(error.message, /No retry was made.*Delivery may have occurred/);
          assert(!error.message.includes(sessionId));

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

test("status preserves the wait timeout margin without claiming host support", async (context) => {
  let timeoutMs = 0;

  context.mock.method(AbortSignal, "timeout", (delay: number) => {
    timeoutMs = delay;

    return new AbortController().signal;
  });
  await botMessageStatusTool.execute("status", { wait_ms: 240_000 });
  assert.equal(timeoutMs, 255_000);
});

test("invalid ports and network exceptions never leak causes or retry", async () => {
  let attempts = 0;

  globalThis.fetch = async () => {
    attempts++;

    throw new Error(`${token} ${baseUrl} ${sessionId}`);
  };

  try {
    for (const port of ["", "0", "65536", "4000.5", "4000@remote.test", "4000/path"]) {
      process.env.PORT = port;
      await assert.rejects(listBotsTool.execute("list", {}), /configuration/);
    }

    assert.equal(attempts, 0);
    process.env.PORT = new URL(baseUrl).port;
    await assert.rejects(sendBotMessageTool.execute("call", brief), (error: Error) => {
      assert(!error.message.includes(token));
      assert(!error.message.includes(sessionId));
      assert(!error.message.includes(baseUrl));

      return true;
    });
    assert.equal(attempts, 1);
  } finally {
    process.env.PORT = new URL(baseUrl).port;
    globalThis.fetch = originalFetch;
  }
});

test("response text is bounded and echoed credentials and session IDs are redacted", async () => {
  response = `${token} ${sessionId} ${"x".repeat(50_000)}`;

  try {
    const result = await listBotsTool.execute("list", {});
    const text = result.content[0].text;

    assert(text.length < 16_100);
    assert.match(text, /Response truncated/);
    assert(!text.includes(sessionId));
    assert(!text.includes(token));
  } finally {
    response = "{}";
  }
});
