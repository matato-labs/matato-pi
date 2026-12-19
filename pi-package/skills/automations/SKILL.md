---
name: automations
description: Manage matato-pi scheduled jobs using automationList, automationGet, automationCreate, automationUpdate and automationDelete. Use for schedules, recurring prompts, enabling, disabling, or deleting automations.
---

# Matato-pi automations

Use the automation tools, not files, SQL, a new worker, or another scheduler.
The tools use the running server's private HTTP API and scheduler. Matato Pi supplies a process-lifetime bridge credential in `MATATO_PI_BRIDGE_TOKEN` for each child process. The tools connect to `http://localhost:$PORT`, with `PORT` defaulting to 4000. The credential is required; there is no unauthenticated fallback. Never request, print, or pass credentials as tool/model input. If bridge context is missing, report the configuration error rather than bypassing authentication.

- List/get jobs to identify the exact job before updating or deleting. Preserve unrelated jobs and fields. These tools see ALL jobs; agent association is not an authorization boundary. Only mutate jobs requested by the user.
- New jobs are **enabled by default**. Pass `enabled: false` only if the user asks for disabled/draft jobs. Warn that enabled jobs can run on the next scheduled tick.
- Creation requires `job_name` (unique), `schedule`, and `user_prompt`. Optional fields are `enabled` and `can_overlap`.
- Every automation belongs to an agent. Creation injects the current agent ID from validated, server-supplied `MATATO_PI_AGENT_ID`; it fails without valid agent context. Never guess or supply an ID. There is no target choice or unassociated execution.
- Each bot has **one standing conversation** for UI messages, bot messages and delivered automation results. Each automation run uses a **fresh independent session** with no standing conversation or previous run history. Successful results enter the standing conversation through a durable turn. The agent configuration controls execution, including model and thinking settings. There are no job-level skill, pre/post-hook, monitor, model, or thinking overrides.
- Schedules are five-field cron (`minute hour day month weekday`) or six-field cron (seconds first), in the **timezone saved in Settings → Timezone** (default Europe/Berlin), not the browser's. Saved timezone changes apply within five seconds. Ask about ambiguous timing. Example: `0 9 * * 1-5` for weekdays at 09:00.
- Prompts describe the work for each run. Include inputs, expected outputs and safety limits. Runs do not inherit UI messages or previous run history. Include all context the run needs.
- A Telegram or Discord channel bot **automatically forwards assistant output** from its standing conversation to its configured target. Successful automation results enter that conversation first; isolated runs do not forward output directly. Do not add `messageSend` for the same output, which would duplicate delivery. Scheduled runs target the configured channel, not the Discord thread that created the job. Direct Discord input and its delegated continuations retain their original reply thread.
- For an ordinary bot with no channel target, explicit scheduled sending is available when the user requests it. Discover verified destinations with `messageDestinations` or `channelStatus`. Never guess connection/channel/guild/thread IDs. If the destination or thread is ambiguous, ask the user **before scheduling**. A channel bot still forwards its assistant output to its own target, even if an explicit send selects another destination.
- For a requested explicit send, put the verified destination fields in `user_prompt` and instruct the run to call `messageSend`. Preserve `connection_id`, `channel_key` and any selected `guild_key`/`thread_key`; omit absent optional keys. Copy only destination fields, not discovery metadata such as `provider` or `label`. Explicit tool results are not themselves forwarded.
- `messageSend` returns `{id,state}` for durable admission, not proof of delivery. Use `messageStatus` with that ID to inspect delivery. Its request key is the MCP client and request ID, supplied automatically; a new tool call has a new identity and may duplicate a send. No automatic retries: after ambiguity, inspect a known receipt or reconcile with the user/operator before resending.
- Updates are partial and accept only `job_name`, `schedule`, `user_prompt`, `enabled`, and `can_overlap`, plus the job `id`. Omitted fields stay unchanged. Updates cannot move or detach the agent association; `agent_id` is never sent.
- `can_overlap` defaults to false. Do not enable overlap unless needed/requested.
- Delete only when requested, using the verified job ID. Deleting/disabling does not cancel a running process.
- HTTP errors include the server's validation details with the bridge token redacted. No automatic mutation retries: after connection/timeout errors, list/get to check whether the operation took effect before retrying.

For installation and environment setup, see [../../README.md](../../README.md).
