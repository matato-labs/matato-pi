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
const originalUrl = process.env.PI_BOT_BRIDGE_URL;
const token = "test-bridge-secret";
let bridgeUrl: string;
let fetchAttempts = 0;
before(async () => {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address !== "string");
  bridgeUrl = `http://127.0.0.1:${address.port}`;
  process.env.PI_BOT_BRIDGE_URL = bridgeUrl;
  process.env.PI_BOT_BRIDGE_TOKEN = token;
  globalThis.fetch = (input, init) => {
    fetchAttempts++;
    assert(input instanceof URL);
    assert.equal(input.origin, bridgeUrl);
    const headers = new Headers(init?.headers);
    assert.equal(headers.get("Authorization"), `Bearer ${token}`);
    assert.equal(headers.get("Accept"), "application/json");
    assert.equal(headers.get("Content-Type"), init?.body ? "application/json" : null);
    assert.equal(init?.redirect, "error");
    return originalFetch(input, init);
  };
});
after(async () => {
  globalThis.fetch = originalFetch;
  if (originalId === undefined) delete process.env.PI_BOT_AGENT_ID;
  else process.env.PI_BOT_AGENT_ID = originalId;
  if (originalToken === undefined) delete process.env.PI_BOT_BRIDGE_TOKEN;
  else process.env.PI_BOT_BRIDGE_TOKEN = originalToken;
  if (originalUrl === undefined) delete process.env.PI_BOT_BRIDGE_URL;
  else process.env.PI_BOT_BRIDGE_URL = originalUrl;
  server.close();
  await once(server, "close");
});
const attributes = { job_name: "review", schedule: "0 9 * * *", user_prompt: "Review work" };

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

test("missing or unsafe bridge URLs fail without exposing userinfo or sending requests", async () => {
  const count = fetchAttempts;
  try {
    delete process.env.PI_BOT_BRIDGE_URL;
    await assert.rejects(listTool.execute("a", {}), /PI_BOT_BRIDGE_URL is required/);
    for (const url of [
      "not a URL",
      `http://user:${token}@127.0.0.1:4000`,
      "ftp://127.0.0.1",
      "https://example.com",
      "http://10.attacker.example",
      "http://127.attacker.example",
      "http://192.168.attacker.example",
      "http://172.32.0.1",
      "http://169.254.169.254",
      "http://[2001:db8::1]",
    ]) {
      process.env.PI_BOT_BRIDGE_URL = url;
      await assert.rejects(listTool.execute("b", {}), {
        message:
          "Invalid PI_BOT_BRIDGE_URL; expected a local/private HTTP(S) URL without userinfo.",
      });
    }
  } finally {
    process.env.PI_BOT_BRIDGE_URL = bridgeUrl;
  }
  assert.equal(fetchAttempts, count);
});

test("local and private HTTP(S) addresses are accepted from runtime context", async () => {
  const fetch = globalThis.fetch;
  try {
    for (const base of [
      "http://localhost:4000",
      "http://127.0.0.2:4000",
      "https://10.0.0.1:4443",
      "http://192.168.1.2",
      "http://172.16.0.1",
      "http://172.31.255.255",
      "http://[::1]:4000",
      "https://[fd00::1]",
      "http://[fc00::1]",
    ]) {
      process.env.PI_BOT_BRIDGE_URL = base;
      globalThis.fetch = async (input, init) => {
        assert.equal(String(input), new URL("/api/automations", base).href);
        assert.equal(new Headers(init?.headers).get("Authorization"), `Bearer ${token}`);
        return new Response("{}");
      };
      await listTool.execute("a", {});
    }
  } finally {
    globalThis.fetch = fetch;
    process.env.PI_BOT_BRIDGE_URL = bridgeUrl;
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
