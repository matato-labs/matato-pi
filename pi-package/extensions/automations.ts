import type { ToolDefinition, ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

const id = Type.Integer({ minimum: 1 });
const idSchema = Type.Object({ id }, { additionalProperties: false });
const listSchema = Type.Object({}, { additionalProperties: false });
const fields = {
  job_name: Type.String({ minLength: 1 }),
  schedule: Type.String({
    minLength: 1,
    description: "Five- or six-field cron in the server's configured time zone.",
  }),
  user_prompt: Type.String({
    minLength: 1,
    description:
      "Instructions for each fresh independent run. Runs do not inherit UI messages or previous run history. Successful results enter the bot's standing conversation through a durable turn. Channel bots automatically send the standing conversation's assistant response to their configured target; do not add messageSend for the same output.",
  }),
  enabled: Type.Boolean({ description: "New jobs default to true; disable only when requested." }),
  can_overlap: Type.Boolean(),
};
const createSchema = Type.Object(
  {
    ...Type.Partial(Type.Object(fields)).properties,
    job_name: fields.job_name,
    schedule: fields.schedule,
    user_prompt: fields.user_prompt,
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

function association() {
  const raw = process.env.MATATO_PI_AGENT_ID;

  if (!raw || !/^[1-9]\d*$/.test(raw) || !Number.isSafeInteger(Number(raw))) {
    throw new Error(
      "A valid MATATO_PI_AGENT_ID is required; run in a matato-pi agent conversation.",
    );
  }

  return { agent_id: Number(raw) };
}

async function request(method: string, path: string, signal?: AbortSignal, body?: string) {
  const token = process.env.MATATO_PI_BRIDGE_TOKEN;

  if (!token?.trim())
    throw new Error("MATATO_PI_BRIDGE_TOKEN is required; run with Matato Pi bridge context.");

  const url = new URL(`/api/automations${path}`, "http://localhost");

  url.port = process.env.PORT || "4000";

  const failure = () =>
    new Error(
      `Automation API ${method} failed (connection, timeout or cancellation). Mutations are not retried; check the job before retrying.`,
    );
  const response = await fetch(url, {
    method,
    headers: {
      Accept: "application/json",
      Authorization: `Bearer ${token}`,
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
    throw new Error(`Automation API HTTP ${response.status}: ${text.slice(0, 16_000)}`);

  return {
    content: [{ type: "text" as const, text: text || "Automation deleted." }],
    details: undefined,
  };
}

export const listTool = {
  name: "automationList",
  label: "List automations",
  description:
    "List all matato-pi automations, including IDs and agent associations. Only change jobs requested by the user.",
  parameters: listSchema,
  execute: async (_toolCallId, _params, signal?: AbortSignal) => request("GET", "", signal),
} satisfies ToolDefinition<typeof listSchema>;

export const getTool = {
  name: "automationGet",
  label: "Get automation",
  description: "Read one matato-pi automation by ID before changing it.",
  parameters: idSchema,
  execute: async (_toolCallId, params, signal?: AbortSignal) =>
    request("GET", `/${params.id}`, signal),
} satisfies ToolDefinition<typeof idSchema>;

export const createTool = {
  name: "automationCreate",
  label: "Create automation",
  description:
    "Create a scheduled matato-pi job for the current agent, ENABLED by default. Requires agent context. Each run uses a fresh independent session. Successful results enter this bot's standing conversation through a durable turn. Channel bots automatically deliver the standing conversation's assistant response to their configured target; agent configuration controls execution.",
  parameters: createSchema,
  async execute(_toolCallId, params, signal?: AbortSignal) {
    return request(
      "POST",
      "",
      signal,
      JSON.stringify({ enabled: true, ...params, ...association() }),
    );
  },
} satisfies ToolDefinition<typeof createSchema>;

export const updateTool = {
  name: "automationUpdate",
  label: "Update automation",
  description:
    "Update only specified fields of one job. Omitted fields, including enabled, stay unchanged. The agent association cannot be changed.",
  parameters: updateSchema,
  async execute(_toolCallId, params, signal?: AbortSignal) {
    const { id, ...attributes } = params;

    return request("PATCH", `/${id}`, signal, JSON.stringify(attributes));
  },
} satisfies ToolDefinition<typeof updateSchema>;

export const deleteTool = {
  name: "automationDelete",
  label: "Delete automation",
  description:
    "Permanently delete one matato-pi automation by ID, only when requested. Does not cancel an already running job.",
  parameters: idSchema,
  execute: async (_toolCallId, params, signal?: AbortSignal) =>
    request("DELETE", `/${params.id}`, signal),
} satisfies ToolDefinition<typeof idSchema>;

/**
 * Registers the host automation tools with Pi.
 * @param pi - Extension API supplied by the Pi runtime.
 * @returns Nothing.
 */
export default function (pi: ExtensionAPI) {
  pi.registerTool(listTool);
  pi.registerTool(getTool);
  pi.registerTool(createTool);
  pi.registerTool(updateTool);
  pi.registerTool(deleteTool);
}
