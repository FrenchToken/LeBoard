import type { AgentSession, ConnectorStatus } from '../../shared/contracts';
import type { InputRequest } from '../../shared/attention';
import type { MainAgentEntry } from '../../shared/main-agents';
import type { PersonalAgentSnapshot } from '../../shared/personal-agents';
import { paths } from '../router';
import { tabOf } from './attention';
import { entryRole } from './mainAgents';
import { ASSISTANT, roleProblem, roleUnseen } from './personalAgents';

export interface AgentMentionMatch {
  query: string;
  start: number;
  end: number;
}

/** Detect an active @agent mention token at the caret/end of a draft (start of text or after whitespace). */
export function parseAgentMention(text: string, caret = text.length): AgentMentionMatch | null {
  const before = text.slice(0, Math.max(0, Math.min(caret, text.length)));
  const match = before.match(/(?:^|\s)@([\p{L}\p{N}_-]{0,32})$/u);
  if (!match) return null;
  const query = match[1] ?? '';
  const at = before.lastIndexOf('@');
  if (at < 0) return null;
  return { query, start: at, end: before.length };
}

/** Remove the matched @mention token cleanly without losing surrounding text. */
export function stripAgentMention(text: string, match: AgentMentionMatch): string {
  const head = text.slice(0, match.start);
  const tail = text.slice(match.end);
  const joined = head && tail ? `${head.replace(/\s+$/, '')} ${tail.replace(/^\s+/, '')}` : `${head}${tail}`;
  return joined.replace(/^\s+/, '');
}

export interface AgentMentionTarget {
  id: string;
  label: string;
  subtitle: string;
  kind: 'role' | 'session' | 'assistant';
}

export function filterAgentTargets(
  entries: readonly MainAgentEntry[] | null | undefined,
  query: string,
  resolveName: (entry: MainAgentEntry) => string,
  assistantLabel: string,
  assistantSubtitle: string,
  roleSubtitle: (entry: MainAgentEntry) => string,
  isMasked?: (entry: MainAgentEntry) => boolean,
): AgentMentionTarget[] {
  const needle = query.trim().toLowerCase();
  const maskedIds = new Set<string>();
  const list: AgentMentionTarget[] = [
    ...(entries ?? []).map(entry => {
      if (isMasked?.(entry)) maskedIds.add(entry.id);
      return {
        id: entry.id,
        label: resolveName(entry),
        subtitle: roleSubtitle(entry),
        kind: (entryRole(entry) ? 'role' : 'session') as 'role' | 'session',
      };
    }),
    { id: ASSISTANT, label: assistantLabel, subtitle: assistantSubtitle, kind: 'assistant' },
  ];
  if (!needle) return list;
  return list.filter(item => {
    if (item.label.toLowerCase().includes(needle) || item.subtitle.toLowerCase().includes(needle)) return true;
    if (maskedIds.has(item.id)) return false;
    return item.id.toLowerCase().includes(needle);
  });
}

export type LiveNeedKind = 'problem' | 'decision' | 'unread' | 'running';

export interface LiveNeedItem {
  key: string;
  kind: LiveNeedKind;
  label: string;
  detail: string;
  href: string;
  count: number;
}

const NEED_PRIORITY: Record<LiveNeedKind, number> = { problem: 0, decision: 1, unread: 2, running: 3 };

/**
 * Distinct agents currently holding a verified live signal:
 * - problem: uncertain, failed, or unavailable role runtime (never mislabeled as approval)
 * - decision: open Inbox/attention request owned by that agent session
 * - unread: unread role replies
 * - running: actively working role or session
 * Returns an empty list when all agents are quiet.
 */
export function collectLiveAgentNeeds(args: {
  entries: readonly MainAgentEntry[] | null | undefined;
  agents: readonly PersonalAgentSnapshot[] | null | undefined;
  sessions: ReadonlyMap<string, AgentSession>;
  attentionItems: readonly InputRequest[];
  resolveEntryName: (entry: MainAgentEntry, session: AgentSession | null) => string;
  resolveSessionName: (session: AgentSession) => string;
  labels: {
    problem: string;
    decision: (n: number) => string;
    unread: (n: number) => string;
    running: string;
  };
}): LiveNeedItem[] {
  const { entries, agents, sessions, attentionItems, resolveEntryName, resolveSessionName, labels } = args;
  const openBySession = new Map<string, InputRequest[]>();
  for (const item of attentionItems) {
    if (tabOf(item) !== 'owe') continue;
    const sessionId = item.asker.sessionId;
    if (!sessionId) continue;
    const list = openBySession.get(sessionId);
    if (list) list.push(item);
    else openBySession.set(sessionId, [item]);
  }

  const byKey = new Map<string, LiveNeedItem>();
  const register = (next: LiveNeedItem) => {
    const prev = byKey.get(next.key);
    if (!prev || NEED_PRIORITY[next.kind] < NEED_PRIORITY[prev.kind]) byKey.set(next.key, next);
  };

  for (const entry of entries ?? []) {
    const role = entryRole(entry);
    const agent = role ? agents?.find(item => item.role === role) ?? null : null;
    const session = role ? null : sessions.get(entry.sessionId) ?? null;
    const label = resolveEntryName(entry, session);
    const key = entry.sessionId || entry.id;
    const href = paths.mainAgent(entry.id);

    const problem = agent ? roleProblem(agent) : null;
    const alarm = problem !== null && (problem.kind === 'uncertain' || problem.kind === 'failed' || problem.kind === 'unavailable');
    const unseen = agent ? roleUnseen(agent) : 0;
    const ownedCards = openBySession.get(entry.sessionId) ?? [];
    const working = agent?.status === 'running' || session?.state === 'working';

    if (alarm) {
      register({ key, kind: 'problem', label, detail: labels.problem, href, count: 1 });
    } else if (ownedCards.length > 0) {
      register({ key, kind: 'decision', label, detail: labels.decision(ownedCards.length), href: paths.inbox(ownedCards[0].id), count: ownedCards.length });
    } else if (unseen > 0) {
      register({ key, kind: 'unread', label, detail: labels.unread(unseen), href, count: unseen });
    } else if (working) {
      register({ key, kind: 'running', label, detail: labels.running, href, count: 1 });
    }
  }

  // Also include non-main sessions holding an open decision card owned by them.
  for (const [sessionId, cards] of openBySession) {
    if (byKey.has(sessionId) || cards.length === 0) continue;
    const session = sessions.get(sessionId);
    if (!session) continue;
    register({
      key: sessionId,
      kind: 'decision',
      label: resolveSessionName(session),
      detail: labels.decision(cards.length),
      href: paths.inbox(cards[0].id),
      count: cards.length,
    });
  }

  return [...byKey.values()].sort((a, b) => NEED_PRIORITY[a.kind] - NEED_PRIORITY[b.kind] || a.label.localeCompare(b.label));
}

export interface ConnectorHealthSummary {
  worst: 'ok' | 'warn' | 'error';
  connected: number;
  total: number;
  degraded: number;
  offline: boolean;
  stale: boolean;
}

export function summarizeConnectorHealth(
  connectors: readonly ConnectorStatus[],
  stale: boolean,
  offline: boolean,
): ConnectorHealthSummary {
  const total = connectors.length;
  const connected = connectors.filter(c => c.state === 'connected').length;
  const degraded = total - connected;
  const hasError = offline || connectors.some(c => c.state === 'error');
  const worst: 'ok' | 'warn' | 'error' = hasError ? 'error' : (stale || degraded > 0) ? 'warn' : 'ok';
  return { worst, connected, total, degraded, offline, stale };
}

/** True when Alt+Space (Option+Space on macOS) is pressed cleanly outside repeats and IME composition. */
export function isClickySummonHotkey(event: {
  altKey: boolean;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey?: boolean;
  key: string;
  code?: string;
  repeat?: boolean;
  isComposing?: boolean;
}): boolean {
  if (!event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return false;
  if (event.repeat || event.isComposing) return false;
  return event.code === 'Space' || event.key === ' ' || event.key === ' ';
}
