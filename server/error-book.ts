import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import type { ErrorBookEntry, ErrorBookStatus } from '../shared/knowledge-os';
import { isCareerText } from '../shared/private-text';

/*
 * Persistent Error Book (inspired by Retrieval as Reasoning, arXiv:2605.25480).
 *
 * Tracks recurring misconceptions, flawed mental models, and calibration blind spots
 * per concept so any agent or Tutor preparing a question knows the EXACT mistake
 * pattern to probe or scaffold around — without repeating generic textbook explanations.
 */

export const ErrorBookCreateSchema = z.object({
  conceptId: z.string().trim().min(1).max(200),
  pattern: z.string().trim().min(3).max(240),
  wrongMentalModel: z.string().trim().min(3).max(800),
  correctMechanism: z.string().trim().min(3).max(800),
  triggerContext: z.string().trim().max(400).optional(),
  exampleRef: z.string().trim().max(300).optional(),
}).strict();
export type ErrorBookCreateInput = z.infer<typeof ErrorBookCreateSchema>;

export const ErrorBookUpdateSchema = z.object({
  status: z.enum(['active', 'improving', 'resolved']).optional(),
  correctMechanism: z.string().trim().min(3).max(800).optional(),
  triggerContext: z.string().trim().max(400).nullable().optional(),
}).strict();
export type ErrorBookUpdateInput = z.infer<typeof ErrorBookUpdateSchema>;

interface ErrorRow {
  id: string;
  concept_id: string;
  pattern: string;
  pattern_key: string;
  wrong_mental_model: string;
  correct_mechanism: string;
  trigger_context: string | null;
  example_ref: string | null;
  occurrences: number;
  status: ErrorBookStatus;
  first_seen_at: string;
  last_seen_at: string;
  resolved_at: string | null;
}

function patternKeyOf(conceptId: string, pattern: string): string {
  const normalized = pattern
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
  return createHash('sha256').update(`${conceptId}::${normalized}`).digest('hex').slice(0, 20);
}

function toEntry(r: ErrorRow): ErrorBookEntry {
  return {
    id: r.id,
    conceptId: r.concept_id,
    pattern: r.pattern,
    wrongMentalModel: r.wrong_mental_model,
    correctMechanism: r.correct_mechanism,
    triggerContext: r.trigger_context,
    exampleRef: r.example_ref,
    occurrences: r.occurrences,
    status: r.status,
    firstSeenAt: r.first_seen_at,
    lastSeenAt: r.last_seen_at,
    resolvedAt: r.resolved_at,
  };
}

export class ErrorBookStore {
  constructor(private readonly db: DatabaseSync, private readonly now: () => number = Date.now) {
    this.ensureSchema();
  }

  private ensureSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS learning_error_book (
        id TEXT PRIMARY KEY,
        concept_id TEXT NOT NULL,
        pattern TEXT NOT NULL,
        pattern_key TEXT NOT NULL UNIQUE,
        wrong_mental_model TEXT NOT NULL,
        correct_mechanism TEXT NOT NULL,
        trigger_context TEXT,
        example_ref TEXT,
        occurrences INTEGER NOT NULL DEFAULT 1,
        status TEXT NOT NULL DEFAULT 'active',
        first_seen_at TEXT NOT NULL,
        last_seen_at TEXT NOT NULL,
        resolved_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_error_book_concept ON learning_error_book(concept_id, status);
    `);
  }

  /**
   * Auto-seeds diagnostic placeholders for failed mock-interview concepts that don't yet have
   * an Error Book entry, so recurring blind spots from real mocks are immediately visible.
   */
  syncFromMockFailures(): number {
    let added = 0;
    try {
      const fails = this.db
        .prepare(`
          SELECT concept, round, result, at, ref
          FROM concept_evidence
          WHERE result IN ('fail', 'partial')
          ORDER BY at_ms ASC
        `)
        .all() as { concept: string; round: string; result: string; at: string; ref: string }[];

      const hasAnyStmt = this.db.prepare('SELECT 1 FROM learning_error_book WHERE concept_id = ? LIMIT 1');
      for (const f of fails) {
        if (hasAnyStmt.get(f.concept)) continue;
        this.record({
          conceptId: f.concept,
          pattern: `${f.result === 'fail' ? 'Failed' : 'Partial'} in ${f.round}`,
          wrongMentalModel: `Unresolved gap observed during ${f.round} (${f.result}) — probe exact reasoning before re-explaining.`,
          correctMechanism: `Reconstruct the core mechanism of ${f.concept} from first principles on a concrete scenario.`,
          triggerContext: f.round,
          exampleRef: f.ref,
        }, f.at);
        added += 1;
      }
    } catch { /* table may not exist in isolated test */ }
    return added;
  }

  /** Records a misconception. If the same (conceptId, pattern) exists, increments occurrences & re-activates it. */
  record(raw: ErrorBookCreateInput, atIsoOverride?: string): ErrorBookEntry {
    const input = ErrorBookCreateSchema.parse(raw);
    const nowIso = atIsoOverride ?? new Date(this.now()).toISOString();
    const key = patternKeyOf(input.conceptId, input.pattern);

    const existing = this.db
      .prepare('SELECT * FROM learning_error_book WHERE pattern_key = ?')
      .get(key) as ErrorRow | undefined;

    if (existing) {
      this.db
        .prepare(`
          UPDATE learning_error_book
          SET occurrences = occurrences + 1,
              status = 'active',
              wrong_mental_model = ?,
              correct_mechanism = ?,
              trigger_context = COALESCE(?, trigger_context),
              example_ref = COALESCE(?, example_ref),
              last_seen_at = ?,
              resolved_at = NULL
          WHERE id = ?
        `)
        .run(
          input.wrongMentalModel,
          input.correctMechanism,
          input.triggerContext ?? null,
          input.exampleRef ?? null,
          nowIso,
          existing.id,
        );
      return toEntry(this.db.prepare('SELECT * FROM learning_error_book WHERE id = ?').get(existing.id) as unknown as ErrorRow);
    }

    const id = `err-${key}`;
    this.db
      .prepare(`
        INSERT INTO learning_error_book(
          id, concept_id, pattern, pattern_key, wrong_mental_model, correct_mechanism,
          trigger_context, example_ref, occurrences, status, first_seen_at, last_seen_at, resolved_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, 'active', ?, ?, NULL)
      `)
      .run(
        id,
        input.conceptId,
        input.pattern,
        key,
        input.wrongMentalModel,
        input.correctMechanism,
        input.triggerContext ?? null,
        input.exampleRef ?? null,
        nowIso,
        nowIso,
      );

    return toEntry(this.db.prepare('SELECT * FROM learning_error_book WHERE id = ?').get(id) as unknown as ErrorRow);
  }

  update(id: string, raw: ErrorBookUpdateInput): ErrorBookEntry | null {
    const input = ErrorBookUpdateSchema.parse(raw);
    const existing = this.db.prepare('SELECT * FROM learning_error_book WHERE id = ?').get(id) as ErrorRow | undefined;
    if (!existing) return null;

    const status = input.status ?? existing.status;
    const resolvedAt = status === 'resolved' ? existing.resolved_at ?? new Date(this.now()).toISOString() : null;

    this.db
      .prepare(`
        UPDATE learning_error_book
        SET status = ?,
            correct_mechanism = ?,
            trigger_context = ?,
            resolved_at = ?
        WHERE id = ?
      `)
      .run(
        status,
        input.correctMechanism ?? existing.correct_mechanism,
        input.triggerContext === undefined ? existing.trigger_context : input.triggerContext,
        resolvedAt,
        id,
      );

    return toEntry(this.db.prepare('SELECT * FROM learning_error_book WHERE id = ?').get(id) as unknown as ErrorRow);
  }

  list(options: { conceptIds?: string[]; status?: ErrorBookStatus | 'open'; includePrivate?: boolean; limit?: number } = {}): ErrorBookEntry[] {
    this.syncFromMockFailures();
    const includePrivate = options.includePrivate !== false;
    const limit = Math.max(1, Math.min(200, options.limit ?? 50));
    const rows = this.db
      .prepare('SELECT * FROM learning_error_book ORDER BY CASE status WHEN \'active\' THEN 0 WHEN \'improving\' THEN 1 ELSE 2 END, occurrences DESC, last_seen_at DESC')
      .all() as unknown as ErrorRow[];

    const conceptSet = options.conceptIds?.length ? new Set(options.conceptIds) : null;
    const out: ErrorBookEntry[] = [];
    for (const row of rows) {
      if (conceptSet && !conceptSet.has(row.concept_id)) continue;
      if (options.status === 'open' && row.status === 'resolved') continue;
      if (options.status && options.status !== 'open' && row.status !== options.status) continue;
      if (!includePrivate && isCareerText(`${row.pattern} ${row.wrong_mental_model} ${row.trigger_context ?? ''}`)) continue;
      out.push(toEntry(row));
      if (out.length >= limit) break;
    }
    return out;
  }
}
