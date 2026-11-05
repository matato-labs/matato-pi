# Soft Light/Dark confirmation

Status: PASS for the browser harness and requested checks. No production changes made by this task. Only `tests/themeBrowser.ts` and new `tests/themeBrowserAssertions.ts` changed, plus this report and generated evidence. The parent supplied the production breakpoint correction.

## Commands

All seven commands ran sequentially through a verification sub-agent. Each exited 0. Logs are `.impeccable/review/softConfirmation-{format,check,test,build,browser,matisReport,matisCheck}.log`.

| Command | Evidence |
| --- | --- |
| `npm run format` | 332 files formatted/checked. |
| `npm run check` | TypeScript, lint, format, architecture pass; 12 architecture tests pass. |
| `npm test` | 1,065 tests pass, 1 skipped; 128 files pass, 1 skipped. |
| `npm run build` | UI and server/desktop builds pass. Vite warns that the JS chunk is 520.14 kB, above 500 kB. |
| `npx tsx tests/themeBrowser.ts` | One confirmation batch: 15 checks pass, 0 failures, 0 browser/network errors. |
| `matis report -f .` | 327 files, 36 modules, 200 types, 4,890 callables; 0 circular import groups, 0 parse errors. |
| `matis check -f .` | All checks pass, including the corrected border assertion helper. |

Machine-readable browser evidence: `.impeccable/review/themeBrowserResults.json` contains 15 checks, `failures: []`, and `errors: []`.

## Failures resolved without weakening assertions

Browser callbacks no longer define named nested `opaque` or `luminance` functions. Anonymous callback processing executes without the unavailable serialized `__name` helper. The border helper still checks visible elements and generated `::before`/`::after` pseudo-elements for nontransparent positive-width borders, border images, and inset shadows. It excludes focus outlines and SVG strokes as before. The implementation removes explicit nested loops and passes Matis complexity limits.

Opaque root background checks now assert exact computed CSS colors: Light `rgb(255, 255, 255)` and Dark `rgb(17, 17, 17)`. This removes the canvas conversion that previously returned off-by-one channels. No color tolerance or source modification was introduced. Control/parent surface comparisons retain their existing canvas-compositing approximation and compare arrays with each other.

The mobile reachable Close menu assertion now scopes the control to Sessions. It no longer matches the backdrop as well as the drawer button. Keyboard focus, filled surfaces, selected navigation, Send icon contrast, enabled/disabled Send state, theme persistence, draft/form preservation, CRUD, settings save, channels, details, and automation controls all pass.

New real-browser checks cover both 899px and 900px. The menu is CSS-visible at 899px and CSS-hidden at 900px. Sessions visibility agrees with drawer state. Opening the mobile drawer exposes Sessions and sets main `aria-hidden=true`; closing restores main accessibility. Opening details exposes the complementary panel and sets main `aria-hidden=true` at 899px but `false` at 900px. Closing details resets expanded state and restores main accessibility. Overflow checks pass at both widths, including open panels. This confirms the parent's `<900`/`>=900` JavaScript boundary against actual compiled CSS, not DOM state alone.

## Final screenshots

All six screenshots came from this single confirmation batch using the actual built application and isolated synthetic backend fixture. No CSS/DOM/source injection or fallback screenshots were used. The verification sub-agent visually inspected all six. Workspace captures occur after the draft is filled and the composer is blurred; keyboard focus has a separate assertion.

| Screenshot in `.impeccable/review/` | Dimensions |
| --- | --- |
| `soft-light-desktop.png` | 1440 × 900 |
| `soft-dark-desktop.png` | 1440 × 900 |
| `soft-light-mobile.png` | 390 × 844 |
| `soft-dark-mobile.png` | 390 × 844 |
| `soft-light-settings-desktop.png` | 1440 × 900 |
| `soft-dark-settings-desktop.png` | 1440 × 900 |

## Limits

No actual product defect found in this confirmation. The browser error listener covers page errors and HTTP responses >=400; it does not certify every console warning, failed request, or WebSocket payload. No additional Soft detector, exploratory browser batch, native Electron test, or packaging run was performed by this task. Packaging verification runs independently. One existing test remains skipped. The Vite bundle-size warning remains.
