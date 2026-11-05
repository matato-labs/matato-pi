# Bot memory

## Scope

Memory stores durable facts in the application's SQLite database. It does not require a vector service, embedding model, or external storage provider. Startup applies an incremental migration without replacing existing data.

A bot can search its private memory and global memory together. It cannot retrieve another bot's private memory through the memory tools. Private is the default for new records.

Memory tool results go to the bot's configured chat model. Use a local chat provider if inference must stay local. The acceptance experiments use local models and synthetic data only.

## Use memory

Ask a bot to remember a fact, preference, decision, or reusable lesson. For example:

```text
Remember privately that I prefer short weekly reports.
```

To share a fact, enable **Allow global memory changes for this message** before sending the request. This grants permission for that message only. The control resets on a send attempt and does not return with a restored draft. Natural text alone cannot grant global-write permission.

```text
Share in global memory that weekly reports are due on Friday.
```

Only the record's author can update or delete it. Global updates and deletion also need the one-message permission. Automations and bot-to-bot messages cannot grant themselves global-write permission.

Ask for corrections or forgetting in normal language. The bot must search for the existing ID and revision before changing it. It must not invent an ID or create a replacement record instead of correcting the old record.

## Tool contract

| Tool | Behavior |
| --- | --- |
| `memorySearch({query?,scope?,limit?})` | Searches own-private plus global records. Omit query to browse recent records. Use scope only to restrict results. |
| `memoryCreate({text,scope?})` | Creates a record with a server-issued ID and revision 1. Private by default. |
| `memoryUpdate({id,revision,text})` | Replaces the resolved record's text, retains identity/provenance, and increments revision. |
| `memoryDelete({id,revision})` | Deletes the resolved record. A missing record is an error, not success. |

Text is limited to 2048 UTF-8 bytes. Search queries are limited to 256 UTF-8 bytes. Search returns five records by default, at most ten. A search with no lexical matches may return recent records with `fallback:true`; those records are not proof of an answer.

Tool receipts include the record ID, revision, and scope. A stale revision fails rather than replacing a concurrent change. Bots must not claim a change succeeded after an error or uncertain response. Search again to reconcile uncertain delivery; mutations do not retry automatically.

## Limits

This is not automatic transcription or a guarantee that a bot remembers every message. Model task accuracy is evaluated separately from storage correctness. The frozen acceptance contract is in `docs/memoryAcceptance.md`.

Deleting memory does not erase its source transcript, backups, database remnants, or facts already sent to a model.

Tool access control is not an operating-system sandbox. A process with arbitrary filesystem or local HTTP access can bypass these boundaries. Keep the application private and do not use bot memory to isolate untrusted users or processes. See `SECURITY.md`.
