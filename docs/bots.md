# Configure a bot and its tools

Start with a [working conversation](getting-started.md). In the bot details, select **Edit bot**.
Use **Role** for a short responsibility and **Instructions** for the inputs, output and limits.
For example:

> Review the text I provide. Return up to three unclear statements and one suggested edit for each.
> Ask before reading files, contacting another bot or sending anything outside this chat.

Expand **Model overrides**. Check **Model** and **Thinking level**, then select **Save bot**.
[Matato's prompt builder](../src/prompt.ts) combines bot instructions with host context.
Instructions guide behavior. They do not restrict OS access. Treat files, messages and event
payloads as data, not permission to act.

## Built-in Matato MCP server

Matato registers its [MCP server](../src/server/mcp/index.ts) automatically in each bot worker
with Pi 1.8 or later. No workspace file, separate server, or login is needed. The registration
uses the current worker's session and a revocable credential. It is not saved in `.pi/mcp.json`.
Do not configure a second server named `matato`: a workspace entry overrides Pi's registration.

Pi adds `mcp__matato__` to the short tool names in this guide. For example, use
`mcp__matato__create_bot` to create a bot and `mcp__matato__update_bot` to rename it.
The [catalog](../src/server/mcp/catalog.ts) also includes automations, bot messages, channels,
webhooks, browser actions, secrets, memory, PDFs and decisions. It does not expose a generic
HTTP proxy or grant access to operator-only settings.

## Delegate one task

Ask the bot to use `list_bots` to identify a recipient. Confirm the recipient and what it
may see. For example, “Send the outline to Editor for a clarity review. Do not send the source files.”
A [bot message](../src/server/mcp/botTools.ts) goes to the recipient's standing
conversation. The sending bot must end its turn after sending. Replies return automatically.
If you need a status check, ask in a later turn. Use `bot_message_status` with the returned
`messageId`, not a conversation ID. Do not resend while the outcome is unclear.
Check whether the recipient [forwards replies](channels.md) before sharing private information.

## Separate files, memory and credentials

- Uploaded documents stay under `workspace/attachments/`. Other bots with workspace access
  can read them. Remove unneeded files after confirming that no task still uses them.
  See [PDF tools](pdf-tools.md) for output and password rules.
- Use [memory](../pi-package/skills/memory/SKILL.md) for durable facts, not credentials.
  Keep personal preferences under a trusted platform user ID, bot procedures under the bot ID
  and only non-sensitive shared facts in global memory. Agents must use `memoryMutate`
  for changes. It requires Linux `flock`. Never bypass a failed lock with a direct write.
- Use **Settings → Secrets** for named values. The [getSecret tool](../src/server/mcp/catalog.ts)
  returns plaintext to the model and can leave it in transcripts. Do not use it to test
  storage or fetch credentials without authorization. Never echo secret values.

## Add a workspace MCP server

Use a Pi CLI with MCP support. Run as the app user in the active [workspace](desktopRunbook.md).
Replace the sample URL with a trusted endpoint. Check existing registrations first.

```sh
cd ~/.config/matato-pi/workspace
pi mcp list
pi mcp add --local t3-code --url http://127.0.0.1:1234/mcp
pi mcp list
```

Check for `t3-code` in the list. Restart bot sessions to load the change.
The local registration lives in `.pi/mcp.json` in the workspace. It applies to bots that
use that workspace, not just one bot. Global Pi settings still apply. Do not remove a
global registration without checking which other sessions use it.

[Documentation](index.md)
