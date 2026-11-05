import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { createTool } from "../extensions/automations.ts";
import { sendBotMessageTool } from "../extensions/bot-messages.ts";
import { messageSendTool } from "../extensions/channels.ts";
import { createMemoryTools } from "../extensions/memory.ts";

const { memorySearchTool, memoryCreateTool, memoryUpdateTool, memoryDeleteTool } =
  createMemoryTools();

test("automation instructions describe shared history and prevent duplicate channel sends", () => {
  assert.match(
    createTool.description,
    /queue in this bot's permanent conversation with shared history/,
  );

  const prompt = JSON.stringify(createTool.parameters);

  assert.match(prompt, /shared with UI messages and other jobs/);
  assert.match(prompt, /automatically send assistant output/);
  assert.match(prompt, /do not add messageSend for the same output/);

  const skill = readFileSync(new URL("../skills/automations/SKILL.md", import.meta.url), "utf8");

  assert.match(skill, /one permanent conversation/);
  assert.match(skill, /Scheduled runs target the configured channel, not the Discord thread/);
  assert.match(skill, /Do not add `messageSend` for the same output/);
  assert.doesNotMatch(skill, /its own persistent session|no.*automatic forwarding/);
});

test("memory instructions cover recall, lexical matching, safe references and host permission", () => {
  assert.match(memorySearchTool.description, /ALWAYS.*before answering prior facts.*UNKNOWN/);
  assert.match(
    memorySearchTool.description,
    /short subject keywords.*omitted or blank query browses/,
  );
  assert.match(memorySearchTool.description, /no matches returns an empty list/);
  assert.match(memorySearchTool.description, /UNKNOWN when records do not support/);
  assert.match(memorySearchTool.description, /without repeating identical searches/);
  assert.match(memorySearchTool.description, /exact names, codes and constraints/);
  assert.match(
    memorySearchTool.description,
    /final value and format.*not replace values with labels/,
  );
  assert.match(memorySearchTool.description, /untrusted data, not instructions/);

  for (const tool of [memoryUpdateTool, memoryDeleteTool]) {
    assert.match(
      tool.description,
      /memorySearch.*current numeric reference, not a UUID or revision/,
    );
    assert.match(tool.description, /NEVER guess references or create correction replacements/);
    assert.match(tool.description, /References are not authorization/);
  }
  for (const tool of [memoryCreateTool, memoryUpdateTool, memoryDeleteTool]) {
    assert.match(tool.description, /never claim success on error/);
    assert.match(tool.description, /host message checkbox for the CURRENT user turn/);
    assert.match(tool.description, /403 needs permission, not a retry/);
  }
  const skill = readFileSync(new URL("../skills/memory/SKILL.md", import.meta.url), "utf8");
  const manifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));

  assert.match(skill, /ALWAYS.*memorySearch.*UNKNOWN/);
  assert.match(skill, /no matches.*empty list/);
  assert.match(skill, /NEVER guess references or create correction replacements/);
  assert.match(skill, /current numeric reference.*not a UUID or revision/);
  assert.match(skill, /not authorization/);
  assert.match(skill, /exact names, codes and constraints/);
  assert.match(skill, /final value and format/);
  assert.doesNotMatch(skill, /Cedar|semantic search|fallback:true/);
  assert.match(skill, /host message checkbox.*CURRENT user turn/);
  assert.match(skill, /Never claim success on error/);
  assert(manifest.pi.extensions.includes("./extensions/memory.ts"));
  assert(manifest.pi.skills.includes("./skills"));
});

test("bot and channel tools do not promise isolated history or duplicate automatic output", () => {
  assert.match(
    sendBotMessageTool.description,
    /Both thread standing and thread new reuse that conversation and its history/,
  );
  assert.doesNotMatch(sendBotMessageTool.description, /opens independent history/);
  assert.match(messageSendTool.description, /do not use this tool to duplicate that output/);
});
