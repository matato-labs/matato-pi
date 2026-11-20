import assert from "node:assert/strict";
import { readFile, rm, stat } from "node:fs/promises";
import { dirname } from "node:path";
import { after, before, beforeEach, test } from "node:test";

import type { JsonObject } from "@earendil-works/pi-ai";

import {
  automation,
  bridgeFixture,
  destination,
  secretKey,
  session,
  token,
  webhookId,
  type Scenario,
} from "./bridgeFixture.ts";
import { callTool, resultText, setEnvironment } from "./toolFixture.ts";

let fixture: Awaited<ReturnType<typeof bridgeFixture>>;

before(async () => {
  fixture = await bridgeFixture();
});
after(async () => {
  await fixture?.dispose();
});
beforeEach(() => {
  Object.assign(fixture.state, {
    attempts: 0,
    foreignCalls: 0,
    status: 200,
    response: '{"ok":true}',
    location: "",
    onReceipt: undefined,
  });
  fixture.state.calls.length = 0;
});

const mutations: Array<Scenario & { advice: RegExp; timeout?: number }> = [
  {
    name: "send_bot_message",
    args: { bot_ids: ["7"], message: "Review" },
    advice: /Delivery may have occurred/,
  },
  {
    name: "channelAction",
    args: { action: "send", text: "Review" },
    advice: /Delivery may have occurred/,
  },
  {
    name: "messageSend",
    args: { destination, text: "Review" },
    advice: /Delivery may have occurred/,
  },
  { name: "webhookRotate", args: { id: webhookId }, advice: /one-time token may be lost/ },
  { name: "automationCreate", args: automation, advice: /check the job before retrying/ },
  { name: "getSecret", args: { key: secretKey }, advice: /No retry was made/ },
  {
    name: "create_bot",
    args: { name: "Reviewer" },
    advice: /Bot creation may have occurred; use list_bots/,
  },
  {
    name: "browser_click",
    args: { target: "e1" },
    advice: /Delivery may be uncertain/,
    timeout: 90_000,
  },
];

const routes: Array<
  Scenario & { method: string; path: string; body?: JsonObject; session?: boolean }
> = [
  {
    name: "create_bot",
    args: { name: "Reviewer" },
    method: "POST",
    path: "internal/agents",
    body: { name: "Reviewer" },
  },
  {
    name: "update_bot",
    args: { model: null },
    method: "PATCH",
    path: "internal/agents/self",
    body: { model: null },
  },
  { name: "delete_bot", args: { bot_id: "7" }, method: "DELETE", path: "internal/agents/7" },
  { name: "list_bots", args: {}, method: "GET", path: "internal/agents" },
  {
    name: "send_bot_message",
    args: mutations[0].args,
    method: "POST",
    path: "internal/bot-messages",
    body: { thread: "standing", reply: "resume", consult: false, ...mutations[0].args },
  },
  {
    name: "bot_message_status",
    args: { id: "a/?#", wait_ms: 0 },
    method: "GET",
    path: "internal/bot-messages?id=a%2F%3F%23&wait_ms=0",
  },
  { name: "list_threads", args: {}, method: "GET", path: "internal/threads" },
  { name: "channelStatus", args: { id: 7 }, method: "GET", path: "internal/channel-status?id=7" },
  {
    name: "channelAction",
    args: mutations[1].args,
    method: "POST",
    path: "internal/channel-actions",
    body: { ...mutations[1].args, request_key: "host-call" },
  },
  {
    name: "messageDestinations",
    args: {},
    method: "GET",
    path: "internal/message-destinations",
    session: false,
  },
  {
    name: "messageSend",
    args: mutations[2].args,
    method: "POST",
    path: "internal/message-send",
    body: { ...mutations[2].args, request_key: "host-call" },
    session: false,
  },
  {
    name: "messageStatus",
    args: { id: 7 },
    method: "GET",
    path: "internal/message-status?id=7",
    session: false,
  },
  { name: "webhookList", args: {}, method: "GET", path: "internal/webhooks" },
  {
    name: "webhookCreate",
    args: { name: "Deploy", instructions: "Review event" },
    method: "POST",
    path: "internal/webhooks",
    body: { enabled: true, name: "Deploy", instructions: "Review event" },
  },
  {
    name: "webhookUpdate",
    args: { id: webhookId, enabled: false },
    method: "PATCH",
    path: `internal/webhooks/${webhookId}`,
    body: { enabled: false },
  },
  {
    name: "webhookDelete",
    args: { id: webhookId },
    method: "DELETE",
    path: `internal/webhooks/${webhookId}`,
  },
  {
    name: "webhookRotate",
    args: { id: webhookId },
    method: "POST",
    path: `internal/webhooks/${webhookId}/rotate`,
    body: {},
  },
  { name: "automationList", args: {}, method: "GET", path: "automations", session: false },
  { name: "automationGet", args: { id: 7 }, method: "GET", path: "automations/7", session: false },
  {
    name: "automationCreate",
    args: automation,
    method: "POST",
    path: "automations",
    body: { enabled: true, ...automation, agent_id: 42 },
    session: false,
  },
  {
    name: "automationUpdate",
    args: { id: 7, user_prompt: "New work" },
    method: "PATCH",
    path: "automations/7",
    body: { user_prompt: "New work" },
    session: false,
  },
  {
    name: "automationDelete",
    args: { id: 7 },
    method: "DELETE",
    path: "automations/7",
    session: false,
  },
  {
    name: "getSecret",
    args: { key: secretKey },
    method: "POST",
    path: "internal/secrets/get",
    body: { key: secretKey },
  },
];

for (const scenario of routes) {
  test(`${scenario.name}: registered callback sends exact authenticated route and body`, async () => {
    fixture.state.response = JSON.stringify({ key: secretKey, value: "synthetic-value" });
    const result = await callTool(fixture.tools, scenario.name, scenario.args);

    assert.equal(resultText(result), fixture.state.response);
    assert.equal(result.result.details, undefined);
    assert.equal(fixture.state.attempts, 1);
    assert.equal(fixture.state.calls.length, 1);
    const call = fixture.state.calls[0];

    assert.equal(call.method, scenario.method);
    assert.equal(call.path, `/api/${scenario.path}`);
    assert.equal(call.headers.authorization, `Bearer ${token}`);
    assert.equal(
      call.headers["x-matato-pi-session"],
      scenario.session === false ? undefined : session,
    );
    assert.equal(call.headers.accept, "application/json");
    assert.equal(call.headers["content-type"], scenario.body ? "application/json" : undefined);
    assert.deepEqual(call.body ? JSON.parse(call.body) : undefined, scenario.body);
    assert.equal(fixture.state.foreignCalls, 0);
  });
}

test("SDK rejects impersonation and malformed arguments before dispatch", async () => {
  const invalid: Array<Scenario> = [
    { name: "send_bot_message", args: { ...mutations[0].args, sender_id: "forged" } },
    { name: "update_bot", args: { bot_id: "../self", name: "forged" } },
    { name: "channelAction", args: { action: "send", text: "Review", destination } },
    { name: "channelAction", args: { action: "edit", text: "Review" } },
    { name: "channelAction", args: { action: "list_roles", text: "unrelated" } },
    { name: "messageSend", args: { destination: { ...destination, token }, text: "Review" } },
    { name: "messageSend", args: { ...mutations[2].args, request_key: "forged" } },
    { name: "webhookCreate", args: { name: "Deploy", instructions: "Review", agent_id: 99 } },
    { name: "webhookRotate", args: { id: "not-a-uuid" } },
    { name: "automationCreate", args: { ...automation, agent_id: 99 } },
    { name: "automationUpdate", args: { id: 7, session_id: "forged" } },
    ...[null, true, 7, [], { name: "key" }, "e\u0301".repeat(256)].map((key) => ({
      name: "getSecret",
      args: { key },
    })),
    { name: "getSecret", args: { key: secretKey, url: fixture.foreignUrl } },
  ];

  for (const scenario of invalid)
    resultText(await callTool(fixture.tools, scenario.name, scenario.args), true);
  for (const name of ["channelAction", "messageSend"]) {
    const args = mutations.find((scenario) => scenario.name === name)!.args;

    resultText(await callTool(fixture.tools, name, args, { id: "x".repeat(201) }), true);
  }
  assert.equal(fixture.state.attempts, 0);
  assert.equal(fixture.state.calls.length, 0);
});

test("missing host credentials, session, port or agent context fail before dispatch", async () => {
  for (const scenario of mutations) {
    const restore = setEnvironment({ MATATO_PI_BRIDGE_TOKEN: "" });

    try {
      resultText(await callTool(fixture.tools, scenario.name, scenario.args), true);
    } finally {
      restore();
    }
  }
  for (const [name, values] of [
    ["getSecret", { MATATO_PI_SESSION_ID: "bad\ncontext" }],
    ["webhookRotate", { PORT: "4000\n" }],
    ["channelAction", { MATATO_PI_SESSION_ID: undefined }],
    ["automationCreate", { MATATO_PI_AGENT_ID: "9007199254740992" }],
  ] as const) {
    const restore = setEnvironment(values);
    const scenario = mutations.find((item) => item.name === name)!;

    try {
      resultText(await callTool(fixture.tools, name, scenario.args), true);
    } finally {
      restore();
    }
  }
  assert.equal(fixture.state.attempts, 0);
});

test("explicit messaging needs no session and preserves the verified threaded destination", async () => {
  const restore = setEnvironment({
    MATATO_PI_SESSION_ID: undefined,
    MATATO_PI_AGENT_ID: undefined,
  });

  try {
    for (const name of ["messageDestinations", "messageSend", "messageStatus"]) {
      const scenario = routes.find((item) => item.name === name)!;

      resultText(await callTool(fixture.tools, name, scenario.args));
      assert.equal(fixture.state.calls.at(-1)!.headers["x-matato-pi-session"], undefined);
      if (name === "messageSend")
        assert.deepEqual(JSON.parse(fixture.state.calls.at(-1)!.body), scenario.body);
    }
  } finally {
    restore();
  }
});

test("native browser tools use the session bridge and report failure without retrying", async () => {
  fixture.state.response = JSON.stringify({
    content: [{ type: "text", text: "Signed in to the fixture" }],
  });

  assert.equal(
    resultText(await callTool(fixture.tools, "browser_snapshot", {})),
    "Signed in to the fixture",
  );
  const request = fixture.state.calls[0];
  assert.equal(request.path, "/api/internal/browser/tools");
  assert.equal(request.headers.authorization, `Bearer ${token}`);
  assert.equal(request.headers["x-matato-pi-session"], session);
  assert.deepEqual(JSON.parse(request.body), { name: "browser_snapshot", arguments: {} });

  fixture.state.status = 409;
  const error = resultText(await callTool(fixture.tools, "browser_snapshot", {}), true);
  assert.match(error, /unavailable.*no retry/i);
  assert.equal(fixture.state.calls.length, 2);
});

function assertRedacted(text: string) {
  assert(!text.includes(token), text);
  assert(!text.includes(session), text);
}

test("reflected HTTP errors redact credentials and session while preserving safe details", async () => {
  const scenarios: Array<Scenario> = [
    { name: "create_bot", args: { name: "Reviewer" } },
    mutations[1],
    { name: "webhookUpdate", args: { id: webhookId, enabled: false } },
    { name: "automationUpdate", args: { id: 7, enabled: false } },
    mutations[5],
  ];

  for (const scenario of scenarios) {
    fixture.state.status = 422;
    fixture.state.response = `Invalid instructions: ${token} ${token}${scenario.name === "automationUpdate" ? "" : ` ${session}`}`;
    const count = fixture.state.attempts;
    const text = resultText(await callTool(fixture.tools, scenario.name, scenario.args), true);

    assertRedacted(text);
    if (scenario.name !== "getSecret") assert.match(text, /Invalid instructions/);
    else assert.equal(text, "Secret API request failed. No retry was made.");
    assert.equal(fixture.state.attempts, count + 1);
  }
});

test("successful bot and channel responses redact reflected host identity", async () => {
  fixture.state.response = `Result ${token} ${session} ${token}`;
  for (const name of ["list_bots", "channelStatus", "messageDestinations"]) {
    const text = resultText(await callTool(fixture.tools, name, {}));

    assert.equal(text, "Result [redacted] [redacted] [redacted]");
  }
});

for (const scenario of mutations) {
  test(`${scenario.name}: transport and response-read failures hide causes and never retry`, async (context) => {
    for (const mode of ["transport", "body"]) {
      let attempts = 0;
      const mock = context.mock.method(globalThis, "fetch", async () => {
        attempts++;
        const error = new Error(`${token} ${session}`, { cause: new Error(token) });

        if (mode === "transport") throw error;
        return new Response(
          new ReadableStream({
            start(controller) {
              controller.error(error);
            },
          }),
        );
      });

      try {
        const text = resultText(await callTool(fixture.tools, scenario.name, scenario.args), true);

        assertRedacted(text);
        assert.match(text, /[Nn]o retry|not retried/);
        assert.match(text, scenario.advice);
        assert.equal(attempts, 1);
      } finally {
        mock.mock.restore();
      }
    }
  });

  test(`${scenario.name}: redirects cannot forward credentials or resend`, async () => {
    fixture.state.status = 307;
    for (const target of [fixture.foreignUrl, `${fixture.base}/redirected`]) {
      fixture.state.location = target;
      const count = fixture.state.calls.length;
      const text = resultText(await callTool(fixture.tools, scenario.name, scenario.args), true);

      assertRedacted(text);
      assert.match(text, /[Nn]o retry|not retried/);
      assert.equal(fixture.state.calls.length, count + 1);
      assert.equal(fixture.state.attempts, count + 1);
      assert.equal(fixture.state.foreignCalls, 0);
    }
  });

  test(
    `${scenario.name}: cancellation and timeout after receipt never repeat uncertain work`,
    { timeout: 5000 },
    async (context) => {
      for (const mode of ["cancel", "timeout"]) {
        const controller = new AbortController();
        const timeout =
          mode === "timeout"
            ? context.mock.method(AbortSignal, "timeout", (milliseconds: number) => {
                assert.equal(milliseconds, scenario.timeout ?? 15_000);
                return controller.signal;
              })
            : undefined;
        const count = fixture.state.calls.length;

        fixture.state.onReceipt = () => controller.abort(new Error(`${token} ${session}`));
        try {
          const text = resultText(
            await callTool(
              fixture.tools,
              scenario.name,
              scenario.args,
              mode === "cancel" ? { signal: controller.signal } : undefined,
            ),
            true,
          );

          assertRedacted(text);
          assert.match(text, /[Nn]o retry|not retried/);
          assert.match(text, scenario.advice);
          assert.equal(fixture.state.calls.length, count + 1);
          assert.equal(fixture.state.attempts, count + 1);
        } finally {
          fixture.state.onReceipt = undefined;
          timeout?.mock.restore();
        }
      }
    },
  );
}

test("large bot and channel responses do not expose credentials at preview boundaries", async () => {
  for (const secret of [token, session]) {
    fixture.state.response = "x".repeat(16_000 - 5) + secret;
    const text = resultText(await callTool(fixture.tools, "list_bots", {}));

    assert(!text.includes(secret.slice(0, 5)));
    assert.match(text, /\[redacted\].*\n\[Response truncated/);
  }

  fixture.state.response = `${token} ${session}\n${"x".repeat(16_100)}\nlast destination`;
  const preview = resultText(await callTool(fixture.tools, "messageDestinations", {}));
  const match = preview.match(/Read redacted response: (.+)\.\]/);

  assert(match);
  const path = match[1];

  try {
    const full = await readFile(path, "utf8");

    assertRedacted(preview);
    assertRedacted(full);
    assert.match(full, /last destination$/);
    assert.equal((await stat(path)).mode & 0o777, 0o600);
  } finally {
    await rm(dirname(path), { recursive: true, force: true });
  }
});

test("empty deletion responses use the registered tools' completion text", async () => {
  fixture.state.status = 204;
  for (const [name, args, expected] of [
    ["delete_bot", {}, /Bot deleted.*records and files are retained/],
    ["webhookDelete", { id: webhookId }, /^Webhook deleted\.$/],
    ["automationDelete", { id: 7 }, /^Automation deleted\.$/],
  ] as const) {
    assert.match(resultText(await callTool(fixture.tools, name, args)), expected);
  }
});

test("secrets return full current values only, and reject malformed or mismatched responses", async () => {
  for (const value of ["old-value", "🔐".repeat(16_379) + '\n中\t"\\']) {
    fixture.state.response = JSON.stringify({
      key: secretKey,
      value,
      reflectedToken: token,
      reflectedSession: session,
    });
    const result = await callTool(fixture.tools, "getSecret", { key: secretKey });

    assert.deepEqual(JSON.parse(resultText(result)), { key: secretKey, value });
    assert.equal(result.result.details, undefined);
  }
  for (const response of [
    token,
    "null",
    JSON.stringify({ key: "other", value: token }),
    JSON.stringify({ key: secretKey, value: 7 }),
  ]) {
    fixture.state.response = response;
    const count = fixture.state.attempts;

    assert.equal(
      resultText(await callTool(fixture.tools, "getSecret", { key: secretKey }), true),
      "Secret API request failed. No retry was made.",
    );
    assert.equal(fixture.state.attempts, count + 1);
  }
});
