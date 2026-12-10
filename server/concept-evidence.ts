import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';

/*
 * #497 phase 2: the Tutor's record of a mock-interview result, one per question posed and per concept it tests.
 * Kept in the Board's own SQLite (table `concept_evidence`). It holds ids, a result, a time and a Board path: never the
 * question text, a reference answer or a quote of his answer. Idempotent on (interview, question, concept): the same
 * record again changes nothing; a record with other values for the same key replaces it (the Tutor corrects a grade).
 * The degree mapping reads the latest record per concept (shared/concept-degree.ts).
 */
export const CONCEPT_EVIDENCE_MAX = 50;
export const CONCEPT_EVIDENCE_TUTOR_ONLY = 'CONCEPT_EVIDENCE_TUTOR_ONLY';
export const CONCEPT_UNKNOWN = 'CONCEPT_UNKNOWN';
export const CONCEPT_EVIDENCE_INVALID = 'CONCEPT_EVIDENCE_INVALID';

export class ConceptEvidenceError extends Error {
  constructor(readonly code: string, readonly status: 400 | 403, detail: string) { super(detail); }
}

export const EVIDENCE_ID = z.string().trim().min(1).max(100).regex(/^[\w .:#/-]+$/u, 'letters, digits, space and . : # / - _ only');
export const EVIDENCE_ROUND = z.string().trim().min(1).max(100);
export const EVIDENCE_REF = z.string().trim().min(1).max(300).regex(/^\/(?![/\\])[^\s\\\u0000-\u001f]*$/u, 'a Board path: one leading slash, no scheme, no host, no spaces');
export const MockRecordSchema = z.object({
  kind: z.literal('mock'),
  at: z.string().datetime({ offset: true }),
  interview: EVIDENCE_ID,
  round: EVIDENCE_ROUND,
  question: EVIDENCE_ID,
  concept: z.string().trim().min(1).max(200),
  result: z.enum(['pass', 'partial', 'fail']),
  help: z.enum(['none', 'hint', 'docs', 'solution', 'unknown']),
  graders: z.array(z.string().trim().min(1).max(40)).min(1).max(5),
  agreed: z.boolean(),
  ref: EVIDENCE_REF,
}).strict();
export type MockRecord = z.infer<typeof MockRecordSchema>;

/** The latest mock record of a concept, as the degree read needs it. */
export interface MockEvidence { concept: string; at: string; result: MockRecord['result']; ref: string }

/** What happened to one record. A same-key record with other values replaces the stored one (last write wins): `replaced` and the old result say so. */
export interface RecordOutcome { interview: string; question: string; concept: string; outcome: 'inserted' | 'updated' | 'unchanged'; replaced?: true; previousResult?: MockRecord['result'] }

export class ConceptEvidenceStore {
  constructor(private readonly db: DatabaseSync, private readonly now: () => number = Date.now) {
    db.exec(`CREATE TABLE IF NOT EXISTS concept_evidence(interview TEXT NOT NULL,question TEXT NOT NULL,concept TEXT NOT NULL,kind TEXT NOT NULL,at TEXT NOT NULL,at_ms INTEGER NOT NULL,
      round TEXT NOT NULL,result TEXT NOT NULL,help TEXT NOT NULL,graders TEXT NOT NULL,agreed INTEGER NOT NULL,ref TEXT NOT NULL,recorded_at TEXT NOT NULL,PRIMARY KEY(interview,question,concept));
      CREATE INDEX IF NOT EXISTS concept_evidence_concept ON concept_evidence(concept,at_ms);`);
  }

  /** Write the records, all or none. `topics` is the set of tree topic ids; a record naming another id refuses the whole call. */
  write(records: readonly MockRecord[], topics: ReadonlySet<string>): { inserted: number; updated: number; unchanged: number; records: RecordOutcome[] } {
    const unknown = [...new Set(records.map(record => record.concept).filter(concept => !topics.has(concept)))];
    if (unknown.length) throw new ConceptEvidenceError(CONCEPT_UNKNOWN, 400,
      `${CONCEPT_UNKNOWN}: these concept ids are not tree topics: ${unknown.join(', ')}. Nothing was written. Add the topic to the tree first, then send the records again.`);
    const get = this.db.prepare('SELECT at,round,result,help,graders,agreed,ref FROM concept_evidence WHERE interview=? AND question=? AND concept=?');
    const put = this.db.prepare('INSERT OR REPLACE INTO concept_evidence(interview,question,concept,kind,at,at_ms,round,result,help,graders,agreed,ref,recorded_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)');
    const out = { inserted: 0, updated: 0, unchanged: 0, records: [] as RecordOutcome[] };
    this.db.exec('BEGIN');
    try {
      const recordedAt = new Date(this.now()).toISOString();
      for (const r of records) {
        const graders = JSON.stringify(r.graders), agreed = r.agreed ? 1 : 0;
        const before = get.get(r.interview, r.question, r.concept) as { at: string; round: string; result: string; help: string; graders: string; agreed: number; ref: string } | undefined;
        if (before && before.at === r.at && before.round === r.round && before.result === r.result && before.help === r.help && before.graders === graders && before.agreed === agreed && before.ref === r.ref) { out.unchanged++; out.records.push({ interview: r.interview, question: r.question, concept: r.concept, outcome: 'unchanged' }); continue; }
        put.run(r.interview, r.question, r.concept, r.kind, r.at, Date.parse(r.at), r.round, r.result, r.help, graders, agreed, r.ref, recordedAt);
        out[before ? 'updated' : 'inserted']++;
        out.records.push({ interview: r.interview, question: r.question, concept: r.concept, outcome: before ? 'updated' : 'inserted', ...(before ? { replaced: true as const, previousResult: before.result as MockRecord['result'] } : {}) });
      }
      this.db.exec('COMMIT');
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
    return out;
  }

  /** The latest record per concept by time of the answer. Two records at the same instant: the lowest result decides, never the write order. */
  latest(): Map<string, MockEvidence> {
    const rows = this.db.prepare("SELECT concept,at,result,ref FROM concept_evidence ORDER BY at_ms, CASE result WHEN 'pass' THEN 2 WHEN 'partial' THEN 1 ELSE 0 END DESC, rowid").all() as unknown as MockEvidence[];
    return new Map(rows.map(row => [row.concept, { concept: row.concept, at: row.at, result: row.result, ref: row.ref }]));
  }
}
