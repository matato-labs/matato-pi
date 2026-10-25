import type { ToolDefinition, ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type, type Static } from "typebox";
import { isIP } from "node:net";

const target = Type.Union([Type.Literal("current"), Type.Literal("standalone")], {
  description:
    "current associates with this process's profile; standalone has no profile. Never guess a profile ID.",
});
const id = Type.Integer({ minimum: 1 });
const idSchema = Type.Object({ id }, { additionalProperties: false });
const listSchema = Type.Object({}, { additionalProperties: false });
const fields = {
  job_name: Type.String({ minLength: 1 }),
  schedule: Type.String({
    minLength: 1,
    description: "Five- or six-field cron in the server's configured time zone.",
  }),
  user_prompt: Type.String({ minLength: 1, description: "Instructions to execute on each run." }),
  enabled: Type.Boolean({ description: "New jobs default to true; disable only when requested." }),
  can_overlap: Type.Boolean(),
  model: Type.Union([Type.String(), Type.Null()]),
  thinking_level: Type.Union([
    Type.Literal("off"),
    Type.Literal("minimal"),
    Type.Literal("low"),
    Type.Literal("medium"),
    Type.Literal("high"),
    Type.Literal("xhigh"),
    Type.Literal("max"),
    Type.Null(),
  ]),
  use_skill: Type.Boolean({
    description: "Standalone only: job_name must match an installed skill.",
  }),
  monitor: Type.Boolean(),
};
const createSchema = Type.Object(
  {
    ...Type.Partial(Type.Object(fields)).properties,
    job_name: fields.job_name,
    schedule: fields.schedule,
    user_prompt: fields.user_prompt,
    target,
  },
  { additionalProperties: false },
);
const updateSchema = Type.Object(
  {
    id,
    ...Type.Partial(Type.Object(fields)).properties,
    target: Type.Optional(target),
  },
  { additionalProperties: false },
);

type Target = Static<typeof target>;

function association(value: Target) {
  if (value === "standalone") return { agent_id: null };
  const raw = process.env.PI_BOT_AGENT_ID;
  if (!raw || !/^[1-9]\d*$/.test(raw) || !Number.isSafeInteger(Number(raw))) {
    throw new Error(
      "No current profile ID is available. Use target standalone only if requested, or run in a pi-bot profile conversation.",
    );
  }
  return { agent_id: Number(raw) };
}

function privateBridgeHost(host: string) {
  return (
    host === "localhost" ||
    host === "[::1]" ||
    (isIP(host) === 4 && /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host)) ||
    /^\[f[cd][0-9a-f]{2}:/.test(host)
  );
}

function bridgeUrl() {
  const base = process.env.PI_BOT_BRIDGE_URL;
  if (!base) throw new Error("PI_BOT_BRIDGE_URL is required; run with Phoenix bridge context.");
  let url: URL;
  try {
    url = new URL(base);
  } catch {
    throw new Error(
      "Invalid PI_BOT_BRIDGE_URL; expected a local/private HTTP(S) URL without userinfo.",
    );
  }
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    !privateBridgeHost(url.hostname)
  ) {
    throw new Error(
      "Invalid PI_BOT_BRIDGE_URL; expected a local/private HTTP(S) URL without userinfo.",
    );
  }
  return url;
}

async function request(method: string, path: string, signal?: AbortSignal, body?: string) {
  const token = process.env.PI_BOT_BRIDGE_TOKEN;
  if (!token?.trim())
    throw new Error("PI_BOT_BRIDGE_TOKEN is required; run with Phoenix bridge context.");
  const url = new URL(`/api/automations${path}`, bridgeUrl());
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
    "List all pi-bot automations, including their IDs and profile associations. Shared private-deployment API, not scoped to this profile.",
  parameters: listSchema,
  execute: async (_toolCallId, _params, signal?: AbortSignal) => request("GET", "", signal),
} satisfies ToolDefinition<typeof listSchema>;

export const getTool = {
  name: "automationGet",
  label: "Get automation",
  description: "Read one pi-bot automation by ID before changing it.",
  parameters: idSchema,
  execute: async (_toolCallId, params, signal?: AbortSignal) =>
    request("GET", `/${params.id}`, signal),
} satisfies ToolDefinition<typeof idSchema>;

export const createTool = {
  name: "automationCreate",
  label: "Create automation",
  description:
    "Create a scheduled pi-bot job, ENABLED by default. Explicitly choose current profile or standalone. Associated runs create NEW conversations, never resume this one.",
  parameters: createSchema,
  async execute(_toolCallId, params, signal?: AbortSignal) {
    const { target, ...attributes } = params;
    return request(
      "POST",
      "",
      signal,
      JSON.stringify({ enabled: true, ...attributes, ...association(target) }),
    );
  },
} satisfies ToolDefinition<typeof createSchema>;

export const updateTool = {
  name: "automationUpdate",
  label: "Update automation",
  description:
    "Update only specified fields of one job. Omitted fields, including enabled and association, stay unchanged. target changes association only when requested.",
  parameters: updateSchema,
  async execute(_toolCallId, params, signal?: AbortSignal) {
    const { id, target, ...attributes } = params;
    return request(
      "PATCH",
      `/${id}`,
      signal,
      JSON.stringify({ ...attributes, ...(target ? association(target) : {}) }),
    );
  },
} satisfies ToolDefinition<typeof updateSchema>;

export const deleteTool = {
  name: "automationDelete",
  label: "Delete automation",
  description:
    "Permanently delete one pi-bot automation by ID, only when requested. Does not cancel an already running job.",
  parameters: idSchema,
  execute: async (_toolCallId, params, signal?: AbortSignal) =>
    request("DELETE", `/${params.id}`, signal),
} satisfies ToolDefinition<typeof idSchema>;

export default function (pi: ExtensionAPI) {
  pi.registerTool(listTool);
  pi.registerTool(getTool);
  pi.registerTool(createTool);
  pi.registerTool(updateTool);
  pi.registerTool(deleteTool);
}
