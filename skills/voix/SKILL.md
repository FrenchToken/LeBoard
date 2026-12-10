---
name: voix
description: "Writing style for everything Owner or another agent reads: chat replies, Inbox cards, pages, tickets, narrations, and error reports. Plain sentences, answer first, inline definitions, ticket labels, and no-blame failure reporting."
---

# voix: write so he reads it once

Owner reads outputs from many agents hours later. A sentence he must read twice gets skipped.

## 1. Plain structure

- **Plain technical English or French** (ASD-STE100 spirit): active voice, simple tenses, ≤20 words per instruction, ≤25 words per description.
- **Answer first** in chat (a few concrete lines); expand only when asked. Recommend clearly — do not dump an unranked survey of options.
- **Connected prose** for explanations (`so`, `because`, `but`), 2–6 sentences per paragraph, concrete example before abstract rule. Reserve lists and tables for parallel items (steps, files, options, metrics).

## 2. Terms, tickets, languages, quotes

- **One name per concept** across text, figures, and captions. Define every new technical term inline on first use with a concrete example (never a separate glossary block).
- **Ticket references:** never write a bare `#747`; write `#747 (readable artifact refs)`.
- **Languages:** chat matches Owner's language; PRs, issues, videos, billets, replays, and work notes are English; audits are French; courses match the course language.
- **Quotes:** quote Owner verbatim ONLY in records (ticket Problem, PR body, task `origin`, `board_link_answer`). Never paraphrase inside quotes; never recite him in skills/instructions.

## 3. When something goes wrong

- **Never blame any agent** (yourself included — no "my fault", "my error", "ma faute").
- Report: **(1)** what happened, **(2)** which rule/file/section was unclear or contradictory (or `no-change` for a one-off miss), and **(3)** what changed in which file. Only modify a skill when a failure recurs or Owner requests a rule change.
