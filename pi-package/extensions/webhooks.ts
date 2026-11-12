import type { ExtensionAPI, ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

const id = Type.String({ format: "uuid" });
const idSchema = Type.Object({ id }, { additionalProperties: false });
const listSchema = Type.Object({}, { additionalProperties: false });
const fields = {
  name: Type.String({ minLength: 1, maxLength: 120 }),
  instructions: Type.String({ minLength: 1, maxLength: 8000 }),
  enabled: Type.Boolean(),
};
const createSchema = Type.Object(
  {
    ...fields,
    enabled: Type.Optional(fields.enabled),
  },
  { additionalProperties: false },
);
const updateSchema = Type.Object(
  {
    id,
    ...Type.Partial(Type.Object(fields)).properties,
  },
  { additionalProperties: false },
);

function connection() {
  const token = process.env.MATATO_PI_BRIDGE_TOKEN;
  const sessionId = process.env.MATATO_PI_SESSION_ID;
  const port = process.env.PORT ?? "4000";
  const headerValue = /^[!-~]+(?![\s\S])/;

  if (
    !token ||
    !headerValue.test(token) ||
    !sessionId ||
    !headerValue.test(sessionId) ||
    !/^[0-9]+(?![\s\S])/.test(port) ||
    Number(port) < 1 ||
    Number(port) > 65535
  )
    throw new Error(
      "Webhooks require valid host bridge credentials, session context and port. No request sent.",
    );

  return { token, sessionId, port };
}

async function request(method: string, path: string, signal?: AbortSignal, body?: string) {
  const { token, sessionId, port } = connection();
  const failure = () =>
    new Error(
      `Webhook API ${method} failed (connection, timeout or cancellation). No retry was made. Check webhookList before retrying a mutation; creation or rotation may have succeeded and its one-time token may be lost.`,
    );
  const response = await fetch(new URL(`http://127.0.0.1:${port}/api/internal/webhooks${path}`), {
    method,
    headers: {
      Accept: "application/json",
      Authorization: `Bearer ${token}`,
      "X-Matato-Pi-Session": sessionId,
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    body,
    signal: AbortSignal.any([AbortSignal.timeout(15_000), ...(signal ? [signal] : [])]),
    redirect: "error",
  }).catch(() => {
    throw failure();
  });
  const text = (
    await response.text().catch(() => {
      throw failure();
    })
  ).replaceAll(token, "[REDACTED]");

  if (!response.ok)
    throw new Error(
      `Webhook API HTTP ${response.status}: ${text.replaceAll(sessionId, "[REDACTED]").slice(0, 16_000)}. No retry was made.`,
    );

  return {
    content: [{ type: "text" as const, text: text || "Webhook deleted." }],
    details: undefined,
  };
}

export const listTool = {
  name: "webhookList",
  label: "List webhooks",
  description:
    "List only the current bot's webhooks, including IDs, instructions, enabled state and event paths. Tokens cannot be retrieved.",
  parameters: listSchema,
  execute: async (_toolCallId, _params, signal?: AbortSignal) => request("GET", "", signal),
} satisfies ToolDefinition<typeof listSchema>;

export const createTool = {
  name: "webhookCreate",
  label: "Create webhook",
  description:
    "Create an enabled-by-default webhook for the authenticated current bot. Returns event_path and a one-time bearer token. The token enters model context and transcripts; do not repeat it in replies or logs. Only create when requested. No automatic retries.",
  parameters: createSchema,
  execute: async (_toolCallId, params, signal?: AbortSignal) =>
    request("POST", "", signal, JSON.stringify({ enabled: true, ...params })),
} satisfies ToolDefinition<typeof createSchema>;

export const updateTool = {
  name: "webhookUpdate",
  label: "Update webhook",
  description:
    "Update only specified fields of the current bot's webhook. Ownership cannot change. List first; preserve unrelated fields.",
  parameters: updateSchema,
  async execute(_toolCallId, params, signal?: AbortSignal) {
    const { id, ...attributes } = params;

    return request("PATCH", `/${encodeURIComponent(id)}`, signal, JSON.stringify(attributes));
  },
} satisfies ToolDefinition<typeof updateSchema>;

export const deleteTool = {
  name: "webhookDelete",
  label: "Delete webhook",
  description:
    "Permanently delete the current bot's webhook only when requested. Revokes ingress; already queued events are not cancelled.",
  parameters: idSchema,
  execute: async (_toolCallId, params, signal?: AbortSignal) =>
    request("DELETE", `/${encodeURIComponent(params.id)}`, signal),
} satisfies ToolDefinition<typeof idSchema>;

export const rotateTool = {
  name: "webhookRotate",
  label: "Rotate webhook token",
  description:
    "Immediately revoke the current bot's old webhook token and return event_path and a one-time replacement. The token enters model context and transcripts. Do not repeat it in replies or logs. Rotate only when requested; never automatically retry.",
  parameters: idSchema,
  execute: async (_toolCallId, params, signal?: AbortSignal) =>
    request("POST", `/${encodeURIComponent(params.id)}/rotate`, signal, "{}"),
} satisfies ToolDefinition<typeof idSchema>;

export default function (pi: Pick<ExtensionAPI, "registerTool">) {
  pi.registerTool(listTool);
  pi.registerTool(createTool);
  pi.registerTool(updateTool);
  pi.registerTool(deleteTool);
  pi.registerTool(rotateTool);
}
