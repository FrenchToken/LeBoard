import { createHash } from 'node:crypto';
import { basename } from 'node:path';
import type { DailyCompletedSessionRecord, KickoffFindingKind } from '../shared/kickoff';
import { isCareerText } from '../shared/private-text';
import type { WorkPacket, WorkSource } from './work-brief-source';
import { boardJobOf } from './board-jobs';

/*
 * Always-On Discovery -> Local Ticket Harvester (W4).
 *
 * Deterministic O(N) extraction executed inside `prepareWorkBrief` while it already holds the
 * collected WorkPacket. Zero LLM calls, zero side effects on GET.
 */

export const KICKOFF_MAX_PROPOSALS = 5;
export const KICKOFF_MAX_PER_SESSION = 2;

export interface HarvestedCandidate {
  id: string;
  findingKey: string;
  evidenceKey: string;
  editionDate: string;
  kind: KickoffFindingKind;
  title: string;
  summary: string;
  projectRef: string | null;
  targetRef: string | null;
  evidenceSnippet: string;
  sessionId: string;
  sessionTitle: string;
  observedAt: string;
  private: boolean;
}

const SECRET_RE = /\b(?:sk-[A-Za-z0-9_-]{12,}|ghp_[A-Za-z0-9]{16,}|gho_[A-Za-z0-9]{16,}|Bearer\s+[A-Za-z0-9._-]{16,}|eyJ[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{10,})\b/g;
// Matches both /tmp/regie-home/alice/... and bare Users/alice/... (and /tmp/regie-home/... or home/...)
const HOME_PATH_RE = /(?:^|(?<=[\s(`"'\[=:,]))\/?(?:Users|home)\/[^/\s`"')]+(?:\/[^\s`"')]+)?/g;

/** Redacts secrets and local home paths; bounds excerpt length so raw transcripts never leak. */
export function sanitizeKickoffText(text: string, maxLen = 220): string {
  const cleaned = text
    .replace(SECRET_RE, '[REDACTED]')
    .replace(HOME_PATH_RE, (full) => {
      const base = basename(full);
      return base ? `~/${base}` : '~/[path]';
    })
    .replace(/\s+/g, ' ')
    .trim();
  if (cleaned.length <= maxLen) return cleaned;
  return `${cleaned.slice(0, Math.max(0, maxLen - 1)).trimEnd()}…`;
}

/**
 * Strips fenced code blocks, indented code, blockquotes, actual unified diff hunks, tool logs,
 * and quoted/historical literals while preserving ordinary Markdown bullet items (`- TODO: ...`).
 */
export function stripNonActionableSpans(text: string): string[] {
  const withoutFences = text.replace(/```[\s\S]*?```/g, '\n').replace(/~~~[\s\S]*?~~~/g, '\n');
  const lines = withoutFences.split(/\r?\n/);
  const kept: string[] = [];
  let inToolLog = false;
  let inDiff = false;

  for (const rawLine of lines) {
    if (/^(?:\t| {4})/.test(rawLine)) continue;
    const trimmed = rawLine.trim();
    if (!trimmed) {
      inToolLog = false;
      inDiff = false;
      continue;
    }
    if (/^>/.test(trimmed)) continue;
    // Detect unified diff headers and skip hunk lines ONLY inside diff context.
    if (/^(?:diff --git\s|index\s+[0-9a-f]{7,}\.\.[0-9a-f]{7,}|---\s+(?:a\/|\/dev\/null)|\+\+\+\s+(?:b\/|\/dev\/null)|@@\s+[-+]?\d+)/.test(trimmed)) {
      inDiff = true;
      continue;
    }
    if (inDiff) {
      if (/^[+-]/.test(rawLine) || /^\\ No newline at end of file/.test(trimmed)) continue;
      inDiff = false;
    }
    // Skip standalone diff additions or diffed source comments (+ // ..., - // ...) while keeping ordinary Markdown bullets (- TODO: ...).
    if (/^\+\s/.test(trimmed) || /^[-+]\s*(?:\/\/|\/\*|\*\/)/.test(trimmed)) continue;
    if (/^<(?:tool_result|tool_output|stdout|stderr|system|example|quote)\b/i.test(trimmed)) {
      inToolLog = true;
      continue;
    }
    if (/^<\/(?:tool_result|tool_output|stdout|stderr|system|example|quote)>/i.test(trimmed)) {
      inToolLog = false;
      continue;
    }
    if (inToolLog) continue;
    if (/^(?:at\s+\S+\s+\(|Traceback|Error:\s+\S+Error|exit code \d|STDOUT:|STDERR:|\$\s)/i.test(trimmed)) continue;
    if (/^["'«“].*["'»”]$/.test(trimmed)) continue;
    if (/\b(?:e\.g\.|for example|example:|quoted|historically|previously had|used to have|old comment|in the docs|sample prompt)\b/i.test(trimmed)) continue;

    // Strip leading Markdown bullet marker so `- TODO: server/cache.ts ...` is preserved cleanly.
    const withoutBullet = trimmed.replace(/^(?:[-*•]|\d+\.)\s+(?:\[[ xX]\]\s+)?/, '');
    const unquoted = withoutBullet
      .replace(/`[^`]*`/g, (span) => (/todo|fixme|bug|hack|xxx/i.test(span) ? '' : span))
      .replace(/"[^"]*"/g, '')
      .replace(/«[^»]*»/g, '')
      .replace(/“[^”]*”/g, '')
      .trim();
    if (unquoted.length >= 12) kept.push(unquoted);
  }
  return kept;
}

const TARGET_FILE_RE = /(?:^|[\s(`"'\[=:,])(\/?[a-zA-Z0-9_.-]+(?:\/[a-zA-Z0-9_.-]+)+\.(?:ts|tsx|js|jsx|mjs|cjs|py|css|sql|json|md))(?::(\d+))?(?=$|[\s)`"'\],.;:])/;
const TARGET_SYMBOL_RE = /`([A-Za-z_][A-Za-z0-9_.-]{2,60})`/;
const TARGET_ROUTE_RE = /\b((?:GET|POST|PUT|PATCH|DELETE)\s+\/api\/[a-zA-Z0-9_/:.-]+)\b/;

/** Normalizes any extracted file target so home/user paths are always redacted before title/storage. */
export function normalizeTargetRef(raw: string): string {
  const trimmed = raw.trim();
  if (/^\/?(?:Users|home)\//i.test(trimmed)) {
    const base = basename(trimmed);
    return base ? `~/${base}` : '~/[path]';
  }
  if (trimmed.startsWith('/')) {
    const base = basename(trimmed);
    return base || trimmed;
  }
  return sanitizeKickoffText(trimmed, 120);
}

function extractTarget(line: string): string | null {
  const fileMatch = TARGET_FILE_RE.exec(line);
  if (fileMatch) return normalizeTargetRef(fileMatch[1]!);
  const routeMatch = TARGET_ROUTE_RE.exec(line);
  if (routeMatch) return sanitizeKickoffText(routeMatch[1]!, 120);
  const symMatch = TARGET_SYMBOL_RE.exec(line);
  if (symMatch && !/^(?:todo|fixme|true|false|null|undefined)$/i.test(symMatch[1]!)) return normalizeTargetRef(symMatch[1]!);
  return null;
}

const FINDING_PATTERNS: readonly { kind: KickoffFindingKind; re: RegExp }[] = [
  {
    kind: 'bug',
    re: /\b(?:still\s+(?:broken|failing|fails|crashing|leaking|throws|returns\s+\d{3})|remaining\s+bug|unresolved\s+bug|race\s+condition|memory\s+leak|null\s+dereference|stale\s+(?:read|write|state)|broken\s+in\s+(?:prod|dark\s+mode|observer|safari|mobile))\b/i,
  },
  {
    kind: 'follow-up',
    re: /\b(?:follow[- ]?up(?:\s+needed|\s+ticket|\s+task)?|next\s+step(?:s)?\s*:|still\s+need(?:s)?\s+to\b|we\s+should\s+(?:still\s+)?(?:fix|wire|add|migrate|remove|harden|guard|split)|left\s+to\s+(?:do|fix|wire|implement)|deferred\s+to\s+(?:a\s+)?follow[- ]?up|needs\s+(?:a\s+)?(?:fix|migration|test|guard|refactor|eviction))\b/i,
  },
  {
    kind: 'risk',
    re: /\b(?:security\s+(?:risk|gap|issue)|privacy\s+leak|observer\s+(?:leak|bypass)|data\s+loss\s+risk|deadlock\s+risk|unbounded\s+(?:growth|memory|queue))\b/i,
  },
  {
    kind: 'todo',
    re: /(?:^|\b)(?:TODO|FIXME)\s*[:\-]\s*(.+)/,
  },
];

const STOP_WORDS = new Set([
  'the', 'a', 'an', 'and', 'or', 'to', 'of', 'in', 'on', 'for', 'with', 'that', 'this', 'is', 'are',
  'was', 'were', 'be', 'been', 'still', 'need', 'needs', 'we', 'should', 'todo', 'fixme', 'follow',
  'up', 'followup', 'next', 'step', 'steps', 'left', 'remaining', 'deferred', 'issue', 'ticket', 'task',
  'bug', 'please', 'also', 'later', 'when', 'while', 'after', 'before', 'from', 'into', 'about',
  'fix', 'fixing', 'fixed', 'broken', 'fails', 'failing', 'add', 'adding', 'handle', 'handling',
  'does', 'not', 'yet', 'have', 'has', 'had', 'can', 'could', 'would', 'will', 'may', 'might',
  'there', 'here', 'some', 'any', 'all', 'its', 'their', 'our', 'your', 'out', 'over', 'under',
]);

/** Canonicalizes a defect description into stable, rewording-tolerant tokens. */
export function normalizeDefectSignature(text: string, targetRef: string | null): string {
  let cleaned = sanitizeKickoffText(text, 600).toLowerCase();
  if (targetRef) cleaned = cleaned.replaceAll(targetRef.toLowerCase(), ' ');
  cleaned = cleaned
    .replace(/\b20\d{2}-\d{2}-\d{2}\b/g, ' ')
    .replace(/#\d+\b/g, ' ')
    .replace(/:\d+\b/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ');
  const tokens = cleaned
    .split(/\s+/)
    .filter((tok) => tok.length >= 3 && !STOP_WORDS.has(tok))
    .map((tok) => {
      if (tok.length <= 3) return tok;
      if (tok.endsWith('ies') && tok.length > 5) return `${tok.slice(0, -3)}y`;
      if (tok.endsWith('ing') && tok.length > 6) return tok.slice(0, -3);
      if (tok.endsWith('ed') && tok.length > 5) return tok.slice(0, -2);
      if (tok.endsWith('s') && !tok.endsWith('ss') && tok.length > 4) return tok.slice(0, -1);
      return tok;
    })
    .filter((tok) => tok.length >= 3 && !STOP_WORDS.has(tok));
  const uniqueSorted = [...new Set(tokens)].sort().slice(0, 8);
  return uniqueSorted.join('_') || 'general';
}

/**
 * Durable finding key: hash of canonical project + kind + target + normalized defect.
 * Strictly excludes dates, session IDs, generated titles, and inferred learning modes.
 */
export function computeFindingKey(input: {
  projectRef: string | null;
  kind: KickoffFindingKind;
  targetRef: string | null;
  defectText: string;
}): string {
  const project = (input.projectRef ?? 'none').toLowerCase().trim();
  const target = (input.targetRef ?? 'none').toLowerCase().trim();
  const defectSig = normalizeDefectSignature(input.defectText, input.targetRef);
  return createHash('sha256')
    .update(JSON.stringify([project, input.kind, target, defectSig]))
    .digest('hex')
    .slice(0, 24);
}

/** Durable evidence key: hash of session + message + finding span. */
export function computeEvidenceKey(sessionId: string, messageId: string, span: string): string {
  return createHash('sha256')
    .update(JSON.stringify([sessionId, messageId, span.trim()]))
    .digest('hex')
    .slice(0, 24);
}

const RESOLVED_RE = /\b(?:fixed|resolved|solved|patched|addressed|merged|closed|done|all\s+tests\s+pass(?:ed|ing)?|passing\s+now|no\s+longer\s+(?:broken|failing|leaking|occurs?)|handled\s+in)\b/i;
const NEGATED_RESOLUTION_RE = /\b(?:(?:is|are|was|were|still)\s+not\s+(?:yet\s+)?(?:fixed|resolved|solved|patched|addressed|merged|closed|done|passing)|(?:isn['’]t|aren['’]t|wasn['’]t|weren['’]t)\s+(?:yet\s+)?(?:fixed|resolved|solved|patched|addressed|merged|closed|done|passing)|(?:hasn['’]t|haven['’]t)\s+been\s+(?:fixed|resolved|solved|patched|addressed|merged)|(?:didn['’]t|did\s+not|won['’]t|will\s+not)\s+(?:fix|resolve|solve|patch|address)|not\s+(?:yet\s+)?(?:fixed|resolved|solved|patched|addressed|merged)|still\s+(?:broken|failing|unresolved|unfixed|open|leaking)|unresolved|unfixed|pas\s+(?:encore\s+)?(?:corrig[ée]|r[ée]solu)|non\s+r[ée]solu)\b/i;

interface ResolutionEntry {
  msgIndex: number;
  lower: string;
  targetLower: string | null;
}

/** Returns true if a resolution line is affirmative (not negated). */
function isAffirmativeResolution(line: string): boolean {
  return RESOLVED_RE.test(line) && !NEGATED_RESOLUTION_RE.test(line);
}

/** Checks indexed affirmative resolutions from later messages in O(R) where R is the small set of resolution lines. */
function isResolvedLater(
  msgIndex: number,
  targetRef: string | null,
  defectTokens: readonly string[],
  resolutions: readonly ResolutionEntry[],
  latestByTarget: ReadonlyMap<string, number>,
): boolean {
  const targetLower = targetRef?.toLowerCase() ?? null;
  if (targetLower) {
    const latestIdx = latestByTarget.get(targetLower);
    if (latestIdx !== undefined && latestIdx > msgIndex) {
      // If we have defect tokens, prefer confirming either a defect token hit or a concise resolution targeting the same file.
      for (const entry of resolutions) {
        if (entry.msgIndex <= msgIndex) break;
        const matchesTarget = entry.targetLower === targetLower || entry.lower.includes(targetLower);
        if (!matchesTarget) continue;
        if (defectTokens.length === 0) return true;
        if (defectTokens.some((tok) => entry.lower.includes(tok))) return true;
        // Concise direct resolution naming the target (e.g. "Fixed server/auth.ts and all tests pass")
        if (entry.lower.length <= 160) return true;
      }
    }
  }
  if (defectTokens.length > 0) {
    const needed = Math.min(2, defectTokens.length);
    for (const entry of resolutions) {
      if (entry.msgIndex <= msgIndex) break;
      let hits = 0;
      for (const tok of defectTokens) {
        if (entry.lower.includes(tok)) hits += 1;
      }
      if (hits >= needed) return true;
    }
  }
  return false;
}

function projectRefFromSource(source: WorkSource): string | null {
  const cwd = source.session.cwd?.trim();
  if (!cwd) return null;
  const wtMatch = /\/([^/]+)\/\.worktrees\//.exec(cwd);
  if (wtMatch) return wtMatch[1]!;
  const base = basename(cwd);
  if (!base || base === '/' || base === '.') return null;
  return base;
}

function buildTitle(kind: KickoffFindingKind, targetRef: string | null, line: string): string {
  const stripped = line
    .replace(/^(?:[-*•]\s*)?(?:TODO|FIXME|Follow[- ]?up|Next\s+steps?)\s*[:\-]\s*/i, '')
    .trim();
  const safe = sanitizeKickoffText(stripped || line, 110);
  if (targetRef && !safe.toLowerCase().includes(targetRef.toLowerCase())) {
    return sanitizeKickoffText(`${targetRef}: ${safe}`, 120);
  }
  const prefix = kind === 'bug' ? 'Fix: ' : kind === 'risk' ? 'Risk: ' : '';
  return sanitizeKickoffText(`${prefix}${safe}`, 120);
}

/**
 * Extracts bounded, deterministic, unresolved ticket proposals from a WorkPacket in linear O(N) time.
 * Excludes Board internal jobs and quoted/historical/resolved mentions.
 */
export function harvestKickoffCandidates(
  packet: WorkPacket,
  editionDate: string,
  options: { dataDirs?: readonly string[] } = {},
): HarvestedCandidate[] {
  const dataDirs = options.dataDirs ?? [];
  const results: HarvestedCandidate[] = [];
  const seenFindingKeys = new Set<string>();

  for (const source of packet.sources) {
    if (results.length >= KICKOFF_MAX_PROPOSALS) break;
    const job = boardJobOf(
      { directory: source.session.cwd ?? '', title: source.session.title, nativeTitle: source.session.title },
      dataDirs,
    );
    if (job) continue;

    const projectRef = projectRefFromSource(source);
    let sessionCount = 0;

    // 1. Parse each message once in O(N).
    const parsedLines: string[][] = source.messages.map((msg) =>
      msg.role === 'agent-input' ? [] : stripNonActionableSpans(msg.text),
    );

    // 2. Single reverse pass to index affirmative resolutions (descending by msgIndex).
    const resolutions: ResolutionEntry[] = [];
    const latestByTarget = new Map<string, number>();
    for (let i = parsedLines.length - 1; i >= 0; i -= 1) {
      for (const line of parsedLines[i]!) {
        if (!isAffirmativeResolution(line)) continue;
        const target = extractTarget(line);
        const targetLower = target?.toLowerCase() ?? null;
        const lower = sanitizeKickoffText(line, 400).toLowerCase();
        resolutions.push({ msgIndex: i, lower, targetLower });
        if (targetLower && !latestByTarget.has(targetLower)) {
          latestByTarget.set(targetLower, i);
        }
      }
    }

    // 3. Forward scan against indexed resolutions.
    for (let i = 0; i < source.messages.length; i += 1) {
      if (results.length >= KICKOFF_MAX_PROPOSALS || sessionCount >= KICKOFF_MAX_PER_SESSION) break;
      const msg = source.messages[i]!;
      const lines = parsedLines[i]!;
      if (!lines.length) continue;

      for (const line of lines) {
        if (results.length >= KICKOFF_MAX_PROPOSALS || sessionCount >= KICKOFF_MAX_PER_SESSION) break;
        let matchedKind: KickoffFindingKind | null = null;
        for (const pattern of FINDING_PATTERNS) {
          if (pattern.re.test(line)) {
            matchedKind = pattern.kind;
            break;
          }
        }
        if (!matchedKind) continue;

        const targetRef = extractTarget(line);
        if (!targetRef && (line.length < 24 || line.endsWith('?'))) continue;

        const defectSig = normalizeDefectSignature(line, targetRef);
        const defectTokens = defectSig === 'general' ? [] : defectSig.split('_');
        if (isResolvedLater(i, targetRef, defectTokens, resolutions, latestByTarget)) continue;

        const findingKey = computeFindingKey({
          projectRef,
          kind: matchedKind,
          targetRef,
          defectText: line,
        });
        if (seenFindingKeys.has(findingKey)) continue;
        seenFindingKeys.add(findingKey);

        const evidenceKey = computeEvidenceKey(source.session.id, msg.id, line);
        const title = buildTitle(matchedKind, targetRef, line);
        const summary = sanitizeKickoffText(line, 240);
        const evidenceSnippet = sanitizeKickoffText(line, 200);
        const sessionTitle = sanitizeKickoffText(source.session.title, 120);
        const isPrivate =
          isCareerText(title) ||
          isCareerText(summary) ||
          isCareerText(sessionTitle) ||
          (projectRef ? isCareerText(projectRef) : false);

        results.push({
          id: `ko:${findingKey}`,
          findingKey,
          evidenceKey,
          editionDate,
          kind: matchedKind,
          title,
          summary,
          projectRef,
          targetRef,
          evidenceSnippet,
          sessionId: source.session.id,
          sessionTitle,
          observedAt: msg.at,
          private: isPrivate,
        });
        sessionCount += 1;
      }
    }
  }

  return results;
}

/**
 * Extracts completed non-internal session records for the W5 read interface:
 * `{ sessionRef, projectRef, completedAt, mode, evidenceRefs }` indexed by local day.
 */
export function extractCompletedSessionsForDay(
  packet: WorkPacket,
  options: { dataDirs?: readonly string[]; modeBySession?: (sessionId: string) => DailyCompletedSessionRecord['mode'] } = {},
): DailyCompletedSessionRecord[] {
  const dataDirs = options.dataDirs ?? [];
  const records: DailyCompletedSessionRecord[] = [];
  for (const source of packet.sources) {
    const job = boardJobOf(
      { directory: source.session.cwd ?? '', title: source.session.title, nativeTitle: source.session.title },
      dataDirs,
    );
    if (job) continue;
    records.push({
      sessionRef: source.session.id,
      projectRef: projectRefFromSource(source),
      completedAt: source.session.lastInteractionAt,
      mode: options.modeBySession?.(source.session.id) ?? null,
      evidenceRefs: [...source.githubIds],
    });
  }
  return records;
}
