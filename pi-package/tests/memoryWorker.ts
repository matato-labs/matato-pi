import { spawnSync } from "node:child_process";
import { open } from "node:fs/promises";
import { join } from "node:path";

import type { Static } from "typebox";

import { memoryMutateTool } from "../extensions/memory.ts";

if (process.argv.includes("--hold-lock")) {
  const lock = await open(join(process.env.MATATO_PI_MEMORY_DIR!, ".memory.lock"), "a", 0o600);
  const result = spawnSync("flock", ["-x", "3"], {
    stdio: ["ignore", "ignore", "inherit", lock.fd],
  });

  if (result.status !== 0) throw new Error("Test lock failed");
  process.send!({ ready: true });
  process.once("message", () => {
    void lock.close().then(() => process.disconnect());
  });
} else {
  process.once("message", async (params: Static<typeof memoryMutateTool.parameters>) => {
    try {
      const controller = new AbortController();
      const timeout = process.argv.includes("--cancel-wait")
        ? setTimeout(() => controller.abort(), 100)
        : undefined;

      if (process.argv.includes("--no-flock")) process.env.PATH = "";
      try {
        await memoryMutateTool.execute("test", params, controller.signal);
      } finally {
        clearTimeout(timeout);
      }
      process.send!({ ok: true }, () => process.disconnect());
    } catch (error) {
      process.send!(
        { ok: false, error: error instanceof Error ? error.message : "Mutation failed" },
        () => process.disconnect(),
      );
    }
  });
  process.send!({ ready: true });
}
