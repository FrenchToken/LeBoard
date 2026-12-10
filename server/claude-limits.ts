import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { UsageLimit } from '../shared/contracts';
import { AccountLimits, QuotaReadError } from './account-limits';

const exec = promisify(execFile);
const USAGE_URL = 'https://api.anthropic.com/api/oauth/usage';
const REFRESH_MS = 5 * 60_000;

/** Reuse only Claude Code's own login. No token is returned to the board API or persisted. */
async function nativeAccessToken(): Promise<string> {
  if (process.env.MB_AUTH_MODE?.trim().toLowerCase() === 'oauth') {
    throw new QuotaReadError('Host Claude Code credentials are disabled in multi-tenant OAuth mode.');
  }
  let raw: string | null = null;
  if (process.platform === 'darwin') {
    try { raw = (await exec('/usr/bin/security', ['find-generic-password', '-s', 'Claude Code-credentials', '-w'], { timeout: 5000, maxBuffer: 1024 * 1024 })).stdout; }
    catch { /* Native file storage is the alternative on other installations. */ }
  }
  if (raw === null) {
    try { raw = await readFile(join(homedir(), '.claude/.credentials.json'), 'utf8'); }
    catch { throw new QuotaReadError('Connexion Claude Code introuvable. Ouvre Claude Code pour te connecter.'); }
  }
  try {
    const token = JSON.parse(raw).claudeAiOauth?.accessToken;
    if (typeof token === 'string' && token.trim()) return token;
  } catch { /* Never include a credential parse error or its raw input in diagnostics. */ }
  throw new QuotaReadError('La connexion Claude Code ne fournit pas de session d’abonnement.');
}

export function retryAfterMs(value: string | null, now = Date.now()): number {
  if (!value) return REFRESH_MS;
  const seconds = Number(value);
  const delay = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(value) - now;
  return Number.isFinite(delay) ? Math.max(REFRESH_MS, delay) : REFRESH_MS;
}

export async function readClaudeLimits(deps: { token?: () => Promise<string>; fetch?: typeof fetch } = {}): Promise<unknown> {
  const token = await (deps.token ?? nativeAccessToken)();
  let response: Response;
  try {
    response = await (deps.fetch ?? fetch)(USAGE_URL, {
      method: 'GET', redirect: 'error', signal: AbortSignal.timeout(12_000),
      headers: { Authorization: `Bearer ${token}`, 'anthropic-beta': 'oauth-2025-04-20', Accept: 'application/json' },
    });
  } catch { throw new QuotaReadError('Lecture du quota Claude temporairement indisponible.'); }
  if (response.status === 429) throw new QuotaReadError('Anthropic limite les relevés. Prochaine tentative différée.', retryAfterMs(response.headers.get('retry-after')));
  if (response.status === 401 || response.status === 403) throw new QuotaReadError('Connexion Claude Code à actualiser. Ouvre Claude Code puis réessaie.');
  if (!response.ok) throw new QuotaReadError('Anthropic ne répond pas à la lecture des quotas Claude.');
  try { return await response.json(); }
  catch { throw new QuotaReadError('Réponse de quota Claude illisible.'); }
}

/** Provider utilization is already a percentage; absent model windows stay absent. */
export function mapClaudeLimits(response: any, at: string): UsageLimit[] {
  if (!response || typeof response !== 'object' || Array.isArray(response)) return [];
  return Object.entries(response).flatMap(([key, value]: [string, any]) => {
    const window = /^(five_hour|seven_day)(?:_([a-z0-9_]+))?$/.exec(key);
    if (!window || !value || typeof value.utilization !== 'number' || !Number.isFinite(value.utilization)) return [];
    const model = window[2]?.replaceAll('_', ' ');
    const duration = window[1] === 'five_hour' ? 300 : 10080;
    const resetsAt = typeof value.resets_at === 'string' && Number.isFinite(Date.parse(value.resets_at)) ? new Date(value.resets_at).toISOString() : null;
    return [{ provider: 'claude', window: `${model ?? 'claude'} · ${duration} min`, usedPercent: value.utilization,
      resetsAt, observedAt: at, availability: 'observed', source: 'account', refreshEveryMs: REFRESH_MS,
      reason: 'Quota du compte lu directement auprès d’Anthropic, comme la commande /usage.', refreshError: null } satisfies UsageLimit];
  });
}

export class ClaudeAccountLimits extends AccountLimits {
  constructor(read: () => Promise<unknown> = readClaudeLimits, now: () => number = Date.now) {
    super(read, { provider: 'claude', map: mapClaudeLimits, intervalMs: REFRESH_MS, now });
  }
}
