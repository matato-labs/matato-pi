---
version: 1
slug: "src-ui-app-tsx"
primary_target: "src/ui/App.tsx"
related_targets: ["src/ui/components/theme.tsx","src/ui/screens/workspace.tsx"]
---

# Soft application workspace

Mode: Operate. Scope: all React routes, desktop and mobile. The user selected Soft from three neutral component previews, each shown in light and dark. The previous Orchard, Tidal, and Studio directions are rejected. Keep only Light and Dark modes. Use Tailwind utilities only; remove custom CSS. Preserve all workflows and concise bot terminology.

## Direction contract

THESIS: A soft daily-assistance workspace. Filled controls, selection, and spacing provide hierarchy. Subtle vertical sidebar dividers identify menus; the right divider supports desktop resizing.

OWN-WORLD: Light uses white canvas and #f3f3f3 inset surfaces; Dark uses #111111 canvas and #1e1e1e inset surfaces. Monochrome primary buttons invert against their surroundings. Rounded side panels, pill actions, and a rounded filled composer carry Soft. Preserve semantic error/warning text and visible keyboard focus outlines; borderless must not hide validation or accessibility.

STORY: Find a bot, hold a conversation, inspect its responsibilities and automation, and configure channels/defaults. Theme changes preserve routes, conversations, unsent drafts, and form state.

FIRST VIEWPORT: Full-height workspace with 272px navigation, readable fluid conversation, and optional 320px details. Desktop side panels have full-height subtle dividers. Details start at 320px and resize from 280px to 560px while leaving room for the conversation. The composer has 24px corners and a subtle filled surface; Send contrasts strongly when enabled. Mobile uses focus-managed drawers and reachable controls rather than permanent columns. Signature interaction: instant state-preserving Light/Dark selection, with reduced-motion-safe feedback.

FORM: User-pinned Soft selection supersedes the earlier direction seed e8a74415. Approved screenshot references are `.impeccable/mocks/soft-light.png` and `.impeccable/mocks/soft-dark.png`. These are actual-app prototypes, not production code or a measured image-generation comp. Implement their component grammar across forms and settings as well as conversations. Do not reproduce prototype annotations in the app.

FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance

## Verification

Check both modes at desktop and mobile sizes; verify pure neutral canvas, subtle sidebar dividers with no other separator borders, filled controls, readable text, keyboard focus, no overflow, and working drawers. Run full regression checks and fixture-backed browser workflows for bot management, conversations, automation controls, channels, settings, theme persistence, and draft preservation. Live providers and packaged Electron require separate evidence; never infer those from mocked integrations.
