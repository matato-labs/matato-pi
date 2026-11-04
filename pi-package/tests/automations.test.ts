import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { createServer } from "node:http";
import { once } from "node:events";

import { Value } from "typebox/value";

import {
  createTool,
  deleteTool,
  getTool,
  listTool,
  updateTool,
} from "../extensions/automations.ts";

type Call = { method: string; path: string; body: string };

const calls: Array<Call> = [];
let status = 200;
let response = '{"automation":{"id":7}}';
const server = createServer(async (req, res) => {
  const chunks: Array<Buffer> = [];

  for await (const chunk of req) chunks.push(Buffer.from(chunk));

  calls.push({ method: req.method!, path: req.url!, body: Buffer.concat(chunks).toString() });
  res.writeHead(status, {
    "Content-Type": "application/json",
    ...(status === 302 ? { Location: "/redirected" } : {}),
  });
  res.end(status === 204 ? undefined : response);
});
const originalFetch = globalThis.fetch;
const originalId = process.env.MATATO_PI_AGENT_ID;
const originalToken = process.env.MATATO_PI_BRIDGE_TOKEN;
const originalPort = process.env.PORT;
const token = "test-bridge-secret";
let bridgeUrl: string;
let fetchAttempts = 0;

before(async () => {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");

  const address = server.address();

  assert(address && typeof address !== "string");
  bridgeUrl = `http://127.0.0.1:${address.port}`;
  process.env.PORT = String(address.port);
  process.env.MATATO_PI_BRIDGE_TOKEN = token;
  process.env.MATATO_PI_AGENT_ID = "42";
  globalThis.fetch = (input, init) => {
    fetchAttempts++;
    assert(input instanceof URL);
    assert.equal(input.hostname, "localhost");
    assert.equal(input.port, process.env.PORT || "4000");

    const headers = new Headers(init?.headers);

    assert.equal(headers.get("Authorization"), `Bearer ${token}`);
    assert.equal(headers.get("Accept"), "application/json");
    assert.equal(headers.get("Content-Type"), init?.body ? "application/json" : null);
    assert.equal(init?.redirect, "error");

    return originalFetch(new URL(`${input.pathname}${input.search}`, bridgeUrl), init);
  };
});
after(async () => {
  globalThis.fetch = originalFetch;

  if (originalId === undefined) delete process.env.MATATO_PI_AGENT_ID;
  else process.env.MATATO_PI_AGENT_ID = originalId;
  if (originalToken === undefined) delete process.env.MATATO_PI_BRIDGE_TOKEN;
  else process.env.MATATO_PI_BRIDGE_TOKEN = originalToken;
  if (originalPort === undefined) delete process.env.PORT;
  else process.env.PORT = originalPort;

  server.close();
  await once(server, "close");
});

const attributes = { job_name: "review", schedule: "0 9 * * *", user_prompt: "Review work" };

test("sending instructions and explicit destination survive automation prompt storage", async () => {
  const user_prompt =
    'Summarize work, then call messageSend with destination {"connection_id":17,"channel_key":"42","thread_key":"99","guild_key":"7"} and the summary as text.';

  await createTool.execute("schedule", { ...attributes, user_prompt });
  assert.deepEqual(JSON.parse(calls.at(-1)!.body), {
    enabled: true,
    ...attributes,
    user_prompt,
    agent_id: 42,
  });
  await updateTool.execute("instructions", { id: 7, user_prompt });
  assert.deepEqual(JSON.parse(calls.at(-1)!.body), { user_prompt });
});

test("creation resolves the current agent and defaults enabled; explicit false stays false", async () => {
  process.env.MATATO_PI_AGENT_ID = "42";
  await createTool.execute("a", attributes);
  assert.deepEqual(calls.at(-1), {
    method: "POST",
    path: "/api/automations",
    body: JSON.stringify({ enabled: true, ...attributes, agent_id: 42 }),
  });
  await createTool.execute("b", { ...attributes, enabled: false });
  assert.equal(JSON.parse(calls.at(-1)!.body).enabled, false);
});

test("unavailable or invalid current agent fails without sending a mutation", async () => {
  for (const id of [undefined, "", " ", "0", "-2", "01", "1.5", "12oops", "9007199254740992"]) {
    if (id === undefined) delete process.env.MATATO_PI_AGENT_ID;
    else process.env.MATATO_PI_AGENT_ID = id;

    const count = fetchAttempts;

    await assert.rejects(
      createTool.execute("a", attributes),
      /valid MATATO_PI_AGENT_ID is required/,
    );
    assert.equal(fetchAttempts, count);
  }
});

test("partial update preserves association regardless of current agent context", async () => {
  delete process.env.MATATO_PI_AGENT_ID;
  await updateTool.execute("a", { id: 7, user_prompt: "New work" });
  assert.deepEqual(calls.at(-1), {
    method: "PATCH",
    path: "/api/automations/7",
    body: '{"user_prompt":"New work"}',
  });
  process.env.MATATO_PI_AGENT_ID = "43";
  await updateTool.execute("b", { id: 7, enabled: false, can_overlap: true });
  assert.deepEqual(JSON.parse(calls.at(-1)!.body), { enabled: false, can_overlap: true });
});

test("read and delete use existing API paths; delete handles empty 204", async () => {
  await listTool.execute("a", {});
  assert.equal(calls.at(-1)!.path, "/api/automations");
  await getTool.execute("b", { id: 7 });
  assert.deepEqual(calls.at(-1), { method: "GET", path: "/api/automations/7", body: "" });
  status = 204;

  const result = await deleteTool.execute("c", { id: 7 });

  assert.deepEqual(calls.at(-1), { method: "DELETE", path: "/api/automations/7", body: "" });
  assert.deepEqual(result.content, [{ type: "text", text: "Automation deleted." }]);
  status = 200;
});

test("HTTP validation and missing-job errors are visible, never retried", async () => {
  for (const code of [422, 404, 500]) {
    status = code;
    response = '{"errors":{"schedule":["is invalid"]}}';

    const count = calls.length;

    await assert.rejects(
      updateTool.execute("a", { id: 7, schedule: "bad" }),
      new RegExp(`HTTP ${code}.*schedule`),
    );
    assert.equal(calls.length, count + 1);
  }

  status = 200;
});

test("missing bridge credentials never send a request", async () => {
  const count = fetchAttempts;

  try {
    for (const value of [undefined, "", "   "]) {
      if (value === undefined) delete process.env.MATATO_PI_BRIDGE_TOKEN;
      else process.env.MATATO_PI_BRIDGE_TOKEN = value;

      await assert.rejects(listTool.execute("a", {}), /MATATO_PI_BRIDGE_TOKEN is required/);
      await assert.rejects(
        createTool.execute("b", attributes),
        /MATATO_PI_BRIDGE_TOKEN is required/,
      );
    }
  } finally {
    process.env.MATATO_PI_BRIDGE_TOKEN = token;
  }

  assert.equal(fetchAttempts, count);
});

test("the API defaults to localhost port 4000", async () => {
  const port = process.env.PORT;

  try {
    delete process.env.PORT;
    await listTool.execute("a", {});
  } finally {
    process.env.PORT = port;
  }
});

test("response errors redact reflected credentials while preserving validation details", async () => {
  try {
    status = 401;
    response = `Unauthorized Bearer ${token}; repeated ${token}`;
    await assert.rejects(listTool.execute("a", {}), {
      message: "Automation API HTTP 401: Unauthorized Bearer [REDACTED]; repeated [REDACTED]",
    });
    status = 200;

    const result = await listTool.execute("b", {});

    assert.equal(result.content[0].text.includes(token), false);
  } finally {
    status = 200;
    response = '{"automation":{"id":7}}';
  }
});

test("transport and response-read failures do not expose credentials", async () => {
  const fetch = globalThis.fetch;

  try {
    globalThis.fetch = async () => {
      throw new Error(`${bridgeUrl} ${token}`);
    };
    await assert.rejects(listTool.execute("a", {}), {
      message:
        "Automation API GET failed (connection, timeout or cancellation). Mutations are not retried; check the job before retrying.",
    });
    globalThis.fetch = async () =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.error(new Error(token));
          },
        }),
      );
    await assert.rejects(listTool.execute("b", {}), {
      message:
        "Automation API GET failed (connection, timeout or cancellation). Mutations are not retried; check the job before retrying.",
    });
  } finally {
    globalThis.fetch = fetch;
  }
});

test("redirects are rejected without retrying or disclosing the token", async () => {
  try {
    status = 302;
    response = token;

    const count = calls.length;

    await assert.rejects(listTool.execute("a", {}), {
      message:
        "Automation API GET failed (connection, timeout or cancellation). Mutations are not retried; check the job before retrying.",
    });
    assert.equal(calls.length, count + 1);
  } finally {
    status = 200;
    response = '{"automation":{"id":7}}';
  }
});

test("cancellation reports a clear failure", async () => {
  await assert.rejects(listTool.execute("b", {}, AbortSignal.abort()), /not retried/);
});

test("TypeBox schemas accept only job fields and positive IDs, without targeting or overrides", () => {
  assert.equal(Value.Check(createTool.parameters, attributes), true);
  assert.equal(
    Value.Check(createTool.parameters, { ...attributes, enabled: false, can_overlap: true }),
    true,
  );

  for (const field of ["job_name", "schedule", "user_prompt"]) {
    const missing = { ...attributes };

    Reflect.deleteProperty(missing, field);
    assert.equal(Value.Check(createTool.parameters, missing), false);
  }

  assert.equal(Value.Check(updateTool.parameters, { id: 0 }), false);
  assert.equal(Value.Check(updateTool.parameters, { id: 7 }), true);

  for (const removed of [
    { target: "current" },
    { target: "standalone" },
    { agent_id: 99 },
    { model: "model" },
    { thinking_level: "high" },
    { use_skill: true },
    { pre_script: "pre.ts" },
    { post_script: "post.ts" },
    { monitor: true },
    { session_id: "creator-session" },
  ]) {
    assert.equal(Value.Check(createTool.parameters, { ...attributes, ...removed }), false);
    assert.equal(Value.Check(updateTool.parameters, { id: 7, ...removed }), false);
  }
});
