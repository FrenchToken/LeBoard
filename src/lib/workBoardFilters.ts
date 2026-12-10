import type { WorkAgent, WorkTicket } from '../../shared/work';
import type { AgentMark } from './workPage';
import type {
  T3ComposerAttachment,
  T3TicketCreatorAgent,
  T3TicketRecommendedAgent,
} from './t3SideChannel';
import { buildTicketDispatchAttachment } from './t3ContextBus';

/** High-level live agent activity state shown in the Work Board status strip and card footers. */
export type WorkAgentActivityBucket = 'working' | 'needs_you' | 'finished' | 'blocked' | 'none';

/** First-class AI provider filter buckets. */
export type WorkAgentProviderBucket = 'claude' | 'codex' | 'gemini';

export const WORK_AGENT_PROVIDERS: readonly WorkAgentProviderBucket[] = ['claude', 'codex', 'gemini'];

export type WorkAgentStatusFilterValue = 'working' | 'finished' | 'needs_you' | 'blocked' | 'no_agent';

/** Structured Agent filter for Work Board and Work List. */
export type WorkAgentFilter =
  | null
  | { kind: 'status'; value: WorkAgentStatusFilterValue }
  | { kind: 'provider'; value: WorkAgentProviderBucket }
  | { kind: 'agent'; value: string };

/** Minimal item projection needed by pure agent-filtering and count functions. */
export interface WorkAgentFilterableItem {
  key: string;
  done: boolean;
  activity: WorkAgentActivityBucket;
  hasAgent: boolean;
  providers: readonly WorkAgentProviderBucket[];
  /** Display names of agents / roles attached to this item. */
  agentNames: readonly string[];
  /** Optional display labels of threads attached to this item. */
  threadLabels?: readonly string[];
}

export interface WorkActivityCounts {
  working: number;
  needs_you: number;
  finished: number;
  blocked: number;
  no_agent: number;
  total: number;
}

export interface AgentFilterStatusOption {
  value: WorkAgentStatusFilterValue;
  count: number;
}

export interface AgentFilterProviderOption {
  value: WorkAgentProviderBucket;
  label: string;
  count: number;
}

export interface AgentFilterNamedOption {
  value: string;
  label: string;
  count: number;
  provider: WorkAgentProviderBucket | null;
  kind: 'agent' | 'thread';
}

export interface AgentFilterCatalog {
  counts: WorkActivityCounts;
  statuses: AgentFilterStatusOption[];
  providers: AgentFilterProviderOption[];
  namedAgents: AgentFilterNamedOption[];
  /** Show an inline search box in the Agent filter popover when > 8 named agents/threads exist. */
  searchable: boolean;
}

/** Storage interface matching Web Storage (injectable for pure unit tests). */
export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export const SWIMLANE_EXPAND_STORAGE_KEY = 'master-board.work.lane-expand.v1';
/** Default compact swimlane column viewport height (~6 ticket cards visible). */
export const SWIMLANE_COMPACT_MAX_HEIGHT = 540;
/** Show scroll-fade hint when a column has more than this many items in compact mode. */
export const SWIMLANE_OVERFLOW_CARD_THRESHOLD = 6;

const MAX_STORED_LANE_KEYS = 80;

/**
 * Classifies a ticket's live agent activity into one clear bucket:
 * - `working`: actively running right now (live run dispatched/running, or agent working without owner block)
 * - `needs_you`: waiting on the user (open question card or declared owner-wait state)
 * - `blocked`: agent declared blocked on another dependency
 * - `finished`: agent completed its work and is ready for review
 * - `none`: idle/paused/unknown or no agent linked
 */
export function classifyAgentActivity(input: {
  mark: AgentMark;
  waiting?: boolean;
  activeRunStatus?: string | null;
}): WorkAgentActivityBucket {
  const run = input.activeRunStatus?.toLowerCase();
  if (run === 'running' || run === 'dispatched') return 'working';
  if (run === 'failed') return 'blocked';
  if (input.waiting || input.mark === 'waiting') return 'needs_you';
  if (input.mark === 'working') return 'working';
  if (input.mark === 'blocked') return 'blocked';
  if (input.mark === 'finished') return 'finished';
  return 'none';
}

/** Normalizes any raw provider id, model slug, or agent name into a first-class provider bucket if matched. */
export function normalizeAgentProvider(raw: string | null | undefined): WorkAgentProviderBucket | null {
  if (!raw) return null;
  const text = raw.toLowerCase();
  if (/\b(claude|anthropic|opus|sonnet|haiku)\b/u.test(text)) return 'claude';
  if (/\b(codex|openai|gpt[-\s]?|sol|astra|luna|o1|o3|o4)\b/u.test(text)) return 'codex';
  if (/\b(gemini|google|neon|antigravity)\b/u.test(text)) return 'gemini';
  return null;
}

/** Extracts all deduplicated provider buckets associated with a ticket's agents or active run. */
export function detectItemProviders(input: {
  agents?: readonly Pick<WorkAgent, 'provider' | 'model' | 'name'>[];
  agentNames?: readonly string[];
  activeRun?: { provider?: string | null; model?: string | null; targetLabel?: string | null } | null;
}): WorkAgentProviderBucket[] {
  const found = new Set<WorkAgentProviderBucket>();
  const probe = (value: string | null | undefined) => {
    const bucket = normalizeAgentProvider(value);
    if (bucket) found.add(bucket);
  };
  for (const agent of input.agents ?? []) {
    probe(agent.provider);
    probe(agent.model);
    probe(agent.name);
  }
  for (const name of input.agentNames ?? []) {
    probe(name);
  }
  if (input.activeRun) {
    probe(input.activeRun.provider);
    probe(input.activeRun.model);
    probe(input.activeRun.targetLabel);
  }
  return WORK_AGENT_PROVIDERS.filter((provider) => found.has(provider));
}

/** Evaluates whether an item matches the selected first-class Work Agent filter. */
export function matchesWorkAgentFilter(
  item: WorkAgentFilterableItem,
  filter: WorkAgentFilter,
): boolean {
  if (!filter) return true;
  if (filter.kind === 'status') {
    if (filter.value === 'no_agent') return !item.hasAgent && item.activity === 'none';
    return item.activity === filter.value;
  }
  if (filter.kind === 'provider') {
    return item.providers.includes(filter.value);
  }
  const needle = filter.value.trim().toLowerCase();
  if (!needle) return true;
  return (
    item.agentNames.some((name) => name.trim().toLowerCase() === needle) ||
    (item.threadLabels ?? []).some((label) => label.trim().toLowerCase() === needle)
  );
}

/** Computes live summary counts across visible items (used by the Board top status strip). */
export function computeActivityCounts(items: readonly WorkAgentFilterableItem[]): WorkActivityCounts {
  let working = 0;
  let needs_you = 0;
  let finished = 0;
  let blocked = 0;
  let no_agent = 0;
  for (const item of items) {
    if (item.activity === 'working') working += 1;
    else if (item.activity === 'needs_you') needs_you += 1;
    else if (item.activity === 'finished') finished += 1;
    else if (item.activity === 'blocked') blocked += 1;
    if (!item.hasAgent && item.activity === 'none') no_agent += 1;
  }
  return { working, needs_you, finished, blocked, no_agent, total: items.length };
}

const PROVIDER_LABELS: Record<WorkAgentProviderBucket, string> = {
  claude: 'Claude',
  codex: 'Codex',
  gemini: 'Gemini',
};

/** Builds the complete Agent filter dropdown catalog with live counts and searchability flag. */
export function buildAgentFilterCatalog(items: readonly WorkAgentFilterableItem[]): AgentFilterCatalog {
  const counts = computeActivityCounts(items);
  const statuses: AgentFilterStatusOption[] = [
    { value: 'working', count: counts.working },
    { value: 'needs_you', count: counts.needs_you },
    { value: 'finished', count: counts.finished },
    ...(counts.blocked > 0 ? [{ value: 'blocked' as const, count: counts.blocked }] : []),
    { value: 'no_agent', count: counts.no_agent },
  ];

  const providerCounts = new Map<WorkAgentProviderBucket, number>([
    ['claude', 0],
    ['codex', 0],
    ['gemini', 0],
  ]);
  const namedMap = new Map<
    string,
    { label: string; count: number; provider: WorkAgentProviderBucket | null; kind: 'agent' | 'thread' }
  >();

  for (const item of items) {
    for (const provider of new Set(item.providers)) {
      providerCounts.set(provider, (providerCounts.get(provider) ?? 0) + 1);
    }
    const seenKeys = new Set<string>();
    for (const raw of item.agentNames) {
      const label = raw.trim();
      if (!label) continue;
      const key = label.toLowerCase();
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);
      const existing = namedMap.get(key);
      if (existing) {
        existing.count += 1;
      } else {
        namedMap.set(key, {
          label,
          count: 1,
          provider: normalizeAgentProvider(label) ?? item.providers[0] ?? null,
          kind: 'agent',
        });
      }
    }
    for (const rawThread of item.threadLabels ?? []) {
      const label = rawThread.trim();
      if (!label) continue;
      const key = label.toLowerCase();
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);
      const existing = namedMap.get(key);
      if (existing) {
        existing.count += 1;
      } else {
        namedMap.set(key, {
          label,
          count: 1,
          provider: normalizeAgentProvider(label),
          kind: 'thread',
        });
      }
    }
  }

  const providers: AgentFilterProviderOption[] = WORK_AGENT_PROVIDERS.map((value) => ({
    value,
    label: PROVIDER_LABELS[value],
    count: providerCounts.get(value) ?? 0,
  }));

  const namedAgents: AgentFilterNamedOption[] = [...namedMap.values()]
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label))
    .map((entry) => ({
      value: entry.label,
      label: entry.label,
      count: entry.count,
      provider: entry.provider,
      kind: entry.kind,
    }));

  return {
    counts,
    statuses,
    providers,
    namedAgents,
    searchable: namedAgents.length > 8,
  };
}

/** Toggles one of the clickable top status strip pills (clicking active pill clears it). */
export function toggleStatusQuickFilter(
  current: WorkAgentFilter,
  status: 'working' | 'needs_you' | 'finished',
): WorkAgentFilter {
  if (current?.kind === 'status' && current.value === status) return null;
  return { kind: 'status', value: status };
}

/** Human-readable label for the active Agent filter button and removable chip. */
export function formatAgentFilterLabel(
  filter: WorkAgentFilter,
  locale: string,
  maskName: (name: string) => string = (name) => name,
): string {
  const fr = locale.toLowerCase().startsWith('fr');
  if (!filter) return fr ? 'Tous les agents' : 'All agents';
  if (filter.kind === 'status') {
    switch (filter.value) {
      case 'working':
        return fr ? 'En cours maintenant' : 'Working now';
      case 'finished':
        return fr ? 'Terminé' : 'Finished';
      case 'needs_you':
        return fr ? 'Attend votre retour' : 'Needs you';
      case 'blocked':
        return fr ? 'Bloqué' : 'Blocked';
      case 'no_agent':
        return fr ? 'Sans agent' : 'No agent yet';
    }
  }
  if (filter.kind === 'provider') {
    return PROVIDER_LABELS[filter.value];
  }
  return maskName(filter.value);
}

/* ---------- Swimlane Compact / Expand State ---------- */

function defaultStorage(): StorageLike | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

/** Reads per-project swimlane expanded map from storage (default `false` = compact scrollable). */
export function readSwimlaneExpandMap(storage: StorageLike | null = defaultStorage()): Record<string, boolean> {
  if (!storage) return {};
  try {
    const raw = storage.getItem(SWIMLANE_EXPAND_STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: Record<string, boolean> = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof value === 'boolean') out[key] = value;
    }
    return out;
  } catch {
    return {};
  }
}

/** Persists per-project swimlane expanded map cleanly, bounded to avoid unbounded growth. */
export function writeSwimlaneExpandMap(
  map: Record<string, boolean>,
  storage: StorageLike | null = defaultStorage(),
): void {
  if (!storage) return;
  try {
    const bounded = Object.fromEntries(Object.entries(map).slice(-MAX_STORED_LANE_KEYS));
    storage.setItem(SWIMLANE_EXPAND_STORAGE_KEY, JSON.stringify(bounded));
  } catch {
    // Ignore storage quota or private-mode errors cleanly.
  }
}

/** Returns whether a project swimlane is expanded (default `false` = compact scrollable). */
export function isSwimlaneExpanded(map: Record<string, boolean>, laneId: string): boolean {
  return map[laneId] === true;
}

/** Returns a new map with `laneId` toggled between compact (`false`) and expanded (`true`). */
export function toggleSwimlaneExpanded(
  map: Record<string, boolean>,
  laneId: string,
): Record<string, boolean> {
  const nextExpanded = !isSwimlaneExpanded(map, laneId);
  return { ...map, [laneId]: nextExpanded };
}

/** Expands or compacts all visible project swimlanes at once. */
export function setAllSwimlanesExpanded(
  map: Record<string, boolean>,
  laneIds: readonly string[],
  expanded: boolean,
): Record<string, boolean> {
  const next = { ...map };
  for (const laneId of laneIds) {
    next[laneId] = expanded;
  }
  return next;
}

/** True when at least one lane exists and every given lane is currently expanded. */
export function areAllSwimlanesExpanded(
  map: Record<string, boolean>,
  laneIds: readonly string[],
): boolean {
  return laneIds.length > 0 && laneIds.every((id) => isSwimlaneExpanded(map, id));
}

/* ---------- Card Elapsed & Quote-to-Chat Payload ---------- */

/** Formats an ISO timestamp into a crisp compact elapsed duration (`<1m`, `14m`, `2h`, `3d`). */
export function formatElapsedCompact(sinceIso: string | null | undefined, nowMs: number): string | null {
  if (!sinceIso) return null;
  const started = Date.parse(sinceIso);
  if (!Number.isFinite(started)) return null;
  const diffSec = Math.max(0, Math.floor((nowMs - started) / 1000));
  if (diffSec < 60) return '<1m';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m`;
  const diffHours = Math.floor(diffMin / 60);
  if (diffHours < 24) return `${diffHours}h`;
  const diffDays = Math.floor(diffHours / 24);
  return `${diffDays}d`;
}

export interface TicketQuoteInput {
  ticketId: string;
  number: number | null;
  title: string;
  projectName?: string | null;
  status?: string | null;
  repository?: string | null;
  summary?: string | null;
  body?: string | null;
  path?: string | null;
  url?: string | null;
  workTicket?: WorkTicket | null;
  createdBy?: { id?: string | null; name: string } | null;
}

export interface TicketDispatchEventDetail {
  attachment: T3ComposerAttachment;
  ticketId: string;
  number: number | null;
  title: string;
  project: string | null;
  status: string | null;
  summary: string | null;
  url: string | null;
  creatorAgent: T3TicketCreatorAgent | null;
  recommendedAgent: T3TicketRecommendedAgent | null;
}

/** Builds the rich ticket context attachment & dispatch metadata for 1-click "Quote in chat" on cards. */
export function buildTicketQuoteDispatch(input: TicketQuoteInput): TicketDispatchEventDetail {
  const attachment = buildTicketDispatchAttachment({
    ticketId: input.ticketId,
    number: input.number,
    title: input.title,
    project: input.projectName ?? null,
    status: input.status ?? null,
    summary: input.summary ?? null,
    body: input.body ?? input.summary ?? null,
    url: input.url ?? null,
    path: input.path ?? null,
    repository: input.repository ?? input.projectName ?? null,
    workTicket: input.workTicket ?? null,
    createdBy: input.createdBy ?? null,
  });
  return {
    attachment,
    ticketId: input.ticketId,
    number: input.number,
    title: input.title,
    project: input.projectName ?? null,
    status: input.status ?? null,
    summary: attachment.summary ?? null,
    url: input.url ?? null,
    creatorAgent: attachment.creatorAgent ?? null,
    recommendedAgent: attachment.recommendedAgent ?? null,
  };
}
