# UX and UI review

This is the first audit. The later button refinement and maintained 90-point per-page scorecards are in [uxUi90Review.md](uxUi90Review.md).

## Method

Independent assessments used `openai-codex/gpt-6.1-sol` and `openai-codex/gpt-6.1-terra`. Both reviewed every screen and shared UI component under `src/ui`. Sol also checked bot creation, theme switching, and channel validation in isolated Brave sessions. Terra's initial assessment was source-based. Its `impeccable detect --json src/ui` scan returned no findings; that result does not establish usability or accessibility conformance.

Scores are expert judgments, not measurements from user research. Initial totals use five equally weighted categories worth 20 points each. Sol retained that rubric in the final source/test review. Terra's final scores cover the tested workflows and inspected screenshots, not a renewed whole-interface audit. Its final UX categories changed, so its before/after totals are not a strict like-for-like comparison. A higher score means fewer observed problems, not a guarantee of task success.

| Category | Sol baseline | Terra baseline |
| --- | ---: | ---: |
| UX: task clarity and onboarding | 12 | 10 |
| UX: navigation and discoverability | 13 | 10 |
| UX: feedback and recovery | 13 | 12 |
| UX: efficiency and control | 14 | 14 |
| UX: accessibility | 13 | 12 |
| **UX total /100** | **65** | **58** |
| UI: hierarchy and layout | 16 | 13 |
| UI: typography and readability | 15 | 14 |
| UI: controls and affordances | 11 | 10 |
| UI: consistency and theme | 18 | 16 |
| UI: responsive and touch | 13 | 12 |
| **UI total /100** | **73** | **65** |

Sol's baseline Nielsen heuristic score was 22/40. Both assessments found that the neutral, borderless Soft design was coherent. The main problems came from missing explanations and affordances, not a need for a new visual style.

## Scope and priority

The highest-priority users are people who want help with everyday tasks, including first-time, keyboard, low-vision, and touch users. The first useful task must not require understanding model configuration or cron syntax.

| Priority | Element | User impact | Required change |
| --- | --- | --- | --- |
| P1 | Bot creation and first conversation | Users must guess what instructions and a useful first task look like. | Explain the bot's responsibility, give a short instruction example, disclose advanced overrides only when needed, and improve the empty conversation. |
| P1 | Save, connect, and destructive confirmation buttons | Small symbols and hover titles do not explain important actions to sighted or touch users. | Use visible action labels and comfortable target sizes. Keep familiar secondary icons. |
| P1 | Automation discovery and scheduling | The empty list gives no next step; cron and an unnamed timezone require technical knowledge. | Expose the existing creation API, provide daily/weekday/weekly controls, retain custom cron, show the effective timezone, and start new jobs paused. |
| P1 | Non-secret configuration drafts | Navigation and interruptions can discard substantial work. | Recover drafts by workspace and resource. Clear saved or explicitly discarded drafts. Validate restored data. |
| P1 | Channel token input | Validation and failed requests clear input before it is saved. | Keep the token only in memory until credential save succeeds. Never persist it in browser storage. |
| P2 | Channel prerequisites and sender IDs | Users do not know how to obtain an ID or why secure storage is unavailable. | Explain provider-specific ID retrieval and surface secure-storage readiness before token entry. |
| P2 | Field hints and errors | Assistive technology cannot reliably associate explanations with controls. | Separate accessible labels from descriptions and associate errors with the control. |
| P2 | Drawer keyboard focus | Hidden controls can become focus-trap endpoints. | Exclude hidden, collapsed, and inert controls; test wraparound and focus restoration. |
| P2 | Bot organization | A zero-size select label and drag-only guidance hide the alternative interaction. | Give the move action a visible label and explain the non-drag path. |
| P2 | Bot input requests | New requests need predictable announcement and focus behavior. | Announce the request, keep its actions reachable, and restore focus on dismissal. |
| P2/P3 | Touch controls and small status text | Some controls are too small or hard to scan. | Verify narrow layouts and both themes; enlarge relevant targets without changing the entire type scale. |

## Deliberately preserved behavior

Terra initially classified hidden intermediate assistant messages as a response-loss defect. Repository history and tests show this is an intentional behavior introduced by commit `6d2b042` ("Simplify agent activity to latest thinking and working dots"). `tests/uiTranscript.test.ts`, `tests/uiComponents.test.tsx`, and the packaged transcript parity test explicitly require the latest working state followed by the final answer. This change preserves that product decision instead of reintroducing tool chatter or intermediate assistant output. It is not counted as a fixed bug.

No gradients, decorative metric cards, fake activity, promotional claims, new font dependency, or replacement design system are needed. Plain labels, useful context, and reliable state are the focus.

## Release gate

Re-review the final diff with both models. Resolve reported blocking and major defects, verify affected behavior through tests, and inspect fresh desktop/mobile Light/Dark screenshots. Keep genuine runtime, assistive-technology, and provider-testing limits explicit. Do not raise a score merely to satisfy a target.

## Final independent assessments

| Reviewer | Baseline UX / UI | Final UX / UI | Confidence and scope |
| --- | --- | --- | --- |
| Sol | 65 / 73 | **80 / 79** | High for reproduced fixes and command results; medium for overall source-based UX/UI. |
| Terra | 58 / 65 | **81 / 79** | Moderate for the browser-tested core scenarios; lower for untested workflows. Final scores are a bounded review, not a repeat of the initial full rubric. |

Sol's final category scores are UX: task clarity 16, navigation 15, feedback/recovery 17, efficiency/control 16, accessibility 16; UI: hierarchy 16, typography 15, affordances 16, consistency/theme 18, responsive/touch 14. Each category is out of 20.

Terra's final UX categories are task clarity 16, navigation 16, feedback/recovery 17, keyboard access 16, responsive layout 16. Its UI score is a separate judgment from inspected screenshots, not a new five-category breakdown.

Neither final review found an unresolved P0/P1 product defect. Sol withheld approval until two desktop tests awaited asynchronous draft loading; those test waits were corrected without removing state assertions. Final command verification passed after those corrections. Sol marked the reviewed UI scope conditionally ready; packaged-desktop verification remains blocked by the local environment. This does not establish that every user or workflow is defect-free.

## Verified behavior

Terra used an owned local app with isolated synthetic data and a fixture Pi process. No real channel token, provider call, or paid work was used.

| Browser scenario | Observed result |
| --- | --- |
| Weekday automation | UI created a paused job; POST returned 201 with `schedule: "30 8 * * 1-5"`, `enabled: false`; a subsequent GET matched. |
| Draft recovery | Bot name/instructions and automation name/repeat/time/prompt recovered after navigation to Settings and back. |
| Invalid channel allow list | A synthetic token and `*` remained unchanged after validation; no write occurred and the token did not enter browser storage or the isolated database. |
| Mobile keyboard drawer | Tab/Shift+Tab wrapped within visible controls, excluding closed Move disclosures and collapsed bot groups; Escape restored Open menu and preserved the composer draft. |
| Narrow layouts | Light/Dark checks at 640, 390, and 320 CSS pixels found no horizontal document overflow or horizontally offscreen visible controls on bot form, workspace, and Channels pages. Expanded controls and vertical reachability were not exhaustively checked. |

The detailed batch reported no console errors or failed API responses. The browser smoke also passed. Servers, browser sessions, and temporary data were cleaned up.

A source/test review caught two integration defects before completion: restored weekly schedules could initialize as daily before desktop draft hydration, and desktop connection fields could accept newer input during a pending save then reset it. The final code defers automation controls until hydration and disables connection inputs during save. Regression tests cover weekly/custom restoration and pending-save behavior.

## Screenshots

All captures use synthetic content. The dark desktop bot form, desktop automation editor, and dark mobile bot form were refreshed in the final browser batch. The other four were captured in the first implementation review and inspected again, not recaptured.

- [Light desktop conversation and details](screenshots/uxUi/desktop-light-conversation-details.png)
- [Dark desktop bot form](screenshots/uxUi/desktop-dark-bot-form.png)
- [Desktop weekday automation](screenshots/uxUi/desktop-automation-editor.png)
- [Mobile conversation](screenshots/uxUi/mobile-conversation.png)
- [Mobile bot details](screenshots/uxUi/mobile-details.png)
- [Mobile inline bot editor](screenshots/uxUi/mobile-bot-form.png)
- [Dark mobile bot form](screenshots/uxUi/mobile-dark-bot-form.png)

## Where to focus next

| Area | Reason to prioritize it | Next evidence to collect |
| --- | --- | --- |
| Mobile and assistive technology | Responsive/touch remains Sol's lowest UI category, at 14/20. Browser automation does not establish screen-reader usability. | Actual 200% browser zoom, screen readers, expanded controls, and vertical reachability on real touch devices. |
| Navigation and contextual help | Sol's navigation category remains 15/20. The product's broad audience needs validation beyond expert review. | Observe first-time users creating a useful bot and finding its automation controls without instructions. |
| External integrations | Safe local validation was tested, but real service setup and delivery were not. | Operator-controlled Telegram/Discord setup, provider failure/recovery, and actual scheduled execution in a private test deployment. |

Do not replace the Soft visual direction to improve these scores. Test task completion and fix observed barriers instead of adding decorative cards, gradients, or more configuration.

## Final command verification

| Check | Result |
| --- | --- |
| Focused desktop connection UI tests | 11/11 passed. |
| `npm run check` | Passed, including typecheck, lint, format, and 12 architecture tests. |
| `npm test` | 1,150 passed, 1 skipped; 135 test files passed, 1 skipped. |
| `npm run build` | Passed; retained a 543.69 kB minified JavaScript bundle warning. |
| `matis report -f .` | Completed; no parse errors or circular import groups. |
| `matis check -f .` | Passed. |
| `npm run make` | Blocked: `Cannot make for deb, the following external binaries need to be installed: dpkg`. |
| Packaged Electron tests | Skipped, not passed: packaging failed and the executable was unavailable. |

Node SQLite remained usable after the packaging attempt. Verification left no owned app processes running. This is conditional readiness for the reviewed shared UI, not release-wide desktop assurance.

## Limits

No real-user study, actual browser zoom, screen-reader test, live-provider/channel test, or exhaustive theme/viewport cross-product was completed. The 640 CSS-pixel check approximates reflow at 200% on a 1280-pixel viewport; it is not an actual zoom test. Browser HTTP evidence does not inspect WebSocket messages. The scores are not a formal WCAG conformance claim. Non-secret form drafts are stored in browser local storage by origin, workspace, and resource; channel tokens remain memory-only.
