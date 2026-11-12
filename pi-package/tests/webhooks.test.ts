import assert from "node:assert/strict";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { after, before, test } from "node:test";

import { Value } from "typebox/value";

import register, {
  createTool,
  deleteTool,
  listTool,
  rotateTool,
  updateTool,
} from "../extensions/webhooks.ts";

const id = "12345678-1234-4234-8234-123456789abc";
const token = "synthetic-bridge-secret";
const session = "synthetic-session-context";
const bearer = "w".repeat(43);
const attributes = { name: "Deployments", instructions: "Review the event" };
const calls: Array<{ method: string; path: string; body: string }> = [];
let status = 200;
let response = JSON.stringify({ token: bearer, event_path: `/api/webhooks/${id}/events` });
const originalFetch = globalThis.fetch;
const envKeys = ["PORT", "MATATO_PI_BRIDGE_TOKEN", "MATATO_PI_SESSION_ID", "MATATO_PI_AGENT_ID"];
const originalEnv = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]));
let attempts = 0;
let bridgeUrl: string;
let onReceipt: (() => void) | undefined;
const server = createServer(async (req, res) => {
  const chunks: Array<Buffer> = [];
  for await (const chunk of req) chunks.push(Buffer.from(chunk));
  calls.push({ method: req.method!, path: req.url!, body: Buffer.concat(chunks).toString() });
  onReceipt?.();
  res.writeHead(status, {
    "Content-Type": "application/json",
    ...(status === 302 ? { Location: "/redirect" } : {}),
  });
  res.end(status === 204 ? undefined : response);
});

before(async () => {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address !== "string");
  bridgeUrl = `http://127.0.0.1:${address.port}`;
  process.env.PORT = String(address.port);
  process.env.MATATO_PI_BRIDGE_TOKEN = token;
  process.env.MATATO_PI_SESSION_ID = session;
  process.env.MATATO_PI_AGENT_ID = "forged-model-owner";
  globalThis.fetch = (input, init) => {
    attempts++;
    assert(input instanceof URL);
    assert.equal(input.hostname, "127.0.0.1");
    assert.equal(input.port, process.env.PORT ?? "4000");
    const headers = new Headers(init?.headers);
    assert.equal(headers.get("Authorization"), `Bearer ${token}`);
    assert.equal(headers.get("X-Matato-Pi-Session"), session);
    assert.equal(headers.get("Accept"), "application/json");
    assert.equal(headers.get("Content-Type"), init?.body ? "application/json" : null);
    assert.equal(init?.redirect, "error");
    assert(init?.signal instanceof AbortSignal);
    return originalFetch(new URL(input.pathname + input.search, bridgeUrl), init);
  };
});

after(async () => {
  globalThis.fetch = originalFetch;
  for (const key of envKeys) {
    if (originalEnv[key] === undefined) delete process.env[key];
    else process.env[key] = originalEnv[key];
  }
  server.close();
  await once(server, "close");
});

test("tools use internal routes and session auth, never the model's agent ID", async () => {
  await listTool.execute("list", {});
  assert.deepEqual(calls.at(-1), { method: "GET", path: "/api/internal/webhooks", body: "" });
  const result = await createTool.execute("create", attributes);
  assert.deepEqual(calls.at(-1), {
    method: "POST",
    path: "/api/internal/webhooks",
    body: JSON.stringify({ enabled: true, ...attributes }),
  });
  assert.equal(result.content[0].text, response);
  assert.equal(JSON.parse(result.content[0].text).token, bearer);
  assert.equal(result.details, undefined);
  await createTool.execute("disabled", { ...attributes, enabled: false });
  assert.equal(JSON.parse(calls.at(-1)!.body).enabled, false);
  delete process.env.MATATO_PI_AGENT_ID;
  await updateTool.execute("update", { id, instructions: "New instructions" });
  assert.deepEqual(calls.at(-1), {
    method: "PATCH",
    path: `/api/internal/webhooks/${id}`,
    body: '{"instructions":"New instructions"}',
  });
  await rotateTool.execute("rotate", { id });
  assert.deepEqual(calls.at(-1), {
    method: "POST",
    path: `/api/internal/webhooks/${id}/rotate`,
    body: "{}",
  });
  status = 204;
  const deleted = await deleteTool.execute("delete", { id });
  assert.deepEqual(calls.at(-1), {
    method: "DELETE",
    path: `/api/internal/webhooks/${id}`,
    body: "",
  });
  assert.deepEqual(deleted.content, [{ type: "text", text: "Webhook deleted." }]);
  status = 200;
});

test("all five tools and the extension are registered", () => {
  const names: Array<string> = [];
  register({
    registerTool: (tool) => {
      names.push(tool.name);
    },
  });
  assert.deepEqual(names, [
    "webhookList",
    "webhookCreate",
    "webhookUpdate",
    "webhookDelete",
    "webhookRotate",
  ]);
  const manifest = JSON.parse(
    readFileSync(new URL("../package.json", import.meta.url), "utf8"),
  ) as { pi: { extensions: Array<string>; skills: Array<string> } };
  assert(manifest.pi.extensions.includes("./extensions/webhooks.ts"));
  assert(manifest.pi.skills.includes("./skills"));
});

test("missing or malformed credentials, context and port fail before transport", async () => {
  const count = attempts;
  for (const [key, invalid] of [
    ["MATATO_PI_BRIDGE_TOKEN", [undefined, "", " ", "bad\nsecret"]],
    ["MATATO_PI_SESSION_ID", [undefined, "", " ", "bad\rcontext"]],
    ["PORT", ["", "0", "65536", "1x", "4000\n"]],
  ] as const) {
    const saved = process.env[key];
    try {
      for (const value of invalid) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
        await assert.rejects(createTool.execute("invalid", attributes), /No request sent/);
        await assert.rejects(listTool.execute("invalid", {}), /No request sent/);
      }
    } finally {
      process.env[key] = saved;
    }
  }
  assert.equal(attempts, count);
});

test("default port is 4000", async () => {
  const saved = process.env.PORT;
  try {
    delete process.env.PORT;
    await listTool.execute("default", {});
  } finally {
    process.env.PORT = saved;
  }
});

test("HTTP errors redact bridge credentials and session context without retries", async () => {
  const saved = response;
  try {
    for (const code of [400, 401, 403, 404, 422, 500]) {
      status = code;
      response = `Invalid instructions: ${token} ${token} ${session}`;
      const count = attempts;
      await assert.rejects(updateTool.execute("error", { id, enabled: false }), {
        message: `Webhook API HTTP ${code}: Invalid instructions: [REDACTED] [REDACTED] [REDACTED]. No retry was made.`,
      });
      assert.equal(attempts, count + 1);
    }
    status = 200;
    const result = await listTool.execute("reflected", {});
    assert(!result.content[0].text.includes(token));
  } finally {
    status = 200;
    response = saved;
  }
});

test("transport, response-read and cancellation failures are safe and never retried", async () => {
  const saved = globalThis.fetch;
  let count = 0;
  try {
    for (const brokenFetch of [
      async () => {
        throw new Error(`${token} ${session}`);
      },
      async () =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.error(new Error(token));
            },
          }),
        ),
    ]) {
      globalThis.fetch = async () => {
        count++;
        return brokenFetch();
      };
      const before = count;
      await assert.rejects(rotateTool.execute("uncertain", { id }), (error: Error) => {
        assert(error.message.includes("No retry was made"));
        assert(error.message.includes("one-time token may be lost"));
        assert(!error.message.includes(token));
        assert(!error.message.includes(session));
        return true;
      });
      assert.equal(count, before + 1);
    }
  } finally {
    globalThis.fetch = saved;
  }
  await assert.rejects(
    createTool.execute("cancel", attributes, AbortSignal.abort()),
    /No retry was made/,
  );
});

test("cancellation and timeout after mutation receipt never resend uncertain work", async (context) => {
  for (const mode of ["cancel", "timeout"]) {
    const controller = new AbortController();
    const timeout =
      mode === "timeout"
        ? context.mock.method(AbortSignal, "timeout", () => controller.signal)
        : undefined;
    const count = calls.length;
    onReceipt = () => controller.abort(new Error(token));

    try {
      await assert.rejects(
        createTool.execute(
          "received",
          attributes,
          mode === "cancel" ? controller.signal : undefined,
        ),
        (error: Error) => {
          assert(error.message.includes("one-time token may be lost"));
          assert(!error.message.includes(token));
          return true;
        },
      );
      assert.equal(calls.length, count + 1);
    } finally {
      onReceipt = undefined;
      timeout?.mock.restore();
    }
  }
});

test("redirects are rejected without following or retrying", async () => {
  const saved = response;
  try {
    status = 302;
    response = token;
    const count = calls.length;
    await assert.rejects(createTool.execute("redirect", attributes), /No retry was made/);
    assert.equal(calls.length, count + 1);
  } finally {
    status = 200;
    response = saved;
  }
});

test("schemas allow only webhook fields, no ownership or credential overrides", () => {
  assert(Value.Check(createTool.parameters, attributes));
  assert(Value.Check(createTool.parameters, { ...attributes, enabled: false }));
  assert(Value.Check(updateTool.parameters, { id, enabled: true }));
  assert(Value.Check(deleteTool.parameters, { id }));
  assert(Value.Check(rotateTool.parameters, { id }));
  for (const field of ["name", "instructions"]) {
    const missing = { ...attributes };
    Reflect.deleteProperty(missing, field);
    assert(!Value.Check(createTool.parameters, missing));
    assert(!Value.Check(createTool.parameters, { ...attributes, [field]: "" }));
  }
  for (const extra of [
    { agent_id: 99 },
    { session_id: "forged" },
    { token: "forged" },
    { token_hash: "forged" },
    { url: "https://evil" },
  ]) {
    assert(!Value.Check(createTool.parameters, { ...attributes, ...extra }));
    assert(!Value.Check(updateTool.parameters, { id, ...extra }));
    assert.equal(Value.Check(listTool.parameters, extra), false);
    assert(!Value.Check(deleteTool.parameters, { id, ...extra }));
    assert(!Value.Check(rotateTool.parameters, { id, ...extra }));
  }
  for (const badId of ["", 0, null, "not-a-uuid"]) {
    assert(!Value.Check(deleteTool.parameters, { id: badId }));
    assert(!Value.Check(rotateTool.parameters, { id: badId }));
  }
  assert(!Value.Check(createTool.parameters, { ...attributes, enabled: "true" }));
  assert(!Value.Check(createTool.parameters, { ...attributes, name: "a".repeat(121) }));
  assert(!Value.Check(createTool.parameters, { ...attributes, instructions: "a".repeat(8001) }));
});
