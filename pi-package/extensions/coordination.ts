import type { ExtensionAPI, ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

// Contract: OpenMausBot 9f58c783, server/drivers/agents-catalog.ts and agents-call.ts.
// Direct tools only: optional approvals, rooms and teams are not yet host features; not full parity.
const emptySchema = Type.Object({}, { additionalProperties: false });
const coordinateSchema = Type.Object(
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
      Type.Union([Type.Literal("standing"), Type.Literal("new")], { default: "standing" }),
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
      Type.String({ description: "Assignment requestId from a receipt, not a conversation ID." }),
    ),
    wait_ms: Type.Optional(
      Type.Integer({
        minimum: 0,
        maximum: 240_000,
        description: "Long-poll only for standing external runtimes; omit inside a turn.",
      }),
    ),
  },
  { additionalProperties: false },
);

function connection() {
  const baseUrl = process.env.PI_BOT_URL;
  const sessionId = process.env.PI_BOT_SESSION_ID;
  const token = process.env.PI_BOT_TOKEN;
  if (!baseUrl || !sessionId || !token) {
    throw new Error(
      "Coordination requires PI_BOT_URL, PI_BOT_SESSION_ID and PI_BOT_TOKEN from the host. No request sent.",
    );
  }
  try {
    const base = new URL(baseUrl);
    if (!validBase(base)) {
      throw new Error("Invalid host URL");
    }
    return { base, token, sessionId };
  } catch {
    throw new Error("Coordination API failed (configuration). No request sent.");
  }
}

function validBase(base: URL) {
  return (
    ["http:", "https:"].includes(base.protocol) &&
    !base.username &&
    !base.password &&
    !base.search &&
    !base.hash
  );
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
  return `${text || "No response content."}${remaining <= 0 ? "\n[Response truncated at 16000 bytes.]" : ""}`;
}

async function request(
  method: "GET" | "POST",
  path: string,
  signal?: AbortSignal,
  options: { body?: string; waitMs?: number } = {},
) {
  const { base, token, sessionId } = connection();
  const delivery =
    method === "POST"
      ? " Delivery may have occurred; do not resend blindly. Check assignment_status in a later turn."
      : "";
  try {
    const response = await fetch(new URL(`/api/internal/${path}`, base), {
      method,
      headers: {
        Accept: "application/json",
        Authorization: `Bearer ${token}`,
        "X-Pi-Bot-Session": sessionId,
        ...(options.body ? { "Content-Type": "application/json" } : {}),
      },
      ...(method === "POST" ? { body: options.body } : {}),
      redirect: "error",
      signal: AbortSignal.any([
        AbortSignal.timeout((options.waitMs ?? 0) + 15_000),
        ...(signal ? [signal] : []),
      ]),
    });
    if (!response.ok) {
      await response.body?.cancel();
      return Promise.reject(
        new Error(`Coordination API HTTP ${response.status}. No retry was made.${delivery}`),
      );
    }
    // Never echo credentials, even if a host response accidentally includes them.
    const text = (await responseText(response))
      .replaceAll(token, "[redacted]")
      .replaceAll(sessionId, "[redacted]");
    return { content: [{ type: "text" as const, text }], details: undefined };
  } catch {
    throw new Error(
      `Coordination API failed (configuration, connection, redirect, timeout or cancellation). No retry was made.${delivery}`,
    );
  }
}

export const listBotsTool = {
  name: "list_bots",
  label: "List bots",
  description:
    "List reachable teammates with exact IDs, team, model and current status. Discover IDs before coordinate_bots; a unique reachable display name also resolves, ambiguous names fail. No other conversations' history is exposed.",
  parameters: emptySchema,
  execute: async (_toolCallId, _params, signal?: AbortSignal) => request("GET", "agents", signal),
} satisfies ToolDefinition<typeof emptySchema>;

export const coordinateBotsTool = {
  name: "coordinate_bots",
  label: "Coordinate bots",
  description:
    "Ask existing teammates a question or assign concrete work, not transfer ownership. Default standing thread is keyed to each teammate and this caller conversation; work there serializes. thread new opens independent history. Teammates see only your brief and harness provenance, using their own model/tools/permissions, not your private history. After sending all assignments END your turn: do not poll or wait, and never call assignment_status in the same turn. A receipt is not completion; results return here and resume you automatically (reply none is one-way, never awaited and never resumes you). Recipients report or ask their parent by ending their turn, never assigning back to the parent or an ancestor. consult true asks for an answer from existing knowledge, acting on nothing: guidance, not a sandbox. Include exact accessible paths, constraints and done_when; file bytes are NOT automatically transferred. Verify returned outcomes; use rework true for concrete corrections, not thanks or acknowledgements. Never repeat a refused call unchanged. Rooms/group_id, teams and optional approvals are not yet host features.",
  parameters: coordinateSchema,
  execute: async (_toolCallId, params, signal?: AbortSignal) =>
    request("POST", "coordinate-bots", signal, {
      body: JSON.stringify({ thread: "standing", reply: "resume", consult: false, ...params }),
    }),
} satisfies ToolDefinition<typeof coordinateSchema>;

export const assignmentStatusTool = {
  name: "assignment_status",
  label: "Assignment status",
  description:
    "Read an assignment's status/outcome/result by requestId, or omit id for outstanding work in this conversation. Starts and changes nothing. Hosted results resume you automatically: never poll in the assignment turn. Use in a later turn when the person asks, or with wait_ms for a standing external runtime instead of automatic hosted resumes.",
  parameters: statusSchema,
  execute: async (_toolCallId, params, signal?: AbortSignal) => {
    const query = new URLSearchParams();
    if (params.id !== undefined) query.set("id", params.id);
    if (params.wait_ms !== undefined) query.set("wait_ms", String(params.wait_ms));
    return request("GET", `assignment-status${query.size ? `?${query}` : ""}`, signal, {
      waitMs: params.wait_ms,
    });
  },
} satisfies ToolDefinition<typeof statusSchema>;

export const listThreadsTool = {
  name: "list_threads",
  label: "List threads",
  description:
    "Read your own threads and teammate threads you opened, with state and assignment IDs. Does not start work or change the operator's selected conversation. Mention titles as #Title. No room/team or Chief-of-Staff visibility features are claimed by this host.",
  parameters: emptySchema,
  execute: async (_toolCallId, _params, signal?: AbortSignal) => request("GET", "threads", signal),
} satisfies ToolDefinition<typeof emptySchema>;

export default function (pi: ExtensionAPI) {
  pi.registerTool(listBotsTool);
  pi.registerTool(coordinateBotsTool);
  pi.registerTool(assignmentStatusTool);
  pi.registerTool(listThreadsTool);
}
