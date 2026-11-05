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

Ask for corrections or forgetting in normal language. The bot must search first, then select the numeric reference returned for that record. The trusted tool resolves the reference to the real ID and revision. The bot must not invent an ID or create a replacement record instead of correcting the old record.

## Tool contract

| Tool | Behavior |
| --- | --- |
| `memorySearch({query?})` | Searches own-private plus global records, at most five. Omit query to browse recent records. |
| `memoryCreate({text,scope?})` | Creates a record with a server-issued ID and revision 1. Private by default. |
| `memoryUpdate({reference,text})` | Uses a current search reference to replace text, retain identity/provenance, and increment the server revision. |
| `memoryDelete({reference})` | Deletes the resolved record. A missing or invalid reference is an error, not success. |

Text is limited to 2048 UTF-8 bytes. Search queries are limited to 256 UTF-8 bytes. The bot tool returns at most five records. Every meaningful query term must match; a nonblank query with no matches returns no records. Omit query explicitly for recent browsing. This is lexical search, not semantic proof that a record supports the requested fact.

Creating an identical fact returns a conflict without adding another record. Duplicate comparison uses NFC normalization and outer trimming, preserving case and internal whitespace. Private comparison is owner-only; global comparison uses shared records. Existing duplicates are not silently removed.

Tool receipts retain the canonical record ID, revision, and scope. Search also supplies numeric references for the current prompt. References are conveniences, not permissions, and are not durable IDs. They do not silently rebind to another record/version. Mutation attempts invalidate that record's references; search again before another change.

A stale server revision fails rather than replacing a concurrent change. Bots must not claim a change succeeded after an error or uncertain response. Search again to reconcile uncertain delivery; mutations do not retry automatically.

## Limits

This is not automatic transcription or a guarantee that a bot remembers every message. Model task accuracy is evaluated separately from storage correctness. The frozen acceptance contract is in `docs/memoryAcceptance.md`.

Deleting memory does not erase its source transcript, backups, database remnants, or facts already sent to a model.

Tool access control is not an operating-system sandbox. A process with arbitrary filesystem or local HTTP access can bypass these boundaries. Keep the application private and do not use bot memory to isolate untrusted users or processes. See `SECURITY.md`.
