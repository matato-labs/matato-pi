import type { ExtensionAPI, ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { Value } from "typebox/value";

const segmenter = new Intl.Segmenter("en", { granularity: "grapheme" });
const schema = Type.Object(
  {
    key: Type.String({
      minLength: 1,
      description: "Exact secret name, from 1 to 255 characters. Spaces and Unicode are preserved.",
    }),
  },
  { additionalProperties: false },
);

const prepareArguments: NonNullable<ToolDefinition<typeof schema>["prepareArguments"]> = (args) => {
  // Pi otherwise coerces null and booleans to valid secret names before execution.
  if (!Value.Check(schema, args) || [...segmenter.segment(args.key)].length > 255)
    throw new Error("Invalid secret key. No request sent.");

  return args;
};

function connection() {
  const sessionId = process.env.MATATO_PI_SESSION_ID;
  const token = process.env.MATATO_PI_BRIDGE_TOKEN;
  const port = process.env.PORT ?? "4000";
  const headerValue = /^[!-~]+(?![\s\S])/;

  if (
    !sessionId ||
    !headerValue.test(sessionId) ||
    !token ||
    !headerValue.test(token) ||
    !/^[0-9]+(?![\s\S])/.test(port) ||
    Number(port) < 1 ||
    Number(port) > 65535
  ) {
    throw new Error(
      "Secrets require valid host bridge credentials, session context and port. No request sent.",
    );
  }

  return { sessionId, token, url: new URL(`http://127.0.0.1:${port}/api/internal/secrets/get`) };
}

export const getSecretTool = {
  name: "getSecret",
  label: "Get secret",
  description:
    "Read one native-store secret by exact key. The full plaintext value enters model context and may persist in transcripts. Do not repeat the value in user replies. No secret listing is available.",
  parameters: schema,
  prepareArguments,
  async execute(_toolCallId, params, signal?: AbortSignal) {
    const { key } = prepareArguments(params);
    const { sessionId, token, url } = connection();

    try {
      signal?.throwIfAborted();
      const response = await fetch(url, {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
          "X-Matato-Pi-Session": sessionId,
        },
        body: JSON.stringify({ key }),
        redirect: "error",
        signal: AbortSignal.any([AbortSignal.timeout(15_000), ...(signal ? [signal] : [])]),
      });

      if (!response.ok) {
        await response.body?.cancel();
        throw new Error("Secret API request failed.");
      }

      const data = (await response.json()) as { key?: string; value?: string } | null;

      if (data?.key !== key || typeof data?.value !== "string")
        throw new Error("Invalid secret response.");

      // Return the whole value only in content; truncation would corrupt valid secret values.
      return {
        content: [{ type: "text" as const, text: JSON.stringify({ key, value: data.value }) }],
        details: undefined,
      };
    } catch {
      throw new Error("Secret API request failed. No retry was made.");
    }
  },
} satisfies ToolDefinition<typeof schema>;

export default function (pi: Pick<ExtensionAPI, "registerTool">) {
  pi.registerTool(getSecretTool);
}
