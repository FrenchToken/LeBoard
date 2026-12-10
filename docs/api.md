# Local API contract

Learning projections, workflow inventory and shared terminals use
[`shared/personal.ts`](../shared/personal.ts) and
[`shared/terminal.ts`](../shared/terminal.ts). See the
[integration contract](learning-and-workflows.md#api).

## Display configuration

`GET /api/display-settings` returns `BoardDisplaySettings` from
[`shared/board-settings.ts`](../shared/board-settings.ts): the owner display name,
IANA time zone, configured projects, and learning display metadata. The browser
loads this read-only projection before mounting. It starts no routine.
`projects: null` retains an older installation's classification; an empty array
is an explicit empty project list. See [new-user defaults](new-user-defaults.md)
for the setup keys and compatibility step. Existing records keep their stored
identities and timestamps.

## Shared display preferences

`GET /api/display-preferences` returns `{values: null}` before the first import, then `{values: {...}}`.
The values use the browser keys and serialization from `shared/display-preferences.ts`.
Only theme, shape, sidebar placement/order and the saved Today, Inbox, Work, Library and Notes display choices are accepted.
Search text, content, drafts, privacy choices and unrelated browser settings are excluded.

`POST /api/display-preferences` accepts `{values: {...}, initialize?: boolean}` with the normal local browser mutation headers.
`initialize: true` imports the first browser's valid local choices only while the server has none.
The check and write use one SQLite transaction. An empty import also completes initialization.
Later calls patch only the supplied keys. Changes to different keys are retained; the last save wins for the same key.
`null` resets one key to its UI default. Unknown keys and invalid values return HTTP 400.
Observers can read but cannot import or save, through either the cookie or `?observer=1`.

The inline theme/shape cache in `index.html` paints immediately. Server choices load before pages mount.
Every load or browser refresh reads them again. Preference synchronization never reloads a page.
Failed reads keep the local display available. Failed saves remain pending and use the existing navigation Retry flow.
An old build shows a Reload notice through the existing build header and live stream. Its explicit reload saves pending writes first.

## Attributed knowledge changes (C8)

See [the C8 contract](knowledge-change-log.md) and [`shared/knowledge-changes.ts`](../shared/knowledge-changes.ts).
`board_knowledge_write` uses `POST /input-api/knowledge/write` with native caller confirmation.
`board_knowledge_changes` uses `POST /input-api/knowledge/changes` for the shared metadata-only read.
Connected agents can use `POST /agent-api/knowledge/changes` with the same entity, actor, and time filters.
One transaction accepts the revision, event, and replay receipt. Import files never override accepted data without an attributed command.

The local UI reads `GET /api/knowledge/changes?limit=50&before=<sequence>` for the Progress activity feed.
The response is `{events, nextBefore, hasMore}`. `limit` defaults to 50 and accepts 1–100.
Events follow descending journal sequence. `before` is an exclusive positive sequence cursor; omit it for the newest page.
Continue with `nextBefore` while `hasMore` is true. The final page returns `nextBefore: null`.
Equal timestamps and newly appended events do not shift older pages.

Each event contains only `{eventId, at, actor:{role, agentName, provider}, entity:{kind,id}, op, revisionAfter, reason, target}`.
`target` is a local URL or `null`. Topic and learning-layer events use `/apprendre/savoir/<id>`; paths use `/apprendre/savoir?path=<id>`.
Done events link to the path from their accepted revision. Artifact events use `/bibliotheque/<id>`.
Additions and figure observations use that artifact route only when their accepted revision names an `artifactId` owner.
A retraction can use its previous revision's owner. A cited source is never treated as the changed entity's owner.
Other entities have `target: null`. URL identifiers are encoded.

The projection excludes native session IDs, request IDs, previous revisions, sources, diagnostics and all entity content.
Event reasons follow the existing C8 rule: short public change notes, with no hint, answer, solution or reference text.
The endpoint uses the existing local `/api` read guard and `Cache-Control: no-store`; agent reads remain unchanged.

## Theme tree and paths (C1, C4, C6)

See [the step 3 contract](library-tree-paths.md) and [`shared/library.ts`](../shared/library.ts).
`board_library` imports the Tutor's tree and paths, converts legacy courses, exports accepted JSON and records step completion. Its read action `state` (#497, `concepts`: 1 to 20 ids, titles or aliases) returns per concept `{id, name, known, degree 0-4, degreeName, decidedBy (none, read, board-answer, night-recall or mock; `boardLabel`, the old result label, only with board-answer), evidence: {kind, at, link} | null, prerequisites: [{id, name, degree}], near?}`; the mapping is `shared/concept-degree.ts`. It reads `ConceptStates.degrees` and writes nothing; no page text. `degreeName` is the name he sees (Not known, Seen or tried and not passed, Passed with help, Passed, Passed alone). Its action `evidence` (#497 phase 2, only the Tutor, `POST /input-api/library/evidence`) records 1 to 50 mock-interview results (`records`) and, since #526, 1 to 10 round summaries (`rounds`, one of the two at least) in the tables `concept_evidence` (`server/concept-evidence.ts`) and `mock_rounds` (`server/mock-rounds.ts`): refusals `CONCEPT_EVIDENCE_TUTOR_ONLY`, `CONCEPT_UNKNOWN` (nothing written), `CONCEPT_EVIDENCE_INVALID`. A mock record decides the degree when it is the latest unaided graded attempt, and then `evidence` is `{kind: 'mock', at, link: ref}`.
Writes use `POST /input-api/library/write` with C8 actor confirmation. Reads and exports use `POST /input-api/library/read`.
Use the library command for topics, learning layers, paths and done events; the generic C8 writer refuses new writes to these entities.

- `GET /api/library/tree`: accepted tree, radar axes, aliases, revision and file diagnostics.
- `GET /api/library/topics/:id`: topic by ID or old concept alias.
- `GET /api/library/paths`: accepted path summaries.
- `GET /api/library/paths/:id`: steps, references and done state per step.
- `GET /api/library/resolve?courseId=...&artifactId=...&questionId=...&revision=...`: old course location to topic or path step.
- `GET /api/library/export?target=tree` or `?target=path&id=...`: accepted document, JSON text and hash; no file write.

The resolver preserves question IDs and explicit artifact revisions. It reports ambiguity instead of moving or copying questions.
Imports and completion never change competence levels. Files remain import/export surfaces, with SQLite as the authority.
Topics accept optional `questionIds` as qualified `"artifactId:questionId"` references, validated against each named native document during import.
The question's document can differ from the home. Bare IDs are refused with a diagnostic naming the topic.
HTML page IDs are also valid homes and may map questions from native documents. The resolver accepts `artifactId` alone for these homes.
Its page result is `{kind:"page", pageId, url:"/artifacts/<id>", ref:{artifactId}}`; an explicit retained SHA adds `revision` and pins `url` with `?v=<version>`.
For migrated courses, the existing course API projects order and `next` from the accepted path; see the [compatibility rules](library-tree-paths.md#legacy-courseview-compatibility).

### Read model per concept (#409 D)

- `GET /api/concepts/state?ids=a,b` (1 to 60 ids, else `CONCEPT_STATE_IDS`): per id, `topic`, `read` (`seen`, `unmeasured` or `never`, with the page or document, its `title` and the region's `heading`), `earlier` (an old reading of a version that named the concept), `result` (the last answer: label, verdict, help, kind, date, `where`), `keyRead` and `prerequisites` with their source. It writes nothing: no delivery or review reconcile.
- `GET /api/concepts/degrees?ids=a,b` (1 to 20 topic ids or names, else `CONCEPT_STATE_IDS`): the degree read of `board_library` action `state` for the Board app (#497): degree, `decidedBy` (no `label`), evidence, prerequisites, `earlier` with `earlierLink`, and `ownerClaim`. `ownerClaim` is returned only to the owner's Board app (not to an observer, a tool token or an unmarked request).
- `GET /api/mock-rounds` (#526): `{rounds: [...]}`, newest first. One row per (interview, round) that has a summary (written by `board_library` action `evidence`, field `rounds`, table `mock_rounds`, `server/mock-rounds.ts`) or at least one evidence record. Row: `mock` (the id of the mock interview; not `interview`, a key the observer filter renames), `round`, `at` (the summary's, else the latest record's), `summary` (true when the Tutor wrote one), `scores` (`[{name, score 0-4}]`, never averaged, or null), `gaps` (short lines, or `[]`), `secondGrader` (`{agreed}` or null), `ref` (the summary's, else the most frequent record `ref`), `questions: {posed, pass, partial, fail}` (distinct question ids; a question counts by its worst result), `notPassed` (the concept ids with a partial or fail record). The same (interview, round) written again replaces its summary. For an observer a row is masked unless its `ref` is an `/artifacts/<id>` page that the evidence-link rule (`observerLink` in `server/app.ts`) shows: a masked row keeps `at`, `summary`, `questions` and `masked: true`; `mock`, `round`, `scores`, `secondGrader`, `ref` are null and `gaps` and `notPassed` are empty.
- `POST /api/concepts/claim` `{concept, claim: knows | does-not-know}`: his own « I know this » / « I do not know this » on a tree topic. Owner action only (`OBSERVER_READ_ONLY`, `INVALID_ORIGIN`); `CONCEPT_CLAIM_UNKNOWN` for a non-topic. A claim is not evidence: it never changes the degree. The other claim replaces it.
- `assumes: [{concept, degree}]` on `board_publish_artifact` and `board_document` publish (#497): what the page assumes he knows. At most 8, concept a tree topic id (`ASSUMES_CONCEPT_UNKNOWN`), degree 0 to 4. Stored on the page version / in the document revision; omitted keeps the last list, `[]` clears it. The reader shows « Written for: ... » under the title.
- Evidence ids (`result.evidence`: attempt, review and Inbox card ids) go only to a request that passes the Board's owner check (`ownerOnly`: no observer, the Board's Origin when one is sent, `X-Master-Board-Action: local`), with `Sec-Fetch-Site: same-origin` and no tool token. Other callers get labels and dates.
- Trust model (Board manager decision, 18/11/2026): every process on the loopback is trusted, as for the whole Board API (other routes already return answer ids). The marker and `Sec-Fetch-Site` check is a browser-context filter against third-party sites, not authentication. A local program can send these headers; no session authentication is added.

## Agent input

See [agent questions](agent-input.md) for lifecycle and native qualification.
`shared/attention.ts` defines the card and answer contracts.

- `GET /api/requests` → `AttentionSnapshot` with requests, source coverage, and transmission incidents.
- `GET /api/requests/:id` → `InputRequest`.
- `GET /api/requests/:id/draft` → human `PartsDraft`, separate from the agent-visible request.
- `POST /api/requests/:id/draft` `{revision,contentHash,part:{id,choice?,text?,skip?}}` → merged `PartsDraft`.
- `POST /api/requests/:id/answer` → updated request. Requires `AnswerInput`, including revision, content hash, and stable request ID.
- `GET /api/requests/:id/revisions` → authored documents by revision, newest first.
- `POST /api/requests/:id/clarify` `{requestId,revision,contentHash,text}` → updated request after native acceptance.
  A repeated identity keeps the same text. The exact asker receives the request.
  Dispatch failure remains visible in `clarifications`; it never answers the card.
- `POST /api/requests/:id/close` `{revision,contentHash}` → dismissed request.

Cards can add `content` blocks and a `decision` comparison. See [Inbox content](agent-pages.md#inbox-cards-free-content-and-system-decisions).
An answer can include `decision: {opened,openedBeforeChoice,pickedBeforeReveal,revealed}`.
The server validates lens IDs and records the authored scenario, agent pick, and references.
These observations support the Library decision log. They never change a learning level.

A parts card accepts 2 to 8 questions in `document.parts`. Send requires an answer or an explicit skip for each part.
The saved answer includes `parts: [{id,choice,label,text,skipped}]` in question order.
Drafts bind the revision and content hash. Revisions retain unchanged parts and clear changed parts.
See [the example and limits](agent-input.md#several-questions-in-one-card).

A practice card (#350) carries `document.practice` (`shared/practice.ts`). `/input-api/ask` and `/input-api/revise` refuse it with
`PRACTICE_TUTOR_ONLY` (403, any caller but the Tutor's role), `PRACTICE_NEEDS_PAGE` or `QUESTION_PRACTICE_NO_CONTEXT` (400).
See [practice questions](agent-pages.md#practice-questions-live-in-a-course-page-350).
- `GET /api/practice/last-seen?ref=<Board link>` (up to 12 `ref`) → `{lastSeen: {[ref]: ISO time | null}}`: the latest of the page's last opening and his answers to cards that link it.
  `board_document` `get` returns the same `lastSeen` for its document.

Inbox shows unresolved transmission incidents in `/inbox?tab=undelivered`, with their causes in plain words.
These records have no answer controls. Private titles are masked with `shared/private-text.ts`.
`/inbox?group=practice` selects practice cards. `/inbox?where=native` selects native-only requests.
The Inbox badge and You owe count share the same decision rows. Practice has a separate quiet count.
- `POST /api/agents/:id/archive` `{archived}` → local archive preference.
- `PATCH /api/agents/:id/preferences` `{titleOverride?, pinned?, promoted?}` → `{preferences, canonicalId}`. A nonempty partial update; `null` restores the native title.

The separate `/input-api` requires a local tool credential and native caller evidence or a confirmed question token.
It cannot submit human answers. Native permissions cannot be approved through the generic answer API.
Version 2 helpers negotiate deferred attribution through `X-Master-Board-Input-Version: 2`.
Only the tool response exposes its private question token. Public requests never contain tokens.

## Artifacts (agent HTML pages)

`GET /api/pages` lists pages, newest first. `GET /api/pages/:id` returns one page with its versions and content URLs, `readVersion` and, #450, `since: {version, at} | null`: the version the reader compares with. Opening a newer version keeps the one he had read as `since` until he catches up: `POST /api/pages/:id/caught-up {version}` (sent when the end of the page comes into view) or `POST /api/page-record/read` with `read: true` on `page:<id>` drops it. `at` is when he first read that version (a read before #450: his last opening, or null).
`POST /artifact-api/publish` takes `{source:{provider,sessionId,path},input}` with the input tool credential, up to 8 MB of HTML. `input.localProject` (optional) links the page to a [local project](#local-project-home-193).
`input` can hold `answers` (the question the page answers, at most 140 characters) and `replaces` (the id of the page it replaces). Both are written as facts, never in the page version.
The reply adds `filed: {space,tier,subject,why,url}` and, when needed, `warnings`. A status is accepted and filed out of sight.
Agents call it through `board_publish_artifact`. See [agent pages](agent-pages.md).

`POST /artifact-api/document` takes `{source:{provider,sessionId},input}` with the input tool credential. Agents call it through `board_document` (#314).
`input.action` is `publish` (a whole `master-board.document/1` with `title`, `project`, `topics`, `assets` and, over an existing document, `expectedRevision`), `section` (`id`, `sectionId`, `blocks`, `expectedRevision`) or `get` (`id`).
The reply is `{id, revision, changed, url, section?}`, or for `get` `{id, title, revision, url, document, sections}`. Refusals: `DOCUMENT_INPUT`, `DOCUMENT_SCHEMA`, `DOCUMENT_ASSET`, `DOCUMENT_EXISTS` and `DOCUMENT_STALE` (409, with the current `revision`), `DOCUMENT_SECTION_NOT_FOUND`.
`GET /api/artifacts/:id` adds `sectionEdits`: per heading id, `{by:{provider,sessionId}|null, owner, at}`.
`POST /api/artifacts/:id/sections/:sectionId` (browser only) takes `{markdown, expectedRevision}` and replaces the text of a text section. A stale revision is refused with 409 `DOCUMENT_STALE`, the current `revision` and the section's current text in `theirs`.

`GET /api/catalogue` → `{entries,paths}`: every entry of both stores and every Learn path, each with its shelf (`space`, `subject`, `tier`, `kind`, `reason`, `line`), and `key`, `store`, `id`, `title`, `summary`, `at`, `read`, `url`, `hasVideo`, `ticket`, `subjectTicket`, `otherTicketRefs`, `pullRequests` (a document's `pull-request` links, each `{ref, title, ticketId: null, url}`), `creator`, `openCards`, `replacedBy`, `startHere`, `isLesson`, `opensInLearn`. It reads no page body. A private entry says `space: "private"`; the client keeps it out of every other view.

Each entry also exposes `private`, `lenses`, `topics`, `domains`, `project`, `purpose`, `origin` and `lead`.
HTML pages expose `publicationReason` (`asked`, `resource`, `question`, `course`, or null for older pages).
This preserves the publisher's declaration separately from the derived shelf `reason`.
Library folds temporary pages into Answered seven days after their last change, unless an open card links them.
This is a display rule. It changes no stored page, answer, reading state or URL. Search includes folded groups.

Library's Origin column uses `initiative`: `asked`, `pushed`, or null when undeclared. This does not change work/external `origin` or placement.
HTML publishers and native document manifests accept optional `initiative`. The existing `asked` and `resource` publication reasons also establish `asked`.
Legacy pages with no such evidence remain Unknown. A user classification takes precedence over later publication metadata.

`POST /api/catalogue/actions` accepts `{requestId,keys,action}`. `requestId` is a UUID; `keys` contains 1–200 distinct public page or document keys.
Actions are `archive`, `keep`, `restore`, `asked`, and `pushed`. The response is `{entries,undoId}`.
Archive saves `archivedAt`. Keep saves `kept: true` and prevents automatic expiry; it does not reverse an explicit archive.
Restore clears `archivedAt` and an old explicit quiet-tier override. Open requests remain visible in the active list.
The action is atomic and idempotent by request ID. Private, missing, and observer targets are refused before any write.
`POST /api/catalogue/actions/undo` accepts `{undoId}` and returns the current entries. Receipts survive restart.
Undo restores the prior facts exactly, without touching page versions, dates, reading progress or URLs. A later fact edit produces HTTP 409.
`lenses` contains any of `work`, `learning`, `resources`. It is computed from declared facets, never title words.
`lead` is `{provider, sessionId, label?}`. Session ids use the Board identity (`provider:nativeId`).
New publications save the nearest recorded role through `spawnedBy` and main-agent bindings, or their creator.
Private entries have empty lenses, topics and domains, and no lead.
`space` remains a derived compatibility field for older clients and note routing. Old non-private filing spaces no longer decide placement.

Optional query filters are `lens`, `domain`, `topic`, `project`, `lead`, `creator` and `type`.
Filters combine with AND. `lens=all` excludes private entries, as every other lens does.
`topic=none` means no known topic. `domain=none` means no radar domain.
A `lead` filter includes that lead's sub-agents. `creator` selects one exact session.
`type=pr` selects PR explainers; there is no Pull requests tab.
For example, `?lens=learning&domain=harness&topic=sandbox` and `?lens=work&project=atlas&topic=sandbox` can return the same address.
The unfiltered endpoint retains private metadata for its direct, masked reader. Private entries never contribute to a library count.

`POST /api/catalogue/facts` accepts `{key, topics}` with zero to three shared topic ids.
This writes an Owner fact without changing a page version or date. Later publications and migrations preserve it.
Private entries and observers are refused. Legacy `{key, place}` calls remain accepted and are translated to facets.
The browser remembers its last lens and filters in local storage. A storage failure keeps the view usable for that visit.

Entries also expose `needs` (`nothing`, `read`, `answer`, `decide`, or null for older entries).
This declaration is separate from filing and reading state.
`openCards` contains each unresolved canonical request once, even when its text repeats a link.
Cards, pages and registered documents accept optional `importance: "important" | "not-important"` and `learning: "high" | "low"`.
For `board_ask_human`, put these fields in `document`. `board_ask_ticket` and `board_publish_artifact` accept them directly.
Blockers and decisions default to important. Teaching and participation default to high learning.
Other items default to not-important and low learning. Explicit values take precedence.
Historical content uses the same defaults without rewriting its content, hashes or read records.
Omitting fields on a page republish preserves its declarations.
A card can also declare `learning: "none"` (#111): no learning at all. It lists with low learning, stores no competence,
and the Tutor never consolidates its answer. `board_ask_ticket` needs `competence` only when learning is high
(explicit, or the participation default). With low learning it is optional; with none it is never stored.

### Decision pages and the safety net (#111)

The Inbox lists only cards. `board_publish_artifact` with `purpose: "decide"` and no `card` returns this warning
when no card links the page yet: "Owner will not see this. Post a card with board_ask_ticket that links this page."
It is a warning, not a refusal, because the card often follows the page.
Each minute the service checks decision pages. A page with a creator session and no card 5 minutes after its
first version gets one Board card, « Ton go sur une page », asked for that creator (`pageGo: {pageId, version}`).
His free-text answer goes to the creator through the normal answer delivery. A later card that links the page
deletes the open, unanswered safety-net card, so the Inbox shows one item. An answered safety-net card stays.
The safety net covers only pages first published after it started. The start is written once in `page_go_state`.
A database that already holds safety-net cards starts at `2026-11-12T16:27:00Z`, when the net first ran.
Any other database starts at its first sweep. At startup, a one-time cleanup deletes the unanswered safety-net
cards whose page was first published before the start. Answered, closed or deleted cards and normal cards stay.
The cleanup records that it ran (`cleanup-1`) and never runs again.

### Chat and card answers (#111)

An important question can be asked in the agent's chat and as a card. `board_link_answer` links a plain chat
message or the result of the agent's own chat question tool (Claude `AskUserQuestion`, Codex `request_user_input`).
For a tool result, `quote` must match a label he chose or text he typed, never only the question text. The link
stores `chatAnswer.via: "chat-question"` and closes the card. When he answers the card first, the Board closes the
same agent's open chat question that was asked after the card with the same text, and delivers the card answer.

Inbox rows use four groups, in order: Important × High learning, Important × Low learning,
Not important × High learning, Not important × Low learning. Empty groups are hidden.
Coach rank orders rows inside each group. Inbox breaks ties by oldest request, or latest event on settled tabs.
The Library does not use these groups (#443): its tree orders pages newest first, and its Table by the selected column.
Its existing retention sections remain available in Table.

An entry's optional `priority` is `{rank, reason, importance?, learning?, by:{provider,sessionId,role:"coach"}, at}`.
Private entries have no priority in the catalogue response.

`POST /artifact-api/catalogue/rank` takes `{source:{provider,sessionId},input:{key,rank,reason,importance?,learning?}}` with the credential of a running Coach turn. The shared publishing credential is refused, whatever session it names (`CATALOGUE_COACH_RUN_REQUIRED`). Without a rank, the list uses its fixed fallback order.
Only the current configured Coach can write a rank.
The managed `board_rank` tool uses this route. Keys include `input:<question UUID>`, `page:<id>` and `artifact:<id>`.
Coach matrix overrides live with the rank. Author revisions and publications cannot overwrite them.
Later rank changes preserve omitted matrix overrides.
`rank` is an integer from 1 to 999. `reason` is one line, at most 240 characters.
The receipt is `{key,priority}`. Ranking changes no page date, version, filing or read state.
Unknown entries return 404. Private entries, other roles, browser origins and observers are refused.

Publishing accepts optional `needs`. Omission preserves an existing declaration; otherwise it means reference (`nothing`).
The publication budget admits three new actions per Europe/Paris calendar day, across all publishers.
Updating an active action or retrying the same admission uses no extra slot.
A further page still publishes, with `needs: "nothing"` and `attention.status: "deferred"` in its receipt.
`attention` also gives `requested`, effective `needs`, `day`, `limit`, and a plain message.
There is no automatic next-day promotion. The Coach can schedule a later publication with an explicit action.
Canonical open requests remain visible regardless of a publication deferral.
`GET /api/catalogue/search?q=&scope=` → `{results:[{key,score,snippet}]}`: full text across both stores, bodies included, ranked by BM25 with no diacritics. It leaves out private entries unless `scope=private`, which reads those alone. Records are returned; the client lists them apart.

### Page-end records

Pages and documents share page-end controls. Their keys are `page:<id>` and `artifact:<id>`.
A page version is its decimal version number. A document version is its immutable revision hash.
The server refuses missing entries and unknown versions before recording a change.

`GET /api/page-record?key=page:<id>` returns the record described in `shared/page-record.ts`:

- `opens`: the count, first and last opening, and counts by version.
- `read`: the latest explicit Read choice and its version, or `null` after undo.
- `ratings`: one current rating per version, newest first.
- `comments`: final document comments and their delivery state, newest first.
- `notes`: counts of the reader's existing page comments and highlights, or `null` for documents.
- `events`: the last 50 actions, newest first. Earlier opening counts remain available.
- `evidence: "provisional"`: every recorded action remains a provisional signal.

Each rating has `value`, `version`, `openedAt`, `ratedAt`, `updatedAt`, optional `line`, and optional `where`.
`value` is `understood` or `not-understood`.
`openedAt` names the latest opening of that version before the rating. It is `null` when no opening was recorded.
An optional sentence or passage updates `updatedAt` and keeps `ratedAt` and `openedAt`.
Changing the rating value records a new rating time and its preceding opening.
No short-delay threshold changes a rating or awards learning credit.

The catalogue adds `rating: {value, version, current, openedAt, ratedAt, evidence}` to each entry.
It contains no sentence or passage. It is `null` when absent and for every private entry.
`current` says whether the rating applies to the version now published.

The following local actions require the usual origin and action headers. Observer mode refuses them.

| Route | Body | Result |
| --- | --- | --- |
| `POST /api/page-record/opened` | `{key, version}` | `{key, version, at}` |
| `POST /api/page-record/read` | `{key, version, read: boolean}` | `{read}` |
| `POST /api/page-record/rating` | `{key, version, value, line?, where?}` | The saved rating |
| `POST /api/page-record/comments` | `{key, version, requestId, text, send}` | The saved document comment |
| `POST /api/page-record/comments/:id/send` | `{}` | The comment with its delivery state |

`line` is optional and limited to 280 characters. `null` or an empty string clears it.
`where` can contain a quoted `selector`, a `block` anchor, and passage `text` of at most 600 characters.
A missing optional field keeps its previous value only when the rating value stays the same.

Document comments allow 4,000 characters. Reuse their UUID `requestId` when retrying the same request.
A changed request under the same ID is refused. Concurrent sends join one delivery operation.
Keep here saves without sending. Send uses the document revision's creating session and the existing answer delivery route.
Unknown creators produce a blocked delivery. An interrupted send stays uncertain after restart and is not repeated automatically.
Document agents answer in their native chat. Page comments use the existing page-note threads and their delivery route.

An opening already changes the catalogue's existing seen/read presentation. The page-end Read action records explicit completion separately.

## The user's standing principles (#460)

`GET /api/profile` returns `{ profile, agentText }`, read from the native document `user-profile` at each call (`shared/profile.ts`). A Board whose profile has another id lists it in the local file `profile-aliases.json` and keeps reading that document when `user-profile` does not exist; `profile.id` and `profile.path` name the document read.
`profile` is `{ id, title, revision, path, principles: [{ id, title, summary }] }`: one principle per level-2 section, its heading and the first sentence of its first text block.
It is `null`, and `agentText` is `null`, when the document is missing, is not native, or has no level-2 section. Nothing is invented.
Learn's « Tes principes » block reads `profile`. `agentText` is the short form agents receive: the Board tools' MCP `instructions` (`scripts/human-input.mjs`, at `initialize`) and the Coach's and the Tutor's wake prompt (`STANDING PRINCIPLES`).
A new principle is a new level-2 section of that document (`board_document`, action `section` or `publish`), never a new page.
At most 12 principles (`more` counts the rest); each title and first sentence is clipped to 120 characters.
Each principle has `author` (`owner`, `coach`, `tutor` or `agent`, from the section record and the Board's role binding) and `proposedBy`: only `owner`, `coach` and `tutor` principles go into `agentText`; an `agent` one shows on Learn as « proposé par <agent> ».
An observer (`?observer=1` or its cookie) reads a private title or sentence as `Private` and gets `agentText: null`.
The Coach's and the Tutor's wake carries `agentText` only when the document revision changed since that conversation last got it (`profile_wake_revisions`).

## Today's learning sources

`GET /api/learning` adds `trial`, `coach`, and `today` to `LearningSnapshot`.
The trial reads slot definitions, declarations, reminder deliveries, and check results.
`attempts` counts distinct slots with a check result, including failed checks.
It does not establish personal authorship or satisfy the trial's personal-attempt criterion by itself.
`requiredPython` preserves the requirement for at least one personal Python attempt.
An unreadable source yields an `unknown` slot state and a source warning.
A past slot without a declaration or result has state `no-attempt-recorded`.
Only an explicit `no` declaration produces `declined`.

`coach` includes both supported daily launchd times and the next planned time in Europe/Paris.
Its last run comes from the last valid `at=… mode=… exit=…` receipt in `coach.log`.
Stderr and `skipped=run-in-progress` lines are not completed runs.
The current day's Coach journal is linked when present. Pending requests remain in `checkpoints`.
`GET /api/workflows` reuses the same Coach receipt and both schedule times.
These definitions do not prove that launchd loaded the job or delivered a question.

`today` projects version 1 of `coach/today.json`, preserving each action's date and source.
Missing or invalid files remain visible in `sources`; invalid input does not become completed work.
The projection never changes learning records or executes a model.

## Workspace

All successful responses are JSON. Errors use `{ error: string, code: string }`.
Types are defined in `shared/contracts.ts`. Use same-origin `/api` URLs.
Mutations must include `Content-Type: application/json` and `X-Master-Board-Action: local`.

Heavy render reads cache serialization, section hashes and gzip bytes for at most the source render window.
They share concurrent builds and support `ETag`/`If-None-Match` with a bodyless `304`.
Responses remain private with `Cache-Control: no-store`. Action-time ownership checks stay fresh.
See [loading and refresh](loading-and-refresh.md#server-view-reads) for invalidation and freshness rules.

- `GET /api/workspace` → `WorkspaceSnapshot`. `?refresh=1` requests a source refresh.
- `GET /api/client-errors` → `{ errors: ClientErrorRecord[] }`, newest first, at most 100 groups (`shared/client-errors.ts`).
- `POST /api/client-errors` `{ route, name?, message, stack, buildId, time }` (reduced again on the server to templates, see `docs/loading-and-refresh.md`) → `{ error: ClientErrorRecord }`, HTTP 202. The normal local-origin and observer guards apply.
- `POST /api/tasks` `{ title, body?, localProjectId?, due? }` → a durable local `Ticket` (not a GitHub issue). Optional project and date metadata starts the task in To do and includes it in the request projection. Existing callers keep Backlog.
- `PATCH /api/tasks/:id` `{ title?, body?, status? }` → local `Ticket`. GitHub tasks are read-only in this slice.
- `POST /api/threads` `{ title, ticketIds?: string[], sessionIds?: string[], requestId?: uuid }` → `ThreadDetail`. With `requestId`, a repeated request returns the thread it already created, read before the references are checked (a resend after a lost answer works even if a ticket left the sources); the same id with other content is `409 THREAD_REQUEST_CONFLICT`.
- `GET /api/threads/:id` → `ThreadDetail`. An observer (`?observer=1` or its cookie) receives a private title or note as `[Private content]`; so do the `threads` of `GET /api/workspace`, the pins of `GET /api/native/pins`, the related threads of `GET /api/work` and `GET /api/tickets/:id/work`, and a thread in `GET /api/companion/context`. Every non-GET `/api` request in observer mode, by cookie or by `?observer=1` alone, is `403 OBSERVER_READ_ONLY` before any effect (except `POST /api/ui-events`). Observer masking on the other routes is #441.
- `POST /api/threads/:id/notes` `{ text }` → `ThreadEvent`.
- `POST /api/threads/:id/sessions` `{ sessionId }` → `ThreadDetail`; links an existing session, never starts one.

Work-thread links retain their exact native conversations in the roster. An explicitly selected saved Claude or Codex identity can be linked even when bounded discovery omitted it. The same history/privacy checks apply; missing, purged and private assessment conversations stay unavailable. Linking grants no execution or messaging capability and does not expand folder discovery.
- `GET /api/sessions/:id[?before=<cursor>]` → `SessionDetail`. Native histories load backward by page. Transcript bodies stay local.
- `POST /api/sessions/:id/messages` `SendMessageInput` → `ActionResult`. Requires `capabilities.send`.
- `POST /api/sessions/:id/open` `{ requestId }` → `NativeActionReceipt`. Rechecks native ownership and focuses, shows or opens the exact conversation.
- `POST /api/sessions/:id/fork` `{ requestId }` → `NativeActionReceipt`. Creates a separate conversation through the same native provider.
- Legacy `/attach` and `/resume` bridge endpoints remain unavailable; native controls use the typed routes above.
- `GET /api/health` → `{ ok: true, version: string }`.

IDs must be URL-encoded. Generate a fresh `crypto.randomUUID()` for a user send and reuse that requestId on a retry.
Do not optimistically claim success before an action receipt arrives.
The frontend may refresh the snapshot every 15 seconds, with cleanup and no overlapping fetches.
Render loading, stale source, bridge unavailable, read-only history and action error states.

`MASTER_BOARD_DEMO=1` starts a separate clearly-labelled synthetic environment.
Demo mode never calls providers or GitHub. Do not add live controls that pretend a demo operation happened.

UI scope includes tickets, conversations, work threads, Inbox, and a persistent assistant.
Provider switching uses the typed assistant and continuation routes below. Memory editing has no endpoint.

## V2 contract (approved)

Opus 5.5 owns current interface design and implementation. Codex owns backend, contracts, tests, and review.
Shared types include optional AgentSession fields for backward compatibility. The server populates them in V2.
`state` and server/observability.ts remain reserved.

- `POST /api/tickets/:id/status {to,expectedFrom,requestId,projectId?,closeReason?}` -> TicketMove. Supports local and GitHub. `closeReason` (#364): `completed` or `not_planned`; on a GitHub move into Done, the issue closes with that `state_reason` (kept until the ticket leaves Done, so a close retried by the sync pass keeps it); default `completed`. GitHub moves require an explicit projectId and its own statuses. snapshot.statuses describes local tasks. Only `confirmed` should move the card as successful. Other outcomes show message and refresh. Ticket.movable/moveReason indicate availability. No automatic retry after uncertain. No source editing other than status.
- `GET /api/messages?after=0` -> MessageBoard. Re-fetch the board on poll (delivery states of older messages can change); after is only for append readers. Last 300 maximum.
- `POST /api/messages` PublishMessage -> AgentMessage. Human sender is server-assigned. Broadcast does not wake agents. RequestId stable across retry; changed input needs new ID. Replies carry inReplyTo.
- `PATCH /api/channel {paused?,pausedRootIds?,bounds?:{maxDepth,perHour}}` -> ChannelState. Defaults 12 messages depth and 60 agent messages/hour. Resume retries only held/paused/unavailable, never uncertain.
- `POST /api/agents/:id/connect {name?}` -> AgentConnection. Explicit human connection of a live local Happier agent, then native permissions govern access to the supplied local helper. Instructions may be copied; transport setup is visible in details. Historic-only sessions cannot connect. No invented routing by title/path.
- `PATCH /api/agents/:id {doNotDisturb}` -> AgentSession. Only registered agents.
- `GET /api/usage?days=30` -> UsageSnapshot. Daily timezone Paris; counts disjoint, null unknown. Agents rows are per day/model/session. Optional provider/model/date UI filters apply client-side. Codex account limits are read through the native account/rateLimits/read protocol at most once per minute; errors preserve dated values or show unavailable. Claude account limits use the same Anthropic OAuth usage endpoint as native /usage, at most once per five minutes. Rhythms describe timestamped event windows, including waiting/tool time; outputPerSecond is explicitly observed, not pure decode speed. Model identities are declared in local records, not attestation of hidden backend model.

Agent identity enrichment is nullable. Show nativeSignal separately with source/time; never promote old histories to live from mtime. Agent grouping uses the separate presence observation, but don't label unverified bridge connectivity as active model work. Cards link transcript/native ID and project messages. No transcript content in Usage.

Standalone API agent client uses scoped local bearer credentials; not available to browsers. Existing browser Origin protections remain. Configurable project channel only, no global cross-project routing.

An explicit agent connection requires bridge.writesEnabled=true. It queues one local onboarding message for that agent, containing only local helper instructions, never the credential value. Repeating the connection does not resend that invitation. Native tool approvals remain authoritative; enrollment does not start a coding task. The agent detail exposes this explicit connection action.

Claude usage attempts are attributed to their own declared model when native iterations report a fallback. The Usage UI displays only input/cache/output counters; it does not expose reasoning fields or private model content.


AgentSession also reports `canConnect`, `connectionReason`, and `registration.doNotDisturb`. DND remains visible even while the whole channel is paused. MessageBoard reports `routingEnabled` separately from the channel pause. `POST /api/messages/:id/pause {paused}` updates only the addressed message's root chain; it preserves other paused chains. Routing chooses the oldest eligible pending message per recipient and rotates attempts. Explicitly paused chains leave independent work free to proceed, including work addressed to the same recipient. Other pending messages retain per-recipient order without letting one held recipient consume the whole batch.

The UI stores unsent text and uncertain submission identity in sessionStorage for the current browser tab/project. Retrying uses the original immutable payload and requestId. A new message after uncertainty is an explicit separate action. `/echanges` accepts agent, ticket and chain filters; these never trigger a delivery themselves.


## Global presence and repository scopes (2026-10-13)

`presence` describes a session held by a native process, independently of channel enrollment or model activity. Claude uses `claude agents --json`. Codex uses descriptors held by live Codex processes and reads only the corresponding native index metadata. A lock filename on disk is not presence evidence. `presenceSources` distinguishes source failure from an empty list. Missing or failed observations preserve bounded last-seen metadata as `unconfirmed`, never as working or closed. Background agents remain distinct. The reserved state-normalization rule is unchanged.

Configured roots still constrain historical discovery. Open sessions outside those roots expose metadata globally; opening a specific session reads its own local transcript. Aggregate accounting can read counters for these currently open sessions. No working-directory tree or unrelated historical session is ingested.

Claude Desktop supplies an optional `desktopConversation` descriptor from its local session registry.
Its stable desktop ID, current CLI ID and declared previous CLI IDs describe one conversation across native runs.
Account and organization scope resolve `spawnedFrom.sessionId` to the parent's current CLI ID.
Normal launches supply `spawnedBy`; explicit `userFork` launches supply `nativeActions.forkedFrom`.
Conflicting identities, remote sessions and parent cycles cannot establish a relationship.
The catalogue follows only exact relatives of visible or retained conversations, within bounded discovery limits.

The current run uses the desktop title and provider interaction/activity events, never focus time or metadata-file modification time.
Board preferences follow declared previous runs when the current run has no preferences; explicit current preferences win.
The default agent list and graph show the current run, with previous histories accessible from Details.
Direct historical reader URLs still read that exact native ID. Previous IDs are not aliases and histories are never merged.
These descriptors do not establish a running state, grant write access or change native ownership.
Codex keeps its native `thread_spawn_edges` and `threads.source` relationships; absent desktop descriptors preserve existing behavior.

The repository source paginates all issues, excludes pull requests and maps one canonical ticket per issue. `projects` on a ticket stores independent project-item identities and statuses. `snapshot.projects` describes project options. Repository tickets expose GitHub open/closed state and are not draggable; the project projection is movable only when its status source is available. URLs use globally unique project IDs; older numeric links resolve only if unambiguous. Earlier project-item ticket IDs remain aliases for existing work links. Project metadata is fetched once per project, not for every issue.

The [combined board](ticket-boards.md) at `/tickets?projet=tous` projects these existing memberships without changing the API.
Its card identity and move state remain `(projectId, canonical ticket ID)`. Card count and distinct ticket count are separate.
An exact-agent filter uses active `WorkSnapshot.tickets[].agents` assignments; agent and work-state predicates apply to the same assignment.
Assistant page context names the combined scope and deduplicates displayed canonical ticket IDs.

The local server re-reads GitHub issues, project memberships and project statuses automatically, 30 seconds after each repository's completed read. This loop continues with all browser tabs closed, while the server and Mac run. One in-flight read is shared across tabs, background checks and explicit refreshes. Repeated failures back off from 30 seconds to five minutes for that repository, retain the last known tickets and mark incomplete sources. A complete read resets its delay. Explicit refreshes bypass the delay.

The visible UI polls the local server every 15 seconds and requests a source refresh on focus, visibility return and network reconnection. Changes normally reach an open board within roughly 45 seconds plus GitHub response time. This is polling, not a webhook or an instant push. `githubSync.checkedAt` is the last completed GitHub read attempt; `syncedAt` advances only when both repository issues and project statuses were read successfully. `nextCheckAt` reports the next scheduled check. These source times are distinct from the local workspace response time. The Tickets view preserves filters, the selected ticket and work-thread links when data changes.

Read-only workspace/work responses can return the existing source result while a shared refresh continues; they do not wait for that refresh.
They preserve source times and native evidence expiry. An initial native `discoveryPending` flag requests quicker follow-up reads.
Documents and other independent readers mount before the global workspace. See [loading and refresh](loading-and-refresh.md).
Mutation paths keep their fresh source/ownership checks; render caches do not authorize actions.

`repositoryCoverage.projectsComplete=false` means a missing membership is unknown, not proof of no project. Repository issue reads remain independent when GitHub Projects is unavailable. A failed project refresh disables its moves and preserves the dated snapshot.

`github.repositories` adds up to ten repositories after the existing `github.repository`.
The existing repository and configured project retain their roles. Configured short repository names must be distinct, ignoring case.
`WorkspaceSnapshot.repositories[]` reports each repository's `repository`, `url`, `stale`, `complete`, `projectsComplete`, `total`, `warning`, `fetchedAt` and `syncedAt`.
`fetchedAt` dates its last successful issue read. `syncedAt` dates its last complete issue and project read.
Failures retain those dates and that repository's cached tickets. Each repository backs off independently.
The top-level `stale`, `repositoryCoverage`, `fetchedAt` and `githubSync.syncedAt` still describe the first repository.
`githubSync.nextCheckAt` reports the next repository read due. Consumers use a ticket's repository coverage before any automatic move or status comment.
Older snapshots without `repositories` retain the single-repository coverage rule.
Ticket IDs remain `github:<global issue node ID>`. A bare issue number never identifies a ticket.

Usage input categories are disjoint. Claude `input_tokens` excludes cache reads and cache creation. Codex `input_tokens` includes the cache categories; the remaining input is derived by subtraction. Missing fields stay null. `inputTotal` preserves the reported total independently of missing subdivisions; `missing` propagates incomplete fields through aggregates. The cache share uses complete cacheRead/inputTotal values only. A reasoning-token subset is not added to output. Account percentages are never reconstructed from token totals.

`UsageLimit.source` identifies `account` or `journal`; `refreshError` explicitly marks failed direct refreshes without changing the last observation time. `presenceHistory` contains numeric minute samples over the latest 24 hours, starting with actual board observations; null denotes an unavailable provider. It does not backfill historical concurrency from token events. Daily unique consuming sessions and currently open sessions are different metrics.


## Claude account quotas (2026-10-13 correction)

Claude quotas are available independently of the native transcript. The server reads Claude Code's existing OAuth login from its native Keychain entry (or native credential file on installations using file storage), sends it only to `https://api.anthropic.com/api/oauth/usage`, and returns numeric quota windows. It never stores the token, sends it to a model, returns it to the browser, or refreshes/changes Claude's login. Redirects are rejected. Five-hour, weekly and any model-scoped windows actually reported by Anthropic are preserved; missing windows and extra-spend counters are not fabricated as subscription quotas.

Claude reads are cached for five minutes and honor Retry-After on rate limiting. A failed refresh retains the last value and its original observation time, with an explicit refresh error. `UsageLimit.refreshEveryMs` controls the UI's displayed cadence and age classification per provider. Both providers' direct observations are saved in the quota-history chart. Authentication errors identify the native connection that needs refreshing rather than claiming quotas do not exist.


## Model and work-flow diagnostics

`UsageSnapshot.diagnostics` contains day/session/provider/declared-model aggregates of native observations: turn endings, reported errors, retry signals, interruptions, native turn-duration samples and output rates between usage observations. These fields do not represent task-quality scores, test results, pure model decoding speed or proof of an undisclosed model version. Unknown and multi-model turn attribution remains null.

The diagnostic scanner has its own persistent cursor, so existing usage history can be backfilled without resetting token counters. It only retains numeric metadata and normalized error categories. It never stores raw error messages, prompts, tool results or reasoning. Copied Claude records share their native UUID identity and are counted once. Backfill progress is reported by `diagnosticCoverage`.

Duration, first-token latency and workflow-rate arrays are bounded to 512 values per day/session/model cell, using a deterministic reservoir across the full cell. `durationSamples`, `firstTokenSamples` and `intervalSamples` retain the total observed counts. Percentiles pooled from capped/compressed samples must be marked approximate. Percentiles must never be averaged across cells or days.

`firstTokenMs` contains only native Codex `time_to_first_token_ms` values. Missing values are not inferred from turn or observation durations. A reported zero is retained. Missing native fields display N/A; absent observed days remain gaps. Minimum samples are five for a median and twenty for p90. The generation tokens/s selector shows N/A because the current sources do not supply generation duration or decode throughput. The separate workflow output rate divides output by elapsed time between observations, including waits and tools. It is not an estimate of generation speed.

Work-flow scopes derive from existing work threads and task links. Canonical aliases refer to the same session. A task gathers the union of sessions in its linked work threads; empty or missing flows do not fall back to all work. Current links attribute the linked sessions' history, not the exact task of every call. Shared sessions make flow totals non-additive. Account quotas and global presence remain explicitly outside work-flow filters.

## Conversation organisation

`AgentSession.preferences` contains the local display title, pin, and top-level presentation choice.
`pinnedAt` records pin order. `revision` increases on each saved update; `updatedAt` records its time.
The browser can use the revision to keep a confirmed preference ahead of stale source reads.
`titleOverride` is a trimmed, single-line title of at most 180 characters, or `null` for the native title.
The original native name, title, IDs, parent relationship, and capabilities remain available.
`promoted` makes a subagent eligible for the main conversation list; it does not create a new native session or grant a reply route.

Preferences persist in SQLite by canonical provider identity, including through bridge aliases.
Task-only children keep their composite parent/task identity and never share the parent's preferences.
Partial updates preserve other preferences and the independent archive setting.
The existing archive table migrates in place without changing question data.
Conversations with a custom title, pin, promotion, or archive remain eligible for exact discovery beyond the recent-history window.
Their known ancestors are retained with an eight-level and 160-ancestor bound.
A bridge-only record follows an explicitly resolved native identity; unrelated identities are never merged.
This retention reads the selected native record; it does not expand directory ingestion or invent missing source data.

`AgentSession.worker` identifies a Board job run: a native receipt from morning-news, work-recall or course-consolidation (`source` absent or `receipt`),
a folder under a Board job root of the data directory (`source: 'directory'`, #278), or a first line the Board writes, such as `[MASTER_BOARD_NEWSROOM]` (`source: 'title'`).
The job roots are registered in `server/board-jobs.ts`: `newsroom/runs`, `newsroom/weekly`, `work-brief/runs`, `artifacts/evening`, `personal-reader`, `mail/filter-empty`, `wake-filter` and `workflow-repair`.
Every job launcher builds its folder with `boardJobDirectory`. A folder name alone (`~/projects/reader-1`) is never a job.
The Agents list separates these conversations into Scheduled tasks; the rail lists them under Background jobs, never under Other conversations. Pins and selection do not override this classification.
The classifier reads bounded, owned course receipts from `dataDir/artifacts/evening/YYYY-MM-DD.json`.
It rejects malformed identities, symlinks and oversized receipts. Missing receipts leave classification unknown.

## Interface languages

The interface defaults to English. An explicit English or French choice persists locally under `master-board.locale`. Changing languages retains filters, navigation, drafts and pending request identities. The application translates its own labels and known system reasons. User content, native messages, GitHub statuses, model names and identifiers remain verbatim. Date and number formatting follows the selected language; daily accounting continues to use Europe/Paris.

## Morning intelligence

`shared/news.ts` defines editions, coverage, native run metadata, explicit reading interactions and weekly preference reviews. The implementation and operating boundaries are documented in [Morning intelligence](morning-briefing.md). The `/api/briefing` family uses the existing local-origin checks. The scheduled CLI owns native calls; the browser never receives provider credentials or raw technical conversation traces.

Native action types are in `shared/native-actions.ts`. Capabilities in the snapshot are hints; the server rechecks before acting. Requests accept no command, directory, provider override or model prompt. See [Native session navigation](native-session-navigation.md).

## Conversation reading and reply qualification (2026-10-16)

Native `SessionDetail.history` reports an opaque `before` cursor, `hasMore` and a nullable source limitation. The cursor is bound to the native conversation, file identity, byte boundary and a content anchor. Appending records preserves old pages; replacement, truncation or a changed anchor returns `HISTORY_CHANGED`. Invalid or cross-session cursors return `INVALID_HISTORY_CURSOR`. A page can contain no displayed records and still have an earlier cursor. Clients must preserve this distinction from the start of history.

Reads scan backward in 64 KiB blocks, bounded to 12 MiB per page, 40 discussion messages or 240 total items. Complete rows span block and Unicode boundaries. A half-written final row is deferred to the next latest-page read. Records larger than 8 MiB receive an explicit limit marker, not silent text clipping. An oversized unfinished final record returns `HISTORY_RECORD_LIMIT`. These limits do not truncate the conversation at a fixed historical window. A bridge with no readable native file reports `bridge-window` when its own recent-history window is limited.

`TranscriptMessage.activity` identifies a native task, tool or runtime event with its title and optional task ID/status. Runtime events have the system role. Claude's task provenance (`origin.kind` or `turnOrigin`) takes precedence over its model-facing user role. A human quoting the same XML remains a human message. Task results are inspectable; a recorded completed status does not establish that a parent task or release completed. Tool activity exposes names, not raw inputs, outputs or private reasoning. Long discussion text is retained; the UI expands it on demand.

The UI merges stable message IDs across pages, keeps loaded earlier pages during polling, anchors the visible message during a prepend and offers a latest-message control. A discontinuous latest page is not silently stitched into older history. Cursor changes have an explicit reload path. English and French reader text share the same contract.

The Happier bridge selects an existing saved local server profile by exact loopback URL, without reading or copying authentication keys. URL environment overrides no longer create an unintended unauthenticated ephemeral profile. Native aliases resolve to the registered bridge for both reading and sending. Before a registered-native reply, the bridge must still confirm the same native ID. A changed identity returns `NATIVE_IDENTITY_CHANGED` before transport. Request IDs remain stable across retries. A bare terminal or desktop process is not silently adopted or given a composer.

Qualification used separate synthetic Claude and Codex conversations. Messages were submitted through the actual browser form. Both providers recalled a marker from their initial turn while preserving the native conversation ID and owner PID. This qualifies the local bridge route; it does not establish bidirectional input for every independently launched native terminal.

## Persistent assistant

Contracts: `shared/companion.ts`. All mutations use the same Origin and action-header checks as the workspace.

| Endpoint | Input and response |
|---|---|
| `GET /api/companion` | `CompanionSnapshot`: chats, provider availability, default model/effort, and allowed choices |
| `GET /api/companion/context?kind=&id=` | `CompanionContext`: a preview of one typed board reference |
| `POST /api/companion/page-preview` | `{page: CompanionPageRef}` → `CompanionPageContext`; a structured read with no model call |
| `POST /api/companion/conversations` | `CompanionCreateInput` → HTTP 202 `{conversation, turn, created}` |
| `GET /api/companion/conversations/:id?before=` | `CompanionDetail`: up to 50 chronological turns and an older-page cursor |
| `PATCH /api/companion/conversations/:id` | `{title}` → `CompanionConversation` |
| `POST /api/companion/conversations/:id/messages` | `CompanionSendInput` → HTTP 202 `{turn, created}` |
| `GET /api/companion/turns/:id?from=` | `CompanionTurnUpdate`: visible text delta and status |
| `POST /api/companion/conversations/:id/stop` | `{turnId}` → `CompanionTurn` |
| `POST /api/companion/conversations/:id/export` | `{requestId}` → `NativeActionReceipt` for an idle native fork |

Create includes the first message, provider, stable request UUID, and nullable typed context reference.
Supported subject kinds are `question`, `session`, `ticket`, `thread`, `story`, and `topic`. Arbitrary URLs and paths are rejected.
Story references require `editionId` and can identify `editionAttempt`; topic references can identify `editionVersion`.
The preview query accepts those same edition fields.
A send also requires the current `expectedSegmentId`; stale cross-tab provider changes are rejected.
The optional `expectedContextRevision` marks changes between preview and actual capture.
Optional `page` and `expectedPageRevision` record the current page separately from the explicit subject.
Older clients can omit both; stored request hashes remain compatible for retries without page context.
One native writer runs per assistant chat. Duplicate requests reuse their result; changed input conflicts.

New right-assistant sends also include `capture: {url, title, at, image?, notCaptured?}` from `shared/page-sight.ts`.
The sending tab captures its main pane at Send. It never asks another tab for this image.
The URL, title, time, image and message are frozen under the request ID. Retries reuse them unchanged.
The image is a base64 JPEG, at most 1280 pixels per side and 900,000 bytes. Larger images shrink until they fit.
Only a loopback Board URL is accepted. The server checks mail and outside routes again and removes their pixels.
`notCaptured` identifies mail, outside content, navigation, private content or a capture failure. No image accompanies it.
Capture failures and a five-second capture timeout send the message with its frozen URL only.
The model receives `Page: <title> — <url> (captured <time>)` and the JPEG through the native image attachment transport.
The exact capture persists on the turn for its camera preview. Poll updates carry capture metadata without repeating the JPEG.
The composer has no page chip or page-omission state. A camera mark opens the exact image sent with that message.
Older clients can omit `capture`; their previous request hashes and historical messages stay compatible.

`shared/model-settings.ts` defines the closed model and effort catalog:

| Provider | Models |
|---|---|
| Claude | `claude-opus-5-5`, `claude-sonnet-5-5`, `claude-haiku-5-5`, `claude-fable-5-1` |
| Codex | `gpt-6.1-sol`, `gpt-6-astra`, `gpt-6-sol`, `gpt-6-luna` |

Both providers accept `low`, `medium`, `high`, `xhigh`, and `max` as explicit effort values.
Create and send accept optional `model` and `effort`. An unsupported value or a model from the other provider returns HTTP 400.
The selected settings persist in `conversation.modelSettings[provider]`. Switching back restores that provider's saved choice.
Omitted fields retain the conversation's choice, then use the provider default. They never reset an existing choice.
Explicit choices participate in request hashing. Changing them under a reused request ID returns HTTP 409.
Old requests without these fields retain their previous hashes.

Each provider entry contains `model`, `effort`, `models`, and `efforts`.
These defaults use the same resolver as turn admission. Codex defaults to `gpt-6.1-sol` and `max`, independently of its global CLI file.
Claude uses an allowed model from its local settings, or Opus 5.5. Known model aliases are resolved to the closed catalog.
An effort of `null` means no explicit effort argument: the native runtime keeps its default. It is not a measured effort value.
The catalog authorizes choices; CLI availability does not prove account access to every listed model.

New turns contain `execution: {model, effort, reportedModel}`. Admission freezes `model` and `effort` before asynchronous preparation.
The native command receives those frozen settings. Later defaults or conversation changes cannot alter that turn.
`reportedModel` starts as `null` and changes only when native provider metadata identifies the model.
Use it as execution evidence. The launch arguments alone do not prove the provider's internal routing.
Demo replies retain `reportedModel: null`. Historical turns without receipts keep `execution` absent; no model is inferred retroactively.

Context receipts are immutable. They contain visible content and the requester's visible history, with source IDs and bounded coverage.
Unchanged context can be reused only after a completed turn in the same native segment.
Changing provider starts a new native segment with bounded completed assistant turns and their attachments.
The source question's native session is never resumed by the assistant.

`shared/companion-page.ts` defines page references and receipts.
Page references cover Today, Morning Brief, Work recall, Inbox, Tickets, Agents, Threads, Exchanges, and Usage.
List views supply at most ten matching IDs, a count, and bounded filter labels. The server reads those canonical rows.
An empty list stays empty. Missing view metadata never falls back to attaching the entire collection.
Page summaries contain at most 3,000 characters. Answer drafts, raw tool records, and other assistant chats are excluded.
Preview is a local source read. Explicit Send starts a native model turn.
An enrolled worker's correlated reply can start an automatic assistant follow-up after the current turn ends.
Receipts retain page path, revision, included-item count, truncation, and source mismatch independently of the subject.
Exact news attempts and recall versions are used; an unavailable edition is never replaced with the latest edition.
Unchanged page text is reused only after a completed turn in the same native segment.

Polling offsets use JavaScript string lengths. Respect `reset`, `from`, and `length`; do not blindly append.
Terminal updates reset to the exact final text. Intermediate replies can be corrected by the provider.
`COMPANION_STOPPING` retains a busy turn until its owned native process exits.
A restart marks a turn interrupted only when the recorded owner process is gone. It never resends the prompt.

The native clients own account login, model execution, and native history.
The assistant enables its scoped coordination MCP tools. It disables hooks, unrelated project instructions and automatic memory capture.
It stores only its displayed exchange and context receipts in the private board database.

### Hands and eyes (2026-11-02)

The side assistant has shell and file tools in the Board checkout, like Owner's other coding agents:
Claude gets `Read, Edit, Write, Bash, Glob, Grep` with `--add-dir <checkout>`; Codex gets `workspace-write` with `--add-dir <checkout>` and network.
The checkout is `MASTER_BOARD_ASSISTANT_WORKSPACE`, else `~/projects/master-board`, used only when it holds a `package.json`.
Workers it launches never get these tools. An automatic agent-result turn runs without them.
A turn that carries outside text runs without them: a mail or news page, an attached news story, or a declared external source.

Standing instructions travel as Claude `--append-system-prompt` or Codex `developer_instructions`, never inside the message.
They stay the same for the whole chat, because Codex keeps its first `developer_instructions` on `resume`.
What changes per message is in the board-page block: `shell="on"`, or `shell="off" because="outside-text|chat-carried-outside-text|agent-result"`.
An automatic agent-result turn also says which message to retrieve with `board_receive`.
A change to the shared teaching method reaches a resumed Codex chat only in a new chat.
Each new human message starts with its frozen Page line and permitted image attachment.
It also carries a `<board-page url=… conversationId=… messageId=… received=…>` block with the one-line page summary,
an `<attached>` block only when Owner attached a subject, then his words. The first turn after a provider switch also carries the copied history.
The camera mark opens the image. The clip icon retains the structured summary and explicitly attached subject.

The assistant calls three tools on its own, never asking Owner:

| Tool | Agent route | Result |
|---|---|---|
| `page_screenshot {element?}` | `POST /agent-api/page/screenshot` | JPEG of the viewport, at most 1280 px on the long side, without the chat panel; typed text blanked; `element` outlined |
| `page_tree` | `POST /agent-api/page/tree` | One line per element with a number, like `[12] button "Send"`; no typed text |
| `page_point {element}` | `POST /agent-api/page/point` | Outlines that element on Owner's screen for 4 seconds |

Only the assistant actor, during its own active turn, may call them (`PAGE_SIGHT_SCOPE` otherwise).
The server sends each request on `GET /api/companion/sight/events` to every open Board tab.
A tab answers with `POST /api/companion/sight/:id` (`shared/page-sight.ts`, `SightReply`). A visible tab wins; a background tab answers after 1.5 s; no answer after 10 s is an error.
Mail and external pages refuse twice: the tab refuses before capture (address, or a `data-mb-untrusted` marker on the page), and the server re-checks the address and drops any content.
Refused addresses: `/inbox?tab=mail`, `/mail`, `/matin…`, `/apprendre/sources/:id…`, `/cours/:course/:lesson`. Mail stays drafts-only.
Check it in a browser: `npx vite build && node --import tsx scripts/e2e/assistant-sight.ts [out-dir]` (synthetic Board on port 47993).
It cannot submit a human answer or permission. It cannot write a learning assessment.

## Native analysis coordination

Contracts: `shared/coordination.ts` and `CompanionTurn.origin` in `shared/companion.ts`.

| Route | Result |
| --- | --- |
| `GET /api/coordination` | `{conversations: CoordinationSnapshot[]}` |
| `GET /api/companion/conversations/:id/coordination` | Workers, actors, action receipts and scoped messages |
| `POST /api/coordination/agents/:id/messages` | `{text,requestId}` → the persisted `AgentMessage` |
| `POST /api/coordination/agents/:id/stop` | Stops only that worker's owned run; returns its current record |

`CoordinationAgent.capability` is `analysis`: supplied context and mailbox tools, without file or shell access.
Launch and message actions identify the assistant turn, exact worker and original message ID.
Worker replies remain messages; they are not attributed as operations performed by the assistant.
`CompanionTurn.origin.kind=agent-result` identifies an automatic continuation. It is never a new human instruction.

Native tool routes retain loopback host checks, reject browser origins, and require a per-actor credential.
Native mailbox calls also require `X-Master-Board-Native-Id` to match the identity observed from that actor's runtime.
The MCP helper obtains this identity from runtime metadata, not a model-supplied argument.

- `POST /agent-api/receive`: optional `{messageIds}` → only that recipient's envelopes, with durable retrieval records.
- `POST /agent-api/start`: `{name,provider,task,requestId}` → a launch receipt and worker; only an active human-requested assistant turn can call it.
- `POST /agent-api/context`: `{kind: learning|workflows}` → a bounded board projection, only for the assistant.
- Existing `list`, `messages` and `send` routes are scoped to the native actor's enrolled team.

Native messages add the `retrieved` state and an addressed `{kind:human}` recipient for correlated human replies.
Retrieved does not mean understood or completed. An uncertain operation is not automatically replayed.
Browser message publication resolves exact native aliases to their mailbox. Assistant parent messages use the assistant panel.
The native terminal capability can report `COORDINATION_WORKER_BUSY`; its live writer must not be resumed by another process.

## New native continuations

Contracts: `shared/continuation.ts`.

- `POST /api/sessions/:id/continue` accepts `{requestId, provider, mode, questionId?}` and returns HTTP 202 `ContinuationReceipt`.
- `GET /api/native-continuations/:requestId` returns the same durable receipt.
- `mode` is `native-fork` or `context-copy`.

A native fork requires the source provider and a real resumable conversation.
A task-only child supports context copying only.
`questionId`, when present, must belong to the selected source identity or its verified alias.
The context copy includes that displayed question and the requester's visible messages.
It uses a fresh native ID, confirms initialization, then opens that exact conversation through native navigation.
The existing source working folder must still exist; continuation never recreates a missing worktree.

`contextDelivered` is separate from `nativeId` and the terminal action receipt.
An ID observed before interrupted initialization does not prove the copy arrived.
A confirmed copy with failed terminal opening still exists; do not start another copy automatically.
Restarted or uncertain requests retain their original UUID and known ID without automatic resend.
Only confirmed context copies add `nativeActions.continuedFrom` graph metadata.
These edges never claim shared native history.

## Work recall reads

The recall reader keeps `GET /api/work-brief` and its optional `date` query.
`GET /api/work-brief/status` returns `WorkBriefWake`: `today`, `enabled`, `running`, `catchUpDue` and `demo`.
`GET /api/work-brief/preview` returns `WorkBriefPreview`: the same status and today's first three displayed topics.
The preview preserves each topic's full privacy inputs. It omits edition summaries, sessions, archive and reading markers.
These small reads start no model or collection job. The client retains its existing explicit catch-up protocol.

## Work notes by day

`GET /api/work-notes?date=YYYY-MM-DD` returns `WorkNotesDay`, defined in `shared/work-notes.ts` and exported from `shared/contracts.ts`.
The required `date` must be one valid calendar date. Missing, repeated, malformed, or impossible dates return `400 {code:'INVALID_DATE'}`.

| Field | Value |
|---|---|
| `date` | The requested Europe/Paris calendar day |
| `note` | Current `work-notes-<date>` revision: `id`, `title`, `summary`, `revision`, `registeredAt`, `readAt`; otherwise `null` |
| `additions` | Valid additions across current artifact revisions, sorted by publication datetime `at`, earliest first |

Each addition row contains `artifactId`, `artifactTitle`, `conceptIds`, nullable `courseId`, and the complete `addition` metadata.
Its `addition.at` determines the Paris day; `source.date` and `change.at` do not determine the index date.
For example, `2026-10-27T23:30:00Z` belongs to `2026-10-28` in Paris.
Retracted entries and older revisions are excluded. A missing note returns `200`, with `note: null`.
An empty day returns `{date, note: null, additions: []}`.
The endpoint only reads the registry. It makes no model call and changes no recall or reading markers.

## Native Library documents and course lessons

`GET /api/artifacts/:id?revision=<sha256>` includes the selected immutable `document`, `contentBase` and available `revisions`.
`ArtifactSummary.format` distinguishes `document`, `original` and `link`. `courseIds` comes from validated canonical course files.
The optional manifest `document` points to a validated `master-board.document/1` JSON file in the same bundle.
Optional `ArtifactSummary.additions` contains only valid entries from the selected revision, excluding retractions.
Addition corrections require the current expected revision (`ARTIFACT_ADDITION_REVISION_REQUIRED`).
Dropping a published ID returns `ARTIFACT_ADDITION_DROPPED`.
Changing one without a newer explicit change, or changing a final retraction, returns `ARTIFACT_ADDITION_CHANGED`.
See [authoring](artifacts.md), `shared/native-documents.ts` and the complete synthetic example in `public/native-document-example/`.

Native blocks do not change response endpoints. Drafts, attempts and reviews retain their artifact, question and revision identities.
An unchanged question fingerprint permits draft carryover after a presentation update. A changed scenario does not.
The same fingerprint check controls worked-material visibility. Lists in `requiresFeedbackFor` require every listed question's review.

Library and Courses publish references for the displayed page to the assistant, including its exact revision and selected question.
A route without a loaded revision stays `not-loaded`; the server never substitutes the newest document silently.
Page context includes bounded native narrative and excludes drafts, hidden references and locked worked material.
Navigation and context previews do not launch a model.

Figures run on the separate loopback content origin with `sandbox="allow-scripts"`.
They may report a bounded height using an exact window, opaque origin and per-load token.
They receive no Board response state and cannot submit, review, navigate or write evidence.
Caption and media CORS accepts the exact Board origin, never the opaque figure origin or a wildcard.

## Night block (#158)

`GET /api/night-block/today` returns `{block, run, notice}`. A key is `null` until its item is answered. Each item carries `concept` (`{id, topic, title}`) and `origin` (`{ref, title}`), both `null` on an old item (#467).
`GET /api/night-block/history` returns `{blocks}`: every block, newest night first, in the same shape (Learn › « Révisions du soir »). For an observer, both reads give `answer.given: null` and mask a private origin's title.
`POST /api/night-block/:id/answer` takes `{requestId, itemId, answer}` (strict) and is refused in observer mode.
The Tutor writes the block with `board_night_block` (`POST /input-api/night-block`). The Board proves the caller: a Board run's credential, or the call in the caller's own transcript. A declared session id is never enough.
Routine occurrences in the Calendar carry `routine: {routineId, name, scheduledAt, outcome, outputUrl, startedAt, finishedAt, cause}`.
See [the night block contract](night-block.md).

The Tutor links each morning-brief entry to a course, concept or skill with `board_brief_link` (`POST /input-api/brief-link`), after a `morning-brief-items` event. Since #276 the Coach and the Tutor also write a triage note per headline (`action: 'note'`, `{itemId, importance: high|medium|low, integrate}`), stored under `roleNotes`. The same caller proof applies. See [Morning intelligence](morning-briefing.md#brief-v2-reliable-editions-five-sections-links-to-courses-266).

## Today zones

`GET /api/today` returns `TodaySnapshot` from `shared/today.ts`.
Its four zones have a fixed order: `now`, `today`, `sinceLastVisit`, `doneToday`. Since #443 the Today page no longer shows `sinceLastVisit` (what arrives is in « Nouveau », `GET /api/nouveau`); the field stays in the snapshot for older clients, and the page no longer records a visit.
It also returns `lastVisitAt`, `generatedAt`, and unavailable source names.
The read does not start jobs, recover workers, warm the catalogue index, or sync the calendar.

Now contains at most three open cards and an overflow count with the Inbox link.
Explicit blockers come first, then decisions, page-backed participation cards, and practice.
The Coach's catalogue priority orders cards inside each group.
Matrix and agent-state keys come from purpose, page, stakes, and recommendation fields.
An optional `QuestionDocument.estimatedMinutes` supplies a duration between 1 and 120 minutes.
A practice card without that field has no duration label. Plain legacy questions have no matrix or agent-state label.
The client reuses Inbox's `AnswerForm`, draft, request identity, and `POST /api/requests/:id/answer` route.

Today uses the existing calendar snapshot for the Paris day, including scheduled routines and recall slots.
Since the last visit includes page updates, agent replies to comments, observed merges, confirmed ticket moves, and finished job results.
Results retain the edition's coverage status, including partial or failed results, and link to its dated edition.
Only changes strictly newer than the saved visit are included, newest first, with a limit of eight.
The first visit uses the last 24 hours. Done today contains saved card or chat answers from the Paris day.
Dismissals never count as answers.

`POST /api/today/visit` accepts `{}` and saves the server time in the single `today_visit` row.
It requires the usual local browser Origin and action header. Observer cookies and `?observer=1` refuse the write.
Opening Today reads the previous visit before saving the new visit. Refresh keeps that visit's changes visible.
Existing Today verdict and dated-action routes remain available to their callers.

## Complete a dated action

`PATCH /api/learning/today/:id` accepts `{ "state": "done" | "open", "expectedRevision": "<sha256>" }`.
Use the revision returned on the displayed `LearningSnapshot.today` action.
The normal local-origin and action-intent checks apply.

The operation changes only an existing dated action's state in `<learningRoot>/coach/today.json` and its document update time.
It takes the shared Coach lock, verifies the source revision, preserves unrelated fields, and replaces the file atomically.
An already-applied state returns its durable receipt without another write.
`TODAY_ACTION_CONFLICT` requires a fresh read and explicit choice; it never overwrites newer source content.
Missing, malformed or symlinked sources fail without creating a plan.

This receipt records task completion. Practice checks, Coach requests, evidence and skill levels retain their existing workflows.

## Focus

The Coach's `coach/projects.json` (contract: [Focus](focus.md)).

| Route | Request | Result |
|---|---|---|
| `GET /api/focus` | | `FocusSnapshot` |
| `POST /api/focus/steps/:id` | `{projectId, action, expectedRevision, slot?}` | `FocusStepReceipt` |

`action` is `done`, `drop`, `reopen`, `reschedule-tomorrow` or `set-slot` (with `slot`, the Undo of a new slot).
`expectedRevision` is the snapshot's `revision`, the SHA-256 of the file as read.
The snapshot derives `missed`, `current`, `counts` and `nextStep`; the file never stores them.
An observer reads the snapshot without the words of private projects and steps. The normal `/api` guard refuses its POST.

Errors: `FOCUS_STEP_NOT_FOUND` (404), `FOCUS_STEP_NOT_YOURS` (an agent's step, 409), `FOCUS_CONFLICT` (409, read again and choose again),
`FOCUS_BUSY` (409), `FOCUS_UNAVAILABLE` (503, missing or invalid file).

## Page and document comments

Pages and native documents share comment threads and Send controls.
Their identities include the store: `page:<id>` and `artifact:<id>` stay separate.

| Route | Request | Result |
|---|---|---|
| `GET /api/pages/:id/notes` | | `{pageId, store: "page", notes}` |
| `POST /api/pages/:id/notes` | `NoteCreateSchema`, including `requestId` and `pageVersion` | `PageNote` |
| `GET /api/artifacts/:id/notes` | | `{pageId, store: "artifact", notes}` |
| `POST /api/artifacts/:id/notes` | `DocumentNoteSchema`, including `requestId` and exact `revision` | `PageNote` |
| `POST /api/page-notes/:id` | `{text}` | Edited note, with earlier text retained |
| `POST /api/page-notes/:id/status` | `{status: "open" \| "resolved"}` | Thread root |
| `POST /api/page-notes/:id/send` | `{}` | Saved note with delivery state |

An unknown document revision returns 404. Replies cannot cross stores or document identities.
Creation is idempotent by request ID. A conflicting request returns 409.
Send accepts a kept comment or retries a blocked delivery. It never replays an uncertain delivery.

The creating session receives the comment through the existing native chat transport.
A continued Desktop conversation uses its current session.
A missing creator falls back to the project owner after a definite refusal.
Atlas uses its manager; learning uses the Tutor; La Régie uses the Board manager.
Private documents never use owner fallback. An unresolved owner leaves the saved comment blocked.
Delivery records name the recipient, route, owner, outcome and time.
`askedAt` records the last Send action. The transport attempt pins its destination and message before admission.
Recovery preserves this destination when an owner changes. It also preserves the original request ID and Send time.
Restart recovery never replays an unconfirmed Codex send, including owner fallback.

The agent tool `board_page_notes` accepts `store: "page" | "artifact" | "source"` for `read` and `note`.
Use the store when both stores contain the same ID. Reply uses the saved thread identity.
`waiting` lists threads addressed to the agent's confirmed native session.

## Raw sources (#157)

The Tutor keeps raw sources with `ingest.py` in `<learningRoot>/knowledge/sources/<id>/`.
The Board reads `meta.json`, the current `versions/<sha256>.<ext>`, `claims.json` and `annotations.json`. It never writes them.
Version text stays on this Mac. It is never copied into this repository, its tests or its fixtures.

| Route | Request | Result |
|---|---|---|
| `GET /api/sources` | | `SourcesSnapshot`: each source with authority, dates, versions, claim and note counts, cited-by count and topics |
| `GET /api/sources/:id` | | `SourceDetail`: current version as reading blocks, claims, the Tutor's remarks, cited-by, connections, note anchor states |
| `GET /api/sources/:id/notes` | | `{pageId, store: "source", notes}` |
| `POST /api/sources/:id/notes` | `DocumentNoteSchema`, with `revision` = a version's sha256 | `PageNote` |
| `POST /api/sources/capture` | `{url, title?, author?, published?, kind?, text? \| html?}` (strict) | `{id, title, existing, added, tutorEvent, url}` |
| `POST /artifact-api/sources/capture` | The same body, with the tool credential | The same result |

A citation links `/sources/<id>#q=<exact>[&p=<prefix>]` or `/sources/<id>#claim=<claimId>`, written with `encodeURIComponent`.
The reader resolves it on the reader text and centres the passage. Markdown in documents and links in framed pages open it in the Board.
Cited-by scans the current version of every public page and document for `/sources/<id>`.
A source's topics are those of the Tutor's page for it and of the pages that cite it. A source without a topic is listed under "To file".

Notes use the page-notes store `source`. A note keeps the version it was written on; on another version its passage is re-resolved.
A passage the current version lacks shows as "passage changed". An asked comment goes to the Tutor, who keeps the sources.
`annotations.json` items import once as his notes, keyed by source and annotation ID. A changed file updates them, never duplicates them.
The import moves a note's passage to the re-pointed version. It changes the words only while he has not edited them in the Board.
`comment.original` and `comment.links` stay on the note as `imported`. A link to another source is a connection, shown on both sources.

Capture accepts only the Board's own page (its Origin and action header) or the tool credential, and refuses an observer.
It fetches public `http(s)` addresses only: never this Mac, a local network or a link-local address, at most 5 MiB in 20 seconds.
It keeps the page's readable text as Markdown and calls `ingest.py add` (exit 2: refused, 3: saved but its Board page is pending).
`ingest.py` writes the source and sends the Tutor's `source-added` event. A second capture of the same text adds nothing.

Observer mode masks a source whose title, author, address or current text names the private subject: no title, text, claims or notes.

## Notes

The Notes page (`/notes`, `/notes/:id`) keeps Owner's free-form notes, like a notes app.
Types are in `shared/notes.ts`; storage is `server/notes.ts`, in the board's local SQLite database.
Mutations use the usual local-origin and action-intent checks.

| Route | Body | Result |
| --- | --- | --- |
| `GET /api/notes` | | `NotesSnapshot`: notes by last edit, consolidations newest first |
| `POST /api/notes` | `{ requestId, text }` | `Note`. Idempotent by request ID; text may be empty |
| `POST /api/notes/:id` | `{ expectedRevision, text }` | `Note`. The page autosaves; a stale revision returns 409 `NOTE_REVISION_CONFLICT` |
| `POST /api/notes/:id/delete` | `{ expectedRevision }` | `{ id, deleted: true }` |
| `POST /api/notes/consolidate` | `{ requestId, notes: [{ id, revision }], provider, model?, effort? }` | 202 `NoteConsolidationReceipt` |

A note waits for consolidation when it has text and its revision differs from `consolidatedRevision`.
**Consolider** sends every waiting note at its displayed revision. The server writes one fixed request followed by the notes verbatim, oldest first, with their Paris writing times.
That text becomes Owner's message in a new assistant conversation (`claude-opus-5-5` from the page). The conversation reuses the request ID.
The assistant's existing `calendar_propose` tool can therefore cite the notes as a verified human source. Its items stay proposals until Owner accepts them in Calendar.
The notes are marked sent before the conversation starts; a failed start restores their previous state. A retry with the same request ID replays the receipt.
A note stays editable after it is sent; its next revision waits for the next consolidation. The message is limited to 12,000 characters (`NOTES_TOO_LONG`).
Note text stays local. It is never part of a page context or a commit.

## Calendar, phase 1

The frozen payload types are in `shared/calendar.ts`.
All browser writes require JSON, an allowed local `Origin`, and `X-Master-Board-Action: local`.
The interval is half-open: `from` is included and `to` is excluded. Both must be ISO timestamps with offsets.
The maximum query span is 93 days. Date-only items use Paris midnight when testing interval membership.

| Route | Input | Result |
| --- | --- | --- |
| `GET /api/calendar?from=<ISO>&to=<ISO>` | Query interval | `CalendarSnapshot`, Owner's view |
| `GET /api/calendar/agent?from=<ISO>&to=<ISO>` | Query interval | `CalendarAgentSnapshot`, filtered on the server |
| `POST /api/calendar/settings` | `CalendarSettingsUpdate` | `CalendarSettings` |
| `POST /api/calendar/items` | `CalendarItemCreate` | `CalendarMutationReceipt` |
| `POST /api/calendar/items/:id` | `CalendarItemUpdate` | `CalendarMutationReceipt` |
| `POST /api/calendar/connect` | `{}` | `CalendarConnection` with `state: connecting` |
| `POST /api/calendar/providers/accounts` | `{}` | Private `CalendarProviderAccountsView`, including verified accounts and sign-in state |
| `POST /api/calendar/providers/connect` | `CalendarProviderConnectInput` | `{url}` for provider sign-in |
| `POST /api/calendar/providers/remove` | `{id: UUID}` | `{ok:true}` after local disconnection |
| `POST /api/calendar/providers/refresh` | `{}` | `{ok:true}` after requesting the latest bounded window |

These provider POST routes are browser-only. They require the same Origin and action-header guard and are not agent routes.
`CalendarProviderConnectInput` requires `provider: google | outlook | microsoft365` and `expectedEmail`; application credentials are optional when a matching registered client is already saved.
`CalendarSnapshot.providers` reports account state, last successful time and coverage to Owner. Agent snapshots omit accounts and provider credentials.
See [Google and Microsoft calendars](calendar-providers.md) for grants, selection defaults, pagination and stale-cache behavior.

Settings updates patch only the listed calendars. A stale `expectedVersion` returns 409 `CALENDAR_SETTINGS_CONFLICT`.
New settings start with the Routines calendar disabled. Existing settings retain their saved visibility choices.
Routine outcomes also include `stopped` for restart interruptions. The UI displays `unknown` as “No record”.
Schedule projections start at the earliest known existence; they never invent occurrences on earlier days.
See [routine projection and Reader coverage](night-block.md#routines-in-the-calendar).
Calendar notices contain at most one entry per source and cause.
`CalendarItemType` also accepts `perso` for personal Board tasks.
Personal items always appear as `Occupé` in agent views, even when the Board calendar allows titles.
This applies to lists, proposals and replayed mutation receipts; busy projections also omit `createdBy`.
Only Owner can edit a personal item or remove its personal type. Agent edits return 403 `CALENDAR_PERSONAL_READ_ONLY`.

`CalendarEvent.createdBy` is an optional source-owned field: `owner | coordinator | coach | tutor | reader | system`.
Direct human creation and explicitly authorized human create commands use `owner`.
Suggestions and extractions retain their original agent; accepting, editing or matching them never changes the target's creator.
Coach actions use `coach`; generated routine occurrences use `system`.
Unknown external and legacy creators stay absent. Legacy extraction creators are recovered from their persisted extraction.
Clients cannot supply or change `createdBy`. Existing JSON items and settings remain compatible, with no identity or revision rewrite.

Item updates compare the opaque `expectedRevision`. A stale revision returns 409 `CALENDAR_REVISION_CONFLICT`.
Create and update requests use UUID `requestId` values. Repeating the same request returns `replayed: true`.
Reusing a request ID with different parameters returns 409 `CALENDAR_REQUEST_CONFLICT`.

The server owns `calendar_items`, `calendar_commands`, `calendar_receipts`, `calendar_source_requests`, `calendar_reminders`, and `calendar_meta` in `board.sqlite`.
External-source request fingerprints are reserved before invoking their writer, including across an interrupted request.
Coach cards remain in `coach/today.json`. Calendar completion delegates to the existing locked, revision-checked writer.
For Coach cards, only `changes.state: done | planned` is supported; `planned` maps to the source's `open` state.
Other Coach edits return `CALENDAR_COACH_STATE_ONLY`. Trial, routine and EventKit items are read-only.
Trial source states remain visible through `sourceState`. A recorded check never becomes a claim of mastery or automatic completion.
Routine times come from the allowlisted native definitions and daily registry schedules. Unsupported schedules get no invented time.

For an untimed report task, use `start: "2026-10-26"`, `allDay: true`, `end: null`, and `due: "2026-10-28"`.
An independent reminder uses `at: "2026-10-26T09:00:00+01:00"`. This creates no work slot at 9 a.m.
Editing the display date or deadline does not move an independently requested reminder.
Supply `reminders` explicitly to replace reminder times; omit the field to preserve them, or supply `[]` to cancel them.
Accepting a proposal with `changes.state: planned` does not activate its proposed reminders.
Completion and abandonment cancel pending and inactive reminders.

The existing server checks reminders every five seconds. It creates no new launchd job.
`CalendarSnapshot.now` exposes today's delivered, missed, limited and failed reminder receipts.
Past reminders on startup, or reminders delayed by over one minute, become `missed` without a notification.
The server persists a claim before invoking macOS. A crash or notification failure leaves a visible `failed` receipt without a retry.
`delivered` means the macOS notification command completed; it does not prove that Owner saw the notification.
The limit is three agent-origin attempts per Paris day. Explicitly accepting proposed reminders retains their agent origin.
Reminders requested directly by Owner have no daily cap. The Coach's verified-new-fact rule still applies to agent proposals.

### Coordinator tools

Only the enrolled coordinator receives these tools. Native credentials and the current server turn determine authority.
No caller-supplied `messageId`, role flag or text claiming permission can authorize a command.

| MCP tool | Local route | Behavior |
| --- | --- | --- |
| `calendar_list` | `POST /agent-api/calendar/list` | Filtered snapshot, `boardRevisions`, and `eventReferences` for visible title-level items |
| `calendar_propose` | `POST /agent-api/calendar/propose` | `CalendarProposeInput`: one verified human source, ordered candidates, or an empty extraction |
| `calendar_authorize` | `POST /agent-api/calendar/authorize` | Freeze `{ requestId, action }` during an active human-origin turn |
| `calendar_execute` | `POST /agent-api/calendar/execute` | Execute `{ commandId }` in the same assistant conversation |

`calendar_authorize` does not execute the action. It returns `CalendarAgentAuthorizedCommand` with the immutable command ID.
For personal items, the response omits `action`; the complete frozen parameters remain stored for execution by ID.
A human-origin turn can freeze at most five commands. An automatic turn can execute an existing command unchanged.
An attempted new create command during an automatic turn becomes a proposal; an attempted update is refused.
Execution accepts no parameter overrides and remains idempotent after a restart.
Agent mutation receipts also use the filtered view. `expectedRevision` is returned only for a visible title-level item.
Human source verification authorizes a proposal only; it never turns that proposal into a commitment.
The automatic-command fallback retains its separate agent-suggestion label and never claims verified human provenance.
Coach and Tutor receive `calendar_propose` through `POST /input-api/calendar-propose`, using their active managed process capability.
The global question credential cannot authorize that operation.
See [phase 2](calendar-phase2-contract.md) for GitHub refreshes, native message identity, Reader exports and the match-confirmation route.

### EventKit bridge

Build the local mini-app with `node scripts/build-calendar-bridge.mjs`. This command neither installs nor launches the app.
The connect route opens `native/CalendarBridge/build/Master Board Calendars.app` using `/usr/bin/open`.
If that build is missing, it returns 503 `EVENTKIT_APP_UNAVAILABLE`.
The native process owns EventKit authorization and polls the loopback server every 15 seconds, also observing EventKit changes.
Apple requires full Calendar access for reading. This phase implements no EventKit save, move or delete operation.
See [Apple's access migration guidance](https://developer.apple.com/documentation/technotes/tn3152-migrating-to-the-latest-calendar-access-levels).

`<dataDir>/calendar/bridge.json` has mode 0600. It contains the loopback URL and a persistent bridge-only bearer token.
`GET /calendar-bridge/config` supplies the selected calendar IDs, settings version, and the window from seven days ago to 60 days ahead.
`POST /calendar-bridge/snapshot` accepts only selected-calendar events and rejects stale settings versions.
The snapshot `state` is `connected`, `denied`, `not-determined` or `unavailable`. The bridge posts its state before it asks for access (#330).
Connect (and Reconnect) stops the bridge named by `bridge.json.pid` before it opens the app. Only a process whose executable is the bridge app is signalled.
The server opens the bridge again when its heartbeat is older than 90 s, or when an opened bridge posts no snapshot for 2 min. It does this at most once per 10 min.
These native routes require the bridge token, a loopback Host and no Origin. Browser action headers do not grant bridge access.
The bridge token cannot authorize UI edits or coordinator commands.

Discovery adds disabled calendars with agent access `busy`. Account names stay in Owner's view.
External event titles reach agents only after Owner selects title-level access.
The agent API constructs a separate allowlist projection. Busy entries contain an opaque ID, interval, `allDay`, and `title: Occupé`.
They contain no source, calendar name, account, provenance, links, notes or external identifiers.
Title-level entries still omit account and external-link metadata. Disabled calendars are excluded from all calendar views.
Since #446 the config also carries `blockWords` (the #343 track words). The bridge sends `notes` (at most 2000 code points) only for an event whose title starts with one of them exactly, in upper case, then « · »: a block the Coach wrote (`isCoachBlockTitle`; the block-ended signal keeps its own rule). Any other event sends at most `boardLink`: the Board path or ticket reference of its « OÙ : » line, never its text. The server drops any other `notes` or `boardLink` before it stores the snapshot. `notes` becomes `detail` and `boardLink` becomes `link`, in Owner's view only, where the panel reads them for « Ouvrir ». No agent projection carries them, and an observer (`?observer=1` or the `mb_observer=1` cookie) receives neither `detail` nor a Mac calendar `link` from `/api/calendar` or `/api/today`.
Permission denial clears the imported snapshot. A missing heartbeat becomes `EVENTKIT_BRIDGE_OFFLINE`; stale coverage remains explicit to Owner.

Native event identity uses `eventIdentifier` plus its original recurrence occurrence, or a stable single-event marker.
For all-day events, the updated bridge also supplies the optional civil `occurrenceDate` in its source timezone. It does not change the existing occurrence instant or stable ID.
Direct-provider deduplication uses that civil original date. Older UTC-only all-day caches remain ambiguous until refreshed; agent privacy stays conservative.
Moving a non-recurring event's time retains its identity. A recurring occurrence retains its original occurrence date.
The future-link resolver refuses ambiguous external IDs. A known event moved outside La Régie becomes read-only for agents.
No link-resolution result writes or recreates an EventKit event in this phase.
See Apple's [event identifier](https://developer.apple.com/documentation/eventkit/ekevent/eventidentifier) and [occurrence date](https://developer.apple.com/documentation/eventkit/ekevent/occurrencedate) contracts.

## Native conversation controls

Explicit ticket assignments use `GET /api/work/assignments` and `POST /api/work/assignments`.
Native agents use `board_work` through `/input-api/work`, with verified native identity and deferred caller-proof receipts. `action: comment` (#374) writes on the ticket thread and returns `{entry, link, github, deliveredTo?}`. `end` (`result.validation`) and `deliver` (`validation`) take `{by: 'owner' | 'agent', look?}` (#508 B; absent: owner; owner needs `look`, else `WORK_VALIDATION_LOOK_MISSING`); `action: validate` records a reviewer's or the coordinator's `pass` or `fail` (summary, at least one proof link, optional checks) on a delivery marked `agent` (`WORK_VALIDATE_NOT_ALLOWED`, `WORK_VALIDATE_OWN_WORK`, `WORK_VALIDATE_OWNER_ONLY`, `WORK_VALIDATE_ALREADY`, `WORK_VALIDATE_NO_DELIVERY`); `GET /api/work` rows carry `validation` (`by`, `look`, `state`, `validator`, `summary`) for the ticket's latest delivery.
See [the agent work contract](agent-work.md) for revisions, atomic switches, waits and explicit endings.
Inbox → Done reads `GET /api/inbox/done`: `InboxDoneSnapshot` (`shared/inbox-done.ts`), the explicit deliveries and the read mark of each ticket.
`POST /api/inbox/done/read` takes `{ticketId, through}` and moves that ticket's read mark forward only. Observer mode refuses it.
« Nouveau » (#443, replaces #376 Inbox › Activity and `/api/inbox/activity`) reads `GET /api/nouveau`: `NouveauSnapshot` (`shared/nouveau.ts`), built from reads the Board already has: the Asked rows (tasks agents recorded or finished, tickets agents started; the same privacy gate), the deliveries to validate, the catalogue (pages and native documents; a replaced or archived page is left out), the cards that wait for his answer, and what Today « Since your last visit » showed (an agent's reply to his page note, the morning brief and the work recall with their status, a failed one « pour toi », PRs merged by the catch-up). A row is private when it touches the Work gate's private tickets, sessions or pages, a private project or page, or when any of its fields names the private topic (`privateFields`, the same gate as Today and the Inbox); a private page never lends its title (« une page privée »). `items`: the open rows for him, then the other unseen rows (for him, to read, agent activity; each newest first), at most 300, each with `kind`, `title`, `url`, `project` (null for no project or a private one), `forYou`, `private`, `validation` (#508 B, kind `delivery` only: `{by: 'owner' | 'agent', state: 'pending' | 'validated' | 'returned', look?}`; an `agent` delivery is `activity` from the start, an `owner` one carries its `look` line) and `relevance` (#508: `you` = his task, a delivery to validate, a card, a practice line, a failed job, a page whose `needs` is read, answer or decide, or an agent's reply to his page note or question; `read` = a page or document with no declared need; `activity` = everything else: a ticket an agent filed, a task an agent added for itself or closed, a page that needs nothing, a merged PR, a job that ran fine); `seen`: the last 30 seen; `unseen`: the bell's count, the unseen rows with `relevance` `you` only; `unseenAll`: every unseen row, agent activity included; `forYou`: unseen rows that need his input. Before his first mark-all, it looks 7 days back. At the first start with « Nouveau », one baseline is written (`nouveau_state`, key `baseline`: the start of that Paris day) and never moved: an item older than it counts as seen unless it needs him (`forYou`: an open card, a delivery in review, a failed brief or recall, a task for him). Reading marks nothing; reading a page's latest version or a delivery in Inbox › Done counts as seen. `POST /api/nouveau/seen` takes `{ids}` or `{all: true}`; a mark is never removed; observer mode refuses it, and an observer's `GET` carries no private row's title or address. `/api/live` sends `event: nouveau` (data: a fingerprint, never a title) when the unseen rows change; the server reads every 3 s while a page listens. Neither route changes the attention counts or the sidebar badge.
The rows themselves come from `GET /api/work` (each ended assignment's `result`) and the ticket lanes of `GET /api/workspace`.
Question records can include `ticketId` and `assignmentId`; neither field creates an assignment.

| Endpoint | Work projection |
| --- | --- |
| `GET /api/work` | All ticket and session work views, counts, evidence and the relation index |
| `GET /api/relations` | Shared server model for waiting chains, the agents map and the recent runs river |
| `GET /api/tickets/:id/work` | Active and historical agents, scoped requests, artifacts, courses and related context |
| `GET /api/sessions/:id/work` | Current/historical ticket assignments and authored artifacts |
| `GET /api/work/index` | Typed entities, normalized relations and unresolved references |
| `GET /api/artifacts/:id/work` | Artifact relations, neighboring entities and related tickets |
| `GET /api/courses/:id/work` | Course membership and ticket links through explicitly linked artifacts |
| `GET /api/projects/:id/work` | Project relations using the canonical project ID from the index |

The shared contract is `shared/work.ts`. A null `since` means the transition time is unknown.
Activity observations expire after 30 seconds; persistent requests and declarations retain their own lifecycle.
A wait on an ended assignment, or a wait or blocker that another actor declared before the session's next activity, moves to `retiredDeclaration` (see “Activity projection” in the agent work contract).
Codex activity requires a live native writer and reconciled rollout lifecycle events; see step 6 of the agent work contract.

### Relations

`GET /api/relations` returns `RelationsSnapshot` from `shared/relations.ts`:
`{now, agents, tickets, questions, edges, chains, routines}`.
It uses the existing local read-route guards and permits observer reads. It performs no agent action.
`buildRelations(input, now)` is a pure projection; `loadRelations` reads the existing Board sources.
See [the complete synthetic JSON example](relations-example.json).

Agents contain their assignment runs, with role, ticket, start/end times, group, model, result and wait intervals.
The window keeps runs and resolved questions from the last 48 hours, plus active runs and open questions.
Personal runs use their own native ID and frozen execution receipt. Workflow summaries appear in `routines`.
Models come from timestamped transcript metadata, stored transcript usage records, or the run's launch receipt.
The latest model reported within the run wins. Missing evidence returns `null`; names and current settings never supply it.
Native metadata reads cover bounded heads and tails of already catalogued, exact session transcripts.

Each edge has `kind`, `from`, `to`, `runId`, `targetRunId`, interval timestamps, `evidence` and `source`.
Kinds are `spawned`, `coordinates`, `reviews`, `works-on`, `asks` and `waits-on`.
Node keys use `s:<session>`, `t:<ticket>`, `q:<question>`, `human:owner` and `blocker:<id>`.
`evidence` is `recorded` or `inferred`. A reviewer's explicit `start.reviews` target is recorded.
Same-ticket, overlapping runs supply an inferred review edge only. Native parentage remains independent from ticket grouping.

Wait declarations close on replacement, assignment end, or ticket switch. Closed intervals remain in the river.
Agent declarations expire after six hours without renewal. Human declarations keep their existing lifetime rule.
Answered cards are historical waits. A later native interaction also sets `resumedAfterAnswer`, without changing delivery receipts.
Participation cards and withdrawn cards do not block runs. System cards never attach to the run they merely reference.

Each chain ends at one blocker. `weight` counts distinct runs waiting directly or transitively behind it.
Chains sort by descending weight, then human blockers, then the oldest wait and a stable ID.
A working target gives `state: "working"` and `label: "Not stuck: it is working"`.
Cycles terminate safely and count each run once. Each chain has one action descriptor or `null`.
The descriptor names `answer`, `open-agent` or `open-ticket`; it performs no mutation.

Career text, private routine text and private catalogue names are masked throughout the response.
Private text in an identifier becomes a stable opaque identifier, preserving graph joins. Its action is omitted.
No question answer body, transcript text, prompt or credential is returned.

`shared/native-chat.ts` defines these payloads. They resume an existing native ID, not the separate Board assistant.
All writes require the usual local origin and action-intent header. They use UUID request identities for safe retries.

| Endpoint | Result |
| --- | --- |
| `GET /api/native/pins` | Local Codex pins and Claude Code desktop stars, with per-source availability |
| `POST /api/native/pins/import` | Add selected providers' pins; preserve names, archive state and existing pins |
| `GET /api/sessions/:id/native` | Current owner, destinations, capabilities, latest turn and pending native prompts |
| `GET /api/sessions/:id/native/events` | SSE `state` snapshots; no model call |
| `POST /api/sessions/:id/native/activate` | Enable the regular composer after confirming no competing owner |
| `POST /api/sessions/:id/native/send` | Dispatch the message using the session's qualified `delivery`. Returns `{requestId, delivery, outcome, turnId?}`. The explicit `delivery: "queue"` input skips steering. Idle sends and Claude sends use the durable queue. The first message is consent to continue here |
| `POST /api/sessions/:id/native/queue` | Save a message for the next turn, under its original request identity |
| `POST /api/sessions/:id/native/queue/:item/remove` | Remove an unsent message. `editing: true` requires a successful withdrawal before restoring an editable draft |
| `POST /api/sessions/:id/native/queue/:item/send` | Send a waiting message now. An active Codex turn accepts a steer; other active turns keep this action unavailable |
| `POST /api/sessions/:id/native/answer` | Answer the exact pending `turnId` and `promptId` |
| `POST /api/sessions/:id/native/stop` | Interrupt the exact Board-owned turn |
| `POST /api/sessions/:id/native/open` | Open/show `desktop` or `iterm`; choose `now`, `after-turn`, or `stop` |
| `POST /api/sessions/:id/native/title` | Confirm a supported native rename; otherwise refuse explicitly |

The snapshot reports `delivery: "steer"` only while its Board-owned Codex connection has an active native turn.
Steering uses that connection's `turn/steer` and `expectedTurnId`. A definite rejection queues the message once.
A missing acknowledgement returns `outcome: "uncertain"`. The durable receipt prevents another send or automatic requeue.
Other sessions report `queue`. The `after-tool` value is reserved for a later qualified Claude hook.
Model or effort changes wait for the next turn. Each queued item reports whether `canSendNow` is available.

Native approvals appear in the composer. An explicit native session grant enables `scope: "session"` on an allow answer.
The Board never synthesizes that grant for a request that lacks it. Typing a permission redirect is unavailable.
An idle Claude Desktop holder can still be released through the existing send path. A running Desktop turn stays queued.
Card and page answers keep the existing queue path and its 60-second release limit.

Use `target: "desktop"` for app navigation, without an automatic iTerm fallback.
For Claude, an existing Desktop owner opens its recorded `local_…` entry; its CLI UUID is not the Desktop entry ID.
A session without a Desktop entry can use the import link only after the server confirms that no other process owns it.
Presence takes the host surface from the exact PID even when the registry and startup argument name different conversations.
Those identities remain separate, and the server rechecks ownership at action time.

In demo mode, pin previews return an empty list and two unavailable sources with `reason: NATIVE_DEMO`.
The native app adapter stops before resolving a home path or calling either provider's metadata reader.
`POST /api/native/pins/import` returns HTTP 409 `NATIVE_DEMO` before reading pins, writing preferences or rescanning native sessions.
The normal local mode retains the existing preview and import behavior.

A queued open is not a completed handoff. Read its eventual receipt.
An interrupted connection is not proof that the native operation failed or that a new send is safe.
Reuse the original request ID and body to recover a lost acknowledgement.
The [native integration guide](native-conversation-integration.md) records qualified behavior and remaining limitations.

## T3 Code threads (read side, #530)

`shared/t3-chat.ts` defines the payloads. The Board server is T3's only client; the browser never sees a T3 token.
No token provider is chosen yet, so both routes answer `engine: {state: "not-connected", reason: "no-token"}` with status 200.

| Endpoint | Result |
| --- | --- |
| `GET /api/t3/threads/:id` | `T3ThreadView`: `{threadId, engine, timeline}`. `timeline` is null while the engine is not connected |
| `GET /api/t3/threads/:id/events` | SSE `thread` events, each a `T3ThreadView`; at most one per 50 ms |

`engine.reason` is one of `no-token`, `auth-refused`, `unreachable`, `timeout`, `failed`, with fixed words in `message`.
An invalid id answers 400 `T3_THREAD_ID_INVALID`. Observer mode: the snapshot is filtered; the event stream stays silent.

## Model spend from T3 Code (#555, slice 1)

`shared/usage-spend.ts` defines `SpendView`. The server calls T3's `server.getUsageSummary` RPC (contract 6) through the #530 client and maps it; the Board never prices a token.

| Endpoint | Result |
| --- | --- |
| `GET /api/usage/spend?days=14&resolution=day` | `SpendView`: totals in USD, per provider, per model (cost, `costSource`, `costKnown`), per day or hour, records per price source, T3 rate table status |

`days` is 1 to 90; `resolution` is `day` or `hour` (hour: at most 14 days); other values answer 400 `USAGE_SPEND_QUERY`.
`state`: `ok`; `stale` (T3 failed now, last good answer for the window, its `readAt` kept); `not-connected` (no token, refused, unreachable, timeout: `engine.reason`); `contract-unsupported` (contract below 4).
Without dollars, `totals` and `costSources` are null and `fallback` holds the Board's own token counts from `/api/usage`.
No token is stored today, so the route answers `not-connected` / `no-token` with 200 and never calls T3. T3's `sourcePath` is never copied. Observer mode: filtered.

## Coach and Tutor settings

Contracts: `shared/personal-agents.ts` and `shared/model-settings.ts`.
The two roles remain Claude conversations. Model selection does not transfer execution ownership or create another conversation.

| Endpoint | Input and response |
|---|---|
| `GET /api/personal-agents` | Existing role snapshots, input coverage and Reader receipts |
| `GET /api/personal-agents?view=shell` | Role status, latest reply, human send receipts and Reader run status |
| `GET /api/personal-agents/:role` | `PersonalAgentSnapshot`, including next-turn `model` and `effort` |
| `POST /api/personal-agents/:role/settings` | `PersonalAgentSettingsInput` → updated `PersonalAgentSnapshot` |

Both GET routes inspect ownership without releasing a conversation or starting a turn.
A queued role held elsewhere reports `status: "held"` and `hold: {owner, since, queuedCount, oldestQueuedAt, oldestAgeMs}`.
`since` is the first observation of that owner. Queue age uses the oldest queued event, including events attached to retries.
`hold` is `null` when no queued event waits for another owner. Existing Desktop ownership rules still apply.
The existing message composer provides the explicit human action that can release Desktop.

`POST /api/personal-agents/tutor/messages` also accepts optional `model3d` metadata:
`{lessonId, step, block, model, layer, head}`. The normal `{requestId, text}` fields remain required.
Models and tensor targets use the bundled closed catalogue. Layer and query-head indices are zero-based and model-bounded.
Unknown fields are refused. The Coach route does not accept this metadata.
The metadata is saved on the same `human-message` event and reaches the existing native Tutor prompt.
The response remains a `PersonalEvent` receipt. Replaying its request ID is idempotent; changed content returns HTTP 409.
The explorer reads the Tutor snapshot and shows only the run named by that event, with its ID in `run.eventIds`.
It never uses an unrelated latest reply. This extension starts no new scheduler, conversation or execution path.

At startup and before each pump, an expired retry from a dead owner is recovered after a two-minute grace period.
A live child keeps the retry fenced. Recovery retains the old run and returns only unfinished queued/running events to normal admission.
Completed, filtered and superseded events stay settled. Admission still permits one running turn per role.
Wake decisions emit one JSON line to stdout: `event: "personal-agent-wake"`, `role`, `decision`, `reason`, and `queuedCount`.
Decisions are `ran`, `withdrawn`, `held`, or `retry`. These lines contain no event payload, transcript or native ID.
An admitted wake is logged before its native driver starts, so a stalled native call cannot hide the decision.

The settings body is `{requestId: UUID, model: ClaudeModel, effort: ModelEffort | null}`.
An explicit effort must belong to the closed catalog above. `null` retains native effort selection without an override.
Unknown fields, unsupported choices and Codex models are refused. Existing Origin and action-header checks also protect this route.
Identical request replay returns the current snapshot without applying the change again. Changed content under the same ID returns HTTP 409.

Settings are durable in the role's existing SQLite configuration record. Saving them starts no turn and changes no permissions.
A running turn keeps its admitted `execution` receipt and native process. Only a subsequent claim reads the new settings.
Each new `PersonalAgentRun.execution` contains frozen launch settings and nullable provider-reported model evidence.
Historical runs keep that field absent. A settings change cannot rewrite their history or resolve an uncertain run.

The shell projection omits historical run reply bodies, automatic event payloads and the native segment registry.
Completed human events retain their exact receipt keys and request IDs. Pending human messages retain their text.
The latest visible reply and all failure, retry and unread metadata stay available.
Both list projections retain `known=` section negotiation and use separate caches.

`config.json` can supply initial settings with `personal.agentSettings.coach` and `personal.agentSettings.tutor`.
Each entry accepts optional `model` and `effort`; `effort` can also be `null`.
The default model is Opus 5.5. Existing explicit role/global effort settings are preserved; otherwise the value is `null`.
Once the user saves a choice through the endpoint, that durable role choice takes precedence over startup defaults across restarts.
The configuration file and role instruction files are not rewritten by the settings endpoint.

## Reader export and delivery status

`GET /api/personal-agents` adds `reader.progress: ReaderProgress`, defined in `shared/personal-agents.ts`.
These counts cover all registered batches, including those beyond the bounded `reader.batches` list.

| Field | Meaning |
|---|---|
| `batches` | Registered immutable batches |
| `exported` | Awaiting observations |
| `observed` | Observations saved; awaiting Tutor queue receipt |
| `delivered` | Completed batches; a nonempty result has a Tutor queue receipt |
| `pending` | `exported + observed` |
| `observations` | Durable observations across all batches |
| `tutorEvents` | Nonempty batches admitted to the Tutor queue |
| `errors` | Batches with a current recorded processing error |

`reader.runs` contains `ReaderJobReceipt` entries. New entries expose:

- `status`: `running`, `complete`, `partial`, `failed`, or `interrupted`.
- `exported`: `ReaderExportSummary`, or `null` if no valid export report exists.
- `availableExports`, `deliveredBatches`, `recoveredBatches`, `alreadyDeliveredBatches`, `pendingBatches`, and `observations`.
- `batchErrors`: bounded error codes with batch/file identities, without transcript text. `error` records a fatal job failure.

Delivery counts and observations on a run refer to deliveries made during that run. `pendingBatches` is the remaining registered backlog.
Recovered deliveries were already durable before the export pass. A later empty export cannot hide or discard them.
Historical receipts can lack the new fields. Display unknown coverage rather than inventing zero counts.

`ReaderExportSummary` contains `discoveredSources`, `queuedRecords`, `exportedBatches`, `exportedMessages`, `sourceErrors`, and `deferredBatches`.
Source discovery does not prove successful reading. Queued records are filtered input records, not learning observations.
`sourceIssues` lists opaque source IDs, optional native session identities, status and safe reason codes.
`deferredBatchIds` identifies batches still pending in the source Reader. Detail lists contain at most 200 entries.
`sourceIssuesOmitted` and `deferredBatchIdsOmitted` make omitted details explicit. Raw source paths and transcript text are excluded.

The Python adapter returns exit 0 with a versioned `complete` or `partial` report. Fatal failures use exit 2.
For compatibility, the consumer also accepts the previous adapter's exit 1 with a valid partial summary.
Partial source coverage does not invalidate successfully written exports. Valid batches continue to observations and Tutor delivery.
A fatal or malformed report authorizes no model calls; validated local packets remain pending for a later verified pass.
Each pass imports durable exports and resumes pending registered batches. Existing receipts prevent repeated model calls after observations were saved.
Batch failures remain visible and do not suppress other valid deliveries. Deferred source batches remain unacknowledged.
"Delivered to Tutor" means queue admission, not completed teaching or demonstrated learning.
`inputs.observed` belongs to the separate learning-input monitor. Do not label it as a Reader count.

## Role wakeups after question answers

A `board_ask_human` answer from the exact native identity of Coach or Tutor produces one `decision-answer` event.
The source is `board-questions`; the deduplication key is the question ID.
Its payload is exactly `{questionId, revision}`. The answer text and the private question token never enter the event.
The answer and event commit in the same SQLite transaction. Only after commit does the runtime attempt to wake the role.
Existing ownership, manual-mode, uncertain-run and enabled-state gates still apply.

`POST /api/requests/:id/answer`, `GET /api/requests/:id`, and the request list expose `answer.roleDelivery`:

```ts
interface RoleAnswerDelivery {
  role: 'coach' | 'tutor';
  eventId: string;
  state: 'queued' | 'running' | 'completed' | 'uncertain';
  runId: string | null;
  queuedAt: string;
}
```

Show `queued` as "Answer saved; role wakeup queued", and `running` as "Role wakeup in progress".
Show `uncertain` as "Wakeup needs verification". A completed wakeup alone does not prove answer retrieval.
Only `answer.collected` confirms delivery through the author's `board_await_answer` tool.
If a current role turn already collects the answer, its queued wakeup becomes completed without starting a redundant turn.
This completion can have `runId: null`; the tool collection receipt supplies the evidence.

Startup recovers unanswered delivery obligations: saved answers that are not collected, closed or deleted, and belong to a current role identity.
Recovery deduplicates by question ID. It does not wake arbitrary conversations, a role's task-only children, or native permission requests.
It never copies the answer into an agent message or treats a notification as approval.

## Managed role question authentication

The Coach and Tutor receive a private `master_board` MCP configuration for each admitted native turn.
It overrides only that MCP server for the launch. It does not edit global MCP settings or the role's permissions.
The helper uses a random run credential instead of the shared input-tool credential. Raw credentials never appear in prompts, tool arguments, public snapshots or database payloads.
Only a hash is stored in `managed_input_capabilities`. Private configuration files use mode 0600 beneath a mode 0700 directory.

Every managed input request checks the issuing server instance, run owner, native ID, recorded child PID, live child and expiry.
A fresh OS process-tree check confirms the helper descends from the recorded child. The run is checked again after that asynchronous inspection.
An expired, stopped, completed, interrupted or restarted run cannot use its old credential.
Stopping revokes authority immediately; normal completion also removes the private configuration files.

A managed caller can create questions and access only questions owned by its exact native identity.
It cannot submit an Owner answer, approve native permissions or control another conversation.
Questions expose `asker.attribution: "connection"` and `asker.runId` as their evidence. This does not claim transcript verification.
A later managed run of the same role receives a new credential and can retrieve its earlier questions through `board_await_answer`.
Managed helpers do not forward old per-question tokens; the current run proof and stored question owner authorize each operation.

While a Board run holds a thread, the shared input credential plus that thread's identity is refused with HTTP 403 and `MANAGED_RUN_CAPABILITY_REQUIRED`.
A run holds the thread from the issue of its credential to its revocation. A real tool-use ID in the transcript does not change this refusal.
A lane run holds only its lane conversation.

With no such run, a role's conversation is an ordinary native session. A chat Owner holds in Claude Desktop is the usual case.
It uses the same transcript and deferred-token route as every other conversation. Its questions show `asker.attribution: "confirmed-transcript"` and no `asker.runId`.
A declared identity with no transcript line fails confirmation and creates nothing.
The role's `mode` does not decide this: with one thread it is always `managed`, also during his chat.
`calendar_propose` stays a run-only tool.

A Board turn can start after a call passes this check, while the call reads its proof. So `ManagedInput.admit` runs again after the last asynchronous read, immediately before each protected read or change:

- The card store runs it for every caller: `ask`, `assertOwner`, `linkChatAnswer` and `mailbox`, and through `assertOwner` `touch`, `collect`, `disconnect`, `revise` and `settleAnswer`. A route cannot forget it. The call gets the same 403 and nothing changes.
- A run's caller must still be inside its run. A run that ended during the reads gets `MANAGED_RUN_EXPIRED` or `MANAGED_RUN_NOT_ACTIVE`.
- A work or knowledge route gets a required `check` from `ManagedInput.gate`. It runs just before the write, and before a stored result leaves.
- A background sweep waits while the turn holds the thread. A card or a work declaration stays `verifying`, and a retry's token stays inactive. After the turn, the next sweep publishes or applies it, if the proof exists and the deadline has not passed. Otherwise a card ends as `delivery-failed` with `VERIFICATION_EXPIRED` and an incident, and a work declaration ends as `failed` with `WORK_VERIFICATION_EXPIRED`.

`/input-api/knowledge/changes` and `/input-api/library/read` are the two exceptions. On the shared credential they claim no identity and return only shared data.
`tests/role-chat-input.test.ts` walks every POST route under `/input-api/` and every `INPUT_ACTIONS` entry during a turn. A new one fails that test until it has a case.

A Claude call's proof is bound to that call (PR 59): `confirmCaller` matches the tool name and rebuilds the request from the call's arguments, so an older tool-use ID cannot be reused for another action or other content. Codex records Board calls inside script cells and keeps its item-id proof.

Finish old native turns before deployment. Surviving pre-upgrade children do not receive a new capability retroactively.

`node --import tsx scripts/qualify-managed-input.ts --run-native` exercises one real Claude process against a synthetic local Board.
It checks author attribution, refusal of a forged declaration, the `decision-answer` event and capability revocation.
It uses a fresh native UUID, no installed role data and no real learner answer.

## Link verified historical delivery incidents

`GET /api/requests` separates unresolved `incidents` from `resolvedIncidents`.
A resolved incident retains its cause and attempts, plus:

```ts
resolution?: {
  questionId: string;
  at: string;
  kind: 'card-linked';
  evidence: 'confirmed-transcript' | 'managed-run';
}
```

This proves the card exists and belongs to the author. It does not claim that a failed await or cancellation succeeded.
The question's answer, collection receipt and closure remain authoritative.

The operator command `scripts/reconcile-role-input-incidents.ts` requires explicit `--data-dir`, `--home`, and `--role`.
It is read-only by default. `--apply` saves a private audit record and links only proven incidents.
Proof requires the exact root native transcript, the creation call's request ID and content hash, and each recorded failed call targeting that card.
Sidechains, title matches and declared identities alone are insufficient. Unproven incidents stay unresolved.

## Workflow settings registry

`shared/workflow-settings.ts` is the shared contract. The initial IDs are `reader`, `coach`, and `tutor`.
Codex automation definitions are not editable here yet. Provider and role permissions are immutable.

- `GET /api/workflow-settings` returns `{entries, proposals}`.
- `GET /api/workflow-settings/:id` returns one entry, including `version`, `settings`, `capabilities`, `running`, and `activeVersion`.
- `GET /api/workflow-settings/:id/history` returns `{changes, proposals}`. Each change records actor, time, before, after and approval evidence.
- `POST /api/workflow-settings/:id` accepts `{requestId, expectedVersion, settings, reason}`.
- `POST /api/workflow-settings/:id/rollback` accepts `{requestId, expectedVersion, targetVersion, reason}`. Rollback appends a new version.

Use the existing local origin and `X-Master-Board-Action: local` guards for writes. A version conflict returns HTTP 409 `WORKFLOW_VERSION_CONFLICT`.
Reload after a conflict. Do not retry a changed payload with the same `requestId`.
The journal is the source of settings. Configuration files seed it once; restarts do not overwrite saved settings.
A current passage keeps its settings version. Disabled means no next admission; use the existing stop action to stop an active passage.

```ts
settings: {
  enabled: boolean;
  provider: 'codex' | 'claude';
  model: ModelId;
  effort: ModelEffort | null;
  schedule: {kind:'manual'}
    | {kind:'interval';minutes:number;onWake:boolean}
    | {kind:'daily';times:string[];timezone:'Europe/Paris';onWake:boolean};
  limits: {kind:'codex'|'calls';maxCallsPerDay:number;maxTokensPerDay:number;maxTimeMs:number}
    | {kind:'claude';human:RoleTurnLimits;automatic:RoleTurnLimits;maxBudgetPerDay:number|null};
}
// RoleTurnLimits = {maxTimeMs:number;maxBudgetUsd:number;maxTurns:number}
```

Use each entry's `capabilities` for catalogs and limit bounds. Claude defaults are human: 900000 ms / $4 / 60 steps,
automatic: 180000 ms / $1 / 20 steps. Coach has $12/day; Tutor has no agreed daily ceiling (`null`).
The server reserves the allowed cost before launch. Reported actual usage releases the unused reservation.
Missing cost retains the reservation, including after restart. The role snapshot's `budget` exposes actual and reserved costs separately.
The daily budget follows Europe/Paris. Remaining daily credit can reduce a turn's native dollar cap.

The existing `POST /api/personal-agents/:role/settings` is an adapter. Include `expectedVersion` from `snapshot.settingsVersion`.
It changes only model and effort through this journal. Historical executions keep their recorded model and version.

The coordinator uses MCP `board_workflow_settings` (`action: read | update | rollback`) through `/agent-api/settings`.
The server derives its identity from the active, bound coordinator turn. Workers cannot use this route.
Resource increases, enabling, and model changes of unclassified cost create a concrete confirmation card.
No higher setting applies before Owner chooses Approve on that exact version. Refusal, closing, deletion and stale versions do not apply it.
The response is `{status:'confirmation-required', entry, proposal}` or `{status:'applied', entry, change}`.
A durable notice announces proposals and applied changes. A drawer Save is Owner's direct action and applies immediately to the next passage.
Changing permissions requires a separate code-policy change; no settings endpoint can authorize it.

### Reader accounting

Since 15/11 the Reader runs on `claude -p --model claude-haiku-5-5` with the Claude subscription login. Since 17/11 its effort is `medium` by default:
at `max`, Haiku thought until its output limit and the 120 s call limit stopped it (`READER_CALL_TIMEOUT`). The one-time migration
`2026-11-17-reader-haiku-effort` moved a Reader and the morning brief's readers from Haiku `max` to `medium`; a later choice of `max` is kept.
A full batch (about 180,000 characters) took 17–18 s at `medium` in a synthetic probe.
It runs in restricted and safe mode, with no tools, no MCP servers, no settings files, no hooks and no session file (`--no-session-persistence`).
A Claude Reader keeps its caps as `limits.kind: 'calls'`. A Codex Reader (`gpt-6-luna`, `limits.kind: 'codex'`) remains selectable:
it invokes `codex exec -m gpt-6-luna` through the installed CLI and ChatGPT login.
It ignores user configuration, uses read-only sandboxing and disables tools. Input is filtered text on stdin, never raw transcripts.
No OpenAI or Anthropic API credential is forwarded. The server validates observations and their exact source references before durable handoff.
Native action items are refused. Diagnostic `error` items are not tool actions; the final native turn must still succeed.

Initial limits are 8 calls/day and 100000 reported tokens/day. They are controls, not a dollar-price conversion.
`GET /api/personal-agents` includes `reader.budget`: day, calls, reportedTokens, inputTokens, outputTokens,
unknownTokenCalls, pendingCalls, limits, and `tokenLimitEnforcement: 'reported-after-call'`.
Usage is reported after execution: a call can cross the token threshold; subsequent calls are blocked.
An absent usage receipt is unknown, never zero. Failed calls count toward the hard call ceiling.
Cached input tokens are a subset of input tokens and are not added twice.
Exports, durable observations and deduplicated Tutor delivery retain their existing recovery contract.

### Bounded native role recovery

A logical role run has at most three native attempts. A failed attempt closes before its replacement starts.
The retry delays are 5 seconds and 20 seconds. SQLite stores the attempt receipts and the next due time before rescheduling.
Restarting between attempts preserves that obligation. A new human message takes priority over a pending automatic retry.
Each attempt retains the run's admitted model, effort and turn limits. The current daily ceiling still gates admission.
Each attempt reserves its cost separately. A missing cost stays reserved; retries cannot bypass the daily budget.

`PersonalAgentRun` adds:

```ts
status: 'running' | 'retrying' | 'completed' | 'uncertain' | 'resolved';
attempts?: {
  id:string; number:number; startedAt:string; finishedAt:string|null;
  childPid:number|null; error:string|null; costUsd:number|null;
  diagnostic: {exitCode:number|null;signal:string|null;lastErrorLine:string|null;
    limitReached:'time'|'cost'|'steps'|null} | null;
}[];
nextRetryAt?:string|null;
maxAttempts?:number; // 3
notice?: {runId:string;message:string;action:'retry'|'inspect'};
```

`diagnostic` on the run is its latest failure; attempt history retains earlier causes after success.
`lastErrorLine` classifies the last CLI diagnostic into an allowed error category. Arbitrary stderr text, paths and conversation content are omitted.
Do not present a known limit stop as an unspecified provider failure.
`PersonalAgentSnapshot.retry` gives `{runId,nextAt,attempt,maxAttempts}` without labeling the role "Needs a look".
While waiting, no model is running. `status` stays `idle`; a subsequent actual native attempt uses `running`.

After three failures with human work at stake, use `run.notice`: one sentence, one action.
`action: retry` maps to the existing resolve route with `action: retry`; `inspect` opens the native conversation before any explicit reconciliation.
A successful reply is published once for the logical run. Retried events keep their IDs and source keys.
A `decision-answer` wakeup remains queued during backoff. Only `answer.collected` proves retrieval.

A heartbeat-only failure is replaced automatically. After its retry allowance, the run is `resolved`,
`resolution: heartbeat-replaced`, and the event is `superseded`. Keep this in technical details; do not show an incident or block the role.
The next heartbeat can start normally. Older queued heartbeats are also superseded by the newest slot.

An unknown interrupted operation is different from a confirmed process exit. Never launch a second owner of its conversation.
An interrupted human operation retains the existing reconciliation guard. An orphan heartbeat remains fenced until its live child exits,
then becomes superseded without asking Owner. Legacy heartbeat-only incidents receive the same recovery on startup.
Stopping during backoff cancels the automatic retry. Disabling settings prevents admission and preserves pending work for a later enablement.
Each retry receives fresh run-scoped MCP proof; the preceding proof must be revoked before renewal.

## Workflow routine details

`GET /api/workflow-graph` includes an optional boolean `enabled` on each described workflow.
It copies an explicit registry setting. Legacy definitions and discovered jobs omit the field.
An unactivated template with `enabled: false` displays “Off by default”, with setup guidance.
Its graph status stays `not-built`. Observed failures, paused jobs and existing schedules keep their current labels and behavior.

`shared/workflow-details.ts` defines the contract. The catalog is an explicit allowlist:
`morning-brief`, `work-recall`, `evening-course`, `teaching-review`, `memory-consolidation`, `watch`, `reader`, `coach`, `tutor`.
It does not enumerate unrelated automations, private routines or system LaunchAgents.

- `GET /api/workflows` retains `WorkflowsSnapshot` compatibility and adds `routines: RoutineSummary[]` for these nine routines.
- `GET /api/workflows/:id/detail` returns `RoutineDetail`.
- `GET /api/workflows/:id/documents/:documentId` returns `RoutineDocument` with `format: markdown` and a formatted title.

`GET /api/workflow-repairs` returns `{incidents: RepairIncident[]}`, including closed episodes.
Each repair cycle rechecks the exact job and original steps before another repair action.
The failure snapshot, current observation, diagnosis, worker receipt and verification evidence stay separate.
An optimistic `revision` prevents asynchronous results from replacing newer receipts or reopening a closed episode.
A newer successful run must belong to that job and start after the latest attempt or worker result.
Fresh output checks can clear an originally unmet condition without a rerun. Cached checks cannot prove recovery.
Legacy output-only incidents can close from freshly executed checks of the same job.
A resolved episode has `state: fixed`, `closedAt`, and a short `resolvedNote`. A repair card from before #610 closes as source-resolved.
Unknown checks, future schedules and running processes do not prove resolution.
Browser incidents resolve only when their own retained error store is empty. Unrelated workflow success cannot resolve them.
A registry edit that moves an episode's exact steps to one new job moves the episode: `jobKey` changes and `observation` says so.
It moves only when the workflow no longer uses the old job. If the new job already has an open episode, the old one closes as superseded.

A step `source` can be `{kind:"claude-task",id,withinHours?}`, a Claude scheduled task, read-only.
Its place in `where` is `claude-task`. See [workflow sources](workflow-sources.md) for what is read and how runs map to results.

Eligible code repairs use one fresh Board-owned native conversation, even when Desktop holds the manager conversation.
The controller reserves the attempt in SQLite before launch. `attempts[].worker` records the separate native identity,
allowed files, queued/started/completed/blocked state, actual process start receipt, candidate result and blocked reason.
Restart reconciliation reads the worker's durable result. Missing receipts block a replacement; no conversation is resumed or signalled.
`verification` records pending, failed or verified recovery for the same job. A candidate result or queued manager notification cannot close it.
The graph projection includes this worker and verification evidence and keeps the failure visible until recovery is verified.

The policy permits code candidates for the Reader, Work recall and Morning brief. Each has an exact server/test file list
in `server/workflow-repair-native.ts`. One incident permits one worker; the daily limit is six workers and six diagnoses.
Each worker is limited to 15 minutes, 40 turns and $2. It uses the existing native task runner with isolated tools.
It can read and edit only copied allowed files. Shell commands, MCP servers, hooks, network tools and additional agents are unavailable.
It cannot edit live configuration, credentials, thread admission, UI source or installed code. Missing installed test files start as empty candidate files.
The manager receives the candidate directory and hashes for validation and installation through the normal workflow.
Manager notification intents retain their request ID and text before sending. A late queue receipt only updates that notification.
Only the existing guarded Work recall and Morning brief launchers permit an immediate rerun. Other jobs wait for their next scheduled run.
Config repairs, unsupported jobs and exhausted or uncertain workers stay with the manager. A human-only action (`fixKind: human`) creates no card from code (#610): the episode reads `needs-owner`, Workflows shows « A besoin de toi » with the diagnosis's plain French sentence `forOwner` (else a fixed line; the raw `cause` stays in the incident). Until the hand-off is sent, the row says « Pas encore transmis au Board manager ». With no Board manager at all (`NO_BOARD_MANAGER`), one plain card from that sentence reaches him instead, and the hand-off tells the Board manager to load ask-owner and ask him with `board_ask_human`.

Each detail has purpose, configured schedule, enablement, current state, execution stages, instructions, up to 20 recorded passages,
sources, settings capabilities and explicit gaps. `execution[]` separates the automation's launcher model from the worker models.
For example, changing a Codex launcher model does not change the native Claude editorial worker.
The automation TOML is read only from its exact allowed directory. The watch and consolidation adapters check their expected script in the plist.
A plist establishes a configured schedule, not a loaded service or a successful run.

`prompt.parts[]` contains actual saved Markdown or literal script instructions, with `sourceLabel`, `redacted`, and `truncated` flags.
No dynamic shell expression is executed to render an instruction. Missing or unsupported instructions stay unavailable.
Secrets, credential-bearing links and private routine lines are masked before reaching the browser.
No shared catch-all list of raw source files accompanies the routine list.

`runs[]` provides `id`, `startedAt`, `finishedAt`, `outcome`, `cause`, `execution`, and an optional `output` link.
A report file without a process receipt has unknown outcome and times. File modification time is not reported as execution completion.
Heartbeat replacement is `superseded`, not a completed mission. A retry is separate from current native execution.
A Coach journal section is appended to its output only when it references the run or matches its recorded Paris start time.
Do not attach an arbitrary journal section from the same day.

Output links use the actual page routes, such as `/routines/brief?document=:documentId` and `/routines/recall?document=:documentId`. API IDs remain `morning-brief` and `work-recall`; `routinePagePath()` provides the page mapping. The routine page fetches the document endpoint and renders Markdown in place.
It must not offer a raw `.md` file as the reading surface. Brief and recall documents identify the exact stored edition attempt.
Reader pass documents link only batch IDs recorded by that pass. Old passes without those IDs do not acquire guessed links.
Reader documents expose observations and source coordinates, never exported message text.
The Reader now archives the preceding receipt before another pass reuses the same daily key.

### Sources of the morning brief

`detail.sources` includes `version`, `editable`, `reason`, and `items` with the latest per-source coverage.
`url` is the publication page; optional `feedUrl` is the feed. `not-read` does not mean failed.
Watch and conversation-root sources are read-only. Their configured presence does not prove successful coverage.

Use the local origin and `X-Master-Board-Action: local` guards for source writes:

- `POST /api/workflows/morning-brief/sources`: `{requestId, expectedVersion, source, reason}`.
- `POST /api/workflows/morning-brief/sources/remove`: `{requestId, expectedVersion, sourceId, reason}`.
- `GET /api/workflows/morning-brief/sources/history`: `{changes}`.
- `POST /api/workflows/morning-brief/sources/rollback`: `{requestId, expectedVersion, targetVersion, reason}`.

`source` is `{name, url, feedUrl?, group, kind}`. Groups are releases, papers, engineering, clinical, analysis and community.
Kinds are primary, analysis and community. URLs must be public HTTPS addresses without credentials, local addresses or secret parameters.
Validation checks the address shape; it does not claim a successful HTTP fetch or qualified reading.
A version conflict returns 409 `NEWS_SOURCE_VERSION_CONFLICT`; reload before proposing a changed write.
A repeated request ID replays its result; divergent content returns 409. Rollback appends a journal version with before/after and actor.
The system labels the initial source import as `system`; explicit UI edits are attributed to `Owner`.

The actual news pipeline snapshots this catalog at admission. In-progress editions keep it, even if a source is removed during collection.
The next edition uses the next version. Empty source groups launch no reader. Old editions and their original source catalog remain available.
Source edits do not fetch a URL, start a routine or edit its automation TOML.

### Settings capabilities

Reader, Coach and Tutor expose their existing registry entries and use `/api/workflow-settings/:id`.
The brief, recall and course workers now read their per-stage model settings from the stage journal described below.
Their native Codex launcher and schedule remain read-only, with an explicit reason. The teaching review is also owned by Codex's native scheduler.
No conditional-write adapter for the native scheduler is qualified in this release, so no editable schedule copy is presented as applied.
The watch and consolidator remain read-only too. Unknown models, native effort defaults and missing receipts remain null or unknown.


## Routine stages, instructions and reading receipts

The additions to `shared/workflow-details.ts` are optional for older consumers. The server supplies:

- `detail.stages[]`, in execution order: `id`, French `title`, `role`, `provider`, `model`, `effort`, `input`, `output`, `promptPartIds`, `example`, `settings`.
- `example: {runId, metrics: [{key, label, value:number}]} | null`, derived only from the latest persisted passage. A missing metric stays absent.
- `run.read`, with `readReason` when provenance is absent, incomplete or filtered. No conversation body or summary is included.
- `detail.stageSettings`, for the three pipelines below. Reader, Coach and Tutor retain `/api/workflow-settings` and its existing version contract.

Morning brief stages are `trigger`, `readers`, `synthesis`. The readers stage includes the four public source groups, currently run two at a time.
Work recall stages are `trigger`, `collect`, `readers`, `verify`, `synthesis`. Collection and GitHub verification are deterministic code, not extra models.
Evening course stages are `trigger`, `collect`, `consolidation`, `save`. Validation and persistence do not create another agent.
The Reader shows filtering, extraction and durable handoff. Other routines show their actual configured processing role.
A manual worker invocation does not prove the native Codex trigger ran, so that stage has no invented execution counter.

The live pipeline and the detail page use the same instruction files under `server/prompts/`.
`news-readers.md` and `news-synthesis.md` supply the brief; `work-rules.md` plus the two work templates supply recall;
`course-consolidation.md` supplies the course worker. Parameters such as `{{date}}` and `{{context}}` remain visible placeholders in the instruction view.
The page never fills those placeholders with private run payloads. Runtime rendering substitutes data once, without evaluating code.
The native launcher still displays its saved TOML prompt; a static model name in that launcher does not override a worker's explicit settings.
All display parts retain the existing secret and private-topic masking.

### Per-stage model settings

Supported routine IDs and worker keys:

| Routine | Mutable stages |
| --- | --- |
| `morning-brief` | `readers` (Codex), `synthesis` (Claude) |
| `work-recall` | `readers` and `synthesis` (Codex) |
| `evening-course` | `consolidation` (Claude) |

Use these endpoints with the normal local origin and action-intent guards:

- `GET /api/workflows/:id/stage-settings` returns version, stage values, provider catalogs and native-schedule limitations.
- `POST /api/workflows/:id/stage-settings` accepts `{requestId, expectedVersion, stages, reason}`. Send the complete worker-stage map.
- `GET /api/workflows/:id/stage-settings/history` returns the append-only change history.
- `POST /api/workflows/:id/stage-settings/rollback` accepts `{requestId, expectedVersion, targetVersion, reason}` and appends a new version.

Each stage value is `{provider, model, effort}`. Models and efforts use the closed provider catalogs.
Changing provider, tools, permissions, an unknown stage or the native launcher is refused.
The UI's explicit Save is attributed to Owner; initialization is attributed to the system.
A stale version returns 409 `ROUTINE_SETTINGS_VERSION_CONFLICT`. Reusing a request ID with different content is a conflict too.

The `routine_stage_settings` journal is the actual configuration source for the workers.
Brief and recall capture settings with their persisted admission; all calls in the passage keep that snapshot.
Course consolidation freezes its settings before preparing its native turn. Receipts record the settings version and chosen native launch arguments.
Changing model or effort invalidates incompatible native-response caches; an old model's response cannot be relabeled as a new model's work.
A failed latest passage does not borrow a successful example from an earlier edition.

**Native schedules remain explicitly unqualified.** `schedule.editable` is false and includes the real current schedule and a reason.
Supplying `schedule`, `rrule`, `hour` or `time` returns 409 `ROUTINE_SCHEDULE_NOT_QUALIFIED` without a journal change or TOML write.
The Codex launcher model is likewise refused with `ROUTINE_STAGE_NOT_QUALIFIED`. This release does not install a second scheduler.

### What a passage read

`run.read` is one of:

- `{kind:'sources', sources:[{id,title,url,state,items:[{title,url,state}]}]}`. Item state is `opened` or `retained`; an unrecorded page title is null.
- `{kind:'conversations', conversations:[{sessionId,title,href,state}]}`. Links use `/agents/:id`. Only confirmed work-folder metadata is exposed.
- `{kind:'batches', batches:[{id,state,observations,href}]}`. Only the exact recorded batch IDs of this pass are linked. New passes preserve the observed batch state in `batchStates`; a later delivery cannot rewrite that historical state. Older passes without it show unknown, never the current batch state as a past fact.
- `{kind:'documents', documents:[{id,title,href}]}` for newly recorded course input metadata.

New brief runs persist bounded public page-open receipts, including opens observed before a later failure.
Retained articles provide their saved titles. Unknown open URLs are grouped separately, not assigned to a guessed publication.
Legacy runs expose only retained evidence and state that the full open list is unavailable. No transcript is reread to fill a gap.
Credential-bearing links, account pages, private topics and private or unclassified conversation locations are excluded.
A private item cannot reappear as an unattributed open URL. Source-edit responses and their history use the same public projection.
These filters affect presentation; they do not delete historical receipts or change the meaning of a completed source read.

## Reader work-session exclusions

Reader export receipts now include optional `excluded: {agora, managed_role, automation, private}`
session counts and `rescanned`. Historical receipts omit them. The current job
also requires `workPolicy: {revision: "work-sessions/2", sha256}` before any model
call. This binds the pass to the local, content-free `work-policy.json` snapshot.
Historical receipts with revision 1 remain readable, but cannot authorize a call.
Only verified interactive sources with a human message qualify. Native automation
origins, automation targets, headless runs and explicitly excluded private
identities never qualify. These checks precede export and supplement text filtering.
`unsupportedBatches` counts deferred batches that exceed an existing message or
batch size limit. They remain in the local queue; valid batches can proceed.
`deferredCauses: [{code, count}]` groups all deferred batches by safe reason code,
including `READER_NATIVE_PROOF_MISSING`. These are valid partial exports, not job
failures. If the export process fails globally, `ReaderJobReceipt.exportFailure`
retains `{code, count, exitCode}` from its structured diagnostic; no stderr text or
native source content is exposed. `error` contains that precise code when known.

`ReaderBatchReceipt.state` can be `excluded`. These are pending exports or saved
observations blocked by the current source policy. They are not pending work and
do not generate a Tutor event. `progress.excluded` counts them when nonzero;
`ReaderJobReceipt.excludedBatches` counts excluded saved export files skipped by
that pass. Existing confirmed deliveries retain their historical status.

Queued `PersonalEvent` entries can include `sourcePolicyError`: null when allowed,
or `READER_WORK_POLICY_UNVERIFIED`, `READER_SESSION_UNVERIFIED`, or
`READER_SESSION_EXCLUDED`. The Tutor checks the current policy before processing
Reader observations, including old deliveries. Blocked events stay queued without
a model call. They do not block a human message or verified work. The error is a
current admission result, not a historical delivery receipt.

The read-only CLI census, its estimation method and rewind semantics are described
in [Reader backfill](reader-backfill.md). No new activation or budget API is added.
An explicit local incident purge is documented in [Reader privacy](reader-privacy.md).

## Personal role cost receipts and session history

`PersonalRunAttempt.usage` separates `sessionTotalUsd`, `baselineUsd`, `costScope`,
`contextTokens`, `inputTokens` and `outputTokens`. `costUsd` is the measured
increment for the attempt. Unknown increments remain null and reserve their cap.
Old corrected receipts use `costScope: legacy-interval`; original estimates stay
in the local audit table. A `runId:2` denotes a second process, not a second meter
reading. Budget-limit failures do not automatically create that process.

`PersonalAgentSnapshot.sessions` lists current and retired native IDs, retirement
times and reasons. `PersonalAgentRun.rotation` links a fresh turn to its previous
native ID. Retired conversations remain readable, but cannot run through generic
chat or terminal admission. Current managed role capabilities can collect the
role's old question answers; generic callers get no additional privilege.

The Tutor schedule is `manual` (events only) and `nextWakeAt` is null. Changing it
to a timer returns 409 `TUTOR_EVENT_SCHEDULE_ONLY`. The Coach default is a six-hour
registry interval. See [personal cost control](personal-agent-cost-control.md).

The Tutor's automatic cost cap is $4. A journaled one-time migration changes only
the old $1 automatic cap. It preserves the existing $70 daily ceiling and any
other daily value. Current turns keep their frozen settings version. The existing
settings and rollback endpoints remain unchanged; no activation is performed.

The managed Tutor uses a scoped Git entry point for journal and course commits.
See [Tutor authoring](tutor-authoring.md). Role settings files remain unchanged.

## Video comments and kept-comment outbox

A document note can use `anchor.video` instead of `anchor.selector`:

```json
{"blockId":"video","src":"video.webm","time":72,"duration":90,"frame":null}
```

The requested document `revision` remains mandatory. The server verifies the block and source against that bundle.
It validates the time against the authored duration, or retained timing data.
A recording with neither can supply its browser-measured duration.
The optional frame is a small JPEG or PNG data URL. A failed capture does not prevent saving.
`GET /api/page-notes/:id/frame` returns the local still, or 404 when unavailable.
`GET /api/page-notes/:id/context` returns the saved note and its full video anchor.

The original entry's JSON `<script id="timing">` provides beats.
A beat contains `id`, `chapter`, `start`, `speech_end`, and `end`.
Selection uses `start <= time < end`, including silence after speech.
The server replaces client-supplied beat, caption and scene labels.
It keeps captions overlapping the selected beat and its two neighbours.
Without timing, it keeps the matching cue and labels any known scene separately.
Old comments stay on their original revision. Their timeline marks never move to a newer video.

For `board_page_notes`, action `note` accepts optional `revision` and `video`.
A video note can include `correctionRound`. It appears below that video with its time and round.
Corrections preserve the original comment anchor and video revision.

| Route | Request | Result |
|---|---|---|
| `GET /api/note-outbox` | | Public pending comments, counts by entry, and recent destination receipts |
| `POST /api/note-outbox/send` | `{requestId: UUID}` | The saved batch and its receipts |
| `POST /api/note-outbox/:id/retry` | `{destinationId?: UUID}` | Retry blocked destinations, or only the selected destination |
| `GET /api/note-outbox/:id/:destination/context` | | The immutable destination packet with full comments and context |

A batch includes human comments and replies on open threads. It excludes bare highlights and agent replies.
Send now, queued and delivered comments are excluded. Blocked individual sends can enter a new batch.
Private entries and private text are excluded from global counts, previews, packets and bulk Send.
A failed classification also excludes the entry. Private comments retain their own thread's Send control.

Send claims note identities in SQLite. It saves exact words, versions, anchors, destinations and messages before admission.
Comments resolving to the same native conversation share one message.
A currently unlisted creator uses the existing project-owner route when an owner exists.
A repeated request returns its existing batch. New comments belong to a later request.
A comment claimed by a batch cannot be sent separately.

Each destination retains its own request ID and receipt. Retry never rebuilds a successful destination.
Queued means accepted in the chat queue. A completed native turn confirms delivery.
A later failed or interrupted turn returns an uncertain destination to the outbox.
An uncertain destination is never automatically replayed.
Restart recovery preserves pending batch bytes and reconciles Claude admission with the existing native transport.
An interrupted Codex admission stays uncertain because that queue cannot confirm a previous request.
Messages exceeding the native text limit link the complete frozen local packet.

## Inline Ask on a passage

A quick Ask uses the page or document notes POST with `kind: "ask"`. After an agent answers, submit a follow-up through the same route with `kind: "reply"`, `replyTo` set to the Ask ID, and `askAgent: true`. The agent receives the original passage, question and recent replies.

`POST /api/page-notes/:id/promote` keeps an answered Ask as a comment. Its ID, passage, version and replies carry over. A repeat request returns the same comment. Pending Asks return 409. The normal mutation guard refuses observer and foreign-origin requests.

## Continue a comment thread in chat

`GET /api/page-notes/:id/chat` prepares a read-only preview of the whole shared thread.
It returns the title, section, page version, ordered entries, target native session, text and snapshot revision.
Human comments with no batch and `askAgent: false` are excluded. Agent replies stay included.

`POST /api/companion/note-threads/:id/send` takes `{requestId, expectedRevision, continuation}`.
The request ID is new. A comment request ID is refused.
The server checks the snapshot revision and builds the complete message from the saved thread.
It freezes the packet before submitting it to the existing native chat queue.
Retries use the same request ID, frozen text and target. A changed payload under that ID is refused.
Acceptance reserves the real turn ID, including while another turn runs.
The first successful acceptance writes `continuedInChat: {turnId, at}` on the root note.
The native queued message and turn carry `fromNote: {pageId, noteId, store?}`.
`GET /api/page-notes/:id/continued-in-chat` returns that first receipt and its chat URL, or null.
There is no cancellation endpoint. A cancelled draft makes no server write.
Foreign origins, missing action headers and observer sends are refused by the normal mutation guard.
Private thread text is refused before a public agent can receive it.

`GET /api/notes/:id/comments` and `POST /api/notes/:id/comments` use the same note contract for free-form Notes.
Their store is `note`, separate from `page` and `artifact`. `pageVersion` is the note revision being read.
Agent replies can name that store through `board_page_notes`.

## Artifact status

`GET /api/catalogue/status?key=page:<id>` reads the status block. Document keys use `artifact:<id>`.
The response contains `links`, `features`, `code`, change `news`, `version`, `seenVersion`, and check times.
`updatedAt` includes declaration updates. `checkedAt` is the last wholly successful GitHub check.
Each link and file comparison also retains its last successful `checkedAt` and a plain source error.
Add `refresh=1` to bypass the two-minute GitHub cache. A normal reader polls every 30 seconds.
Observer reads return cached facts only. Private entries return a masked, empty block and trigger no external read.

`POST /api/catalogue/status/seen` takes `{key, version}` with the normal local origin and action headers.
The marker only advances through that displayed version. A concurrent change remains new.
Foreign origins and observer writes are refused. Unknown keys return 404.

`POST /artifact-api/publish` accepts a native `status` declaration. Artifact manifests accept the same object.
Feature declarations include stable `id`, `title`, `anchor`, optional `ticket`, `pr`, `code`, and `deployment`.
Authors can declare Started, Owed, and Not started. GitHub alone supplies ticket and PR states.
Live requires explicit deployment evidence with an exact matching PR merge commit when a PR is linked.
See [agent pages](agent-pages.md#current-status-above-each-reader) for limits, attribution, and citation behavior.

## Work board

The [Work board contract](work-board.md#http-contract) describes the request model, filters and retry-safe writes.
`GET /api/work-board` returns the same rows used by List, Sticky and Today.
`POST /api/work-board/todos` creates personal requests, changes human deadlines and links note lines.
Its `restore {requestId, id, expectedRevision}` (#287) is his Restore on an obsolete to-do; an `update` of an obsolete row → 409 `WORK_BOARD_TODO_OBSOLETE`.
His row menu (#336) writes on the same route, with the revision he read (stale → 409 `WORK_BOARD_STALE`; `?observer=1` → 403):
- `postpone {requestId, id, expectedRevision, to, reason?}`: `to` is a Paris day or an ISO date-time; `reason` is optional, at most 300 characters (empty is null). The due date becomes `to` and `postponed` gets `{from, to, reason, at, by: "owner"}` (oldest first, 50 kept). A ticked to-do → 409 `WORK_BOARD_TODO_DONE`. `unpostpone {requestId, id, expectedRevision}` is its Undo: it puts `from` back and removes that entry, only while the due date is still its `to`.
- `close {requestId, id, expectedRevision, reason?}`: Close as not needed. `closed: {reason, at, by}` on the row; it leaves `rows`, groups, counts, Today and the project counts. `GET /api/work-board` lists his closed rows under `closed` (newest first). `restore` reopens it. An `update` or a `postpone` of a closed row → 409 `WORK_BOARD_TODO_CLOSED`.
- `delete {requestId, id, expectedRevision}`: `deleted: {at, by}`; the row is in no list and no agent read until `restore` (his Undo). An `update` of it → 404.
- #337: `create` and `update` take `label` (one word of the configured `todoLabels`, null clears it; another word → 400 `WORK_BOARD_LABEL_UNKNOWN`) and `backlog` (boolean). An open backlog row is never in Today, Late or the Today and late counts; the page folds it under Backlog. Only `board_project add_task` sets `createdBy {sessionId, name}`; this route refuses the field.

`GET /api/work-board/asked` (#337) → `{rows, labels, generatedAt}`: Work › Asked. `rows` are the to-dos an agent recorded (`createdBy`) and the tickets an agent started with `board_work` (the first native start; a delegation or his own move is not a start), newest first: `{id, kind: todo|ticket, title, label, backlog, state: open|in-progress|done|closed, projectId, ticketId, ticket, agent {id, name}, askedAt, due, revision, postponed?}`. A deleted to-do is not there; a closed or obsolete one is `closed`. Same privacy gate as `GET /api/work-board`; an observer gets the observer view.
It cannot tick an agent request. Agent state and evidence come from `board_work`.
`POST /api/work-board/notes/:id/read` acknowledges a short agent note.

The [Work page contract](work-page.md) adds `GET/POST /api/work/projects` and `PATCH /api/work/projects/:id` for local projects and durable visibility. Local task request edits use the same expected revision and retry-safe request ID. Their optional `taskStatus` preserves an exact source status during Undo.
Observer mode refuses all these writes.

## Local project home (#193)

A local project is a Board-owned project (`board:<uuid>`). GitHub projects never use these routes. See [the Work page](work-page.md#project-home).
`:ref` is the project id (URL-encoded) or its slug. All writes need the Board origin and its action header, and send `Content-Type: application/json` (also on `DELETE`).
Observer mode (`?observer=1` or the observer cookie) refuses every write with 403.

- `GET /api/work/projects` → `{projects, hiddenIds, captureAgents}`. Each local project is `{id, title, createdAt, slug, description, body, private, revision, updatedAt, parentId, counts, treeCounts}`.
  `parentId` (#339) is the parent project's id, or null. `treeCounts` is `counts` plus every sub-project's counts (children, their children…).
  `counts` is `{tasks, open, dueToday, late, pages, files}`. It counts both task stores: local tasks (`local_task_details.project_id`) and To-dos rows (`work_board_requests` with this `projectId`).
  `dueToday` counts open tasks due today (Paris day) that are not late. `late` counts open tasks past their due day or time.
- `GET /api/work/projects/:ref/home` → `{project, audit, tasks, obsolete, closed, pages, files, urls, parent, children, subTasks}`. Unknown project → 404 `PROJECT_NOT_FOUND`.
  - #336: a task of kind `todo` carries its `revision` and, once postponed, `postponed` (`[{from, to, reason, at, by}]`). `closed` lists the To-dos rows he closed as not needed: `{id, title, due, revision, reason, at, postponed?}`, newest first, out of `tasks` and every count.
  - `parent` (#339): `{id, slug, title, private}` or null. `children`: the direct sub-projects, `{id, slug, title, private, counts, now}`, where `counts` is the child's tree counts and `now` is `{text, who}` or null. `subTasks`: every sub-project's tasks (all levels), each a `tasks` row plus `project: {id, slug, title, private}`. They are not in `tasks`.
  - #458: `ancestors`: every project above, the root first (ends with `parent`). `parentPlan`: `{goal, end, milestones}` from the parent's plan (`projectGoal.text`, `projectGoal.due`, its milestones), or null. `timeline`: this project's `{end, milestones}`. Each child also has `goal` (its `projectGoal.text` or null), `timeline`, `refs: {pages: [{id, title, read}], files: [{linkId, title}], urls: [{url, title}]}` and `children` (its own sub-projects, same shape; the tree stops at 3 levels). `linkedFrom`: the projects and pages that link here, `[{kind: "project"|"page", id, slug?, title, private, why}]`, `why` one of `parent`, `link` (its pages, Home or audit), `plan` (its NOW link, a shared step, a resource) or `mention` (the page's latest text has `/projects/<slug or id>` or `/artifacts/<id>`). Round 3: on the last level shown, a child has `deeper` (how many sub-projects sit lower). A `mention` counts only a Board-relative path or the Board origin (`http://127.0.0.1|localhost|[::1]:<port>`). A page's `private` follows the Board's page rule (`isLocalOnlyPage`: career, `private: true` or private space in its facts, a private local project that links it or holds it as Home or audit, `localOnly`) or a career word in its title. For an observer (`?observer=1` or its cookie), the server masks: a private ancestor, parent or sub-project (`private: true` or a career word) keeps its id only (`title: ""`, `slug` = id), a private parent's `parentPlan` is null, a private child has no goal, NOW, dates, refs or children, its tasks leave `subTasks`, and a private `linkedFrom` page has no title and no id.
  - `audit` (#286): null, or the page `board_project audit` designated: `{pageId, title, exists, updatedAt, by, changed, read}`. `by` names who published the latest version ("Coach", a main agent's label, "Agent"); `changed` is that version's note.
  - `project`: `{id, slug, title, description, body, private, revision, createdAt, updatedAt, parentId}`. `body` is the project page in Markdown (15/11). `description` keeps the body's first 4000 characters for older builds.
  - `tasks`: `{id, kind, title, due, state, doneAt, owner}`, from both stores, sorted by due date. `kind` is `task` (a local task) or `todo` (a To-dos row). `state` is `todo`, `in-progress` or `done`.
  - `pages`: `{linkId, id, title, updatedAt, read, addedBy, addedAt}`. The title is the page's current title. `updatedAt` and `read` are null when the page no longer exists. Never a page body.
  - `files`: `{linkId, path, title, exists, addedBy, addedAt}`. `exists` is a stat when the home is read. The Board reads a file only to show it to Owner (#286, below).
  - `urls`: `{linkId, url, title, addedBy, addedAt}`.
- `PATCH /api/work/projects/:id` `{hidden?, area?, title?, description?, body?, private?, expectedRevision?, parent?}` (strict).
  - `parent` (#339): a project id or slug, or null to remove the parent. It needs no revision and changes no revision. `{parent}` alone answers with the projects list (as `GET`). A cycle (the project itself, or one of its sub-projects) → 409 `PROJECT_PARENT_CYCLE` with `chain` (slugs) and `hint`; nothing changes.
  `area` (#209) is `work`, `business`, `personal`, `learning`, `media` or `null` (To sort). It applies to any project id: local, GitHub or `config:<id>`. `{area}` alone answers with the projects snapshot, as `{hidden}` does.
  - `{hidden}` alone keeps its old answer: the visibility snapshot `{projects, hiddenIds}`. It also works for GitHub project ids.
  - `title`, `body`, `description` or `private` needs `expectedRevision` (else 400 `PROJECT_REVISION_REQUIRED`). The answer is `{project}`, the home's project block, with the next revision.
  - A stale revision → 409 `{code: "PROJECT_STALE", revision, project}`, with the current values. A rename keeps the slug. `body` is Markdown, at most 20 000 characters. `description` is the old name of the body: it replaces the body, at most 4000 characters.
- `POST /api/work/projects/:id/links` `{kind, ref, title?, requestId}` → the link `{linkId, projectId, kind, ref, title, addedBy, addedAt}`.
  - `page`: `ref` is a page id. A missing page → 404 `PAGE_NOT_FOUND`. The title defaults to the page title.
  - `file`: `ref` is an absolute path. A relative path → 400 `PROJECT_LINK_PATH_RELATIVE`. The title defaults to the file name.
  - `url`: `http` or `https` only, else 400 `PROJECT_LINK_INVALID`.
  - The same project, kind and ref twice returns the first link, unchanged.
- `DELETE /api/work/projects/:id/links/:linkId` → `{removed}`. It deletes the link only: the page stays in Library. Unknown link → 404 `PROJECT_LINK_NOT_FOUND`.
- `GET /api/work/projects/:id/files/preview?link=<linkId>` (#286) → `ProjectFilePreview` (`shared/work-projects.ts`): `{linkId, name, path, kind, bytes, mediaType, text?, data?, entries?, total?}`.
  - Only a file link of this project. Its path is resolved (symbolic links included) and read; nothing else. Another link id → 404 `PROJECT_FILE_NOT_LINKED`; a linked path that is gone → 404 `PROJECT_FILE_MISSING`.
  - His own Board only: the request needs `X-Master-Board-Action: local`, no foreign `Origin` and no cross-site `Sec-Fetch-Site` (else 403 `INVALID_ORIGIN`). An observer gets 403 `OBSERVER_READ_ONLY`.
  - `kind`: `markdown` and `text` carry `text` (UTF-8); `image` (png, jpg, gif, webp, svg) and `pdf` carry `data` (base64); `folder` carries its first 50 `entries` `{name, folder}` (folders first, hidden names left out) and `total`; `too-large` (over 5 MB) and `other` (binary) carry nothing to draw.
- `POST /api/work/projects/:id/files/reveal` `{linkId}` or `{path}` (#286) → `{revealed, linkId}`. Runs `open -R` on the real path: Finder shows it selected; the file is never opened. A `path` must have exactly the real path of one of the project's file links, else 404 `PROJECT_FILE_NOT_LINKED`. The write guard applies (Board origin, action header, no observer).

Library: `GET /api/catalogue?localProject=<id or slug>` returns the pages that project links. Each catalogue entry carries `localProjects: [{id, slug, title, private}]`. `GET /api/pages/:id` carries the same `localProjects`. #458: it also carries `linkedFrom` (the same shape as a project home's): the projects that link the page, plan it, or hold it as Home or audit, and the pages whose latest text links it. For an observer, `linkedFrom` and `localProjects` are masked the same way.
Private project: Today shows its To-dos rows as "Private project", and marks its linked pages `private`. Its home, the Work picker and the Library filter still show the name.

Agents use `board_project` (`POST /input-api/project`). The Board proves the caller like `board_night_block`: a Board run's credential, or this exact call in the caller's own transcript. A declared session id is never enough; an unconfirmed caller gets 403 `UNCONFIRMED_CALLER`, and the helper retries it.
Actions: `list`, `get`, `create` (idempotent on `requestId`, optional Markdown `body`), `describe`, `body` (replace the Markdown body with `expectedRevision`), `rename` (new title with `expectedRevision`; the slug stays), `add_task`, `task_state`, `link`, `unlink`, `audit`, `home`, `relate`. An unknown project → 404 `PROJECT_NOT_FOUND` with `available` (the slugs) and a `hint`.
`add_task` creates a To-dos row (`kind: todo`) in the project. No action ticks, completes or edits a to-do. #337: `label?` (one word of the configured set; else 400 `PROJECT_TASK_LABEL_UNKNOWN` with `labels` and `hint`), `backlog?`; the row stores `createdBy {sessionId, name}` from the proven caller. `list` adds `labels`. `get` gives each to-do `label`, `backlog` and `createdBy`.
#365: `add_task` requires `owner` (`owner`: a To-dos row of kind `todo` he ticks; `me`: a row of kind `agent` whose `owner {id, name}` is the proven caller), `why` and `doneWhen` (one line each, at most 300 characters), and `origin {by, at, quote?}` when `owner` is `owner` (default for `me`: the caller, now). Optional `files` (up to 20 paths or links). A missing field → 400 `PROJECT_TASK_FIELDS` with `missing` and a one-line `hint`; nothing is written. `task_state {project, task, state, result?, proof?, files?, reason?, quote?}`: `start`, `done` (needs `result` and at least one `proof` or `files` entry) and `drop` (needs `reason`) act only on the caller's own task; `done_by_Owner` acts only on his task that the caller recorded (needs `result` and a proof; `quote` is his words). Anything else → 403 `TASK_NOT_YOURS` with a `hint`; a done task → 409 `TASK_DONE`; a dropped task → 409 `TASK_DROPPED`. The call that finishes a task writes one Since-yesterday row (`Done: <title>`, id `task-done:<task id>`), returned as `logged`; a retry returns `logged: null`. `get` gives each to-do `owner` (null: his), `why`, `origin`, `doneWhen`, `result`, `proof`, `files`, `startedAt?` and `doneBy?`; `closed` rows an agent dropped carry `droppedBy`. A project's `open`, `late` and `dueToday` counts, the Work board's late count and Today's due and late lists never include an agent's task.
`todo_obsolete {project, todo, reason}` (#287, `reason` 1–300 characters) stores `obsolete: {reason, by, name, at}` on one of his open To-dos rows of the project (`by` is the caller's board id). The row leaves `GET /api/work-board`, Today, the project counts and the home's `tasks`; the home and `get` list it under `obsolete` (newest first, with its `revision`). A second call keeps the first record. `todo_restore {project, todo}` removes the mark. An unknown id → 404 `PROJECT_TODO_NOT_FOUND` with `todos` and `hint`; a ticked to-do → 409 `PROJECT_TODO_DONE`.
`home {project, page}` (#381) designates the project's Home page, the Board page its first tab « Accueil » (Home) shows; `audit {project, page}` (#286) designates its opening audit, shown in its own tab « Audit », never under Accueil. #450: they are two slots (until #450 `home` was an alias of `audit`; at the first start after #450 every page of that one slot moves to `home`, once, and the audit slot starts empty). Each call links the page to the project (the same link twice keeps the first). `page: null` clears the slot and keeps the link. A missing page → 404 `PAGE_NOT_FOUND`. The answer is `{home, url}` or `{audit, url}`, as in the home (`GET /api/work/projects/:ref/home` returns both `home` and `audit`, each `{pageId, title, exists, updatedAt, by, changed, read}` or null).
`relate {project, parent}` (#339) sets the one parent of `project` (`parent: null` removes it), like `PATCH {parent}`, with the same 409 `PROJECT_PARENT_CYCLE`. The answer is `{project, parent: {id, slug, title, private, url, children} | null, children, url}`. `get` returns `parent`, `children` and `subTasks` as the home does; `list` adds `parentId` and `treeCounts`. The work index (`GET /api/work/index`) carries a `parent` relation from each sub-project to its parent and an `in-project` relation from each local task to its project; `GET /api/projects/:id/work` for a local project adds `subProjects` (ids) and `tasks` (the tree's indexed tasks, each with `projectId`).
`board_publish_artifact` takes an optional `localProject` (id or slug). The Board resolves it before it publishes: an unknown project publishes nothing. The receipt adds `localProject: {id, slug, title, linkId, url}`.

## Project and Learning pages: goal, NOW, plan (#275)

A local project page and the Learning page show six sections in one column: Goal of the week, NOW, Waiting for you, Since yesterday, Plan, Resources. Each page has one record in `project_plans`, keyed by the project id or by `@learning` (the Learning page; a slug never contains `@`). The record never holds a card, a to-do or a link: those keep their own stores. Writes need the Board origin and its action header; observer mode refuses them with 403.

- `GET /api/plans/:ref` → `PlanView` (`shared/project-plan.ts`). `:ref` is a project id or slug, or `@learning` (URL-encoded `%40learning`).
  - `plan`: `{owner, projectGoal, goal, now, milestones, courses, trains, resources, cards, revision, updatedAt, updatedBy}`. `revision` 0: nothing written yet. `projectGoal` (#450, « But du projet », what exists when the project is over; a project page shows it above the goal of the week) is `{text, due?, source?}` or null (records before #450 have null). `goal` is `{text, proof, due, source, progress?, skill?}`; `now` is `{text, who, minutes, note?, link?, taskId?, sameAs?, then?}`; a milestone is `{id, date, text, state, goal?}` (`date` null: "then"); a train is `{via, kind: skill|concept|course, ref, label}`; a resource is `{id, kind: page|file|course|url, ref, title, sub?}`.
  - `now`: NOW as shown. A `sameAs` step (Learning) shows the project's NOW, with `sharedWith` and the To-dos row's `taskState`.
  - `waiting`: his open cards for this page (`tabOf` = owe; never a native permission or a Board observation): the record's `cards`, plus, for a project, cards on its local tasks; for Learning, practice or study cards, the Tutor's cards, and the Coach's cards with high learning. Each is `{id, title, context, options, private}`.
  - `since`: rows since yesterday 00:00 (Paris; `sinceFrom` is that day): the record's log (agents' `board_project log`, his edits), his notes, his ticks, the links he added, and agent starts and ends on the project's local tasks. At most 12, newest first.
  - `nowDone` (#286): he finished a NOW on this page at least once (Done on NOW, the current NOW's row ticked, or a row Start made ticked in the To-dos). The project page opens on Work when true, on Audit before.
  - `notes`: his notes from the add bar (Markdown). `usedIn` (Learning only): each skill, topic or course a visible project trains, with those projects. `mainProject`: the morning brief's main project.
- `GET /api/plans` → `{cards}`: one view per visible project with a goal of the week, the main project first, then Learning when it has a goal. Today no longer draws them (#449).
- `GET /api/today/left` → `{items, resume, generatedAt}` (#449): what Today opens on. `items`: his open to-dos (`kind: "todo"`, the Work row) and the NOW of each visible project and Learning that is his (`who` You; `kind: "now"`), ranked by importance (late, started, due today or the main project's NOW, other NOWs, later, no date; `shared/today-left.ts`). A project without a NOW is not in it. `resume`: the last thing he started and did not finish (a page opened at a newer version and not read to the end, `/artifacts/<id>?reprendre=1`; an open card with a saved draft; a to-do in progress), or null. An observer gets no private to-do and no private NOW text.
- `PATCH /api/plans/:ref` `{projectGoal?, goal?, now?, milestones?, courses?, trains?, resources?, cards?, expectedRevision}` (strict) → the view. Each field given replaces the stored one; `null` clears the project goal, the goal or NOW. A stale revision → 409 `{code: "PLAN_STALE", revision, plan}`. A change of project goal, goal, NOW or plan logs one "You" row. `board_project plan` takes the same fields.
- `POST /api/plans/:ref/start` `{requestId}` → `{taskId, state, link, view}`. NOW becomes one To-dos row (due today, in the project) in progress; a second Start reuses it. A `sameAs` step starts the project's row: one row serves both pages. No NOW → 404 `PLAN_NO_NOW`.
- `POST /api/plans/:ref/done` → the view. Ticks NOW's row. Not started → 409 `PLAN_NOT_STARTED`.
- `POST /api/plans/:ref/notes` `{text, requestId}` → 201 the note. `DELETE /api/plans/:ref/notes/:id` → `{removed}`.
- `POST /api/work/projects/:id/uploads` `{kind: file|photo, name, mediaType, data (base64), title?, requestId}` → 201 the file link (`addedBy: "owner"`). At most 10 MB. The bytes go to `<data dir>/project-files/<project uuid>/<requestId>-<name>`; the project links that absolute path, so `board_project get` lists it. A photo must be a PNG, JPEG, GIF or WebP whose bytes match its type and name, else 400 `PROJECT_UPLOAD_NOT_IMAGE`.
- `GET /api/work/projects/:id/uploads/:name` serves one upload the project links, and nothing else. An image renders; any other file downloads. The project home gives each upload's address as `files[].upload`.

Agents write the record with `board_project`: `plan {project, expectedPlanRevision, goal?, now?, milestones?, courses?, trains?, resources?, cards?}` and `log {project, text, result?, requestId}`. `project` is a project id or slug, or `@learning` (which takes `get`, `plan` and `log` only; any other action → 400 `PLAN_LEARNING_ACTION`). `get` returns the view as `plan`. An unknown `now.sameAs` → 400 `PLAN_SAME_AS_UNKNOWN`.

One-time seed (`seed-275-project-learning`): `server/project-plans-seed.ts` reads a local file, `<dataDir>/seed/project-plans.json`, and writes its first project plan and Learning record once, marked with the authors the file names, on the Board that has the project it names. Without the file nothing happens; the plans never live in git (#435). The public release ships a seed that writes nothing. A record someone already wrote is never replaced. Inventory tags follow the same rule: `<dataDir>/seed/catalogue-tags.json`.

## Work item pages (15/11)

A Work item (a GitHub issue, a local task or one of his to-dos) is a page: a title, a Markdown body and links. The Work page opens it in a side peek with `?item=<key>`; `/work/item/<key>` opens it as a full page. `<key>` is a board card key (`<projectId>::<ticketId>`, `todo-row:<rowId>`) or the item id (`shared/work-items.ts` `workItemId`).
Each title and body stays in its own store: a GitHub issue on GitHub, a local task in `local_tasks`, a to-do's title in its row. A to-do's body and every item's links live in `work_item_bodies` and `work_item_links`. Writes need the Board origin and its action header; observer mode refuses them with 403.

- `GET /api/work/items/:id/page` → `{id, kind, title, body, revision, writable, source, pages, files, urls}`. `kind` is `github`, `local` or `todo`. `revision` is the first 16 hex characters of the body's SHA-256. `source` is `{kind: "github", repository, number, url, state, syncedAt}`, `{kind: "local"}` or `{kind: "todo"}`. `pages`, `files` and `urls` have the project home's shapes. Unknown item → 404 `WORK_ITEM_NOT_FOUND`. An agent request is not a page: it lives on its ticket.
- `GET /api/work/items/:id/thread` (#374) → `{ticketId, entries}`: the ticket thread in time order. An entry is `{id, ticketId, kind: spec|question|progress|message|end, at, author {sessionId, name}, text, to? {sessionId, name, readAt}, question? {cardId, private, title, status, answer}, end? {prs, delivered}, mirror {state: board|pending|written|failed, commentId}}`. A private card has `text: null` and `title: null`. Read-only; agents write with `board_work` `action: comment` (docs/agent-work.md, Ticket thread).
- `PATCH /api/work/items/:id` `{title?, expectedTitle?, body?, expectedRevision?}` (strict) → the page. A title needs the title it replaces (`expectedTitle`); a body needs the revision it started from (`expectedRevision`), else 400 `INVALID_INPUT`. Either check failing → 409 `{code: "WORK_ITEM_STALE", current: {title, body, revision}}` and nothing is written.
  - GitHub: the Board reads the live issue, checks the text, then writes with `gh api -X PATCH repos/<repo>/issues/<n>`. GitHub has no conditional write, so another editor between that read and the write can still win; that window is one request long. A refused or silent write → 502 `WORK_ITEM_SYNC_FAILED`; nothing is retried. A draft without an issue → 409 `WORK_ITEM_READ_ONLY`. Body cap: 20 000 characters.
  - Local task: a compare-and-set on its title and body in one transaction. To-do: the body by revision, the title through the To-dos write path.
- `POST /api/work/items/:id/links` `{kind, ref, title?, requestId?}` → the link. Same rules as a project link (`PAGE_NOT_FOUND`, `PROJECT_LINK_PATH_RELATIVE`, `PROJECT_LINK_INVALID`); the same item, kind and ref twice returns the first link.
- `DELETE /api/work/items/:id/links/:linkId` → `{removed}`. The page stays in Library. Unknown link → 404 `WORK_ITEM_LINK_NOT_FOUND`.

Agents use `board_work_item` (`POST /input-api/work-item`), proven like `board_project`. Actions: `get {item}`, `body {item, body, expectedRevision}`, `rename {item, title, expectedTitle}`. `item` is an id or `owner/repo#12`. The answer is `{item, url}`. It never moves, ticks or deletes an item.

## Agent rooms (Groups)

The interface says "Group"; the code and routes keep `rooms`. Ticket #194 extends #116.
The browser opens a group at `/agents/rooms?room=<id>`. The shared types are in `shared/rooms.ts`.

A member joins as a **fork** (default in the spec) or **direct** (the main session itself, as before #194).
A fork is a new headless session forked from the picked main session by an injected `RoomForks`.
Its row keeps `mainSessionId`; `joinState` is `preparing`, then `ready` or `failed` with `joinError`.
Until a fork factory is plugged in, the default refuses with `ROOM_FORK_UNAVAILABLE`.

The service plugs in `server/room-forks.ts` (demo mode keeps the default). The main session is only read:
- Claude: Agent SDK `forkSession(nativeId, {dir: <session folder>, title: "<group title> · group"})`.
- Codex: a `codex app-server --listen stdio://` in the parent's folder, then `thread/fork`
  `{threadId, cwd, ephemeral: false, excludeTurns: true}` (codex-cli 0.167 `ThreadForkParams`) and
  `thread/name/set {threadId: <fork>, name: "<group title> · group"}`. A refused name keeps the fork.
- The fork's id is saved on the member at once, still `preparing`. The member is `ready` when the Board
  resolves the new `claude:<uuid>` or `codex:<uuid>` session (`native.reference`, the same lookup NativeChat uses).
  It looks again right after the fork, at each start and every 2 s, for 2 minutes from the join, also across a
  restart. The provider is never called twice for one member.

Fork `joinError` codes: `ROOM_FORK_PARENT_UNKNOWN` (the Board does not know the picked session),
`ROOM_FORK_FAILED` (the provider refused), `ROOM_FORK_INVALID` (no new session id), `ROOM_FORK_EPHEMERAL`
(Codex did not save the fork), `ROOM_FORK_NO_FOLDER`, `ROOM_FORK_UNRESOLVED` (saved, but not found within 2 minutes).
Only a fork call cut before its id was saved becomes `ROOM_FORK_INTERRUPTED` at restart.
A fork call cut by a Board restart becomes `failed` with `ROOM_FORK_INTERRUPTED`; nothing retries it.

| Route | Input | Result |
|---|---|---|
| `GET /api/rooms` | none | `{rooms}`: summaries with members, goal, decisions and status |
| `GET /api/rooms/:id` | `?after=<seq>` optional | The latest 200 messages, or only the messages with `seq > after` |
| `POST /api/rooms` | `{title, goal?, firstMessage?, mode?:'free'\|'round', members:[{sessionId, join:'fork'\|'direct'}], requestId}` | Create a group; reuse the request ID for retries. `mode` defaults to `round` (#279). The first message wakes one member in round order (the first named one, else the first in order); in free mode only the members it names (`@everyone`: all). `409 ROOM_MEMBER_UNREACHABLE` for a `direct` member the Board cannot reach (below) |
| `POST /api/rooms/:id/messages` | `{text, requestId}` | Post Owner's message; reset the agent round |
| `PUT /api/rooms/:id/goal` | `{goal}` | Set or clear the goal |
| `PUT /api/rooms/:id/decisions` | `{decisions, revision}` | Replace the list; `409 ROOM_DECISIONS_STALE` on an old revision |
| `POST /api/rooms/:id/close` | `{conclusion, requestId}` | Close; one conclusion per main session |
| `POST /api/rooms/:id/members` | `{sessionId, join?:'fork'\|'direct'}` | Add the session: itself (`direct`, the default) or a copy. A new member adds one system line, "Coach joined". `409 ROOM_MEMBER_UNREACHABLE` `{reason, sessionId, canJoinAsCopy}` when it cannot join as itself (below) |
| `POST /api/rooms/:id/members/:sessionId/retry` | `{}` | Send a member's undelivered message again (#279): one new wake and the line "Sent again to X". `409 ROOM_NOTHING_TO_RETRY`; in round order `409 ROOM_ROUND_BUSY` while another member has the turn |
| `DELETE /api/rooms/:id/members/:sessionId` | none | Remove membership and withdraw queued wakes |
| `POST /api/rooms/:id/continue` | `{}` | Clear the pause (also a hand-raise, whose card is closed) and reset the agent round |
| `PUT /api/rooms/:id/mode` | `{mode:'free'\|'round'}` | Speaking mode (#220). `free`: only a mention wakes an agent. `round` (the default for a new group since #279): each agent answers once, in order |
| `PUT /api/rooms/:id/order` | `{sessionIds}` | Speaking order: every member once, else `400 ROOM_ORDER_INVALID` |
| `PUT /api/rooms/:id/members/:sessionId` | `{muted}` | Mute or unmute a member. A muted member is skipped by the round and by mentions; the thread shows "X is muted and was skipped" |
| `POST /api/rooms/:id/members/:sessionId/stop` | none | Stop the member's live reply (the same stop as `POST /api/sessions/:id/native/stop`); `409 ROOM_NOT_REPLYING` when it does not reply. Writes "You stopped X's reply" |
| `POST /api/rooms/:id/next` | `{}` | Round only (`409 ROOM_NOT_ROUND`): stop and skip the current speaker, wake the next unmuted one; starts a round when none runs. `ROOM_NO_SPEAKER` when every member is muted |
| `POST /api/rooms/:id/pause` | `{}` | Pause by hand (`pausedReason: 'paused-by-you'`); `continue` resumes |
| `POST /agent-api/rooms/read` | `{roomId, fromSeq?, toSeq?}` | Read messages (see below) |
| `POST /agent-api/rooms/post` | `{roomId, text, requestId, needsHuman?}` | A direct member's reply after a fresh incoming tool read. `needsHuman: true` posts it as a hand-raise (below) |
| `POST /agent-api/rooms/needs-you` | `{roomId, question, requestId}` | Hand-raise from a member (`board_room_needs_you`; alias `needs_you`): see below |
| `POST /input-api/rooms/read`, `/post`, `/needs-you` | `{identity, input}` with the same inputs | The same three actions from the La Régie tools (`board_room_read`, `board_room_post`, `board_room_needs_you`) in any conversation, an open Claude Desktop chat included (#279). Caller proof as `board_project`: a Board run's credential, or this exact call in the caller's own transcript; the proven session is the member. A Board turn on that thread refuses it |

A call to `/agent-api/rooms/*` without a Board agent connection answers `403 ROOM_TOOLS_REQUIRED` and names the tools to use.

### A conversation held open in Claude Desktop: the Board takes it over (#335)

A message the Board sends to a conversation that Claude Desktop holds (from its page, the Companion panel, or a group
wake) is run by the Board itself, like T3 Code: same session id, same model and effort as the composer shows (the Board's
last settings, else the model and effort in the conversation's own history), streamed live in the thread.
- Desktop idle: the Board ends Desktop's exact process (`freeDesktopThread`, SIGINT then SIGTERM, bound to its presence
  file and start time), proves it gone, then starts its turn. The turn writes a plain `user` row with his exact words.
- Desktop busy (a turn, a pending question, background work): the message waits (`queueHold` `NATIVE_TURN_RUNNING` and
  kin, `holdUntil` in the snapshot, shown "Finishing in Desktop…"), looks again every 2 s, and takes over once Desktop is
  idle. After 10 minutes (`DESKTOP_FINISH_WAIT_MS`) it stops waiting: `queueHold` `NATIVE_DESKTOP_WAIT_EXPIRED`, and the
  message stays first in line for Send now (which waits again from zero).
- One writer only: the turn starts only after Desktop's process is gone, and a Board turn stops at once
  (`NATIVE_EXTERNAL_WRITER`) when another process takes the conversation.
- The thread says "Running here · Open in Desktop" to hand it back. Desktop shows the Board's turns at its next load.
- "Send to Desktop" (`delivery: "desktop"`, offered while `canSendToDesktop`) keeps the inbox route below as an explicit
  choice. A failure there holds the message with `NATIVE_DESKTOP_INBOX_FAILED`; it never becomes a Board turn by itself.
The state machine is `server/desktop-takeover.ts`.

### The Desktop inbox (#279, explicit since #335)

A conversation that a live Claude Code process holds (an open Claude Desktop chat, or a live role) has a cross-session
inbox: the Unix socket in `messagingSocketPath` of its presence file `~/.claude/sessions/<pid>.json`
(code.claude.com/docs/en/cross-session-messaging, "The session's inbox socket"). With the inbox route switched on
(`inboxRoomTransport(…, useInbox=true)`; off by default since #335), for a `direct` member that a live process holds, the Board writes one line there, `{"type":"user","message":{"role":"user","content":<envelope>}}`,
without the optional auth line. The session reads it as a message from another session, never as Owner's words.
The envelope names the group, the handle, why it is woken (mention or round turn), each new message as
`#<seq> <author>: <text>`, and how to reply (`board_room_post (roomId: …)`). The member's cursor moves to the
newest message it carries, so it can reply at once. A conversation no process holds gets a Board turn, as before.
Receipt (`room_inbox_deliveries`): `delivered` once the process accepted the line. The wake ends when the member posts
in the group, when its presence went busy and then idle after the delivery, or when the process is gone. Idle for 90 s
with no change after the delivery: `DESKTOP_DID_NOT_START` (for example a session that holds peer messages).

`turn` is `not-delivered` with `turnError` when the message did not reach the session: `DESKTOP_NO_INBOX` (Desktop
holds the chat and has no inbox), `INBOX_WRITE_FAILED`, `DESKTOP_DID_NOT_START`, or the hold code of a wake that waits in
the chat's queue (`NATIVE_HELD_IN_CLAUDE`). A round skips an undelivered member ("X could not be reached and was
skipped"); Retry sends it again. `ROOM_MEMBER_UNREACHABLE` reasons: `ROOM_SESSION_NOT_NATIVE` (not a Claude or Codex
conversation), `DESKTOP_NO_INBOX` and `BOARD_JOB_SESSION`. A session a Board background job runs (#278: its folder under a
job root, a registered tag, or a worker receipt) is never woken by a group, by inbox or by a Board turn
(`turnError: BOARD_JOB_SESSION`), and never receives a page message through an inbox.

On a chat's page, a message he sends with "Send to Desktop" while Claude Desktop holds that chat open (with an inbox)
goes to the open chat the same way, prefixed `[Master Board · Owner wrote this on the Board page of this chat]`, instead
of the Board taking the chat over. A plain Send takes it over (above). Pictures and page notes are never sent this way.

Browser mutations require the local origin and action headers. Observer writes are refused (403).
A closed group refuses posts, goal and decision edits, members and Continue with `409 ROOM_CLOSED`.

### Turns of a fork member

Only exact `@handle` mentions and Owner's `@all` or `@everyone` create a turn; only `ready` members get one.
A new member's handle is the first word of its name (`Claude · Launch plan draft` → `@claude`); a taken or reserved one gets `-2`, `-3`.
The handles `all` and `everyone` are reserved. An agent that writes them gets `ROOM_EVERYONE_HUMAN_ONLY`.
The turn's user message is the header, then every chat message after the member's cursor except its own:

```
[Group "Launch review"] You are @sol.
Goal: Choose the launch plan
Decisions: (none yet)
New messages since your last turn:
#1 Owner (human): @sol what is the weak point of option 2?
Reply normally; your reply is posted as the next message. Use board_room_read for older messages.
```

Above 32,000 characters the newest messages are kept, after a line `(N older messages: board_room_read)`.
If the newest message alone is too long, it is cut in the prompt only, with a note naming its `fromSeq`/`toSeq`.
The wake stores `upto_seq`. The cursor (`cursorSeq`) moves to it when NativeChat accepts the turn: never replayed.
A wake whose message an earlier prompt already carried is closed without a second turn.
When the turn completes, its reply (`NativeChat.turnReply`) is copied once as the member's message.
The whole reply is stored, whatever its length: only the prompt is limited.
The copy is idempotent on the wake, also after a restart. Mentions in a copied reply are shown, never acted on.
A failed, unreachable or unconfirmed turn posts one quiet notice (`kind: 'notice'`, `from: {kind:'board'}`).
It is never sent again, and its slot is freed.
`turn` on a member is `thinking` while pending, sending or queued (and delivered), `needs-input` while the native turn waits
for an approval, `not-delivered` or `failed` with `turnError`, else `idle`. `chatPath` is the member's chat route.
`lastPrompt` is the exact text of the member's most recent sent fork turn; only `GET /api/rooms/:id` fills it (observers too).
Summaries use three batched queries; only the live turns (four at most) read their NativeChat row.

### Tools

A fork has only `board_room_read`; its connection file names its group, so `roomId` is optional.
A fork never posts with a tool: the server refuses with `ROOM_FORK_REPLIES_AUTOMATICALLY`.
With `fromSeq`/`toSeq`, `board_room_read` reads that range and moves nothing.
A fork's plain read returns the latest 200 messages; its cursor belongs to the turn engine.
A direct member keeps both tools and the rules below.

### Direct members (as before #194)

The wake says "you were mentioned"; the member reads with `board_room_read` (moving its cursor and
recording tool reads) and replies once with `board_room_post` (`ROOM_READ_REQUIRED` without a fresh read).
Limits are checked in SQLite transactions and survive restart:

- Four outstanding native wakes globally, with one per session across all rooms.
- Six agent posts per sender and mentioned member in a rolling ten-minute window, across rooms.
- Twelve agent posts per room since Owner's last message or Continue action (`Paused after 12 agent messages`).

A tool reply alone does not release a wake slot. Removing a member does not interrupt its active turn.

### Round order, mute, pause and hand-raise (#220)

- Members carry `position`, `muted` and `lastReplyAt`. Summaries and details carry `turnMode`, `agentPosts`, `agentPostLimit`, `speakingSessionId`, `nextSessionId` and `needsYou` (`{sessionId, question, messageId, cardId, at}`).
- Round mode: Owner's message starts a round at the first mentioned member, else the first unmuted one. After each reply the Board wakes the next unmuted member, through the same wake queue (one live wake per session). The round ends when it comes back to its first speaker. Mentions wake nobody in round mode. An agent that posts out of turn gets `ROOM_NOT_YOUR_TURN`.
- Hand-raise: a member calls `board_room_needs_you` with one question. The group pauses (`pausedReason: 'needs-you:<sessionId>'`), the question shows in the thread with Answer, Yes and Not now, and an Inbox card is asked as that member through the same path as `board_ask_human`. One hand at a time (`ROOM_HAND_RAISED`); Owner's own posts cannot raise one (`ROOM_NEEDS_HUMAN_AGENT_ONLY`). Owner's message in the group, Continue, or an answer to the card (checked every 2 s) clears it and resumes the group; the card is closed as `source-resolved`.
- The auto-pause after 12 agent messages, the pair limit, mentions and `@everyone` work as before.
- Wake texts and the room tool descriptions tell members about round order and the hand-raise.

### Close

Close sets `closing`, writes one `room_conclusions` row per distinct `mainSessionId` of the ready members,
cancels the pending wakes and sets `closed`, in one transaction. The same `requestId` returns the same close.
Each row has a stable request ID derived from the close request and the main session.
The injected `RoomConclusions` sender delivers it; the member shows `conclusion`: `pending`, `sent` or `not-delivered`.
A refusal is shown, not retried. The default sender leaves rows `pending`.

The service sender (`createRoomConclusions`) queues one message per main session with `NativeChat.acceptRoom`,
the same queue as a group wake, with the row's request ID (a second send of it adds nothing):

```
Group "Launch review" closed.
Conclusion: Option 1, with the release checks first.
Decisions:
- Ship option 1 on Monday
Open the group: http://127.0.0.1:<port>/agents/rooms?room=<id>
```

Accepted or already known: `sent`. A refusal (a managed role, a retired chat, an unknown session): `not-delivered`.

Room wakes use the existing NativeChat queue and never use `coordination.run` or interrupt a managed role. Since #335
they take over a conversation that Desktop holds idle, like his own message, and wait for a busy one. Room turns keep `origin: room`; agent text never grants human approval.

## Local private words

`GET /api/private-words` reads the Mac-local privacy rules. It returns
`{rules: {words: string[], phrases: string[], allow: string[]}, error: boolean, path: string}`.
It does not create a missing file. `error` reports an invalid or unreadable file
without exposing its contents. The last valid rules remain available.

`POST /api/private-words` atomically replaces those rules. It requires the normal
local browser origin, JSON content type and `X-Master-Board-Action: local` header.
Observers cannot write. Invalid schemas or a formatted file above 65,536 bytes
return 400 before replacing the existing file. The file uses mode `0600`.
See [the file format and migration handoff](reader-privacy.md#local-private-words).

### Agents team and replay

`GET /api/agents/team` returns the directory, character family, verified helper tree, presence evidence, and unique card counts.
A fork or containing conversation does not prove helper ownership. Conflicting and missing parents stay detached.
Ready without evidence means the conversation is readable. It does not assert a running or reachable native agent.

`POST /api/main-agents/:id/appearance` saves `label`, `colour`, and `accessory`, with `requestId` and `expectedVersion`.
It also accepts built-in roles. It changes display metadata only.
`POST /api/agents/characters` saves `family` (`tiles` or `drops`) with the same version and retry rules.

`GET /api/agents/map-positions` returns `{version, positions, updatedAt}`: where the owner placed nodes on the Map, one set per Board.
Keys are `main:<directory id>`, a conversation id, `room:<id>` or `region:<ticket id>`. A continued conversation reads the place saved under an earlier session.
`POST /api/agents/map-positions` `{expectedVersion, positions}` replaces the set (at most 2,000 points). A stale version returns 409 `MAP_POSITIONS_CHANGED` with the current set. Observers cannot write.

`GET /api/agents/hidden` returns `{items: [{key, kind, label, hiddenAt}]}`: what the owner hid from the Agents rail, one list per Board (#278).
`kind` is `conversation` (`key` is its Board id) or `group` (`key` is `group:<project key>`; `label` is the group name when hidden).
`POST /api/agents/hidden` `{key, kind, label?, hidden}` hides (`hidden: true`, keeps the first time) or shows again (`hidden: false`, removes the row).
Hiding is display only: nothing is archived. Observers cannot write (403).

`GET /api/agents/replay?from=<ISO>&to=<ISO>` reads at most seven days of stored evidence.
Recorded turns, assignment spans, cards, saved answers, retrieved answers, reported pull requests, errors, and channel messages remain distinct.
Each store read is bounded. `truncated` reports a reached limit; `coverage` explains missing evidence.
An open historical turn never becomes a duration bar. A turn duration includes tools and waits.
Session creation times and complete external messages are unavailable.

`POST /api/agents/:id/step-in` accepts the existing native message payload after explicit Step in.
Native admission and observer restrictions still apply. A task-only child remains read-only.
Only an accepted message adds a durable Board note. Retrying the request cannot add another note or send.
`GET /api/agents/:id/interventions` returns these notes. They are not native transcript messages.
The immediate parent is recorded, but notification is unavailable. The interface states this before sending and beside the note.

Group creation also accepts `firstMessage`. The room and that message are saved together.
Each chosen member receives it through the existing wake queue after its exact copy becomes ready.
A failed copy never routes that message to the original conversation. Retrying creation preserves the first message.

Agents links can scope the existing Inbox with `cards=<comma-separated request IDs>`.
The family chip uses unique open card IDs. It does not count role events as messages or cards.

## Practice rows from trusted sources (#445)

A source that says how to work has a `practice.json` beside it: an array of rows, or `{ publisher, rows }`. A row is `{ section, quote, ourRule, match: same|partly|differs|none, weDo }`. The Board imports every file into `source_practice` (key: source + section; at start and at most once a minute). The file owns the content. The Board owns `decision` (`open|adopted|partly|declined`), `decidedAt`, `words` and `touchedAt`: a re-import never changes them. A quote that the source text does not hold is stored with `found: false` and is never raised.

- `GET /api/practice?q=<text>&topics=a,b`: `{ kind: 'practice', rows }`, rows where we differ (`differs`) or have no rule (`none`) first. A topic reaches its family: review, check, rule, verification. An observer gets no row that matches the private-word rule.
- `POST /api/practice/:id/decide`: `{ decision: 'declined' }` or `{ decision: 'adopted' | 'partly', words }`. Only an `open` row can be decided (`PRACTICE_ALREADY_DECIDED`, 409).
- `board_practice` (`POST /input-api/practice`, proven like `board_work_item`): `search` reads; `touch` (topics required) reads and marks the open `differs` or `none` rows as touched, once. A touched open row is one « pour toi » line (`kind: practice`) in « Nouveau », with « Ignorer » and « En faire un ticket ». « Ignorer » sets `declined` and the row never comes back.
