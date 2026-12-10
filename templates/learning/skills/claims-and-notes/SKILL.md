---
name: claims-and-notes
description: Record what a source claims (dated, quoted, linked to its concepts) and write proactive notes (good to know, suspicious, counter-argument, controversial, partly true, evolution, disagreement, trend). Use at ingest of a source, before an answer on a known topic, and when a new source disagrees with what is stored.
---

# Claims and notes

Keep claims and notes in one plain file: `knowledge/claims.json`. Create it on first use as `{ "claims": [], "notes": [] }`. No Board code reads this file. It works alone, so you do its checks yourself.

## Records

**Claim**

```json
{"claimId":"c-0001","sourceId":"source-example","sha256":"<version hash>","locator":"section 2","quote":"Latency fell to 40 ms.","speaker":"Example Lab","statedAt":"2030-01-15","concepts":["caching"],"keywords":["latency","cache"],"author":"tutor","addedAt":"2030-02-01","kind":"observed","value":{"number":40,"unit":"ms"}}
```

- `quote` is an exact substring of that source version. `bin/ingest.py` stores versions at `knowledge/sources/<id>/versions/<sha256>.md`. Search the file for the exact text. If it is not there, do not store the claim.
- `statedAt` is the date the source states, not the ingest date. Use `null` if the source gives none.
- `kind` is optional: `observed`, `forecast`, `opinion` or `unknown`. It comes from the sentence and its context, not from what is missing. `value` is optional.

**Note**

```json
{"noteId":"n-0001","kind":"good-to-know","text":"Re-check after the next release.","claimIds":["c-0001"],"sourceIds":["source-example"],"links":[],"author":"tutor","at":"2030-02-01","status":"open"}
```

- `kind`: `good-to-know`, `suspicious`, `counter-argument`, `controversial`, `partly-true`, `evolution`, `disagreement` or `trend`.
- `status`: `open` or `resolved`.
- Append only. A new note that revises an old one names it in `text`. Do not edit a note in place.

Search with a plain text search of the file: by concept, keyword, source, speaker, author or date. Use no time window.

## At ingest of a source

1. Write 2 to 5 claims: the sentences a reader would want to find a year later. Never paraphrase inside `quote`.
2. Give each claim its concepts and 2 to 4 keywords.
3. Write a note when something deserves it, and none when nothing does. Never invent a critique. A `suspicious`, `counter-argument`, `controversial` or `partly-true` note names its reason and links the counter-evidence. Without evidence it is `good-to-know`.
4. For an essay that dates fast, add a `good-to-know` note with a re-check date and what to look for.

## Before an answer on a known topic

Search the file for the topic. Cite what you use with its date and speaker: "On 2030-01-15, Example Lab said X." A decision about the user's plan is not a topic answer.

## Comparing claims

Compare only when you have, for both claims, the object, the measure, the scope, the period and the conditions. Take them from the quotes. If one is missing, say which.

| Case | Note kind | Rule |
|---|---|---|
| Same object, measure, scope, conditions; different periods | `evolution` | "100 MW in March, 120 MW in April" is a change, not a conflict. |
| All the same, with different values or opposite statements | `disagreement` | Give both quotes and both dates. Give no verdict on who is right. |
| Object, measure, scope or period unknown | no comparison | Say "undetermined: <field> unknown". |
| All the same except the conditions | no comparison | Say "undetermined: different conditions (<key>)". 100 requests/s at batch 1 and 400 at batch 8 do not disagree. |
| A forecast with an explicit criterion (object, measure, scope, threshold, deadline) and a comparable observation at the deadline | `evolution`, text "forecast held" or "forecast failed" | A forecast with no criterion never resolves. Announced only: still pending. |
| Several documents with one origin | no `trend` | Count distinct known origins. An unknown origin is never independent. |
| 3 or more claims from 2 or more distinct known origins within 90 days, same object and direction | `trend` | Write "convergence in the sources we follow". List the claims. |

A re-check date triggers a search for new evidence. It changes no claim and no note.

## Self-test before you store a note

Delete the note if it is one of these errors:

- An evolution written as a disagreement.
- A disagreement with a missing scope.
- A forecast "held" with no criterion.
- A trend built on one origin.
- A `suspicious` note with no link.

## Threads on a Board page

The user can highlight or comment on a page. Use `board_page_notes` for these threads. They live on the Board, not in `knowledge/claims.json`.

- `waiting` finds the threads that wait for you. Check it at the start and the end of a turn.
- `read` with `pageId` reads a page's notes.
- `reply` with `requestId`, `noteId` and `text` answers in the thread. Never answer only in chat.
- `note` with `requestId`, `pageId`, `kind`, `text` and an optional `quote` adds your own note. It uses the eight kinds and the evidence rules above. `quote.exact` is copied from the page prose.
- `edit` with `noteId` and `text` fixes your own note.
- If a comment changes the page, publish a new version, then reply with what changed.
