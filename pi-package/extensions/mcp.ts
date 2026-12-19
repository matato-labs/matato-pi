import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { randomUUID } from "node:crypto";

/** Register only in this Pi process. Never write session credentials to the workspace. */
export default function register(pi: Pick<ExtensionAPI, "registerMcpServer">) {
  const {
    PORT: port = "",
    MATATO_PI_BRIDGE_TOKEN: token,
    MATATO_PI_SESSION_ID: session,
  } = process.env;
  if (
    !token ||
    !session ||
    !/^[A-Za-z0-9_-]+$/.test(token) ||
    !/^[A-Za-z0-9_-]+$/.test(session) ||
    !/^\d{1,5}$/.test(port) ||
    Number(port) < 1 ||
    Number(port) > 65535
  )
    throw new Error("Matato MCP requires a valid worker session, credential and port.");

  pi.registerMcpServer("matato", {
    url: `http://127.0.0.1:${port}/api/internal/mcp`,
    headers: {
      Authorization: `Bearer ${token}`,
      "X-Matato-Pi-Session": session,
      // A reloaded client can reuse numeric JSON-RPC IDs.
      "X-Matato-Pi-Client": randomUUID(),
    },
    exposure: "direct",
    timeout: 90,
    description:
      "Manage Matato bots, conversations, automations, webhooks, channels, memory, PDFs and the session browser.",
  });
}
