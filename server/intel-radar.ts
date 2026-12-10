import { createHash, randomUUID } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import type { DatabaseSync } from 'node:sqlite';
import type { Context, Hono } from 'hono';
import { z } from 'zod';
import {
  BUILTIN_INTEL_SOURCES,
  DEFAULT_INTEL_SCAN_INTERVAL_MINUTES,
  INTEL_CATEGORIES,
  INTEL_SOURCE_TIMEOUT_MS,
  type IntelActionableInsight,
  type IntelCategory,
  type IntelImportance,
  type IntelItem,
  type IntelRadarSnapshot,
  type IntelRadarStatus,
  type IntelScanSummary,
  type IntelSource,
  type IntelSourceHealthStatus,
  type IntelSourceKind,
  type IntelSourceSeed,
} from '../shared/intel-radar';
import { AI_TERMS, decodeEntities, extractPage, htmlToText, isFeedDocument, parseFeed } from './news-collect';
import { PRIVATE_ROUTINE, safeWorkflowText } from './workflow-safe';
import type { BoardService } from './service';

/*
 * Continuous Anti-FOMO Intelligence Radar & Curated Source Engine.
 *
 * - Persists curated & custom sources (`intel_sources`), deduplicated scored items (`intel_items`),
 *   and scan/schedule metadata (`intel_settings`) in SQLite, strictly partitioned by `tenant_id`.
 * - Scans reliable public RSS/Atom/JSON endpoints with an 8s per-source timeout and complete error
 *   isolation so a single failing feed never breaks a run.
 * - Attaches crisp Actionable Insights (`whyItMatters`, `launchPlaybookTakeaway`, `concreteAction`)
 *   deterministically, with optional non-blocking small-model enrichment when configured.
 * - Exposes `INTEL_RADAR_GET_ROUTES` and `registerIntelRadarRoutes(app, service)` for 1-line mount.
 */

export const INTEL_RADAR_GET_ROUTES: Readonly<Record<string, 'filtered'>> = {
  '/api/intel/radar': 'filtered',
  '/api/intel/sources': 'filtered',
  '/api/intel/status': 'filtered',
  '/api/intel/items/:id': 'filtered',
};

export const INTEL_BROWSER_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
export const INTEL_BOT_UA = 'MasterBoard-IntelRadar/1.0 (personal anti-FOMO reader)';
const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
const MAX_REDIRECT_HOPS = 3;
const DEFAULT_CONCURRENCY = 6;
const MAX_CUSTOM_SOURCES = 120;
const TITLE_DEDUP_SIMILARITY = 0.72;

export class IntelRadarError extends Error {
  constructor(
    readonly code: string,
    readonly status: 400 | 403 | 404 | 409 = 400,
    message?: string,
  ) {
    super(message ?? code);
    this.name = 'IntelRadarError';
  }
}

export type IntelFetcher = (
  url: string,
  init: { headers: Record<string, string>; signal: AbortSignal; redirect: 'manual' | 'follow' },
) => Promise<Response>;

export type IntelModelEnricher = (input: {
  title: string;
  summary: string;
  category: IntelCategory;
  sourceName: string;
  signalScore: number | null;
  tags: string[];
}) => Promise<Omit<IntelActionableInsight, 'synthesizedBy'> | null>;

export interface IntelRadarOptions {
  tenantId?: string;
  fetch?: IntelFetcher;
  dnsLookup?: (hostname: string) => Promise<string[]>;
  now?: () => number;
  timeoutMs?: number;
  concurrency?: number;
  enricher?: IntelModelEnricher;
  demo?: boolean;
}

/* ───────────── SSRF-Safe URL & Input Validation ───────────── */

function isPrivateIpv4(ip: string): boolean {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some(n => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
  if (a === 198 && (b === 18 || b === 19)) return true; // benchmark
  if (a >= 224) return true; // multicast / reserved
  return false;
}

export function isPrivateIpAddress(address: string): boolean {
  const ip = address.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!ip) return true;
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(ip)) return isPrivateIpv4(ip);
  const mappedV4 = ip.match(/^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/);
  if (mappedV4) return isPrivateIpv4(mappedV4[1]);
  if (ip === '::' || ip === '::1') return true;
  if (/^(fc|fd)[0-9a-f]{2}:/.test(ip)) return true; // IPv6 ULA
  if (/^fe[89ab][0-9a-f]:/.test(ip)) return true; // IPv6 link-local
  return false;
}

const BLOCKED_HOST_SUFFIX = /\.(localhost|local|internal|lan|home|onion|test|invalid|arpa|corp)$/i;
const SENSITIVE_QUERY_KEY = /(?:^|[_-])(token|secret|api_?key|key|auth|signature|password|passwd|credential|session|cookie|jwt)(?:$|[_-])/i;

/**
 * Validates and canonicalizes a public HTTPS URL for custom sources and redirects.
 * Rejects loopback, RFC1918, link-local, raw IP literals, credentials, non-HTTPS,
 * sensitive query tokens, and private-routine terms.
 */
export function validateSafePublicUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 2000 || /[\s\u0000-\u001f]/.test(trimmed)) {
    throw new IntelRadarError('INTEL_URL_INVALID', 400, 'Invalid source URL.');
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new IntelRadarError('INTEL_URL_INVALID', 400, 'Malformed source URL.');
  }
  if (parsed.protocol !== 'https:') {
    throw new IntelRadarError('INTEL_URL_HTTPS_REQUIRED', 400, 'Only HTTPS public URLs are allowed.');
  }
  if (parsed.username || parsed.password) {
    throw new IntelRadarError('INTEL_URL_CREDENTIALS_FORBIDDEN', 400, 'Credentials in URL are forbidden.');
  }
  if (parsed.port && parsed.port !== '443') {
    throw new IntelRadarError('INTEL_URL_PORT_FORBIDDEN', 400, 'Custom ports are not allowed.');
  }
  const host = parsed.hostname.toLowerCase();
  if (
    !host ||
    host === 'localhost' ||
    host.endsWith('.') ||
    !host.includes('.') ||
    BLOCKED_HOST_SUFFIX.test(host) ||
    /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host) ||
    /^0x[0-9a-f]+$/i.test(host) ||
    /^\d+$/.test(host) ||
    host.includes(':')
  ) {
    throw new IntelRadarError('INTEL_URL_SSRF_BLOCKED', 400, 'Private, local, or IP-literal hosts are blocked.');
  }
  for (const key of parsed.searchParams.keys()) {
    if (SENSITIVE_QUERY_KEY.test(key)) {
      throw new IntelRadarError('INTEL_URL_SENSITIVE_QUERY', 400, 'Sensitive query parameters are not allowed.');
    }
  }
  let decoded = trimmed;
  try {
    decoded = decodeURIComponent(trimmed);
  } catch {
    /* keep raw */
  }
  if (PRIVATE_ROUTINE.test(decoded) || safeWorkflowText(decoded).redacted) {
    throw new IntelRadarError('INTEL_URL_PRIVATE_REFUSED', 400, 'Private text is not allowed in public sources.');
  }
  parsed.hash = '';
  return parsed.toString();
}

export function canonicalItemUrl(raw: string, base?: string): string | null {
  try {
    const parsed = new URL(raw, base);
    if (parsed.protocol === 'http:') parsed.protocol = 'https:';
    if (parsed.protocol !== 'https:') return null;
    if (parsed.username || parsed.password || (parsed.port && parsed.port !== '443')) return null;
    const host = parsed.hostname.toLowerCase();
    if (!host.includes('.') || BLOCKED_HOST_SUFFIX.test(host) || /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host) || host.includes(':')) {
      return null;
    }
    for (const key of [...parsed.searchParams.keys()]) {
      if (/^(utm_|fbclid|gclid|ref|ref_src|mc_cid|mc_eid|_bhlid)/i.test(key)) parsed.searchParams.delete(key);
    }
    parsed.hash = '';
    // Normalize arXiv abs/pdf/html & version suffixes so HF Daily Papers & arXiv RSS deduplicate cleanly.
    const normalizedHost = host.replace(/^www\./, '');
    if (normalizedHost === 'arxiv.org') {
      const m = parsed.pathname.match(/^\/(?:abs|pdf|html)\/([\w./-]+?)(?:v\d+)?(?:\.pdf)?$/i);
      if (m) return `https://arxiv.org/abs/${m[1]}`;
    }
    return parsed.toString().replace(/\/$/, '');
  } catch {
    return null;
  }
}

export function canonicalUrlHash(url: string): string {
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
    const key = `${host}${parsed.pathname.replace(/\/$/, '')}${parsed.search}`;
    return createHash('sha256').update(key).digest('hex').slice(0, 24);
  } catch {
    return createHash('sha256').update(url).digest('hex').slice(0, 24);
  }
}

const STOP_WORDS = new Set(
  'the a an and or of for to in on with from by at is are was were be been being as its it this that new now how why what your you our into via using use over more than about can will just show launch'.split(' '),
);

export function tokenizeTitle(title: string): string[] {
  return title
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^\p{L}\p{N}\s-]/gu, ' ')
    .split(/[\s-]+/)
    .filter(w => w.length >= 3 && !STOP_WORDS.has(w));
}

export function titleFingerprint(title: string): string {
  const tokens = [...new Set(tokenizeTitle(title))].sort();
  return tokens.slice(0, 14).join(' ');
}

export function titleJaccard(a: string, b: string): number {
  const left = new Set(a.split(' ').filter(Boolean));
  const right = new Set(b.split(' ').filter(Boolean));
  if (left.size < 3 || right.size < 3) return 0;
  let shared = 0;
  for (const token of left) if (right.has(token)) shared += 1;
  return shared / (left.size + right.size - shared);
}

/* ───────────── Relevance Scoring, Breaking Detection & Actionable Insights ───────────── */

const FRONTIER_EXTRA_RE = /\b(frontier model|sota|model context protocol|coding agent|rlvr|grpo|post-training|speculative decoding)\b/i;
const LAUNCH_RE = /\b(launch hn|show hn|product hunt|introducing|announcing|released|open[- ]?sourced|v\d+\.\d+|beta|waitlist|pricing|freemium|seed round|series [ab]|yc [sw]\d\d|y combinator|shipped|mvp)\b/i;
const GTM_RE = /\b(gtm|go-to-market|distribution|positioning|onboarding|activation|retention|churn|pricing|monetiz\w*|conversion|landing page|growth loop|pmf|product[- ]market fit|first 100|customers|founder|solo founder|indie|saas|b2b|plg|cold outreach|content marketing)\b/i;
const BREAKTHROUGH_RE = /\b(introducing|announcing|releasing|open[- ]sourcing|launches?|sota|state[- ]of[- ]the[- ]art|breakthrough|2x|10x|zero[- ]shot|claude\s+\d|gpt-?\d|gemini\s+\d|deepseek|llama\s+\d|qwen\s+\d|launch hn:)\b/i;

const TAG_RULES: [RegExp, string][] = [
  [/\b(agents?|agentic|mcp|tool[- ]use)\b/i, 'agents'],
  [/\b(evals?|benchmark\w*|swe-bench)\b/i, 'evals'],
  [/\b(open[- ]weights?|open[- ]source|github|mit license|apache)\b/i, 'open-source'],
  [/\b(reasoning|rlvr|grpo|post-training|rlhf|fine-?tun\w*)\b/i, 'post-training'],
  [/\b(inference|vllm|quantiz\w*|latency|kv cache|local llm)\b/i, 'inference'],
  [/\b(launch hn|show hn|product hunt|release|launching|shipped)\b/i, 'launch'],
  [/\b(pricing|monetiz\w*|arr|mrr|revenue|saas)\b/i, 'pricing'],
  [/\b(gtm|distribution|growth|onboarding|retention|positioning|pmf)\b/i, 'gtm'],
  [/\b(paper|arxiv|preprint|ablation|dataset)\b/i, 'paper'],
  [/\b(claude|anthropic|openai|gemini|deepmind|deepseek|qwen)\b/i, 'frontier-lab'],
];

export function extractTags(title: string, summary: string, category: IntelCategory): string[] {
  const combined = `${title} ${summary.slice(0, 600)}`;
  const tags: string[] = [];
  for (const [rule, tag] of TAG_RULES) {
    if (rule.test(combined) && !tags.includes(tag)) tags.push(tag);
    if (tags.length >= 4) break;
  }
  if (tags.length === 0) {
    tags.push(
      category === 'ai-papers'
        ? 'research'
        : category === 'tech-builders'
          ? 'builders'
          : category === 'launches-startups'
            ? 'launch'
            : 'gtm',
    );
  }
  return tags;
}

export function scoreIntelItem(input: {
  title: string;
  summary: string;
  category: IntelCategory;
  sourceId: string;
  signalScore: number | null;
  commentCount: number | null;
  publishedAt: string | null;
  nowMs: number;
}): { relevanceScore: number; importance: IntelImportance; tags: string[] } {
  const text = `${input.title} ${input.summary.slice(0, 800)}`;
  const tags = extractTags(input.title, input.summary, input.category);

  let score = 34;

  // Recency boost
  const publishedMs = input.publishedAt ? Date.parse(input.publishedAt) : NaN;
  const ageHours = Number.isFinite(publishedMs) ? Math.max(0, (input.nowMs - publishedMs) / 3_600_000) : 18;
  if (ageHours <= 6) score += 18;
  else if (ageHours <= 24) score += 12;
  else if (ageHours <= 72) score += 6;
  else if (ageHours > 168) score -= 8;

  // Community signal boost (log-scaled points / upvotes / stars)
  const signal = input.signalScore ?? 0;
  if (signal > 0) {
    score += Math.min(26, Math.round(Math.log10(signal + 1) * 9.5));
  }
  if ((input.commentCount ?? 0) >= 60) score += 5;

  // Pillar & topic alignment
  if (AI_TERMS.test(text) || FRONTIER_EXTRA_RE.test(text)) score += 10;
  if (LAUNCH_RE.test(text)) score += 8;
  if (GTM_RE.test(text)) score += 9;

  // Primary frontier lab announcements carry extra weight
  const isPrimaryLab = /^intel-(anthropic|openai|deepmind)-/.test(input.sourceId);
  if (isPrimaryLab) score += 12;

  const relevanceScore = Math.max(0, Math.min(100, Math.round(score)));

  // Breaking detection: strict enough to avoid FOMO noise, sensitive to real breakthroughs & viral launches
  const isViralSignal =
    (input.sourceId.includes('hf-daily-papers') && signal >= 60) ||
    (input.sourceId.includes('github') && signal >= 1000) ||
    (input.sourceId.includes('hn') && signal >= 260) ||
    (input.sourceId.includes('reddit') && signal >= 350) ||
    (input.sourceId.includes('lobsters') && signal >= 65);

  const isPrimaryLabFresh = isPrimaryLab && ageHours <= 30 && BREAKTHROUGH_RE.test(input.title);
  const isViralLaunch =
    (input.category === 'launches-startups' || /^launch hn:/i.test(input.title)) &&
    (signal >= 150 || (BREAKTHROUGH_RE.test(input.title) && relevanceScore >= 74));

  const importance: IntelImportance =
    relevanceScore >= 80 || isViralSignal || isPrimaryLabFresh || isViralLaunch
      ? 'breaking'
      : relevanceScore >= 58
        ? 'high'
        : 'normal';

  return { relevanceScore, importance, tags };
}

/**
 * Deterministic actionable-insight generator: fast, zero-dependency, tailored per pillar & topic.
 * Guarantees every top radar item has concrete, release-relevant takeaways even with no LLM key.
 */
export function synthesizeDeterministicInsight(input: {
  title: string;
  summary: string;
  category: IntelCategory;
  sourceName: string;
  signalScore: number | null;
  tags: string[];
}): IntelActionableInsight {
  const combined = `${input.title} ${input.summary.slice(0, 600)}`;
  const shortTitle = input.title.length > 90 ? `${input.title.slice(0, 87).trimEnd()}...` : input.title;
  const signalText =
    input.signalScore !== null && input.signalScore > 0
      ? ` (${input.signalScore} community points/upvotes on ${input.sourceName})`
      : ` on ${input.sourceName}`;

  if (input.category === 'ai-papers') {
    if (/\b(evals?|benchmark|agent|mcp|tool[- ]use)\b/i.test(combined)) {
      return {
        whyItMatters: `Highlights an applied capability shift in agents or evaluation${signalText}: "${shortTitle}".`,
        launchPlaybookTakeaway: 'Turn technical gains into a clear before/after benchmark demo on your product landing page instead of generic AI claims.',
        concreteAction: 'Spend 10 minutes reading the method/benchmark section and test whether one idea improves your current agent eval harness.',
        synthesizedBy: 'heuristic',
      };
    }
    if (/\b(inference|quantiz|latency|cost|open[- ]weights?|distill|lora|grpo|rlvr)\b/i.test(combined)) {
      return {
        whyItMatters: `Directly affects model cost, speed, or open-weight quality${signalText}, expanding what can run cheaply in production.`,
        launchPlaybookTakeaway: 'Lower inference cost or faster UX lets you offer a generous free tier or instant interactive demo without margin blowup.',
        concreteAction: 'Log the model/technique parameters and benchmark latency vs. your current default model on 3 real product prompts.',
        synthesizedBy: 'heuristic',
      };
    }
    return {
      whyItMatters: `Fresh research signal${signalText} worth tracking for upcoming model and workflow shifts.`,
      launchPlaybookTakeaway: 'Extract the sharpest visual or capability claim as inspiration for how you explain complex technical value simply.',
      concreteAction: 'Skim the abstract and conclusion, save to Library if foundational, or quote in chat to connect it to an active project.',
      synthesizedBy: 'heuristic',
    };
  }

  if (input.category === 'launches-startups') {
    if (/launch hn|show hn|product hunt/i.test(`${input.sourceName} ${combined}`)) {
      return {
        whyItMatters: `Live product launch receiving real user scrutiny${signalText} — reveals what hooks early adopters right now.`,
        launchPlaybookTakeaway: 'Study the headline formula, first-comment founder story, and demo GIF/video structure to sharpen your own release post.',
        concreteAction: 'Inspect the first 5 user objections in the thread and add pre-emptive answers to your launch FAQ and onboarding flow.',
        synthesizedBy: 'heuristic',
      };
    }
    return {
      whyItMatters: `Market and competitor movement${signalText} showing where startup demand and investor attention are clustering.`,
      launchPlaybookTakeaway: 'Identify the wedge they used to enter the market and verify how your positioning clearly differentiates from it.',
      concreteAction: 'Capture 2 positioning phrases that resonate and compare them against your current hero copy and pricing page.',
      synthesizedBy: 'heuristic',
    };
  }

  if (input.category === 'founder-gtm') {
    if (/\b(pricing|monetiz|conversion|onboarding|activation|retention)\b/i.test(combined)) {
      return {
        whyItMatters: `Tactical monetization or activation insight${signalText} focused on turning initial launch traffic into retained users.`,
        launchPlaybookTakeaway: 'Instrument your first-5-minute "aha moment" and pair transparent pricing with one frictionless self-serve path before launch day.',
        concreteAction: 'Pick one concrete lever from this piece and schedule a 30-minute experiment on your signup or pricing page this week.',
        synthesizedBy: 'heuristic',
      };
    }
    return {
      whyItMatters: `Founder distribution playbook${signalText} explaining how teams earn repeatable attention without relying on noisy feeds.`,
      launchPlaybookTakeaway: 'Build a repeatable launch checklist across HN, Product Hunt, niche subreddits, and direct outreach rather than a one-off post.',
      concreteAction: 'Extract 1 distribution channel tactic from this essay and add it directly to your upcoming product launch plan.',
      synthesizedBy: 'heuristic',
    };
  }

  // tech-builders
  if (/\b(show hn|github|open[- ]source|cli|sdk|mcp)\b/i.test(`${input.sourceName} ${combined}`)) {
    return {
      whyItMatters: `High-traction builder tool or open-source release${signalText} solving a concrete developer workflow problem.`,
      launchPlaybookTakeaway: 'Open-source utilities, crisp READMEs, and instant CLI/browser demos remain the highest-trust distribution wedge for technical products.',
      concreteAction: 'Check the repo README and demo UX to see if it can replace boilerplate in your stack or inspire your own developer onboarding.',
      synthesizedBy: 'heuristic',
    };
  }
  return {
    whyItMatters: `Strong practitioner signal${signalText} highlighting real builder pain points and engineering tradeoffs.`,
    launchPlaybookTakeaway: 'Recurring complaints in builder threads are ready-made copy for your landing page problem statement and launch post.',
    concreteAction: 'Quote this thread in agent chat to evaluate whether it surfaces a feature gap or messaging angle for your next release.',
    synthesizedBy: 'heuristic',
  };
}

/* ───────────── Raw Fetch & Protocol Adapters ───────────── */

interface DiscoveredRawItem {
  title: string;
  url: string;
  summary: string;
  publishedAt: string | null;
  signalScore: number | null;
  commentCount: number | null;
}

const isoDate = (value: unknown): string | null => {
  if (typeof value === 'number' && Number.isFinite(value)) {
    const ms = value < 1e12 ? value * 1000 : value;
    return new Date(ms).toISOString();
  }
  if (typeof value !== 'string' || !value.trim()) return null;
  const parsed = Date.parse(value.trim());
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null;
};

const clipText = (value: string, max: number): string => {
  const flat = value.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1).trimEnd()}…` : flat;
};

async function readResponseCapped(response: Response): Promise<string> {
  if (!response.body) return response.text();
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > MAX_RESPONSE_BYTES) {
      await reader.cancel().catch(() => undefined);
      break;
    }
    chunks.push(value);
  }
  return new TextDecoder('utf-8').decode(Buffer.concat(chunks));
}

async function defaultDnsLookup(hostname: string): Promise<string[]> {
  const records = await lookup(hostname, { all: true });
  return records.map(r => r.address);
}

async function assertPublicDns(
  url: string,
  checkDns: boolean,
  dnsLookup: (hostname: string) => Promise<string[]>,
): Promise<void> {
  validateSafePublicUrl(url);
  if (!checkDns) return;
  const { hostname } = new URL(url);
  let addresses: string[];
  try {
    addresses = await dnsLookup(hostname);
  } catch {
    throw new IntelRadarError('DNS_FAILED', 400, `Could not resolve ${hostname}.`);
  }
  if (!addresses.length || addresses.some(isPrivateIpAddress)) {
    throw new IntelRadarError('INTEL_URL_SSRF_BLOCKED', 400, 'Resolved IP address is private or loopback.');
  }
}

async function fetchSafeText(
  initialUrl: string,
  opts: {
    fetcher: IntelFetcher;
    dnsLookup: (hostname: string) => Promise<string[]>;
    enforceDns: boolean;
    timeoutMs: number;
    accept: string;
    userAgent: string;
  },
): Promise<{ status: number; body: string; finalUrl: string }> {
  let currentUrl = initialUrl;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs);
  try {
    for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop++) {
      await assertPublicDns(currentUrl, opts.enforceDns, opts.dnsLookup);
      const response = await opts.fetcher(currentUrl, {
        headers: {
          'User-Agent': opts.userAgent,
          Accept: opts.accept,
          'Accept-Language': 'en-US,en;q=0.9',
        },
        signal: controller.signal,
        redirect: 'manual',
      });
      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get('location');
        if (!location) throw new IntelRadarError(`HTTP_${response.status}`, 400);
        currentUrl = new URL(location, currentUrl).toString();
        continue;
      }
      if (response.status < 200 || response.status >= 300) {
        const err = new IntelRadarError(`HTTP_${response.status}`, 400);
        (err as { httpStatus?: number }).httpStatus = response.status;
        throw err;
      }
      const body = await readResponseCapped(response);
      return { status: response.status, body, finalUrl: response.url || currentUrl };
    }
    throw new IntelRadarError('TOO_MANY_REDIRECTS', 400);
  } catch (error) {
    if (error instanceof IntelRadarError) throw error;
    if (controller.signal.aborted) throw new IntelRadarError('TIMEOUT', 400);
    throw new IntelRadarError('NETWORK', 400);
  } finally {
    clearTimeout(timer);
  }
}

async function fetchSourceItems(
  source: IntelSource,
  opts: {
    fetcher: IntelFetcher;
    dnsLookup: (hostname: string) => Promise<string[]>;
    enforceDns: boolean;
    timeoutMs: number;
    nowMs: number;
  },
): Promise<{ items: DiscoveredRawItem[]; httpStatus: number }> {
  const max = source.maxItems || 8;
  const common = {
    fetcher: opts.fetcher,
    dnsLookup: opts.dnsLookup,
    enforceDns: opts.enforceDns,
    timeoutMs: opts.timeoutMs,
  };

  if (source.kind === 'hf-daily-papers') {
    const endpoint = source.feedUrl || 'https://huggingface.co/api/daily_papers';
    const res = await fetchSafeText(endpoint, { ...common, accept: 'application/json', userAgent: INTEL_BOT_UA });
    let rows: unknown;
    try {
      rows = JSON.parse(res.body);
    } catch {
      throw new IntelRadarError('PARSE_ERROR', 400);
    }
    if (!Array.isArray(rows)) throw new IntelRadarError('PARSE_ERROR', 400);
    const items: DiscoveredRawItem[] = [];
    for (const row of rows) {
      const paper = (row as any)?.paper ?? row;
      const paperId = typeof paper?.id === 'string' ? paper.id : null;
      const title = typeof paper?.title === 'string' ? paper.title : typeof (row as any)?.title === 'string' ? (row as any).title : '';
      if (!paperId || !title) continue;
      const url = canonicalItemUrl(`https://arxiv.org/abs/${paperId}`);
      if (!url) continue;
      const upvotes = typeof paper?.upvotes === 'number' ? paper.upvotes : typeof (row as any)?.numUpvotes === 'number' ? (row as any).numUpvotes : null;
      const comments = typeof (row as any)?.numComments === 'number' ? (row as any).numComments : null;
      const summary = clipText(String(paper?.summary ?? (row as any)?.summary ?? ''), 420);
      items.push({
        title: clipText(title, 220),
        url,
        summary: summary || 'Trending AI paper on Hugging Face Daily Papers.',
        publishedAt: isoDate(paper?.submittedOnDailyAt ?? (row as any)?.publishedAt ?? paper?.publishedAt),
        signalScore: upvotes,
        commentCount: comments,
      });
    }
    items.sort((a, b) => (b.signalScore ?? 0) - (a.signalScore ?? 0));
    return { items: items.slice(0, max), httpStatus: res.status };
  }

  if (source.kind === 'hn-frontpage' || source.kind === 'hn-show') {
    const tag = source.kind === 'hn-frontpage' ? 'front_page' : 'show_hn';
    const endpoint = source.feedUrl || `https://hn.algolia.com/api/v1/search?tags=${tag}&hitsPerPage=40`;
    const res = await fetchSafeText(endpoint, { ...common, accept: 'application/json', userAgent: INTEL_BOT_UA });
    let data: any;
    try {
      data = JSON.parse(res.body);
    } catch {
      throw new IntelRadarError('PARSE_ERROR', 400);
    }
    const hits: any[] = Array.isArray(data?.hits) ? data.hits : [];
    const minScore = source.minScore ?? (source.kind === 'hn-frontpage' ? 80 : 25);
    const launchOnly = source.target === 'launch';
    const items: DiscoveredRawItem[] = [];
    for (const hit of hits) {
      if (typeof hit?.title !== 'string') continue;
      const points = Number(hit.points ?? 0);
      if (points < minScore && !(launchOnly && /^launch hn:/i.test(hit.title))) continue;
      if (launchOnly && !/^launch hn:/i.test(hit.title) && !/\b(launch|introducing|v\d|app|saas|startup|platform|tool)\b/i.test(hit.title)) {
        continue;
      }
      if (source.aiOnly && !AI_TERMS.test(hit.title)) continue;
      const url =
        (typeof hit.url === 'string' && canonicalItemUrl(hit.url)) ||
        canonicalItemUrl(`https://news.ycombinator.com/item?id=${hit.objectID}`);
      if (!url) continue;
      const comments = Number(hit.num_comments ?? 0);
      const storyText = typeof hit.story_text === 'string' ? htmlToText(hit.story_text) : '';
      items.push({
        title: clipText(hit.title, 220),
        url,
        summary: clipText(
          storyText || `Hacker News discussion (${points} points, ${comments} comments).`,
          420,
        ),
        publishedAt: isoDate(hit.created_at ?? hit.created_at_i),
        signalScore: points,
        commentCount: comments,
      });
    }
    items.sort((a, b) => (b.signalScore ?? 0) - (a.signalScore ?? 0));
    return { items: items.slice(0, max), httpStatus: res.status };
  }

  if (source.kind === 'reddit') {
    const sub = (source.target || '').replace(/^r\//i, '').trim();
    if (!/^[A-Za-z0-9_]{2,40}$/.test(sub)) throw new IntelRadarError('BAD_SUBREDDIT', 400);
    const jsonUrl = `https://www.reddit.com/r/${sub}/hot.json?limit=25`;
    const minScore = source.minScore ?? 15;
    try {
      const res = await fetchSafeText(jsonUrl, {
        ...common,
        accept: 'application/json',
        userAgent: INTEL_BROWSER_UA,
      });
      const parsed = JSON.parse(res.body);
      const children: any[] = Array.isArray(parsed?.data?.children) ? parsed.data.children : [];
      const items: DiscoveredRawItem[] = [];
      for (const child of children) {
        const post = child?.data;
        if (!post || post.stickied || typeof post.title !== 'string') continue;
        if (/^\[?(weekly|daily|monthly)\b|megathread/i.test(post.title)) continue;
        const score = Number(post.score ?? post.ups ?? 0);
        if (score < minScore) continue;
        const rawUrl =
          typeof post.url_overridden_by_dest === 'string' && post.url_overridden_by_dest
            ? post.url_overridden_by_dest
            : typeof post.permalink === 'string'
              ? `https://www.reddit.com${post.permalink}`
              : post.url;
        const url = typeof rawUrl === 'string' ? canonicalItemUrl(rawUrl) : null;
        if (!url) continue;
        const selfText = typeof post.selftext === 'string' ? htmlToText(post.selftext) : '';
        items.push({
          title: clipText(decodeEntities(post.title), 220),
          url,
          summary: clipText(
            selfText || `r/${sub} community post (${score} upvotes, ${Number(post.num_comments ?? 0)} comments).`,
            420,
          ),
          publishedAt: isoDate(post.created_utc),
          signalScore: score,
          commentCount: Number(post.num_comments ?? 0),
        });
      }
      items.sort((a, b) => (b.signalScore ?? 0) - (a.signalScore ?? 0));
      return { items: items.slice(0, max), httpStatus: res.status };
    } catch {
      // Graceful fallback to public .rss feed if .json fails or is rate-limited
      const rssUrl = `https://www.reddit.com/r/${sub}/top/.rss?t=day`;
      const res = await fetchSafeText(rssUrl, {
        ...common,
        accept: 'application/atom+xml, application/rss+xml, text/xml',
        userAgent: INTEL_BROWSER_UA,
      });
      if (!isFeedDocument(res.body)) throw new IntelRadarError('NOT_A_FEED', 400);
      const items = parseFeed(res.body)
        .filter(e => !/^\[?(weekly|daily|monthly)\b|megathread/i.test(e.title))
        .flatMap(entry => {
          const url = entry.url ? canonicalItemUrl(entry.url) : null;
          if (!url) return [];
          const clean = entry.text.replace(/submitted by\s+\/u\/\S+\s*(\[link\])?\s*(\[comments\])?/gi, '').trim();
          return [{
            title: clipText(entry.title, 220),
            url,
            summary: clipText(clean || `Top post from r/${sub}.`, 420),
            publishedAt: entry.publishedAt,
            signalScore: null,
            commentCount: null,
          }];
        });
      return { items: items.slice(0, max), httpStatus: res.status };
    }
  }

  if (source.kind === 'lobsters') {
    const endpoint = source.feedUrl || 'https://lobste.rs/hottest.json';
    const res = await fetchSafeText(endpoint, { ...common, accept: 'application/json', userAgent: INTEL_BOT_UA });
    let stories: unknown;
    try {
      stories = JSON.parse(res.body);
    } catch {
      throw new IntelRadarError('PARSE_ERROR', 400);
    }
    if (!Array.isArray(stories)) throw new IntelRadarError('PARSE_ERROR', 400);
    const minScore = source.minScore ?? 10;
    const items: DiscoveredRawItem[] = [];
    for (const s of stories as any[]) {
      if (typeof s?.title !== 'string') continue;
      const score = Number(s.score ?? 0);
      if (score < minScore) continue;
      const url = (typeof s.url === 'string' && s.url ? canonicalItemUrl(s.url) : null) ||
        (typeof s.comments_url === 'string' ? canonicalItemUrl(s.comments_url) : null);
      if (!url) continue;
      const tags = Array.isArray(s.tags) ? s.tags.filter((t: unknown): t is string => typeof t === 'string').join(', ') : '';
      const desc = typeof s.description === 'string' ? htmlToText(s.description) : '';
      items.push({
        title: clipText(s.title, 220),
        url,
        summary: clipText(desc || `Lobste.rs (${score} pts${tags ? ` · ${tags}` : ''}).`, 420),
        publishedAt: isoDate(s.created_at),
        signalScore: score,
        commentCount: Number(s.comment_count ?? 0),
      });
    }
    items.sort((a, b) => (b.signalScore ?? 0) - (a.signalScore ?? 0));
    return { items: items.slice(0, max), httpStatus: res.status };
  }

  if (source.kind === 'github-trending') {
    const weekAgo = new Date(opts.nowMs - 7 * 86_400_000).toISOString().slice(0, 10);
    const minStars = source.minScore ?? 150;
    const query = encodeURIComponent(`(topic:ai OR topic:llm OR topic:agent) pushed:>=${weekAgo} stars:>=${minStars}`);
    const endpoint = `https://api.github.com/search/repositories?q=${query}&sort=stars&order=desc&per_page=20`;
    const res = await fetchSafeText(endpoint, {
      ...common,
      accept: 'application/vnd.github+json',
      userAgent: INTEL_BOT_UA,
    });
    let data: any;
    try {
      data = JSON.parse(res.body);
    } catch {
      throw new IntelRadarError('PARSE_ERROR', 400);
    }
    const repos: any[] = Array.isArray(data?.items) ? data.items : [];
    const items: DiscoveredRawItem[] = [];
    for (const repo of repos) {
      if (typeof repo?.full_name !== 'string') continue;
      const url = typeof repo?.html_url === 'string' ? canonicalItemUrl(repo.html_url) : null;
      if (!url) continue;
      const stars = Number(repo.stargazers_count ?? 0);
      const desc = typeof repo.description === 'string' ? repo.description : '';
      const topics = Array.isArray(repo.topics) ? repo.topics.slice(0, 6).join(', ') : '';
      items.push({
        title: clipText(`${repo.full_name}${desc ? ` — ${desc}` : ''}`, 220),
        url,
        summary: clipText(`${desc || 'Open-source AI repository.'}${topics ? ` Topics: ${topics}.` : ''}`, 420),
        publishedAt: isoDate(repo.pushed_at ?? repo.created_at),
        signalScore: stars,
        commentCount: typeof repo.open_issues_count === 'number' ? repo.open_issues_count : null,
      });
    }
    return { items: items.slice(0, max), httpStatus: res.status };
  }

  if (source.kind === 'html-links') {
    const res = await fetchSafeText(source.url, {
      ...common,
      accept: 'text/html,application/xhtml+xml,*/*;q=0.8',
      userAgent: INTEL_BROWSER_UA,
    });
    const base = new URL(res.finalUrl);
    const prefix = source.target || '/';
    const page = extractPage(res.body, res.finalUrl);
    const seen = new Set<string>();
    const items: DiscoveredRawItem[] = [];
    for (const link of page.links) {
      const canonical = canonicalItemUrl(link.url, res.finalUrl);
      if (!canonical || seen.has(canonical)) continue;
      const u = new URL(canonical);
      if (u.hostname.replace(/^www\./, '') !== base.hostname.replace(/^www\./, '')) continue;
      if (prefix !== '/' && !(u.pathname + '/').startsWith(prefix)) continue;
      if (u.pathname === base.pathname || u.pathname === '/' || /\/(tag|tags|category|page|author)\b/i.test(u.pathname)) continue;
      const title = clipText(link.text, 200);
      if (title.length < 12) continue;
      seen.add(canonical);
      items.push({
        title,
        url: canonical,
        summary: `Published on ${source.name}.`,
        publishedAt: page.publishedAt,
        signalScore: null,
        commentCount: null,
      });
      if (items.length >= max) break;
    }
    return { items, httpStatus: res.status };
  }

  // Default: 'rss' or 'arxiv'
  const endpoint = source.feedUrl || source.url;
  const res = await fetchSafeText(endpoint, {
    ...common,
    accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml;q=0.9, */*;q=0.5',
    userAgent: INTEL_BOT_UA,
  });
  if (!isFeedDocument(res.body)) {
    throw new IntelRadarError('NOT_A_FEED', 400);
  }
  const parsed = parseFeed(res.body);
  const items: DiscoveredRawItem[] = [];
  for (const entry of parsed) {
    const url = entry.url ? canonicalItemUrl(entry.url, res.finalUrl) : null;
    if (!url) continue;
    if (source.aiOnly && !AI_TERMS.test(`${entry.title} ${entry.text.slice(0, 400)}`)) continue;
    items.push({
      title: clipText(entry.title, 220),
      url,
      summary: clipText(entry.text || `Published on ${source.name}.`, 420),
      publishedAt: entry.publishedAt,
      signalScore: null,
      commentCount: null,
    });
    if (items.length >= max) break;
  }
  return { items, httpStatus: res.status };
}

/* ───────────── Optional Non-Blocking Small-Model Enricher ───────────── */

async function trySmallModelEnrich(
  item: {
    title: string;
    summary: string;
    category: IntelCategory;
    sourceName: string;
    signalScore: number | null;
    tags: string[];
  },
  customEnricher?: IntelModelEnricher,
): Promise<IntelActionableInsight | null> {
  if (customEnricher) {
    try {
      const enriched = await customEnricher(item);
      if (enriched?.whyItMatters && enriched?.launchPlaybookTakeaway && enriched?.concreteAction) {
        return {
          whyItMatters: clipText(enriched.whyItMatters, 320),
          launchPlaybookTakeaway: clipText(enriched.launchPlaybookTakeaway, 320),
          concreteAction: clipText(enriched.concreteAction, 280),
          synthesizedBy: 'model',
        };
      }
    } catch {
      return null;
    }
  }
  return null;
}

/* ───────────── IntelRadarService (SQLite Persistence + Continuous Background Loop) ───────────── */

interface SourceRow {
  id: string;
  tenant_id: string;
  name: string;
  category: IntelCategory;
  kind: IntelSourceKind;
  url: string;
  feed_url: string | null;
  target: string | null;
  description: string;
  enabled: number;
  built_in: number;
  ai_only: number;
  min_score: number | null;
  max_items: number;
  last_fetched_at: string | null;
  last_status: IntelSourceHealthStatus;
  last_error: string | null;
  last_http_status: number | null;
  last_item_count: number;
  consecutive_errors: number;
  created_at: string;
}

interface ItemRow {
  id: string;
  tenant_id: string;
  canonical_hash: string;
  title_fingerprint: string;
  source_id: string;
  source_name: string;
  category: IntelCategory;
  title: string;
  url: string;
  summary: string;
  published_at: string | null;
  discovered_at: string;
  signal_score: number | null;
  comment_count: number | null;
  relevance_score: number;
  importance: IntelImportance;
  tags_json: string;
  insight_json: string;
  read_at: string | null;
  saved_library_id: string | null;
  dismissed_at: string | null;
}

function rowToSource(row: SourceRow): IntelSource {
  return {
    id: row.id,
    name: row.name,
    category: row.category,
    kind: row.kind,
    url: row.url,
    feedUrl: row.feed_url,
    target: row.target,
    description: row.description,
    enabled: row.enabled === 1,
    builtIn: row.built_in === 1,
    aiOnly: row.ai_only === 1,
    minScore: row.min_score,
    maxItems: row.max_items,
    lastFetchedAt: row.last_fetched_at,
    lastStatus: row.last_status,
    lastError: row.last_error,
    lastHttpStatus: row.last_http_status,
    lastItemCount: row.last_item_count,
    consecutiveErrors: row.consecutive_errors,
    createdAt: row.created_at,
  };
}

function rowToItem(row: ItemRow): IntelItem {
  let tags: string[] = [];
  let insight: IntelActionableInsight;
  try {
    tags = JSON.parse(row.tags_json) as string[];
  } catch {
    tags = [];
  }
  try {
    insight = JSON.parse(row.insight_json) as IntelActionableInsight;
  } catch {
    insight = synthesizeDeterministicInsight({
      title: row.title,
      summary: row.summary,
      category: row.category,
      sourceName: row.source_name,
      signalScore: row.signal_score,
      tags,
    });
  }
  return {
    id: row.id,
    canonicalHash: row.canonical_hash,
    sourceId: row.source_id,
    sourceName: row.source_name,
    category: row.category,
    title: row.title,
    url: row.url,
    summary: row.summary,
    publishedAt: row.published_at,
    discoveredAt: row.discovered_at,
    signalScore: row.signal_score,
    commentCount: row.comment_count,
    relevanceScore: row.relevance_score,
    importance: row.importance,
    tags,
    insight,
    readAt: row.read_at,
    savedLibraryId: row.saved_library_id,
    dismissedAt: row.dismissed_at,
  };
}

export interface AddCustomSourceInput {
  name?: string;
  url: string;
  category: IntelCategory;
  kind?: IntelSourceKind;
  target?: string | null;
  description?: string;
  aiOnly?: boolean;
}

export interface UpdateSourceInput {
  enabled?: boolean;
  name?: string;
  category?: IntelCategory;
  description?: string;
  aiOnly?: boolean;
}

export interface ScanOptions {
  sourceIds?: string[];
  category?: IntelCategory;
}

export interface ScanReceipt {
  accepted: boolean;
  alreadyScanning: boolean;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  summary: IntelScanSummary;
  breaking: IntelItem[];
}

export class IntelRadarService {
  readonly tenantId: string;
  private readonly fetcher: IntelFetcher;
  private readonly customFetcherProvided: boolean;
  private readonly dnsLookup: (hostname: string) => Promise<string[]>;
  private readonly now: () => number;
  private readonly timeoutMs: number;
  private readonly concurrency: number;
  private readonly enricher?: IntelModelEnricher;
  private readonly demo: boolean;
  private timer: ReturnType<typeof setInterval> | null = null;
  private inFlightScan: Promise<ScanReceipt> | null = null;

  constructor(readonly db: DatabaseSync, options: IntelRadarOptions = {}) {
    this.tenantId = options.tenantId?.trim() || 'local';
    this.customFetcherProvided = Boolean(options.fetch);
    this.fetcher = options.fetch ?? ((url, init) => fetch(url, init));
    this.dnsLookup = options.dnsLookup ?? defaultDnsLookup;
    this.now = options.now ?? (() => Date.now());
    this.timeoutMs = options.timeoutMs ?? INTEL_SOURCE_TIMEOUT_MS;
    this.concurrency = Math.max(1, options.concurrency ?? DEFAULT_CONCURRENCY);
    this.enricher = options.enricher;
    this.demo = Boolean(options.demo);

    this.initSchema();
    this.seedBuiltinSources();
    if (this.demo) this.seedDemoItemsIfEmpty();
  }

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS intel_sources (
        tenant_id TEXT NOT NULL DEFAULT 'local',
        id TEXT NOT NULL,
        name TEXT NOT NULL,
        category TEXT NOT NULL,
        kind TEXT NOT NULL,
        url TEXT NOT NULL,
        feed_url TEXT,
        target TEXT,
        description TEXT NOT NULL DEFAULT '',
        enabled INTEGER NOT NULL DEFAULT 1,
        built_in INTEGER NOT NULL DEFAULT 0,
        ai_only INTEGER NOT NULL DEFAULT 0,
        min_score INTEGER,
        max_items INTEGER NOT NULL DEFAULT 8,
        last_fetched_at TEXT,
        last_status TEXT NOT NULL DEFAULT 'never',
        last_error TEXT,
        last_http_status INTEGER,
        last_item_count INTEGER NOT NULL DEFAULT 0,
        consecutive_errors INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        PRIMARY KEY (tenant_id, id)
      );
      CREATE INDEX IF NOT EXISTS idx_intel_sources_tenant_cat ON intel_sources(tenant_id, category, enabled);

      CREATE TABLE IF NOT EXISTS intel_items (
        tenant_id TEXT NOT NULL DEFAULT 'local',
        id TEXT NOT NULL,
        canonical_hash TEXT NOT NULL,
        title_fingerprint TEXT NOT NULL,
        source_id TEXT NOT NULL,
        source_name TEXT NOT NULL,
        category TEXT NOT NULL,
        title TEXT NOT NULL,
        url TEXT NOT NULL,
        summary TEXT NOT NULL,
        published_at TEXT,
        discovered_at TEXT NOT NULL,
        signal_score INTEGER,
        comment_count INTEGER,
        relevance_score REAL NOT NULL,
        importance TEXT NOT NULL,
        tags_json TEXT NOT NULL,
        insight_json TEXT NOT NULL,
        read_at TEXT,
        saved_library_id TEXT,
        dismissed_at TEXT,
        PRIMARY KEY (tenant_id, id),
        UNIQUE (tenant_id, canonical_hash)
      );
      CREATE INDEX IF NOT EXISTS idx_intel_items_tenant_discovered ON intel_items(tenant_id, discovered_at DESC);
      CREATE INDEX IF NOT EXISTS idx_intel_items_tenant_importance ON intel_items(tenant_id, importance, discovered_at DESC);
      CREATE INDEX IF NOT EXISTS idx_intel_items_tenant_category ON intel_items(tenant_id, category, discovered_at DESC);

      CREATE TABLE IF NOT EXISTS intel_settings (
        tenant_id TEXT NOT NULL DEFAULT 'local',
        key TEXT NOT NULL,
        value TEXT NOT NULL,
        PRIMARY KEY (tenant_id, key)
      );
    `);
  }

  private seedBuiltinSources(): void {
    const nowIso = new Date(this.now()).toISOString();
    const insert = this.db.prepare(`
      INSERT OR IGNORE INTO intel_sources (
        tenant_id, id, name, category, kind, url, feed_url, target, description,
        enabled, built_in, ai_only, min_score, max_items, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)
    `);
    for (const seed of BUILTIN_INTEL_SOURCES) {
      insert.run(
        this.tenantId,
        seed.id,
        seed.name,
        seed.category,
        seed.kind,
        seed.url,
        seed.feedUrl,
        seed.target ?? null,
        seed.description,
        seed.enabledByDefault === false ? 0 : 1,
        seed.aiOnly ? 1 : 0,
        seed.minScore ?? null,
        seed.maxItems ?? 8,
        nowIso,
      );
    }
  }

  private seedDemoItemsIfEmpty(): void {
    const existing = this.db
      .prepare('SELECT COUNT(*) AS n FROM intel_items WHERE tenant_id = ?')
      .get(this.tenantId) as { n: number };
    if (existing.n > 0) return;

    const nowMs = this.now();
    const samples: Array<{
      sourceId: string;
      sourceName: string;
      category: IntelCategory;
      title: string;
      url: string;
      summary: string;
      hoursAgo: number;
      signalScore: number;
      commentCount: number;
    }> = [
      {
        sourceId: 'intel-hf-daily-papers',
        sourceName: 'Hugging Face Daily Papers',
        category: 'ai-papers',
        title: 'Verifiable Tool-Use RLVR Improves Small Coding Agents by 24%',
        url: 'https://arxiv.org/abs/2612.01042',
        summary: 'Training a 14B model with verifiable execution rewards outperforms larger baselines on multi-file tool benchmarks.',
        hoursAgo: 2,
        signalScore: 92,
        commentCount: 18,
      },
      {
        sourceId: 'intel-launch-hn',
        sourceName: 'Launch HN',
        category: 'launches-startups',
        title: 'Launch HN: Interactive Changelog & Release Notes for Dev Products',
        url: 'https://news.ycombinator.com/item?id=42900001',
        summary: 'Founder breakdown of launching with live interactive sandbox embeds, achieving 19% visitor-to-signup conversion on launch day.',
        hoursAgo: 3,
        signalScore: 215,
        commentCount: 94,
      },
      {
        sourceId: 'intel-first-round-review',
        sourceName: 'First Round Review',
        category: 'founder-gtm',
        title: 'The Multi-Wave Product Launch Playbook: Turning Launch Week into Repeatable Pipeline',
        url: 'https://review.firstround.com/multi-wave-product-launch-playbook',
        summary: 'How technical founders sequence Show HN, niche subreddits, Product Hunt, and direct customer demos over 14 days.',
        hoursAgo: 5,
        signalScore: 140,
        commentCount: 32,
      },
      {
        sourceId: 'intel-hn-show',
        sourceName: 'Show HN',
        category: 'tech-builders',
        title: 'Show HN: Local-First MCP Benchmark Runner with Zero Cloud Dependencies',
        url: 'https://github.com/example/local-mcp-bench',
        summary: 'Single binary to evaluate tool-calling latency and reliability across local and frontier models.',
        hoursAgo: 4,
        signalScore: 184,
        commentCount: 61,
      },
    ];

    for (const s of samples) {
      const publishedAt = new Date(nowMs - s.hoursAgo * 3_600_000).toISOString();
      const scored = scoreIntelItem({
        title: s.title,
        summary: s.summary,
        category: s.category,
        sourceId: s.sourceId,
        signalScore: s.signalScore,
        commentCount: s.commentCount,
        publishedAt,
        nowMs,
      });
      const insight = synthesizeDeterministicInsight({
        title: s.title,
        summary: s.summary,
        category: s.category,
        sourceName: s.sourceName,
        signalScore: s.signalScore,
        tags: scored.tags,
      });
      this.upsertItem({
        sourceId: s.sourceId,
        sourceName: s.sourceName,
        category: s.category,
        title: s.title,
        url: s.url,
        summary: s.summary,
        publishedAt,
        discoveredAt: new Date(nowMs).toISOString(),
        signalScore: s.signalScore,
        commentCount: s.commentCount,
        relevanceScore: scored.relevanceScore,
        importance: scored.importance,
        tags: scored.tags,
        insight,
      });
    }
  }

  private getSetting<T>(key: string, fallback: T): T {
    const row = this.db
      .prepare('SELECT value FROM intel_settings WHERE tenant_id = ? AND key = ?')
      .get(this.tenantId, key) as { value: string } | undefined;
    if (!row) return fallback;
    try {
      return JSON.parse(row.value) as T;
    } catch {
      return fallback;
    }
  }

  private setSetting(key: string, value: unknown): void {
    this.db
      .prepare(
        'INSERT INTO intel_settings (tenant_id, key, value) VALUES (?, ?, ?) ON CONFLICT(tenant_id, key) DO UPDATE SET value = excluded.value',
      )
      .run(this.tenantId, key, JSON.stringify(value));
  }

  /* ───────────── Settings & Background Scheduler ───────────── */

  status(): IntelRadarStatus {
    const paused = this.getSetting<boolean>('paused', false);
    const intervalMinutes = this.getSetting<number>('intervalMinutes', DEFAULT_INTEL_SCAN_INTERVAL_MINUTES);
    const lastScanAt = this.getSetting<string | null>('lastScanAt', null);
    const lastScanDurationMs = this.getSetting<number | null>('lastScanDurationMs', null);
    const lastScanSummary = this.getSetting<IntelScanSummary | null>('lastScanSummary', null);
    const nextScanAt =
      !paused && lastScanAt
        ? new Date(Date.parse(lastScanAt) + intervalMinutes * 60_000).toISOString()
        : !paused
          ? new Date(this.now() + intervalMinutes * 60_000).toISOString()
          : null;
    return {
      paused,
      intervalMinutes,
      scanning: this.inFlightScan !== null,
      lastScanAt,
      nextScanAt,
      lastScanDurationMs,
      lastScanSummary,
    };
  }

  updateConfig(patch: { paused?: boolean; intervalMinutes?: number }): IntelRadarStatus {
    if (patch.paused !== undefined) this.setSetting('paused', Boolean(patch.paused));
    if (patch.intervalMinutes !== undefined) {
      const clamped = Math.max(5, Math.min(720, Math.round(patch.intervalMinutes)));
      this.setSetting('intervalMinutes', clamped);
    }
    if (this.timer) {
      this.stopBackgroundLoop();
      if (!this.status().paused) this.startBackgroundLoop();
    }
    return this.status();
  }

  startBackgroundLoop(): void {
    if (
      this.timer ||
      this.demo ||
      process.env.MASTER_BOARD_NO_JOBS ||
      process.env.NODE_TEST_CONTEXT ||
      process.execArgv.includes('--test')
    ) {
      return;
    }
    const cfg = this.status();
    if (cfg.paused) return;
    const intervalMs = Math.max(5, cfg.intervalMinutes) * 60_000;
    this.timer = setInterval(() => {
      try {
        if (this.status().paused || this.inFlightScan) return;
        void this.scan().catch(() => undefined);
      } catch {
        // DB closed or disposed (e.g. tenant eviction): stop timer cleanly so no unhandled rejection fires.
        this.stopBackgroundLoop();
      }
    }, intervalMs);
    this.timer.unref?.();
  }

  isBackgroundLoopActive(): boolean {
    return this.timer !== null;
  }

  stopBackgroundLoop(): void {
    if (!this.timer) return;
    clearInterval(this.timer);
    this.timer = null;
  }

  /* ───────────── Sources CRUD ───────────── */

  listSources(): IntelSource[] {
    const rows = this.db
      .prepare('SELECT * FROM intel_sources WHERE tenant_id = ? ORDER BY category ASC, built_in DESC, name ASC')
      .all(this.tenantId) as unknown as SourceRow[];
    return rows.map(rowToSource);
  }

  getSource(id: string): IntelSource | null {
    const row = this.db
      .prepare('SELECT * FROM intel_sources WHERE tenant_id = ? AND id = ?')
      .get(this.tenantId, id) as unknown as SourceRow | undefined;
    return row ? rowToSource(row) : null;
  }

  addCustomSource(input: AddCustomSourceInput): IntelSource {
    const customCount = (
      this.db
        .prepare('SELECT COUNT(*) AS n FROM intel_sources WHERE tenant_id = ? AND built_in = 0')
        .get(this.tenantId) as { n: number }
    ).n;
    if (customCount >= MAX_CUSTOM_SOURCES) {
      throw new IntelRadarError('INTEL_SOURCE_LIMIT', 409, 'Custom source limit reached.');
    }

    const rawUrl = input.url.trim();
    let kind: IntelSourceKind = input.kind ?? 'rss';
    let url = '';
    let feedUrl: string | null = null;
    let target: string | null = input.target?.trim() || null;
    let inferredName = input.name?.trim() || '';

    // Support direct subreddit shorthand: "r/LocalLLaMA" or "https://www.reddit.com/r/LocalLLaMA"
    const subShorthand = rawUrl.match(/^\/?r\/([A-Za-z0-9_]{2,40})\/?$/i);
    const redditUrlMatch = rawUrl.match(/^https:\/\/(?:www\.|old\.)?reddit\.com\/r\/([A-Za-z0-9_]{2,40})/i);

    if (subShorthand || redditUrlMatch || kind === 'reddit') {
      const sub = (subShorthand?.[1] || redditUrlMatch?.[1] || target || '').replace(/^r\//i, '').trim();
      if (!/^[A-Za-z0-9_]{2,40}$/.test(sub)) {
        throw new IntelRadarError('INTEL_INVALID_SUBREDDIT', 400, 'Subreddit name must be alphanumeric/underscore.');
      }
      kind = 'reddit';
      target = sub;
      url = `https://www.reddit.com/r/${sub}/`;
      feedUrl = `https://www.reddit.com/r/${sub}/hot.json?limit=20`;
      if (!inferredName) inferredName = `Reddit: r/${sub}`;
    } else {
      const safe = validateSafePublicUrl(rawUrl);
      const parsed = new URL(safe);
      if (parsed.hostname.replace(/^www\./, '') === 'arxiv.org' && /rss|export/.test(safe)) {
        kind = 'arxiv';
      }
      url = safe;
      feedUrl = kind === 'html-links' ? null : safe;
      if (!inferredName) {
        inferredName = parsed.hostname.replace(/^www\./, '');
      }
    }

    if (PRIVATE_ROUTINE.test(inferredName) || safeWorkflowText(inferredName).redacted) {
      throw new IntelRadarError('INTEL_SOURCE_PRIVATE_REFUSED', 400, 'Private text is not allowed.');
    }
    const description = clipText(input.description?.trim() || 'Custom intelligence source.', 240);
    if (PRIVATE_ROUTINE.test(description) || safeWorkflowText(description).redacted) {
      throw new IntelRadarError('INTEL_SOURCE_PRIVATE_REFUSED', 400, 'Private text is not allowed.');
    }

    const dupHash = canonicalUrlHash(feedUrl ?? url);
    const existing = this.listSources().find(s => canonicalUrlHash(s.feedUrl ?? s.url) === dupHash);
    if (existing) {
      throw new IntelRadarError('INTEL_SOURCE_DUPLICATE', 409, `Source already exists (${existing.name}).`);
    }

    const id = `custom-${dupHash.slice(0, 16)}`;
    const nowIso = new Date(this.now()).toISOString();
    this.db
      .prepare(`
        INSERT INTO intel_sources (
          tenant_id, id, name, category, kind, url, feed_url, target, description,
          enabled, built_in, ai_only, min_score, max_items, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 0, ?, NULL, 8, ?)
      `)
      .run(
        this.tenantId,
        id,
        clipText(inferredName, 100),
        input.category,
        kind,
        url,
        feedUrl,
        target,
        description,
        input.aiOnly ? 1 : 0,
        nowIso,
      );

    return this.getSource(id)!;
  }

  updateSource(id: string, patch: UpdateSourceInput): IntelSource {
    const existing = this.getSource(id);
    if (!existing) throw new IntelRadarError('INTEL_SOURCE_NOT_FOUND', 404, 'Source not found.');

    const nextEnabled = patch.enabled !== undefined ? (patch.enabled ? 1 : 0) : existing.enabled ? 1 : 0;
    const nextName = patch.name !== undefined ? clipText(patch.name.trim(), 100) : existing.name;
    const nextCategory = patch.category ?? existing.category;
    const nextDescription = patch.description !== undefined ? clipText(patch.description.trim(), 240) : existing.description;
    const nextAiOnly = patch.aiOnly !== undefined ? (patch.aiOnly ? 1 : 0) : existing.aiOnly ? 1 : 0;

    if (!nextName || PRIVATE_ROUTINE.test(nextName) || safeWorkflowText(nextName).redacted) {
      throw new IntelRadarError('INTEL_SOURCE_INVALID_NAME', 400);
    }

    this.db
      .prepare(`
        UPDATE intel_sources
        SET enabled = ?, name = ?, category = ?, description = ?, ai_only = ?
        WHERE tenant_id = ? AND id = ?
      `)
      .run(nextEnabled, nextName, nextCategory, nextDescription, nextAiOnly, this.tenantId, id);

    return this.getSource(id)!;
  }

  removeSource(id: string): { removed: boolean; id: string } {
    const existing = this.getSource(id);
    if (!existing) throw new IntelRadarError('INTEL_SOURCE_NOT_FOUND', 404, 'Source not found.');
    if (existing.builtIn) {
      throw new IntelRadarError('CANNOT_DELETE_BUILTIN', 400, 'Built-in sources can be disabled via toggle rather than deleted.');
    }
    this.db.prepare('DELETE FROM intel_sources WHERE tenant_id = ? AND id = ?').run(this.tenantId, id);
    return { removed: true, id };
  }

  private recordSourceHealth(
    id: string,
    status: IntelSourceHealthStatus,
    httpStatus: number | null,
    itemCount: number,
    error: string | null,
    fetchedAt: string,
  ): void {
    this.db
      .prepare(`
        UPDATE intel_sources
        SET last_fetched_at = ?,
            last_status = ?,
            last_http_status = ?,
            last_item_count = ?,
            last_error = ?,
            consecutive_errors = CASE WHEN ? = 'error' THEN consecutive_errors + 1 ELSE 0 END
        WHERE tenant_id = ? AND id = ?
      `)
      .run(fetchedAt, status, httpStatus, itemCount, error, status, this.tenantId, id);
  }

  /* ───────────── Items Persistence & Deduplication ───────────── */

  private upsertItem(input: {
    sourceId: string;
    sourceName: string;
    category: IntelCategory;
    title: string;
    url: string;
    summary: string;
    publishedAt: string | null;
    discoveredAt: string;
    signalScore: number | null;
    commentCount: number | null;
    relevanceScore: number;
    importance: IntelImportance;
    tags: string[];
    insight: IntelActionableInsight;
  }): { kind: 'added' | 'updated' | 'duplicate'; item: IntelItem } {
    const canonicalHash = canonicalUrlHash(input.url);
    const fp = titleFingerprint(input.title);

    // 1. Exact canonical URL match
    const byHash = this.db
      .prepare('SELECT * FROM intel_items WHERE tenant_id = ? AND canonical_hash = ?')
      .get(this.tenantId, canonicalHash) as unknown as ItemRow | undefined;

    if (byHash) {
      const existing = rowToItem(byHash);
      const shouldUpgrade =
        input.relevanceScore > existing.relevanceScore ||
        (input.signalScore ?? 0) > (existing.signalScore ?? 0);
      if (!shouldUpgrade) return { kind: 'duplicate', item: existing };

      const mergedTags = [...new Set([...existing.tags, ...input.tags])].slice(0, 5);
      const nextImportance: IntelImportance =
        existing.importance === 'breaking' || input.importance === 'breaking'
          ? 'breaking'
          : existing.importance === 'high' || input.importance === 'high'
            ? 'high'
            : 'normal';

      this.db
        .prepare(`
          UPDATE intel_items
          SET signal_score = ?, comment_count = ?, relevance_score = ?, importance = ?, tags_json = ?, insight_json = ?
          WHERE tenant_id = ? AND id = ?
        `)
        .run(
          Math.max(existing.signalScore ?? 0, input.signalScore ?? 0) || null,
          Math.max(existing.commentCount ?? 0, input.commentCount ?? 0) || null,
          Math.max(existing.relevanceScore, input.relevanceScore),
          nextImportance,
          JSON.stringify(mergedTags),
          JSON.stringify(input.insight.synthesizedBy === 'model' ? input.insight : existing.insight),
          this.tenantId,
          existing.id,
        );
      return { kind: 'updated', item: this.getItem(existing.id)! };
    }

    // 2. Near-duplicate title match among recent 250 items
    if (fp) {
      const recent = this.db
        .prepare('SELECT * FROM intel_items WHERE tenant_id = ? ORDER BY discovered_at DESC LIMIT 250')
        .all(this.tenantId) as unknown as ItemRow[];
      for (const row of recent) {
        if (titleJaccard(row.title_fingerprint, fp) >= TITLE_DEDUP_SIMILARITY) {
          const existing = rowToItem(row);
          if ((input.signalScore ?? 0) > (existing.signalScore ?? 0)) {
            this.db
              .prepare('UPDATE intel_items SET signal_score = ?, relevance_score = ? WHERE tenant_id = ? AND id = ?')
              .run(input.signalScore, Math.max(existing.relevanceScore, input.relevanceScore), this.tenantId, existing.id);
            return { kind: 'updated', item: this.getItem(existing.id)! };
          }
          return { kind: 'duplicate', item: existing };
        }
      }
    }

    const id = `intel:${canonicalHash.slice(0, 16)}`;
    this.db
      .prepare(`
        INSERT INTO intel_items (
          tenant_id, id, canonical_hash, title_fingerprint, source_id, source_name, category,
          title, url, summary, published_at, discovered_at, signal_score, comment_count,
          relevance_score, importance, tags_json, insight_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        this.tenantId,
        id,
        canonicalHash,
        fp,
        input.sourceId,
        input.sourceName,
        input.category,
        input.title,
        input.url,
        input.summary,
        input.publishedAt,
        input.discoveredAt,
        input.signalScore,
        input.commentCount,
        input.relevanceScore,
        input.importance,
        JSON.stringify(input.tags),
        JSON.stringify(input.insight),
      );
    return { kind: 'added', item: this.getItem(id)! };
  }

  getItem(id: string): IntelItem | null {
    const row = this.db
      .prepare('SELECT * FROM intel_items WHERE tenant_id = ? AND id = ?')
      .get(this.tenantId, id) as unknown as ItemRow | undefined;
    return row ? rowToItem(row) : null;
  }

  markRead(id: string, read = true): IntelItem {
    const existing = this.getItem(id);
    if (!existing) throw new IntelRadarError('INTEL_ITEM_NOT_FOUND', 404, 'Radar item not found.');
    const readAt = read ? new Date(this.now()).toISOString() : null;
    this.db
      .prepare('UPDATE intel_items SET read_at = ? WHERE tenant_id = ? AND id = ?')
      .run(readAt, this.tenantId, id);
    return this.getItem(id)!;
  }

  markDismissed(id: string, dismissed = true): IntelItem {
    const existing = this.getItem(id);
    if (!existing) throw new IntelRadarError('INTEL_ITEM_NOT_FOUND', 404, 'Radar item not found.');
    const dismissedAt = dismissed ? new Date(this.now()).toISOString() : null;
    this.db
      .prepare('UPDATE intel_items SET dismissed_at = ? WHERE tenant_id = ? AND id = ?')
      .run(dismissedAt, this.tenantId, id);
    return this.getItem(id)!;
  }

  setSavedLibraryId(id: string, libraryPageId: string): IntelItem {
    const existing = this.getItem(id);
    if (!existing) throw new IntelRadarError('INTEL_ITEM_NOT_FOUND', 404, 'Radar item not found.');
    this.db
      .prepare('UPDATE intel_items SET saved_library_id = ? WHERE tenant_id = ? AND id = ?')
      .run(libraryPageId, this.tenantId, id);
    return this.getItem(id)!;
  }

  /**
   * Returns items marked read on a given YYYY-MM-DD day, ready for the Evening 30-Min Learning Block.
   */
  listReadItemsForDay(day: string): IntelItem[] {
    const rows = this.db
      .prepare(`
        SELECT * FROM intel_items
        WHERE tenant_id = ? AND read_at IS NOT NULL AND substr(read_at, 1, 10) = ?
        ORDER BY relevance_score DESC, read_at DESC
        LIMIT 30
      `)
      .all(this.tenantId, day) as unknown as ItemRow[];
    return rows.map(rowToItem);
  }

  /* ───────────── Continuous Scan Execution ───────────── */

  async scan(options: ScanOptions = {}): Promise<ScanReceipt> {
    if (this.inFlightScan) {
      const existing = await this.inFlightScan;
      return { ...existing, alreadyScanning: true };
    }
    const task = this.executeScan(options);
    this.inFlightScan = task;
    try {
      return await task;
    } finally {
      this.inFlightScan = null;
    }
  }

  private async executeScan(options: ScanOptions): Promise<ScanReceipt> {
    const startedMs = this.now();
    const startedAt = new Date(startedMs).toISOString();

    let targets = this.listSources().filter(s => s.enabled);
    if (options.sourceIds?.length) {
      const wanted = new Set(options.sourceIds);
      targets = targets.filter(s => wanted.has(s.id));
    }
    if (options.category) {
      targets = targets.filter(s => s.category === options.category);
    }

    const summary: IntelScanSummary = {
      sourcesScanned: targets.length,
      sourcesOk: 0,
      sourcesEmpty: 0,
      sourcesFailed: 0,
      itemsDiscovered: 0,
      itemsAdded: 0,
      itemsUpdated: 0,
      breakingFound: 0,
    };

    const breakingNew: IntelItem[] = [];
    const candidatesToEnrich: IntelItem[] = [];

    let cursor = 0;
    const workerCount = Math.min(this.concurrency, Math.max(1, targets.length));

    await Promise.all(
      Array.from({ length: workerCount }, async () => {
        while (cursor < targets.length) {
          const source = targets[cursor++];
          const fetchedAt = new Date(this.now()).toISOString();
          try {
            const { items, httpStatus } = await fetchSourceItems(source, {
              fetcher: this.fetcher,
              dnsLookup: this.dnsLookup,
              // Enforce live DNS SSRF checks on custom sources when using real network fetch
              enforceDns: !this.customFetcherProvided && !source.builtIn,
              timeoutMs: this.timeoutMs,
              nowMs: this.now(),
            });

            if (items.length === 0) {
              summary.sourcesEmpty += 1;
              this.recordSourceHealth(source.id, 'empty', httpStatus, 0, null, fetchedAt);
              continue;
            }

            summary.sourcesOk += 1;
            summary.itemsDiscovered += items.length;
            this.recordSourceHealth(source.id, 'ok', httpStatus, items.length, null, fetchedAt);

            for (const raw of items) {
              const scored = scoreIntelItem({
                title: raw.title,
                summary: raw.summary,
                category: source.category,
                sourceId: source.id,
                signalScore: raw.signalScore,
                commentCount: raw.commentCount,
                publishedAt: raw.publishedAt,
                nowMs: this.now(),
              });
              const insight = synthesizeDeterministicInsight({
                title: raw.title,
                summary: raw.summary,
                category: source.category,
                sourceName: source.name,
                signalScore: raw.signalScore,
                tags: scored.tags,
              });
              const result = this.upsertItem({
                sourceId: source.id,
                sourceName: source.name,
                category: source.category,
                title: raw.title,
                url: raw.url,
                summary: raw.summary,
                publishedAt: raw.publishedAt,
                discoveredAt: fetchedAt,
                signalScore: raw.signalScore,
                commentCount: raw.commentCount,
                relevanceScore: scored.relevanceScore,
                importance: scored.importance,
                tags: scored.tags,
                insight,
              });
              if (result.kind === 'added') {
                summary.itemsAdded += 1;
                if (result.item.importance === 'breaking') {
                  summary.breakingFound += 1;
                  breakingNew.push(result.item);
                }
                if (result.item.importance !== 'normal' && this.enricher) {
                  candidatesToEnrich.push(result.item);
                }
              } else if (result.kind === 'updated') {
                summary.itemsUpdated += 1;
              }
            }
          } catch (error) {
            summary.sourcesFailed += 1;
            const code = error instanceof IntelRadarError ? error.code : 'FETCH_FAILED';
            const httpStatus =
              error instanceof IntelRadarError && typeof (error as { httpStatus?: number }).httpStatus === 'number'
                ? (error as { httpStatus?: number }).httpStatus!
                : null;
            this.recordSourceHealth(source.id, 'error', httpStatus, 0, code, fetchedAt);
          }
        }
      }),
    );

    // Optional bounded small-model enrichment on top 3 breaking/high items (never blocks or fails scan)
    if (this.enricher && candidatesToEnrich.length > 0) {
      const top = candidatesToEnrich
        .sort((a, b) => b.relevanceScore - a.relevanceScore)
        .slice(0, 3);
      for (const item of top) {
        const enriched = await trySmallModelEnrich(
          {
            title: item.title,
            summary: item.summary,
            category: item.category,
            sourceName: item.sourceName,
            signalScore: item.signalScore,
            tags: item.tags,
          },
          this.enricher,
        );
        if (enriched) {
          this.db
            .prepare('UPDATE intel_items SET insight_json = ? WHERE tenant_id = ? AND id = ?')
            .run(JSON.stringify(enriched), this.tenantId, item.id);
        }
      }
    }

    const finishedMs = this.now();
    const finishedAt = new Date(finishedMs).toISOString();
    const durationMs = Math.max(0, finishedMs - startedMs);

    this.setSetting('lastScanAt', finishedAt);
    this.setSetting('lastScanDurationMs', durationMs);
    this.setSetting('lastScanSummary', summary);

    return {
      accepted: true,
      alreadyScanning: false,
      startedAt,
      finishedAt,
      durationMs,
      summary,
      breaking: breakingNew.slice(0, 10),
    };
  }

  /* ───────────── Radar Query & Snapshot ───────────── */

  snapshot(query: {
    category?: IntelCategory;
    importance?: IntelImportance;
    unreadOnly?: boolean;
    limit?: number;
  } = {}): IntelRadarSnapshot {
    const limit = Math.max(1, Math.min(200, query.limit ?? 80));
    const sources = this.listSources();

    const allVisibleRows = this.db
      .prepare(`
        SELECT * FROM intel_items
        WHERE tenant_id = ? AND dismissed_at IS NULL
        ORDER BY
          CASE importance WHEN 'breaking' THEN 0 WHEN 'high' THEN 1 ELSE 2 END ASC,
          relevance_score DESC,
          discovered_at DESC
        LIMIT 300
      `)
      .all(this.tenantId) as unknown as ItemRow[];

    const allItems = allVisibleRows.map(rowToItem);

    const byCategory: Record<IntelCategory, number> = {
      'ai-papers': 0,
      'tech-builders': 0,
      'launches-startups': 0,
      'founder-gtm': 0,
    };
    let unread = 0;
    let breakingCount = 0;
    let highCount = 0;
    for (const item of allItems) {
      if (item.category in byCategory) byCategory[item.category] += 1;
      if (!item.readAt) unread += 1;
      if (item.importance === 'breaking') breakingCount += 1;
      if (item.importance === 'high') highCount += 1;
    }

    const breaking = allItems.filter(i => i.importance === 'breaking').slice(0, 8);

    const filtered = allItems
      .filter(item => {
        if (query.category && item.category !== query.category) return false;
        if (query.importance && item.importance !== query.importance) return false;
        if (query.unreadOnly && item.readAt !== null) return false;
        return true;
      })
      .slice(0, limit);

    return {
      now: new Date(this.now()).toISOString(),
      status: this.status(),
      counts: {
        total: allItems.length,
        unread,
        breaking: breakingCount,
        high: highCount,
        byCategory,
        activeSources: sources.filter(s => s.enabled).length,
        totalSources: sources.length,
        failingSources: sources.filter(s => s.enabled && s.lastStatus === 'error').length,
      },
      breaking,
      items: filtered,
      sources,
    };
  }
}

/* ───────────── Morning Brief Integration Helper ───────────── */

/**
 * Loads recent high-signal items discovered by the Continuous Radar so the Morning Brief
 * pipeline can incorporate breaking/high-value discoveries seamlessly.
 */
export function loadIntelItemsForMorningBrief(
  db: DatabaseSync,
  sinceIso: string,
  limit = 20,
  tenantId = 'local',
): Array<{
  id: string;
  sourceId: string;
  url: string;
  title: string;
  publishedAt: string | null;
  text: string;
  signal: number | null;
  scope: 'excerpt';
}> {
  try {
    const exists = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='intel_items'").get();
    if (!exists) return [];
    const rows = db
      .prepare(`
        SELECT * FROM intel_items
        WHERE tenant_id = ?
          AND dismissed_at IS NULL
          AND discovered_at >= ?
          AND importance IN ('breaking', 'high')
        ORDER BY relevance_score DESC, discovered_at DESC
        LIMIT ?
      `)
      .all(tenantId, sinceIso, limit) as unknown as ItemRow[];
    return rows.map(row => {
      const item = rowToItem(row);
      return {
        id: item.canonicalHash,
        sourceId: item.sourceId,
        url: item.url,
        title: item.title,
        publishedAt: item.publishedAt,
        text: `${item.summary}\nWhy it matters: ${item.insight.whyItMatters}\nLaunch playbook: ${item.insight.launchPlaybookTakeaway}\nAction: ${item.insight.concreteAction}`,
        signal: item.signalScore,
        scope: 'excerpt' as const,
      };
    });
  } catch {
    return [];
  }
}

/* ───────────── Hono Route Registration (1-line mount for Integrator) ───────────── */

const isObserverRequest = (c: Context): boolean =>
  c.req.query('observer') === '1' || /(?:^|;\s*)mb_observer=1(?:;|$)/.test(c.req.header('cookie') ?? '');

const CategorySchema = z.enum(['ai-papers', 'tech-builders', 'launches-startups', 'founder-gtm']);
const SourceKindSchema = z.enum([
  'rss',
  'hf-daily-papers',
  'arxiv',
  'hn-frontpage',
  'hn-show',
  'reddit',
  'lobsters',
  'github-trending',
  'html-links',
]);

const AddSourceSchema = z
  .object({
    name: z.string().trim().max(100).optional(),
    url: z.string().trim().min(2).max(2000),
    category: CategorySchema,
    kind: SourceKindSchema.optional(),
    target: z.string().trim().max(120).nullable().optional(),
    description: z.string().trim().max(240).optional(),
    aiOnly: z.boolean().optional(),
  })
  .strict();

const UpdateSourceSchema = z
  .object({
    enabled: z.boolean().optional(),
    name: z.string().trim().min(1).max(100).optional(),
    category: CategorySchema.optional(),
    description: z.string().trim().max(240).optional(),
    aiOnly: z.boolean().optional(),
  })
  .strict();

const ConfigPatchSchema = z
  .object({
    paused: z.boolean().optional(),
    intervalMinutes: z.number().int().min(5).max(720).optional(),
  })
  .strict();

const ScanBodySchema = z
  .object({
    sourceIds: z.array(z.string().min(1).max(100)).max(50).optional(),
    category: CategorySchema.optional(),
  })
  .strict();

const serviceInstances = new WeakMap<BoardService, IntelRadarService>();

export interface RegisterIntelRadarOptions extends IntelRadarOptions {
  /** Set true in tests to prevent starting the 45-min background timer. */
  disableBackgroundLoop?: boolean;
}

function handleIntelError(c: Context, error: unknown): Response {
  if (error instanceof IntelRadarError) {
    return c.json({ error: error.message, code: error.code }, error.status);
  }
  if (error instanceof z.ZodError) {
    return c.json({ error: 'Invalid input.', code: 'INTEL_INPUT_INVALID' }, 400);
  }
  return c.json({ error: 'Intelligence radar operation failed.', code: 'INTEL_INTERNAL_ERROR' }, 500);
}

function tenantIdOf(runtime: { tenant?: boolean; dataDir?: string }): string {
  if (!runtime.tenant) return 'local';
  return createHash('sha256').update(runtime.dataDir ?? 'tenant').digest('hex').slice(0, 16);
}

/**
 * Mounts all `/api/intel/*` endpoints onto the Hono app in 1 line.
 * Strictly per-tenant via `service.runtime.tenant` + `service.store.db`,
 * and strictly read-only in observer mode.
 */
export function registerIntelRadarRoutes(
  app: Hono,
  service: BoardService,
  options: RegisterIntelRadarOptions = {},
): IntelRadarService {
  let radar = serviceInstances.get(service);
  if (!radar) {
    const tenantId = options.tenantId ?? tenantIdOf(service.runtime);
    radar = new IntelRadarService(service.store.db, {
      ...options,
      tenantId,
      demo: options.demo ?? service.runtime.demo,
    });
    serviceInstances.set(service, radar);
    if (!options.disableBackgroundLoop && !service.runtime.tenant && process.env.MB_AUTH_MODE !== 'oauth') {
      radar.startBackgroundLoop();
    }
  }
  const instance = radar;

  // ── GET routes (declared in INTEL_RADAR_GET_ROUTES as 'filtered') ──

  app.get('/api/intel/radar', c => {
    try {
      const rawCat = c.req.query('category');
      const rawImp = c.req.query('importance');
      const category = rawCat && (INTEL_CATEGORIES as readonly string[]).includes(rawCat) ? (rawCat as IntelCategory) : undefined;
      const importance =
        rawImp === 'breaking' || rawImp === 'high' || rawImp === 'normal' ? rawImp : undefined;
      const unreadOnly = c.req.query('unreadOnly') === '1' || c.req.query('unreadOnly') === 'true';
      const limit = Number(c.req.query('limit') ?? 80);
      return c.json(
        instance.snapshot({
          category,
          importance,
          unreadOnly,
          limit: Number.isFinite(limit) ? limit : 80,
        }),
      );
    } catch (error) {
      return handleIntelError(c, error);
    }
  });

  app.get('/api/intel/sources', c => {
    const sources = instance.listSources();
    return c.json({
      sources,
      activeCount: sources.filter(s => s.enabled).length,
      totalCount: sources.length,
      failingCount: sources.filter(s => s.enabled && s.lastStatus === 'error').length,
    });
  });

  app.get('/api/intel/status', c => c.json(instance.status()));

  app.get('/api/intel/items/:id', c => {
    const item = instance.getItem(c.req.param('id'));
    if (!item) return c.json({ error: 'Radar item not found.', code: 'INTEL_ITEM_NOT_FOUND' }, 404);
    return c.json({ item });
  });

  // ── Write routes (refused in observer mode) ──

  app.post('/api/intel/scan', async c => {
    if (isObserverRequest(c)) return c.json({ error: 'Observer mode is read-only.', code: 'OBSERVER_READ_ONLY' }, 403);
    try {
      let raw: unknown = {};
      try {
        const text = await c.req.text();
        if (text.trim()) raw = JSON.parse(text);
      } catch {
        return c.json({ error: 'Invalid JSON body.', code: 'INTEL_INPUT_INVALID' }, 400);
      }
      const parsed = ScanBodySchema.parse(raw);
      const receipt = await instance.scan(parsed);
      return c.json(receipt, 200);
    } catch (error) {
      return handleIntelError(c, error);
    }
  });

  app.patch('/api/intel/config', async c => {
    if (isObserverRequest(c)) return c.json({ error: 'Observer mode is read-only.', code: 'OBSERVER_READ_ONLY' }, 403);
    try {
      const patch = ConfigPatchSchema.parse(await c.req.json());
      return c.json(instance.updateConfig(patch));
    } catch (error) {
      return handleIntelError(c, error);
    }
  });

  app.post('/api/intel/sources', async c => {
    if (isObserverRequest(c)) return c.json({ error: 'Observer mode is read-only.', code: 'OBSERVER_READ_ONLY' }, 403);
    try {
      const input = AddSourceSchema.parse(await c.req.json());
      const source = instance.addCustomSource(input);
      return c.json({ source }, 201);
    } catch (error) {
      return handleIntelError(c, error);
    }
  });

  app.patch('/api/intel/sources/:id', async c => {
    if (isObserverRequest(c)) return c.json({ error: 'Observer mode is read-only.', code: 'OBSERVER_READ_ONLY' }, 403);
    try {
      const patch = UpdateSourceSchema.parse(await c.req.json());
      const source = instance.updateSource(c.req.param('id'), patch);
      return c.json({ source });
    } catch (error) {
      return handleIntelError(c, error);
    }
  });

  app.delete('/api/intel/sources/:id', c => {
    if (isObserverRequest(c)) return c.json({ error: 'Observer mode is read-only.', code: 'OBSERVER_READ_ONLY' }, 403);
    try {
      return c.json(instance.removeSource(c.req.param('id')));
    } catch (error) {
      return handleIntelError(c, error);
    }
  });

  app.post('/api/intel/items/:id/read', async c => {
    if (isObserverRequest(c)) return c.json({ error: 'Observer mode is read-only.', code: 'OBSERVER_READ_ONLY' }, 403);
    try {
      let body: { read?: boolean; feedNightBlock?: boolean } = {};
      try {
        const text = await c.req.text();
        if (text.trim()) body = z.object({ read: z.boolean().optional(), feedNightBlock: z.boolean().optional() }).strict().parse(JSON.parse(text));
      } catch {
        return c.json({ error: 'Invalid JSON body.', code: 'INTEL_INPUT_INVALID' }, 400);
      }
      const read = body.read ?? true;
      const item = instance.markRead(c.req.param('id'), read);
      return c.json({ item, fedToNightBlock: read && body.feedNightBlock !== false });
    } catch (error) {
      return handleIntelError(c, error);
    }
  });

  app.post('/api/intel/items/:id/dismiss', async c => {
    if (isObserverRequest(c)) return c.json({ error: 'Observer mode is read-only.', code: 'OBSERVER_READ_ONLY' }, 403);
    try {
      let dismissed = true;
      try {
        const text = await c.req.text();
        if (text.trim()) {
          const parsed = z.object({ dismissed: z.boolean().optional() }).strict().parse(JSON.parse(text));
          dismissed = parsed.dismissed ?? true;
        }
      } catch {
        return c.json({ error: 'Invalid JSON body.', code: 'INTEL_INPUT_INVALID' }, 400);
      }
      const item = instance.markDismissed(c.req.param('id'), dismissed);
      return c.json({ item });
    } catch (error) {
      return handleIntelError(c, error);
    }
  });

  app.post('/api/intel/items/:id/save-library', async c => {
    if (isObserverRequest(c)) return c.json({ error: 'Observer mode is read-only.', code: 'OBSERVER_READ_ONLY' }, 403);
    try {
      const item = instance.getItem(c.req.param('id'));
      if (!item) return c.json({ error: 'Radar item not found.', code: 'INTEL_ITEM_NOT_FOUND' }, 404);
      if (item.savedLibraryId) {
        return c.json({ item, libraryPageId: item.savedLibraryId, alreadySaved: true });
      }

      const slugBase = item.title
        .toLowerCase()
        .normalize('NFKD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 52) || 'intel-note';
      const pageId = `intel-${slugBase}-${item.canonicalHash.slice(0, 6)}`;

      const nativeDocs = (service as unknown as {
        nativeDocuments?: {
          handle: (input: Record<string, unknown>, caller: { provider: 'cli'; sessionId: null }) => unknown;
        };
      }).nativeDocuments;

      if (nativeDocs && typeof nativeDocs.handle === 'function') {
        nativeDocs.handle(
          {
            action: 'publish',
            id: pageId,
            title: item.title.slice(0, 180),
            purpose: 'explain',
            origin: 'work',
            summary: item.insight.whyItMatters.slice(0, 320),
            document: {
              schema: 'master-board.document/1',
              lang: 'en',
              lead: `${item.sourceName} · ${item.insight.whyItMatters}`,
              blocks: [
                {
                  id: 'summary',
                  type: 'text',
                  markdown: item.summary,
                },
                {
                  id: 'why-heading',
                  type: 'heading',
                  level: 2,
                  text: 'Why it matters',
                },
                {
                  id: 'why-body',
                  type: 'text',
                  markdown: item.insight.whyItMatters,
                },
                {
                  id: 'playbook-heading',
                  type: 'heading',
                  level: 2,
                  text: 'Launch & Product Playbook Takeaway',
                },
                {
                  id: 'playbook-body',
                  type: 'text',
                  markdown: item.insight.launchPlaybookTakeaway,
                },
                {
                  id: 'action-heading',
                  type: 'heading',
                  level: 2,
                  text: 'Concrete Next Step',
                },
                {
                  id: 'action-body',
                  type: 'text',
                  markdown: `${item.insight.concreteAction}\n\nSource: ${item.url}`,
                },
              ],
            },
          },
          { provider: 'cli', sessionId: null },
        );
      }

      const updated = instance.setSavedLibraryId(item.id, pageId);
      return c.json({ item: updated, libraryPageId: pageId, alreadySaved: false }, 201);
    } catch (error) {
      return handleIntelError(c, error);
    }
  });

  return instance;
}

export { randomUUID };
