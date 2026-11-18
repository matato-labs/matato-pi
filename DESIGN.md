---
name: Matato Pi
description: Soft, a borderless workspace in Light and Dark.
colors:
  light-canvas: "#ffffff"
  light-panel: "#ffffff"
  light-subtle: "#f3f3f3"
  light-ink: "#171717"
  light-muted: "#626262"
  light-accent: "#171717"
  light-accent-ink: "#ffffff"
  light-danger: "#b42332"
  light-caution: "#835400"
  light-positive: "#21633e"
  dark-canvas: "#111111"
  dark-panel: "#111111"
  dark-subtle: "#1e1e1e"
  dark-ink: "#ededed"
  dark-muted: "#a6a6a6"
  dark-accent: "#ededed"
  dark-accent-ink: "#111111"
  dark-danger: "#ff9ba9"
  dark-caution: "#f0cc7a"
  dark-positive: "#89d5b4"
typography:
  body:
    fontFamily: "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', 'Noto Sans', Arial, sans-serif, 'Apple Color Emoji', 'Segoe UI Emoji', 'Segoe UI Symbol', 'Noto Color Emoji'"
    fontSize: "0.875rem"
    fontWeight: 400
    lineHeight: 1.625
  button:
    fontSize: "0.875rem"
    fontWeight: 500
    lineHeight: "1.25rem"
  message:
    fontSize: "0.875rem"
    lineHeight: 1.7
  label:
    fontSize: "0.75rem"
    lineHeight: "1rem"
  compact-meta:
    fontSize: "11px"
  composer-hint:
    fontSize: "0.65rem"
  title:
    fontSize: "1.125rem"
    fontWeight: 600
    lineHeight: "1.75rem"
  section:
    fontSize: "1.25rem"
    fontWeight: 600
    lineHeight: "1.75rem"
  headline:
    fontSize: "1.5rem"
    fontWeight: 600
    lineHeight: "2rem"
    letterSpacing: "-0.025em"
  page-wide:
    fontSize: "1.875rem"
    fontWeight: 600
    lineHeight: "2.25rem"
    letterSpacing: "-0.025em"
  mono:
    fontFamily: "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, 'Liberation Mono', 'Courier New', monospace"
rounded:
  sm: "0.25rem"
  md: "0.375rem"
  lg: "0.375rem"
  xl: "0.375rem"
  2xl: "0.375rem"
  3xl: "0.5rem"
  full: "calc(infinity * 1px)"
spacing:
  "1": "0.25rem"
  "1-5": "0.375rem"
  "2": "0.5rem"
  "2-5": "0.625rem"
  "3": "0.75rem"
  "4": "1rem"
  "5": "1.25rem"
  "6": "1.5rem"
  "8": "2rem"
  "10": "2.5rem"
components:
  button-primary-light:
    backgroundColor: "{colors.light-subtle}"
    textColor: "{colors.light-ink}"
    rounded: "{rounded.md}"
    padding: "0.5rem 0.75rem"
    typography: "{typography.button}"
  button-primary-dark:
    backgroundColor: "{colors.dark-subtle}"
    textColor: "{colors.dark-ink}"
    rounded: "{rounded.md}"
    padding: "0.5rem 0.75rem"
    typography: "{typography.button}"
  button-secondary-light:
    backgroundColor: "transparent"
    textColor: "{colors.light-muted}"
    rounded: "{rounded.md}"
    padding: "0.5rem 0.75rem"
    typography: "{typography.button}"
  input-light:
    backgroundColor: "{colors.light-subtle}"
    textColor: "{colors.light-ink}"
    rounded: "{rounded.lg}"
    padding: "0.625rem 0.75rem"
  bot-row-light:
    textColor: "{colors.light-muted}"
    rounded: "{rounded.md}"
    padding: "0.625rem"
  user-message-light:
    backgroundColor: "{colors.light-subtle}"
    textColor: "{colors.light-ink}"
    rounded: "{rounded.2xl}"
    padding: "0.65rem 0.9rem"
    typography: "{typography.message}"
  composer-light:
    backgroundColor: "{colors.light-subtle}"
    textColor: "{colors.light-ink}"
    rounded: "{rounded.3xl}"
    padding: "0.65rem"
---

# Design System: Matato Pi

## Overview

**Creative North Star: "Soft: one workspace, two neutral modes."**

Soft uses spacing, selected-row fills, and functional field surfaces instead of contrasting separator borders. Light and Dark share the same compact layout, system typography, Lucide icons, and compact corner language. Use “bot” in application-owned labels.

The user selected the actual-app prototypes `.impeccable/mocks/soft-light.png` and `.impeccable/mocks/soft-dark.png`. `PRODUCT.md` and `.impeccable/surfaces/src-ui-app-tsx.md` bind that selection. Current source, not prototype measurements, defines the tokens and implementation below.

**Key Characteristics:**
- Two neutral modes with monochrome primary actions.
- Borderless controls and flat desktop side panels.
- Compact system typography with readable conversation measures.
- Theme changes preserve routes, drafts, conversations, and form state.

Evidence: `src/ui/components/theme.tsx`, `src/ui/styles.css`, and the components and screens under `src/ui`. This documentation pass does not claim fresh screenshot inspection, browser approval, live-provider verification, or exhaustive accessibility testing. The separate browser review owns visual verification. The first Sol/Terra audit, evidence, scores, and test limits are recorded in `docs/uxUiReview.md`. The later button refinement and maintained per-page scorecards are in `docs/uxUi90Review.md`; it replaces the initial high-contrast action blocks with the shared quiet action language below.

## Colors

Frontmatter records the source hex values. Prefixes identify modes; suffixes match raw theme properties. Light is the default. Only `light` and `dark` persist under `matato-pi-theme`; missing, invalid, or inaccessible stored values fall back to Light. There is no automatic operating-system theme selection.

### Primary

The monochrome `accent` and inverse `accent-ink` pair remains available for functional emphasis. Accent supplies focus, carets, checkbox accents, initials, and links. Shared primary actions instead use neutral subtle fill and normal ink. Semantic danger, caution, and positive colors remain distinct for errors, unread answers, warnings, and success; do not use them as decoration.

### Neutral

| Source property | Tailwind mapping | Role |
| --- | --- | --- |
| `--canvas` | `base-300` | Application and transcript ground |
| `--panel` | `base-100` | Header, menu, avatar, contrasting control fill |
| `--subtle` | `base-200` | Inset panels, fields, composer, user messages |
| `--ink` | `base-content` | Text and translucent interaction fills |
| `--muted` | `muted` | Supporting text and placeholders |
| `--accent` | `primary` | Primary action and focus |
| `--accent-ink` | `primary-content` | Text on primary actions |
| `--danger` | `error` | Errors and destructive actions |
| `--caution` | `warning` | Warnings, unread answers, queued follow-ups |
| `--positive` | `success` | Success and enabled/connected state |

Canvas and panel intentionally share a value in each mode. There is no `line` color token. Opacity variants provide hover, selection, and feedback fills. Sidecar ramps are synthetic preview aids, not shipped palette steps.

**Separator rule.** Separate content with spacing and filled surfaces, except for subtle 1px workspace sidebar dividers (`base-content/15`). The right divider provides a desktop resize handle. Preserve focus outlines and validation feedback.

## Typography

Use the installed Tailwind system sans stack for interface text and system monospace for code, commands, keys, and logs. No downloaded font ships. Frontmatter lists the actual hierarchy, not a mathematical type scale.

Body and buttons use 0.875rem; labels use 0.75rem. Conversation prose uses 1.7 leading. Titles, sections, page headings, and wide page headings use the larger documented steps. Message articles cap at `min(92%,70ch)`.

The compact steps are intentional, context-specific exceptions: 11px for archived bot status and small avatar initials; 0.65rem for composer footer hints, hidden below `sm`. Workspace status and automation schedule metadata use 0.75rem. Code-copy controls use the shared action size. These steps resolve the stale type-ramp advisories recorded in `.impeccable/review/softDetector.json`; they are not general body sizes. That report was not regenerated in this pass.

## Layout

The workspace fills the dynamic viewport. Desktop uses 17rem navigation, a fluid conversation column, and optional details starting at 320px. Details resize from 280px to 560px, limited to leave 320px for the conversation. Full-height side panels have subtle vertical dividers. Drag the right divider or use its arrow keys, Home, and End to resize. Workspace controls float above the conversation without a header strip. Details stays icon-only at the upper right; the workspace main owns a 4rem top inset so notices, loading, errors, and the transcript clear the controls. The transcript keeps its normal responsive padding. Settings pages use a centered `max-w-5xl` container with responsive padding.

JavaScript uses `window.innerWidth >= 900` for desktop. Tailwind `max-[900px]` applies below 900px, so both paths agree at the boundary. Below 900px, navigation and details become fixed drawers with backdrops; conversation remains one column. Drawers cap at `min(17rem,calc(100vw - 3rem))` and `min(20rem,calc(100vw - 3rem))`. Preserve focus management and Escape dismissal.

Tailwind `sm` (40rem) changes page padding and composer details; `lg` (64rem) changes composer spacing. Do not substitute those breakpoints for the workspace threshold.

## Elevation & Depth

Resting surfaces are flat. Neutral fills, exterior insets, and spacing provide depth. Row action menus use Tailwind `shadow-lg`; the slash-command picker uses `0 12px 24px #0000004d`. These overlay shadows do not define a resting-card elevation scale.

Buttons and links use color transitions. Buttons remove transitions under reduced motion. Working dots use a pulse with reduced-motion suppression. Preserve these source-backed behaviors without adding decorative movement.

## Shapes

Actions, navigation rows, and fields use 0.375rem corners. Shared `lg`, `xl`, and `2xl` tokens also resolve to 0.375rem; the composer uses 0.5rem (`rounded-3xl`). Status dots, loading bars, and the chat send/queue/stop control remain circular. Mobile drawer corners become square.

Controls remain borderless. Workspace sidebar dividers are the only visible separator strokes. Preserve keyboard focus outlines.

## Components

### Buttons

`Action` and `ActionLink` define the shared action language. Primary form actions use the subtle neutral fill and normal ink, not high-contrast black/white blocks. All actions have 0.375rem corners, a minimum 2.75rem target, 18px icons at 1.75 stroke weight, and 0.875rem medium-weight labels. Labeled actions use 0.5rem × 0.75rem padding. Secondary actions are transparent at rest; destructive actions use danger text with a tinted hover fill. Hover changes fill; disabled actions use 50% opacity and a not-allowed cursor. Shared focus is a 2px accent outline with 2px offset.

Save, Cancel, recovery, and consequential confirmation actions retain visible labels. Familiar repeated tools can use icon-only presentation on fine-pointer devices. Their immediate hover and keyboard-focus tooltips portal into the theme root, stay within the viewport, and dismiss on Escape. Coarse-pointer devices show the action label. Contextual accessible names can be longer than concise visible labels such as Edit or More. Busy actions keep their accessible name and prevent duplicate submission.

Bot create/edit forms omit Cancel. Edit forms place Archive beside Save; archive confirmation retains Cancel and focuses it first.

### Inputs / Fields

Fields use subtle fill, 0.375rem corners, muted placeholders, and accent carets. Inputs and textareas use 0.625rem × 0.75rem padding; selects use 0.5rem × 0.75rem and minimum 2.75rem height. Labels, hints, error text, and focus outlines must remain visible. Labels name controls; hints and errors are separate, associated descriptions. Invalid fields use a 10% danger fill and semantic error text, not a separator border. Non-secret configuration drafts recover by origin, workspace, and resource; explicit Cancel discards the matching draft. Tokens remain memory-only.

### Navigation

Bot rows use 0.375rem corners, 0.625rem padding, and minimum 3rem height. Only current rows receive a background (ink at 10%). Unread rows retain their warning dot and accessible label, not a background. Initials have no filled container. Settings navigation follows the same selection language. Navigation groups and side panels have no contrasting resting fill; automation links do not add a second box inside the selected row. Add category (FolderPlus) and Create a bot (Bot) are icon-only actions above the bot groups. The labeled Settings action (gear) and the desktop machine switcher (Monitor) sit together in the footer. Ctrl/Cmd+Shift+L opens Local connection settings through the desktop process, even when the remote page has no switcher; workspace switching still requires the existing confirmation. Each icon has a descriptive hover title and accessible name. Bot rows keep drag/drop category movement without a Move disclosure. The shared bot editor exposes Main Bots, Ungrouped, and custom categories; category changes save immediately without submitting profile fields. Automations expose a labeled creation action, daily/weekday/weekly presets, custom cron, and the actual project timezone. New automations start paused.

### Conversation and composer

User articles have subtle fill; bot articles have transparent fill. Both use 0.375rem corners and 0.65rem × 0.9rem padding. Preserve wrapping and horizontal scrolling for code. The filled composer contains a transparent textarea; its focus outline belongs to the wrapper. Its base padding is 0.65rem, with responsive adjustments. Send and Queue follow-up use labeled soft primary actions. Stop remains a separate visible action during active work, including when a draft is present. The message textarea starts at one row with a 2.5rem minimum height, grows with the draft, and scrolls after its height cap. When a bot requests input, request responses and queued follow-ups are explicitly distinguished.

### Feedback

Errors use danger text and a 10% danger fill with alert semantics. Success uses positive text and a 10% positive fill with status semantics. Both use 0.375rem corners and 0.75rem × 1rem padding. Do not rely on color alone.

## Do's and Don'ts

### Do:
- **Do** use semantic Tailwind color utilities across every route.
- **Do** preserve shared layout, drafts, conversations, and form state when changing modes.
- **Do** preserve labels, visible focus, validation text, keyboard access, and long-content wrapping.
- **Do** use “bot” in application-owned visible copy and accessible labels.

### Don't:
- **Don't** add contrasting separator borders or a `line` color token.
- **Don't** add custom CSS selectors or inline appearance styles; `styles.css` contains only the Tailwind import with `source(none)`, the source glob, and `@theme inline` mappings. Computed viewport-clamped tooltip coordinates and auto-growing textarea height are the only dynamic geometry exceptions; colors, typography, and spacing remain in Tailwind tokens.
- **Don't** expand compact metadata sizes into general reading text.
- **Don't** infer live-provider or visual-review approval from source documentation or fixture checks.
