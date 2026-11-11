import assert from "node:assert/strict";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createServer, type IncomingHttpHeaders } from "node:http";
import { after, before, beforeEach, test } from "node:test";

import { Value } from "typebox/value";

import extension, {
  listTool,
  getTool,
  createTool,
  updateTool,
  deleteTool,
} from "../extensions/subscriptions.ts";

type Call = { method: string; path: string; headers: IncomingHttpHeaders; body: string };
const calls: Array<Call> = [];
const id = "c9434251-f1b4-4434-b612-20f40fd84ad8";
const envNames = ["PORT", "MATATO_PI_SESSION_ID", "MATATO_PI_BRIDGE_TOKEN", "WEB_APP_URL"] as const;
const saved = Object.fromEntries(envNames.map((name) => [name, process.env[name]]));
let status = 200;
let response = "{}";
let location = "";
const server = createServer(async (req, res) => {
  const chunks: Array<Buffer> = [];

  for await (const chunk of req) chunks.push(Buffer.from(chunk));

  calls.push({
    method: req.method!,
    path: req.url!,
    headers: req.headers,
    body: Buffer.concat(chunks).toString(),
  });
  res.writeHead(status, {
    "Content-Type": "application/json",
    ...(location ? { Location: location } : {}),
  });
  res.end(status === 204 ? undefined : response);
});

before(async () => {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();

  assert(address && typeof address !== "string");
  process.env.PORT = String(address.port);
  process.env.MATATO_PI_SESSION_ID = "test-session";
  process.env.MATATO_PI_BRIDGE_TOKEN = "test-token";
  process.env.WEB_APP_URL = "https://must-not-use.example";
});

beforeEach(() => {
  calls.length = 0;
  status = 200;
  response = "{}";
  location = "";
});

after(async () => {
  for (const name of envNames) {
    if (saved[name] === undefined) delete process.env[name];
    else process.env[name] = saved[name];
  }

  const closed = once(server, "close");

  server.close();
  server.closeAllConnections();
  await closed;
});

test("registers all subscription tools and source/build manifests", async () => {
  const names: Array<string> = [];

  extension({ registerTool: (tool) => names.push(tool.name) });
  assert.deepEqual(names, [
    "subscriptionList",
    "subscriptionGet",
    "subscriptionCreate",
    "subscriptionUpdate",
    "subscriptionDelete",
  ]);
  const manifest = JSON.parse(
    await readFile(new URL("../package.json", import.meta.url), "utf8"),
  ) as { pi: { extensions: Array<string> } };
  const build = await readFile(new URL("../../scripts/build.mjs", import.meta.url), "utf8");

  assert(manifest.pi.extensions.includes("./extensions/subscriptions.ts"));
  assert(build.includes("'pi-package/extensions/subscriptions.ts'"));
  assert(build.includes("'./extensions/subscriptions.js'"));
  for (const tool of [listTool, getTool, createTool, updateTool, deleteTool]) {
    assert.match(tool.description, /trusted local executables, not sandboxed/);
    assert.match(tool.description, /no relative or npm imports/);
    assert.match(tool.description, /no secrets or credential references/);
    assert.match(tool.description, /config is not for secrets/);
    assert.match(tool.description, /bot conversation only when no route exists/);
    assert.match(tool.description, /best effort on the original pinned route, not guaranteed/);
  }
});

test("tools send thin authenticated CRUD requests without owner IDs", async () => {
  const input = { scriptPath: "/trusted/watch.mjs", config: { nested: [null, true, 4, "x"] } };

  await listTool.execute("list", {});
  await getTool.execute("get", { id });
  await createTool.execute("create", input);
  await updateTool.execute("disable", { id, enabled: false });
  await updateTool.execute("enable", { id, enabled: true });
  await updateTool.execute("reload", { id });
  status = 204;
  const deleted = await deleteTool.execute("delete", { id });

  assert.equal(deleted.content[0].text, "Subscription deleted.");
  assert.deepEqual(
    calls.map(({ method, path, body }) => [method, path, body]),
    [
      ["GET", "/api/internal/subscriptions", ""],
      ["GET", `/api/internal/subscriptions/${id}`, ""],
      ["POST", "/api/internal/subscriptions", JSON.stringify(input)],
      ["PATCH", `/api/internal/subscriptions/${id}`, '{"enabled":false}'],
      ["PATCH", `/api/internal/subscriptions/${id}`, '{"enabled":true}'],
      ["PATCH", `/api/internal/subscriptions/${id}`, "{}"],
      ["DELETE", `/api/internal/subscriptions/${id}`, ""],
    ],
  );
  for (const call of calls) {
    assert.equal(call.headers.authorization, "Bearer test-token");
    assert.equal(call.headers["x-matato-pi-session"], "test-session");
  }
});

test("raw validation rejects spoofed owners, coercions, bad IDs and non-JSON config", async () => {
  const valid = { scriptPath: "/trusted/watch.mjs", config: null };

  for (const config of [null, true, 1, "text", [], { nested: [null, { a: false }] }])
    assert(Value.Check(createTool.parameters, { ...valid, config }));
  for (const input of [
    { ...valid, ownerId: 2 },
    { ...valid, agent_id: 2 },
    { ...valid, config: undefined },
    { ...valid, enabled: "true" },
    { ...valid, scriptPath: 1 },
  ]) {
    assert(!Value.Check(createTool.parameters, input));
    assert.throws(
      () => createTool.prepareArguments(input as typeof valid),
      /Invalid subscription arguments/,
    );
  }
  assert.throws(
    () => updateTool.prepareArguments({ id, ownerId: 2 } as { id: string }),
    /Invalid subscription arguments/,
  );
  await assert.rejects(
    getTool.execute("bad", { id: "../secrets/get" }),
    /Invalid subscription arguments/,
  );
  assert.equal(calls.length, 0);
});

test("missing credentials, bad port and cancellation send no requests", async () => {
  const session = process.env.MATATO_PI_SESSION_ID;
  const port = process.env.PORT;

  try {
    delete process.env.MATATO_PI_SESSION_ID;
    await assert.rejects(listTool.execute("missing", {}), /No request sent/);
    process.env.MATATO_PI_SESSION_ID = session;
    process.env.PORT = "65536";
    await assert.rejects(listTool.execute("port", {}), /No request sent/);
    process.env.PORT = port;
    await assert.rejects(
      createTool.execute("abort", { scriptPath: "/x.mjs", config: {} }, AbortSignal.abort()),
      /No retry was made/,
    );
    assert.equal(calls.length, 0);
  } finally {
    process.env.MATATO_PI_SESSION_ID = session;
    process.env.PORT = port;
  }
});

test("HTTP errors redact credentials, do not retry and reject redirects", async () => {
  status = 422;
  response = "invalid test-token test-session";
  await assert.rejects(
    createTool.execute("failure", { scriptPath: "/x.mjs", config: {} }),
    /HTTP 422: invalid \[REDACTED\] \[REDACTED\]/,
  );
  assert.equal(calls.length, 1);
  status = 302;
  location = "/must-not-follow";
  await assert.rejects(listTool.execute("redirect", {}), /No retry was made/);
  assert.equal(calls.length, 2);
});
