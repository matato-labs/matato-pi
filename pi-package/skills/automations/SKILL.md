---
name: automations
description: Manage pi-bot scheduled jobs using automationList, automationGet, automationCreate, automationUpdate and automationDelete. Use for schedules, recurring prompts, enabling, disabling, or deleting automations.
---

# Pi-bot automations

Use the automation tools, not files, SQL, a new worker, or another scheduler.
The tools use the running server's authenticated HTTP API and scheduler. Phoenix supplies a process-lifetime bridge credential in `PI_BOT_BRIDGE_TOKEN` for each child process. The tools connect to `http://localhost:$PORT`, with `PORT` defaulting to 4000. The credential is required; there is no unauthenticated fallback. Never request, print, or pass credentials as tool/model input. If bridge context is missing, report the configuration error rather than bypassing authentication.

- List/get jobs to identify the exact job before updating or deleting. Preserve unrelated jobs and fields. These tools see ALL jobs; profile association is not an authorization boundary. Only mutate jobs requested by the user.
- New jobs are **enabled by default**. Pass `enabled: false` only if the user asks for disabled/draft jobs. Warn that enabled jobs can run on the next scheduled tick.
- Creation requires `job_name` (unique), `schedule`, `user_prompt`, and an explicit `target`.
- Use `target: "current"` for this agent profile. The extension resolves the numeric profile ID from server-supplied process context. Never guess an ID. If no current profile is available, ask the user whether they want a standalone job instead; do not silently change targeting.
- Associated runs start **new conversations** with that profile's instructions and model settings; they never resume the scheduling conversation. Include all necessary context in `user_prompt`. Job-level model, skill hooks, and monitor settings apply to standalone execution, not the associated profile path.
- Use `target: "standalone"` only for an independent job with no profile. Standalone sessions also have no current profile. Standalone jobs run independently of conversation lifetimes and retain the existing optional skill pre/post-hook execution. `use_skill` defaults to false; when true, `job_name` must name an installed skill.
- Schedules are five-field cron (`minute hour day month weekday`) or six-field cron (seconds first), in the **server's configured time zone** (`WEB_APP_TIME_ZONE`, default Europe/Berlin), not the browser's. Ask about ambiguous timing. Example: `0 9 * * 1-5` for weekdays at 09:00.
- Prompts describe the work for each run. Include inputs, expected outputs and safety limits; do not assume history is available.
- To send scheduled results, discover verified destinations with `messageDestinations`. For “here” in a bound channel conversation, use the explicit `destination` returned by `channelStatus`. Never guess connection/channel/guild/thread IDs. If the destination or thread is ambiguous, ask the user **before scheduling**.
- Put the selected destination fields explicitly in the saved `user_prompt`, instructing each fresh run to call `messageSend` with that destination and its result text. Preserve `connection_id`, `channel_key` and any selected `guild_key`/`thread_key`; omit absent optional keys rather than inventing them. Copy only these destination fields, not discovery metadata such as `provider` or `label`. Example prompt: `Summarize the report, then call messageSend with destination {"connection_id":17,"channel_key":"42","guild_key":"7","thread_key":"99"} and the summary as text.` Those are illustrative IDs, not verified destinations.
- Explicit sending works for both standalone and profile-associated automations, including fresh sessions with no inbound binding. It requires only the bridge credential and configured server port, not a session ID or profile. There is no notification binding field or automatic forwarding of automation output or the `messageSend` tool result. Inbound channel replies retain their existing binding behavior.
- `messageSend` returns `{id,state}` for durable admission, not proof of delivery. Use `messageStatus` with that ID to inspect delivery. Its request key is the host tool-call ID, supplied automatically; a new tool call has a new identity and may duplicate a send. No automatic retries: after ambiguity, inspect a known receipt or reconcile with the user/operator before resending.
- Updates are partial. Omit `target` to preserve association and omit `enabled` to preserve enabled state. Explicit `target: "standalone"` detaches a job; `target: "current"` associates it with this profile.
- `can_overlap` defaults to false. Do not enable overlap unless needed/requested.
- Delete only when requested, using the verified job ID. Deleting/disabling does not cancel a running process.
- HTTP errors include the server's validation details with the bridge token redacted. No automatic mutation retries: after connection/timeout errors, list/get to check whether the operation took effect before retrying.

For installation and environment setup, see [../../README.md](../../README.md).
