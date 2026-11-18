import type { ExtensionAPI, McpServerConfig } from "@earendil-works/pi-coding-agent";

// The SDK HTTP config cannot disable redirects. Keep credentials in this redirect-denying relay.
const brokerRelay = String.raw`
import { createInterface } from "node:readline";

const url = new URL("/api/internal/browser/mcp", process.env.WEB_APP_URL);
const token = process.env.MATATO_PI_BRIDGE_TOKEN;
const session = process.env.MATATO_PI_SESSION_ID;
const lines = createInterface({ input: process.stdin });
let protocolVersion;

async function forward(line) {
  let message;
  try {
    message = JSON.parse(line);
    const response = await fetch(url, {
      method: "POST",
      headers: {
        Accept: "application/json, text/event-stream",
        "Content-Type": "application/json",
        Authorization: "Bearer " + token,
        "X-Matato-Pi-Session": session,
        ...(protocolVersion ? { "MCP-Protocol-Version": protocolVersion } : {}),
      },
      body: line,
      redirect: "error",
      signal: AbortSignal.timeout(90_000),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error("Broker request failed");
    }
    if (message.id === undefined) {
      await response.body?.cancel();
      return;
    }
    const reply = await response.json();
    if (reply.jsonrpc !== "2.0" || reply.id !== message.id) throw new Error("Invalid broker reply");
    if (message.method === "initialize") protocolVersion = reply.result?.protocolVersion;
    process.stdout.write(JSON.stringify(reply).replaceAll(token, "[redacted]").replaceAll(session, "[redacted]") + "\n");
  } catch {
    if (message?.id !== undefined) process.stdout.write(JSON.stringify({
      jsonrpc: "2.0", id: message.id,
      error: { code: -32603, message: "Browser broker request failed. Delivery may be uncertain; no retry was made." },
    }) + "\n");
  }
}

lines.on("line", (line) => { void forward(line); });
lines.on("close", () => process.exit(0));
`;

function matchesBrowserIntegrationFormat(base: string, token: string, session: string): boolean {
  return (
    /^http:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::[0-9]+)?\/?(?![\s\S])/.test(base) &&
    /^[A-Za-z0-9_-]{1,512}(?![\s\S])/.test(token) &&
    /^[A-Za-z0-9_-]{1,200}(?![\s\S])/.test(session)
  );
}

export function browserConfig(environment: NodeJS.ProcessEnv): McpServerConfig | undefined {
  const {
    WEB_APP_URL: base,
    MATATO_PI_BRIDGE_TOKEN: token,
    MATATO_PI_SESSION_ID: session,
  } = environment;

  if ([base, token, session].every((value) => value === undefined)) return;

  if (!base || !token || !session || !matchesBrowserIntegrationFormat(base, token, session)) {
    throw new Error(
      "Browser requires a loopback host URL and valid bridge credentials and session.",
    );
  }

  const url = new URL(base);

  if (url.port && Number(url.port) < 1) throw new Error("Browser requires a valid host port.");

  return {
    command: "node",
    args: ["--input-type=module", "-e", brokerRelay],
    env: { WEB_APP_URL: url.origin, MATATO_PI_BRIDGE_TOKEN: token, MATATO_PI_SESSION_ID: session },
    exposure: "deferred",
    timeout: 90,
    description:
      "Control this session's backend-owned headless browser in an ephemeral sandboxed profile. Agent reads, screenshots and actions pause during human control. Inspect before acting; never retry uncertain mutations. Sign-ins end with the browser session. Native authentication and some login flows are unsupported.",
  };
}

export default function browser(pi: ExtensionAPI) {
  const config = browserConfig(process.env);

  if (config) pi.registerMcpServer("matato-pi-browser", config);
}
