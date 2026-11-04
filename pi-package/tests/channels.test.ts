import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { readFile, rm, stat } from "node:fs/promises";
import { dirname } from "node:path";

import { getModel, stream } from "@earendil-works/pi-ai/compat";
import { Value } from "typebox/value";

import registerChannels, {
  channelActionTool,
  channelStatusTool,
  messageDestinationsTool,
  messageSendTool,
  messageStatusTool,
} from "../extensions/channels.ts";

const originalFetch = globalThis.fetch;
const originalEnv = { ...process.env };
const readActions = [
  "list_guilds",
  "server_info",
  "list_channels",
  "channel_info",
  "list_roles",
  "list_pins",
];

afterEach(() => {
  globalThis.fetch = originalFetch;

  for (const key of [
    "PORT",
    "MATATO_PI_SESSION_ID",
    "MATATO_PI_BRIDGE_TOKEN",
    "MATATO_PI_AGENT_ID",
  ] as const) {
    if (originalEnv[key] === undefined) delete process.env[key];
    else process.env[key] = originalEnv[key];
  }
});

function context() {
  process.env.PORT = "4444";
  process.env.MATATO_PI_SESSION_ID = "privateSession";
  process.env.MATATO_PI_BRIDGE_TOKEN = "privateToken";
}

async function assertBoundedPreview(text: string): Promise<void> {
  const match = text.match(
    /^([\s\S]*)\n\[Truncated at 16000 bytes\. Read redacted response: (.+)\.\]$/,
  );

  assert(match);

  const [, preview, path] = match;

  try {
    assert.equal(Buffer.byteLength(preview), 16_000);
    assert((await readFile(path, "utf8")).startsWith(preview));
  } finally {
    await rm(dirname(path), { recursive: true });
  }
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
    "X-Matato-Pi-Session": "privateSession",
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
  await assert.rejects(
    channelActionTool.execute("missingText", { action: "send" }),
    /No request sent/,
  );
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
  for (const action of readActions) {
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
  delete process.env.MATATO_PI_SESSION_ID;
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
  await assertBoundedPreview(result.content[0].text);
});

const destination = { connection_id: 17, channel_key: "42", thread_key: "99", guild_key: "7" };

test("registration exposes explicit messaging alongside bound native tools", () => {
  const names: Array<string> = [];

  registerChannels({
    registerTool: (tool) => {
      names.push(tool.name);
    },
  });
  assert.deepEqual(names, [
    "channelStatus",
    "channelAction",
    "messageDestinations",
    "messageSend",
    "messageStatus",
  ]);
});

test("explicit messaging works without session or profile and preserves threaded destination and identity", async () => {
  context();
  delete process.env.MATATO_PI_SESSION_ID;
  delete process.env.MATATO_PI_AGENT_ID;

  const calls: Array<{ url: string; options: RequestInit }> = [];
  const destinations = JSON.stringify({
    destinations: [{ ...destination, provider: "discord", label: "Work" }],
  });

  globalThis.fetch = async (url, options) => {
    calls.push({ url: String(url), options: options! });

    return new Response(calls.length === 1 ? destinations : '{"id":5,"state":"pending"}');
  };

  const discovered = await messageDestinationsTool.execute("discover", {});

  assert.equal(discovered.content[0].text, destinations);

  const routes: { destinations: Array<typeof destination & { provider: string; label: string }> } =
    JSON.parse(discovered.content[0].text);
  const { connection_id, channel_key, guild_key, thread_key } = routes.destinations[0];
  const selected = { connection_id, channel_key, guild_key, thread_key };

  assert(Value.Check(messageSendTool.parameters, { destination: selected, text: "hello" }));

  const sent = await messageSendTool.execute("hostCall123", {
    destination: selected,
    text: "hello",
  });

  assert.equal(sent.content[0].text, '{"id":5,"state":"pending"}');

  const receipt = await messageStatusTool.execute("receipt", { id: 5 });

  assert.equal(receipt.content[0].text, '{"id":5,"state":"pending"}');
  assert.deepEqual(
    calls.map((call) => [call.url, call.options.method]),
    [
      ["http://127.0.0.1:4444/api/internal/message-destinations", "GET"],
      ["http://127.0.0.1:4444/api/internal/message-send", "POST"],
      ["http://127.0.0.1:4444/api/internal/message-status?id=5", "GET"],
    ],
  );
  assert.deepEqual(JSON.parse(String(calls[1].options.body)), {
    destination,
    text: "hello",
    request_key: "hostCall123",
  });

  for (const call of calls) {
    const headers = new Headers(call.options.headers);

    assert.equal(headers.get("Authorization"), "Bearer privateToken");
    assert.equal(headers.get("X-Matato-Pi-Session"), null);
    assert.equal(call.options.redirect, "error");
    assert(call.options.signal);
  }
});

test("discovered routes with empty optional fields can be sent unchanged", async () => {
  context();
  delete process.env.MATATO_PI_SESSION_ID;

  let sentBody = "";

  globalThis.fetch = async (_url, options) => {
    if (options?.method === "POST") {
      sentBody = String(options.body);

      return new Response('{"id":5,"state":"pending"}');
    }

    return new Response(
      JSON.stringify({
        destinations: [{ connection_id: 1, channel_key: "42", guild_key: "", thread_key: "" }],
      }),
    );
  };

  const result = await messageDestinationsTool.execute("discover", {});
  const routes: { destinations: Array<typeof destination> } = JSON.parse(result.content[0].text);
  const params = { destination: routes.destinations[0], text: "hello" };

  assert(Value.Check(messageSendTool.parameters, params));
  await messageSendTool.execute("sendDiscovered", params);
  assert.deepEqual(JSON.parse(sentBody), { ...params, request_key: "sendDiscovered" });
});

test("explicit schemas require destination, positive IDs and bounded text, rejecting escape hatches", () => {
  assert(Value.Check(messageDestinationsTool.parameters, {}));
  assert(!Value.Check(messageDestinationsTool.parameters, { session: "other" }));
  assert(Value.Check(messageSendTool.parameters, { destination, text: "x".repeat(4000) }));
  assert(
    Value.Check(messageSendTool.parameters, {
      destination: { connection_id: 1, channel_key: "42" },
      text: "hi",
    }),
  );

  for (const invalid of [
    {},
    { text: "hi" },
    { destination, text: "" },
    { destination, text: "x".repeat(4001) },
    { destination, text: "hi", request_key: "forged" },
    ...[0, -1, 1.5, "17"].map((connection_id) => ({
      destination: { ...destination, connection_id },
      text: "hi",
    })),
    { destination: { ...destination, channel_key: "" }, text: "hi" },
    ...["channel_key", "thread_key", "guild_key"].map((key) => ({
      destination: { ...destination, [key]: "x".repeat(201) },
      text: "hi",
    })),
    { destination: { ...destination, url: "https://evil" }, text: "hi" },
  ])
    assert(!Value.Check(messageSendTool.parameters, invalid));

  assert(
    Value.Check(messageSendTool.parameters, {
      destination: { connection_id: 1, channel_key: "42", thread_key: "", guild_key: "" },
      text: "hi",
    }),
  );
  assert(Value.Check(messageStatusTool.parameters, { id: 1 }));

  for (const invalid of [
    {},
    { id: 0 },
    { id: -1 },
    { id: 1.5 },
    { id: "1" },
    { id: 1, session: "other" },
  ]) {
    assert(!Value.Check(messageStatusTool.parameters, invalid));
  }
});

test("explicit tools require credentials and valid port, not session, before dispatch", async () => {
  context();
  delete process.env.MATATO_PI_SESSION_ID;

  let calls = 0;

  globalThis.fetch = async () => {
    calls++;

    return new Response("{}");
  };

  for (const token of [undefined, "", "   "]) {
    if (token === undefined) delete process.env.MATATO_PI_BRIDGE_TOKEN;
    else process.env.MATATO_PI_BRIDGE_TOKEN = token;

    await assert.rejects(messageDestinationsTool.execute("discover", {}), /No request sent/);
    await assert.rejects(
      messageSendTool.execute("send", { destination, text: "hi" }),
      /No request sent/,
    );
    await assert.rejects(messageStatusTool.execute("status", { id: 1 }), /No request sent/);
  }

  context();
  process.env.PORT = "4444@evil";
  await assert.rejects(messageDestinationsTool.execute("discover", {}), /No request sent/);
  context();

  for (const id of ["", "x".repeat(201)]) {
    await assert.rejects(
      messageSendTool.execute(id, { destination, text: "hi" }),
      /Invalid host tool-call ID/,
    );
  }

  assert.equal(calls, 0);
});

test("explicit send failures are ambiguous, redacted and never retried", async () => {
  context();
  delete process.env.MATATO_PI_SESSION_ID;

  for (const failure of ["http", "network", "read", "abort"]) {
    let calls = 0;

    globalThis.fetch = async () => {
      calls++;

      if (failure === "network") throw new Error("privateToken");
      if (failure === "read")
        return new Response(
          new ReadableStream({
            start(controller) {
              controller.error(new Error("privateToken"));
            },
          }),
        );

      return new Response("privateToken rejected", { status: 422 });
    };
    await assert.rejects(
      messageSendTool.execute(
        "hostKey",
        { destination, text: "hi" },
        failure === "abort" ? AbortSignal.abort() : undefined,
      ),
      (error: Error) => {
        assert.match(
          error.message,
          /No retry.*Delivery may have occurred.*messageStatus.*reconcile/,
        );
        assert.doesNotMatch(error.message, /privateToken/);

        if (failure === "http") assert.match(error.message, /HTTP 422.*\[redacted\] rejected/);

        return true;
      },
    );
    assert.equal(calls, failure === "abort" ? 0 : 1);
  }
});

test("truncation and stream boundaries never expose partial bridge credentials", async () => {
  context();

  const encoder = new TextEncoder();

  globalThis.fetch = async () =>
    new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(encoder.encode("x".repeat(15_995) + "private"));
          controller.enqueue(encoder.encode("Token privateSession" + "x".repeat(100)));
          controller.close();
        },
      }),
    );

  const result = await messageDestinationsTool.execute("discover", {});

  assert.doesNotMatch(result.content[0].text, /private|Token|Session/);
  await assertBoundedPreview(result.content[0].text);
});

test("every host-supported action validates and reaches the scoped API unchanged", async () => {
  context();

  const actions = [
    { action: "send", text: "hello" },
    ...readActions.map((action) => ({ action })),
    { action: "fetch_messages", limit: 50, before: "123" },
    { action: "member_info", member_id: "200" },
    { action: "search_members", query: "Alice", limit: 10 },
    { action: "edit", external_message_key: "500", text: "updated" },
    ...["pin", "unpin", "delete_message"].map((action) => ({
      action,
      external_message_key: "500",
    })),
    { action: "create_thread", external_message_key: "500", name: "Discussion" },
    ...["add_role", "remove_role"].map((action) => ({ action, member_id: "200", role_id: "300" })),
  ];
  const bodies: unknown[] = [];

  globalThis.fetch = async (url, options) => {
    assert.equal(String(url), "http://127.0.0.1:4444/api/internal/channel-actions");
    bodies.push(JSON.parse(String(options!.body)));

    return new Response('{"id":1,"state":"pending"}');
  };

  for (const params of actions) {
    assert(Value.Check(channelActionTool.parameters, params));
    await channelActionTool.execute(
      params.action,
      params as Parameters<typeof channelActionTool.execute>[1],
    );
  }

  assert.deepEqual(
    bodies,
    actions.map((params) => ({ ...params, request_key: params.action })),
  );
});

test("action-specific validation rejects missing, excessive and unrelated fields before dispatch", async () => {
  context();

  let calls = 0;

  globalThis.fetch = async () => {
    calls++;

    return new Response("{}");
  };

  for (const params of [
    { action: "edit", external_message_key: "500", text: "x".repeat(2001) },
    { action: "pin" },
    { action: "member_info" },
    { action: "search_members" },
    { action: "create_thread", external_message_key: "500" },
    { action: "add_role", member_id: "200" },
    { action: "remove_role", role_id: "300" },
    { action: "list_pins", text: "unrelated" },
    { action: "fetch_messages", role_id: "300" },
  ]) {
    await assert.rejects(
      channelActionTool.execute(
        "invalid",
        params as Parameters<typeof channelActionTool.execute>[1],
      ),
      /Invalid channel action parameters.*No request sent/,
    );
  }

  assert.equal(calls, 0);
});

test("Anthropic receives action names and fields instead of an empty tool schema", async () => {
  let payload: unknown;
  const result = await stream(
    getModel("anthropic", "claude-sonnet-4-6"),
    {
      messages: [{ role: "user", content: "Check the channel", timestamp: 0 }],
      tools: [channelActionTool],
    },
    {
      apiKey: "test-key",
      onPayload: (value) => {
        payload = value;

        throw new Error("Stop before network");
      },
    },
  ).result();

  assert.equal(result.stopReason, "error");

  const request = payload as {
    tools: Array<{
      input_schema: { type: string; properties: Record<string, unknown>; required: string[] };
    }>;
  };

  assert.equal(request.tools[0].input_schema.type, "object");
  assert.deepEqual(request.tools[0].input_schema.required, ["action"]);

  for (const field of [
    "action",
    "text",
    "external_message_key",
    "member_id",
    "role_id",
    "name",
    "query",
    "limit",
    "before",
  ]) {
    assert(request.tools[0].input_schema.properties[field], field);
  }

  assert.match(JSON.stringify(request.tools[0].input_schema.properties.action), /remove_role/);
});

test("large discovery preserves destinations beyond the preview in a private redacted file", async () => {
  context();

  const destinations = Array.from({ length: 150 }, (_, index) => ({
    connection_id: index + 1,
    channel_key: String(index + 1),
    thread_key: "",
    guild_key: "",
    provider: "telegram",
    label: "Destination privateToken privateSession",
  }));

  globalThis.fetch = async () => new Response(JSON.stringify({ destinations }));

  const result = await messageDestinationsTool.execute("discover", {});
  const path = result.content[0].text.match(/Read redacted response: (.+)\.\]/)?.[1];

  assert(path);

  try {
    const full = await readFile(path, "utf8");

    assert.equal((await stat(path)).mode & 0o777, 0o600);
    assert.equal((await stat(dirname(path))).mode & 0o777, 0o700);
    assert.doesNotMatch(full, /privateToken|privateSession/);

    const restored = JSON.parse(full);

    assert.equal(restored.destinations.length, 150);

    const last = restored.destinations.at(-1);

    assert.equal(last.connection_id, 150);
    assert(
      Value.Check(messageSendTool.parameters, {
        destination: {
          connection_id: last.connection_id,
          channel_key: last.channel_key,
          thread_key: last.thread_key,
          guild_key: last.guild_key,
        },
        text: "hello",
      }),
    );
  } finally {
    await rm(dirname(path), { recursive: true });
  }
});

test("oversized responses remain bounded and disclose that the saved file is incomplete", async () => {
  context();
  globalThis.fetch = async () =>
    new Response("x".repeat(1_999_995) + "privateToken" + "x".repeat(100));

  const result = await messageDestinationsTool.execute("discover", {});

  assert.match(result.content[0].text, /capped at 2000000 bytes.*may be incomplete/);

  const path = result.content[0].text.match(/Read redacted response: (.+)\. Response capped/)?.[1];

  assert(path);

  try {
    const full = await readFile(path, "utf8");

    assert.doesNotMatch(full, /private|Token/);
    assert.match(full, /\[redacted\]$/);
    assert(Buffer.byteLength(full) < 2_000_100);
  } finally {
    await rm(dirname(path), { recursive: true });
  }
});

test("standalone discovery responses remain bounded and redact credentials", async () => {
  context();
  delete process.env.MATATO_PI_SESSION_ID;
  globalThis.fetch = async () => new Response("privateToken " + "x".repeat(20_000));

  const result = await messageDestinationsTool.execute("discover", {});

  assert.match(result.content[0].text, /^\[redacted\]/);
  await assertBoundedPreview(result.content[0].text);
});
