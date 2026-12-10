---
name: leclicky
description: Use the LeClicky SDK for voice, vision and screen guidance in a Board integration.
---

# LeClicky

This checkout resolves the SDK through the three `vendor/leclicky` package dependencies in package.json. Run `npm ci` from the Board root. Keep the pinned packages together when updating them.

Use core for events and geometry, web for browser overlays and server for provider sessions. A host that handles private records must authorize the user and validate proposed writes before applying them. Keep provider credentials on the server.

Develop SDK changes in the maintainer's own LeClicky checkout. Run `pnpm build:sdk`, `pnpm typecheck` and `pnpm test:sdk` there before updating vendored packages. Run the Board build and affected integration tests after an update.
