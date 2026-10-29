---
name: automations
description: Manage pi-bot scheduled jobs using automationList, automationGet, automationCreate, automationUpdate and automationDelete. Use for schedules, recurring prompts, enabling, disabling, or deleting automations.
---

# Pi-bot automations

Use the automation tools, not files, SQL, a new worker, or another scheduler.
The tools use the running server's authenticated HTTP API and scheduler. Phoenix supplies a process-lifetime bridge credential in `PI_BOT_BRIDGE_TOKEN` for each child process. The tools connect to `http://localhost:$PORT`, with `PORT` defaulting to 4000. The credential is required; there is no unauthenticated fallback. Never request, print, or pass credentials as tool/model input. If bridge context is missing, report the configuration error rather than bypassing authentication.

- List/get jobs to identify the exact job before updating or deleting. Preserve unrelated jobs and fields. These tools see ALL jobs; agent association is not an authorization boundary. Only mutate jobs requested by the user.
- New jobs are **enabled by default**. Pass `enabled: false` only if the user asks for disabled/draft jobs. Warn that enabled jobs can run on the next scheduled tick.
- Creation requires `job_name` (unique), `schedule`, and `user_prompt`. Optional fields are `enabled` and `can_overlap`.
- Every automation belongs to an agent. Creation injects the current agent ID from validated, server-supplied `PI_BOT_AGENT_ID`; it fails without valid agent context. Never guess or supply an ID. There is no target choice or unassociated execution.
- Each automation has **its own persistent session**, reused for every run, separate from the conversation that created it. The agent configuration controls execution, including model and thinking settings. There are no job-level skill, pre/post-hook, monitor, model, or thinking overrides.
- Schedules are five-field cron (`minute hour day month weekday`) or six-field cron (seconds first), in the **server's configured time zone** (`WEB_APP_TIME_ZONE`, default Europe/Berlin), not the browser's. Ask about ambiguous timing. Example: `0 9 * * 1-5` for weekdays at 09:00.
- Prompts describe the work for each run. Include inputs, expected outputs and safety limits; the automation retains its own run history, not the creating conversation's history.
- To send scheduled results, discover verified destinations with `messageDestinations`. For “here” in a bound channel conversation, use the explicit `destination` returned by `channelStatus`. Never guess connection/channel/guild/thread IDs. If the destination or thread is ambiguous, ask the user **before scheduling**.
- Put the selected destination fields explicitly in the saved `user_prompt`, instructing each run to call `messageSend` with that destination and its result text. Preserve `connection_id`, `channel_key` and any selected `guild_key`/`thread_key`; omit absent optional keys rather than inventing them. Copy only these destination fields, not discovery metadata such as `provider` or `label`. Example prompt: `Summarize the report, then call messageSend with destination {"connection_id":17,"channel_key":"42","guild_key":"7","thread_key":"99"} and the summary as text.` Those are illustrative IDs, not verified destinations.
- Explicit sending works in automation sessions with no inbound binding. It requires only the bridge credential and configured server port, not an inbound session ID. There is no notification binding field or automatic forwarding of automation output or the `messageSend` tool result. Inbound channel replies retain their existing binding behavior.
- `messageSend` returns `{id,state}` for durable admission, not proof of delivery. Use `messageStatus` with that ID to inspect delivery. Its request key is the host tool-call ID, supplied automatically; a new tool call has a new identity and may duplicate a send. No automatic retries: after ambiguity, inspect a known receipt or reconcile with the user/operator before resending.
- Updates are partial and accept only `job_name`, `schedule`, `user_prompt`, `enabled`, and `can_overlap`, plus the job `id`. Omitted fields stay unchanged. Updates cannot move or detach the agent association; `agent_id` is never sent.
- `can_overlap` defaults to false. Do not enable overlap unless needed/requested.
- Delete only when requested, using the verified job ID. Deleting/disabling does not cancel a running process.
- HTTP errors include the server's validation details with the bridge token redacted. No automatic mutation retries: after connection/timeout errors, list/get to check whether the operation took effect before retrying.

For installation and environment setup, see [../../README.md](../../README.md).
