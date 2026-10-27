import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { Value } from "typebox/value";
import { channelActionTool, channelStatusTool } from "../extensions/channels.ts";

const originalFetch = globalThis.fetch;
const originalEnv = { ...process.env };
afterEach(() => {
  globalThis.fetch = originalFetch;
  for (const key of ["PORT", "PI_BOT_SESSION_ID", "PI_BOT_BRIDGE_TOKEN"] as const) {
    if (originalEnv[key] === undefined) delete process.env[key];
    else process.env[key] = originalEnv[key];
  }
});
function context() {
  process.env.PORT = "4444";
  process.env.PI_BOT_SESSION_ID = "privateSession";
  process.env.PI_BOT_BRIDGE_TOKEN = "privateToken";
}

test("scoped tools use exact loopback endpoints and host identity, never a destination", async () => {
  context();
  const calls: Array<{ url: string; options: RequestInit }> = [];
  globalThis.fetch = async (url, options) => {
    calls.push({ url: String(url), options: options! });
    return new Response('{"actions":["status","send"]}');
  };
  await channelStatusTool.execute("status", {});
  await channelActionTool.execute("send", { action: "send", text: "hello" });
  assert.deepEqual(
    calls.map((call) => call.url),
    [
      "http://127.0.0.1:4444/api/internal/channel-status",
      "http://127.0.0.1:4444/api/internal/channel-actions",
    ],
  );
  assert.equal(calls[0].options.method, "GET");
  assert.equal(calls[1].options.body, '{"action":"send","text":"hello","request_key":"send"}');
  assert.deepEqual(calls[1].options.headers, {
    Accept: "application/json",
    Authorization: "Bearer privateToken",
    "X-Pi-Bot-Session": "privateSession",
    "Content-Type": "application/json",
  });
  assert.equal(calls[1].options.redirect, "error");
  await channelStatusTool.execute("receipt", { id: 7 });
  assert.equal(calls[2].url, "http://127.0.0.1:4444/api/internal/channel-status?id=7");
  assert.equal(
    Value.Check(channelActionTool.parameters, { action: "send", destination: "other" }),
    false,
  );
  assert.equal(
    Value.Check(channelActionTool.parameters, { action: "upload", path: "/etc/passwd" }),
    false,
  );
  assert.equal(Value.Check(channelActionTool.parameters, { action: "send" }), false);
  assert.equal(
    Value.Check(channelActionTool.parameters, {
      action: "react",
      external_message_key: "500",
      emoji: "✅",
    }),
    false,
  );
});

test("native schema is finite and rejects destination, guild, role and path escape hatches", () => {
  for (const action of [
    "list_guilds",
    "server_info",
    "list_channels",
    "channel_info",
    "list_roles",
    "list_pins",
  ]) {
    assert(Value.Check(channelActionTool.parameters, { action }));
    assert(!Value.Check(channelActionTool.parameters, { action, guild_id: "666" }));
    assert(!Value.Check(channelActionTool.parameters, { action, channel_id: "666" }));
  }
  for (const action of ["pin", "unpin", "delete_message"]) {
    assert(Value.Check(channelActionTool.parameters, { action, external_message_key: "500" }));
    assert(
      !Value.Check(channelActionTool.parameters, { action, external_message_key: "../other" }),
    );
  }
  assert(
    Value.Check(channelActionTool.parameters, {
      action: "add_role",
      role_id: "300",
      member_id: "200",
    }),
  );
  assert(
    !Value.Check(channelActionTool.parameters, {
      action: "add_role",
      permissions: "administrator",
    }),
  );
  assert(!Value.Check(channelActionTool.parameters, { action: "fetch_messages", limit: 51 }));
  assert(!Value.Check(channelActionTool.parameters, { action: "ban", member_id: "200" }));
});

test("voice controls require explicit finite actions and cannot supply a call destination", () => {
  for (const action of ["voice_join", "voice_listen", "voice_interrupt", "voice_leave"]) {
    assert(Value.Check(channelActionTool.parameters, { action }));
    assert(!Value.Check(channelActionTool.parameters, { action, channel_id: "666" }));
    assert(!Value.Check(channelActionTool.parameters, { action, participant_ids: ["666"] }));
  }
  assert(Value.Check(channelActionTool.parameters, { action: "voice_speak", text: "Hello" }));
  assert(!Value.Check(channelActionTool.parameters, { action: "voice_speak" }));
  assert(!Value.Check(channelActionTool.parameters, { action: "voice_record_all" }));
});

test("host tool-call keys are forwarded unchanged and oversized keys fail before dispatch", async () => {
  context();
  let calls = 0;
  globalThis.fetch = async (_url, options) => {
    calls++;
    assert.deepEqual(JSON.parse(String(options!.body)), {
      action: "pin",
      external_message_key: "500",
      request_key: "hostCall123",
    });
    return new Response('{"id":1,"state":"pending"}');
  };
  await channelActionTool.execute("hostCall123", { action: "pin", external_message_key: "500" });
  await assert.rejects(
    channelActionTool.execute("x".repeat(201), { action: "list_guilds" }),
    /No request sent/,
  );
  assert.equal(calls, 1);
});

test("missing session and malformed port fail before network access", async () => {
  context();
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    return new Response("{}");
  };
  delete process.env.PI_BOT_SESSION_ID;
  await assert.rejects(channelStatusTool.execute("status", {}), /No request sent/);
  context();
  process.env.PORT = "4444@evil";
  await assert.rejects(channelStatusTool.execute("status", {}), /No request sent/);
  assert.equal(calls, 0);
});

test("errors and cancellation never retry a mutation or expose credentials", async () => {
  context();
  for (const failure of ["http", "network", "abort"]) {
    let calls = 0;
    const controller = new AbortController();
    if (failure === "abort") controller.abort();
    globalThis.fetch = async (_url, options) => {
      calls++;
      if (failure === "abort") options!.signal!.throwIfAborted();
      if (failure === "network") throw new Error("privateToken");
      return new Response('{"error":"unsupported_action","token":"privateToken"}', { status: 422 });
    };
    await assert.rejects(
      channelActionTool.execute("send", { action: "send", text: "hi" }, controller.signal),
      (error: Error) => {
        assert.match(error.message, /No retry.*Delivery may have occurred/);
        if (failure === "http") assert.match(error.message, /HTTP 422.*unsupported_action/);
        assert.doesNotMatch(error.message, /privateToken|privateSession/);
        return true;
      },
    );
    assert.equal(calls, failure === "abort" ? 0 : 1);
  }
});

test("successful output is bounded and redacts host connection context", async () => {
  context();
  globalThis.fetch = async () => new Response("privateToken privateSession " + "x".repeat(20_000));
  const result = await channelStatusTool.execute("status", {});
  assert.match(result.content[0].text, /\[redacted\] \[redacted\]/);
  assert.match(result.content[0].text, /Truncated at 16000 bytes/);
  assert(result.content[0].text.length < 16_100);
});
