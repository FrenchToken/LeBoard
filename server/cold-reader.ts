import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import type { DatabaseSync } from 'node:sqlite';
import type { ModelEffort } from '../shared/model-settings';
import { isPracticeDocument } from '../shared/practice';
import { linkedReaders } from '../shared/page-questions';
import { refsOf } from '../shared/card-context';
import { boardJobDirectory } from './board-jobs';
import { claudeStageArgs, ClaudeStageError, runClaudeStage } from './claude-stage';
import { planUsage } from './plan-usage';
import { COLD_READER_MODEL } from './routine-stage-settings';

export const COLD_READER_REFUSED = 'CARD_NOT_CLEAR_COLD';
export const COLD_READER_TIMEOUT_MS = 15_000;
export const COLD_READER_UNAVAILABLE_NOTE = 'not read cold: reader unavailable';
export const COLD_READER_MAX_CONCURRENT = 3;
export const COLD_READER_MAX_FAILURES_PER_CARD = 5;
export const COLD_READER_FAILURE_WINDOW_MS = 10 * 60_000;
export const COLD_READER_BUSY_NOTE = 'not read cold: concurrency limit reached';
export const COLD_READER_RETRY_LIMIT_NOTE = 'not read cold: retry limit reached';

const MAX_CARD_CHARS = 32_000;
const MAX_DOC_CHARS = 12_000;
const MAX_TOTAL_DOCS_CHARS = 24_000;
const PASS_CACHE_MAX = 200;
const PASS_CACHE_TTL_MS = 10 * 60_000;
const FAILURE_TRACKER_MAX = 500;

export const COLD_READER_SCHEMA = {
  type: 'object',
  properties: {
    answer: { type: 'string' },
    guessed: { type: 'array', items: { type: 'string' } },
    contextServes: { type: 'boolean' },
    reason: { type: 'string' },
  },
  required: ['answer', 'guessed', 'contextServes', 'reason'],
  additionalProperties: false,
} as const;

export interface ColdReaderVerdict {
  answer: string;
  guessed: string[];
  contextServes: boolean;
  reason: string;
}

export interface ColdReaderRefusalPayload {
  error: string;
  code: typeof COLD_READER_REFUSED;
  guessed: string[];
  contextServes: boolean;
  reason: string;
}

export class ColdReaderRefusalError extends Error {
  readonly code = COLD_READER_REFUSED;
  readonly status = 400 as const;
  constructor(readonly payload: ColdReaderRefusalPayload) {
    super(payload.error);
  }
}

export interface LinkedDocumentText {
  ref: string;
  title?: string;
  text: string;
}

export interface ColdReadInput {
  action: 'ask' | 'revise';
  questionId: string | null;
  subject: string | null;
  card: unknown;
  linkedDocs: LinkedDocumentText[];
}

export type ColdReadOutcome = 'pass' | 'fail' | 'unavailable' | 'timeout' | 'limited';

export interface ColdReadRecord {
  id: string;
  at: string;
  action: 'ask' | 'revise';
  questionId: string | null;
  subject: string | null;
  outcome: ColdReadOutcome;
  note: string | null;
  model: string;
  effort: string | null;
  durationMs: number;
  costUsd: number | null;
  verdict: ColdReaderVerdict | null;
  linkedDocs: string[];
}

export type ColdReadResult =
  | { outcome: 'skipped'; record: null }
  | { outcome: 'pass'; verdict: ColdReaderVerdict; record: ColdReadRecord }
  | { outcome: 'fail'; verdict: ColdReaderVerdict; error: string; record: ColdReadRecord }
  | { outcome: 'unavailable' | 'timeout' | 'limited'; note: string; record: ColdReadRecord };

export interface ColdReaderRunnerInput {
  prompt: string;
  model: string;
  effort: ModelEffort | null;
  timeoutMs: number;
}

export interface ColdReaderRunnerOutput {
  value: unknown;
  costUsd: number | null;
}

export type ColdReaderRunner = (input: ColdReaderRunnerInput) => Promise<ColdReaderRunnerOutput>;

export interface ColdReaderOptions {
  dataDir: string;
  enabled?: boolean;
  model?: string;
  effort?: ModelEffort | null;
  timeoutMs?: number;
  maxConcurrent?: number;
  maxFailuresPerCard?: number;
  failureWindowMs?: number;
  command?: string;
  runner?: ColdReaderRunner;
  log?: (entry: Record<string, unknown>) => void;
  now?: () => number;
}

type MaybePromise<T> = T | Promise<T>;

export interface LinkedDocResolver {
  page(id: string, version?: number): MaybePromise<{ title?: string; html: string } | null>;
  artifact(id: string): MaybePromise<{ title?: string; text: string } | null>;
  file?(project: string, link: string, from: number, to: number): MaybePromise<{ text: string } | null>;
  rows?(project: string, link: string, row: number): MaybePromise<{ text: string } | null>;
}

export interface CardLike {
  question?: unknown;
  context?: unknown;
  document?: {
    subject?: unknown;
    action?: string;
    purpose?: string;
    learning?: string;
    practice?: unknown;
    ticket?: { stakes?: string; mode?: string; ticket?: string; private?: boolean } | null;
  } | null;
}

const PROMPT_BASE = readFileSync(new URL('./prompts/cold-reader.md', import.meta.url), 'utf8').trim();
const clip = (text: string, max: number) => text.length > max ? `${text.slice(0, max)}\n[cut]` : text;
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

/** Cards that are not about a screen (subject !== 'ui') and not Tutor practice cards are read cold. */
export function shouldColdRead(input: CardLike): boolean {
  const doc = input.document;
  if (!doc) return typeof input.question === 'string' && input.question.trim().length > 0;
  if (doc.subject === 'ui') return false;
  if (doc.action) return false;
  if (isPracticeDocument(doc)) return false;
  return true;
}

function decodeHtmlEntities(text: string): string {
  return text
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'");
}

/** Plain text extracted from an HTML page for the cold reader; scripts and styles are dropped. */
export function htmlToPlainText(html: string): string {
  const withoutCode = html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ');
  const broken = withoutCode
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(?:p|div|section|article|header|footer|aside|main|nav|h[1-6]|li|tr|blockquote|pre|dt|dd|figcaption)>/gi, '\n')
    .replace(/<\/(?:td|th)>/gi, ' | ');
  const plain = decodeHtmlEntities(broken.replace(/<[^>]+>/g, ' '));
  return plain
    .replace(/[ \t\r\f\v]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function stripHiddenFields(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripHiddenFields);
  if (!value || typeof value !== 'object') return value;
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    if (key === 'recommended' || key === 'agentView') continue;
    out[key] = stripHiddenFields(item);
  }
  return out;
}

/** Card JSON as Owner reads it: drops transport fields and hidden recommendations. */
export function sanitizeCardForColdReader(input: CardLike): Record<string, unknown> {
  const card: Record<string, unknown> = {};
  if (typeof input.question === 'string' && input.question.trim()) card.question = input.question;
  if (typeof input.context === 'string' && input.context.trim()) card.context = input.context;
  if (input.document && typeof input.document === 'object') card.document = stripHiddenFields(input.document);
  return card;
}

/** Collects plain text of linked Board pages, Library documents, and ref blocks on a card. */
export async function collectLinkedDocs(input: CardLike, resolver: LinkedDocResolver): Promise<LinkedDocumentText[]> {
  const docs: LinkedDocumentText[] = [];
  const seen = new Set<string>();
  let totalChars = 0;

  const push = (key: string, ref: string, text: string | null | undefined, title?: string) => {
    if (seen.has(key) || totalChars >= MAX_TOTAL_DOCS_CHARS) return;
    const clean = text?.trim();
    if (!clean) return;
    seen.add(key);
    const remaining = MAX_TOTAL_DOCS_CHARS - totalChars;
    const clipped = clip(clean, Math.min(MAX_DOC_CHARS, remaining));
    totalChars += clipped.length;
    docs.push({ ref, ...(title ? { title } : {}), text: clipped });
  };

  const readers = linkedReaders({
    text: typeof input.question === 'string' ? input.question : '',
    context: typeof input.context === 'string' ? input.context : null,
    document: (input.document ?? null) as never,
  });

  for (const ref of readers) {
    if (ref.store === 'page') {
      const page = await resolver.page(ref.id, ref.version ?? undefined);
      if (page) {
        push(`page:${ref.id}@${ref.version ?? 'latest'}`, `/artifacts/${ref.id}${ref.version ? `?v=${ref.version}` : ''}`, htmlToPlainText(page.html), page.title);
      } else {
        const fallback = await resolver.artifact(ref.id);
        if (fallback) push(`artifact:${ref.id}`, `/bibliotheque/${ref.id}`, fallback.text, fallback.title);
      }
    } else {
      const doc = await resolver.artifact(ref.id);
      if (doc) push(`artifact:${ref.id}`, `/bibliotheque/${ref.id}`, doc.text, doc.title);
    }
  }

  for (const item of refsOf(input.document as never)) {
    const target = item.target;
    if (target.kind === 'page-step') {
      const page = await resolver.page(target.page, target.version);
      if (page) push(`page:${target.page}@${target.version ?? 'latest'}`, `/artifacts/${target.page}`, htmlToPlainText(page.html), page.title);
    } else if (target.kind === 'document') {
      const doc = await resolver.artifact(target.document);
      if (doc) push(`artifact:${target.document}`, `/bibliotheque/${target.document}`, doc.text, doc.title);
    } else if (target.kind === 'file-range' && resolver.file) {
      const file = await resolver.file(target.project, target.link, target.from, target.to);
      if (file) push(`file:${target.project}/${target.link}:${target.from}-${target.to}`, `${target.project}/${target.link}:${target.from}-${target.to}`, file.text);
    } else if (target.kind === 'table-row' && resolver.rows) {
      const row = await resolver.rows(target.project, target.link, target.row);
      if (row) push(`table:${target.project}/${target.link}:${target.row}`, `${target.project}/${target.link}#row-${target.row}`, row.text);
    }
  }

  return docs;
}

export function coldReaderPrompt(card: unknown, linkedDocs: LinkedDocumentText[]): string {
  const cardJson = clip(JSON.stringify(card, null, 2), MAX_CARD_CHARS);
  const docsSection = linkedDocs.length
    ? `Linked documents (plain text):\n${linkedDocs.map(doc => `--- ${doc.ref}${doc.title ? ` (${doc.title})` : ''} ---\n${doc.text}`).join('\n\n')}`
    : 'Linked documents: none.';
  return [PROMPT_BASE, `Card JSON:\n${cardJson}`, docsSection].join('\n\n');
}

export function parseColdReaderVerdict(value: unknown): ColdReaderVerdict | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const obj = value as Record<string, unknown>;
  if (typeof obj.answer !== 'string' || typeof obj.contextServes !== 'boolean' || typeof obj.reason !== 'string' || !Array.isArray(obj.guessed)) {
    return null;
  }
  if (!obj.guessed.every(item => typeof item === 'string')) return null;
  const guessed = (obj.guessed as string[]).map(item => item.trim()).filter(Boolean).map(item => item.slice(0, 300)).slice(0, 20);
  return {
    answer: obj.answer.trim().slice(0, 400),
    guessed,
    contextServes: obj.contextServes,
    reason: obj.reason.trim().slice(0, 500),
  };
}

export const isColdReaderPass = (verdict: ColdReaderVerdict): boolean =>
  verdict.guessed.length === 0 && verdict.contextServes === true;

export function formatColdReaderRefusal(verdict: ColdReaderVerdict): string {
  const guessedList = verdict.guessed.join('; ');
  const reason = verdict.reason || 'the context does not serve the question';
  if (verdict.guessed.length > 0 && !verdict.contextServes) {
    return `${COLD_READER_REFUSED}: the reader had to guess (${guessedList}) and the context does not serve the question (${reason}). Fix those points in the card, then call again.`;
  }
  if (verdict.guessed.length > 0) {
    return `${COLD_READER_REFUSED}: the reader had to guess (${guessedList}). ${verdict.reason ? `${verdict.reason} ` : ''}Fix those points in the card, then call again.`;
  }
  return `${COLD_READER_REFUSED}: the context does not serve the question (${reason}). Fix those points in the card, then call again.`;
}

export async function runColdReaderWithClaude(input: ColdReaderRunnerInput & { dataDir: string; command?: string }): Promise<ColdReaderRunnerOutput> {
  const cwd = boardJobDirectory(input.dataDir, 'cold-reader');
  await mkdir(cwd, { recursive: true, mode: 0o700 });
  const result = await runClaudeStage({
    command: input.command,
    args: claudeStageArgs({ model: input.model, effort: input.effort, jsonSchema: JSON.stringify(COLD_READER_SCHEMA) }),
    prompt: input.prompt,
    cwd,
    model: input.model,
    timeoutMs: input.timeoutMs,
    onEvent: event => planUsage.observe(event),
  });
  const rawCost = result.envelope?.total_cost_usd;
  const costUsd = typeof rawCost === 'number' && Number.isFinite(rawCost) ? rawCost : null;
  return { value: result.value, costUsd };
}

export class ColdReader {
  private enabled: boolean;
  private model: string;
  private effort: ModelEffort | null;
  private timeoutMs: number;
  private maxConcurrent: number;
  private maxFailuresPerCard: number;
  private failureWindowMs: number;
  private runner: ColdReaderRunner;
  private log: (entry: Record<string, unknown>) => void;
  private now: () => number;
  private inflight = 0;
  private passCache = new Map<string, { at: number; verdict: ColdReaderVerdict; record: ColdReadRecord }>();
  private cardFailures = new Map<string, number[]>();

  constructor(private db: DatabaseSync, options: ColdReaderOptions) {
    this.enabled = options.enabled ?? true;
    this.model = options.model ?? COLD_READER_MODEL.model;
    this.effort = options.effort !== undefined ? options.effort : COLD_READER_MODEL.effort;
    this.timeoutMs = options.timeoutMs ?? COLD_READER_TIMEOUT_MS;
    this.maxConcurrent = options.maxConcurrent ?? COLD_READER_MAX_CONCURRENT;
    this.maxFailuresPerCard = options.maxFailuresPerCard ?? COLD_READER_MAX_FAILURES_PER_CARD;
    this.failureWindowMs = options.failureWindowMs ?? COLD_READER_FAILURE_WINDOW_MS;
    this.runner = options.runner ?? (input => runColdReaderWithClaude({ ...input, dataDir: options.dataDir, command: options.command }));
    this.log = options.log ?? (entry => console.log(JSON.stringify(entry)));
    this.now = options.now ?? Date.now;
    db.exec(`
      CREATE TABLE IF NOT EXISTS cold_reader_runs (
        id TEXT PRIMARY KEY,
        at TEXT NOT NULL,
        action TEXT NOT NULL,
        question_id TEXT,
        subject TEXT,
        outcome TEXT NOT NULL,
        note TEXT,
        model TEXT NOT NULL,
        effort TEXT,
        duration_ms INTEGER NOT NULL,
        cost_usd REAL,
        guessed_count INTEGER,
        context_serves INTEGER,
        payload TEXT NOT NULL
      );
    `);
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  /** Tests inject a stubbed runner (and optionally bounds/clock) without spawning the real CLI. */
  setRunner(
    runner: ColdReaderRunner | null,
    options?: {
      timeoutMs?: number;
      enabled?: boolean;
      model?: string;
      effort?: ModelEffort | null;
      maxConcurrent?: number;
      maxFailuresPerCard?: number;
      failureWindowMs?: number;
      now?: () => number;
    },
  ) {
    if (runner) this.runner = runner;
    if (options?.timeoutMs !== undefined) this.timeoutMs = options.timeoutMs;
    if (options?.model !== undefined) this.model = options.model;
    if (options?.effort !== undefined) this.effort = options.effort;
    if (options?.maxConcurrent !== undefined) this.maxConcurrent = options.maxConcurrent;
    if (options?.maxFailuresPerCard !== undefined) this.maxFailuresPerCard = options.maxFailuresPerCard;
    if (options?.failureWindowMs !== undefined) this.failureWindowMs = options.failureWindowMs;
    if (options?.now !== undefined) this.now = options.now;
    this.enabled = options?.enabled ?? Boolean(runner);
    this.passCache.clear();
    this.cardFailures.clear();
  }

  private cachedPass(key: string): { verdict: ColdReaderVerdict; record: ColdReadRecord } | null {
    const entry = this.passCache.get(key);
    if (!entry) return null;
    if (this.now() - entry.at > PASS_CACHE_TTL_MS) {
      this.passCache.delete(key);
      return null;
    }
    return { verdict: entry.verdict, record: entry.record };
  }

  private rememberPass(key: string, verdict: ColdReaderVerdict, record: ColdReadRecord) {
    if (this.passCache.size >= PASS_CACHE_MAX) {
      const oldest = this.passCache.keys().next().value;
      if (oldest !== undefined) this.passCache.delete(oldest);
    }
    this.passCache.set(key, { at: this.now(), verdict, record });
  }

  private recentFailures(cardKey: string): number[] {
    const cutoff = this.now() - this.failureWindowMs;
    const kept = (this.cardFailures.get(cardKey) ?? []).filter(ts => ts > cutoff);
    if (kept.length) this.cardFailures.set(cardKey, kept);
    else this.cardFailures.delete(cardKey);
    return kept;
  }

  private noteFailure(cardKey: string) {
    const kept = this.recentFailures(cardKey);
    kept.push(this.now());
    if (!this.cardFailures.has(cardKey) && this.cardFailures.size >= FAILURE_TRACKER_MAX) {
      const oldest = this.cardFailures.keys().next().value;
      if (oldest !== undefined) this.cardFailures.delete(oldest);
    }
    this.cardFailures.set(cardKey, kept);
  }

  private record(
    input: ColdReadInput,
    outcome: ColdReadOutcome,
    durationMs: number,
    costUsd: number | null,
    verdict: ColdReaderVerdict | null,
    note: string | null,
  ): ColdReadRecord {
    const entry: ColdReadRecord = {
      id: randomUUID(),
      at: new Date(this.now()).toISOString(),
      action: input.action,
      questionId: input.questionId,
      subject: input.subject,
      outcome,
      note,
      model: this.model,
      effort: this.effort,
      durationMs,
      costUsd,
      verdict,
      linkedDocs: input.linkedDocs.map(doc => doc.ref),
    };
    this.db.prepare(`
      INSERT INTO cold_reader_runs (id, at, action, question_id, subject, outcome, note, model, effort, duration_ms, cost_usd, guessed_count, context_serves, payload)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      entry.id,
      entry.at,
      entry.action,
      entry.questionId,
      entry.subject,
      entry.outcome,
      entry.note,
      entry.model,
      entry.effort,
      entry.durationMs,
      entry.costUsd,
      verdict ? verdict.guessed.length : null,
      verdict ? Number(verdict.contextServes) : null,
      JSON.stringify({ verdict, linkedDocs: entry.linkedDocs }),
    );
    this.log({
      event: 'cold-reader',
      action: entry.action,
      questionId: entry.questionId,
      subject: entry.subject,
      outcome: entry.outcome,
      model: entry.model,
      effort: entry.effort,
      durationMs: entry.durationMs,
      costUsd: entry.costUsd,
      guessedCount: verdict ? verdict.guessed.length : null,
      contextServes: verdict ? verdict.contextServes : null,
      ...(entry.note ? { note: entry.note } : {}),
    });
    return entry;
  }

  async check(input: ColdReadInput): Promise<ColdReadResult> {
    if (!this.enabled) return { outcome: 'skipped', record: null };
    const key = digest([input.action, input.questionId, input.card, input.linkedDocs]);
    const hit = this.cachedPass(key);
    if (hit) return { outcome: 'pass', verdict: hit.verdict, record: hit.record };

    const cardKey = input.questionId ?? digest([input.action, input.card]);
    if (this.recentFailures(cardKey).length >= this.maxFailuresPerCard) {
      const record = this.record(input, 'limited', 0, null, null, COLD_READER_RETRY_LIMIT_NOTE);
      return { outcome: 'limited', note: COLD_READER_RETRY_LIMIT_NOTE, record };
    }
    if (this.inflight >= this.maxConcurrent) {
      const record = this.record(input, 'limited', 0, null, null, COLD_READER_BUSY_NOTE);
      return { outcome: 'limited', note: COLD_READER_BUSY_NOTE, record };
    }

    const prompt = coldReaderPrompt(input.card, input.linkedDocs);
    const started = this.now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    this.inflight++;
    try {
      const raceTimeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new ClaudeStageError('CLAUDE_TIMEOUT')), this.timeoutMs);
      });
      const output = await Promise.race([
        this.runner({ prompt, model: this.model, effort: this.effort, timeoutMs: this.timeoutMs }),
        raceTimeout,
      ]);
      const durationMs = Math.max(0, this.now() - started);
      const verdict = parseColdReaderVerdict(output.value);
      if (!verdict) {
        const record = this.record(input, 'unavailable', durationMs, output.costUsd, null, COLD_READER_UNAVAILABLE_NOTE);
        return { outcome: 'unavailable', note: COLD_READER_UNAVAILABLE_NOTE, record };
      }
      if (isColdReaderPass(verdict)) {
        const record = this.record(input, 'pass', durationMs, output.costUsd, verdict, null);
        this.rememberPass(key, verdict, record);
        return { outcome: 'pass', verdict, record };
      }
      this.noteFailure(cardKey);
      const record = this.record(input, 'fail', durationMs, output.costUsd, verdict, verdict.reason || null);
      return { outcome: 'fail', verdict, error: formatColdReaderRefusal(verdict), record };
    } catch (error) {
      const durationMs = Math.max(0, this.now() - started);
      const isTimeout = error instanceof ClaudeStageError && error.code === 'CLAUDE_TIMEOUT';
      const outcome: 'timeout' | 'unavailable' = isTimeout ? 'timeout' : 'unavailable';
      const record = this.record(input, outcome, durationMs, null, null, COLD_READER_UNAVAILABLE_NOTE);
      return { outcome, note: COLD_READER_UNAVAILABLE_NOTE, record };
    } finally {
      this.inflight = Math.max(0, this.inflight - 1);
      if (timer) clearTimeout(timer);
    }
  }

  recent(limit = 50): ColdReadRecord[] {
    const rows = this.db.prepare('SELECT * FROM cold_reader_runs ORDER BY rowid DESC LIMIT ?').all(limit) as Array<{
      id: string; at: string; action: 'ask' | 'revise'; question_id: string | null; subject: string | null;
      outcome: ColdReadOutcome; note: string | null; model: string; effort: string | null;
      duration_ms: number; cost_usd: number | null; payload: string;
    }>;
    return rows.map(row => {
      const parsed = JSON.parse(row.payload) as { verdict: ColdReaderVerdict | null; linkedDocs: string[] };
      return {
        id: row.id,
        at: row.at,
        action: row.action,
        questionId: row.question_id,
        subject: row.subject,
        outcome: row.outcome,
        note: row.note,
        model: row.model,
        effort: row.effort,
        durationMs: row.duration_ms,
        costUsd: row.cost_usd,
        verdict: parsed.verdict,
        linkedDocs: parsed.linkedDocs,
      };
    });
  }
}
