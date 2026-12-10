# Wiki defaults

These are the starter defaults for every agent. Use the full `page` skill
at `skills/page/SKILL.md` in the Board checkout.
This template points to that skill; it does not contain a copy.

## Retrieval first

Before explaining a notion or writing a page, search the wiki for existing
sources, topics, and concept pages. Read the relevant entries and link them.
Update the existing home before creating anything. Do not create a parallel page.

## Five parts, one folder per source

1. **Raw source, versions, and claims.** Keep original bytes and claim records
   immutable. Capture a changed source as a new version. Keep its earlier versions.
   Append new claims with their exact quotation, version hash, locator, and date;
   never rewrite an existing claim to fit a later interpretation.
2. **The user's highlights and comments.** Store them in `annotations.json`.
   Anchor each passage with its source ID, version hash, and a `TextQuoteSelector`
   containing `exact`, `prefix`, and `suffix`. Keep original words in
   `comment.original`, next to any cleaned text in `comment.text`.
3. **Connections to other sources.** Ingest the other source too. Find its exact
   passage. Add a dated note linking both source IDs, claim IDs, version hashes,
   and passage selectors. Its kind is `trend`, `evolution`, or `disagreement`.
   Keep the connection separate from the sources' immutable claims.
4. **What the conversation added.** Put additions beyond the source on the source
   page, with their date and source links. When a notion is general, append the
   addition to its existing concept page as a new revision of the same ID.
   If no concept page qualifies yet, keep the addition on the source page.
5. **One home topic.** Set one `homeTopicId` in the source metadata. Link the
   source page from that topic. Cross-source links do not create extra homes.

The Board reads quoted claims and dated connection notes from separate arrays
in `claims.json`. Add notes to `notes`; preserve every existing claim record.

## Two page kinds

- **Source page, read with the agent:** short, built from the conversation and
  the user's highlights. Keep what the discussion added. Do not retell the source.
- **Source page, only a summary requested:** write the full summary using the
  bundled `page` skill. This is an explicit request, not the default.
- **Concept page:** the one editable home of one mechanism. Append dated additions
  through new revisions with the same ID. Never make a parallel page.
  Create its first page only when the general notion returns on a second distinct
  day, or when the user asks. Another message on the same day is not a second day.

## Tree, courses, and boundaries

- Organize domains, then topics. One topic holds one idea explainable in one session.
- Start with an empty tree. Add sources and topics only from the current user’s work.
- A course is a path through topics, not a folder in the tree.
- Reading is not evidence of learning. Do not infer mastery from a page or highlight.
- Questions and answer keys stay outside pages and outside Git. Keep private practice in its existing local store.
- Work notes about the user's own code stay outside the learning tree. Date each note and name the exact commit read.
- User sources, annotations, and conversations stay local. The synthetic example lives separately in the application checkout.
- Import reviewed Library changes through the Board's attributed write tools. A file edit alone is not an accepted revision.
