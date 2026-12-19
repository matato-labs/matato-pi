# Connect Telegram or Discord

Use **Settings → Channels** on the intended machine. You need an unlocked OS credential
store, a provider bot token and the numeric IDs of authorized senders.
Use a private test destination. Channel replies can reach people outside Matato Pi.

## Prepare the provider

For Telegram, create a bot with **@BotFather** and obtain its token.
After connecting, open the bot in Telegram and send the first message.
A Telegram bot cannot initiate a private conversation.

For Discord, create an application in the Discord Developer Portal. Open **Bot**, copy
the token and enable **Message Content Intent**. Invite the bot to your server.
Allow it to view the intended channels, read message history, send messages and add reactions.
Enable Developer Mode to copy your user ID.

## Connect and verify

1. Select the provider. Enter the **Bot token** in the form, not in chat.
2. Enter authorized user IDs in **Allow list**, one per line. Do not use display names.
3. Select **Save and connect**. This creates a workspace bot or keeps an existing association.
   Select **Refresh status** to check the connection.
4. From an allowed account, send “Reply with ready.” Check both the workspace conversation
   and the intended provider destination. Expect one reply, not two.

Use **Disconnect** to stop the connection. When updating a saved integration, leave
the token blank to retain it. See the [channel form](../src/ui/screens/channels.tsx).

## Avoid duplicate sends

Channel bots automatically forward assistant output from their standing conversation.
This includes replies after [automation results and webhook events](automations.md).
Scheduled replies go to the configured target, not the Discord thread that requested the job.
Do not add an explicit send for the same reply.

For an authorized explicit send, use [channel tools](../src/server/mcp/channelTools.ts)
to discover destinations with `messageDestinations` or `channelStatus`.
Confirm the connection, channel and optional guild or thread. Never guess IDs.
A `messageSend` receipt means the server accepted the request. Check `messageStatus`
with its ID before considering another send. A fresh call can duplicate delivery.

[Documentation](index.md)
