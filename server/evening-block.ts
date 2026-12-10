import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { closeSync, existsSync, lstatSync, openSync, readdirSync, readSync, statSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { promisify } from 'node:util';
import type { Context, Hono } from 'hono';
import { z } from 'zod';
import { boardTimezone } from '../shared/board-settings';
import {
  EVENING_BLOCK_DEFAULT_TIME,
  EVENING_BLOCK_TOTAL_MINUTES,
  EVENING_BLOCK_TOTAL_QUESTIONS,
  EVENING_STAGES,
  emptySignalCounts,
  type EveningAnswerResponse,
  type EveningBlockHistoryItem,
  type EveningBlockHistoryResponse,
  type EveningBlockStatus,
  type EveningBlockSummary,
  type EveningBlockTodayResponse,
  type EveningBlockView,
  type EveningDigest,
  type EveningGeneratorMode,
  type EveningMasteryRating,
  type EveningQuestionView,
  type EveningReviewCarryover,
  type EveningSignalCounts,
  type EveningSignalItem,
  type EveningSourceKind,
  type EveningStageId,
  type EveningStageNumber,
  type YoutubeWatchItem,
} from '../shared/evening-block';
import { isCareerText } from '../shared/private-text';
import { underNodeTest } from '../scripts/test-location-guard.mjs';
import type { ObserverRule } from './observer-filter';
import type { BoardService } from './service';
import { readerBatchVisible } from './workflow-safe';
import {
  YoutubeLogError,
  YoutubeLogStore,
  harvestYoutubeWatches,
  type BrowserHistoryLocation,
} from './youtube-history';

const execFileAsync = promisify(execFile);

/**
 * Observer-mode GET route declarations for 1-line merge into `OBSERVER_GET_ROUTES` in `server/observer-filter.ts`.
 * Both routes carry personal learning/chat/work history and are refused (`R`) to observers.
 */
export const EVENING_BLOCK_GET_ROUTES: Readonly<Record<string, ObserverRule>> = {
  '/api/evening-block/today': 'refused',
  '/api/evening-block/history': 'refused',
};

/** Hard cap for any single JSONL line read during agent transcript harvesting (prevents OOM / parser stalls). */
export const MAX_JSONL_LINE_CHARS = 32_000;
/** Max bytes tailed from each transcript file during 24h harvest. */
const MAX_JSONL_READ_BYTES = 512 * 1024;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

export class EveningBlockError extends Error {
  constructor(
    readonly code: string,
    readonly status: 400 | 403 | 404 | 409 = 400,
    message?: string,
  ) {
    super(message ?? code);
    this.name = 'EveningBlockError';
  }
}

/* ───────────── Date & Timezone Helpers ───────────── */

export function localDateString(atMs: number, timeZone: string): string {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(new Date(atMs));
    const map = Object.fromEntries(parts.filter(p => p.type !== 'literal').map(p => [p.type, p.value]));
    if (map.year && map.month && map.day) return `${map.year}-${map.month}-${map.day}`;
  } catch {
    // Fallback to UTC ISO date if timezone is invalid.
  }
  return new Date(atMs).toISOString().slice(0, 10);
}

export function localClockHHMM(atMs: number, timeZone: string): string {
  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone,
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(new Date(atMs));
    const map = Object.fromEntries(parts.filter(p => p.type !== 'literal').map(p => [p.type, p.value]));
    if (map.hour && map.minute) return `${map.hour}:${map.minute}`;
  } catch {
    // Fallback to UTC HH:MM.
  }
  return new Date(atMs).toISOString().slice(11, 16);
}

export function addCalendarDays(date: string, deltaDays: number): string {
  const baseMs = Date.parse(`${date}T12:00:00Z`);
  if (!Number.isFinite(baseMs)) return date;
  return new Date(baseMs + deltaDays * 86_400_000).toISOString().slice(0, 10);
}

function validDateOrThrow(date: string): string {
  if (!DAY_RE.test(date)) {
    throw new EveningBlockError('INVALID_DATE', 400, 'Date must be YYYY-MM-DD.');
  }
  const ms = Date.parse(`${date}T00:00:00Z`);
  if (!Number.isFinite(ms) || new Date(ms).toISOString().slice(0, 10) !== date) {
    throw new EveningBlockError('INVALID_DATE', 400, 'Calendar date is invalid.');
  }
  return date;
}

function clipText(raw: string, max: number): string {
  const normalized = raw.replace(/\s+/g, ' ').trim();
  if (normalized.length <= max) return normalized;
  return `${normalized.slice(0, Math.max(0, max - 1)).trimEnd()}…`;
}

function safePublicText(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  try {
    if (isCareerText(trimmed)) return false;
  } catch {
    // Ignore privacy matcher failure in minimal test harness.
  }
  return true;
}

/* ───────────── Bounded JSONL Transcript Reader ───────────── */

function collectRecentJsonlFiles(rootDir: string, cutoffMs: number, maxDepth: number, maxFiles: number): { path: string; mtimeMs: number }[] {
  const out: { path: string; mtimeMs: number }[] = [];
  const walk = (dir: string, depth: number) => {
    if (depth > maxDepth || out.length >= maxFiles * 4) return;
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      return;
    }
    for (const name of names) {
      if (name.startsWith('.') && depth > 0) continue;
      const full = join(dir, name);
      let info;
      try {
        info = lstatSync(full);
      } catch {
        continue;
      }
      if (info.isSymbolicLink()) continue;
      if (info.isDirectory()) {
        walk(full, depth + 1);
      } else if (info.isFile() && name.endsWith('.jsonl') && info.mtimeMs >= cutoffMs) {
        out.push({ path: full, mtimeMs: info.mtimeMs });
      }
    }
  };
  walk(rootDir, 0);
  return out.sort((a, b) => b.mtimeMs - a.mtimeMs).slice(0, maxFiles);
}

/**
 * Reads up to `maxBytes` from the tail of a JSONL file and splits lines safely,
 * strictly enforcing `MAX_JSONL_LINE_CHARS` (32,000 chars) so oversized tool outputs
 * or base64 blobs NEVER crash JSON parsing or blow heap memory.
 */
export function readBoundedJsonlLines(
  filePath: string,
  maxBytes = MAX_JSONL_READ_BYTES,
  maxLineChars = MAX_JSONL_LINE_CHARS,
): { lines: string[]; truncatedLines: number } {
  let fd: number | null = null;
  try {
    const info = statSync(filePath);
    if (!info.isFile() || info.size === 0) return { lines: [], truncatedLines: 0 };
    const readSize = Math.min(info.size, maxBytes);
    const offset = Math.max(0, info.size - readSize);
    const buf = Buffer.allocUnsafe(readSize);
    fd = openSync(filePath, 'r');
    const bytesRead = readSync(fd, buf, 0, readSize, offset);
    const chunk = buf.subarray(0, bytesRead).toString('utf8');
    const rawLines = chunk.split('\n');
    // If we started mid-file, drop the first partial line.
    if (offset > 0 && rawLines.length > 0) rawLines.shift();

    const lines: string[] = [];
    let truncatedLines = 0;
    for (const raw of rawLines) {
      const trimmed = raw.trim();
      if (!trimmed) continue;
      if (trimmed.length > maxLineChars) {
        truncatedLines += 1;
        // Skip unparseable giant blobs safely rather than crashing JSON.parse.
        continue;
      }
      lines.push(trimmed);
    }
    return { lines, truncatedLines };
  } catch {
    return { lines: [], truncatedLines: 0 };
  } finally {
    if (fd !== null) {
      try {
        closeSync(fd);
      } catch {
        // Ignore close errors.
      }
    }
  }
}

function extractTextFromJsonlEntry(entry: unknown): { role: string | null; text: string; timestamp: string | null } | null {
  if (!entry || typeof entry !== 'object') return null;
  const obj = entry as Record<string, unknown>;
  const ts = typeof obj.timestamp === 'string'
    ? obj.timestamp
    : typeof obj.created_at === 'string'
      ? obj.created_at
      : typeof obj.at === 'string'
        ? obj.at
        : null;

  // Claude Code JSONL shape: { type: 'user'|'assistant', message: { role, content } }
  const msg = (obj.message && typeof obj.message === 'object') ? obj.message as Record<string, unknown> : null;
  const payload = (obj.payload && typeof obj.payload === 'object') ? obj.payload as Record<string, unknown> : null;

  const roleCandidate =
    (typeof msg?.role === 'string' ? msg.role : null)
    ?? (typeof payload?.role === 'string' ? payload.role : null)
    ?? (typeof obj.role === 'string' ? obj.role : null)
    ?? (obj.type === 'user' || obj.type === 'assistant' ? obj.type : null);

  const extractContent = (content: unknown): string => {
    if (typeof content === 'string') return content;
    if (Array.isArray(content)) {
      const parts: string[] = [];
      for (const block of content) {
        if (typeof block === 'string') {
          parts.push(block);
        } else if (block && typeof block === 'object') {
          const rec = block as Record<string, unknown>;
          if ((rec.type === 'text' || rec.type === 'input_text' || rec.type === 'output_text') && typeof rec.text === 'string') {
            parts.push(rec.text);
          }
        }
        if (parts.join(' ').length > 1200) break;
      }
      return parts.join(' ');
    }
    return '';
  };

  let text = '';
  if (msg && msg.content !== undefined) {
    text = extractContent(msg.content);
  } else if (payload && payload.content !== undefined) {
    text = extractContent(payload.content);
  } else if (payload && typeof payload.message === 'string') {
    text = payload.message;
  } else if (obj.content !== undefined) {
    text = extractContent(obj.content);
  } else if (typeof obj.text === 'string') {
    text = obj.text;
  }

  const cleaned = clipText(text.replace(/```[\s\S]*?```/g, ' [code] '), 400);
  if (cleaned.length < 18) return null;
  // Filter out pure system/tool noise wrappers.
  if (/^<(?:system|command|local-command|environment)/i.test(cleaned)) return null;
  return { role: roleCandidate, text: cleaned, timestamp: ts };
}

/** Harvests recent topics & technical debug discussions from local Claude Code & Codex JSONL transcripts. */
export function harvestLocalTranscriptSignals(options: {
  claudeRoots?: string[];
  codexRoots?: string[];
  cutoffMs: number;
  maxItems?: number;
}): { items: EveningSignalItem[]; truncatedLines: number } {
  const maxItems = options.maxItems ?? 12;
  const items: EveningSignalItem[] = [];
  let truncatedLines = 0;

  const sources: { provider: 'Claude Code' | 'Codex'; dirs: string[]; depth: number }[] = [
    { provider: 'Claude Code', dirs: options.claudeRoots ?? [], depth: 3 },
    { provider: 'Codex', dirs: options.codexRoots ?? [], depth: 4 },
  ];

  for (const src of sources) {
    for (const dir of src.dirs) {
      if (!existsSync(dir)) continue;
      const files = collectRecentJsonlFiles(dir, options.cutoffMs, src.depth, 20);
      for (const file of files) {
        if (items.length >= maxItems) break;
        const { lines, truncatedLines: skipped } = readBoundedJsonlLines(file.path);
        truncatedLines += skipped;
        const userPrompts: string[] = [];
        const techSnippets: string[] = [];
        let lastAt = new Date(file.mtimeMs).toISOString();

        for (const line of lines) {
          let parsed: unknown;
          try {
            parsed = JSON.parse(line);
          } catch {
            continue;
          }
          const extracted = extractTextFromJsonlEntry(parsed);
          if (!extracted || !safePublicText(extracted.text)) continue;
          if (extracted.timestamp && Number.isFinite(Date.parse(extracted.timestamp))) {
            lastAt = extracted.timestamp;
          }
          if (extracted.role === 'user') {
            userPrompts.push(extracted.text);
          } else if (/\b(?:error|bug|fix|race|cache|query|schema|latency|timeout|invariant|refactor|test|sqlite|route|auth|token|root\s+cause|index|transaction|lock|contention|deadlock|bottleneck|crash|exception|fallback|memory|regression|concurrency)\b/i.test(extracted.text)) {
            techSnippets.push(extracted.text);
          }
        }

        if (userPrompts.length === 0 && techSnippets.length === 0) continue;
        const rawTitle = userPrompts[0] ?? techSnippets[0] ?? basename(file.path, '.jsonl');
        const title = clipText(rawTitle, 110);
        const summaryParts = [
          userPrompts.length > 1 ? `Follow-up: ${clipText(userPrompts[userPrompts.length - 1], 160)}` : null,
          techSnippets[0] ? `Technical focus: ${clipText(techSnippets[0], 180)}` : null,
        ].filter(Boolean);

        items.push({
          id: `chat:${src.provider.toLowerCase().replace(/\s+/g, '-')}:${basename(file.path, '.jsonl').slice(0, 32)}`,
          kind: 'chat',
          title,
          summary: summaryParts.join(' · ') || `${src.provider} session discussing ${title}`,
          url: null,
          at: lastAt,
          meta: { provider: src.provider },
        });
      }
    }
  }

  return { items: items.slice(0, maxItems), truncatedLines };
}

/* ───────────── Git Commits Harvester ───────────── */

async function harvestGitCommits(repoPaths: string[], cutoffIso: string, maxCommits = 16): Promise<EveningSignalItem[]> {
  const uniquePaths = [...new Set(repoPaths.map(p => resolve(p)))].filter(p => existsSync(join(p, '.git')));
  const results: EveningSignalItem[] = [];

  for (const repo of uniquePaths.slice(0, 10)) {
    try {
      const { stdout } = await execFileAsync(
        'git',
        ['-C', repo, 'log', `--since=${cutoffIso}`, '--no-merges', '--pretty=format:%h%x1f%aI%x1f%s', '-n', '12'],
        { timeout: 3000, maxBuffer: 256 * 1024 },
      );
      const repoName = basename(repo);
      for (const line of stdout.split('\n')) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        const [hash, at, subject] = trimmed.split('\x1f');
        if (!hash || !subject || !safePublicText(subject)) continue;
        results.push({
          id: `commit:${repoName}:${hash}`,
          kind: 'work',
          title: `[${repoName}] ${clipText(subject, 120)}`,
          summary: `Commit ${hash} in ${repoName}: ${clipText(subject, 200)}`,
          url: null,
          at: at && Number.isFinite(Date.parse(at)) ? at : cutoffIso,
          meta: { repo: repoName, hash, type: 'commit' },
        });
      }
    } catch {
      // Non-git dir, empty repo, or git timeout: skip cleanly.
    }
  }

  return results
    .sort((a, b) => (Date.parse(b.at) || 0) - (Date.parse(a.at) || 0))
    .slice(0, maxCommits);
}

/* ───────────── Spaced Repetition & Rubric Grading ───────────── */

const STOP_WORDS = new Set([
  'that', 'this', 'with', 'from', 'have', 'were', 'been', 'will', 'would', 'could', 'should',
  'what', 'when', 'where', 'which', 'their', 'there', 'about', 'into', 'over', 'under', 'also',
  'than', 'then', 'them', 'they', 'your', 'just', 'only', 'more', 'most', 'some', 'such', 'each',
  'dans', 'avec', 'pour', 'plus', 'sont', 'être', 'fait', 'comme', 'tout', 'tous', 'cette', 'mais',
  'sans', 'nous', 'vous', 'elle', 'elles', 'leur', 'leurs', 'dont', 'entre', 'après', 'avant',
]);

function significantTokens(text: string): Set<string> {
  const words = text
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .split(/[^a-z0-9_]+/)
    .filter(w => w.length >= 4 && !STOP_WORDS.has(w));
  return new Set(words);
}

/** Deterministic rubric evaluator: measures keyword/concept coverage against rubric points without requiring an LLM. */
export function evaluateAnswerAgainstRubric(
  answer: string,
  rubricPoints: string[],
  modelAnswer: string,
): { coverage: number; feedback: string } {
  const cleaned = answer.trim();
  if (!cleaned) {
    return {
      coverage: 0,
      feedback: 'No written answer yet. Compare with the rubric below and rate your recall honestly.',
    };
  }
  const answerTokens = significantTokens(cleaned);
  if (rubricPoints.length === 0) {
    const modelTokens = significantTokens(modelAnswer);
    let hits = 0;
    for (const tok of modelTokens) if (answerTokens.has(tok)) hits += 1;
    const pct = modelTokens.size > 0 ? Math.min(100, Math.round((hits / Math.min(modelTokens.size, 8)) * 100)) : 50;
    return {
      coverage: pct,
      feedback: pct >= 70
        ? 'Strong overlap with the reference explanation. Verify edge cases before marking Solid.'
        : 'Partial overlap with the reference answer. Check which mechanism details were missing.',
    };
  }

  let matchedCount = 0;
  const missedLabels: string[] = [];
  for (const point of rubricPoints) {
    const pointTokens = significantTokens(point);
    if (pointTokens.size === 0) {
      matchedCount += 1;
      continue;
    }
    let overlap = 0;
    for (const tok of pointTokens) if (answerTokens.has(tok)) overlap += 1;
    const threshold = pointTokens.size <= 2 ? 1 : Math.max(2, Math.ceil(pointTokens.size * 0.35));
    if (overlap >= threshold) {
      matchedCount += 1;
    } else {
      missedLabels.push(clipText(point, 72));
    }
  }

  const coverage = Math.round((matchedCount / rubricPoints.length) * 100);
  if (matchedCount === rubricPoints.length) {
    return {
      coverage,
      feedback: `Covered ${matchedCount}/${rubricPoints.length} rubric points. Double-check precision against the model answer.`,
    };
  }
  if (matchedCount === 0) {
    return {
      coverage,
      feedback: `Covered 0/${rubricPoints.length} rubric points. Review the key point: "${missedLabels[0]}".`,
    };
  }
  return {
    coverage,
    feedback: `Covered ${matchedCount}/${rubricPoints.length} rubric points. Check missed detail: "${missedLabels[0]}".`,
  };
}

/** Spaced-repetition scheduler for evening quiz mastery ratings. */
export function computeNextReviewSchedule(
  blockDate: string,
  rating: EveningMasteryRating,
  priorIntervalDays = 0,
  priorRepetitions = 0,
): { nextReviewDate: string; intervalDays: number; repetitions: number } {
  if (rating === 'missed') {
    return {
      nextReviewDate: addCalendarDays(blockDate, 1),
      intervalDays: 1,
      repetitions: 0,
    };
  }
  if (rating === 'shaky') {
    const repetitions = priorRepetitions + 1;
    const intervalDays = priorRepetitions <= 0 ? 1 : Math.min(4, Math.max(2, priorIntervalDays + 1));
    return {
      nextReviewDate: addCalendarDays(blockDate, intervalDays),
      intervalDays,
      repetitions,
    };
  }
  // Solid: graduate out of immediate carry-over with expanding intervals (7 -> 14 -> 30 days).
  const repetitions = priorRepetitions + 1;
  const intervalDays = repetitions <= 1 ? 7 : repetitions === 2 ? 14 : 30;
  return {
    nextReviewDate: addCalendarDays(blockDate, intervalDays),
    intervalDays,
    repetitions,
  };
}

/* ───────────── Deterministic Grounded 12-Question Generator ───────────── */

export interface DraftEveningQuestion {
  index: number;
  stage: EveningStageNumber;
  stageId: EveningStageId;
  estimatedMinutes: number;
  sourceKind: EveningSourceKind;
  sourceTitle: string;
  sourceUrl: string | null;
  prompt: string;
  hint: string;
  modelAnswer: string;
  rubricPoints: string[];
  carryoverFromDate: string | null;
  carryoverFromQuestionId: string | null;
  priorIntervalDays: number;
  priorRepetitions: number;
}

export type EveningLlmEnricher = (
  digest: EveningDigest,
  drafts: DraftEveningQuestion[],
) => Promise<Partial<Pick<DraftEveningQuestion, 'prompt' | 'hint' | 'modelAnswer' | 'rubricPoints'>>[] | null>;

function makeStage1Question(
  slotInStage: number,
  signal: EveningSignalItem | null,
  date: string,
): Omit<DraftEveningQuestion, 'index' | 'stage' | 'stageId' | 'estimatedMinutes' | 'carryoverFromDate' | 'carryoverFromQuestionId' | 'priorIntervalDays' | 'priorRepetitions'> {
  if (signal && signal.kind === 'youtube') {
    const channelNote = typeof signal.meta?.channel === 'string' && signal.meta.channel ? ` (${signal.meta.channel})` : '';
    const templates = [
      {
        prompt: `From the YouTube video "${signal.title}"${channelNote}, explain the core thesis or mechanism in 3 concise sentences without re-opening the video.`,
        hint: 'Name the problem it starts from, the key mechanism it introduces, and the main trade-off or boundary.',
        modelAnswer: `A crisp recall of "${signal.title}" should state: (1) the motivating problem or bottleneck, (2) the core concept/mechanism demonstrated, and (3) one concrete limitation or condition where it applies.`,
        rubricPoints: [
          'Identifies the motivating problem addressed by the video',
          'Explains the core mechanism or idea in your own words',
          'States at least one constraint, trade-off, or failure boundary',
        ],
      },
      {
        prompt: `What was the most non-obvious detail or surprising step in "${signal.title}"${channelNote}, and why does it matter in practice?`,
        hint: 'Focus on the step that would break if you implemented a naive version from memory.',
        modelAnswer: `Recall the subtle implementation or conceptual detail from "${signal.title}", why a naive approach misses it, and what measurable effect it changes (accuracy, latency, cost, or simplicity).`,
        rubricPoints: [
          'Names a specific non-obvious detail rather than a generic headline',
          'Explains what goes wrong with a naive alternative',
          'Connects the detail to a concrete practical impact',
        ],
      },
      {
        prompt: `If you had 60 seconds to teach a peer the main takeaway of "${signal.title}"${channelNote}, what concrete example would you use?`,
        hint: 'Anchor your explanation in one concrete input -> transformation -> output example.',
        modelAnswer: `Walk through one minimal example illustrating "${signal.title}": input state, the key operation introduced in the video, and the resulting output or invariant.`,
        rubricPoints: [
          'Gives a concrete minimal example (input -> step -> output)',
          'Avoids jargon without defining what the mechanism does',
          'Highlights the main takeaway cleanly',
        ],
      },
    ];
    const picked = templates[slotInStage % templates.length];
    return {
      sourceKind: 'youtube',
      sourceTitle: signal.title,
      sourceUrl: signal.url,
      ...picked,
    };
  }

  if (signal && signal.kind === 'reading') {
    const summaryHint = signal.summary ? ` Context: ${clipText(signal.summary, 140)}` : '';
    const templates = [
      {
        prompt: `From today's reading "${signal.title}", state the central claim or principle and one piece of evidence or mechanism backing it up.`,
        hint: `Recall the structure of "${signal.title}" before checking notes.${summaryHint}`,
        modelAnswer: `Summarize the core claim of "${signal.title}", the supporting mechanism or data point (${clipText(signal.summary || signal.title, 160)}), and the scope where that claim holds.`,
        rubricPoints: [
          'States the central claim accurately without vague hand-waving',
          'Cites a concrete mechanism, example, or evidence from the reading',
          'Notes the boundary or condition under which the claim applies',
        ],
      },
      {
        prompt: `Recall two key terms, invariants, or architectural choices from "${signal.title}" and explain how they depend on each other.`,
        hint: 'Think about cause and effect between the concepts introduced in this page.',
        modelAnswer: `Define both concepts from "${signal.title}" precisely and explain the directional relationship (what breaks if one is changed without adjusting the other).`,
        rubricPoints: [
          'Defines two specific concepts/choices from the reading',
          'Explains the causal or structural link between them',
          'Identifies what breaks when that link is violated',
        ],
      },
    ];
    const picked = templates[slotInStage % templates.length];
    return {
      sourceKind: 'reading',
      sourceTitle: signal.title,
      sourceUrl: signal.url,
      ...picked,
    };
  }

  if (signal) {
    return {
      sourceKind: signal.kind,
      sourceTitle: signal.title,
      sourceUrl: signal.url,
      prompt: `Active recall on "${signal.title}": explain the core concept or problem state from memory before checking any notes.`,
      hint: `Focus on the first-principles definition and why it surfaced today (${clipText(signal.summary, 110)}).`,
      modelAnswer: `State the core problem or concept behind "${signal.title}", its key inputs/outputs, and why it mattered in today's context (${clipText(signal.summary, 160)}).`,
      rubricPoints: [
        'States the problem or concept clearly from memory',
        'Includes concrete inputs, outputs, or mechanics',
        'Explains why it mattered in today’s session',
      ],
    };
  }

  const fallbacks = [
    {
      prompt: `Foundation Recall (${date}): pick the single most important concept you encountered today and explain it from first principles in 3 sentences.`,
      hint: 'Start with the problem it solves, then the core mechanism, then one failure case.',
      modelAnswer: 'A strong first-principles recall defines the bottleneck, explains the mechanism without buzzwords, and identifies where the abstraction leaks or fails.',
      rubricPoints: [
        'Names a specific concept or mechanism from today',
        'Explains how it works at a mechanistic level',
        'Identifies one concrete boundary or failure case',
      ],
    },
    {
      prompt: `Mental Model Check (${date}): what assumption did you rely on today that you have not yet verified with a direct test or measurement?`,
      hint: 'Think of performance, concurrency, data format, or API behavior you assumed without checking.',
      modelAnswer: 'Name one unverified assumption, state the risk if it is false, and define the smallest 5-minute experiment or assertion that would verify it.',
      rubricPoints: [
        'Identifies a concrete assumption rather than a vague worry',
        'States what fails if the assumption is wrong',
        'Proposes a minimal verification check or measurement',
      ],
    },
    {
      prompt: `Vocabulary & Precision (${date}): choose one technical term you used today and contrast it sharply with its closest confusing neighbor.`,
      hint: 'Good contrasts clarify boundaries (e.g., latency vs throughput, authn vs authz, cache invalidation vs TTL).',
      modelAnswer: 'Define both terms distinctly, give one scenario where confusing them causes a bug, and state the rule of thumb for telling them apart.',
      rubricPoints: [
        'Defines both terms accurately',
        'Gives a concrete scenario where the distinction changes behavior',
        'States a crisp decision rule',
      ],
    },
  ];
  const fb = fallbacks[slotInStage % fallbacks.length];
  return {
    sourceKind: 'reading',
    sourceTitle: `Daily Foundations (${date})`,
    sourceUrl: null,
    ...fb,
  };
}

function makeStage2Question(
  slotInStage: number,
  signal: EveningSignalItem | null,
  date: string,
): Omit<DraftEveningQuestion, 'index' | 'stage' | 'stageId' | 'estimatedMinutes' | 'carryoverFromDate' | 'carryoverFromQuestionId' | 'priorIntervalDays' | 'priorRepetitions'> {
  if (signal && signal.kind === 'chat') {
    const provider = typeof signal.meta?.provider === 'string' ? signal.meta.provider : 'Agent session';
    const templates = [
      {
        prompt: `In today's ${provider} thread ("${signal.title}"), trace the exact technical mechanism or root cause you worked through. What invariant had to hold for the fix or design to work?`,
        hint: `Walk step by step from trigger -> intermediate state -> root cause. Context: ${clipText(signal.summary, 130)}`,
        modelAnswer: `A complete debug explanation for "${signal.title}" traces the failure trigger, pinpoints the root cause (not just the symptom), states the invariant enforced by the solution, and explains how to verify it doesn't regress.`,
        rubricPoints: [
          'Distinguishes root cause from surface symptom',
          'Traces the exact data flow or execution order',
          'States the invariant that must hold after the fix',
          'Specifies a concrete regression test or verification check',
        ],
      },
      {
        prompt: `Looking back at "${signal.title}" (${provider}), what edge case or failure mode could still break the approach if inputs are malformed, huge, concurrent, or offline?`,
        hint: 'Stress-test boundaries: empty input, oversized payload, lock contention, or network timeout.',
        modelAnswer: `Identify at least two realistic edge cases for "${signal.title}" (such as oversized input, race conditions, permission failure, or offline timeout) and describe the exact defensive guard required for each.`,
        rubricPoints: [
          'Names at least two concrete edge cases or failure modes',
          'Explains the failure impact without guards',
          'Describes the defensive handling or fallback behavior',
        ],
      },
    ];
    const picked = templates[slotInStage % templates.length];
    return {
      sourceKind: 'chat',
      sourceTitle: signal.title,
      sourceUrl: signal.url,
      ...picked,
    };
  }

  if (signal && signal.kind === 'work') {
    const isCommit = signal.meta?.type === 'commit';
    const templates = [
      {
        prompt: isCommit
          ? `For today's commit "${signal.title}", explain why this change was necessary, what invariant it protects, and what breaks if the commit is reverted.`
          : `For today's work item "${signal.title}", walk through the core technical constraint and the exact acceptance check that proves it is done.`,
        hint: `Think about the before/after behavior and the smallest failing test that reproduces the problem. (${clipText(signal.summary, 120)})`,
        modelAnswer: `Explain the concrete defect or gap addressed by "${signal.title}", the mechanism of the implementation, what user or system failure occurs without it, and the verification check that proves it works.`,
        rubricPoints: [
          'Explains the concrete before-state problem or constraint',
          'Describes the mechanism of the change accurately',
          'States what regresses if the change is removed or misconfigured',
          'Defines a verifiable proof or test condition',
        ],
      },
      {
        prompt: `Debug Drill on "${signal.title}": if this component silently degraded in production tomorrow, what is the first symptom you would see and what 2 commands or logs would isolate the cause fastest?`,
        hint: 'Focus on observability, state transitions, and isolating input vs logic vs storage.',
        modelAnswer: `Identify the observable failure signal for "${signal.title}", list two targeted diagnostic checks (e.g., DB row state, HTTP status/payload, or isolated unit repro), and explain how each check narrows the hypothesis space.`,
        rubricPoints: [
          'Names the most likely observable symptom',
          'Lists two fast, high-signal diagnostic checks',
          'Explains how each check rules hypotheses in or out',
        ],
      },
    ];
    const picked = templates[slotInStage % templates.length];
    return {
      sourceKind: 'work',
      sourceTitle: signal.title,
      sourceUrl: signal.url,
      ...picked,
    };
  }

  if (signal) {
    return {
      sourceKind: signal.kind,
      sourceTitle: signal.title,
      sourceUrl: signal.url,
      prompt: `Technical Deep Dive on "${signal.title}": trace how it works under the hood and name one concrete failure mode when scaling or integrating it.`,
      hint: `Go one layer deeper than the API surface (${clipText(signal.summary, 120)}).`,
      modelAnswer: `Trace the underlying execution or data model behind "${signal.title}", name a realistic failure mode under load or edge inputs, and specify how to detect and mitigate it.`,
      rubricPoints: [
        'Explains the underlying mechanism beyond surface usage',
        'Identifies a realistic failure mode or bottleneck',
        'Proposes a concrete mitigation or guard',
      ],
    };
  }

  const fallbacks = [
    {
      prompt: `Debug Discipline (${date}): describe the trickiest bug or friction you encountered recently — what was your first wrong hypothesis and what evidence disproved it?`,
      hint: 'Separating hypothesis from observation is the core debugging skill.',
      modelAnswer: 'State the symptom, the initial hypothesis, the concrete evidence that falsified it, and the actual root cause.',
      rubricPoints: [
        'States the symptom and initial hypothesis clearly',
        'Names the specific evidence that disproved the first guess',
        'Identifies the true root cause and prevention step',
      ],
    },
    {
      prompt: `Data & State Safety (${date}): pick a persistence boundary you work with (SQLite, files, or cache) and explain how you prevent partial writes or stale reads.`,
      hint: 'Consider atomic transactions, temp-file copy/rename, WAL mode, and cache invalidation.',
      modelAnswer: 'Describe transactional atomicity or temp-copy-and-rename patterns, how concurrent readers stay safe, and how errors roll back cleanly.',
      rubricPoints: [
        'Identifies a real persistence or concurrency hazard',
        'Explains an atomic or lock-safe mitigation mechanism',
        'Addresses cleanup on error paths',
      ],
    },
  ];
  const fb = fallbacks[slotInStage % fallbacks.length];
  return {
    sourceKind: 'work',
    sourceTitle: `Technical & Debug Check (${date})`,
    sourceUrl: null,
    ...fb,
  };
}

function makeStage3Question(
  slotInStage: number,
  carryover: EveningReviewCarryover | null,
  primary: EveningSignalItem | null,
  secondary: EveningSignalItem | null,
  date: string,
): Omit<DraftEveningQuestion, 'index' | 'stage' | 'stageId' | 'estimatedMinutes'> {
  if (carryover) {
    const label = carryover.lastRating === 'missed' ? 'Missed' : 'Shaky';
    return {
      sourceKind: 'review',
      sourceTitle: `Spaced Review (${carryover.priorDate} · ${label}): ${carryover.sourceTitle}`,
      sourceUrl: carryover.sourceUrl,
      prompt: `[Spaced Review from ${carryover.priorDate}] ${carryover.prompt}`,
      hint: carryover.hint || 'Try recalling the full mechanism cleanly before peeking at the rubric.',
      modelAnswer: carryover.modelAnswer,
      rubricPoints: carryover.rubricPoints.length > 0
        ? carryover.rubricPoints
        : ['Recalls the core mechanism accurately', 'Addresses the gap that made this shaky/missed previously'],
      carryoverFromDate: carryover.priorDate,
      carryoverFromQuestionId: carryover.priorQuestionId,
      priorIntervalDays: carryover.intervalDays,
      priorRepetitions: carryover.repetitions,
    };
  }

  if (primary && secondary && primary.id !== secondary.id) {
    return {
      sourceKind: primary.kind,
      sourceTitle: `${clipText(primary.title, 56)} ↔ ${clipText(secondary.title, 56)}`,
      sourceUrl: primary.url ?? secondary.url,
      prompt: `Synthesis: how does the key idea in "${primary.title}" connect to, reinforce, or contradict what you saw in "${secondary.title}"?`,
      hint: 'Compare their underlying trade-offs (latency vs accuracy, simplicity vs control, local-first vs cloud).',
      modelAnswer: `Bridge "${primary.title}" and "${secondary.title}" by naming one shared principle or tension, explaining where each shines, and stating a concrete rule for deciding when to apply one over the other.`,
      rubricPoints: [
        'Accurately summarizes the core mechanism of both sources',
        'Identifies a non-trivial shared principle or direct tension',
        'Derives a concrete decision rule combining both insights',
      ],
      carryoverFromDate: null,
      carryoverFromQuestionId: null,
      priorIntervalDays: 0,
      priorRepetitions: 0,
    };
  }

  if (primary) {
    return {
      sourceKind: primary.kind,
      sourceTitle: primary.title,
      sourceUrl: primary.url,
      prompt: `Cross-Domain Synthesis on "${primary.title}": where else in software or ML systems does this same pattern appear, and what changes when you port it?`,
      hint: 'Look for the structural pattern (queuing, caching, retrieval, evaluation, or isolation) independent of syntax.',
      modelAnswer: `Abstract the core pattern from "${primary.title}", map it to a second domain or system you know, and highlight one assumption that holds in the original context but changes in the second.`,
      rubricPoints: [
        'Abstracts the underlying structural pattern cleanly',
        'Maps it to a second concrete system or domain',
        'Identifies one assumption that changes across contexts',
      ],
      carryoverFromDate: null,
      carryoverFromQuestionId: null,
      priorIntervalDays: 0,
      priorRepetitions: 0,
    };
  }

  const fallbacks = [
    {
      prompt: `Synthesis (${date}): compare two approaches you use often (e.g., deterministic rules vs LLM calls, or SQLite vs in-memory state). Where should the boundary sit?`,
      hint: 'Evaluate reliability, latency, debuggability, and offline fallback.',
      modelAnswer: 'Define the exact boundary: keep invariants, persistence, and fallbacks deterministic; reserve probabilistic models for bounded enrichment with schema validation.',
      rubricPoints: [
        'Contrasts reliability and failure modes of both approaches',
        'Places a crisp architectural boundary between them',
        'Specifies a fallback path when the higher-variance layer fails',
      ],
    },
    {
      prompt: `Pattern Compression (${date}): what single recurring principle connects three things you learned or built this week?`,
      hint: 'Aim for a concrete engineering rule you can actually test, not a slogan.',
      modelAnswer: 'State one concrete unifying principle, cite two or three specific instances from recent work/readings, and note when that principle should NOT be applied.',
      rubricPoints: [
        'States a concrete, testable engineering principle',
        'Anchors it in at least two real recent examples',
        'Names an explicit counterexample or limit',
      ],
    },
  ];
  const fb = fallbacks[slotInStage % fallbacks.length];
  return {
    sourceKind: 'reading',
    sourceTitle: `Synthesis & Connections (${date})`,
    sourceUrl: null,
    ...fb,
    carryoverFromDate: null,
    carryoverFromQuestionId: null,
    priorIntervalDays: 0,
    priorRepetitions: 0,
  };
}

function makeStage4Question(
  slotInStage: number,
  workSignal: EveningSignalItem | null,
  learningSignal: EveningSignalItem | null,
  date: string,
): Omit<DraftEveningQuestion, 'index' | 'stage' | 'stageId' | 'estimatedMinutes' | 'carryoverFromDate' | 'carryoverFromQuestionId' | 'priorIntervalDays' | 'priorRepetitions'> {
  if (workSignal && learningSignal && workSignal.id !== learningSignal.id) {
    return {
      sourceKind: 'work',
      sourceTitle: workSignal.title,
      sourceUrl: workSignal.url ?? learningSignal.url,
      prompt: `Project Transfer: how could you apply one concrete idea from "${learningSignal.title}" directly to "${workSignal.title}" tomorrow? Define the smallest shippable experiment and its success metric.`,
      hint: 'Keep scope to under 1 day: exact file/component touched, measurable metric, and rollback condition.',
      modelAnswer: `Propose a concrete 1-day change to "${workSignal.title}" inspired by "${learningSignal.title}": specify the exact architectural change, one objective success metric (latency, reliability, test pass rate, or user clarity), and a clean fallback if it underperforms.`,
      rubricPoints: [
        'Connects a concrete technique from today’s learning to the active project',
        'Scopes a realistic, bounded implementation step',
        'Defines a measurable success criterion or evaluation check',
        'Identifies a risk or rollback boundary',
      ],
    };
  }

  if (workSignal) {
    const prompts = [
      {
        prompt: `Architecture & Launch Transfer on "${workSignal.title}": if you had to make this 10x more reliable for real daily usage tomorrow, what single architectural change and automated test would you add first?`,
        hint: 'Focus on the highest-leverage failure point (data integrity, offline fallback, auth/privacy boundary, or UX clarity).',
        modelAnswer: `Pinpoint the top fragility in "${workSignal.title}", propose one focused structural hardening change, and specify the exact automated test assertion that locks in the behavior permanently.`,
        rubricPoints: [
          'Identifies the single highest-impact fragility accurately',
          'Proposes a concrete, minimal architectural improvement',
          'Specifies a deterministic automated test to prevent regression',
        ],
      },
      {
        prompt: `Scope & Trade-off Decision on "${workSignal.title}": what should you deliberately cut or simplify so the core workflow stays rock-solid, and what is your proof check before shipping?`,
        hint: 'Name one complexity trap to avoid and one real-target proof check.',
        modelAnswer: `Separate must-have reliability invariants from nice-to-have complexity in "${workSignal.title}", explain what stays simple, and state the real end-to-end verification step.`,
        rubricPoints: [
          'Identifies a specific complexity trap to cut or defer',
          'Preserves core invariants and user reliability',
          'Defines an end-to-end verification check on the real target',
        ],
      },
    ];
    const picked = prompts[slotInStage % prompts.length];
    return {
      sourceKind: workSignal.kind,
      sourceTitle: workSignal.title,
      sourceUrl: workSignal.url,
      ...picked,
    };
  }

  const fallbacks = [
    {
      prompt: `Project Transfer (${date}): pick your top active project right now — design a 1-day evaluation or automated regression check that catches its nastiest failure mode before launch.`,
      hint: 'Name the failure mode, the exact test fixture, and the pass/fail assertion.',
      modelAnswer: 'Identify the highest-risk user-facing failure mode in your active project, specify a deterministic synthetic fixture that reproduces it, and write down the exact pass/fail criteria.',
      rubricPoints: [
        'Names a concrete, high-impact failure mode in an active project',
        'Specifies a reproducible test fixture or benchmark',
        'Defines clear pass/fail criteria',
      ],
    },
    {
      prompt: `Tomorrow's First Move (${date}): based on everything you learned and worked through today, what single architectural decision will save the most time tomorrow?`,
      hint: 'Be concrete: name the component, the two options, why your choice wins, and what would change your mind.',
      modelAnswer: 'Frame one concrete decision with two real alternatives, state the recommended choice with its key trade-off, and identify the trigger condition that would warrant revisiting it.',
      rubricPoints: [
        'Frames a concrete decision with real alternatives',
        'Justifies the recommendation using clear trade-offs',
        'Names a falsifiable condition to revisit the choice',
      ],
    },
  ];
  const fb = fallbacks[slotInStage % fallbacks.length];
  return {
    sourceKind: 'work',
    sourceTitle: `Active Project Transfer (${date})`,
    sourceUrl: null,
    ...fb,
  };
}

/** Builds a strictly structured 30-minute, 12-question, 4-stage draft block from the harvested digest. */
export function buildDeterministicEveningQuestions(digest: EveningDigest): DraftEveningQuestion[] {
  const drafts: DraftEveningQuestion[] = [];
  const usedIds = new Set<string>();

  const pickNext = (pools: EveningSignalItem[][]): EveningSignalItem | null => {
    for (const pool of pools) {
      const fresh = pool.find(item => !usedIds.has(item.id));
      if (fresh) {
        usedIds.add(fresh.id);
        return fresh;
      }
    }
    // Second pass: allow reusing a real signal (with a different question template) before falling back to generic.
    for (const pool of pools) {
      if (pool.length > 0) return pool[drafts.length % pool.length];
    }
    return null;
  };

  let qIndex = 0;

  // Stage 1: Recall & Foundations (6 min, 3 Qs) — YouTube + Readings
  const s1 = EVENING_STAGES[0];
  for (let i = 0; i < s1.questionCount; i++) {
    const preferYoutubeFirst = i % 2 === 0;
    const signal = pickNext(
      preferYoutubeFirst
        ? [digest.youtube, digest.readings, digest.chats, digest.work]
        : [digest.readings, digest.youtube, digest.chats, digest.work],
    );
    const built = makeStage1Question(i, signal, digest.date);
    drafts.push({
      index: qIndex++,
      stage: s1.stage,
      stageId: s1.id,
      estimatedMinutes: s1.questionMinutes[i],
      ...built,
      carryoverFromDate: null,
      carryoverFromQuestionId: null,
      priorIntervalDays: 0,
      priorRepetitions: 0,
    });
  }

  // Stage 2: Deep Technical & Debug Check (10 min, 4 Qs) — Agent Chats + Work/Commits
  const s2 = EVENING_STAGES[1];
  for (let i = 0; i < s2.questionCount; i++) {
    const preferChatFirst = i % 2 === 0;
    const signal = pickNext(
      preferChatFirst
        ? [digest.chats, digest.work, digest.readings, digest.youtube]
        : [digest.work, digest.chats, digest.readings, digest.youtube],
    );
    const built = makeStage2Question(i, signal, digest.date);
    drafts.push({
      index: qIndex++,
      stage: s2.stage,
      stageId: s2.id,
      estimatedMinutes: s2.questionMinutes[i],
      ...built,
      carryoverFromDate: null,
      carryoverFromQuestionId: null,
      priorIntervalDays: 0,
      priorRepetitions: 0,
    });
  }

  // Stage 3: Synthesis & Connections (8 min, 3 Qs) — Spaced Review carry-overs + Readings/YouTube cross-links
  const s3 = EVENING_STAGES[2];
  const reviewQueue = [...digest.reviewsDue];
  const allTodaySignals = [...digest.readings, ...digest.youtube, ...digest.chats, ...digest.work];
  for (let i = 0; i < s3.questionCount; i++) {
    const carryover = reviewQueue.shift() ?? null;
    let primary: EveningSignalItem | null = null;
    let secondary: EveningSignalItem | null = null;
    if (!carryover) {
      primary = pickNext([digest.readings, digest.youtube, digest.chats, digest.work]);
      secondary = allTodaySignals.find(item => item.id !== primary?.id && item.kind !== primary?.kind)
        ?? allTodaySignals.find(item => item.id !== primary?.id)
        ?? null;
    }
    const built = makeStage3Question(i, carryover, primary, secondary, digest.date);
    drafts.push({
      index: qIndex++,
      stage: s3.stage,
      stageId: s3.id,
      estimatedMinutes: s3.questionMinutes[i],
      ...built,
    });
  }

  // Stage 4: Transfer to Your Projects (6 min, 2 Qs) — Work + Agent Chats + today's learning
  const s4 = EVENING_STAGES[3];
  for (let i = 0; i < s4.questionCount; i++) {
    const workSignal = pickNext([digest.work, digest.chats, digest.readings, digest.youtube]);
    const learningSignal = (i === 0 ? digest.youtube[0] ?? digest.readings[0] : digest.readings[0] ?? digest.youtube[0]) ?? null;
    const built = makeStage4Question(i, workSignal, learningSignal, digest.date);
    drafts.push({
      index: qIndex++,
      stage: s4.stage,
      stageId: s4.id,
      estimatedMinutes: s4.questionMinutes[i],
      ...built,
      carryoverFromDate: null,
      carryoverFromQuestionId: null,
      priorIntervalDays: 0,
      priorRepetitions: 0,
    });
  }

  return drafts;
}

/* ───────────── SQLite Persistence & Core Engine ───────────── */

interface BlockRow {
  id: string;
  date: string;
  status: EveningBlockStatus;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
  generator_mode: EveningGeneratorMode;
  digest_json: string;
}

interface QuestionRow {
  id: string;
  block_id: string;
  block_date: string;
  q_index: number;
  stage: number;
  stage_id: EveningStageId;
  estimated_minutes: number;
  source_kind: EveningSourceKind;
  source_title: string;
  source_url: string | null;
  prompt: string;
  hint: string;
  model_answer: string;
  rubric_json: string;
  revealed: number;
  user_answer: string | null;
  rating: EveningMasteryRating | null;
  auto_feedback: string | null;
  rubric_coverage: number | null;
  answered_at: string | null;
  next_review_date: string | null;
  review_interval_days: number;
  review_repetitions: number;
  carryover_from_date: string | null;
  carryover_from_question_id: string | null;
}

export interface EveningBlockEngineOptions {
  now?: () => number;
  timeZone?: string;
  scheduledTime?: string;
  tenantMode?: boolean;
  home?: string;
  /** Optional explicit Chromium History files (for tests). */
  historyFiles?: BrowserHistoryLocation[];
  /** Optional explicit Claude/Codex transcript roots (for tests). */
  claudeRoots?: string[];
  codexRoots?: string[];
  /** Optional explicit git repository paths (for tests). */
  gitRepos?: string[];
  /** Optional fetch override for YouTube oEmbed lookups. */
  fetchImpl?: typeof fetch;
  /** Disable remote oEmbed lookups (default true under tests or offline). */
  enrichOembed?: boolean;
  /** Optional LLM enricher callback; failures gracefully fall back to deterministic generation. */
  llmEnricher?: EveningLlmEnricher;
}

export class EveningBlockEngine {
  readonly youtubeLog: YoutubeLogStore;
  private readonly db: DatabaseSync;
  private readonly now: () => number;
  private readonly scheduledTime: string;
  private readonly timeZone: string;
  private readonly tenantMode: boolean;
  private readonly home: string;
  private generatingByDate = new Map<string, Promise<EveningBlockView>>();

  constructor(
    private readonly service: Pick<BoardService, 'store' | 'runtime'> & Partial<BoardService>,
    private readonly options: EveningBlockEngineOptions = {},
  ) {
    this.db = service.store.db;
    this.now = options.now ?? (() => Date.now());
    this.timeZone = options.timeZone ?? service.runtime.config.timezone ?? boardTimezone();
    this.scheduledTime = TIME_RE.test(options.scheduledTime ?? '')
      ? options.scheduledTime!
      : EVENING_BLOCK_DEFAULT_TIME;
    this.tenantMode = options.tenantMode ?? Boolean(service.runtime.tenant);
    this.home = options.home ?? service.runtime.home;
    this.youtubeLog = new YoutubeLogStore(this.db, this.now);
    this.initSchema();
  }

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS evening_blocks (
        id TEXT PRIMARY KEY,
        date TEXT NOT NULL UNIQUE,
        status TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        completed_at TEXT,
        generator_mode TEXT NOT NULL,
        digest_json TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS evening_block_questions (
        id TEXT PRIMARY KEY,
        block_id TEXT NOT NULL REFERENCES evening_blocks(id) ON DELETE CASCADE,
        block_date TEXT NOT NULL,
        q_index INTEGER NOT NULL,
        stage INTEGER NOT NULL,
        stage_id TEXT NOT NULL,
        estimated_minutes INTEGER NOT NULL,
        source_kind TEXT NOT NULL,
        source_title TEXT NOT NULL,
        source_url TEXT,
        prompt TEXT NOT NULL,
        hint TEXT NOT NULL,
        model_answer TEXT NOT NULL,
        rubric_json TEXT NOT NULL,
        revealed INTEGER NOT NULL DEFAULT 0,
        user_answer TEXT,
        rating TEXT,
        auto_feedback TEXT,
        rubric_coverage INTEGER,
        answered_at TEXT,
        next_review_date TEXT,
        review_interval_days INTEGER NOT NULL DEFAULT 0,
        review_repetitions INTEGER NOT NULL DEFAULT 0,
        carryover_from_date TEXT,
        carryover_from_question_id TEXT
      );
      CREATE INDEX IF NOT EXISTS evening_block_questions_block ON evening_block_questions(block_id, q_index);
      CREATE INDEX IF NOT EXISTS evening_block_questions_review ON evening_block_questions(next_review_date, rating);
      CREATE INDEX IF NOT EXISTS evening_block_questions_carryover ON evening_block_questions(carryover_from_question_id);
    `);
  }

  todayDate(): string {
    return localDateString(this.now(), this.timeZone);
  }

  getScheduledTime(): string {
    return this.scheduledTime;
  }

  getTimeZone(): string {
    return this.timeZone;
  }

  /** Returns unresolved `shaky`/`missed` questions due on or before `targetDate` for spaced repetition. */
  getDueCarryovers(targetDate: string, limit = 6): EveningReviewCarryover[] {
    const rows = this.db.prepare(`
      SELECT q.*
      FROM evening_block_questions q
      WHERE q.rating IN ('shaky', 'missed')
        AND q.next_review_date IS NOT NULL
        AND q.next_review_date <= ?
        AND q.block_date < ?
        AND NOT EXISTS (
          SELECT 1 FROM evening_block_questions newer
          WHERE newer.carryover_from_question_id = q.id
            AND newer.block_date <= ?
            AND (newer.rating = 'solid' OR newer.block_date > q.block_date)
        )
      ORDER BY CASE WHEN q.rating = 'missed' THEN 0 ELSE 1 END, q.next_review_date ASC, q.block_date DESC
      LIMIT ?
    `).all(targetDate, targetDate, targetDate, Math.max(1, Math.min(limit, 20))) as unknown as QuestionRow[];

    return rows.map(row => {
      let rubricPoints: string[] = [];
      try {
        const parsed = JSON.parse(row.rubric_json);
        if (Array.isArray(parsed)) rubricPoints = parsed.filter((x): x is string => typeof x === 'string');
      } catch {
        rubricPoints = [];
      }
      return {
        priorQuestionId: row.id,
        priorDate: row.block_date,
        prompt: row.prompt.replace(/^\[Spaced Review from [^\]]+\]\s*/i, ''),
        hint: row.hint,
        sourceKind: row.source_kind,
        sourceTitle: row.source_title.replace(/^Spaced Review \([^)]+\):\s*/i, ''),
        sourceUrl: row.source_url,
        lastRating: row.rating === 'missed' ? 'missed' : 'shaky',
        modelAnswer: row.model_answer,
        rubricPoints,
        dueDate: row.next_review_date ?? targetDate,
        intervalDays: row.review_interval_days,
        repetitions: row.review_repetitions,
      };
    });
  }

  /** Harvests all 4 signals over the last 24h (strictly tenant-isolated when `tenantMode` is true). */
  async harvestDailyDigest(targetDate?: string): Promise<EveningDigest> {
    const nowMs = this.now();
    const date = targetDate ? validDateOrThrow(targetDate) : this.todayDate();
    const windowHours = 24;
    const cutoffMs = nowMs - windowHours * 3_600_000;
    const cutoffIso = new Date(cutoffMs).toISOString();
    const notices: string[] = [];

    // 1. YouTube Watched (browser History temp copy if !tenantMode + manual evening_youtube_log)
    const ytHarvest = await harvestYoutubeWatches(this.youtubeLog, {
      home: this.home,
      nowMs,
      windowHours,
      tenantMode: this.tenantMode,
      historyFiles: this.options.historyFiles,
      fetchImpl: this.options.fetchImpl,
      enrichOembed: this.options.enrichOembed ?? !underNodeTest(),
      maxItems: 20,
    });
    notices.push(...ytHarvest.notices);
    const youtube: EveningSignalItem[] = ytHarvest.items.map(item => ({
      id: `youtube:${item.videoId}`,
      kind: 'youtube',
      title: item.title,
      summary: item.channel ? `YouTube video by ${item.channel}` : `YouTube video watched via ${item.source}`,
      url: item.url,
      at: item.watchedAt,
      meta: { videoId: item.videoId, channel: item.channel, source: item.source, browser: item.browser },
    }));

    // 2. Agent Conversations (Board DB Reader batches + threads/events + local Claude/Codex JSONL if !tenantMode)
    const chats: EveningSignalItem[] = [];
    const seenChatIds = new Set<string>();

    // Board DB: Reader observations (24h)
    try {
      const readerRows = this.db.prepare(`
        SELECT id, payload FROM personal_reader_batches
        WHERE json_extract(payload, '$.observedAt') >= ?
        ORDER BY json_extract(payload, '$.observedAt') DESC
        LIMIT 30
      `).all(cutoffIso) as { id: string; payload: string }[];
      for (const row of readerRows) {
        try {
          const parsed = JSON.parse(row.payload) as { observedAt?: string; observations?: Array<{ id?: string; text?: string; nature?: string; scope?: string }> };
          const obsList = Array.isArray(parsed.observations) ? parsed.observations : [];
          if (!readerBatchVisible(row.id, JSON.stringify(obsList))) continue;
          for (const obs of obsList.slice(0, 4)) {
            if (typeof obs?.text !== 'string' || !safePublicText(obs.text)) continue;
            const id = `reader:${row.id}:${obs.id ?? chats.length}`;
            if (seenChatIds.has(id)) continue;
            seenChatIds.add(id);
            chats.push({
              id,
              kind: 'chat',
              title: clipText(obs.text, 100),
              summary: clipText(obs.text, 240),
              url: null,
              at: parsed.observedAt ?? cutoffIso,
              meta: { provider: 'Reader', nature: obs.nature ?? null },
            });
          }
        } catch {
          // Skip malformed reader payload.
        }
      }
    } catch {
      // personal_reader_batches table may not exist in minimal stores.
    }

    // Board DB: Threads & recent events (24h)
    try {
      const threadRows = this.db.prepare(`
        SELECT t.id, t.title, t.updated_at,
          (SELECT e.text FROM events e WHERE e.thread_id = t.id ORDER BY e.created_at DESC LIMIT 1) AS last_text
        FROM threads t
        WHERE t.updated_at >= ?
        ORDER BY t.updated_at DESC
        LIMIT 12
      `).all(cutoffIso) as { id: string; title: string; updated_at: string; last_text: string | null }[];
      for (const row of threadRows) {
        if (!safePublicText(row.title)) continue;
        const id = `thread:${row.id}`;
        if (seenChatIds.has(id)) continue;
        seenChatIds.add(id);
        chats.push({
          id,
          kind: 'chat',
          title: clipText(row.title, 110),
          summary: row.last_text && safePublicText(row.last_text) ? clipText(row.last_text, 220) : `Board conversation thread updated today.`,
          url: null,
          at: row.updated_at,
          meta: { provider: 'Board Thread' },
        });
      }
    } catch {
      // threads table absent in minimal stores.
    }

    // Host JSONL transcripts (STRICTLY skipped in tenant mode!)
    if (!this.tenantMode) {
      const claudeRoots = this.options.claudeRoots ?? [join(this.home, '.claude', 'projects')];
      const codexRoots = this.options.codexRoots ?? [join(this.home, '.codex', 'sessions')];
      const localChats = harvestLocalTranscriptSignals({ claudeRoots, codexRoots, cutoffMs, maxItems: 12 });
      if (localChats.truncatedLines > 0) {
        notices.push(`Safely skipped ${localChats.truncatedLines} oversized transcript line(s) (>32k chars).`);
      }
      for (const item of localChats.items) {
        if (!seenChatIds.has(item.id)) {
          seenChatIds.add(item.id);
          chats.push(item);
        }
      }
    }

    // 3. Work & Commits (Board DB tasks/logs + local git commits if !tenantMode)
    const work: EveningSignalItem[] = [];
    const seenWorkIds = new Set<string>();

    try {
      const taskRows = this.db.prepare(`
        SELECT t.id, t.title, t.body, t.status, t.updated_at, d.done_at, COALESCE(d.private, 0) AS is_private
        FROM local_tasks t
        LEFT JOIN local_task_details d ON d.task_id = t.id
        LEFT JOIN local_task_deletions del ON del.task_id = t.id
        WHERE del.task_id IS NULL
          AND COALESCE(d.private, 0) = 0
          AND t.updated_at >= ?
        ORDER BY t.updated_at DESC
        LIMIT 16
      `).all(cutoffIso) as { id: string; title: string; body: string; status: string; updated_at: string; done_at: string | null }[];
      for (const row of taskRows) {
        if (!safePublicText(row.title)) continue;
        const id = `task:${row.id}`;
        seenWorkIds.add(id);
        work.push({
          id,
          kind: 'work',
          title: clipText(row.title, 120),
          summary: row.body && safePublicText(row.body)
            ? `${row.status}: ${clipText(row.body, 180)}`
            : `Work item (${row.status}) updated today.`,
          url: null,
          at: row.updated_at,
          meta: { status: row.status, type: 'ticket' },
        });
      }
    } catch {
      // local_tasks absent in minimal stores.
    }

    if (!this.tenantMode) {
      const repoCandidates: string[] = [];
      if (this.options.gitRepos) {
        repoCandidates.push(...this.options.gitRepos);
      } else {
        for (const project of this.service.runtime.config.projects ?? []) {
          if (
            typeof project === 'object'
            && project !== null
            && !('private' in project && project.private)
            && 'paths' in project
            && Array.isArray(project.paths)
          ) {
            repoCandidates.push(...project.paths);
          }
        }
        try {
          const links = this.service.store.workProjects.links();
          for (const link of links) {
            if (link.kind === 'file' && link.ref.startsWith('/')) repoCandidates.push(link.ref);
          }
        } catch {
          // Ignore partial store.
        }
      }
      if (repoCandidates.length > 0) {
        const commits = await harvestGitCommits(repoCandidates, cutoffIso, 14);
        for (const commit of commits) {
          if (!seenWorkIds.has(commit.id)) {
            seenWorkIds.add(commit.id);
            work.push(commit);
          }
        }
      }
    }

    // 4. Readings (Library pages/artifacts opened/updated/annotated + briefing items read + ingested sources)
    const readings: EveningSignalItem[] = [];
    const seenReadingIds = new Set<string>();

    // Board Pages updated/published in last 24h
    try {
      const pages = this.service.pages?.list?.() ?? [];
      for (const page of pages) {
        if (String(page.reason ?? '') === 'work-notes' || /^work-notes-/.test(page.id)) continue;
        const at = page.updatedAt ?? page.createdAt;
        if (!at || Date.parse(at) < cutoffMs) continue;
        if (!safePublicText(page.title)) continue;
        const id = `page:${page.id}`;
        if (seenReadingIds.has(id)) continue;
        seenReadingIds.add(id);
        readings.push({
          id,
          kind: 'reading',
          title: clipText(page.title, 120),
          summary: page.summary && safePublicText(page.summary) ? clipText(page.summary, 200) : `Board page published or updated today.`,
          url: `/artifacts/${page.id}`,
          at,
          meta: { store: 'page', purpose: page.purpose ?? null },
        });
      }
    } catch {
      // Pages store unavailable.
    }

    // Board Artifacts opened/read/updated in last 24h
    try {
      const artifacts = this.service.artifacts?.list?.() ?? [];
      for (const art of artifacts) {
        if (/^work-notes-/.test(art.id)) continue;
        const at = art.readAt ?? art.registeredAt ?? art.createdAt;
        if (!at || Date.parse(at) < cutoffMs) continue;
        if (!safePublicText(art.title)) continue;
        const id = `artifact:${art.id}`;
        if (seenReadingIds.has(id)) continue;
        seenReadingIds.add(id);
        readings.push({
          id,
          kind: 'reading',
          title: clipText(art.title, 120),
          summary: art.summary && safePublicText(art.summary) ? clipText(art.summary, 200) : `Library document read or updated today.`,
          url: `/artifacts/${art.id}`,
          at,
          meta: { store: 'artifact' },
        });
      }
    } catch {
      // Artifacts store unavailable.
    }

    // Briefing / Intelligence items read/saved/done in last 24h
    try {
      const newsRows = this.db.prepare(`
        SELECT i.target_id, i.kind, i.at, e.payload
        FROM news_interactions i
        INNER JOIN news_editions e ON e.id = i.edition_id
        WHERE i.at_ms >= ?
          AND i.kind IN ('opened', 'saved', 'done', 'expanded')
        ORDER BY i.at_ms DESC
        LIMIT 20
      `).all(cutoffMs) as { target_id: string; kind: string; at: string; payload: string }[];
      for (const row of newsRows) {
        const id = `briefing:${row.target_id}`;
        if (seenReadingIds.has(id)) continue;
        let title: string | null = null;
        let summary = '';
        let url: string | null = null;
        try {
          const edition = JSON.parse(row.payload) as {
            brief?: {
              stories?: Array<{ id?: string; title?: string; summary?: string; url?: string }>;
              items?: Array<{ id?: string; title?: string; summary?: string; url?: string }>;
            };
          };
          const list = [...(edition.brief?.stories ?? []), ...(edition.brief?.items ?? [])];
          const found = list.find(s => s.id === row.target_id);
          if (found?.title) {
            title = found.title;
            summary = found.summary ?? '';
            url = typeof found.url === 'string' ? found.url : null;
          }
        } catch {
          // Ignore malformed edition payload.
        }
        if (!title || !safePublicText(title)) continue;
        seenReadingIds.add(id);
        readings.push({
          id,
          kind: 'reading',
          title: clipText(title, 120),
          summary: summary && safePublicText(summary) ? clipText(summary, 200) : `Briefing item (${row.kind}) from today.`,
          url,
          at: row.at,
          meta: { store: 'briefing', interaction: row.kind },
        });
      }
    } catch {
      // news tables absent in minimal stores.
    }

    // Source-ingested papers/videos added in last 24h (skipped in tenant mode unless tenant owns sourceLibrary)
    if (!this.tenantMode) {
      try {
        const listed = this.service.sourceLibrary?.list?.();
        for (const meta of listed?.metas ?? []) {
          const addedAt = meta.added ?? meta.date ?? null;
          if (!addedAt) continue;
          const addedMs = Date.parse(addedAt.length === 10 ? `${addedAt}T12:00:00Z` : addedAt);
          if (!Number.isFinite(addedMs) || addedMs < cutoffMs) continue;
          if (!safePublicText(meta.title)) continue;
          const id = `source:${meta.id}`;
          if (seenReadingIds.has(id)) continue;
          seenReadingIds.add(id);
          readings.push({
            id,
            kind: 'reading',
            title: clipText(meta.title, 120),
            summary: `Ingested ${meta.kind || 'source'}${meta.author ? ` by ${clipText(meta.author, 60)}` : ''}.`,
            url: meta.resolved_url ?? meta.url ?? null,
            at: new Date(addedMs).toISOString(),
            meta: { store: 'source', sourceKind: meta.kind },
          });
        }
      } catch {
        // Source library unavailable.
      }
    }

    // 5. Due spaced-repetition carry-overs from prior days
    const reviewsDue = this.getDueCarryovers(date, 6);

    const counts: EveningSignalCounts = {
      youtube: youtube.length,
      chat: chats.length,
      work: work.length,
      reading: readings.length,
      review: reviewsDue.length,
    };

    return {
      date,
      harvestedAt: new Date(nowMs).toISOString(),
      windowHours,
      tenantMode: this.tenantMode,
      counts,
      youtube: youtube.slice(0, 15),
      chats: chats.slice(0, 15),
      work: work.slice(0, 15),
      readings: readings.slice(0, 15),
      reviewsDue,
      notices,
    };
  }

  /** Generates (or returns existing, unless `force: true`) the rigid 30-min, 12-question block for `date`. */
  async generateBlock(input: { date?: string; force?: boolean; useLlm?: boolean } = {}): Promise<EveningBlockView> {
    const date = input.date ? validDateOrThrow(input.date) : this.todayDate();
    if (!input.force) {
      const existing = this.getBlockByDate(date);
      if (existing) return existing;
    }

    const inflight = this.generatingByDate.get(date);
    if (inflight && !input.force) return inflight;

    const run = (async () => {
      const digest = await this.harvestDailyDigest(date);
      let drafts = buildDeterministicEveningQuestions(digest);
      let generatorMode: EveningGeneratorMode = 'deterministic';

      if (this.options.llmEnricher && input.useLlm !== false) {
        try {
          const enriched = await this.options.llmEnricher(digest, drafts);
          if (Array.isArray(enriched) && enriched.length === EVENING_BLOCK_TOTAL_QUESTIONS) {
            drafts = drafts.map((draft, i) => {
              const patch = enriched[i];
              if (!patch) return draft;
              const nextPrompt = typeof patch.prompt === 'string' && patch.prompt.trim().length >= 12 ? patch.prompt.trim().slice(0, 800) : draft.prompt;
              const nextHint = typeof patch.hint === 'string' && patch.hint.trim().length >= 6 ? patch.hint.trim().slice(0, 400) : draft.hint;
              const nextAnswer = typeof patch.modelAnswer === 'string' && patch.modelAnswer.trim().length >= 12 ? patch.modelAnswer.trim().slice(0, 1500) : draft.modelAnswer;
              const nextRubric = Array.isArray(patch.rubricPoints)
                ? patch.rubricPoints.filter((p): p is string => typeof p === 'string' && p.trim().length >= 4).map(p => p.trim().slice(0, 240)).slice(0, 6)
                : [];
              return {
                ...draft,
                prompt: nextPrompt,
                hint: nextHint,
                modelAnswer: nextAnswer,
                rubricPoints: nextRubric.length > 0 ? nextRubric : draft.rubricPoints,
              };
            });
            generatorMode = 'llm-enriched';
          }
        } catch {
          // Guaranteed reliability: LLM failure NEVER fails block generation.
          digest.notices.push('Optional LLM enrichment unavailable; generated deterministic grounded block.');
        }
      }

      // Enforce strict structural invariant before persisting.
      if (drafts.length !== EVENING_BLOCK_TOTAL_QUESTIONS) {
        throw new EveningBlockError('INVALID_BLOCK_SHAPE', 400, `Expected ${EVENING_BLOCK_TOTAL_QUESTIONS} questions.`);
      }
      const totalMins = drafts.reduce((sum, q) => sum + q.estimatedMinutes, 0);
      if (totalMins !== EVENING_BLOCK_TOTAL_MINUTES) {
        throw new EveningBlockError('INVALID_BLOCK_DURATION', 400, `Expected ${EVENING_BLOCK_TOTAL_MINUTES} minutes.`);
      }

      const nowIso = new Date(this.now()).toISOString();
      const blockId = randomUUID();

      this.service.store.withTransaction(() => {
        if (input.force) {
          this.db.prepare('DELETE FROM evening_blocks WHERE date = ?').run(date);
        } else {
          const raceExisting = this.db.prepare('SELECT id FROM evening_blocks WHERE date = ?').get(date);
          if (raceExisting) return;
        }
        this.db.prepare(`
          INSERT INTO evening_blocks(id, date, status, created_at, updated_at, completed_at, generator_mode, digest_json)
          VALUES(?, ?, 'ready', ?, ?, NULL, ?, ?)
        `).run(blockId, date, nowIso, nowIso, generatorMode, JSON.stringify(digest));

        const insertQ = this.db.prepare(`
          INSERT INTO evening_block_questions(
            id, block_id, block_date, q_index, stage, stage_id, estimated_minutes,
            source_kind, source_title, source_url, prompt, hint, model_answer, rubric_json,
            revealed, user_answer, rating, auto_feedback, rubric_coverage, answered_at,
            next_review_date, review_interval_days, review_repetitions,
            carryover_from_date, carryover_from_question_id
          ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, NULL, NULL, NULL, NULL, NULL, ?, ?, ?, ?)
        `);

        for (const q of drafts) {
          insertQ.run(
            `eq_${blockId.slice(0, 8)}_${String(q.index + 1).padStart(2, '0')}`,
            blockId,
            date,
            q.index,
            q.stage,
            q.stageId,
            q.estimatedMinutes,
            q.sourceKind,
            q.sourceTitle,
            q.sourceUrl,
            q.prompt,
            q.hint,
            q.modelAnswer,
            JSON.stringify(q.rubricPoints),
            q.priorIntervalDays,
            q.priorRepetitions,
            q.carryoverFromDate,
            q.carryoverFromQuestionId,
          );
        }
      });

      const saved = this.getBlockByDate(date);
      if (!saved) {
        throw new EveningBlockError('PERSIST_FAILED', 409, 'Failed to load persisted evening block.');
      }
      return saved;
    })();

    this.generatingByDate.set(date, run);
    try {
      return await run;
    } finally {
      this.generatingByDate.delete(date);
    }
  }

  private rowToQuestionView(row: QuestionRow): EveningQuestionView {
    const revealed = row.revealed === 1 || row.rating !== null;
    let rubricPoints: string[] = [];
    if (revealed) {
      try {
        const parsed = JSON.parse(row.rubric_json);
        if (Array.isArray(parsed)) rubricPoints = parsed.filter((x): x is string => typeof x === 'string');
      } catch {
        rubricPoints = [];
      }
    }
    return {
      id: row.id,
      index: row.q_index,
      stage: row.stage as EveningStageNumber,
      stageId: row.stage_id,
      estimatedMinutes: row.estimated_minutes,
      sourceKind: row.source_kind,
      sourceTitle: row.source_title,
      sourceUrl: row.source_url,
      prompt: row.prompt,
      hint: row.hint,
      revealed,
      modelAnswer: revealed ? row.model_answer : null,
      rubricPoints,
      userAnswer: row.user_answer,
      rating: row.rating,
      autoFeedback: row.auto_feedback,
      rubricCoverage: row.rubric_coverage,
      answeredAt: row.answered_at,
      nextReviewDate: row.next_review_date,
      carryoverFromDate: row.carryover_from_date,
    };
  }

  private summarizeQuestions(questions: EveningQuestionView[]): EveningBlockSummary {
    let solid = 0;
    let shaky = 0;
    let missed = 0;
    for (const q of questions) {
      if (q.rating === 'solid') solid += 1;
      else if (q.rating === 'shaky') shaky += 1;
      else if (q.rating === 'missed') missed += 1;
    }
    const rated = solid + shaky + missed;
    const scorePercent = rated > 0 ? Math.round(((solid * 1 + shaky * 0.5) / rated) * 100) : null;
    return {
      solid,
      shaky,
      missed,
      scorePercent,
      tomorrowCarryover: shaky + missed,
    };
  }

  getBlockByDate(date: string): EveningBlockView | null {
    validDateOrThrow(date);
    const block = this.db.prepare('SELECT * FROM evening_blocks WHERE date = ?').get(date) as unknown as BlockRow | undefined;
    if (!block) return null;

    const qRows = this.db
      .prepare('SELECT * FROM evening_block_questions WHERE block_id = ? ORDER BY q_index ASC')
      .all(block.id) as unknown as QuestionRow[];

    const questions = qRows.map(r => this.rowToQuestionView(r));
    const answeredCount = questions.filter(q => q.rating !== null).length;
    const summary = this.summarizeQuestions(questions);

    let counts = emptySignalCounts();
    let digestNotices: string[] = [];
    try {
      const digest = JSON.parse(block.digest_json) as Partial<EveningDigest>;
      if (digest.counts) counts = { ...emptySignalCounts(), ...digest.counts };
      if (Array.isArray(digest.notices)) digestNotices = digest.notices.filter((n): n is string => typeof n === 'string');
    } catch {
      // Keep default counts.
    }

    return {
      id: block.id,
      date: block.date,
      status: block.status,
      createdAt: block.created_at,
      updatedAt: block.updated_at,
      completedAt: block.completed_at,
      totalMinutes: questions.reduce((sum, q) => sum + q.estimatedMinutes, 0) || EVENING_BLOCK_TOTAL_MINUTES,
      totalQuestions: questions.length,
      answeredCount,
      counts,
      digestNotices,
      generatorMode: block.generator_mode,
      summary,
      questions,
    };
  }

  /** Submits an answer, reveals sealed rubric/model answer, and/or records mastery rating with spaced repetition. */
  answerQuestion(
    date: string,
    input: { questionId: string; answer?: string; rating?: EveningMasteryRating; revealOnly?: boolean },
  ): EveningAnswerResponse {
    validDateOrThrow(date);
    const block = this.db.prepare('SELECT * FROM evening_blocks WHERE date = ?').get(date) as unknown as BlockRow | undefined;
    if (!block) {
      throw new EveningBlockError('BLOCK_NOT_FOUND', 404, `No evening block found for ${date}.`);
    }

    const row = this.db
      .prepare('SELECT * FROM evening_block_questions WHERE block_id = ? AND id = ?')
      .get(block.id, input.questionId) as unknown as QuestionRow | undefined;
    if (!row) {
      throw new EveningBlockError('QUESTION_NOT_FOUND', 404, `Question ${input.questionId} not found in block ${date}.`);
    }

    let rubricPoints: string[] = [];
    try {
      const parsed = JSON.parse(row.rubric_json);
      if (Array.isArray(parsed)) rubricPoints = parsed.filter((x): x is string => typeof x === 'string');
    } catch {
      rubricPoints = [];
    }

    const nextAnswer = input.answer !== undefined ? input.answer.trim().slice(0, 6000) : (row.user_answer ?? '');
    const evaluation = evaluateAnswerAgainstRubric(nextAnswer, rubricPoints, row.model_answer);
    const nowIso = new Date(this.now()).toISOString();

    let nextRating: EveningMasteryRating | null = row.rating;
    let nextReviewDate: string | null = row.next_review_date;
    let nextIntervalDays = row.review_interval_days;
    let nextRepetitions = row.review_repetitions;
    let answeredAt = row.answered_at;

    if (input.rating) {
      nextRating = input.rating;
      const schedule = computeNextReviewSchedule(date, input.rating, row.review_interval_days, row.review_repetitions);
      nextReviewDate = schedule.nextReviewDate;
      nextIntervalDays = schedule.intervalDays;
      nextRepetitions = schedule.repetitions;
      answeredAt = nowIso;
    }

    this.service.store.withTransaction(() => {
      this.db.prepare(`
        UPDATE evening_block_questions
        SET revealed = 1,
            user_answer = ?,
            rating = ?,
            auto_feedback = ?,
            rubric_coverage = ?,
            answered_at = ?,
            next_review_date = ?,
            review_interval_days = ?,
            review_repetitions = ?
        WHERE id = ?
      `).run(
        nextAnswer || null,
        nextRating,
        evaluation.feedback,
        evaluation.coverage,
        answeredAt,
        nextReviewDate,
        nextIntervalDays,
        nextRepetitions,
        row.id,
      );

      const countsRow = this.db.prepare(`
        SELECT COUNT(*) AS total,
               SUM(CASE WHEN rating IS NOT NULL THEN 1 ELSE 0 END) AS rated,
               SUM(CASE WHEN revealed = 1 THEN 1 ELSE 0 END) AS revealed_count
        FROM evening_block_questions
        WHERE block_id = ?
      `).get(block.id) as { total: number; rated: number; revealed_count: number };

      const nextStatus: EveningBlockStatus =
        countsRow.total > 0 && countsRow.rated >= countsRow.total
          ? 'completed'
          : countsRow.rated > 0 || countsRow.revealed_count > 0
            ? 'in_progress'
            : 'ready';
      const completedAt = nextStatus === 'completed' ? (block.completed_at ?? nowIso) : null;

      this.db.prepare('UPDATE evening_blocks SET status = ?, updated_at = ?, completed_at = ? WHERE id = ?')
        .run(nextStatus, nowIso, completedAt, block.id);
    });

    const updatedBlock = this.getBlockByDate(date)!;
    const updatedQuestion = updatedBlock.questions.find(q => q.id === row.id)!;
    return {
      block: updatedBlock,
      question: updatedQuestion,
      streakDays: this.computeStreakDays(this.todayDate()),
      nextReviewDate: updatedQuestion.nextReviewDate,
    };
  }

  /** Counts consecutive calendar days with a completed evening block ending today or yesterday. */
  computeStreakDays(referenceDate?: string): number {
    const today = referenceDate ? validDateOrThrow(referenceDate) : this.todayDate();
    const rows = this.db
      .prepare("SELECT date FROM evening_blocks WHERE status = 'completed' AND date <= ? ORDER BY date DESC LIMIT 365")
      .all(today) as { date: string }[];
    if (rows.length === 0) return 0;

    const completedDates = new Set(rows.map(r => r.date));
    let cursor = completedDates.has(today) ? today : addCalendarDays(today, -1);
    let streak = 0;
    while (completedDates.has(cursor)) {
      streak += 1;
      cursor = addCalendarDays(cursor, -1);
    }
    return streak;
  }

  async getTodayView(date?: string): Promise<EveningBlockTodayResponse> {
    const targetDate = date ? validDateOrThrow(date) : this.todayDate();
    const block = this.getBlockByDate(targetDate);
    const streakDays = this.computeStreakDays(targetDate);
    const dueCarryovers = this.getDueCarryovers(targetDate, 20);
    const sinceIso = new Date(this.now() - 24 * 3_600_000).toISOString();
    const recentYoutube = this.youtubeLog.listRecent(sinceIso, 12);

    let previewCounts = block?.counts ?? emptySignalCounts();
    if (!block) {
      const digest = await this.harvestDailyDigest(targetDate);
      previewCounts = digest.counts;
    }

    return {
      today: targetDate,
      scheduledTime: this.scheduledTime,
      streakDays,
      pendingCarryoverCount: dueCarryovers.length,
      recentYoutube,
      block,
      previewCounts,
    };
  }

  getHistory(limit = 30): EveningBlockHistoryResponse {
    const safeLimit = Math.max(1, Math.min(limit, 90));
    const rows = this.db
      .prepare('SELECT * FROM evening_blocks ORDER BY date DESC LIMIT ?')
      .all(safeLimit) as unknown as BlockRow[];

    const blocks: EveningBlockHistoryItem[] = rows.map(row => {
      const qRows = this.db
        .prepare('SELECT rating FROM evening_block_questions WHERE block_id = ?')
        .all(row.id) as { rating: EveningMasteryRating | null }[];
      let solid = 0;
      let shaky = 0;
      let missed = 0;
      for (const q of qRows) {
        if (q.rating === 'solid') solid += 1;
        else if (q.rating === 'shaky') shaky += 1;
        else if (q.rating === 'missed') missed += 1;
      }
      const answeredCount = solid + shaky + missed;
      const scorePercent = answeredCount > 0 ? Math.round(((solid + shaky * 0.5) / answeredCount) * 100) : null;
      let counts = emptySignalCounts();
      try {
        const digest = JSON.parse(row.digest_json) as Partial<EveningDigest>;
        if (digest.counts) counts = { ...emptySignalCounts(), ...digest.counts };
      } catch {
        // Keep empty counts.
      }
      return {
        id: row.id,
        date: row.date,
        status: row.status,
        answeredCount,
        totalQuestions: qRows.length,
        solid,
        shaky,
        missed,
        scorePercent,
        counts,
        createdAt: row.created_at,
        completedAt: row.completed_at,
      };
    });

    const totalCompletedRow = this.db
      .prepare("SELECT COUNT(*) AS n FROM evening_blocks WHERE status = 'completed'")
      .get() as { n: number };

    const today = this.todayDate();
    return {
      streakDays: this.computeStreakDays(today),
      totalCompleted: Number(totalCompletedRow?.n ?? 0),
      pendingCarryoverCount: this.getDueCarryovers(today, 20).length,
      blocks,
    };
  }

  async logYoutubeWatch(input: { url: string; title?: string; channel?: string; watchedAt?: string }): Promise<{
    item: YoutubeWatchItem;
    recentYoutube: YoutubeWatchItem[];
  }> {
    const item = await this.youtubeLog.addYoutubeWatch(input, {
      fetchImpl: this.options.fetchImpl,
      enrichOembed: this.options.enrichOembed ?? !underNodeTest(),
    });
    const sinceIso = new Date(this.now() - 24 * 3_600_000).toISOString();
    return {
      item,
      recentYoutube: this.youtubeLog.listRecent(sinceIso, 12),
    };
  }
}

/* ───────────── Automatic Daily 18:30 Evening Scheduler ───────────── */

function isClosedDbError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const code = (error as NodeJS.ErrnoException).code ?? '';
  return code === 'ERR_INVALID_STATE' || /database.*(?:not open|closed)/i.test(error.message);
}

export class EveningBlockScheduler {
  private timer: ReturnType<typeof setInterval> | null = null;
  private inflight: Promise<EveningBlockView | null> | null = null;

  constructor(
    private readonly engine: EveningBlockEngine,
    private readonly now: () => number = () => Date.now(),
    private readonly pollIntervalMs = 60_000,
  ) {}

  get isRunning(): boolean {
    return this.timer !== null;
  }

  /** Checks if local time >= configured evening time (default 18:30) and ensures today's block exists. */
  async tick(atMs = this.now()): Promise<EveningBlockView | null> {
    if (this.inflight) return this.inflight;
    try {
      const tz = this.engine.getTimeZone();
      const today = localDateString(atMs, tz);
      const hhmm = localClockHHMM(atMs, tz);
      if (hhmm < this.engine.getScheduledTime()) return null;
      if (this.engine.getBlockByDate(today)) return null;

      this.inflight = this.engine.generateBlock({ date: today }).catch(error => {
        if (isClosedDbError(error)) this.stop();
        return null;
      });
      try {
        return await this.inflight;
      } finally {
        this.inflight = null;
      }
    } catch (error) {
      if (isClosedDbError(error)) this.stop();
      return null;
    }
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.tick();
    }, this.pollIntervalMs);
    if (typeof this.timer.unref === 'function') this.timer.unref();
  }

  stop(): void {
    if (!this.timer) return;
    clearInterval(this.timer);
    this.timer = null;
  }
}

/* ───────────── Hono Route Registration (1-line integrator mount) ───────────── */

const GenerateBodySchema = z.object({
  date: z.string().regex(DAY_RE).optional(),
  force: z.boolean().optional(),
  useLlm: z.boolean().optional(),
}).strict();

const AnswerBodySchema = z.object({
  questionId: z.string().trim().min(1).max(120),
  answer: z.string().max(6000).optional(),
  rating: z.enum(['solid', 'shaky', 'missed']).optional(),
  revealOnly: z.boolean().optional(),
}).strict();

const YoutubeBodySchema = z.object({
  url: z.string().trim().min(1).max(2048),
  title: z.string().trim().max(240).optional(),
  channel: z.string().trim().max(120).optional(),
  watchedAt: z.string().trim().max(64).optional(),
}).strict();

const isObserverReq = (c: Context): boolean =>
  /(?:^|;\s*)mb_observer=1(?:;|$)/.test(c.req.header('cookie') ?? '') || c.req.query('observer') === '1';

export interface RegisterEveningBlockOptions extends EveningBlockEngineOptions {
  /** Start the 18:30 automatic evening scheduler (defaults to true only in local non-test, non-tenant, non-oauth mode). */
  autoSchedule?: boolean;
}

/**
 * Mounts all `/api/evening-block/*` routes on the Hono app in a single call.
 * Returns `{ engine, scheduler }` so tests and lifecycle hooks can inspect or stop cleanly.
 */
export function registerEveningBlockRoutes(
  app: Hono,
  service: Pick<BoardService, 'store' | 'runtime'> & Partial<BoardService>,
  options: RegisterEveningBlockOptions = {},
): { engine: EveningBlockEngine; scheduler: EveningBlockScheduler } {
  const isTenantMode = options.tenantMode ?? Boolean(service.runtime.tenant);
  const isOAuthMode = process.env.MB_AUTH_MODE === 'oauth';
  const engine = new EveningBlockEngine(service, options);
  const scheduler = new EveningBlockScheduler(engine, options.now);

  const shouldAutoSchedule = options.autoSchedule ?? (!underNodeTest() && !isTenantMode && !isOAuthMode);
  if (shouldAutoSchedule) {
    scheduler.start();
  }

  const guardObserverGet = (c: Context): Response | null => {
    if (isObserverReq(c)) {
      return c.json({ error: 'Observer mode cannot read private evening quiz data.', code: 'OBSERVER_PRIVATE' }, 403);
    }
    return null;
  };

  const guardOwnerWrite = (c: Context): Response | null => {
    if (isObserverReq(c)) {
      return c.json({ error: 'Observer mode is read-only.', code: 'OBSERVER_READ_ONLY' }, 403);
    }
    const site = c.req.header('sec-fetch-site');
    if (site !== undefined && site !== 'same-origin') {
      return c.json({ error: 'Cross-site write refused.', code: 'INVALID_ORIGIN' }, 403);
    }
    return null;
  };

  app.get('/api/evening-block/today', async c => {
    const blocked = guardObserverGet(c);
    if (blocked) return blocked;
    try {
      const dateParam = c.req.query('date')?.trim() || undefined;
      const view = await engine.getTodayView(dateParam);
      return c.json(view);
    } catch (error) {
      if (error instanceof EveningBlockError) {
        return c.json({ error: error.message, code: error.code }, error.status);
      }
      return c.json({ error: 'Failed to load evening block.', code: 'EVENING_BLOCK_READ_FAILED' }, 500);
    }
  });

  app.get('/api/evening-block/history', c => {
    const blocked = guardObserverGet(c);
    if (blocked) return blocked;
    const rawLimit = Number(c.req.query('limit') ?? 30);
    const limit = Number.isFinite(rawLimit) ? rawLimit : 30;
    return c.json(engine.getHistory(limit));
  });

  app.post('/api/evening-block/generate', async c => {
    const blocked = guardOwnerWrite(c);
    if (blocked) return blocked;
    const raw = await c.req.json().catch(() => ({}));
    const parsed = GenerateBodySchema.safeParse(raw ?? {});
    if (!parsed.success) {
      return c.json({ error: 'Invalid generate payload.', code: 'INVALID_INPUT' }, 400);
    }
    try {
      const block = await engine.generateBlock(parsed.data);
      const todayView = await engine.getTodayView(block.date);
      return c.json(todayView);
    } catch (error) {
      if (error instanceof EveningBlockError) {
        return c.json({ error: error.message, code: error.code }, error.status);
      }
      return c.json({ error: 'Failed to generate evening block.', code: 'EVENING_BLOCK_GENERATE_FAILED' }, 500);
    }
  });

  app.post('/api/evening-block/:date/answer', async c => {
    const blocked = guardOwnerWrite(c);
    if (blocked) return blocked;
    const date = c.req.param('date');
    const raw = await c.req.json().catch(() => null);
    const parsed = AnswerBodySchema.safeParse(raw);
    if (!parsed.success) {
      return c.json({ error: 'Invalid answer payload.', code: 'INVALID_INPUT' }, 400);
    }
    try {
      const receipt = engine.answerQuestion(date, parsed.data);
      return c.json(receipt);
    } catch (error) {
      if (error instanceof EveningBlockError) {
        return c.json({ error: error.message, code: error.code }, error.status);
      }
      return c.json({ error: 'Failed to save answer.', code: 'EVENING_BLOCK_ANSWER_FAILED' }, 500);
    }
  });

  app.post('/api/evening-block/youtube', async c => {
    const blocked = guardOwnerWrite(c);
    if (blocked) return blocked;
    const raw = await c.req.json().catch(() => null);
    const parsed = YoutubeBodySchema.safeParse(raw);
    if (!parsed.success) {
      return c.json({ error: 'Provide a valid YouTube watch URL.', code: 'INVALID_YOUTUBE_URL' }, 400);
    }
    try {
      const result = await engine.logYoutubeWatch(parsed.data);
      return c.json(result);
    } catch (error) {
      if (error instanceof YoutubeLogError) {
        return c.json({ error: error.message, code: error.code }, error.status);
      }
      return c.json({ error: 'Failed to log YouTube URL.', code: 'YOUTUBE_LOG_FAILED' }, 500);
    }
  });

  return { engine, scheduler };
}
