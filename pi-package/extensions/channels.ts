import type { ExtensionAPI, ToolDefinition } from "@earendil-works/pi-coding-agent";

import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Type } from "typebox";
import { Value } from "typebox/value";

const statusSchema = Type.Object(
  {
    id: Type.Optional(
      Type.Integer({ minimum: 1, description: "Delivery receipt ID from channelAction." }),
    ),
  },
  { additionalProperties: false },
);
const messageId = Type.String({ pattern: "^[0-9]{1,20}$" });
const limit = Type.Optional(Type.Integer({ minimum: 1, maximum: 50 }));
const actionVariants = Type.Union([
  Type.Object(
    { action: Type.Literal("send"), text: Type.String({ minLength: 1, maxLength: 4000 }) },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      action: Type.Union([
        Type.Literal("list_guilds"),
        Type.Literal("server_info"),
        Type.Literal("list_channels"),
        Type.Literal("channel_info"),
        Type.Literal("list_roles"),
        Type.Literal("list_pins"),
      ]),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    { action: Type.Literal("fetch_messages"), limit, before: Type.Optional(messageId) },
    { additionalProperties: false },
  ),
  Type.Object(
    { action: Type.Literal("member_info"), member_id: messageId },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      action: Type.Literal("search_members"),
      query: Type.String({ minLength: 1, maxLength: 100 }),
      limit,
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      action: Type.Literal("edit"),
      external_message_key: messageId,
      text: Type.String({ minLength: 1, maxLength: 2000 }),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      action: Type.Union([
        Type.Literal("pin"),
        Type.Literal("unpin"),
        Type.Literal("delete_message"),
      ]),
      external_message_key: messageId,
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      action: Type.Literal("create_thread"),
      external_message_key: messageId,
      name: Type.String({ minLength: 1, maxLength: 100 }),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      action: Type.Union([Type.Literal("add_role"), Type.Literal("remove_role")]),
      member_id: messageId,
      role_id: messageId,
    },
    { additionalProperties: false },
  ),
]);

// Provider converters require a root object; validate action-specific fields before dispatch.
const actionSchema = Type.Object(
  {
    action: Type.Union([
      Type.Literal("send"),
      Type.Literal("list_guilds"),
      Type.Literal("server_info"),
      Type.Literal("list_channels"),
      Type.Literal("channel_info"),
      Type.Literal("list_roles"),
      Type.Literal("list_pins"),
      Type.Literal("fetch_messages"),
      Type.Literal("member_info"),
      Type.Literal("search_members"),
      Type.Literal("edit"),
      Type.Literal("pin"),
      Type.Literal("unpin"),
      Type.Literal("delete_message"),
      Type.Literal("create_thread"),
      Type.Literal("add_role"),
      Type.Literal("remove_role"),
    ]),
    text: Type.Optional(
      Type.String({
        minLength: 1,
        maxLength: 4000,
        description: "Required for send or edit (edit: at most 2000 characters).",
      }),
    ),
    external_message_key: Type.Optional(messageId),
    member_id: Type.Optional(messageId),
    role_id: Type.Optional(messageId),
    name: Type.Optional(Type.String({ minLength: 1, maxLength: 100 })),
    query: Type.Optional(Type.String({ minLength: 1, maxLength: 100 })),
    limit,
    before: Type.Optional(messageId),
  },
  { additionalProperties: false },
);

const destinationsSchema = Type.Object({}, { additionalProperties: false });
const destinationSchema = Type.Object(
  {
    connection_id: Type.Integer({ minimum: 1 }),
    channel_key: Type.String({ minLength: 1, maxLength: 200 }),
    thread_key: Type.Optional(Type.String({ maxLength: 200 })),
    guild_key: Type.Optional(Type.String({ maxLength: 200 })),
  },
  { additionalProperties: false },
);
const sendSchema = Type.Object(
  {
    destination: destinationSchema,
    text: Type.String({ minLength: 1, maxLength: 4000 }),
  },
  { additionalProperties: false },
);
const receiptSchema = Type.Object(
  { id: Type.Integer({ minimum: 1 }) },
  { additionalProperties: false },
);

function connection(requiresSession: boolean) {
  const token = process.env.MATATO_PI_BRIDGE_TOKEN;
  const session = process.env.MATATO_PI_SESSION_ID;
  const port = process.env.PORT ?? "4000";

  if (
    !token?.trim() ||
    (requiresSession && !session) ||
    !/^\d+$/.test(port) ||
    Number(port) < 1 ||
    Number(port) > 65535
  ) {
    throw new Error(
      `Channels require host bridge credentials, a valid port${requiresSession ? " and session context" : ""}. No request sent.`,
    );
  }

  return { token, session, port };
}

function redact(text: string, secret: string, truncated: boolean) {
  if (truncated) {
    // Truncation can leave only the start of a credential at the response boundary.
    for (let length = secret.length - 1; length > 0; length--) {
      if (!text.endsWith(secret.slice(0, length))) continue;

      text = text.slice(0, -length) + "[redacted]";

      break;
    }
  }

  return text.replaceAll(secret, "[redacted]");
}

async function responseText(response: Response, secrets: Array<string>) {
  const reader = response.body?.getReader();

  if (!reader) return "No response content.";

  const decoder = new TextDecoder();
  let text = "";
  let remaining = 2_000_000;

  try {
    while (remaining > 0) {
      const { done, value } = await reader.read();

      if (done) break;

      text += decoder.decode(value.subarray(0, remaining), { stream: true });
      remaining -= value.byteLength;
    }

    text += decoder.decode();
  } finally {
    await reader.cancel();
  }

  for (const secret of secrets) text = redact(text, secret, remaining <= 0);

  return responsePreview(text, remaining <= 0);
}

async function responsePreview(text: string, capped: boolean) {
  const bytes = new TextEncoder().encode(text);

  if (bytes.byteLength <= 16_000 && !capped) return text || "No response content.";

  const directory = await mkdtemp(join(tmpdir(), "pi-channel-"));
  const path = join(directory, "response.txt");

  await writeFile(path, text, { mode: 0o600 });

  const notice = capped ? " Response capped at 2000000 bytes; the file may be incomplete." : "";

  return `${new TextDecoder().decode(bytes.subarray(0, 16_000))}\n[Truncated at 16000 bytes. Read redacted response: ${path}.${notice}]`;
}

function requestHeaders(token: string, session: string | undefined, body: string | undefined) {
  return {
    Accept: "application/json",
    Authorization: `Bearer ${token}`,
    ...(session ? { "X-Matato-Pi-Session": session } : {}),
    ...(body ? { "Content-Type": "application/json" } : {}),
  };
}

async function request(
  method: "GET" | "POST",
  path: string,
  {
    signal,
    body,
    requiresSession = true,
  }: { signal?: AbortSignal; body?: string; requiresSession?: boolean } = {},
) {
  const { token, session, port } = connection(requiresSession);
  const ambiguous =
    method === "POST"
      ? " Delivery may have occurred; do not resend blindly. Inspect the receipt with messageStatus (or channelStatus for native actions) if an ID is known; otherwise reconcile before a new send."
      : "";
  let response: Response;
  let text: string;

  try {
    signal?.throwIfAborted();
    response = await fetch(`http://127.0.0.1:${port}/api/internal/${path}`, {
      method,
      headers: requestHeaders(token, requiresSession ? session : undefined, body),
      ...(method === "POST" ? { body } : {}),
      redirect: "error",
      signal: AbortSignal.any([AbortSignal.timeout(15_000), ...(signal ? [signal] : [])]),
    });
    text = await responseText(response, session ? [token, session] : [token]);
  } catch {
    throw new Error(`Channel API failed. No retry was made.${ambiguous}`);
  }

  if (!response.ok) {
    throw new Error(`Channel API HTTP ${response.status}: ${text}. No retry was made.${ambiguous}`);
  }

  return {
    content: [
      {
        type: "text" as const,
        text,
      },
    ],
    details: undefined,
  };
}

export const channelStatusTool = {
  name: "channelStatus",
  label: "Channel status",
  description:
    "Read this session's channel binding, explicit destination (to resolve 'here') and supported native actions, or a native delivery receipt's state by id. Requires a bound session; use messageDestinations and messageSend for explicit sending from any session.",
  parameters: statusSchema,
  execute: async (_id, params, signal?: AbortSignal) =>
    request("GET", `channel-status${params.id === undefined ? "" : `?id=${params.id}`}`, {
      signal,
    }),
} satisfies ToolDefinition<typeof statusSchema>;

export const channelActionTool = {
  name: "channelAction",
  label: "Channel action",
  description:
    "Native platform actions only in this session's exact host-derived binding. Check channelStatus for configured action names first. send/edit require text; edit/pin/unpin/delete_message/create_thread require external_message_key; create_thread also requires name; member_info requires member_id; search_members requires query; add_role/remove_role require member_id and role_id. Omit fields unrelated to the selected action. list_guilds and list_channels return only the bound guild/channel; members and roles are policy-scoped. REST mutations require configured permission and return admission receipts, not proof of delivery. Upload is unavailable. Never supply a destination, guild, token, URL or filesystem path. No automatic retries; inspect status after ambiguity.",
  parameters: actionSchema,
  execute: async (id, params, signal?: AbortSignal) => {
    if (!id || id.length > 200) throw new Error("Invalid host tool-call ID. No request sent.");
    if (!Value.Check(actionVariants, params)) {
      throw new Error("Invalid channel action parameters. No request sent.");
    }

    return request("POST", "channel-actions", {
      signal,
      body: JSON.stringify({ ...params, request_key: id }),
    });
  },
} satisfies ToolDefinition<typeof actionSchema>;

export const messageDestinationsTool = {
  name: "messageDestinations",
  label: "Message destinations",
  description:
    "Discover verified, server-allowlisted destinations for explicit sending. Returns connection_id, provider, label, channel_key, guild_key and thread_key. Requires bridge credentials only, not a session or profile. Resolve ambiguity with the user; never guess IDs or omit a selected thread.",
  parameters: destinationsSchema,
  execute: async (_id, _params, signal?: AbortSignal) =>
    request("GET", "message-destinations", { signal, requiresSession: false }),
} satisfies ToolDefinition<typeof destinationsSchema>;

export const messageSendTool = {
  name: "messageSend",
  label: "Send message",
  description:
    "Send text to an explicit verified destination from messageDestinations or channelStatus. Works in bot conversations with bridge credentials. Channel bots automatically deliver ordinary assistant replies and automation output to their bound target; do not use this tool to duplicate that output. Use explicit sends only when requested for a different destination. Preserve connection/channel/guild/thread fields exactly. Returns {id,state}, an admission receipt, not proof of delivery; the tool result is not auto-forwarded. Host tool-call ID supplies request identity; never invent a request key. No automatic retries. After ambiguity inspect messageStatus with the known receipt ID; otherwise reconcile before sending again, since a new tool call can duplicate delivery.",
  parameters: sendSchema,
  execute: async (id, params, signal?: AbortSignal) => {
    if (!id || id.length > 200) throw new Error("Invalid host tool-call ID. No request sent.");

    return request("POST", "message-send", {
      signal,
      body: JSON.stringify({ ...params, request_key: id }),
      requiresSession: false,
    });
  },
} satisfies ToolDefinition<typeof sendSchema>;

export const messageStatusTool = {
  name: "messageStatus",
  label: "Message status",
  description:
    "Read an explicit message delivery receipt {id,state} by ID from messageSend. Requires bridge credentials only. Uncertain means delivery may have occurred, not permission to retry.",
  parameters: receiptSchema,
  execute: async (_id, params, signal?: AbortSignal) =>
    request("GET", `message-status?id=${params.id}`, { signal, requiresSession: false }),
} satisfies ToolDefinition<typeof receiptSchema>;

/**
 * Registers channel inspection, actions, and explicit delivery tools with Pi.
 * @param pi - Tool registration API supplied by the Pi runtime.
 * @returns Nothing.
 */
export default function (pi: Pick<ExtensionAPI, "registerTool">) {
  pi.registerTool(channelStatusTool);
  pi.registerTool(channelActionTool);
  pi.registerTool(messageDestinationsTool);
  pi.registerTool(messageSendTool);
  pi.registerTool(messageStatusTool);
}
