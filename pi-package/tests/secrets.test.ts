import assert from "node:assert/strict";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createServer, type IncomingHttpHeaders } from "node:http";
import { after, before, beforeEach, test } from "node:test";

import { runToolCall } from "@earendil-works/pi-agent-core";
import type { AssistantMessage, JsonObject } from "@earendil-works/pi-ai";
import { Value } from "typebox/value";

import secretsExtension, { getSecretTool } from "../extensions/secrets.ts";

type Call = { method: string; path: string; headers: IncomingHttpHeaders; body: string };

const calls: Array<Call> = [];
const key = "service.apiKey";
const token = "syntheticBridgeCredential";
const sessionId = "syntheticSessionId";
const requestError = { message: "Secret API request failed. No retry was made." };
const originalFetch = globalThis.fetch;
const envNames = ["PORT", "MATATO_PI_SESSION_ID", "MATATO_PI_BRIDGE_TOKEN", "WEB_APP_URL"] as const;
const originalEnv = Object.fromEntries(envNames.map((name) => [name, process.env[name]]));
let status = 200;
let response = "";
let location = "";
let onReceipt: (() => void) | undefined;
let fetchAttempts = 0;
let foreignCalls = 0;
let baseUrl = "";
let foreignUrl = "";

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
const foreign = createServer((_req, res) => {
  foreignCalls++;
  res.end("Credentials must never reach this server.");
});

before(async () => {
  for (const listener of [server, foreign]) {
    listener.listen(0, "127.0.0.1");
    await once(listener, "listening");
  }

  const address = server.address();
  const foreignAddress = foreign.address();

  assert(address && typeof address !== "string");
  assert(foreignAddress && typeof foreignAddress !== "string");
  baseUrl = `http://127.0.0.1:${address.port}`;
  foreignUrl = `http://127.0.0.1:${foreignAddress.port}`;
});

beforeEach(() => {
  calls.length = 0;
  fetchAttempts = 0;
  foreignCalls = 0;
  status = 200;
  response = JSON.stringify({ key, value: "syntheticSecret" });
  location = "";
  onReceipt = undefined;
  process.env.PORT = new URL(baseUrl).port;
  process.env.MATATO_PI_BRIDGE_TOKEN = token;
  process.env.MATATO_PI_SESSION_ID = sessionId;
  process.env.WEB_APP_URL = foreignUrl;
  globalThis.fetch = (input, init) => {
    fetchAttempts++;
    assert(input instanceof URL);
    assert.equal(input.origin, baseUrl);
    assert.equal(init?.redirect, "error");
    assert(init?.signal instanceof AbortSignal);
    return originalFetch(input, init);
  };
});

after(async () => {
  globalThis.fetch = originalFetch;

  for (const name of envNames) {
    if (originalEnv[name] === undefined) delete process.env[name];
    else process.env[name] = originalEnv[name];
  }

  await Promise.all(
    [server, foreign].map(async (listener) => {
      const closed = once(listener, "close");

      listener.close();
      listener.closeAllConnections();
      await closed;
    }),
  );
});

test("default export registers getSecret and both package manifests include it", async () => {
  const registered: Array<string> = [];

  secretsExtension({ registerTool: (tool) => registered.push(tool.name) });
  assert.deepEqual(registered, ["getSecret"]);
  assert.equal(getSecretTool.name, "getSecret");
  assert.match(getSecretTool.description, /plaintext value enters model context/);
  assert.match(getSecretTool.description, /may persist in transcripts/);
  assert.match(getSecretTool.description, /Do not repeat the value in user replies/);
  const manifest = JSON.parse(
    await readFile(new URL("../package.json", import.meta.url), "utf8"),
  ) as { pi: { extensions: Array<string> } };
  const build = await readFile(new URL("../../scripts/build.mjs", import.meta.url), "utf8");

  assert(manifest.pi.extensions.includes("./extensions/secrets.ts"));
  assert(build.includes("'pi-package/extensions/secrets.ts'"));
  assert(build.includes("'./extensions/secrets.js'"));
});

test("schema accepts exact names and raw validation limits names to 255 graphemes", async () => {
  for (const valid of [
    "a",
    key,
    "UPPER case / ?#%",
    "../token",
    " ",
    "clé",
    "a\n",
    "🔐".repeat(255),
    "e\u0301".repeat(255),
  ]) {
    assert.equal(Value.Check(getSecretTool.parameters, { key: valid }), true);
  }

  for (const invalid of ["", "a".repeat(256), "🔐".repeat(256), "e\u0301".repeat(256)]) {
    await assert.rejects(getSecretTool.execute("invalid", { key: invalid }), {
      message: "Invalid secret key. No request sent.",
    });
  }

  for (const invalid of [{}, { key: 7 }, { key, url: foreignUrl }, { key, value: "override" }]) {
    assert.equal(Value.Check(getSecretTool.parameters, invalid), false);
  }

  assert.equal(fetchAttempts, 0);
  assert.equal(calls.length, 0);
});

test("Pi's tool-call path rejects raw non-string keys before coercion", async () => {
  const assistantMessage: AssistantMessage = {
    role: "assistant",
    content: [],
    api: "openai-completions",
    provider: "openai",
    model: "synthetic",
    stopReason: "toolUse",
    timestamp: 0,
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
  };
  const options = {
    tools: [getSecretTool],
    assistantMessage,
    context: { messages: [] },
  };

  const invalidArguments: Array<JsonObject> = [
    { key: null },
    { key: true },
    { key: false },
    { key: 7 },
    {},
    { key: [] },
    { key: [key] },
    { key: { name: key } },
    { key, url: foreignUrl },
    { key: "e\u0301".repeat(256) },
  ];

  for (const args of invalidArguments) {
    const result = await runToolCall(
      { type: "toolCall", id: "invalid", name: "getSecret", arguments: args },
      options,
    );

    assert.equal(result.isError, true);
    assert.deepEqual(result.result.content, [
      { type: "text", text: "Invalid secret key. No request sent." },
    ]);
  }

  assert.equal(fetchAttempts, 0);
  assert.equal(calls.length, 0);

  for (const [index, name] of [key, " UPPER /?#% 🔐 ", "e\u0301".repeat(255)].entries()) {
    response = JSON.stringify({ key: name, value: "synthetic-value" });
    const result = await runToolCall(
      { type: "toolCall", id: "valid", name: "getSecret", arguments: { key: name } },
      options,
    );

    assert.equal(result.isError, false);
    assert.deepEqual(result.result.content, [{ type: "text", text: response }]);
    assert.equal(calls.length, index + 1);
  }
});

test("POST uses loopback, bridge and session headers, exact body, and ignores WEB_APP_URL", async () => {
  const result = await getSecretTool.execute("read", { key });
  const call = calls[0];

  assert.equal(fetchAttempts, 1);
  assert.equal(calls.length, 1);
  assert.equal(call.method, "POST");
  assert.equal(call.path, "/api/internal/secrets/get");
  assert.equal(call.headers.authorization, `Bearer ${token}`);
  assert.equal(call.headers["x-matato-pi-session"], sessionId);
  assert.equal(call.headers["content-type"], "application/json");
  assert.equal(call.headers.accept, "application/json");
  assert.equal(call.body, JSON.stringify({ key }));
  assert.deepEqual(result, { content: [{ type: "text", text: response }], details: undefined });
  assert.equal(foreignCalls, 0);
});

test("full multiline, Unicode and maximum-size vault values reach content without duplicates", async () => {
  const unicode = "🔐".repeat(16_379) + '\n中\t"\\';

  assert.equal(Array.from(unicode).length, 16_384);
  assert(Buffer.byteLength(unicode) > 50_000);

  for (const value of ['line one\nline two\r\n"quoted"\\end', "a".repeat(16_384), unicode]) {
    response = JSON.stringify({ key, value, reflectedToken: token, reflectedSession: sessionId });
    const result = await getSecretTool.execute("full", { key });

    assert.deepEqual(result, {
      content: [{ type: "text", text: JSON.stringify({ key, value }) }],
      details: undefined,
    });
    assert.deepEqual(JSON.parse(result.content[0].text), { key, value });
  }
});

test("each call reads the current secret, including a replacement", async () => {
  for (const value of ["oldSyntheticSecret", "replacementSyntheticSecret"]) {
    response = JSON.stringify({ key, value });
    const result = await getSecretTool.execute("read", { key });

    assert.equal(result.content[0].text, response);
  }

  assert.equal(calls.length, 2);
  assert.equal(fetchAttempts, 2);
});

for (const name of ["MATATO_PI_SESSION_ID", "MATATO_PI_BRIDGE_TOKEN", "PORT"] as const) {
  test(`invalid ${name} fails before fetch with zero requests`, async () => {
    const valid = process.env[name];
    const invalidValues =
      name === "PORT"
        ? ["", " ", "0", "-1", "1.5", "65536", "4000/path", "4000\n", "1e3", "Infinity"]
        : [undefined, "", " ", " padded ", "line\nbreak", "tab\tvalue", "value\r", "☃"];

    for (const invalid of invalidValues) {
      if (invalid === undefined) delete process.env[name];
      else process.env[name] = invalid;

      await assert.rejects(getSecretTool.execute("invalid", { key }), {
        message:
          "Secrets require valid host bridge credentials, session context and port. No request sent.",
      });
    }

    process.env[name] = valid;

    assert.equal(fetchAttempts, 0);
    assert.equal(calls.length, 0);
    assert.equal(foreignCalls, 0);
  });
}

test("missing PORT defaults to 4000 without using WEB_APP_URL", async () => {
  delete process.env.PORT;
  globalThis.fetch = (input, init) => {
    fetchAttempts++;
    assert(input instanceof URL);
    assert.equal(input.href, "http://127.0.0.1:4000/api/internal/secrets/get");
    return originalFetch(new URL(input.pathname, baseUrl), init);
  };

  await getSecretTool.execute("defaultPort", { key });
  assert.equal(fetchAttempts, 1);
  assert.equal(calls.length, 1);
  assert.equal(foreignCalls, 0);
});

test("HTTP failures discard reflected bodies and make exactly one request without retry", async () => {
  response = `${token}\n${sessionId}\nsyntheticVaultValue`;

  for (const failure of [400, 401, 403, 404, 422, 500, 503]) {
    status = failure;
    const count = calls.length;

    await assert.rejects(getSecretTool.execute("failure", { key }), requestError);
    assert.equal(calls.length, count + 1);
    assert.equal(fetchAttempts, count + 1);
  }
});

test("malformed success responses return only a static error", async () => {
  for (const invalid of [
    token,
    "null",
    JSON.stringify({ key: "other.key", value: token }),
    JSON.stringify({ key, value: 42, error: sessionId }),
    JSON.stringify({ key }),
  ]) {
    response = invalid;
    const count = calls.length;

    await assert.rejects(getSecretTool.execute("malformed", { key }), requestError);
    assert.equal(calls.length, count + 1);
  }
});

test("transport exceptions never expose their message or cause and are not retried", async (ctx) => {
  ctx.mock.method(globalThis, "fetch", async () => {
    fetchAttempts++;
    throw new Error(`${token} ${sessionId} syntheticVaultValue`, { cause: new Error(token) });
  });

  await assert.rejects(getSecretTool.execute("transport", { key }), (error: Error) => {
    assert.equal(error.message, requestError.message);
    assert.equal(error.cause, undefined);
    return true;
  });
  assert.equal(fetchAttempts, 1);
  assert.equal(calls.length, 0);
});

test("redirects never forward credentials to a foreign server or another local path", async () => {
  for (const target of [foreignUrl, `${baseUrl}/redirected`]) {
    status = 307;
    location = target;
    response = token;
    const count = calls.length;

    await assert.rejects(getSecretTool.execute("redirect", { key }), requestError);
    assert.equal(calls.length, count + 1);
    assert.equal(fetchAttempts, count + 1);
    assert.equal(foreignCalls, 0);
  }
});

test("pre-aborted signals make no request and do not expose the abort reason", async () => {
  await assert.rejects(
    getSecretTool.execute("aborted", { key }, AbortSignal.abort(new Error(token))),
    requestError,
  );
  assert.equal(fetchAttempts, 0);
  assert.equal(calls.length, 0);
});

test("cancellation aborts an in-flight request without retry", { timeout: 5000 }, async () => {
  const controller = new AbortController();

  onReceipt = () => controller.abort(new Error(`${token} ${sessionId}`));
  await assert.rejects(getSecretTool.execute("cancel", { key }, controller.signal), requestError);
  assert.equal(calls.length, 1);
  assert.equal(fetchAttempts, 1);
});

test("a stalled request times out without retry", { timeout: 5000 }, async (ctx) => {
  const timeout = new AbortController();

  ctx.mock.method(AbortSignal, "timeout", (milliseconds: number) => {
    assert.equal(milliseconds, 15_000);
    return timeout.signal;
  });
  onReceipt = () => timeout.abort(new DOMException("Synthetic timeout", "TimeoutError"));
  await assert.rejects(getSecretTool.execute("timeout", { key }), requestError);
  assert.equal(fetchAttempts, 1);
  assert.equal(calls.length, 1);
});
