# UX/UI refinement: per-page 90-point target

## Result and meaning

The maintained Sol and Terra expert scorecards each rate **all 18 reviewed surfaces at least 90/100 for both UX and UI**. No average hides a lower-scoring page. Overall confidence is **medium**.

These are heuristic quality judgments, not measured task-success percentages, test-coverage percentages, WCAG certification, or release-wide assurance. Browser evidence uses synthetic data. Provider responses and desktop bridges were simulated where needed. Physical assistive technology, physical touch hardware, live providers, and packaged Electron remain untested.

The first audit and its limitations remain in [uxUiReview.md](uxUiReview.md). The table below starts from Sol's independent per-page assessment of `cbcc950`, then shows the maintained assessments after refinement. Sol's accepted matrix was followed by an additional two-form pending-save correction, implemented and tested by Sol and independently reviewed by Terra. Neither scorecard represents a fresh exhaustive runtime matrix of every final-build state.

Follow-up requested after this review: bot create/edit forms now omit Cancel, and edit forms place Archive beside Save. Archive confirmation still offers Cancel. The scorecards and screenshots below predate this small layout change; they were not rescored.

## Button experiments and selected direction

| Direction | Experiment | Decision |
| --- | --- | --- |
| Quiet labels | Icons and readable labels on every action, with a subtle neutral primary fill. | Clear for forms, but too much repeated text for compact tools. |
| Compact icons | Icons with immediate hover and keyboard-focus labels. | Useful for familiar repeated tools; unsuitable for Save, Cancel, recovery, or destructive decisions. |
| Contextual hybrid | Quiet icon-plus-label actions for task decisions; compact labeled-on-focus/hover tools where context is sufficient. | Selected and implemented. Coarse-pointer devices expose labels rather than depending on hover. |

The implementation uses shared `Action` and `ActionLink` controls: 18px Lucide icons, consistent stroke weight, 44px minimum targets, medium-weight labels, visible focus, neutral fills, and no high-contrast black primary blocks. Cancel and destructive actions have visible labels. Destructive confirmation starts on safe Cancel.

Hover labels appear immediately, remain visible when the pointer enters them, stay within the viewport, and render outside clipped panels. Escape dismisses a tooltip; inside an open action menu it also reaches that menu's handler without closing its parent drawer. Native details/select controls remain native. Move has a visible caption rather than a separate inaccessible tooltip.

No button-style preference, new UI dependency, decorative card system, gradients, promotional content, or replacement visual identity was added.

## Per-page scores

Each pair is **UX / UI**, both out of 100.

| Surface | Sol before refinement | Sol maintained | Terra maintained |
| --- | ---: | ---: | ---: |
| Workspace empty | 76 / 82 | **90 / 91** | **91 / 92** |
| Populated conversation | 82 / 84 | **90 / 91** | **91 / 91** |
| Composer | 72 / 80 | **92 / 91** | **92 / 92** |
| Bot requests | 84 / 85 | **91 / 90** | **91 / 91** |
| Bot create | 86 / 84 | **93 / 92** | **90 / 92** |
| Bot edit | 83 / 83 | **92 / 91** | **90 / 91** |
| Bot details | 81 / 81 | **91 / 91** | **90 / 91** |
| Automation create | 83 / 84 | **92 / 91** | **90 / 91** |
| Automation edit | 85 / 84 | **92 / 91** | **90 / 91** |
| Automation list | 80 / 82 | **91 / 91** | **90 / 91** |
| General settings | 84 / 85 | **93 / 92** | **90 / 91** |
| Telegram | 76 / 83 | **91 / 91** | **90 / 91** |
| Discord | 73 / 83 | **91 / 91** | **90 / 91** |
| Secrets | 78 / 84 | **92 / 91** | **91 / 91** |
| Diagnostics | 84 / 82 | **92 / 91** | **91 / 91** |
| Desktop connections | 79 / 84 | **91 / 91** | **91 / 91** |
| Machine switcher | 75 / 80 | **92 / 91** | **91 / 91** |
| Not found | 94 / 92 | **94 / 92** | **91 / 93** |

### Fixed rubric

Every category contributes 20 points. UX: task clarity, navigation, feedback/recovery, efficiency/control, accessibility. UI: hierarchy/layout, typography/readability, controls/affordances, consistency/theme, responsive/touch. Review confidence and untested states are separate from the quality score.

<details>
<summary>Final category tuples, in the order above</summary>

| Surface | Sol UX | Sol UI | Terra UX | Terra UI |
| --- | --- | --- | --- | --- |
| Workspace empty | 18/18/19/18/17 | 18/18/18/19/18 | 19/18/18/18/18 | 19/18/18/19/18 |
| Populated conversation | 18/18/18/18/18 | 18/18/18/19/18 | 18/18/19/18/18 | 18/18/18/19/18 |
| Composer | 19/18/18/19/18 | 18/18/19/19/17 | 19/18/18/19/18 | 18/18/19/19/18 |
| Bot requests | 19/18/19/18/17 | 18/18/18/19/17 | 19/18/18/18/18 | 18/18/18/19/18 |
| Bot create | 19/19/19/18/18 | 19/18/18/19/18 | 18/18/18/18/18 | 19/18/18/19/18 |
| Bot edit | 19/18/19/18/18 | 18/18/18/19/18 | 18/18/18/18/18 | 18/18/18/19/18 |
| Bot details | 19/18/18/18/18 | 19/18/18/19/17 | 18/18/18/18/18 | 18/18/18/19/18 |
| Automation create | 19/18/19/18/18 | 18/18/18/19/18 | 18/18/18/18/18 | 18/18/18/19/18 |
| Automation edit | 19/18/19/18/18 | 18/18/18/19/18 | 18/18/18/18/18 | 18/18/18/19/18 |
| Automation list | 18/18/19/18/18 | 18/18/18/19/18 | 18/18/18/18/18 | 18/18/18/19/18 |
| General settings | 19/19/19/18/18 | 19/18/18/19/18 | 18/18/18/18/18 | 18/18/18/19/18 |
| Telegram | 18/18/19/18/18 | 18/18/18/19/18 | 18/18/18/18/18 | 18/18/18/19/18 |
| Discord | 18/18/19/18/18 | 18/18/18/19/18 | 18/18/18/18/18 | 18/18/18/19/18 |
| Secrets | 19/18/19/18/18 | 18/18/18/19/18 | 19/18/18/18/18 | 18/18/18/19/18 |
| Diagnostics | 19/18/19/18/18 | 18/18/18/19/18 | 18/18/19/18/18 | 18/18/18/19/18 |
| Desktop connections | 18/18/19/18/18 | 18/18/18/19/18 | 19/18/18/18/18 | 18/18/18/19/18 |
| Machine switcher | 19/18/19/18/18 | 18/18/18/19/18 | 18/18/19/18/18 | 18/18/18/19/18 |
| Not found | 19/19/19/19/18 | 19/18/18/19/18 | 19/18/18/18/18 | 19/18/19/19/18 |

</details>

## Categorized improvements

| Category | Concrete changes |
| --- | --- |
| Action clarity | Shared quiet actions replace scattered sizes and heavy primary blocks. Save, Cancel, Archive, Connect, Disconnect, Revoke, and Retry are readable at rest. Compact tools retain contextual names and hover/focus labels. |
| Navigation and hierarchy | Focused bot creation removes redundant bot navigation. Details use compact identity and readable instructions. Narrow headers use two rows and concise controls. Current machine remains visible. |
| Feedback and recovery | Initial bot loading no longer flashes an empty workspace. Mobile failures expose Retry in the main area. Editor success notices survive closure. Settings distinguish local appearance from saved workspace defaults. Status refreshes identify stale data. |
| Safe editing | Closing forms lock editable controls during a pending save. Bot and automation create/edit tests hold the request, reject it, preserve every value, and retry successfully with storage disabled. Rename and request responses follow the same lock policy. |
| Keyboard control | Rename, editors, confirmations, and deletion restore focus to surviving controls. Null-blur menu cancellation restores Delete before the parent checks containment. Menu Escape does not close the parent drawer. Destructive confirmation initially focuses Cancel. |
| Accessibility | Field hints/errors are associated with controls and invalid fields receive focus. Tooltips are hoverable, dismissible, keyboard-visible, clamped, and outside clipping containers. Stop remains available with a nonempty draft. Request responses are distinct from queued follow-ups. |
| Scheduling | Paused entries retain readable schedules. Enabled-state copy reflects the submitted state. Native presets, custom cron, actual timezone, retained validation, and separate conversations remain. |
| Responsive behavior | Coarse-pointer long-name headers passed at 320/390 in Light/Dark. Machine menu fits 320/1440 without covering status. Worker states stay intact in narrow tables. Textareas grow before scrolling. |
| Web delivery | Unknown browser routes render React's not-found page with HTTP 404. API/internal/assets and non-GET failures stay JSON. Accept-dependent responses declare `Vary: Accept` and `Cache-Control: no-store`. |

Intentional latest-thinking → final-answer transcript behavior remains unchanged. No schema migration, dependency, or README change was required.

## Verification and provenance

Final checks: **1,195 tests passed, 1 skipped**, including four new pending-form regressions. Typecheck, lint, formatting, architecture, build, Matis report, and Matis check passed. The existing build warning for a minified bundle above 500 kB remains.

Browser verification used owned Brave sessions, temporary databases, synthetic Pi, and isolated profiles. It included actual input/save/retry requests, hover/focus tooltips, queue restoration, mobile catalog failure/retry, long instructions, unknown-route keyboard recovery, and actual **200% browser zoom** using an ephemeral owned extension calling `chrome.tabs.setZoom`. The zoom check measured 1280→640 CSS pixels with visualViewport scale 1; earlier pinch/CSS-scale approximations were not counted as native zoom.

Provider UI responses and desktop bridge flows were mocked. Confirmation-request UI was simulated where the RPC fixture did not emit that request type. Expected injected 422/503 and navigation 404 responses are not hidden as successes. No real credentials, paid provider calls, or personal browser profile were used. Owned servers, browser sessions, and temporary data were cleaned up.

The final two-form build has source hash `3cc1c27ea234a0de6012ae7c1d6e7dedb04518cf170390118b912b049d483c1b`. Its served JS `index-BZzKeZxP.js` and CSS were hash-checked against built files and the manifest. The four held-save browser flows all passed with local storage unavailable: native input/selection/toggle attempts were blocked; 422 errors retained values and focused invalid fields; unchanged retries persisted exact payloads.

Main page captures use the first full refinement build (`adb279…`). Later patch captures (`10ec…`) close the response, focus, safe-confirmation, menu, machine, table, and delivery findings. `acceptedRename.png` and `acceptedMenu.png` use the accepted behavior build (`f07b…`). `lockedBotForm.png` and `lockedAutomationForm.png` use the final two-form build (`3cc1…`). This is a maintained evidence chain, not a claim that all screenshots or every runtime combination were captured on one final build.

## Selected screenshot index

All images use synthetic content under [screenshots/uxUi90/final](screenshots/uxUi90/final).

| Surface or state | Capture |
| --- | --- |
| Empty catalog | [Create first bot](screenshots/uxUi90/final/supplementA-initial-no-bots.png) |
| Conversation | [Desktop conversation](screenshots/uxUi90/final/regression-07-desktop-1440-menu-hidden.png) |
| Composer | [Stop and follow-up](screenshots/uxUi90/final/groupA-composer.png) |
| Bot request | [Pending response locked](screenshots/uxUi90/final/regression-01-response-pending.png) |
| Bot create | [Focused create page](screenshots/uxUi90/final/groupB-botcreate.png), [mobile](screenshots/uxUi90/final/groupB-mobile-botcreate.png) |
| Bot edit | [Quiet editor actions](screenshots/uxUi90/final/groupB-botedit.png) |
| Bot details | [Conversation and compact details](screenshots/uxUi90/final/regression-00-official-smoke.png) |
| Automation create | [Create editor](screenshots/uxUi90/final/groupB-automationcreate.png) |
| Automation edit | [Edit editor](screenshots/uxUi90/final/groupB-automationedit.png) |
| Automation list | [Paused schedule](screenshots/uxUi90/final/groupB-automationlist.png), [restored Delete focus](screenshots/uxUi90/final/acceptedMenu.png) |
| General settings | [Device/workspace scopes](screenshots/uxUi90/final/groupB-generalsettings.png), [dark mobile](screenshots/uxUi90/final/groupB-mobile-settings-dark.png) |
| Telegram | [Setup guide](screenshots/uxUi90/final/groupC-channel-telegram-guide.png) |
| Discord | [Setup guide](screenshots/uxUi90/final/groupC-channel-discord-guide.png) |
| Secrets | [Safe Cancel focus](screenshots/uxUi90/final/regression-04-secret-cancel-focus.png) |
| Diagnostics | [Narrow worker state](screenshots/uxUi90/final/regression-06-diagnostics-320-recovered.png) |
| Desktop connections | [Saved connection](screenshots/uxUi90/final/groupC-desktop-saved.png) |
| Machine switcher | [Mobile pending](screenshots/uxUi90/final/regression-05-machine-320-pending.png), [desktop pending](screenshots/uxUi90/final/regression-05-machine-1440-pending.png) |
| Not found | [404 recovery](screenshots/uxUi90/final/regression-08-navigation-404.png) |
| Tooltip | [Keyboard label](screenshots/uxUi90/final/supplementA-keyboard-tooltip.png) |
| Zoom | [Actual 200%](screenshots/uxUi90/final/supplementA-actual200zoom.png) |
| Pending Rename | [Locked request](screenshots/uxUi90/final/acceptedRename.png) |
| Final pending forms | [Bot](screenshots/uxUi90/final/lockedBotForm.png), [automation](screenshots/uxUi90/final/lockedAutomationForm.png) |

## Remaining validation priorities

Observe first-time users completing real tasks. Test physical screen readers, touch devices and software keyboards, live channel setup/recovery, actual scheduled execution, and packaged Electron. Packaging remains blocked on this machine by missing `dpkg`; packaged Electron tests were not passed. These are explicit limits of the evidence, not solved by the 90-point expert scores.

## Follow-up: bot category control

After these historical scorecards, the per-row Move disclosures moved to the shared bot edit form. The Category selector retains Main Bots, Ungrouped, and custom categories, saves immediately, and leaves unsaved profile fields intact. Navigation drag/drop remains available. This narrow relocation does not rescore or replace the historical review.
