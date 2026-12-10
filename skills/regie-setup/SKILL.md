---
name: regie-setup
description: "Discover a new user's local tools and repos, configure La Régie safely via `npm run setup -- config set`, and prove the Inbox question loop."
---

# regie-setup: configure La Régie for a new user

Run after install inside the repo or installed app. Read existing config first, then write missing keys ONLY via `npm run setup -- config set '<json>'` (refuses overwriting existing values; inspect `server/config.ts` for valid keys; default roots `~/Regie/learning` and `~/Regie/memory`).

## 1. Discover before asking

- Inspect bounded Claude/Codex session metadata for repo paths & Git origins (never recursively read unrelated private files).
- Check `gh auth status` (if present, inspect accessible repos/projects), `claude mcp list`, and system timezone (`Intl.DateTimeFormat().resolvedOptions().timeZone`).
- Ask ONLY what discovery cannot determine: display name, language, target GitHub board (if ambiguous), optional learning goals, and whether to enable Coach/Tutor (`personal.agentsEnabled`, default `false` until chosen).
- Write discovered settings together, report conflicts without bypassing validation, and re-run `npm run setup` after root changes to seed templates.

## 2. Prove the loop

After MCP reconnect, send 1 short setup question via `board_ask_human` (fresh UUID `requestId`), wait via `board_await_answer` in the same session (keep pending tokens private), and report success only after receiving the real answer.
