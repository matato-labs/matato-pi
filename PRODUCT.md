# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

The React interface serves both Electron and the private web app. The desktop wrapper does not imply a separate native design language.

## Users

The primary user is any person who wants an AI assistant to help with daily tasks. The audience is not limited to developers or technical users.

## Product Purpose

Matato Pi helps people complete daily tasks through multiple AI bots. Each bot can have a distinct personality and responsibility. Success means users can delegate work to suitable bots and automate recurring tasks.

## Positioning

The product centers on a team of distinct bots rather than a single assistant. Users can create bots, build automation around them, and let bots communicate and collaborate across multiple channels.

## Operating Context

The current application is a local Pi agent workspace with a shared TypeScript backend, React interface, and SQLite storage. Users access it through Electron or a private web app. The current setup requires an installed Pi CLI and configured provider credentials.

Core workflows include creating bots, holding conversations, configuring automation, and connecting messaging channels. The repository includes Discord and Telegram integrations.

## Capabilities and Constraints

- Preserve distinct bot personalities and responsibilities, automation, bot-to-bot communication, and collaboration across channels.
- Treat assistance with any task as the product ambition, not a guarantee that every task or integration is supported.
- Keep desktop and web on the shared backend, interface, and stored conversations unless a future requirement justifies a change.
- The current API has no user login. Keep access private; public deployment requires a separate security decision and implementation.
- Do not run desktop and web against the same data directory simultaneously.
- Preserve stored data. Never automatically wipe incompatible databases.
- The audience is broad. Specific priority tasks and user segments remain open decisions.
- Specific accessibility requirements remain undecided. A broad audience does not justify assuming technical expertise.

## Brand Commitments

Use the repository's existing product name, Matato Pi. The alternate spelling “Matatoe.pi” in the interview is not treated as a rename request.

Use “bot” for the user-facing concept of an assistant with its own personality and responsibility. Existing code may use “agent” internally.

The user selected Soft: neutral white and dark backgrounds, with contrast through filled components and controls. Workspace sidebars use subtle vertical dividers; the right divider supports desktop resizing. Offer only Light and Dark modes. Preserve visible keyboard focus and clear validation feedback.

## Evidence on Hand

- `src/ui/`: existing interface, routes, and user-facing copy.
- `src/domain/agents/`: bot management.
- `src/domain/automations/`: automation implementation.
- `src/domain/botMessages/`: bot messaging implementation.
- `src/channel/`: channel integrations.
- `README.md`: current setup and private-access constraints.
- `public/favicon.ico`: existing application icon.

No customer proof, measured productivity claims, or guaranteed task coverage were supplied during init. Do not invent them.

## Product Principles

- Design for people seeking daily assistance, not only developers.
- Make each bot's responsibility clear while preserving its distinct personality.
- Support delegation, automation, and collaboration as connected workflows.
- Describe supported capabilities accurately. Do not present broad ambition as guaranteed execution.
- Preserve private access and user data under the current architecture.
