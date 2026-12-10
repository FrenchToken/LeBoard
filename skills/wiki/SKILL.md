---
name: wiki
description: "Maintain Owner's single concept reference (wiki entries: L'idée, Vu dans, Dans tes mots, Lignée) and dated source claims. Load before creating/enriching a wiki entry, ingesting an external source, adding page notes, or answering a topic the Board already tracks."
---

# wiki: one entry per concept, dated claims behind it

Keep one canonical entry per concept and dated verbatim claims from every source. Step pages, recalls, and cards link the entry instead of re-explaining the concept.

## 1. Two layers & ownership

- **Knowledge base vs. his wiki:** The knowledge base holds all stored sources, claims, and pages. Agents read all of it and flag *"not read by you yet"* when citing unseen material. **His wiki** shows only concepts he personally went through (with how he met them).
- **One entry per concept:** Always search by concept id and enrich the existing entry — never create a parallel page.
- **Tutor owns structure:** New entries (proposed only when a notion recurs on a 2nd day or he asks, ≤1 approval card/day), merges, splits, and moves go through the Tutor. Other agents propose `Vu dans` lines and claims.
- **His words stay his:** No agent ever writes in `Dans tes mots`.
- **No questions on entries:** Practice questions live on course steps (`cours`), never on wiki entries.

## 2. Entry sections (exact order)

1. **`L'idée`**: The mechanism explained once on one small real example + one crisp figure (`montrer`). Link prerequisites to their own entries.
2. **`Vu dans`**: Dated one-line entries per source, how he met it (original vs explanation vs work session), and exact link (never a raw `claude.ai` link).
3. **`Dans tes mots`**: Only Owner's own text written after a dated pass (with help level noted).
4. **`Lignée`**: 3–5 dated primary sources from origin to today (1 line each on what changed), ending with `Aujourd'hui (vérifié le <date>) : …`. For agent harnesses, cite `repo@sha path` from the reference checkout the user configured. Check existing source notes under the configured learning root before adding another.

Mark meaningful additions clearly; correct or retract rather than silently deleting history.

## 3. Ingesting sources & dated claims

- **Before answering a tracked topic:** Check stored claims/notes and cite with date + speaker (*"on 29/10/2026 DeepMind said X"*).
- **Claims (2–5 per source; 1 for a short post):** Verbatim quotes (never paraphrase inside quotes), `statedAt` date (or `null`), `kind` (`observed | forecast | opinion | unknown`), concept ids, and 2–4 keywords.
- **Notes (only when warranted):** `good-to-know`, `suspicious`, `counter-argument`, `controversial`, `partly-true`, `evolution`, `disagreement`, `trend`. Every critical note MUST link concrete counter-evidence (otherwise downgrade to `good-to-know` or drop). Compare two claims ONLY when object, metric, scope, period, and conditions match.
- **Practice map:** If a source prescribes agent/engineering workflows Owner uses, map each prescription against our current rule and surface real gaps for him to decide.
- **Page passage notes:** Use `board_page_notes` (`action: note`) with exact `quote.exact` copied from the prose. Never read or quote purged batches or raw transcripts.
