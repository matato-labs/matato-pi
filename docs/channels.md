# Discord conversations

Discord Gateway requires the Message Content intent. Grant View Channel, Send Messages, Read Message History, Create Public Threads, and Send Messages in Threads. Attachments and reactions need their corresponding permissions. Channel and thread overrides can deny access. Do not grant Administrator to make an action work.

An allowed sender mentions the connected bot in a guild text channel to start a conversation. The host creates a public thread from that message before running the initial turn. Each parent-channel mention starts a separate session. Allowed senders share the thread's session and can continue without another mention. Authorization uses `allowed_sender_ids` only; no destination allowlist is required.

A mention in an existing thread binds that thread without creating a nested thread. Discord supplies the verified parent and guild; the host ignores a payload `thread_id`. DMs and Telegram retain their per-sender routes. Attachment references and processing reactions retain the triggering message's channel.

Optional model-callable native actions remain disabled. Internal conversation creation uses a durable `conversation` delivery and does not enable those actions. Creation failure or uncertainty blocks the turn. The host never sends a fallback reply to the parent channel. Inspect the delivery for permission errors. Channel discovery errors reject ingress; retry the original event after correcting access.

A Discord thread created from a message has that message's ID. After an interrupted create, recovery looks up that exact thread and verifies its guild, parent, and type before continuing. It creates a thread only when that ID is absent. This reconciliation does not replay ordinary uncertain sends. Reset, disconnect, and credential rotation still invalidate stale authority.
