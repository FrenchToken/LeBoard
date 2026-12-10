import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import type { PageVersion } from '../shared/pages';
import type { NativeDocument } from '../shared/native-documents';
import type { TeachesTopicMap } from './concept-teaches';

/*
 * #409 (F2), part C: what he has seen. A view event says that the owner's Board app showed him something that
 * `teaches`: a step region of a page reached, a page opened when it teaches as a whole, a section of a native document
 * reached, a document opened (it teaches its tree home concepts, never all its headings). Only `teaches` makes a concept
 * seen; `topics` and `conceptIds` never do.
 * - The route (POST /api/concepts/seen, server/app.ts) proves what it can about the caller: the owner's Board app, not
 *   observer mode, not an agent's tool call, not an automated browser (see the route). This store checks the target.
 * - The credited concepts are resolved once, from what the version recorded at publish (`teachesTopics`), and stored
 *   with the event. A later import never changes what an event credited.
 * - The client sends an event id. The same event sent again returns its first result; another body with the same id is
 *   refused (CONCEPT_SEEN_CONFLICT). A later event is a new event, checked again.
 * - A page region the Board had in view for 3 s but whose cadence the page could not keep (measured less often than every
 *   1.2 s) comes as `outcome: 'unmeasured'`: neither seen nor not seen. It is stored with its page and region, credits
 *   nothing, and has its own index; `readState` returns it as « unmeasured » with the page and the region, so a refusal
 *   can name where the fix lands (Tutor, #409: it holds a practice card like not seen, but it is never shown as « never »).
 * Refusals: CONCEPT_SEEN_TARGET (no such page, version, document or revision), CONCEPT_STEP_UNDECLARED (the stored
 * version does not declare this region or section as teaching), CONCEPT_NOTHING_TAUGHT (the page or document teaches
 * nothing as a whole), CONCEPT_SEEN_CONFLICT, CONCEPT_UNMEASURED_PAGE (`outcome: 'unmeasured'` without a region).
 */
export const SEEN_TARGET = 'CONCEPT_SEEN_TARGET';
export const STEP_UNDECLARED = 'CONCEPT_STEP_UNDECLARED';
export const NOTHING_TAUGHT = 'CONCEPT_NOTHING_TAUGHT';
export const SEEN_CONFLICT = 'CONCEPT_SEEN_CONFLICT';
export const UNMEASURED_PAGE = 'CONCEPT_UNMEASURED_PAGE';
/** Two events for the same target, region and outcome closer than this are one: the second returns the first. */
export const DEDUPE_MS = 60_000;

/** The wiki entries of a tree: each topic and its `savoir` home document. */
export const wikiHomesOf = (tree: { topics: { id: string; kind: string; homeArtifactId: string | null; homeKind: string | null }[] } | null) =>
  (tree?.topics ?? []).flatMap(topic => topic.kind === 'topic' && topic.homeKind === 'savoir' && topic.homeArtifactId ? [{ topic: topic.id, document: topic.homeArtifactId }] : []);

export class ConceptViewError extends Error {
  constructor(readonly code: string, message: string, readonly status: 400 | 404 | 409 = 400) { super(message); }
}

const id = z.string().min(1).max(200);
export const SeenInputSchema = z.discriminatedUnion('store', [
  z.object({ eventId: z.string().uuid(), store: z.literal('page'), id, version: z.number().int().positive(), step: id.optional(), outcome: z.literal('unmeasured').optional() }).strict(),
  z.object({ eventId: z.string().uuid(), store: z.literal('document'), id, revision: z.string().regex(/^[a-f0-9]{64}$/), section: id.optional() }).strict(),
]);
export type SeenInput = z.infer<typeof SeenInputSchema>;
/**
 * `outcome` 'seen': `credited` holds what the view credits. 'unmeasured': `credited` is empty and `unmeasured` holds what
 * the region teaches; nothing is credited.
 */
export interface SeenEvent { eventId: string; at: string; store: 'page' | 'document'; id: string; version: string; step: string | null; outcome: 'seen' | 'unmeasured'; credited: TeachesTopicMap; unmeasured: TeachesTopicMap }
/** What the Board knows of a concept: seen (last time), else unmeasured (last time, with the page and region), else never. */
export type ReadState = { state: 'seen' | 'unmeasured'; at: string; store: 'page' | 'document'; id: string; step: string | null } | { state: 'never' };

export interface SeenSources {
  page: (id: string, version: number) => PageVersion | null;
  document: (id: string, revision: string) => NativeDocument | null;
  /** The current revision of a document, or null. */
  currentRevision: (documentId: string) => string | null;
  /** The wiki entries of the current tree: topic id → its `savoir` home document, and the tree revision. */
  wikiHomes: () => { revision: string | null; homes: { topic: string; document: string }[] };
}

export class ConceptViews {
  constructor(private readonly db: DatabaseSync, private readonly sources: SeenSources, private readonly now = () => new Date().toISOString()) {
    // One transaction: the read index is checked against the log and filled in the same commit as any schema change, so
    // a database from an earlier schema never shows « never » for a reading it holds, even after a crash mid-migration.
    // Dropping the User-Agent and referrer columns: the log is copied into a new table and the old one dropped, with
    // secure_delete on for that transaction, so the old pages are zeroed as they are freed (ALTER TABLE DROP COLUMN
    // left stale bytes inside rewritten pages). A TRUNCATE checkpoint then empties the write-ahead log. No VACUUM: it
    // could renumber the rowids of the Board's other tables.
    const dropping = (db.prepare('PRAGMA table_info(concept_view_events)').all() as { name: string }[]).some(column => column.name === 'user_agent' || column.name === 'route');
    const secure = dropping ? (db.prepare('PRAGMA secure_delete').get() as { secure_delete: number }).secure_delete : null;
    if (dropping) db.exec('PRAGMA secure_delete=ON');
    db.exec('BEGIN IMMEDIATE');
    try { this.migrate(); db.exec('COMMIT'); } catch (error) { db.exec('ROLLBACK'); throw error; }
    finally { if (secure !== null) db.exec(`PRAGMA secure_delete=${secure ? 'ON' : 'OFF'}`); }
    // The copy commits with a `checkpoint` mark; the mark goes only once a TRUNCATE checkpoint went through. A power cut
    // or a reader that blocked it leaves the mark, and the next start runs the checkpoint again.
    if (!db.prepare("SELECT 1 FROM concept_view_meta WHERE key='checkpoint'").get()) return;
    const done = db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get() as { busy: number };
    if (!done.busy) db.prepare("DELETE FROM concept_view_meta WHERE key='checkpoint'").run();
  }

  /**
   * The stored columns, and nothing else (privacy, #409): the event id, its time, the validated body (store, id, version
   * or revision, region or section, outcome), what it credited (concept ids with the tree revision) and the outcome. No
   * User-Agent, no referrer path: a database from an earlier round loses those two columns here.
   */
  private migrate() {
    const db = this.db, existing = (db.prepare('PRAGMA table_info(concept_view_events)').all() as { name: string }[]).map(column => column.name);
    if (existing.includes('user_agent') || existing.includes('route')) {
      db.exec(`CREATE TABLE concept_view_events_new(event_id TEXT PRIMARY KEY, at TEXT NOT NULL, body TEXT NOT NULL, store TEXT NOT NULL, target_id TEXT NOT NULL,
        version TEXT NOT NULL, step TEXT, credited TEXT NOT NULL, outcome TEXT NOT NULL DEFAULT 'seen');
        INSERT INTO concept_view_events_new(event_id, at, body, store, target_id, version, step, credited, outcome)
          SELECT event_id, at, body, store, target_id, version, step, credited, ${existing.includes('outcome') ? 'outcome' : "'seen'"} FROM concept_view_events;
        DROP TABLE concept_view_events;
        ALTER TABLE concept_view_events_new RENAME TO concept_view_events;`);
    }
    db.exec(`CREATE TABLE IF NOT EXISTS concept_view_events(event_id TEXT PRIMARY KEY, at TEXT NOT NULL, body TEXT NOT NULL, store TEXT NOT NULL, target_id TEXT NOT NULL,
      version TEXT NOT NULL, step TEXT, credited TEXT NOT NULL, outcome TEXT NOT NULL DEFAULT 'seen');
      CREATE INDEX IF NOT EXISTS concept_view_events_target ON concept_view_events(target_id, version, step, at);
      CREATE TABLE IF NOT EXISTS concept_view_credits(event_id TEXT NOT NULL, topic TEXT NOT NULL, at TEXT NOT NULL, PRIMARY KEY(event_id, topic));
      CREATE INDEX IF NOT EXISTS concept_view_credits_topic ON concept_view_credits(topic, at);
      CREATE TABLE IF NOT EXISTS concept_document_homes(document_id TEXT NOT NULL, revision TEXT NOT NULL, topics TEXT NOT NULL, PRIMARY KEY(document_id, revision));
      CREATE TABLE IF NOT EXISTS concept_view_unmeasured(event_id TEXT NOT NULL, topic TEXT NOT NULL, at TEXT NOT NULL, PRIMARY KEY(event_id, topic));
      CREATE INDEX IF NOT EXISTS concept_view_unmeasured_topic ON concept_view_unmeasured(topic, at);
      CREATE TABLE IF NOT EXISTS concept_view_meta(key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS concept_view_aliases(event_id TEXT PRIMARY KEY, first_event_id TEXT NOT NULL, body TEXT NOT NULL);`);
    const columns = (db.prepare('PRAGMA table_info(concept_view_events)').all() as { name: string }[]).map(column => column.name);
    if (!columns.includes('outcome')) db.exec("ALTER TABLE concept_view_events ADD COLUMN outcome TEXT NOT NULL DEFAULT 'seen'");
    if (existing.includes('user_agent') || existing.includes('route')) db.prepare("INSERT OR REPLACE INTO concept_view_meta VALUES('checkpoint', 'pending')").run();
    // The index is complete when this store wrote it: every write since puts the event and its index rows in one
    // transaction. A database without the mark (any earlier schema, including one that created the tables but never
    // filled them) gets every missing row from what each stored event credited or left unmeasured, then the mark.
    if (db.prepare("SELECT 1 FROM concept_view_meta WHERE key='index'").get()) return;
    for (const [outcome, table] of [['seen', 'concept_view_credits'], ['unmeasured', 'concept_view_unmeasured']] as const)
      db.prepare(`INSERT OR IGNORE INTO ${table}(event_id, topic, at) SELECT e.event_id, json_extract(j.value, '$.topic'), e.at
        FROM concept_view_events e, json_each(e.credited) j WHERE e.outcome=? AND json_extract(j.value, '$.topic') IS NOT NULL`).run(outcome);
    db.prepare("INSERT INTO concept_view_meta VALUES('index', '1')").run();
  }

  /**
   * Records one view event. The same event id again returns its first result. Another event for the same target, region
   * and outcome less than a minute after a stored one returns that one, unrecorded: two Board frames showing the same
   * page at once (the reader and the Inbox pane) write one credit, not two. Its id is kept as an alias of that event, so
   * the same id replayed later returns the same result, never a new event.
   */
  record(raw: unknown): SeenEvent & { recorded: boolean } {
    const input = SeenInputSchema.parse(raw), body = JSON.stringify(input);
    // The same event again: its first result, whatever changed since. Another body under this id: refused.
    // An id deduplicated earlier is accepted too: it keeps returning the event it was folded into, forever.
    const prior = (this.db.prepare('SELECT body, event_id AS first FROM concept_view_events WHERE event_id=?').get(input.eventId)
      ?? this.db.prepare('SELECT body, first_event_id AS first FROM concept_view_aliases WHERE event_id=?').get(input.eventId)) as { body: string; first: string } | undefined;
    if (prior) {
      if (prior.body !== body) throw new ConceptViewError(SEEN_CONFLICT, `${SEEN_CONFLICT}: event ${input.eventId} was already recorded with another target. Fix: send a new eventId for a new view.`, 409);
      return { ...this.event(prior.first)!, recorded: false };
    }
    if (input.store === 'page' && input.outcome === 'unmeasured' && input.step === undefined) {
      const declared = Object.keys(this.sources.page(input.id, input.version)?.teaches?.steps ?? {}), example = declared.find(step => this.passes({ ...input, step }));
      throw new ConceptViewError(UNMEASURED_PAGE, [`${UNMEASURED_PAGE}: outcome: only a page region can be unmeasured; this event names no step.`,
        example ? `Fix: send the region the Board could not measure.\nExample: step: ${JSON.stringify(example)}` : 'Fix: send no outcome; this version declares no teaching region.'].join('\n'));
    }
    const topics = this.credited(input), outcome = input.store === 'page' && input.outcome === 'unmeasured' ? 'unmeasured' as const : 'seen' as const, at = this.now();
    const version = input.store === 'page' ? String(input.version) : input.revision, step = (input.store === 'page' ? input.step : input.section) ?? null;
    const recent = this.db.prepare('SELECT event_id FROM concept_view_events WHERE target_id=? AND version=? AND step IS ? AND store=? AND outcome=? AND at>=? ORDER BY at DESC LIMIT 1')
      .get(input.id, version, step, input.store, outcome, new Date(Date.parse(at) - DEDUPE_MS).toISOString()) as { event_id: string } | undefined;
    if (recent) {
      this.db.prepare('INSERT INTO concept_view_aliases VALUES(?,?,?)').run(input.eventId, recent.event_id, body);
      return { ...this.event(recent.event_id)!, recorded: false };
    }
    const event: SeenEvent = { eventId: input.eventId, at, store: input.store, id: input.id, version, step, outcome, credited: outcome === 'seen' ? topics : {}, unmeasured: outcome === 'unmeasured' ? topics : {} };
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.prepare('INSERT INTO concept_view_events(event_id,at,body,store,target_id,version,step,credited,outcome) VALUES(?,?,?,?,?,?,?,?,?)').run(event.eventId, event.at, body,
        event.store, event.id, event.version, event.step, JSON.stringify(topics), outcome);
      // One row per topic, indexed by outcome: the read model asks « when was this concept last seen », else « last unmeasured ».
      for (const topic of new Set(Object.values(topics).flatMap(entry => entry.topic ? [entry.topic] : [])))
        this.db.prepare(`INSERT OR IGNORE INTO ${outcome === 'seen' ? 'concept_view_credits' : 'concept_view_unmeasured'} VALUES(?,?,?)`).run(event.eventId, topic, event.at);
      this.db.exec('COMMIT');
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
    return { ...event, recorded: true };
  }

  event(eventId: string): SeenEvent | null {
    const row = this.db.prepare('SELECT * FROM concept_view_events WHERE event_id=?').get(eventId) as Record<string, string | null> | undefined;
    return row ? this.row(row) : null;
  }
  /** Every event, oldest first: the input of the read model (part D). */
  events(): SeenEvent[] {
    return (this.db.prepare('SELECT * FROM concept_view_events ORDER BY at, event_id').all() as Record<string, string | null>[]).map(row => this.row(row));
  }
  /** The last time a concept (a tree topic id, as credited) was seen, or null. Indexed. */
  seenAt(topic: string): string | null {
    return (this.db.prepare('SELECT max(at) AS at FROM concept_view_credits WHERE topic=?').get(topic) as { at: string | null }).at;
  }
  /** Seen (the last view), else unmeasured (the last one, with its page and region), else never. Indexed. */
  readState(topic: string): ReadState {
    for (const [state, table] of [['seen', 'concept_view_credits'], ['unmeasured', 'concept_view_unmeasured']] as const) {
      const row = this.db.prepare(`SELECT e.at, e.store, e.target_id, e.step FROM ${table} c JOIN concept_view_events e ON e.event_id=c.event_id WHERE c.topic=? ORDER BY c.at DESC, c.event_id DESC LIMIT 1`).get(topic) as Record<string, string | null> | undefined;
      if (row) return { state, at: row.at!, store: row.store as 'page' | 'document', id: row.target_id!, step: row.step };
    }
    return { state: 'never' };
  }

  /**
   * What opening a whole document credits: the topics it is the wiki entry of (a `savoir` home in the tree), as they
   * were for that revision. The first time a revision is attached to a topic, the attachment is kept with it: when the
   * revision is first credited, or just before a tree import changes it (`keepHomes`). A transitional home credits nothing.
   */
  private documentHomes(documentId: string, revision: string, keep = true): TeachesTopicMap {
    const kept = this.db.prepare('SELECT topics FROM concept_document_homes WHERE document_id=? AND revision=?').get(documentId, revision) as { topics: string } | undefined;
    if (kept) return JSON.parse(kept.topics);
    if (this.sources.currentRevision(documentId) !== revision) return {};   // an old revision never attached: unknown, credits nothing
    const tree = this.sources.wikiHomes(), topics = this.homesIn(tree, documentId);
    if (keep && Object.keys(topics).length) this.db.prepare('INSERT OR IGNORE INTO concept_document_homes VALUES(?,?,?)').run(documentId, revision, JSON.stringify(topics));
    return topics;
  }

  /**
   * What opening this revision of a document as a whole would credit, by the same resolution as a view, without writing
   * anything: the reader asks it for the revision it shows, so an old revision keeps its eligibility.
   */
  documentCredits(documentId: string, revision: string): TeachesTopicMap {
    return this.sources.document(documentId, revision) ? this.documentHomes(documentId, revision, false) : {};
  }
  private homesIn(tree: ReturnType<SeenSources['wikiHomes']>, documentId: string): TeachesTopicMap {
    return Object.fromEntries(tree.homes.filter(home => home.document === documentId).map(home => [home.topic, { topic: home.topic, tree: tree.revision }]));
  }
  /** Before a new revision of a document becomes current: the old one keeps the attachment it has now. */
  keepRevision(documentId: string, revision: string) {
    const topics = this.homesIn(this.sources.wikiHomes(), documentId);
    if (Object.keys(topics).length) this.db.prepare('INSERT OR IGNORE INTO concept_document_homes VALUES(?,?,?)').run(documentId, revision, JSON.stringify(topics));
  }
  /** Before a tree import: each wiki entry's current revision keeps the attachment it had under the tree being replaced. */
  keepHomes(old: { revision: string | null; homes: { topic: string; document: string }[] }) {
    for (const document of new Set(old.homes.map(home => home.document))) {
      const revision = this.sources.currentRevision(document), topics = this.homesIn(old, document);
      if (revision && Object.keys(topics).length) this.db.prepare('INSERT OR IGNORE INTO concept_document_homes VALUES(?,?,?)').run(document, revision, JSON.stringify(topics));
    }
  }

  private row(row: Record<string, string | null>): SeenEvent {
    const outcome = row.outcome === 'unmeasured' ? 'unmeasured' as const : 'seen' as const, topics = JSON.parse(row.credited!) as TeachesTopicMap;
    return { eventId: row.event_id!, at: row.at!, store: row.store as SeenEvent['store'], id: row.target_id!, version: row.version!, step: row.step, outcome,
      credited: outcome === 'seen' ? topics : {}, unmeasured: outcome === 'unmeasured' ? topics : {} };
  }

  /** A proposed correction is printed only when the corrected request passes the same check. */
  private passes(input: SeenInput): boolean { try { this.credited(input); return true; } catch { return false; } }

  /** What this view credits, from what the stored version recorded when it was published. */
  private credited(input: SeenInput): TeachesTopicMap {
    if (input.store === 'page') {
      const version = this.sources.page(input.id, input.version);
      if (!version) throw new ConceptViewError(SEEN_TARGET, `${SEEN_TARGET}: page ${input.id} has no version ${input.version}.`, 404);
      const declared = Object.keys(version.teaches?.steps ?? {});
      if (input.step !== undefined) {
        const ids = version.teaches?.steps[input.step];
        if (!ids) throw new ConceptViewError(STEP_UNDECLARED, [`${STEP_UNDECLARED}: step: version ${input.version} of page ${input.id} declares no data-mb-teaches on a region "${input.step}".`,
          declared.length && this.passes({ ...input, step: declared[0] }) ? `Fix: send only a step this version declares.\nExample: step: ${JSON.stringify(declared[0])}` : 'Fix: send no step; this version declares no teaching region.'].join('\n'));
        return pick(ids, version.teachesTopics);
      }
      if (!version.teaches?.page.length) throw new ConceptViewError(NOTHING_TAUGHT, [`${NOTHING_TAUGHT}: page ${input.id} version ${input.version} teaches nothing as a whole.`,
        declared.length && this.passes({ ...input, step: declared[0] }) ? `Fix: send the region he reached.\nExample: step: ${JSON.stringify(declared[0])}` : 'Fix: send nothing for this page.'].join('\n'));
      return pick(version.teaches.page, version.teachesTopics);
    }
    const document = this.sources.document(input.id, input.revision);
    if (!document) throw new ConceptViewError(SEEN_TARGET, `${SEEN_TARGET}: document ${input.id} has no revision ${input.revision}.`, 404);
    const headings = document.blocks.flatMap(block => block.type === 'heading' && block.teaches?.length ? [block] : []);
    if (input.section !== undefined) {
      const heading = headings.find(block => block.id === input.section);
      if (!heading) throw new ConceptViewError(STEP_UNDECLARED, [`${STEP_UNDECLARED}: section: this revision of ${input.id} has no heading "${input.section}" that declares teaches.`,
        headings.length && this.passes({ ...input, section: headings[0].id }) ? `Fix: send only a section that teaches.\nExample: section: ${JSON.stringify(headings[0].id)}` : 'Fix: send no section; no heading of this revision teaches.'].join('\n'));
      return pick(heading.teaches!, heading.teachesTopics);
    }
    // Opening a whole document credits what it teaches as a whole (the topics it is the wiki entry of), never its headings.
    const home = this.documentHomes(input.id, input.revision);
    if (!Object.keys(home).length) throw new ConceptViewError(NOTHING_TAUGHT, [`${NOTHING_TAUGHT}: this revision of ${input.id} is no topic's wiki entry; it teaches only by its sections.`,
      headings.length && this.passes({ ...input, section: headings[0].id }) ? `Fix: send the section he reached.\nExample: section: ${JSON.stringify(headings[0].id)}` : 'Fix: send nothing for this document.'].join('\n'));
    return home;
  }
}

/** The entries a declaration's ids carry; an id with no recorded entry (a version stored before #409) names nothing. */
function pick(ids: readonly string[], topics: TeachesTopicMap | undefined): TeachesTopicMap {
  return Object.fromEntries([...new Set(ids)].map(id => [id, topics?.[id] ?? { topic: null, tree: null }]));
}
