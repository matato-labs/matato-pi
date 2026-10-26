import type { ExtensionAPI, ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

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
const actionSchema = Type.Union([
  Type.Object(
    {
      action: Type.Union([
        Type.Literal("voice_join"),
        Type.Literal("voice_listen"),
        Type.Literal("voice_interrupt"),
        Type.Literal("voice_leave"),
      ]),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    { action: Type.Literal("voice_speak"), text: Type.String({ minLength: 1, maxLength: 4000 }) },
    { additionalProperties: false },
  ),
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
      action: Type.Literal("react"),
      external_message_key: messageId,
      emoji: Type.String({ minLength: 1, maxLength: 128 }),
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

function connection() {
  const token = process.env.PI_BOT_BRIDGE_TOKEN;
  const session = process.env.PI_BOT_SESSION_ID;
  const port = process.env.PORT ?? "4000";
  if (
    !token?.trim() ||
    !session ||
    !/^\d+$/.test(port) ||
    Number(port) < 1 ||
    Number(port) > 65535
  ) {
    throw new Error(
      "Channels require host bridge credentials and session context. No request sent.",
    );
  }
  return { token, session, port };
}

async function responseText(response: Response) {
  const reader = response.body?.getReader();
  if (!reader) return "No response content.";
  const decoder = new TextDecoder();
  let text = "";
  let remaining = 16_000;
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
  return `${text || "No response content."}${remaining <= 0 ? "\n[Truncated at 16000 bytes.]" : ""}`;
}

async function request(method: "GET" | "POST", path: string, signal?: AbortSignal, body?: string) {
  const { token, session, port } = connection();
  const ambiguous = method === "POST" ? " Delivery may have occurred; do not resend blindly." : "";
  let response: Response;
  let text: string;
  try {
    signal?.throwIfAborted();
    response = await fetch(`http://127.0.0.1:${port}/api/internal/${path}`, {
      method,
      headers: {
        Accept: "application/json",
        Authorization: `Bearer ${token}`,
        "X-Pi-Bot-Session": session,
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      ...(method === "POST" ? { body } : {}),
      redirect: "error",
      signal: AbortSignal.any([AbortSignal.timeout(15_000), ...(signal ? [signal] : [])]),
    });
    text = await responseText(response);
  } catch {
    throw new Error(`Channel API failed. No retry was made.${ambiguous}`);
  }
  text = text.replaceAll(token, "[redacted]").replaceAll(session, "[redacted]");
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
    "Read this session's channel binding and supported actions, or a delivery receipt's state by id. No other session, provider secrets or arbitrary destinations are accessible. An unbound general session has no channel authority.",
  parameters: statusSchema,
  execute: async (_id, params, signal?: AbortSignal) =>
    request("GET", `channel-status${params.id === undefined ? "" : `?id=${params.id}`}`, signal),
} satisfies ToolDefinition<typeof statusSchema>;

export const channelActionTool = {
  name: "channelAction",
  label: "Channel action",
  description:
    "Native platform actions only in this session's exact host-derived binding. Check channelStatus for configured action names first. list_guilds and list_channels return only the bound guild/channel; members and roles are policy-scoped. REST mutations require configured permission and return admission receipts, not proof of delivery. Voice controls require an explicitly configured call and participant policy; join/listen only when requested. They return process-lifetime state, not verified audio delivery, and are never replayed automatically. Upload is unavailable. Never supply a destination, guild, token, URL or filesystem path. No automatic retries; inspect status after ambiguity.",
  parameters: actionSchema,
  execute: async (id, params, signal?: AbortSignal) => {
    if (!id || id.length > 200) throw new Error("Invalid host tool-call ID. No request sent.");
    return request(
      "POST",
      "channel-actions",
      signal,
      JSON.stringify({ ...params, request_key: id }),
    );
  },
} satisfies ToolDefinition<typeof actionSchema>;

export default function (pi: ExtensionAPI) {
  pi.registerTool(channelStatusTool);
  pi.registerTool(channelActionTool);
}
