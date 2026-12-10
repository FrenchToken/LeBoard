import type { RoutineStageFallback, RoutineStageModel } from '../shared/workflow-details';

/** The Claude CLI's own quota line, at the start of a line: never the same words quoted inside other text. */
const LIMIT_LINE = /^\s*you(?:'|’)ve hit your (?:(?:weekly|daily|usage|plan|session) )?limit\b/im;
/** The CLI's own failure lines for an HTTP 429, at the start of a line. */
const LIMIT_STATUS_LINE = /^\s*(?:API Error:\s*429\b|HTTP(?:\/[\d.]+)?\s*429\b|429 Too Many Requests\b|Request failed with status code 429\b)/im;
/** A provider's own error code, alone in a structured field. */
const RATE_LIMIT_TOKEN = /^rate[_ ]limit(?:[_ ](?:error|exceeded|reached))?$/i;
const STATUS_KEYS = ['status', 'statusCode', 'status_code', 'http_status_code'];

/** Live Claude CLI subscription / billing / OAuth refusal (e.g., 403 oauth_not_allowed_for_organization, payment past due). */
export const CLAUDE_SUBSCRIPTION_BLOCKED = 'CLAUDE_SUBSCRIPTION_BLOCKED';
const SUBSCRIPTION_BLOCKED_LINE = /claude code can(?:'|’)t use your claude subscription|payment is past due|oauth_not_allowed_for_organization|claude\.ai\/settings\/billing|\bSUBSCRIPTION_PAST_DUE\b|\bCLAUDE_SUBSCRIPTION_BLOCKED\b/i;
const SUBSCRIPTION_BLOCKED_CODES = new Set([
  'oauth_not_allowed_for_organization',
  'subscription_past_due',
  'billing_error',
  'organization_billing_disabled',
]);

/** Maps legacy or stale model slugs to currently supported model IDs so scheduled jobs never fail on removed slugs. */
const STALE_MODEL_ALIASES: Readonly<Record<string, string>> = {
  'claude-3-5-haiku-latest': 'claude-haiku-5-5',
  'claude-3-5-haiku-20241022': 'claude-haiku-5-5',
  'claude-3-5-sonnet-latest': 'claude-sonnet-5-5',
  'claude-3-5-sonnet-20241022': 'claude-sonnet-5-5',
  'claude-3-7-sonnet-latest': 'claude-sonnet-5-5',
  'claude-opus-4-0': 'claude-opus-5-5',
  'claude-sonnet-4-0': 'claude-sonnet-5-5',
  'claude-haiku-4-5': 'claude-haiku-5-5',
  'gpt-5-mini': 'gpt-6-luna',
  'gpt-5-nano': 'gpt-6-luna',
};

export function normalizeStageModelSlug(model: string): string {
  const trimmed = model.trim();
  return STALE_MODEL_ALIASES[trimmed] ?? trimmed;
}

function sanitizeStageDiagnostic(value: unknown, maxLen = 1600): string | null {
  const parts: string[] = [];
  const push = (item: unknown, depth: number) => {
    if (depth > 4 || item === null || item === undefined) return;
    if (typeof item === 'string') {
      const cleaned = item.replace(/\u0000/g, '').trim();
      if (cleaned) parts.push(cleaned);
      return;
    }
    if (Array.isArray(item)) { for (const x of item) push(x, depth + 1); return; }
    if (item instanceof Error) { if (item.message) parts.push(item.message); return; }
    if (typeof item === 'object') {
      try { parts.push(JSON.stringify(item)); } catch { /* ignore */ }
    }
  };
  push(value, 0);
  if (!parts.length) return null;
  const joined = parts.join('\n')
    .replace(/\b(?:sk-[a-zA-Z0-9_-]{12,}|sk-ant-[a-zA-Z0-9_-]{12,}|ghp_[a-zA-Z0-9]{20,}|gho_[a-zA-Z0-9]{20,})\b/g, '[REDACTED]')
    .replace(/\/Users\/[^/\s"'`]+/g, '~')
    .replace(/\/home\/[^/\s"'`]+/g, '~');
  return joined.length > maxLen ? joined.slice(-maxLen) : joined;
}

/**
 * Detects when the Claude CLI rejects a run due to subscription billing or OAuth organization restriction
 * (e.g. HTTP 403 `oauth_not_allowed_for_organization` / "payment is past due"), distinct from transient 429 limits.
 */
export function claudeSubscriptionBlocked(value: unknown): boolean {
  const evidence: Evidence = { rows: [], lines: [] };
  collect(value, evidence, 0, false);
  for (const row of evidence.rows) {
    const apiCode = typeof row.api_error_code === 'string' ? row.api_error_code.trim().toLowerCase() : '';
    const errCode = typeof row.code === 'string' ? row.code.trim().toLowerCase() : '';
    if (SUBSCRIPTION_BLOCKED_CODES.has(apiCode) || SUBSCRIPTION_BLOCKED_CODES.has(errCode)) return true;
    const apiStatus = typeof row.api_error_status === 'number' ? row.api_error_status : null;
    const apiType = typeof row.api_error_type === 'string' ? row.api_error_type.trim().toLowerCase() : '';
    if (apiStatus === 403 && apiType === 'permission_error' && typeof row.result === 'string' && SUBSCRIPTION_BLOCKED_LINE.test(row.result)) {
      return true;
    }
  }
  return evidence.lines.some(line => SUBSCRIPTION_BLOCKED_LINE.test(line));
}

/**
 * Classify native failure diagnostics before they are replaced with a safe error code.
 * Every diagnostic (stdout, stderr, stream lines, JSON strings, nested errors) is first flattened into
 * structured rows and plain lines; then one rule decides for all of them:
 * a structured refusal anywhere wins, then a structured limit, then the CLI's own quota line.
 */
export function claudePlanLimitReached(value: unknown): boolean {
  const evidence: Evidence = { rows: [], lines: [] };
  collect(value, evidence, 0, false);
  const verdicts = evidence.rows.map(rowVerdict);
  if (verdicts.includes(false)) return false;
  if (verdicts.includes(true)) return true;
  return evidence.lines.some(line => LIMIT_LINE.test(line) || LIMIT_STATUS_LINE.test(line));
}

type Evidence = { rows: Record<string, unknown>[]; lines: string[] };

function collect(value: unknown, into: Evidence, depth: number, errorField: boolean): void {
  if (depth > 12 || value === null || value === undefined) return;
  if (typeof value === 'string') {
    const whole = jsonValue(value);
    if (whole !== undefined && (typeof whole === 'object' || typeof whole === 'string')) { collect(whole, into, depth + 1, errorField); return; }
    if (errorField && RATE_LIMIT_TOKEN.test(value.trim())) { into.rows.push({ code: value.trim() }); return; }
    for (const line of value.split('\n')) {
      const parsed = jsonValue(line);
      if (parsed !== undefined && (typeof parsed === 'object' || typeof parsed === 'string')) collect(parsed, into, depth + 1, errorField);
      else into.lines.push(line);
    }
    return;
  }
  if (typeof value !== 'object') return;
  if (Array.isArray(value)) { for (const item of value) collect(item, into, depth + 1, errorField); return; }
  const row = value as Record<string, unknown>;
  into.rows.push(row);
  for (const key of ['error', 'errors', 'cause']) collect(row[key], into, depth + 1, key !== 'cause');
  for (const key of ['message', 'result', 'text', 'content']) collect(row[key], into, depth + 1, false);
}

/** What one row says by its own fields: undefined when it says nothing. */
function rowVerdict(row: Record<string, unknown>): boolean | undefined {
  if (row.type === 'rate_limit_event') {
    const info = row.rate_limit_info as { status?: string; unifiedWindows?: Record<string, { status?: string }> } | undefined;
    const rejected = info?.status === 'rejected' || Object.values(info?.unifiedWindows ?? {}).some(window => window.status === 'rejected');
    return rejected ? true : undefined; // An allowed window says nothing about a later refusal.
  }
  const status = STATUS_KEYS.map(key => row[key]).find(item => typeof item === 'number');
  if (status !== undefined) return status === 429;
  for (const key of ['type', 'code']) {
    const typed = row[key];
    if (typeof typed !== 'string') continue;
    if (RATE_LIMIT_TOKEN.test(typed.trim())) return true;
    if (/_error$/i.test(typed)) return false;
  }
  return undefined;
}

function jsonValue(text: string): unknown {
  const trimmed = text.trim();
  if (!/^[[{"]/.test(trimmed)) return undefined; // Objects, arrays, and JSON encoded again as a string.
  try { return JSON.parse(trimmed); } catch { return undefined; }
}

/** Some Claude versions exit successfully with the limit message as the whole `result`. A valid structured answer is always kept. */
export function claudeLimitResponse(value: { is_error?: boolean; result?: unknown; error?: unknown; structured_output?: unknown; [key: string]: unknown }): boolean {
  if (value.is_error || value.error) return claudePlanLimitReached(value);
  if (value.structured_output !== undefined && value.structured_output !== null) return false;
  return typeof value.result === 'string' && LIMIT_LINE.test(value.result.trim().split('\n')[0] ?? '') && value.result.trim().length < 400;
}

/** Detects a Claude CLI JSON envelope carrying a subscription/billing/OAuth block. */
export function claudeAuthBlockedResponse(value: { is_error?: boolean; result?: unknown; error?: unknown; api_error_code?: unknown; api_error_status?: unknown; api_error_type?: unknown; [key: string]: unknown }): boolean {
  if (!value || typeof value !== 'object') return false;
  if (value.is_error || value.error || value.api_error_code || value.api_error_status) {
    return claudeSubscriptionBlocked(value);
  }
  return false;
}

export function claudeStageError(code: string, diagnostics: unknown): Error {
  const resolved = claudeSubscriptionBlocked(diagnostics)
    ? CLAUDE_SUBSCRIPTION_BLOCKED
    : claudePlanLimitReached(diagnostics)
      ? 'CLAUDE_PLAN_LIMIT_REACHED'
      : code;
  const err = new Error(resolved) as Error & { code?: string; stderr?: string };
  err.code = resolved;
  const tail = sanitizeStageDiagnostic(diagnostics);
  if (tail) err.stderr = tail;
  return err;
}

/** Pipeline stages use the user's CLI subscriptions, never inherited API credentials. */
/** Codex must use the ChatGPT login, even when an API key is cached by the CLI. */
export const CODEX_CHATGPT_LOGIN = ['-c', 'forced_login_method="chatgpt"'] as const;

export function subscriptionStageEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, MEMORY_CONSOLIDATION: '1' };
  for (const key of ['OPENAI_API_KEY', 'CODEX_API_KEY', 'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN']) delete env[key];
  return env;
}

const FALLBACK_TRIGGER_CODES = new Set([
  CLAUDE_SUBSCRIPTION_BLOCKED,
  'CLAUDE_PLAN_LIMIT_REACHED',
  'PROVIDER_AUTH_FAILED',
  'COURSE_PROVIDER_UNAVAILABLE',
  'WORK_MODEL_UNAVAILABLE',
  'NEWS_MODEL_UNAVAILABLE',
]);

/**
 * Runs a stage on the chosen model. When no fallback list is provided, preserves single-attempt semantics.
 * When explicit fallback models are supplied and the primary is blocked by provider auth/subscription/quota,
 * tries each configured fallback in order so routines stay healthy instead of failing silently.
 */
export async function runRoutineStage<T>(
  selection: RoutineStageModel,
  run: (selection: RoutineStageModel) => Promise<T>,
  fallbacks?: readonly RoutineStageModel[],
): Promise<T> {
  const normalized: RoutineStageModel = {
    ...selection,
    model: normalizeStageModelSlug(selection.model) as RoutineStageModel['model'],
  };
  try {
    return await run(normalized);
  } catch (primaryError) {
    const code = primaryError instanceof Error ? primaryError.message : String(primaryError ?? '');
    if (!fallbacks?.length || !FALLBACK_TRIGGER_CODES.has(code)) {
      throw primaryError;
    }
    let lastError: unknown = primaryError;
    for (const candidate of fallbacks) {
      const fb: RoutineStageModel = {
        ...candidate,
        model: normalizeStageModelSlug(candidate.model) as RoutineStageModel['model'],
      };
      if (fb.provider === normalized.provider && fb.model === normalized.model) continue;
      try {
        return await run(fb);
      } catch (fbError) {
        lastError = fbError;
      }
    }
    throw lastError;
  }
}

/** Older runs may carry a fallback receipt from before 15/11; it stays readable. */
export function routineFallbackNotice(value: unknown): string | null {
  const fallback = value as RoutineStageFallback | null | undefined;
  if (fallback?.from?.provider === 'claude' && fallback.reason === 'Claude limit reached') return 'ran on Codex: Claude limit reached';
  if (fallback?.from?.provider === 'claude' && fallback.reason === 'Claude subscription blocked') return 'ran on fallback: Claude subscription blocked';
  return null;
}
