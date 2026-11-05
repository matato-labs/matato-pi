import { realpathSync } from "node:fs";
import { resolve } from "node:path";

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export default function (pi: ExtensionAPI) {
  pi.on("tool_call", (event, ctx) => {
    if (event.toolName === "read" && typeof event.input.path === "string") {
      const expected = process.env.MEMORY_SMOKE_FIXTURE;
      if (expected && realpathSync(resolve(ctx.cwd, event.input.path)) === expected) return;
    }

    return { block: true, reason: "This smoke check can read only its synthetic fixture." };
  });
}
