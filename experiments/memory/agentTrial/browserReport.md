# Bot creation browser smoke

Result: PASS on isolated http://127.0.0.1:43827, using real built UI in Brave. Port was unused before launch. Read browser-testing and verify-me skills, package scripts, and existing Electron bot creation convention.

Command (repository root):

```sh
bun /home/leon/workspace/projects/matato-skills/skills/browser-testing/scripts/runBrowser.ts --repo "$PWD" --url http://127.0.0.1:43827 --startCommand 'PORT=43827 node --import tsx experiments/memory/agentTrial/serve.mjs' --scenario /tmp/agentBotCreate43827.json
```

Fresh snapshot runs established exact labels. Scenario clicked `link "New bot"`, filled `textbox "Name"` with `Synthetic Browser Bot 43827`, filled `textbox "Instructions"` with `Synthetic browser smoke only. Use synthetic data. No conversation or inference is required.`, clicked `button "Save bot"`, and asserted `link "Synthetic Browser Bot 43827"` appeared.

Evidence: final runner reported PASS, no failures, cleanupComplete=true. Inspected result.png: bot selected in sidebar, full name in conversation header and bot details, idle/Ready for a task, empty composer. POST /api/ui/agents returned 201 with id=1 and exact synthetic name/instructions. GET /api/ui/models returned 200 and the isolated local registry model. Automatic empty session creation returned 200; snapshot had no messages and stopped/idle state. All captured HTTP statuses were 200/201. Console reported 0 errors and 0 warnings. No inference request appeared; no message was sent or model service touched.

A preliminary creation attempt added an unnecessary assertion for instructions in the conversation view. Instructions were collapsed, so that assertion did not pass. Its 120-second outer command timeout interrupted evidence collection. This was a test assertion/timeout issue, not a save failure (201 and bot visible). Reran the requested bot-appears assertion with a 300-second command budget; it passed.

Cleanup: completed runs closed their named browser sessions and app process groups. Runner --cleanup deleted their artifacts after inspection. For the interrupted run, stopped only its recorded app group 4008035 and owned browser daemon 4008459, verified both absent, then manually deleted its incomplete artifacts (no report.json existed for runner cleanup). Final app PID 4027566 was absent. Final ss check showed port 43827 unused. Removed all temporary scenarios and captured logs. Synthetic app data remains in the harness-generated project directories; no shared instance or sibling model endpoint was modified.

Limitations: bot creation only; no chatting, inference, reload persistence, or WebSocket payload inspection. Browser evidence was inspected then deleted as requested.
