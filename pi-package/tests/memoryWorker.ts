import type { JsonObject } from "@earendil-works/pi-ai";

import { callTool, loadTools, resultText } from "./toolFixture.ts";

const root = process.env.MATATO_PI_MEMORY_DIR!;
const tools = await loadTools(root, ["memory"]);
const controller = new AbortController();

type Command = { type: "mutate"; params: JsonObject } | { type: "cancel" };

process.on("message", async (command: Command) => {
  if (command.type === "cancel") {
    controller.abort();
    return;
  }

  try {
    const outcome = await callTool(tools, "memoryMutate", command.params, {
      signal: controller.signal,
    });

    process.send!({ ok: !outcome.isError, text: resultText(outcome, outcome.isError) }, () =>
      process.disconnect!(),
    );
  } catch (error) {
    process.send!(
      { ok: false, text: error instanceof Error ? error.message : "Worker failed" },
      () => process.disconnect!(),
    );
  }
});
process.send!("ready");
