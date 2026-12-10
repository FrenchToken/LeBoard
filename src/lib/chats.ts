import { agentDisplayText } from '../../shared/agents-team';
import { useCallback, useState } from 'react';
import { privateName, privateNameOrNull } from './privateName';
import type { AgentSession } from '../../shared/contracts';
import { PROVIDER_ORDER, agentName, isOpen, nativeAgentName } from './agents';
import { toDate } from './format';
import { nativeActionsOf, sessionByNativeId } from './native';
import { lastInteraction, type Lineage, type ParentLink, type RosterFilters, type RosterSort, type SortDirection } from './roster';
import { fold, matches } from './text';

/*
 * The chat list: pinned chats, then one group per project, each ordered by the
 * chosen sort. Subagents sit under the chat that launched them (or, when that
 * is not proven, the conversation that holds them). A pinned or promoted child
 * is listed on its own and leaves a one-line stub under its parent, so the
 * relation stays visible without a second interactive copy. Without grouping
 * (Recent interactions), the list is flat and holds primary agents only.
 * Scheduled-task runs, with their proven families, are listed apart from
 * pinned chats and from every group, in either layout (`partitionScheduled`).
 *
 * Recency is the source's latest interaction, or its latest activity when it
 * reports none (labelled as such). A child's activity never moves its parent.
 */

export const TITLE_MAX = 180;
/** A board name is one line: runs of spaces, tabs and line breaks become one space. */
export const cleanTitle = (value: string) => value.replace(/\s+/g, ' ').trim();

export const isPinned = (session: AgentSession) => session.preferences?.pinned === true;
export const isPromoted = (session: AgentSession) => session.preferences?.promoted === true;

const stableId = (session: AgentSession) => session.nativeId ?? session.bridgeId ?? session.id;
export const interactionTime = (session: AgentSession): number | null => toDate(lastInteraction(session).at)?.getTime() ?? null;

/** The source conversation of a fork, when the board still lists it. */
export function forkSourceOf(session: AgentSession, sessions: AgentSession[]): AgentSession | null {
  const from = nativeActionsOf(session).forkedFrom;
  if (!from) return null;
  const found = sessionByNativeId(sessions, from.nativeId);
  return found && found.id !== session.id ? found : null;
}

/**
 * The chat a context-copy continuation started from, as the source verified it
 * (`continuedFrom`), when the board still lists it. Never inferred.
 */
export function continueSourceOf(session: AgentSession, sessions: AgentSession[]): AgentSession | null {
  const from = nativeActionsOf(session).continuedFrom;
  if (!from) return null;
  const found = sessions.find(other => other.id === from.sessionId || (other.identity?.aliases ?? []).includes(from.sessionId))
    ?? (from.nativeId ? sessionByNativeId(sessions, from.nativeId) : null);
  return found && found.id !== session.id ? found : null;
}

/* ───────────── Desktop conversation runs ───────────── */

export interface DesktopRuns {
  /** Board ID of a previous native run → board ID of the current run of the same desktop conversation. */
  currentOf: Map<string, string>;
  /** Board ID of a current run → its listed previous runs, newest first. */
  previousOf: Map<string, AgentSession[]>;
  /** Board ID of a current run → previous IDs it declares that the board does not list. */
  unlisted: Map<string, string[]>;
}

/**
 * Current and previous native runs of one desktop conversation, only as the
 * provider declares them (`desktopConversation`): a run is previous when the
 * one listed current run (`id === currentSessionId`) names it among its
 * `previousSessionIds` and it names that same current run back. A desktop
 * conversation with no listed current run, or more than one, is left as it is;
 * so is every chat without the metadata (Codex included). Never from a title,
 * a folder or a time. Pure: the sessions are not changed.
 */
export function desktopRuns(sessions: AgentSession[]): DesktopRuns {
  const runs: DesktopRuns = { currentOf: new Map(), previousOf: new Map(), unlisted: new Map() };
  const listed = new Set(sessions.map(session => session.id));
  const byDesktop = new Map<string, AgentSession[]>();
  for (const session of sessions) {
    const desktop = session.desktopConversation;
    if (desktop?.id) byDesktop.set(desktop.id, [...(byDesktop.get(desktop.id) ?? []), session]);
  }
  for (const same of byDesktop.values()) {
    const currents = same.filter(session => session.id === session.desktopConversation!.currentSessionId);
    if (currents.length !== 1) continue;
    const current = currents[0];
    const declared = new Set(current.desktopConversation!.previousSessionIds);
    const previous = same.filter(session => session !== current && session.id !== current.id && declared.has(session.id)
      && session.provider === current.provider && session.desktopConversation!.currentSessionId === current.id);
    previous.forEach(session => runs.currentOf.set(session.id, current.id));
    if (previous.length) runs.previousOf.set(current.id, previous.sort((a, b) => (interactionTime(b) ?? 0) - (interactionTime(a) ?? 0)));
    const missing = [...declared].filter(id => id !== current.id && !listed.has(id));
    if (missing.length) runs.unlisted.set(current.id, missing);
  }
  return runs;
}

/**
 * The chats the list and the graph show by default: each desktop conversation
 * as its current run. A previous run leaves them, with the subagents proven
 * under it (`lineage`), so yesterday's task-only children never stand in for
 * today's workers; a fork, a continuation, or a chat you pinned or showed as
 * its own stays. `keep` (the chat opened by address) always stays. Every run
 * remains readable by its exact ID and from its current run's Details. The
 * same session objects are returned, in the same order.
 */
export function preferCurrentRuns(sessions: AgentSession[], lineage: Lineage, runs: DesktopRuns, keep: ReadonlySet<string> = new Set()): AgentSession[] {
  if (runs.currentOf.size === 0) return sessions;
  const independent = (session: AgentSession) => {
    const native = nativeActionsOf(session);
    return isPinned(session) || isPromoted(session) || Boolean(native.forkedFrom || native.continuedFrom);
  };
  // A previous run leaves even when pinned: its pin follows the current run through the server's preferences.
  const behindPrevious = (session: AgentSession): boolean => {
    const seen = new Set<string>();
    for (let cursor: AgentSession | undefined = session; cursor && !seen.has(cursor.id); cursor = lineage.parentOf.get(cursor.id)?.session) {
      if (runs.currentOf.has(cursor.id)) return true;
      if (independent(cursor)) return false;
      seen.add(cursor.id);
    }
    return false;
  };
  return sessions.filter(session => keep.has(session.id) || !behindPrevious(session));
}

/** Filters that narrow the list. Showing worker-only projects widens it, so it is not one of them. */
export function filterCount(filters: RosterFilters): number {
  return [filters.q.trim() !== '', filters.provider !== 'all', filters.project !== 'all', filters.input, filters.live !== 'all', filters.archived !== 'active']
    .filter(Boolean).length;
}

/** Filters that narrow which chats match; the archive view only decides which ones exist here. */
export const isFiltering = (filters: RosterFilters) =>
  filters.q.trim() !== '' || filters.provider !== 'all' || filters.project !== 'all' || filters.input || filters.live !== 'all';

export interface ChatEnv {
  sessions: AgentSession[];
  lineage: Lineage;
  /** Questions owed plus practice checks, for this chat alone. */
  needsOf: (session: AgentSession) => number;
  providerLabel: (session: AgentSession) => string;
  /** Archived a moment ago: kept in view until the list is left. */
  keep: Set<string>;
}

function ancestorArchived(session: AgentSession, lineage: Lineage): boolean {
  const seen = new Set([session.id]);
  for (let link = lineage.parentOf.get(session.id); link && !seen.has(link.session.id); link = lineage.parentOf.get(link.session.id)) {
    if (link.session.archived) return true;
    seen.add(link.session.id);
  }
  return false;
}

/** Your own choice on a chat (pin, promotion) wins over an archive inherited from its parent. */
export function inArchiveView(session: AgentSession, filters: RosterFilters, env: Pick<ChatEnv, 'lineage' | 'keep'>): boolean {
  if (env.keep.has(session.id)) return true;
  if (filters.archived === 'archived') return Boolean(session.archived);
  if (filters.archived === 'all') return true;
  if (session.archived) return false;
  if (isPinned(session) || isPromoted(session)) return true;
  return !ancestorArchived(session, env.lineage);
}

export function matchesChat(session: AgentSession, filters: RosterFilters, env: Pick<ChatEnv, 'needsOf' | 'providerLabel'>): boolean {
  if (filters.provider !== 'all' && session.provider !== filters.provider) return false;
  if (filters.project !== 'all' && (session.project?.id ?? '') !== (filters.project === 'none' ? '' : filters.project)) return false;
  if (filters.input && env.needsOf(session) === 0) return false;
  if (filters.live === 'open' && !isOpen(session)) return false;
  if (filters.live.startsWith('signal:') && session.nativeSignal?.value !== filters.live.slice(7)) return false;
  if (filters.live.startsWith('state:') && session.state !== filters.live.slice(6)) return false;
  return matches(filters.q, agentName(session), nativeAgentName(session), session.title, session.nativeTitle, session.registration?.name,
    session.nativeId, session.bridgeId, session.id, ...(session.identity?.aliases ?? []), session.directory, session.branch, session.project?.name,
    env.providerLabel(session));
}

/** Primary key in the chosen direction; then newest first, then the stable ID, so equal rows never swap. */
export function chatComparator(sort: RosterSort, dir: SortDirection, totalNeeds: (session: AgentSession) => number) {
  const sign = dir === 'asc' ? 1 : -1;
  const newest = (a: AgentSession, b: AgentSession) => (interactionTime(b) ?? 0) - (interactionTime(a) ?? 0);
  const tie = (a: AgentSession, b: AgentSession) => newest(a, b) || stableId(a).localeCompare(stableId(b));
  const primary = (a: AgentSession, b: AgentSession): number => {
    switch (sort) {
      case 'name': return sign * agentName(a).localeCompare(agentName(b), undefined, { sensitivity: 'base', numeric: true });
      case 'provider': return sign * (PROVIDER_ORDER.indexOf(a.provider) - PROVIDER_ORDER.indexOf(b.provider));
      case 'attention': return sign * (totalNeeds(a) - totalNeeds(b)) || sign * (Number(isOpen(a)) - Number(isOpen(b)));
      default: {
        // An unknown time stays last whichever the direction.
        const ta = interactionTime(a);
        const tb = interactionTime(b);
        if (ta === null || tb === null) return ta === tb ? 0 : ta === null ? 1 : -1;
        return sign * (ta - tb);
      }
    }
  };
  return (a: AgentSession, b: AgentSession) => primary(a, b) || tie(a, b);
}

export interface ChatNode {
  session: AgentSession;
  /** Where it sits in the list: null at the top level. */
  parentId: string | null;
  /** The reported parent, whether or not it is listed here. */
  link: ParentLink | null;
  children: ChatNode[];
  /** Children listed elsewhere (pinned, or shown as their own chat). */
  stubs: AgentSession[];
  /** Does not match the filters itself: shown for a descendant that does. */
  context: boolean;
  /**
   * Listed away from its parent: pinned, shown as its own chat, a scheduled
   * run under a chat of yours (`scheduled`), or a chat of yours under a run (`main`).
   */
  surfaced: 'pinned' | 'promoted' | 'scheduled' | 'main' | null;
  /** Every subagent below it in this archive view, listed or not. */
  descendants: number;
  descendantNeeds: number;
  descendantOpen: number;
}

export interface ChatGroup {
  /** Project ID, `''` for chats without a project, `*` when not grouped, `SCHEDULED_KEY` for scheduled tasks. */
  key: string;
  name: string | null;
  root: string | null;
  nodes: ChatNode[];
  needs: number;
  latest: number | null;
}

export interface ScheduledGroup extends ChatGroup {
  /** Run conversations listed here that match the filters, at any depth: one per run, never per scheduled task. */
  runs: number;
}

export interface ChatModel {
  pinned: ChatNode[];
  groups: ChatGroup[];
  /** Scheduled tasks: never in `pinned` or `groups`; null when none is listed. */
  scheduled: ScheduledGroup | null;
  nodes: Map<string, ChatNode>;
  /** Chats in this archive view, and those matching the filters. */
  total: number;
  matched: number;
  /** Primary agents (`isPrimary`) in this archive view. */
  primaryTotal: number;
  /** Scheduled-task runs (`isScheduledRun`) in this archive view. */
  runTotal: number;
  /** Chats listed under Scheduled tasks in this archive view: the runs and their families. */
  scheduledTotal: number;
  filtering: boolean;
  /** For chats that share a name in view: the shortest fact that tells them apart. */
  disambiguation: Map<string, string>;
}

/* ───────────── Scheduled tasks ───────────── */

export const SCHEDULED_KEY = '@scheduled';
const SCHEDULED_WORKFLOWS: ReadonlySet<string> = new Set(['work-recall', 'morning-news', 'course-consolidation', 'reader', 'mail-triage', 'wake-filter', 'workflow-repair', 'cold-reader']);

/**
 * A scheduled-task run: a conversation the Board tagged as a job run
 * (`worker`) for a known workflow: its native receipt, or the Board job
 * folder it ran in (#278). Each run is a conversation of its own; nothing
 * here counts scheduled-task definitions. The browser never guesses from a
 * title, a folder name, a provider, a time or `kind: 'background'`, and a
 * chat a job merely wrote to has no tag of its own, so it stays a chat.
 */
export const isScheduledRun = (session: AgentSession) => Boolean(session.worker && SCHEDULED_WORKFLOWS.has(session.worker.workflow));

export interface ScheduledPartition {
  /** Board IDs with their own run receipt. */
  runs: Set<string>;
  /** Board IDs listed under Scheduled tasks: every run, and the proven descendants of one. */
  scheduled: Set<string>;
  /** For each ID in `scheduled`: the run it belongs to (itself for a run, else the nearest run above it). */
  runOf: Map<string, string>;
}

/**
 * Which chats belong to Scheduled tasks; every other chat stays where it was
 * (pinned, its project, Main conversations). Pure, from the sources alone:
 * - a run is always scheduled, whatever its pin, promotion, fork label or
 *   parent, and whether or not it is open;
 * - a chat reached from a run through proven subagent links (`spawnedBy`)
 *   follows that run, shown as its own chat (promoted) or not;
 * - a chat without a receipt that is a native fork or continuation, or that
 *   you pinned, starts a family of its own: it and what it launched stay out.
 */
export function partitionScheduled(sessions: AgentSession[], lineage: Lineage): ScheduledPartition {
  const runs = new Set(sessions.filter(isScheduledRun).map(session => session.id));
  const found = new Map<string, string | null>();
  const independent = (session: AgentSession) => {
    const native = nativeActionsOf(session);
    return isPinned(session) || Boolean(native.forkedFrom || native.continuedFrom);
  };
  const resolve = (session: AgentSession, trail: Set<string>): string | null => {
    const known = found.get(session.id);
    if (known !== undefined) return known;
    let run: string | null = null;
    if (runs.has(session.id)) run = session.id;
    else if (!independent(session)) {
      const link = lineage.parentOf.get(session.id);
      if (link && !trail.has(link.session.id)) run = resolve(link.session, new Set(trail).add(link.session.id));
    }
    found.set(session.id, run);
    return run;
  };
  const runOf = new Map<string, string>();
  for (const session of sessions) {
    const run = resolve(session, new Set([session.id]));
    if (run) runOf.set(session.id, run);
  }
  return { runs, scheduled: new Set(runOf.keys()), runOf };
}

export function buildChatModel(env: ChatEnv, filters: RosterFilters, tails: Map<string, string>): ChatModel {
  const { sessions, lineage, needsOf } = env;
  const visible = sessions.filter(session => inArchiveView(session, filters, env));
  const inView = new Set(visible.map(session => session.id));
  const filtering = isFiltering(filters);
  const matched = new Set(visible.filter(session => matchesChat(session, filters, env)).map(session => session.id));
  const { scheduled: apart, runs } = partitionScheduled(sessions, lineage);

  // A chat whose parent is on the other side of Scheduled tasks is listed on its own side, with a stub under that parent.
  const surfacedOf = (session: AgentSession): ChatNode['surfaced'] => {
    if (isPinned(session) && !apart.has(session.id)) return 'pinned';
    const link = lineage.parentOf.get(session.id);
    if (link && apart.has(session.id) !== apart.has(link.session.id)) return apart.has(session.id) ? 'scheduled' : 'main';
    return isPromoted(session) && link ? 'promoted' : null;
  };
  const listParent = (session: AgentSession): AgentSession | null => {
    if (surfacedOf(session)) return null;
    const link = lineage.parentOf.get(session.id);
    return link && inView.has(link.session.id) ? link.session : null;
  };

  // A match brings the chats above it, so a found subagent is never shown without the chat it belongs to.
  const shown = new Set<string>();
  const byId = new Map(visible.map(session => [session.id, session] as const));
  for (const id of matched) {
    shown.add(id);
    const seen = new Set([id]);
    for (let parent = listParent(byId.get(id)!); parent && !seen.has(parent.id); parent = listParent(parent)) {
      seen.add(parent.id);
      shown.add(parent.id);
    }
  }

  const stats = new Map<string, { count: number; needs: number; open: number }>();
  const statsOf = (session: AgentSession, trail: Set<string>): { count: number; needs: number; open: number } => {
    const known = stats.get(session.id);
    if (known) return known;
    const total = { count: 0, needs: 0, open: 0 };
    for (const child of lineage.children.get(session.id) ?? []) {
      if (!inView.has(child.id) || trail.has(child.id)) continue;
      const below = statsOf(child, new Set(trail).add(child.id));
      total.count += 1 + below.count;
      total.needs += needsOf(child) + below.needs;
      total.open += Number(isOpen(child)) + below.open;
    }
    stats.set(session.id, total);
    return total;
  };
  visible.forEach(session => statsOf(session, new Set([session.id])));

  const cmp = chatComparator(filters.sort, filters.dir, session => needsOf(session) + (stats.get(session.id)?.needs ?? 0));
  const nodes = new Map<string, ChatNode>();
  const build = (session: AgentSession, parentId: string | null, trail: Set<string>): ChatNode => {
    const kids = (lineage.children.get(session.id) ?? []).filter(child => inView.has(child.id) && shown.has(child.id) && !trail.has(child.id));
    const own = stats.get(session.id) ?? { count: 0, needs: 0, open: 0 };
    const node: ChatNode = {
      session,
      parentId,
      link: lineage.parentOf.get(session.id) ?? null,
      children: [],
      stubs: kids.filter(child => surfacedOf(child) !== null).sort(cmp),
      context: !matched.has(session.id),
      surfaced: surfacedOf(session),
      descendants: own.count,
      descendantNeeds: own.needs,
      descendantOpen: own.open,
    };
    nodes.set(session.id, node);
    node.children = kids.filter(child => surfacedOf(child) === null).sort(cmp).map(child => build(child, session.id, new Set(trail).add(child.id)));
    return node;
  };

  const roots = [...shown].map(id => byId.get(id)!).filter(session => listParent(session) === null).sort(cmp);
  const pinned: ChatNode[] = [];
  const grouped = new Map<string, ChatGroup>();
  /*
   * A group's count is per question owner, each once: a top-level chat and
   * every subagent below it in this archive view. A child shown as its own
   * chat (or pinned) is still a subagent of its parent, so it is counted
   * through whichever of the two reaches it first, never twice. Owners never
   * cross into or out of Scheduled tasks: each side counts its own chats.
   */
  const owners = new Map<ChatGroup, Set<string>>();
  const collectOwners = (session: AgentSession, into: Set<string>) => {
    if (into.has(session.id)) return;
    into.add(session.id);
    for (const child of lineage.children.get(session.id) ?? []) {
      if (inView.has(child.id) && apart.has(child.id) === apart.has(session.id)) collectOwners(child, into);
    }
  };
  const scheduled: ScheduledGroup = {
    key: SCHEDULED_KEY, name: null, root: null, nodes: [], needs: 0, latest: null, runs: [...matched].filter(id => runs.has(id)).length,
  };
  for (const session of roots) {
    const node = build(session, null, new Set([session.id]));
    // A run and its family go to Scheduled tasks before any pin or project.
    if (!apart.has(session.id) && isPinned(session)) { pinned.push(node); continue; }
    const key = apart.has(session.id) ? SCHEDULED_KEY : filters.group !== 'project' ? '*' : session.project?.id ?? '';
    let group: ChatGroup | undefined = apart.has(session.id) ? scheduled : grouped.get(key);
    if (!group) {
      group = { key, name: filters.group !== 'project' ? null : privateNameOrNull(session.project?.name), root: privateNameOrNull(session.project?.root), nodes: [], needs: 0, latest: null };
      grouped.set(key, group);
    }
    if (!owners.has(group)) owners.set(group, new Set());
    group.nodes.push(node);
    collectOwners(session, owners.get(group)!);
    const time = interactionTime(session);
    if (time !== null && (group.latest === null || time > group.latest)) group.latest = time;
  }
  for (const [group, ids] of owners) {
    for (const id of ids) group.needs += needsOf(byId.get(id)!);
  }

  const groups = [...grouped.values()];
  if (filters.sort === 'name') {
    const sign = filters.dir === 'asc' ? 1 : -1;
    // Chats without a project come last in an alphabetical order.
    groups.sort((a, b) => (a.key === '' ? 1 : 0) - (b.key === '' ? 1 : 0)
      || sign * (a.name ?? '').localeCompare(b.name ?? '', undefined, { sensitivity: 'base', numeric: true }) || a.key.localeCompare(b.key));
  } else {
    // Otherwise a project goes where its first chat would go.
    groups.sort((a, b) => cmp(a.nodes[0].session, b.nodes[0].session));
  }

  return {
    pinned, groups, scheduled: scheduled.nodes.length ? scheduled : null, nodes, total: visible.length, matched: matched.size,
    primaryTotal: visible.filter(isPrimary).length, runTotal: visible.filter(isScheduledRun).length, scheduledTotal: visible.filter(session => apart.has(session.id)).length, filtering,
    disambiguation: disambiguate([...shown].map(id => byId.get(id)!), tails, env.providerLabel),
  };
}

/**
 * Same names, told apart by the first fact that differs for all of them:
 * folder ending, branch, provider, date, then a stable conversation number.
 */
export function disambiguate(sessions: AgentSession[], tails: Map<string, string>, providerLabel: (session: AgentSession) => string): Map<string, string> {
  const out = new Map<string, string>();
  const byName = new Map<string, AgentSession[]>();
  for (const session of sessions) {
    const key = fold(agentName(session));
    byName.set(key, [...(byName.get(key) ?? []), session]);
  }
  const facts: ((session: AgentSession) => string | null)[] = [
    session => (session.directory ? tails.get(session.directory) ?? session.directory : null),
    session => session.branch,
    session => providerLabel(session),
    session => session.lastInteractionAt?.at ? new Date(session.lastInteractionAt.at).toLocaleString() : null,
  ];
  for (const same of byName.values()) {
    if (same.length < 2) continue;
    const fact = facts.find(read => {
      const values = same.map(read);
      return values.every(Boolean) && new Set(values).size === same.length;
    });
    // A folder or branch that names the private topic does not tell two private names apart on screen (lib/privateName).
    same.sort((a,b) => stableId(a).localeCompare(stableId(b))).forEach((session, index) => out.set(session.id, privateName(agentDisplayText(fact?.(session), `Conversation ${index + 1}`))));
  }
  return out;
}

/** The listed chats above one, nearest first. */
export function listAncestors(model: ChatModel, id: string): string[] {
  const out: string[] = [];
  const seen = new Set([id]);
  for (let parent = model.nodes.get(id)?.parentId ?? null; parent && !seen.has(parent); parent = model.nodes.get(parent)?.parentId ?? null) {
    out.push(parent);
    seen.add(parent);
  }
  return out;
}

/* ───────────── Workers ───────────── */

/**
 * A worker, as the sources prove it: a background job with a native receipt
 * (`worker`), or a subagent with a reported launcher or containing
 * conversation (`spawnedBy`). Never recognised from a title, a folder or a
 * project name: an ordinary chat in a folder called `reader-17` is a chat.
 */
export const isWorker = (session: AgentSession) => Boolean(session.worker) || Boolean(session.spawnedBy);

export interface WorkerHiding {
  /** Projects left out of the list because every chat at their top is a worker. */
  groups: number;
  /** The chats those projects hold, subagents below them included. */
  chats: number;
}

/**
 * Leaves out of the list the projects whose top-level chats are all workers.
 * Display only: nothing is archived, and each chat stays reachable under its
 * parent, through search and filters, and with `show`. A project stays when
 * it holds the selected chat (`keep`), something waiting for you, a pinned or
 * promoted worker (your own choice), or anything while you search or filter.
 * Without grouping, the same rule applies to each top-level worker; the
 * Recent list itself uses the stricter `primaryRecent`.
 */
export function hideWorkerGroups(model: ChatModel, options: {
  show: boolean; grouped: boolean; keep: Set<string>; needsOf: (session: AgentSession) => number;
}): { model: ChatModel; hidden: WorkerHiding } {
  const hidden: WorkerHiding = { groups: 0, chats: 0 };
  if (options.show || model.filtering) return { model, hidden };
  const workerTop = (node: ChatNode) => isWorker(node.session) && !isPromoted(node.session) && !options.keep.has(node.session.id)
    && options.needsOf(node.session) === 0 && node.descendantNeeds === 0;
  let groups: ChatGroup[];
  if (options.grouped) {
    groups = model.groups.filter(group => {
      const onlyWorkers = group.needs === 0 && group.nodes.length > 0 && group.nodes.every(workerTop);
      if (!onlyWorkers) return true;
      hidden.groups += 1;
      hidden.chats += group.nodes.reduce((sum, node) => sum + 1 + node.descendants, 0);
      return false;
    });
  } else {
    groups = model.groups.map(group => {
      const nodes = group.nodes.filter(node => {
        if (!workerTop(node)) return true;
        hidden.chats += 1 + node.descendants;
        return false;
      });
      return nodes.length === group.nodes.length ? group : { ...group, nodes };
    }).filter(group => group.nodes.length > 0);
  }
  if (hidden.chats === 0) return { model, hidden };
  return { model: { ...model, groups }, hidden };
}

/**
 * A primary agent: a chat of your own, as the sources prove it, decided in
 * this order:
 * 1. a scheduled-task run (`isScheduledRun`): never primary, even pinned or
 *    shown as its own chat; it is listed under Scheduled tasks;
 * 2. shown as its own chat by you (`promoted`): primary;
 * 3. a native worker receipt (`worker`): a background job, never primary;
 * 4. a proven native fork or continuation (`forkedFrom`, `continuedFrom`): a
 *    main conversation of its own, even if a provider also reports a parent;
 * 5. a native background session (`kind: 'background'`): not primary, even
 *    without a parent or a worker receipt;
 * 6. a provider subagent link (`spawnedBy`, any relation, task-only included):
 *    not primary, even when its parent is not loaded;
 * 7. anything else: a main conversation.
 * Never recognised from a title, a folder or a project name.
 */
export function isPrimary(session: AgentSession): boolean {
  if (isScheduledRun(session)) return false;
  if (isPromoted(session)) return true;
  if (session.worker) return false;
  const native = nativeActionsOf(session);
  if (native.forkedFrom || native.continuedFrom) return true;
  if (session.kind === 'background') return false;
  return !session.spawnedBy;
}

/**
 * Recent interactions, without grouping: one flat list of primary agents in
 * the list's order. Every other chat leaves it at any depth, pinned or waiting
 * for you, its parent loaded or not, and so does a chat listed only as the
 * context of one. Display only: nothing is archived, and each chat stays
 * reachable through search, with the worker toggle and by its own address;
 * the open chat (`keep`) stays listed, as itself and with its own labels.
 * Scheduled tasks get the same flat treatment, apart: the runs themselves
 * (and chats you show as their own), never their subagents.
 */
export function primaryRecent(model: ChatModel, options: {
  keep: Set<string>; sort: RosterSort; dir: SortDirection; needsOf: (session: AgentSession) => number;
}): { model: ChatModel; hidden: WorkerHiding } {
  const hidden: WorkerHiding = { groups: 0, chats: 0 };
  let keptOthers = 0;
  const collect = (list: ChatNode[], into: ChatNode[]) => list.forEach(node => {
    if (!node.context) {
      const listed = isPrimary(node.session) || isScheduledRun(node.session);
      if (listed || options.keep.has(node.session.id)) {
        into.push({ ...node, parentId: null, children: [], stubs: [] });
        if (!listed) keptOthers += 1;
      } else hidden.chats += 1;
    }
    collect(node.children, into);
  });
  // The same order the full list uses, so a main chat keeps its place.
  const cmp = chatComparator(options.sort, options.dir, session => options.needsOf(session) + (model.nodes.get(session.id)?.descendantNeeds ?? 0));
  const byCmp = (a: ChatNode, b: ChatNode) => cmp(a.session, b.session);
  const pinned: ChatNode[] = [];
  collect(model.pinned, pinned);
  pinned.sort(byCmp);
  const rows: ChatNode[] = [];
  model.groups.forEach(group => collect(group.nodes, rows));
  rows.sort(byCmp);
  const runs: ChatNode[] = [];
  if (model.scheduled) collect(model.scheduled.nodes, runs);
  runs.sort(byCmp);
  const flatGroup = (key: string, list: ChatNode[]): ChatGroup => {
    let latest: number | null = null;
    for (const node of list) {
      const time = interactionTime(node.session);
      if (time !== null && (latest === null || time > latest)) latest = time;
    }
    return { key, name: null, root: null, nodes: list, needs: list.reduce((sum, node) => sum + options.needsOf(node.session), 0), latest };
  };
  const groups: ChatGroup[] = rows.length ? [flatGroup('*', rows)] : [];
  const scheduled = runs.length && model.scheduled ? { ...flatGroup(SCHEDULED_KEY, runs), runs: model.scheduled.runs } : null;
  const nodes = new Map([...pinned, ...rows, ...runs].map(node => [node.session.id, node] as const));
  return {
    model: {
      ...model, pinned, groups, scheduled, nodes,
      matched: pinned.length + rows.length + runs.length, total: model.primaryTotal + model.runTotal + keptOthers,
    },
    hidden,
  };
}

/** Holds the list's order fixed (with new keys at the end) by the rank of each key in a held order. */
export function applyRank(model: ChatModel, rank: Map<string, number> | null): ChatModel {
  if (!rank) return model;
  const at = (key: string) => rank.get(key) ?? Number.POSITIVE_INFINITY;
  // `sort` is stable: keys the held order does not know keep their fresh order, after the known ones.
  const order = (list: ChatNode[]): ChatNode[] => [...list].sort((a, b) => at(a.session.id) - at(b.session.id))
    .map(node => (node.children.length ? { ...node, children: order(node.children) } : node));
  return {
    ...model,
    pinned: order(model.pinned),
    groups: [...model.groups].sort((a, b) => at(`g:${a.key}`) - at(`g:${b.key}`)).map(group => ({ ...group, nodes: order(group.nodes) })),
    scheduled: model.scheduled && { ...model.scheduled, nodes: order(model.scheduled.nodes) },
  };
}

/** Every key of the list in display order: groups as `g:<key>`, chats by ID; scheduled tasks last. */
export function orderKeys(model: ChatModel): string[] {
  const out: string[] = [];
  const walk = (nodes: ChatNode[]) => nodes.forEach(node => { out.push(node.session.id); walk(node.children); });
  walk(model.pinned);
  model.groups.forEach(group => { out.push(`g:${group.key}`); walk(group.nodes); });
  if (model.scheduled) { out.push(`g:${model.scheduled.key}`); walk(model.scheduled.nodes); }
  return out;
}

/* ───────────── Per-device view state ───────────── */

/** A map of explicit open/closed choices, kept on this device. */
export function useStoredFlags(key: string): [Record<string, boolean>, (id: string, value: boolean | null) => void, (next: Record<string, boolean>) => void] {
  const [flags, setFlags] = useState<Record<string, boolean>>(() => {
    try {
      const value = JSON.parse(localStorage.getItem(key) ?? '{}') as unknown;
      return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, boolean> : {};
    } catch { return {}; }
  });
  const write = useCallback((next: Record<string, boolean>) => {
    // Bounded: the oldest choices go first.
    const entries = Object.entries(next).slice(-400);
    const kept = Object.fromEntries(entries);
    try { localStorage.setItem(key, JSON.stringify(kept)); } catch { /* In-memory only. */ }
    setFlags(kept);
  }, [key]);
  const setOne = useCallback((id: string, value: boolean | null) => {
    setFlags(previous => {
      const next = { ...previous };
      delete next[id];
      if (value !== null) next[id] = value;
      const entries = Object.entries(next).slice(-400);
      const kept = Object.fromEntries(entries);
      try { localStorage.setItem(key, JSON.stringify(kept)); } catch { /* In-memory only. */ }
      return kept;
    });
  }, [key]);
  return [flags, setOne, write];
}
