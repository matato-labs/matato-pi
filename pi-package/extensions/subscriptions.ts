import type { ExtensionAPI, ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { Value } from "typebox/value";

const json = Type.Cyclic(
  {
    value: Type.Union([
      Type.Null(),
      Type.Boolean(),
      Type.Number(),
      Type.String(),
      Type.Array(Type.Ref("value")),
      Type.Record(Type.String(), Type.Ref("value")),
    ]),
  },
  "value",
);
const id = Type.String({
  pattern: "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$",
});
const fields = {
  scriptPath: Type.String({
    minLength: 1,
    description:
      "Path to a trusted local, self-contained .mjs executable. Use only builtin Node modules; no relative or npm imports.",
  }),
  config: json,
  enabled: Type.Boolean(),
};
const listSchema = Type.Object({}, { additionalProperties: false });
const idSchema = Type.Object({ id }, { additionalProperties: false });
const createSchema = Type.Object(
  { ...fields, enabled: Type.Optional(fields.enabled) },
  { additionalProperties: false },
);
const updateSchema = Type.Object(
  { id, ...Type.Partial(Type.Object(fields)).properties },
  { additionalProperties: false },
);
const guidance =
  " Export async run({signal, checkpoint, config, emit}). Stay alive until signal aborts. checkpoint is string|null. Await emit({id, text, checkpoint?}) in source order; it resolves after durable acceptance, not bot completion. Stable IDs use ASCII letters, digits, ._:- (max 200). Text max 16 KiB; checkpoint max 4 KiB; config max 16 KiB; escaped IPC frame max 32 KiB. EOF marks the adapter failed. Subscriptions belong only to the current bot. Scripts are trusted local executables, not sandboxed. Use self-contained .mjs files with builtin Node modules only; no relative or npm imports. V1 has no secrets or credential references; config is not for secrets. Events enter the bot conversation only when no route exists. Channel notification is best effort on the original pinned route, not guaranteed.";

function connection() {
  const token = process.env.MATATO_PI_BRIDGE_TOKEN;
  const sessionId = process.env.MATATO_PI_SESSION_ID;
  const port = process.env.PORT ?? "4000";
  const header = /^[!-~]+(?![\s\S])/;

  const credentialsValid = [token, sessionId].every((value) => value && header.test(value));
  const portValid = /^\d+$/.test(port) && Number(port) >= 1 && Number(port) <= 65535;

  if (!credentialsValid || !portValid || !token || !sessionId)
    throw new Error(
      "Subscriptions require valid host bridge credentials, session context and port. No request sent.",
    );

  return { token, sessionId, port };
}

async function request(method: string, path: string, signal?: AbortSignal, body?: string) {
  const { token, sessionId, port } = connection();
  const url = new URL(`http://127.0.0.1:${port}/api/internal/subscriptions${path}`);

  try {
    signal?.throwIfAborted();
    const response = await fetch(url, {
      method,
      headers: {
        Accept: "application/json",
        Authorization: `Bearer ${token}`,
        "X-Matato-Pi-Session": sessionId,
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      body,
      redirect: "error",
      signal: AbortSignal.any([AbortSignal.timeout(15_000), ...(signal ? [signal] : [])]),
    });
    const text = (await response.text())
      .replaceAll(token, "[REDACTED]")
      .replaceAll(sessionId, "[REDACTED]");

    if (!response.ok)
      throw new Error(`Subscription API HTTP ${response.status}: ${text.slice(0, 16000)}`);

    return {
      content: [{ type: "text" as const, text: text || "Subscription deleted." }],
      details: undefined,
    };
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("Subscription API HTTP ")) throw error;

    throw new Error(
      "Subscription API request failed. No retry was made; check state before retrying mutations.",
    );
  }
}

export const listTool = {
  name: "subscriptionList",
  label: "List subscriptions",
  description: "List the current bot's subscriptions." + guidance,
  parameters: listSchema,
  prepareArguments: (args) => {
    if (!Value.Check(listSchema, args))
      throw new Error("Invalid subscription arguments. No request sent.");
    return args;
  },
  execute: async (_toolCallId, params, signal?: AbortSignal) => {
    listTool.prepareArguments(params);
    return request("GET", "", signal);
  },
} satisfies ToolDefinition<typeof listSchema>;

export const getTool = {
  name: "subscriptionGet",
  label: "Get subscription",
  description: "Get one subscription owned by the current bot." + guidance,
  parameters: idSchema,
  prepareArguments: (args) => {
    if (!Value.Check(idSchema, args))
      throw new Error("Invalid subscription arguments. No request sent.");
    return args;
  },
  execute: async (_toolCallId, params, signal?: AbortSignal) => {
    getTool.prepareArguments(params);
    return request("GET", `/${params.id}`, signal);
  },
} satisfies ToolDefinition<typeof idSchema>;

export const createTool = {
  name: "subscriptionCreate",
  label: "Create subscription",
  description: "Create a subscription for the current bot; enabled defaults to true." + guidance,
  parameters: createSchema,
  prepareArguments: (args) => {
    if (!Value.Check(createSchema, args))
      throw new Error("Invalid subscription arguments. No request sent.");
    return args;
  },
  execute: async (_toolCallId, params, signal?: AbortSignal) => {
    createTool.prepareArguments(params);
    return request("POST", "", signal, JSON.stringify(params));
  },
} satisfies ToolDefinition<typeof createSchema>;

export const updateTool = {
  name: "subscriptionUpdate",
  label: "Update subscription",
  description:
    "Update a subscription owned by the current bot. Set enabled true/false to enable/disable. Send an empty update (id only) to reload its script." +
    guidance,
  parameters: updateSchema,
  prepareArguments: (args) => {
    if (!Value.Check(updateSchema, args))
      throw new Error("Invalid subscription arguments. No request sent.");
    return args;
  },
  execute: async (_toolCallId, params, signal?: AbortSignal) => {
    updateTool.prepareArguments(params);
    const { id, ...body } = params;
    return request("PATCH", `/${id}`, signal, JSON.stringify(body));
  },
} satisfies ToolDefinition<typeof updateSchema>;

export const deleteTool = {
  name: "subscriptionDelete",
  label: "Delete subscription",
  description: "Stop and delete a subscription owned by the current bot." + guidance,
  parameters: idSchema,
  prepareArguments: getTool.prepareArguments,
  execute: async (_toolCallId, params, signal?: AbortSignal) => {
    deleteTool.prepareArguments(params);
    return request("DELETE", `/${params.id}`, signal);
  },
} satisfies ToolDefinition<typeof idSchema>;

export default function (pi: Pick<ExtensionAPI, "registerTool">) {
  pi.registerTool(listTool);
  pi.registerTool(getTool);
  pi.registerTool(createTool);
  pi.registerTool(updateTool);
  pi.registerTool(deleteTool);
}
