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
const originalId = process.env.PI_BOT_AGENT_ID;
const originalToken = process.env.PI_BOT_BRIDGE_TOKEN;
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
  process.env.PI_BOT_BRIDGE_TOKEN = token;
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
  if (originalId === undefined) delete process.env.PI_BOT_AGENT_ID;
  else process.env.PI_BOT_AGENT_ID = originalId;
  if (originalToken === undefined) delete process.env.PI_BOT_BRIDGE_TOKEN;
  else process.env.PI_BOT_BRIDGE_TOKEN = originalToken;
  if (originalPort === undefined) delete process.env.PORT;
  else process.env.PORT = originalPort;
  server.close();
  await once(server, "close");
});
const attributes = { job_name: "review", schedule: "0 9 * * *", user_prompt: "Review work" };

test("notification binding is explicit, positive, nullable, and passed unchanged", async () => {
  assert(
    Value.Check(createTool.parameters, {
      ...attributes,
      target: "standalone",
      notification_binding_id: 17,
    }),
  );
  assert(Value.Check(updateTool.parameters, { id: 7, notification_binding_id: null }));
  for (const invalid of [0, -1, 1.5, "17", { destination: "other" }]) {
    assert.equal(
      Value.Check(updateTool.parameters, { id: 7, notification_binding_id: invalid }),
      false,
    );
  }
  await createTool.execute("notification", {
    ...attributes,
    target: "standalone",
    notification_binding_id: 17,
  });
  assert.equal(JSON.parse(calls.at(-1)!.body).notification_binding_id, 17);
  await updateTool.execute("disableNotification", { id: 7, notification_binding_id: null });
  assert.deepEqual(JSON.parse(calls.at(-1)!.body), { notification_binding_id: null });
});

test("current creation resolves the profile and defaults enabled; explicit false stays false", async () => {
  process.env.PI_BOT_AGENT_ID = "42";
  await createTool.execute("a", { ...attributes, target: "current" });
  assert.deepEqual(calls.at(-1), {
    method: "POST",
    path: "/api/automations",
    body: JSON.stringify({ enabled: true, ...attributes, agent_id: 42 }),
  });
  await createTool.execute("b", { ...attributes, target: "current", enabled: false });
  assert.equal(JSON.parse(calls.at(-1)!.body).enabled, false);
});

test("standalone creation never inherits profile association", async () => {
  process.env.PI_BOT_AGENT_ID = "42";
  await createTool.execute("a", { ...attributes, target: "standalone" });
  assert.equal(JSON.parse(calls.at(-1)!.body).agent_id, null);
});

test("unavailable or invalid current profile fails without sending a mutation", async () => {
  for (const id of [undefined, "", "0", "-2", "12oops", "9007199254740992"]) {
    if (id === undefined) delete process.env.PI_BOT_AGENT_ID;
    else process.env.PI_BOT_AGENT_ID = id;
    const count = calls.length;
    await assert.rejects(
      createTool.execute("a", { ...attributes, target: "current" }),
      /No current profile ID/,
    );
    await assert.rejects(
      updateTool.execute("b", { id: 7, target: "current" }),
      /No current profile ID/,
    );
    assert.equal(calls.length, count);
  }
});

test("partial update preserves all omitted fields and allows explicit detachment", async () => {
  await updateTool.execute("a", { id: 7, user_prompt: "New work" });
  assert.deepEqual(calls.at(-1), {
    method: "PATCH",
    path: "/api/automations/7",
    body: '{"user_prompt":"New work"}',
  });
  await updateTool.execute("b", { id: 7, target: "standalone", enabled: false, model: null });
  assert.deepEqual(JSON.parse(calls.at(-1)!.body), { enabled: false, model: null, agent_id: null });
  process.env.PI_BOT_AGENT_ID = "43";
  await updateTool.execute("c", { id: 7, target: "current" });
  assert.deepEqual(JSON.parse(calls.at(-1)!.body), { agent_id: 43 });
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
      if (value === undefined) delete process.env.PI_BOT_BRIDGE_TOKEN;
      else process.env.PI_BOT_BRIDGE_TOKEN = value;
      await assert.rejects(listTool.execute("a", {}), /PI_BOT_BRIDGE_TOKEN is required/);
      await assert.rejects(
        createTool.execute("b", { ...attributes, target: "standalone" }),
        /PI_BOT_BRIDGE_TOKEN is required/,
      );
    }
  } finally {
    process.env.PI_BOT_BRIDGE_TOKEN = token;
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

test("TypeBox input schemas require explicit creation targeting and positive IDs", () => {
  assert.equal(Value.Check(createTool.parameters, attributes), false);
  assert.equal(Value.Check(createTool.parameters, { ...attributes, target: "current" }), true);
  assert.equal(Value.Check(updateTool.parameters, { id: 0 }), false);
  assert.equal(Value.Check(updateTool.parameters, { id: 7, thinking_level: "wrong" }), false);
  assert.equal(Value.Check(updateTool.parameters, { id: 7 }), true);
  assert.equal(Value.Check(updateTool.parameters, { id: 7, agent_id: 99 }), false);
});
