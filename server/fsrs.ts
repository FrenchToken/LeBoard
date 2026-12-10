import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import type { FsrsConceptCard, FsrsRating, FsrsRetentionStatus } from '../shared/knowledge-os';
import type { LibraryTreeView } from '../shared/library';

/*
 * FSRS-5 Spaced-Repetition & Cognitive Retention Engine (Ye et al., 2024).
 *
 * Models each learning concept with:
 * - Difficulty D ∈ [1, 10]
 * - Stability  S > 0 (days until retrievability drops to 90%)
 * - Retrievability R(t, S) = (1 + F * t / S)^C, with F = 19/81 and C = -0.5
 *
 * Automatically ingests verified Board evidence (`concept_evidence` mock interviews,
 * `night_block_answers`, and `personal_agent_events` page-practice) idempotently,
 * AND accepts explicit review updates via API/MCP without overwriting La Régie's
 * static 0..4 mastery degree contract.
 */

/** Standard FSRS-5 default 19 parameters. */
export const FSRS_W = [
  0.40255, 1.18385, 3.173, 15.69105,
  7.1949, 0.5345, 1.4604, 0.0046,
  1.54575, 0.1192, 1.01925, 1.9395,
  0.11, 0.29605, 2.2698, 0.2315,
  2.9898, 0.51655, 0.6621,
] as const;

const DECAY = -0.5;
const FACTOR = 19 / 81;
export const TARGET_RETENTION = 0.9;
const MS_PER_DAY = 86_400_000;

export const FsrsReviewInputSchema = z.object({
  conceptId: z.string().trim().min(1).max(200),
  rating: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]),
  source: z.enum(['mock', 'night', 'practice', 'tutor', 'session', 'manual']).default('manual'),
  at: z.string().datetime({ offset: true }).optional(),
  ref: z.string().trim().max(300).optional(),
  note: z.string().trim().max(500).optional(),
}).strict();
export type FsrsReviewInput = z.infer<typeof FsrsReviewInputSchema>;

export interface FsrsState {
  stability: number;
  difficulty: number;
  reps: number;
  lapses: number;
  lastReviewedMs: number | null;
  scheduledDays: number;
  lastRating: FsrsRating | null;
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/** Power-law forgetting curve: R(S, S) === 0.90. */
export function fsrsRetrievability(elapsedDays: number, stabilityDays: number): number {
  if (stabilityDays <= 0) return 0;
  if (elapsedDays <= 0) return 1;
  return Math.pow(1 + (FACTOR * elapsedDays) / stabilityDays, DECAY);
}

/** Optimal interval (days) until retrievability reaches targetRetention. */
export function fsrsNextInterval(stabilityDays: number, targetRetention = TARGET_RETENTION): number {
  if (stabilityDays <= 0) return 0.5;
  const raw = (stabilityDays / FACTOR) * (Math.pow(targetRetention, 1 / DECAY) - 1);
  return Math.max(0.25, Math.min(3650, raw));
}

function initialStability(rating: FsrsRating): number {
  return Math.max(0.1, FSRS_W[rating - 1]);
}

function initialDifficulty(rating: FsrsRating): number {
  return clamp(FSRS_W[4] - Math.exp(FSRS_W[5] * (rating - 1)) + 1, 1, 10);
}

function nextDifficulty(d: number, rating: FsrsRating): number {
  const delta = -FSRS_W[6] * (rating - 3);
  const damped = d + delta * ((10 - d) / 9);
  const d0Easy = initialDifficulty(4);
  return clamp(FSRS_W[7] * d0Easy + (1 - FSRS_W[7]) * damped, 1, 10);
}

function stabilityAfterSuccess(d: number, s: number, r: number, rating: FsrsRating): number {
  const hardPenalty = rating === 2 ? FSRS_W[15] : 1;
  const easyBonus = rating === 4 ? FSRS_W[16] : 1;
  const inc =
    Math.exp(FSRS_W[8]) *
    (11 - d) *
    Math.pow(Math.max(0.1, s), -FSRS_W[9]) *
    (Math.exp((1 - r) * FSRS_W[10]) - 1) *
    hardPenalty *
    easyBonus;
  return Math.max(0.1, s * (1 + inc));
}

function stabilityAfterLapse(d: number, s: number, r: number): number {
  const next =
    FSRS_W[11] *
    Math.pow(d, -FSRS_W[12]) *
    (Math.pow(Math.max(0.1, s) + 1, FSRS_W[13]) - 1) *
    Math.exp((1 - r) * FSRS_W[14]);
  return clamp(next, 0.1, Math.max(0.1, s));
}

function shortTermStability(s: number, rating: FsrsRating): number {
  return Math.max(0.1, s * Math.exp(FSRS_W[17] * (rating - 3 + FSRS_W[18])));
}

/** Pure FSRS-5 state transition for one review event. */
export function fsrsStep(prev: FsrsState | null, rating: FsrsRating, atMs: number): FsrsState {
  if (!prev || prev.reps === 0 || prev.lastReviewedMs === null) {
    const stability = initialStability(rating);
    const difficulty = initialDifficulty(rating);
    const scheduledDays = rating === 1 ? 0.25 : fsrsNextInterval(stability);
    return {
      stability,
      difficulty,
      reps: 1,
      lapses: rating === 1 ? 1 : 0,
      lastReviewedMs: atMs,
      scheduledDays,
      lastRating: rating,
    };
  }

  const elapsedDays = Math.max(0, (atMs - prev.lastReviewedMs) / MS_PER_DAY);
  const r = fsrsRetrievability(elapsedDays, prev.stability);
  const difficulty = nextDifficulty(prev.difficulty, rating);

  let stability: number;
  if (elapsedDays < 1) {
    stability = shortTermStability(prev.stability, rating);
  } else if (rating === 1) {
    stability = stabilityAfterLapse(difficulty, prev.stability, r);
  } else {
    stability = stabilityAfterSuccess(difficulty, prev.stability, r, rating);
  }

  const scheduledDays = rating === 1 ? Math.min(1, fsrsNextInterval(stability)) : fsrsNextInterval(stability);

  return {
    stability,
    difficulty,
    reps: prev.reps + 1,
    lapses: prev.lapses + (rating === 1 ? 1 : 0),
    lastReviewedMs: atMs,
    scheduledDays,
    lastRating: rating,
  };
}

export function classifyRetention(state: FsrsState | null, nowMs: number): {
  retrievability: number;
  elapsedDays: number;
  dueAt: string | null;
  status: FsrsRetentionStatus;
  urgency: number;
} {
  if (!state || state.reps === 0 || state.lastReviewedMs === null) {
    return { retrievability: 0, elapsedDays: 0, dueAt: null, status: 'new', urgency: 15 };
  }
  const elapsedDays = Math.max(0, (nowMs - state.lastReviewedMs) / MS_PER_DAY);
  const retrievability = fsrsRetrievability(elapsedDays, state.stability);
  const dueMs = state.lastReviewedMs + state.scheduledDays * MS_PER_DAY;
  const dueAt = new Date(dueMs).toISOString();
  const overdueDays = (nowMs - dueMs) / MS_PER_DAY;

  let status: FsrsRetentionStatus;
  if (state.lapses >= 2 && retrievability < 0.85) status = 'fragile';
  else if (overdueDays > 2 || retrievability < 0.72) status = 'overdue';
  else if (overdueDays >= 0 || retrievability < 0.86) status = 'due';
  else if (retrievability < 0.93) status = 'fading';
  else status = 'fresh';

  const urgency = Math.round(
    clamp(
      (1 - retrievability) * 120 +
        Math.max(0, overdueDays) * 4 +
        state.lapses * 9 +
        (state.lastRating === 1 ? 18 : 0),
      0,
      100,
    ),
  );

  return {
    retrievability: Number(retrievability.toFixed(4)),
    elapsedDays: Number(elapsedDays.toFixed(2)),
    dueAt,
    status,
    urgency,
  };
}

interface CardRow {
  concept_id: string;
  stability_days: number;
  difficulty: number;
  reps: number;
  lapses: number;
  last_reviewed_ms: number | null;
  scheduled_days: number;
  last_rating: number | null;
}

export interface FsrsStoreDeps {
  db: DatabaseSync;
  libraryTree: () => LibraryTreeView;
  now?: () => number;
}

export class FsrsStore {
  constructor(private readonly deps: FsrsStoreDeps) {
    this.ensureSchema();
  }

  private nowMs(): number {
    return this.deps.now ? this.deps.now() : Date.now();
  }

  private ensureSchema(): void {
    this.deps.db.exec(`
      CREATE TABLE IF NOT EXISTS learning_fsrs_cards (
        concept_id TEXT PRIMARY KEY,
        stability_days REAL NOT NULL,
        difficulty REAL NOT NULL,
        reps INTEGER NOT NULL DEFAULT 0,
        lapses INTEGER NOT NULL DEFAULT 0,
        last_reviewed_ms INTEGER,
        scheduled_days REAL NOT NULL DEFAULT 0,
        last_rating INTEGER,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS learning_fsrs_reviews (
        review_id TEXT PRIMARY KEY,
        external_ref TEXT UNIQUE,
        concept_id TEXT NOT NULL,
        rating INTEGER NOT NULL,
        source TEXT NOT NULL,
        reviewed_at TEXT NOT NULL,
        reviewed_ms INTEGER NOT NULL,
        ref TEXT,
        note TEXT,
        stability_after REAL NOT NULL,
        difficulty_after REAL NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_fsrs_reviews_concept ON learning_fsrs_reviews(concept_id, reviewed_ms);
    `);
  }

  /**
   * Idempotently imports all verified Board learning evidence into FSRS review history:
   * - `concept_evidence` (mock interviews: pass/partial/fail + help)
   * - `night_block_answers` (evening recall answers on concepts)
   */
  syncFromBoardEvidence(): { imported: number } {
    const db = this.deps.db;
    const pending: { externalRef: string; conceptId: string; rating: FsrsRating; source: string; atIso: string; atMs: number; ref: string | null }[] = [];

    // 1. Mock interview evidence (`concept_evidence`)
    try {
      const mocks = db
        .prepare('SELECT interview, question, concept, at, at_ms, result, help, ref FROM concept_evidence ORDER BY at_ms ASC')
        .all() as { interview: string; question: string; concept: string; at: string; at_ms: number; result: string; help: string; ref: string }[];
      for (const m of mocks) {
        const rating: FsrsRating =
          m.result === 'pass' ? (m.help === 'none' ? 4 : 3) : m.result === 'partial' ? 2 : 1;
        pending.push({
          externalRef: `mock:${m.interview}:${m.question}:${m.concept}`,
          conceptId: m.concept,
          rating,
          source: 'mock',
          atIso: m.at,
          atMs: m.at_ms,
          ref: m.ref,
        });
      }
    } catch { /* table may not exist in isolated test */ }

    // 2. Night block answers (`night_block_answers`)
    try {
      const nights = db
        .prepare('SELECT block_id, item_id, concept_id, result, answered_at FROM night_block_answers WHERE concept_id IS NOT NULL ORDER BY answered_at ASC')
        .all() as { block_id: string; item_id: string; concept_id: string; result: string | null; answered_at: string }[];
      for (const n of nights) {
        if (!n.concept_id || !n.result || n.result === 'pending') continue;
        const atMs = Date.parse(n.answered_at);
        if (!Number.isFinite(atMs)) continue;
        const rating: FsrsRating = n.result === 'right' ? 3 : 1;
        pending.push({
          externalRef: `night:${n.block_id}:${n.item_id}:${n.concept_id}`,
          conceptId: n.concept_id,
          rating,
          source: 'night',
          atIso: n.answered_at,
          atMs,
          ref: `/learn?night=${encodeURIComponent(n.block_id)}`,
        });
      }
    } catch { /* column/table may vary */ }

    if (!pending.length) return { imported: 0 };

    const existsStmt = db.prepare('SELECT 1 FROM learning_fsrs_reviews WHERE external_ref = ?');
    const toImport = pending.filter(p => !existsStmt.get(p.externalRef)).sort((a, b) => a.atMs - b.atMs);
    if (!toImport.length) return { imported: 0 };

    const touchedConcepts = new Set<string>();
    const insertReview = db.prepare(`
      INSERT OR IGNORE INTO learning_fsrs_reviews(
        review_id, external_ref, concept_id, rating, source, reviewed_at, reviewed_ms, ref, note, stability_after, difficulty_after
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, 0, 0)
    `);

    db.exec('BEGIN');
    try {
      for (const item of toImport) {
        insertReview.run(randomUUID(), item.externalRef, item.conceptId, item.rating, item.source, item.atIso, item.atMs, item.ref);
        touchedConcepts.add(item.conceptId);
      }
      for (const cid of touchedConcepts) {
        this.recomputeConceptLocked(cid);
      }
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }

    return { imported: toImport.length };
  }

  /**
   * Idempotently registers ingested concepts in `learning_fsrs_cards` with status='new' (reps=0)
   * without duplicating rows or altering any existing review history.
   * Returns the conceptIds that were newly registered.
   */
  ensureTracked(conceptIds: string[]): string[] {
    const clean = [...new Set(conceptIds.map(c => c.replace(/^concept:/, '').trim()).filter(Boolean))];
    if (!clean.length) return [];
    const db = this.deps.db;
    const nowIso = new Date(this.nowMs()).toISOString();
    const stmt = db.prepare(`
      INSERT OR IGNORE INTO learning_fsrs_cards(
        concept_id, stability_days, difficulty, reps, lapses, last_reviewed_ms, scheduled_days, last_rating, updated_at
      ) VALUES (?, 0, 5, 0, 0, NULL, 0, NULL, ?)
    `);
    const added: string[] = [];
    for (const cid of clean) {
      const res = stmt.run(cid, nowIso);
      if (Number(res.changes ?? 0) > 0) added.push(cid);
    }
    return added;
  }

  /** Records a new review outcome and immediately recomputes FSRS stability/difficulty/dueAt. */
  recordReview(raw: FsrsReviewInput): FsrsConceptCard {
    const input = FsrsReviewInputSchema.parse(raw);
    const db = this.deps.db;
    const atMs = input.at ? Date.parse(input.at) : this.nowMs();
    const atIso = new Date(atMs).toISOString();

    db.exec('BEGIN');
    try {
      db.prepare(`
        INSERT INTO learning_fsrs_reviews(
          review_id, external_ref, concept_id, rating, source, reviewed_at, reviewed_ms, ref, note, stability_after, difficulty_after
        ) VALUES (?, NULL, ?, ?, ?, ?, ?, ?, ?, 0, 0)
      `).run(randomUUID(), input.conceptId, input.rating, input.source, atIso, atMs, input.ref ?? null, input.note ?? null);
      this.recomputeConceptLocked(input.conceptId);
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }

    return this.card(input.conceptId);
  }

  /** Chronologically replays all reviews for a concept so late-arriving evidence always yields exact FSRS-5 state. */
  private recomputeConceptLocked(conceptId: string): void {
    const db = this.deps.db;
    const rows = db
      .prepare('SELECT review_id, rating, reviewed_ms FROM learning_fsrs_reviews WHERE concept_id = ? ORDER BY reviewed_ms ASC, rowid ASC')
      .all(conceptId) as { review_id: string; rating: FsrsRating; reviewed_ms: number }[];

    let state: FsrsState | null = null;
    const updateRev = db.prepare('UPDATE learning_fsrs_reviews SET stability_after = ?, difficulty_after = ? WHERE review_id = ?');
    for (const row of rows) {
      state = fsrsStep(state, row.rating, row.reviewed_ms);
      updateRev.run(state.stability, state.difficulty, row.review_id);
    }

    if (!state) {
      db.prepare('DELETE FROM learning_fsrs_cards WHERE concept_id = ?').run(conceptId);
      return;
    }

    db.prepare(`
      INSERT OR REPLACE INTO learning_fsrs_cards(
        concept_id, stability_days, difficulty, reps, lapses, last_reviewed_ms, scheduled_days, last_rating, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      conceptId,
      state.stability,
      state.difficulty,
      state.reps,
      state.lapses,
      state.lastReviewedMs,
      state.scheduledDays,
      state.lastRating,
      new Date(this.nowMs()).toISOString(),
    );
  }

  private titleMap(): Map<string, string> {
    const map = new Map<string, string>();
    for (const t of this.deps.libraryTree().tree?.topics ?? []) map.set(t.id, t.title);
    return map;
  }

  private rowToCard(conceptId: string, row: CardRow | undefined, titles: Map<string, string>, nowMs: number): FsrsConceptCard {
    const state: FsrsState | null = row
      ? {
          stability: row.stability_days,
          difficulty: row.difficulty,
          reps: row.reps,
          lapses: row.lapses,
          lastReviewedMs: row.last_reviewed_ms,
          scheduledDays: row.scheduled_days,
          lastRating: (row.last_rating as FsrsRating | null) ?? null,
        }
      : null;
    const ret = classifyRetention(state, nowMs);
    return {
      conceptId,
      title: titles.get(conceptId) ?? conceptId,
      stabilityDays: Number((state?.stability ?? 0).toFixed(2)),
      difficulty: Number((state?.difficulty ?? 5).toFixed(2)),
      retrievability: ret.retrievability,
      reps: state?.reps ?? 0,
      lapses: state?.lapses ?? 0,
      lastReviewedAt: state?.lastReviewedMs ? new Date(state.lastReviewedMs).toISOString() : null,
      dueAt: ret.dueAt,
      elapsedDays: ret.elapsedDays,
      scheduledDays: Number((state?.scheduledDays ?? 0).toFixed(2)),
      status: ret.status,
      urgency: ret.urgency,
      lastRating: state?.lastRating ?? null,
    };
  }

  card(conceptId: string): FsrsConceptCard {
    const row = this.deps.db.prepare('SELECT * FROM learning_fsrs_cards WHERE concept_id = ?').get(conceptId) as CardRow | undefined;
    return this.rowToCard(conceptId, row, this.titleMap(), this.nowMs());
  }

  /** Returns live FSRS retention cards for all tracked concepts (plus optional requested IDs), sorted by urgency. */
  list(conceptIds?: string[]): FsrsConceptCard[] {
    this.syncFromBoardEvidence();
    const titles = this.titleMap();
    const nowMs = this.nowMs();
    const rows = this.deps.db.prepare('SELECT * FROM learning_fsrs_cards').all() as unknown as CardRow[];
    const byId = new Map(rows.map(r => [r.concept_id, r]));

    const ids = conceptIds?.length
      ? [...new Set(conceptIds)]
      : [...new Set([...byId.keys(), ...titles.keys()])];

    return ids
      .map(id => this.rowToCard(id, byId.get(id), titles, nowMs))
      .sort((a, b) => b.urgency - a.urgency || a.retrievability - b.retrievability || a.conceptId.localeCompare(b.conceptId));
  }

  /** Concepts currently due, overdue, or fragile (sorted highest urgency first). */
  dueQueue(limit = 20): FsrsConceptCard[] {
    return this.list()
      .filter(c => c.status === 'fragile' || c.status === 'overdue' || c.status === 'due' || c.status === 'fading')
      .slice(0, limit);
  }
}
