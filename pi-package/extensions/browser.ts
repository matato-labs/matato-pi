import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type, type TObject } from "typebox";
import { Value } from "typebox/value";

const resultSchema = Type.Object({
  isError: Type.Optional(Type.Literal(false)),
  content: Type.Array(
    Type.Union([
      Type.Object({ type: Type.Literal("text"), text: Type.String() }),
      Type.Object({
        type: Type.Literal("image"),
        data: Type.String(),
        mimeType: Type.Literal("image/jpeg"),
      }),
    ]),
  ),
});

function connection() {
  const {
    MATATO_PI_BRIDGE_TOKEN: token = "",
    MATATO_PI_SESSION_ID: session = "",
    PORT: port = "",
  } = process.env;

  if (
    !/^[A-Za-z0-9_-]{1,512}(?![\s\S])/.test(token) ||
    !/^[A-Za-z0-9_-]{1,200}(?![\s\S])/.test(session) ||
    !/^[0-9]{1,5}(?![\s\S])/.test(port) ||
    Number(port) < 1 ||
    Number(port) > 65535
  ) {
    throw new Error("Browser requires valid host bridge credentials, session context and port.");
  }

  return { token, session, url: `http://127.0.0.1:${port}/api/internal/browser/tools` };
}

async function call(name: string, args: object, signal?: AbortSignal) {
  const { token, session, url } = connection();

  try {
    const response = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer " + token,
        "X-Matato-Pi-Session": session,
      },
      body: JSON.stringify({ name, arguments: args }),
      redirect: "error",
      signal: AbortSignal.any([AbortSignal.timeout(90_000), ...(signal ? [signal] : [])]),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error();
    }
    const result = await response.json();
    if (!Value.Check(resultSchema, result)) throw new Error();

    return {
      content: result.content.map((item) =>
        item.type === "text"
          ? {
              type: item.type,
              text: item.text.replaceAll(token, "[redacted]").replaceAll(session, "[redacted]"),
            }
          : { type: item.type, data: item.data, mimeType: item.mimeType },
      ),
      details: undefined,
    };
  } catch {
    throw new Error("Browser unavailable. Delivery may be uncertain; no retry was made.");
  }
}

export default function browser(pi: ExtensionAPI) {
  if (!process.env.MATATO_PI_BRIDGE_TOKEN || !process.env.MATATO_PI_SESSION_ID) return;

  const register = (name: string, label: string, description: string, parameters: TObject) =>
    pi.registerTool({
      name: `browser_${name}`,
      label,
      description: `${description} Use the session browser. Never retry uncertain actions.`,
      parameters,
      execute: (_id, args, signal) => call(`browser_${name}`, args, signal),
    });

  const object = (fields: Parameters<typeof Type.Object>[0]) =>
    Type.Object(fields, { additionalProperties: false });
  const target = Type.String({ description: "Ref from the latest snapshot, not a selector." });

  register(
    "navigate",
    "Open page",
    "Navigate to an HTTP(S) URL or about:blank.",
    object({ url: Type.String() }),
  );
  register(
    "snapshot",
    "Read page",
    "Read the current accessibility snapshot before acting.",
    object({}),
  );
  register(
    "take_screenshot",
    "Capture browser",
    "Capture the current viewport. No file is saved.",
    object({}),
  );
  register("click", "Click element", "Click a snapshot ref.", object({ target }));
  register(
    "type",
    "Fill field",
    "Fill an editable snapshot ref. Optionally submit with Enter.",
    object({ target, text: Type.String(), submit: Type.Optional(Type.Boolean()) }),
  );
  register(
    "press_key",
    "Press browser key",
    "Press and release one supported key.",
    object({
      key: Type.Enum([
        "Enter",
        "Tab",
        "Escape",
        "Backspace",
        "Delete",
        "ArrowLeft",
        "ArrowRight",
        "ArrowUp",
        "ArrowDown",
        "Home",
        "End",
        "PageUp",
        "PageDown",
        "Space",
      ]),
    }),
  );
  register(
    "tabs",
    "Browser tabs",
    "List shared tabs, open and select a blank tab, or select or close a tab by index. Use browser_navigate after opening a new tab.",
    object({
      action: Type.Enum(["list", "new", "select", "close"]),
      index: Type.Optional(Type.Integer({ minimum: 0, maximum: 255 })),
    }),
  );
}
