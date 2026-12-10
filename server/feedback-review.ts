import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import {
  FEEDBACK_REVIEW_DEFAULT_TIME, FEEDBACK_REVIEW_LINE_MAX, FEEDBACK_REVIEW_OUTCOMES,
  type FeedbackReviewCause, type FeedbackReviewItem, type FeedbackReviewNoteItem, type FeedbackReviewPayload, type FeedbackReviewRatingItem, type FeedbackReviewRewriteItem, type FeedbackReviewToday,
} from '../shared/feedback-review';
import type { RoutineRun } from '../shared/workflow-details';
import { canonical, enqueuePersonalEventInTransaction, PersonalAgentError } from './personal-agent-runtime';
import { parisDay } from './calendar-validation';
import { nightSlot, NIGHT_BLOCK_CATCH_UP_MS } from './night-block';
import { PageNotesError } from './page-notes';
import { VOTE_WORD_MAX } from '../shared/output-votes';

/*
 * The evening review of his feedback (#607), modelled on the night block (night-block.ts).
 * - FeedbackReviewRoutine: at 23:30 Paris it queues exactly one `feedback-review` event for the Skills editor with
 *   the open passage feedback that no earlier night reviewed. It reads the Board's own store and calls no model.
 * - FeedbackReviewStore: one row per night. The editor writes the night's summary (board_page_notes action review):
 *   one line per cause. The Board stores only that summary; the feedback itself stays in page_notes.
 * Idempotent: a second tick the same night queues nothing (the night is claimed, the event key admits one event);
 * an item of a reviewed night is never queued again. An item of a night the editor did not review waits for the next.
 */

const TIME = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
/** After this, a queued night with no summary counts as not reviewed (the editor never wrote it). */
export const FEEDBACK_REVIEW_WRITE_DEADLINE_MS = 8 * 60 * 60 * 1000;
/** The event stays well under the queue's 32 000 characters. */
const EVENT_LIMIT = 28_000;
const previousDay = (day: string) => new Date(Date.parse(`${day}T12:00:00Z`) - 86400_000).toISOString().slice(0, 10);

export function feedbackReviewInstruction(day: string, feedback: number, ratings = 0, rewrites = 0): string {
  const rewriteBit = rewrites > 0 ? ` Plus ${rewrites} rewrite trace${rewrites === 1 ? '' : 's'} (before/feedback/after).` : '';
  return `Evening review of ${day}: ${ratings} rating${ratings === 1 ? '' : 's'} and ${feedback} passage feedback${feedback === 1 ? ' is' : 's are'} new since the last review.${rewriteBit} `
    + 'They are in items; read more with board_page_notes (action feedback), board_examples and /api/feedback/rewrites. Group them by cause. '
    + 'For each cause do one thing: change a skill through its case flow, add an example, file a ticket, or record no change with the reason. '
    + 'Settle each feedback with board_page_notes action settle. '
    + `Then write one line per cause, with its link: board_page_notes action review, day "${day}", causes [{line, outcome: skill|example|ticket|no-change, link, noteIds}]. `
    + 'Each line is plain words for Owner: the cause, how many items, and what changed. Every item belongs to one cause.';
}

const CauseSchema = z.object({
  line: z.string().trim().min(1).max(FEEDBACK_REVIEW_LINE_MAX),
  outcome: z.enum(FEEDBACK_REVIEW_OUTCOMES),
  link: z.string().url().max(2000).refine(url => /^https?:\/\//.test(url), 'http or https').nullable().optional(),
  noteIds: z.array(z.string().uuid()).min(1).max(200),
}).strict();
export const FeedbackReviewWriteSchema = z.object({
  day: z.string().regex(DAY),
  causes: z.array(CauseSchema).min(1).max(20),
}).strict();

type RunRow = { day: string; scheduled_at: string; claimed_at: string | null; queued_at: string | null; event_id: string | null; error: string | null;
  items: string; summary: string | null; summary_at: string | null };
export interface FeedbackReviewRunView {
  day: string; scheduledAt: string; queuedAt: string | null; eventId: string | null;
  outcome: 'done' | 'empty' | 'running' | 'failed'; cause: string | null;
  itemIds: string[]; summary: FeedbackReviewCause[] | null; summaryAt: string | null;
}

export class FeedbackReviewStore {
  constructor(readonly db: DatabaseSync, private now: () => number = Date.now) {
    db.exec(`CREATE TABLE IF NOT EXISTS feedback_review_runs(day TEXT PRIMARY KEY,scheduled_at TEXT NOT NULL,claimed_at TEXT,queued_at TEXT,event_id TEXT,error TEXT,
      items TEXT NOT NULL DEFAULT '[]',summary TEXT,summary_at TEXT)`);
  }
  /** Tests and the bench run on a fake clock. */
  setClock(now: () => number) { this.now = now; }
  private stamp() { return new Date(this.now()).toISOString(); }
  private row(day: string) { return this.db.prepare('SELECT * FROM feedback_review_runs WHERE day=?').get(day) as RunRow | undefined; }

  /** Claims the night. False when another tick did: one event per night. A claim that never queued is taken again after five minutes. */
  claimRun(day: string, scheduledAt: string): boolean {
    const at = this.stamp();
    if (Number(this.db.prepare('INSERT OR IGNORE INTO feedback_review_runs(day,scheduled_at,claimed_at) VALUES(?,?,?)').run(day, scheduledAt, at).changes) === 1) return true;
    const row = this.row(day)!;
    if (row.queued_at || row.error || row.summary || row.items !== '[]' || !row.claimed_at || this.now() - Date.parse(row.claimed_at) < 5 * 60_000) return false;
    this.db.prepare('UPDATE feedback_review_runs SET claimed_at=? WHERE day=?').run(at, day);
    return true;
  }
  recordQueued(day: string, eventId: string, itemIds: string[]) {
    this.db.prepare('UPDATE feedback_review_runs SET queued_at=?,event_id=?,error=NULL,items=? WHERE day=?').run(this.stamp(), eventId, JSON.stringify(itemIds), day);
  }
  /** A night with nothing new: no event. */
  recordEmpty(day: string) { this.db.prepare("UPDATE feedback_review_runs SET queued_at=?,items='[]' WHERE day=?").run(this.stamp(), day); }
  /** A night that queued nothing although items wait (no editor, a refused event): the items wait for the next night. */
  recordFailed(day: string, code: string, itemIds: string[] = []) {
    this.db.prepare('UPDATE feedback_review_runs SET error=?,items=? WHERE day=?').run(code, JSON.stringify(itemIds), day);
  }

  private view(row: RunRow): FeedbackReviewRunView {
    const itemIds = JSON.parse(row.items) as string[], summary = row.summary ? JSON.parse(row.summary) as FeedbackReviewCause[] : null;
    const base = { day: row.day, scheduledAt: row.scheduled_at, queuedAt: row.queued_at, eventId: row.event_id, itemIds, summary, summaryAt: row.summary_at };
    const result = (outcome: FeedbackReviewRunView['outcome'], cause: string | null = null): FeedbackReviewRunView => ({ ...base, outcome, cause });
    if (summary) return result('done');
    if (row.error) return result('failed', row.error);
    if (!row.queued_at) return this.now() - Date.parse(row.scheduled_at) > NIGHT_BLOCK_CATCH_UP_MS ? result('failed', 'FEEDBACK_REVIEW_NOT_QUEUED') : result('running');
    if (!row.event_id) return result('empty');
    const event = this.db.prepare('SELECT state,run_id FROM personal_agent_events WHERE id=?').get(row.event_id) as { state: string; run_id: string | null } | undefined;
    if (!event) return result('failed', 'FEEDBACK_REVIEW_EVENT_MISSING');
    const agentRun = event.run_id ? this.db.prepare('SELECT status FROM personal_agent_runs WHERE id=?').get(event.run_id) as { status: string } | undefined : undefined;
    if (['completed', 'filtered', 'superseded'].includes(event.state)) return result('failed', 'FEEDBACK_REVIEW_NOT_WRITTEN');
    if (agentRun?.status === 'failed') return result('failed', 'EDITOR_RUN_FAILED');
    if (this.now() - Date.parse(row.queued_at) > FEEDBACK_REVIEW_WRITE_DEADLINE_MS) return result('failed', 'FEEDBACK_REVIEW_NOT_WRITTEN');
    return result('running');
  }
  run(day: string): FeedbackReviewRunView | null { const row = this.row(day); return row ? this.view(row) : null; }
  runs(limit = 60): FeedbackReviewRunView[] {
    return (this.db.prepare('SELECT * FROM feedback_review_runs ORDER BY scheduled_at DESC LIMIT ?').all(limit) as RunRow[]).map(row => this.view(row));
  }
  /** Items that must not be queued again: those of a reviewed night, and those of a night still running. */
  taken(): Set<string> {
    const out = new Set<string>();
    for (const row of this.db.prepare("SELECT * FROM feedback_review_runs WHERE items!='[]'").all() as RunRow[]) {
      const view = this.view(row);
      if (view.outcome === 'done' || view.outcome === 'running') for (const id of view.itemIds) out.add(id);
    }
    return out;
  }
  /**
   * Items of a night that ended without a review (no editor, not written, a failed run) and that no later night holds.
   * They go again in the next event even when the editor already settled them: every item ends in a summary.
   */
  carried(): string[] {
    const taken = this.taken(), out = new Set<string>();
    for (const row of this.db.prepare("SELECT * FROM feedback_review_runs WHERE items!='[]' ORDER BY scheduled_at").all() as RunRow[]) {
      if (this.view(row).outcome === 'failed') for (const id of JSON.parse(row.items) as string[]) if (!taken.has(id)) out.add(id);
    }
    return [...out];
  }
  /** True when this feedback was sent to the editor in an evening review (the editor may then settle it). */
  queued(noteId: string): boolean {
    return Boolean(this.db.prepare("SELECT 1 FROM feedback_review_runs r, json_each(r.items) j WHERE r.event_id IS NOT NULL AND j.value=? LIMIT 1").get(noteId));
  }

  /**
   * The editor writes the night's summary: one line per cause. Every item of the night belongs to one cause, and each
   * feedback is settled first. The same summary again is safe; a new one replaces it (the editor corrects its lines).
   */
  writeSummary(raw: unknown, isOpen: (noteId: string) => boolean): FeedbackReviewRunView {
    const input = FeedbackReviewWriteSchema.parse(raw), row = this.row(input.day);
    if (!row || !row.event_id) throw new PageNotesError('FEEDBACK_REVIEW_NOT_FOUND', 404, `No evening review was sent for ${input.day}.`);
    const items = new Set(JSON.parse(row.items) as string[]), seen = new Set<string>();
    for (const cause of input.causes) {
      if (cause.outcome !== 'no-change' && !cause.link) throw new PageNotesError('FEEDBACK_REVIEW_LINK_REQUIRED', 400, `The cause « ${cause.line} » needs the link to what changed.`);
      for (const id of cause.noteIds) {
        if (!items.has(id)) throw new PageNotesError('FEEDBACK_REVIEW_ITEM_UNKNOWN', 400, `Feedback ${id} is not in the review of ${input.day}.`);
        if (seen.has(id)) throw new PageNotesError('FEEDBACK_REVIEW_ITEM_TWICE', 400, `Feedback ${id} is in two causes; put it in one.`);
        seen.add(id);
      }
    }
    const missing = [...items].filter(id => !seen.has(id));
    if (missing.length) throw new PageNotesError('FEEDBACK_REVIEW_ITEM_MISSING', 400, `Every item belongs to one cause; missing: ${missing.join(', ')}.`);
    const open = [...items].filter(isOpen);
    if (open.length) throw new PageNotesError('FEEDBACK_REVIEW_UNSETTLED', 409, `Settle each feedback first (board_page_notes action settle); still open: ${open.join(', ')}.`);
    const summary: FeedbackReviewCause[] = input.causes.map(cause => ({ line: cause.line, outcome: cause.outcome, link: cause.link ?? null, noteIds: cause.noteIds }));
    if (row.summary !== JSON.stringify(summary)) this.db.prepare('UPDATE feedback_review_runs SET summary=?,summary_at=? WHERE day=?').run(JSON.stringify(summary), this.stamp(), input.day);
    return this.run(input.day)!;
  }

  /**
   * Today's « Hier soir »: the review of the evening before today (Paris). Null when that night had nothing to review.
   * A night the editor did not review says so, with the items that wait. `waitingWithoutRun`: when the routine is on and
   * last evening has no run at all (the Mac slept past the catch-up window), the items that wait; above 0 it reads « not reviewed ».
   */
  today(waitingWithoutRun = 0): FeedbackReviewToday | null {
    const day = previousDay(parisDay(new Date(this.now()))), run = this.run(day);
    // The first morning after install has no earlier night: a missing row there is not a missed review.
    if (!run) return waitingWithoutRun > 0 && this.db.prepare('SELECT 1 FROM feedback_review_runs WHERE day<? LIMIT 1').get(day)
      ? { day, state: 'not-reviewed', causes: [], waiting: waitingWithoutRun } : null;
    if (run.outcome === 'empty' || !run.itemIds.length) return null;
    if (run.outcome === 'done') {
      return { day, state: 'reviewed', waiting: 0, causes: run.summary!.map(cause => ({ ...cause, count: cause.noteIds.length })) };
    }
    return { day, state: run.outcome === 'running' ? 'running' : 'not-reviewed', causes: [], waiting: run.itemIds.length };
  }

  /** The runs as /workflows reads them. */
  routineRuns(limit = 20): RoutineRun[] {
    return this.runs(limit).map(run => ({
      id: run.day, startedAt: run.queuedAt ?? run.scheduledAt, finishedAt: run.summaryAt ?? (run.outcome === 'empty' ? run.queuedAt : null),
      outcome: run.outcome === 'done' || run.outcome === 'empty' ? 'complete' : run.outcome === 'running' ? 'running' : 'failed',
      cause: run.outcome === 'empty' ? 'Nothing new to review.' : run.outcome === 'done' ? `${run.itemIds.length} item(s), ${run.summary!.length} cause(s).` : run.cause,
      output: null, execution: [],
    }));
  }
}

/* ───────────── The routine ───────────── */

export interface FeedbackReviewRoutineOptions {
  /** HH:MM, Europe/Paris. Default 23:30. */
  time?: () => string;
  /** The Board's personal agents run and the review is not turned off. */
  enabled: () => boolean;
  /** The Skills editor role exists and is on. Without it the night records « not reviewed » and the items wait. */
  editorReady: () => boolean;
  /** Every open passage feedback the editor may read (private pages left out), oldest first, plus the notes `include` names even when settled. */
  items: (include: string[]) => Promise<FeedbackReviewItem[]>;
  now?: () => number;
  notify?: () => void;
}

export class FeedbackReviewRoutine {
  private timer: ReturnType<typeof setInterval> | null = null;
  private active: Promise<FeedbackReviewRunView | null> | null = null;
  private now: () => number;
  constructor(private store: FeedbackReviewStore, private options: FeedbackReviewRoutineOptions) { this.now = options.now ?? Date.now; }
  time() { const value = this.options.time?.() ?? FEEDBACK_REVIEW_DEFAULT_TIME; return TIME.test(value) ? value : FEEDBACK_REVIEW_DEFAULT_TIME; }
  enabled() { try { return this.options.enabled(); } catch { return false; } }
  start() { if (this.timer) return; void this.tick().catch(() => undefined); this.timer = setInterval(() => { void this.tick().catch(() => undefined); }, 30_000).unref(); }
  stop() { if (this.timer) clearInterval(this.timer); this.timer = null; }
  async shutdown() { this.stop(); await this.active?.catch(() => undefined); }
  tick(): Promise<FeedbackReviewRunView | null> {
    if (!this.active) this.active = this.once().finally(() => { this.active = null; });
    return this.active;
  }
  private async once(): Promise<FeedbackReviewRunView | null> {
    if (!this.enabled()) return null;
    const at = this.now(), slot = nightSlot(this.time(), at);
    if (!slot || at < Date.parse(slot.scheduledAt) || at - Date.parse(slot.scheduledAt) > NIGHT_BLOCK_CATCH_UP_MS) return null;
    if (!this.store.claimRun(slot.day, slot.scheduledAt)) return null;
    let ids: string[] = [], queued = false;
    try {
      const taken = this.store.taken();
      const fresh = (await this.options.items(this.store.carried())).filter(item => !taken.has(item.noteId));
      ids = fresh.map(item => item.noteId);
      if (!fresh.length) { this.store.recordEmpty(slot.day); return this.store.run(slot.day); }
      let ready = false;
      try { ready = this.options.editorReady(); } catch { ready = false; }
      if (!ready) { this.store.recordFailed(slot.day, 'EDITOR_MISSING', ids); return this.store.run(slot.day); }
      const payload = boundPayload(slot.day, fresh);
      ids = payload.items.map(item => item.noteId);
      const db = this.store.db;
      db.exec('BEGIN IMMEDIATE');
      try {
        const event = enqueuePersonalEventInTransaction(db, 'editor', { type: 'feedback-review', source: 'feedback-review', key: `feedback-review:${slot.day}`,
          payload: payload as unknown as Record<string, unknown> }, new Date(this.now()).toISOString());
        this.store.recordQueued(slot.day, event.id, ids);
        db.exec('COMMIT');
      } catch (error) { db.exec('ROLLBACK'); throw error; }
      queued = true;
    } catch (error) {
      this.store.recordFailed(slot.day, error instanceof PersonalAgentError ? error.code : 'FEEDBACK_REVIEW_QUEUE_FAILED', ids);
    }
    // After the commit: a wake that fails leaves the event queued; it never marks the night failed.
    if (queued) try { this.options.notify?.(); } catch { /* The editor's queue wakes on its next pump. */ }
    return this.store.run(slot.day);
  }
}

/** The event with as many items as fit, oldest first; the rest wait for the next night. */
export function boundPayload(day: string, items: FeedbackReviewItem[]): FeedbackReviewPayload {
  const kept: FeedbackReviewItem[] = [];
  const make = (list: FeedbackReviewItem[]): FeedbackReviewPayload => {
    const feedback = list.filter(item => item.kind === 'feedback').length;
    const ratings = list.filter(item => item.kind === 'rating').length;
    const rewrites = list.filter(item => item.kind === 'rewrite').length;
    const counts = rewrites > 0 ? { feedback, ratings, rewrites } : { feedback, ratings };
    return { day, counts, items: list,
      omitted: items.length - list.length, instruction: feedbackReviewInstruction(day, feedback, ratings, rewrites) };
  };
  for (const item of items) {
    if (kept.length && canonical(make([...kept, item])).length > EVENT_LIMIT) break;
    kept.push(item);
  }
  return make(kept);
}

const clipText = (value: string | null, max: number) => value === null ? null : value.length > max ? `${value.slice(0, max - 1)}…` : value;

/** One feedback as the editor reads it: his words, the passage and where it is, clipped to stay small. */
export function feedbackReviewItem(input: Omit<FeedbackReviewNoteItem, 'kind'>): FeedbackReviewNoteItem {
  return { kind: 'feedback', ...input, quote: clipText(input.quote, 600), figure: clipText(input.figure, 300), words: clipText(input.words, 1500) ?? '',
    page: { ...input.page, title: clipText(input.page.title, 180) ?? '' } };
}

/** One 👍/👎 output rating as the editor reads it (#605). */
export function feedbackReviewRatingItem(input: Omit<FeedbackReviewRatingItem, 'kind'>): FeedbackReviewRatingItem {
  return { kind: 'rating', ...input, title: clipText(input.title, 180), word: clipText(input.word, VOTE_WORD_MAX) ?? '' };
}

/** One permanent LLM rewrite trace `(before, feedback, after)` as the editor reads it (#697). */
export function feedbackReviewRewriteItem(input: Omit<FeedbackReviewRewriteItem, 'kind'>): FeedbackReviewRewriteItem {
  return {
    kind: 'rewrite',
    ...input,
    title: clipText(input.title, 180),
    beforeText: clipText(input.beforeText, 600) ?? '',
    afterText: clipText(input.afterText, 600) ?? '',
    feedback: clipText(input.feedback, 800) ?? '',
  };
}
