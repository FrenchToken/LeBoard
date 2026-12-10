import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import type { MockRoundRow } from '../shared/mock-rounds';
import { CONCEPT_EVIDENCE_MAX, EVIDENCE_ID, EVIDENCE_REF, EVIDENCE_ROUND, MockRecordSchema } from './concept-evidence';

/*
 * #526: the Tutor's summary of one mock round, written by `board_library` action `evidence` (field `rounds`). One row per
 * (interview, round), in the table `mock_rounds`. It holds a time, a list of {name, score} (0 to 4, never averaged, no fixed
 * names), short gap lines in the Tutor's words, whether a second grader agreed, and a Board path. Never question text and
 * never a quote of his answer. The same (interview, round) written again replaces the row (last write wins).
 * The read `rounds()` joins these rows with the per-question records of `concept_evidence`.
 */
export const MOCK_ROUNDS_MAX = 10;
export const MOCK_SCORES_MAX = 8;
export const MOCK_GAPS_MAX = 8;

export const MockRoundSchema = z.object({
  interview: EVIDENCE_ID,
  round: EVIDENCE_ROUND,
  at: z.string().datetime({ offset: true }),
  ref: EVIDENCE_REF,
  scores: z.array(z.object({ name: z.string().trim().min(1).max(40), score: z.number().int().min(0).max(4) }).strict()).min(1).max(MOCK_SCORES_MAX)
    .refine(list => new Set(list.map(item => item.name)).size === list.length, { message: 'score names are distinct' }),
  gaps: z.array(z.string().trim().min(1).max(160)).max(MOCK_GAPS_MAX).default([]),
  secondGrader: z.object({ agreed: z.boolean() }).strict().optional(),
}).strict();
export type MockRound = z.infer<typeof MockRoundSchema>;
export type MockScore = MockRound['scores'][number];

/** `records` and `rounds` are each optional; at least one is required. */
export const EvidenceInputSchema = z.object({
  action: z.literal('evidence'),
  records: z.array(MockRecordSchema).min(1).max(CONCEPT_EVIDENCE_MAX).optional(),
  rounds: z.array(MockRoundSchema).min(1).max(MOCK_ROUNDS_MAX).optional(),
}).strict().refine(input => input.records !== undefined || input.rounds !== undefined, { message: 'give records, rounds, or both', path: ['records'] });

export interface RoundOutcome { interview: string; round: string; outcome: 'inserted' | 'updated' | 'unchanged'; replaced?: true; previousScores?: MockScore[] }

export type { MockRoundRow } from '../shared/mock-rounds';

const RANK = { fail: 0, partial: 1, pass: 2 } as const;
type Result = keyof typeof RANK;

export class MockRoundStore {
  constructor(private readonly db: DatabaseSync, private readonly now: () => number = Date.now) {
    db.exec(`CREATE TABLE IF NOT EXISTS mock_rounds(interview TEXT NOT NULL,round TEXT NOT NULL,at TEXT NOT NULL,at_ms INTEGER NOT NULL,scores TEXT NOT NULL,gaps TEXT NOT NULL,
      second_agreed INTEGER,ref TEXT NOT NULL,recorded_at TEXT NOT NULL,PRIMARY KEY(interview,round));`);
  }

  /** Write the summaries, all or none. The same (interview, round) again replaces the stored one; the answer shows the previous scores. */
  write(rounds: readonly MockRound[]): { rounds: RoundOutcome[] } {
    const get = this.db.prepare('SELECT at,scores,gaps,second_agreed,ref FROM mock_rounds WHERE interview=? AND round=?');
    const put = this.db.prepare('INSERT OR REPLACE INTO mock_rounds(interview,round,at,at_ms,scores,gaps,second_agreed,ref,recorded_at) VALUES(?,?,?,?,?,?,?,?,?)');
    const out: RoundOutcome[] = [];
    this.db.exec('BEGIN');
    try {
      const recordedAt = new Date(this.now()).toISOString();
      for (const r of rounds) {
        const scores = JSON.stringify(r.scores), gaps = JSON.stringify(r.gaps), agreed = r.secondGrader ? (r.secondGrader.agreed ? 1 : 0) : null;
        const before = get.get(r.interview, r.round) as { at: string; scores: string; gaps: string; second_agreed: number | null; ref: string } | undefined;
        if (before && before.at === r.at && before.scores === scores && before.gaps === gaps && before.second_agreed === agreed && before.ref === r.ref) { out.push({ interview: r.interview, round: r.round, outcome: 'unchanged' }); continue; }
        put.run(r.interview, r.round, r.at, Date.parse(r.at), scores, gaps, agreed, r.ref, recordedAt);
        out.push({ interview: r.interview, round: r.round, outcome: before ? 'updated' : 'inserted', ...(before ? { replaced: true as const, previousScores: JSON.parse(before.scores) as MockScore[] } : {}) });
      }
      this.db.exec('COMMIT');
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
    return { rounds: out };
  }

  /** Every round that has a summary or at least one evidence record, newest first. The owner's view: nothing is masked here. */
  rounds(): MockRoundRow[] {
    const summaries = this.db.prepare('SELECT interview,round,at,at_ms,scores,gaps,second_agreed,ref FROM mock_rounds').all() as unknown as
      { interview: string; round: string; at: string; at_ms: number; scores: string; gaps: string; second_agreed: number | null; ref: string }[];
    const records = this.db.prepare('SELECT interview,round,question,concept,result,at,at_ms,ref FROM concept_evidence').all() as unknown as
      { interview: string; round: string; question: string; concept: string; result: Result; at: string; at_ms: number; ref: string }[];
    const key = (interview: string, round: string) => JSON.stringify([interview, round]);
    type Group = { interview: string; round: string; summary?: (typeof summaries)[number]; records: typeof records };
    const groups = new Map<string, Group>();
    const group = (interview: string, round: string) => {
      const k = key(interview, round);
      let g = groups.get(k);
      if (!g) groups.set(k, g = { interview, round, records: [] });
      return g;
    };
    for (const s of summaries) group(s.interview, s.round).summary = s;
    for (const r of records) group(r.interview, r.round).records.push(r);
    const rows = [...groups.values()].map(g => {
      const worst = new Map<string, Result>(), notPassed = new Set<string>(), refs = new Map<string, number>();
      let latest: (typeof records)[number] | undefined;
      for (const r of g.records) {
        const seen = worst.get(r.question);
        if (!seen || RANK[r.result] < RANK[seen]) worst.set(r.question, r.result);
        if (r.result !== 'pass') notPassed.add(r.concept);
        refs.set(r.ref, (refs.get(r.ref) ?? 0) + 1);
        if (!latest || r.at_ms > latest.at_ms) latest = r;
      }
      const questions = { posed: worst.size, pass: 0, partial: 0, fail: 0 };
      for (const result of worst.values()) questions[result]++;
      // The most frequent record ref; a tie goes to the smaller path, so the answer never depends on the write order.
      const topRef = [...refs].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0]?.[0] ?? null;
      const s = g.summary;
      const at = s?.at ?? latest!.at, atMs = s?.at_ms ?? latest!.at_ms;
      return { atMs, row: {
        mock: g.interview, round: g.round, at, summary: !!s,
        scores: s ? JSON.parse(s.scores) as MockScore[] : null, gaps: s ? JSON.parse(s.gaps) as string[] : [],
        secondGrader: s && s.second_agreed !== null ? { agreed: s.second_agreed === 1 } : null,
        ref: s?.ref ?? topRef, questions, notPassed: [...notPassed].sort(),
      } satisfies MockRoundRow };
    });
    rows.sort((a, b) => b.atMs - a.atMs || (a.row.mock! < b.row.mock! ? -1 : a.row.mock! > b.row.mock! ? 1 : a.row.round < b.row.round ? -1 : 1));
    return rows.map(r => r.row);
  }
}

/** An observer's copy of a row that cannot be proven visible: its time and counts stay; names, scores, gaps and paths go. */
export const maskedRound = (row: MockRoundRow): MockRoundRow => ({
  mock: null, round: null, at: row.at, summary: row.summary, scores: null, gaps: [], secondGrader: null, ref: null,
  questions: row.questions, notPassed: [], masked: true,
});
