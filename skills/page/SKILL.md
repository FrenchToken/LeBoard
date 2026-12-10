---
name: page
description: "Write and publish a La Régie page Owner reads: billet (explainer), source (paper/talk summary), audit (comparison/decision study), or replay (real run trace). Also load to publish any native document (`board_document`) or HTML page (`board_publish_artifact`). Not for decision cards (`ask-owner`), course steps/practice (`cours`), or wiki entries (`wiki`)."
---

# page: write a readable Board page, then publish it

A page lives on the La Régie and is read hours later with the chat forgotten. It succeeds when Owner can explain the mechanism, evidence, or recommendation from one concrete case and knows how far to trust every claim.

## 1. Core rules

1. **Exact words, zero padding (`voix`).** State the question, ground it in one real case, define new technical terms inline at first use, and stop when the point is clear.
2. **Visuals follow `montrer`.** Prose or table first; add static semantic SVG figures or charts wherever structure or quantities read faster drawn; animate only if the Still Test passes (0–2/page).
3. **Source every claim in place.** Put clickable links inside the sentence making the claim. Mark missing numbers `Not measured` and name any source you could not open.
4. **Recommend clearly.** On decision/audit pages, compare options side by side (one row per criterion), state your recommendation, what it rests on, and what would change your mind.
5. **One topic = one page.** Check existing pages first (`GET /api/artifacts` or `GET /api/pages`). Update the existing `id` with a short `note` on what changed — never create duplicates or leave "coming next" stubs.
6. **File cleanly (Space + Subsection).** Never dump into `No project`. Inspect Spaces (`board_project list`) and Subsections (`GET /api/library/folders`), reuse what fits by goal/domain (Space) and company/sub-topic (Subsection via `folderPath`), and split overgrown folders (>12 pages).

## 2. Four page kinds

| Kind | When to use | Spine |
|---|---|---|
| `billet` | Explain how/why a mechanism works | Question → real case & problem → causal chain + visuals → limits |
| `source` | Summarize an external paper, post, video, or talk | TL;DR → core model & real numbers → critique & open questions |
| `audit` | Project study, state of the art, or architecture choice | 3-sentence recommendation → criteria → sourced evidence → side-by-side table → objections |
| `replay` | Trace one real run across hops/stores | Run record → system map → hop-by-hop state → fault case → takeaway |

## 3. Container & publishing

- **CRMs, Contact Lists, Startup Trackers & Interactive Tables (`board_collection`):** NEVER publish a static HTML artifact for a CRM, co-founder pipeline, startup/salary tracker, or filterable directory. Use **`board_collection`** (`preset: "crm" | "cofounders" | "startups" | "hiring" | "custom"`, `upsert_records`, `update_schema`) so Owner gets a live editable quiet-monochrome expandable table + Kanban board + 1-click `Done` + direct agent actions at `http://127.0.0.1:47831/collections/<slug>`.
- **Default — Native Document (`board_document`):** Use for billets, sources, audits, and courses. The Board owns theme, TOC, search, and inline editing.
  - `action`: `publish` (whole doc), `section` (replace one heading section), or `get` (read `revision` first before updating via `expectedRevision`).
  - `document`: `{ "schema": "master-board.document/1", "lang": "fr|en", "lead": "...", "blocks": [...] }`.
  - Block types: `heading` (level 2/3, stable `id`), `text` (Markdown, no headings/raw HTML), `aside`, `image`, `video`, `interactive` (self-contained HTML/SVG figure using Board CSS vars), `model3d`.
  - Required fields: `title`, `project` (configured id, `learning`, or `none`), `topics` (1–3), `purpose` (`explain|teach|consolidate`), `origin` (`work|external`), `summary` (1 sentence), `outputKind` (`blog-post|source-page|audit|debrief|course-step|other`). Assets ≤8 MB (keep video ≤5.8 MB).
- **HTML Page (`board_publish_artifact`):** Use ONLY for interactive replays sharing cross-section state, videos, or a local project's Home/Audit tab (`board_project` `home` / `audit`).
  - Keep background transparent (Board CSS vars), no duplicate TOC, no theme toggle, no end-of-page feedback bar (the Board adds it).
  - Required: `title` (≤10 words, claim or question), `project`, `purpose` (`explain|teach|decide|consolidate`), `origin` (`work|external`), `reason` (`asked|resource|question|course` — immutable after create), `filePath` or `html` (≤8 MB).
  - Add `answers` (<15 words), `localProject`, `folderPath`, `outputKind`, `note`, `ticket`, `teaches`, `localOnly: true` (mandatory whenever real captures or personal data appear).
  - CLI fallback (no MCP): `node "$HOME/Library/Application Support/Master Board/app/scripts/artifact.mjs" publish --title T --project P --purpose U --origin O --reason R --file /abs/page.html --answers "Question"`.

## 4. After publishing

- Share the Board URL returned (`http://127.0.0.1:47831/artifacts/<id>`), never a raw file path.
- Keep heading `id`s stable on updates so the Board highlights only changed sections.
- Handle reader comments via `board_page_notes` (`waiting` → `reply` concise ~80 words; for "Change it now", claim `working`, republish same `id`, then `settle`).
