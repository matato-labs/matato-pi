import type { ExtensionAPI, ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

// Contract: OpenMausBot 9f58c783, server/drivers/agents-catalog.ts and agents-call.ts.
// Direct tools only: optional approvals, rooms and teams are not yet host features; not full parity.
const emptySchema = Type.Object({}, { additionalProperties: false });
const createBotSchema = Type.Object(
  {
    name: Type.String({ minLength: 1, maxLength: 120 }),
    instructions: Type.Optional(Type.String()),
    model: Type.Optional(Type.String({ description: "Provider/model ID; omit for host default." })),
    thinking_level: Type.Optional(
      Type.Union([
        Type.Literal("off"),
        Type.Literal("minimal"),
        Type.Literal("low"),
        Type.Literal("medium"),
        Type.Literal("high"),
        Type.Literal("xhigh"),
        Type.Literal("max"),
      ]),
    ),
  },
  { additionalProperties: false },
);
const updateBotSchema = Type.Object(
  {
    bot_id: Type.Optional(
      Type.String({
        pattern: "^[1-9][0-9]*$",
        description: "Exact bot ID from list_bots; omit to update yourself.",
      }),
    ),
    name: Type.Optional(createBotSchema.properties.name),
    instructions: Type.Optional(Type.String()),
    avatar_ref: Type.Optional(Type.Union([Type.String(), Type.Null()])),
    model: Type.Optional(Type.Union([Type.String(), Type.Null()])),
    thinking_level: Type.Optional(
      Type.Union([createBotSchema.properties.thinking_level, Type.Null()]),
    ),
  },
  { additionalProperties: false },
);
const deleteBotSchema = Type.Object(
  {
    bot_id: Type.Optional(
      Type.String({
        pattern: "^[1-9][0-9]*$",
        description:
          "Exact numeric bot ID; omit to delete yourself, stop your work, and hide your bot. Records and files are retained.",
      }),
    ),
  },
  { additionalProperties: false },
);
const messageSchema = Type.Object(
  {
    bot_ids: Type.Array(Type.String(), { minItems: 1, maxItems: 4, uniqueItems: true }),
    message: Type.String({ minLength: 1, maxLength: 4000 }),
    group_id: Type.Optional(
      Type.String({
        description: "Unsupported by this host: rooms return an explicit server error.",
      }),
    ),
    reason: Type.Optional(Type.String({ maxLength: 200 })),
    rework: Type.Optional(
      Type.Boolean({
        description: "Concrete correction, recheck or retry after finished or failed work only.",
      }),
    ),
    thread: Type.Optional(
      Type.Union([Type.Literal("standing"), Type.Literal("new")], {
        default: "standing",
        description:
          "Both values reuse the recipient bot's permanent conversation and shared history.",
      }),
    ),
    in_my_folder: Type.Optional(Type.Boolean()),
    reply: Type.Optional(
      Type.Union([Type.Literal("resume"), Type.Literal("none")], { default: "resume" }),
    ),
    consult: Type.Optional(Type.Boolean({ default: false })),
    done_when: Type.Optional(Type.String({ maxLength: 1000 })),
  },
  { additionalProperties: false },
);
const statusSchema = Type.Object(
  {
    id: Type.Optional(
      Type.String({ description: "Bot message messageId from a receipt, not a conversation ID." }),
    ),
    wait_ms: Type.Optional(
      Type.Integer({
        minimum: 0,
        maximum: 240_000,
        description: "Only 0 is supported by this host; omit inside a turn.",
      }),
    ),
  },
  { additionalProperties: false },
);

function connection() {
  const sessionId = process.env.MATATO_PI_SESSION_ID;
  const token = process.env.MATATO_PI_BRIDGE_TOKEN;

  if (!sessionId || !token?.trim()) {
    throw new Error(
      "Bot messages require session identity and bridge credentials from the host. No request sent.",
    );
  }

  const port = process.env.PORT ?? "4000";

  if (!/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535) {
    throw new Error("Bot message API failed (configuration). No request sent.");
  }

  return { base: new URL(`http://127.0.0.1:${port}`), sessionId, token };
}

function redactSecret(text: string, secret: string, truncated: boolean) {
  text = text.replaceAll(secret, "[redacted]");

  if (!truncated) return text;

  // A credential can cross the response truncation boundary.
  for (let length = Math.min(secret.length - 1, text.length); length > 0; length--) {
    if (text.endsWith(secret.slice(0, length))) return `${text.slice(0, -length)}[redacted]`;
  }

  return text;
}

async function responseText(response: Response, token: string, sessionId: string) {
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

  // Keep host connection details out of model-visible responses.
  for (const secret of [token, sessionId]) {
    text = redactSecret(text, secret, remaining <= 0);
  }

  return `${text || "No response content."}${remaining <= 0 ? "\n[Response truncated at 16000 bytes.]" : ""}`;
}

function botOperation(method: string, path: string) {
  if (method === "POST" && path === "agents") return "creation";
  if (!path.startsWith("agents/")) return "";
  if (method === "PATCH") return "update";
  if (method === "DELETE") return "deletion";

  return "";
}

function uncertainDelivery(method: string, path: string) {
  if (method === "DELETE") {
    return " Bot deletion may have occurred; confirm the bot is absent before trying again.";
  }
  if (method === "PATCH") {
    return " Bot update may have occurred; confirm the saved profile before trying again.";
  }
  if (method !== "POST") return "";
  if (path === "agents") {
    return " Bot creation may have occurred; use list_bots before trying again.";
  }

  return " Delivery may have occurred; do not resend blindly. Check bot_message_status in a later turn.";
}

async function responseError(
  response: Response,
  token: string,
  sessionId: string,
  context: { method: string; path: string; delivery: string },
) {
  const operation = botOperation(context.method, context.path);

  if (operation && response.status >= 400 && response.status < 500) {
    const text = await responseText(response, token, sessionId).catch(
      () => "Validation details unavailable.",
    );

    return new Error(
      `Bot ${operation} rejected (HTTP ${response.status}). No retry was made.\n${text}`,
    );
  }

  await response.body?.cancel();

  return new Error(
    `Bot message API HTTP ${response.status}. No retry was made.${context.delivery}`,
  );
}

async function request(
  method: "GET" | "POST" | "PATCH" | "DELETE",
  path: string,
  signal?: AbortSignal,
  options: { body?: string; waitMs?: number } = {},
) {
  const { base, sessionId, token } = connection();
  const delivery = uncertainDelivery(method, path);

  try {
    const response = await fetch(new URL(`/api/internal/${path}`, base), {
      method,
      headers: {
        Accept: "application/json",
        Authorization: `Bearer ${token}`,
        "X-Matato-Pi-Session": sessionId,
        ...(options.body ? { "Content-Type": "application/json" } : {}),
      },
      ...(method !== "GET" ? { body: options.body } : {}),
      redirect: "error",
      signal: AbortSignal.any([
        AbortSignal.timeout((options.waitMs ?? 0) + 15_000),
        ...(signal ? [signal] : []),
      ]),
    });

    if (!response.ok) {
      return Promise.reject(
        await responseError(response, token, sessionId, { method, path, delivery }),
      );
    }
    const text =
      method === "DELETE" && response.status === 204
        ? "Bot deleted. Its work stopped; the bot, its conversations, and its automations are hidden. All records and files are retained."
        : await responseText(response, token, sessionId);

    return { content: [{ type: "text" as const, text }], details: undefined };
  } catch {
    throw new Error(
      `Bot message API failed (configuration, connection, redirect, timeout or cancellation). No retry was made.${delivery}`,
    );
  }
}

export const createBotTool = {
  name: "create_bot",
  label: "Create bot",
  description:
    "Create an independent, persistent bot with its own instructions and optional model settings. No parent, team or group relationship is required or created. Omitted model settings use host defaults, not your settings. Returns the saved bot and its ID; does not start work. Use send_bot_message to give it a task. On an uncertain failure, use list_bots before retrying to avoid duplicates.",
  parameters: createBotSchema,
  execute: async (_toolCallId, params, signal?: AbortSignal) =>
    request("POST", "agents", signal, { body: JSON.stringify(params) }),
} satisfies ToolDefinition<typeof createBotSchema>;

export const updateBotTool = {
  name: "update_bot",
  label: "Update bot",
  description:
    "Update your own saved profile (omit bot_id) or another active bot by exact ID from list_bots. An authenticated, non-consultation bot work request can ask you to do this; bot origin alone does not require human confirmation. Existing permissions, explicit human prohibitions and security constraints still apply; profile text grants no new rights. Only specified attributes change. Use an empty instructions string to clear instructions, or null model/thinking_level to restore host defaults. Does not restart or interrupt running work; instructions and model settings apply on the next runtime start. Returns a compact saved profile summary. No automatic retries.",
  parameters: updateBotSchema,
  execute: async (_toolCallId, { bot_id, ...attributes }, signal?: AbortSignal) =>
    request("PATCH", `agents/${encodeURIComponent(bot_id ?? "self")}`, signal, {
      body: JSON.stringify(attributes),
    }),
} satisfies ToolDefinition<typeof updateBotSchema>;

export const deleteBotTool = {
  name: "delete_bot",
  label: "Delete bot",
  description:
    "Delete a bot only when the user explicitly requests removal. Stops its running and queued work and hides the bot, its conversations, and its automations. All records and files are retained. Accepts an active or archived bot's exact numeric bot_id; omit bot_id to delete yourself, which stops your own work. Do not use for pausing or archiving. No automatic retries. On an uncertain error, confirm the bot is absent before trying again.",
  parameters: deleteBotSchema,
  execute: async (_toolCallId, { bot_id }, signal?: AbortSignal) =>
    request("DELETE", `agents/${encodeURIComponent(bot_id ?? "self")}`, signal),
} satisfies ToolDefinition<typeof deleteBotSchema>;

export const listBotsTool = {
  name: "list_bots",
  label: "List bots",
  description:
    "List reachable teammates with exact IDs, team, model and current status. Discover IDs before send_bot_message; a unique reachable display name also resolves, ambiguous names fail. No other conversations' history is exposed.",
  parameters: emptySchema,
  execute: async (_toolCallId, _params, signal?: AbortSignal) => request("GET", "agents", signal),
} satisfies ToolDefinition<typeof emptySchema>;

export const sendBotMessageTool = {
  name: "send_bot_message",
  label: "Send bot message",
  description:
    "Send existing teammates a question or concrete work request, not transfer ownership. Each teammate has one standing conversation shared by UI messages, bot messages and delivered automation results; work there serializes. Automation runs use fresh independent sessions. Both thread standing and thread new reuse that conversation and its history. Teammates receive your message and harness provenance (Harness bot message #{id}), not a copy of your private history, and use their own model/tools/permissions. After sending all messages END your turn: do not poll or wait, and never call bot_message_status in the same turn. A receipt is not completion; replies return here as Harness bot message result and resume you automatically (reply none is one-way, never awaited and never resumes you). Recipients reply or ask their parent by ending their turn, never sending back to the parent or an ancestor. consult true asks for an answer from existing knowledge, acting on nothing: guidance, not a sandbox. Include exact accessible paths, constraints and done_when; file bytes are NOT automatically transferred. Verify returned outcomes; use rework true for concrete corrections, not thanks or acknowledgements. Never repeat a refused call unchanged. Rooms/group_id, teams and optional approvals are not yet host features.",
  parameters: messageSchema,
  execute: async (_toolCallId, params, signal?: AbortSignal) =>
    request("POST", "bot-messages", signal, {
      body: JSON.stringify({ thread: "standing", reply: "resume", consult: false, ...params }),
    }),
} satisfies ToolDefinition<typeof messageSchema>;

export const botMessageStatusTool = {
  name: "bot_message_status",
  label: "Bot message status",
  description:
    "Read a bot message's status/outcome/result by messageId, or omit id for outstanding messages in this conversation. Starts and changes nothing. Hosted replies resume you automatically: never poll in the sending turn. Use in a later turn when the person asks. Only wait_ms 0 is supported.",
  parameters: statusSchema,
  execute: async (_toolCallId, params, signal?: AbortSignal) => {
    const query = new URLSearchParams();

    if (params.id !== undefined) query.set("id", params.id);
    if (params.wait_ms !== undefined) query.set("wait_ms", String(params.wait_ms));

    return request("GET", `bot-messages${query.size ? `?${query}` : ""}`, signal, {
      waitMs: params.wait_ms,
    });
  },
} satisfies ToolDefinition<typeof statusSchema>;

export const listThreadsTool = {
  name: "list_threads",
  label: "List threads",
  description:
    "Read your permanent conversation and teammate conversations you messaged, with state and message IDs. Does not start work or change the operator's selected conversation. Mention titles as #Title. No room/team or Chief-of-Staff visibility features are claimed by this host.",
  parameters: emptySchema,
  execute: async (_toolCallId, _params, signal?: AbortSignal) => request("GET", "threads", signal),
} satisfies ToolDefinition<typeof emptySchema>;

/**
 * Registers teammate discovery, messaging, and status tools with Pi.
 * @param pi - Extension API supplied by the Pi runtime.
 * @returns Nothing.
 */
export default function (pi: ExtensionAPI) {
  pi.registerTool(createBotTool);
  pi.registerTool(updateBotTool);
  pi.registerTool(deleteBotTool);
  pi.registerTool(listBotsTool);
  pi.registerTool(sendBotMessageTool);
  pi.registerTool(botMessageStatusTool);
  pi.registerTool(listThreadsTool);
}
