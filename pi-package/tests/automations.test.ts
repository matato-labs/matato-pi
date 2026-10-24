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
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(status === 204 ? undefined : response);
});
const originalUrl = process.env.PI_BOT_API_URL;
const originalId = process.env.PI_BOT_AGENT_ID;
before(async () => {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address !== "string");
  process.env.PI_BOT_API_URL = `http://127.0.0.1:${address.port}`;
});
after(async () => {
  if (originalUrl === undefined) delete process.env.PI_BOT_API_URL;
  else process.env.PI_BOT_API_URL = originalUrl;
  if (originalId === undefined) delete process.env.PI_BOT_AGENT_ID;
  else process.env.PI_BOT_AGENT_ID = originalId;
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

test("missing API configuration and cancellation report clear failures", async () => {
  const url = process.env.PI_BOT_API_URL;
  delete process.env.PI_BOT_API_URL;
  await assert.rejects(listTool.execute("a", {}), /PI_BOT_API_URL is required/);
  process.env.PI_BOT_API_URL = url;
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
