import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

import { randomUUID } from "node:crypto";
import { mkdir, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { isAbsolute, join, dirname } from "node:path";

export function browserConfig(environment: NodeJS.ProcessEnv, outputDirectory: string) {
  const executable = environment.MATATO_PI_BROWSER_EXECUTABLE;
  if (executable !== undefined && (!executable.trim() || !isAbsolute(executable))) {
    throw new Error("MATATO_PI_BROWSER_EXECUTABLE must be an absolute browser executable path");
  }

  // Ignore ambient MCP settings: this integration only owns isolated, headed browsers.
  const env = Object.fromEntries(
    Object.keys(environment)
      .filter((key) => key.startsWith("PLAYWRIGHT_MCP_"))
      .map((key) => [key, ""]),
  );
  const require = createRequire(import.meta.url);
  return {
    command: "node",
    args: [
      join(dirname(require.resolve("@playwright/mcp/package.json")), "cli.js"),
      "--user-data-dir",
      join(outputDirectory, "profile"),
      "--sandbox",
      "--no-webmcp",
      "--output-dir",
      join(outputDirectory, "artifacts"),
      "--output-max-size",
      "52428800",
      ...(executable ? ["--executable-path", executable] : []),
    ],
    env: { ...env, PLAYWRIGHT_MCP_HEADLESS: "false" },
    exposure: "deferred" as const,
    timeout: 90,
    description:
      "Control a visible, dedicated browser on the Matato Pi host: navigate search engines and websites, inspect snapshots, click, fill forms, press keys, and test turn-based apps. Not the remote user's browser. Sign-ins last only for this worker. Inspect before acting; do not retry mutations after cancellation. Screenshots are not displayed in the Matato Pi transcript.",
  };
}

export default function browser(pi: ExtensionAPI) {
  const owner = process.env.MATATO_PI_PROCESS_OWNER_ID ?? randomUUID();
  const outputDirectory = join(tmpdir(), `matato-pi-browser-${owner}-${randomUUID()}`);
  pi.registerMcpServer("matato-pi-browser", browserConfig(process.env, outputDirectory));
  pi.on("session_start", async () => {
    await mkdir(outputDirectory, { recursive: true, mode: 0o700 });
  });
  pi.on("session_shutdown", async () => {
    // The host also removes these files after process exit; Chromium can write during shutdown.
    await rm(outputDirectory, { recursive: true, force: true });
  });
}
