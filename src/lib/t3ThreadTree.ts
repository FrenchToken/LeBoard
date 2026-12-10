import type { T3ProjectSummary, T3ThreadPref, T3ThreadSummary } from '../../shared/t3-chat';

export interface T3ThreadNode {
  thread: T3ThreadSummary;
  pref: T3ThreadPref | null;
  effectiveParentId: string | null;
  effectiveTitle: string;
  isProjectMode: boolean;
  isPinned: boolean;
  isArchived: boolean;
  depth: number;
  children: T3ThreadNode[];
  totalDescendants: number;
  hasActiveDescendant: boolean;
  hasWaitingDescendant: boolean;
}

export interface T3ProjectGroup {
  projectId: string | null;
  projectName: string;
  nodes: T3ThreadNode[];
  totalThreads: number;
  activeCount: number;
  waitingCount: number;
  latestActivityAt: string;
}

export interface T3ThreadTreeFilter {
  query?: string;
  projectFilter?: string;
  providerFilter?: string;
  statusFilter?: 'all' | 'active' | 'waiting';
  nested?: boolean;
  includeArchived?: boolean;
  unassignedLabel?: string;
}

export interface T3ThreadTreeResult {
  pinnedProjects: T3ThreadNode[];
  pinnedThreads: T3ThreadNode[];
  projectGroups: T3ProjectGroup[];
  /** Lookup of every non-archived node in the full unfiltered hierarchy (for header breadcrumbs & dispatcher sub-agent bars). */
  nodeById: ReadonlyMap<string, T3ThreadNode>;
  /** Cycle-safe parent map (`childId -> parentId`) over all non-archived threads. */
  parentById: ReadonlyMap<string, string>;
  totalVisibleCount: number;
  activeCount: number;
  waitingCount: number;
}

function activityTime(thread: T3ThreadSummary): string {
  return thread.updatedAt ?? thread.createdAt ?? '';
}

function nodeLatestTime(node: T3ThreadNode): string {
  let latest = activityTime(node.thread);
  for (const child of node.children) {
    const sub = nodeLatestTime(child);
    if (sub > latest) latest = sub;
  }
  return latest;
}

function isNodeActive(node: T3ThreadNode): boolean {
  return node.thread.working || node.thread.waitingForApproval || node.hasActiveDescendant || node.hasWaitingDescendant;
}

function compareNodesByActivity(a: T3ThreadNode, b: T3ThreadNode): number {
  const aWait = a.thread.waitingForApproval || a.hasWaitingDescendant ? 1 : 0;
  const bWait = b.thread.waitingForApproval || b.hasWaitingDescendant ? 1 : 0;
  if (aWait !== bWait) return bWait - aWait;

  const aActive = isNodeActive(a) ? 1 : 0;
  const bActive = isNodeActive(b) ? 1 : 0;
  if (aActive !== bActive) return bActive - aActive;

  const timeCmp = nodeLatestTime(b).localeCompare(nodeLatestTime(a));
  if (timeCmp !== 0) return timeCmp;
  return a.thread.id.localeCompare(b.thread.id);
}

function comparePinnedNodes(a: T3ThreadNode, b: T3ThreadNode): number {
  const aPin = a.pref?.pinnedAt ?? a.thread.t3PinnedAt ?? '';
  const bPin = b.pref?.pinnedAt ?? b.thread.t3PinnedAt ?? '';
  if (aPin && bPin && aPin !== bPin) return aPin.localeCompare(bPin);
  if (aPin && !bPin) return -1;
  if (!aPin && bPin) return 1;
  return compareNodesByActivity(a, b);
}

function hasActiveFilter(filter: T3ThreadTreeFilter): boolean {
  return Boolean(
    filter.query?.trim() ||
    (filter.projectFilter && filter.projectFilter !== 'all') ||
    (filter.providerFilter && filter.providerFilter !== 'all') ||
    (filter.statusFilter && filter.statusFilter !== 'all'),
  );
}

function nodeMatchesDirect(node: T3ThreadNode, filter: T3ThreadTreeFilter, needle: string): boolean {
  if (filter.projectFilter && filter.projectFilter !== 'all') {
    if (node.thread.projectId !== filter.projectFilter) return false;
  }
  if (filter.providerFilter && filter.providerFilter !== 'all') {
    if (node.thread.provider !== filter.providerFilter) return false;
  }
  if (filter.statusFilter === 'active' && !node.thread.working) return false;
  if (filter.statusFilter === 'waiting' && !node.thread.waitingForApproval) return false;
  if (needle) {
    const hay = `${node.effectiveTitle} ${node.thread.title} ${node.thread.projectName ?? ''} ${node.thread.provider ?? ''} ${node.thread.model ?? ''} ${node.thread.branch ?? ''} ${node.thread.id}`.toLowerCase();
    if (!hay.includes(needle)) return false;
  }
  return true;
}

function recalcNode(node: T3ThreadNode, depth: number, children: T3ThreadNode[]): T3ThreadNode {
  let totalDescendants = 0;
  let hasActiveDescendant = false;
  let hasWaitingDescendant = false;
  for (const child of children) {
    totalDescendants += 1 + child.totalDescendants;
    if (child.thread.working || child.hasActiveDescendant) hasActiveDescendant = true;
    if (child.thread.waitingForApproval || child.hasWaitingDescendant) hasWaitingDescendant = true;
  }
  return {
    ...node,
    depth,
    children,
    totalDescendants,
    hasActiveDescendant,
    hasWaitingDescendant,
  };
}

function filterSubtree(node: T3ThreadNode, filter: T3ThreadTreeFilter, needle: string, depth: number): T3ThreadNode | null {
  const matchedChildren: T3ThreadNode[] = [];
  for (const child of node.children) {
    const kept = filterSubtree(child, filter, needle, depth + 1);
    if (kept) matchedChildren.push(kept);
  }
  matchedChildren.sort(compareNodesByActivity);
  const selfMatches = nodeMatchesDirect(node, filter, needle);
  if (!selfMatches && matchedChildren.length === 0) return null;
  return recalcNode(node, depth, matchedChildren);
}

function countTreeStats(nodes: readonly T3ThreadNode[]): { total: number; active: number; waiting: number } {
  let total = 0;
  let active = 0;
  let waiting = 0;
  const walk = (list: readonly T3ThreadNode[]) => {
    for (const n of list) {
      total += 1;
      if (n.thread.working) active += 1;
      if (n.thread.waitingForApproval) waiting += 1;
      if (n.children.length > 0) walk(n.children);
    }
  };
  walk(nodes);
  return { total, active, waiting };
}

/**
 * Pure, cycle-safe recursive hierarchy builder over T3 Code threads + local Board preferences.
 * Produces top-level Pinned Project Dispatchers, Pinned Threads, and Project Directory groups.
 */
export function buildT3ThreadTree(
  threads: readonly T3ThreadSummary[],
  prefs: Readonly<Record<string, T3ThreadPref>>,
  filter: T3ThreadTreeFilter = {},
  projects: readonly T3ProjectSummary[] = [],
): T3ThreadTreeResult {
  const includeArchived = filter.includeArchived === true;
  const nested = filter.nested !== false;
  const needle = (filter.query ?? '').trim().toLowerCase();
  const projectNameById = new Map<string, string>();
  for (const proj of projects) projectNameById.set(proj.id, proj.title);

  // 1. Collect non-archived threads (deduplicated by id).
  const visibleThreads: T3ThreadSummary[] = [];
  const seenIds = new Set<string>();
  for (const thread of threads) {
    if (seenIds.has(thread.id)) continue;
    const pref = prefs[thread.id] ?? null;
    const isArchived = Boolean(thread.archived || pref?.archived);
    if (isArchived && !includeArchived) continue;
    seenIds.add(thread.id);
    visibleThreads.push(thread);
  }

  const threadById = new Map<string, T3ThreadSummary>();
  for (const t of visibleThreads) threadById.set(t.id, t);

  // 2. Resolve raw effectiveParentId and break cycles safely so no thread is ever dropped.
  const rawParent = new Map<string, string>();
  for (const thread of visibleThreads) {
    const pref = prefs[thread.id] ?? null;
    const candidate = pref?.parentOverride ?? thread.parentThreadId ?? null;
    if (candidate && candidate !== thread.id && threadById.has(candidate)) {
      rawParent.set(thread.id, candidate);
    }
  }

  const parentById = new Map<string, string>();
  const resolvedState = new Map<string, 'visiting' | 'done'>();

  const resolveParent = (id: string) => {
    if (resolvedState.get(id) === 'done') return;
    const chain: string[] = [];
    const chainIndex = new Map<string, number>();
    let cursor: string | undefined = id;
    while (cursor && resolvedState.get(cursor) !== 'done') {
      if (chainIndex.has(cursor)) {
        // Cycle found: break the back-edge at the node that closed the cycle.
        const cycleStart = chainIndex.get(cursor)!;
        const breaker = chain[chain.length - 1]!;
        rawParent.delete(breaker);
        // Mark all visited nodes as ready to be recorded cleanly.
        for (let i = cycleStart; i < chain.length; i += 1) {
          resolvedState.set(chain[i]!, 'visiting');
        }
        break;
      }
      chainIndex.set(cursor, chain.length);
      chain.push(cursor);
      resolvedState.set(cursor, 'visiting');
      cursor = rawParent.get(cursor);
    }
    for (const nodeId of chain) {
      const p = rawParent.get(nodeId);
      if (p) parentById.set(nodeId, p);
      resolvedState.set(nodeId, 'done');
    }
  };

  for (const thread of visibleThreads) resolveParent(thread.id);

  // 3. Build child adjacency list.
  const childrenIdsByParent = new Map<string, string[]>();
  const rootIds: string[] = [];
  for (const thread of visibleThreads) {
    const p = parentById.get(thread.id);
    if (p) {
      let arr = childrenIdsByParent.get(p);
      if (!arr) {
        arr = [];
        childrenIdsByParent.set(p, arr);
      }
      arr.push(thread.id);
    } else {
      rootIds.push(thread.id);
    }
  }

  // 4. Construct full recursive T3ThreadNode forest.
  const nodeById = new Map<string, T3ThreadNode>();
  const buildFullNode = (id: string, depth: number): T3ThreadNode => {
    const thread = threadById.get(id)!;
    const pref = prefs[id] ?? null;
    const isProjectMode = Boolean(pref?.projectMode);
    const isPinned = Boolean(pref?.pinned || pref?.projectMode);
    const isArchived = Boolean(thread.archived || pref?.archived);
    const effectiveParentId = parentById.get(id) ?? null;
    const effectiveTitle = pref?.customTitle?.trim() || thread.title;

    const childIds = childrenIdsByParent.get(id) ?? [];
    const builtChildren = childIds.map(cid => buildFullNode(cid, depth + 1));
    builtChildren.sort(compareNodesByActivity);

    const base: T3ThreadNode = {
      thread,
      pref,
      effectiveParentId,
      effectiveTitle,
      isProjectMode,
      isPinned,
      isArchived,
      depth,
      children: [],
      totalDescendants: 0,
      hasActiveDescendant: false,
      hasWaitingDescendant: false,
    };
    const full = recalcNode(base, depth, builtChildren);
    nodeById.set(id, full);
    return full;
  };

  const fullRoots = rootIds.map(id => buildFullNode(id, 0));

  // Count global active/waiting over non-archived threads (before search/status filtering, useful for badges).
  let activeCount = 0;
  let waitingCount = 0;
  for (const t of visibleThreads) {
    if (t.working) activeCount += 1;
    if (t.waitingForApproval) waitingCount += 1;
  }

  // 5. Build pinnedProjects, pinnedThreads, and projectGroups according to `nested` + filters.
  const applyFilter = hasActiveFilter(filter);

  const adaptNodeForDisplay = (node: T3ThreadNode): T3ThreadNode | null => {
    if (!nested) {
      const flat = recalcNode(node, 0, []);
      return applyFilter ? (nodeMatchesDirect(flat, filter, needle) ? flat : null) : flat;
    }
    if (!applyFilter) {
      // Re-zero depth when displayed as a top-level pinned item.
      const redepth = (n: T3ThreadNode, d: number): T3ThreadNode =>
        recalcNode(n, d, n.children.map(c => redepth(c, d + 1)));
      return node.depth === 0 ? node : redepth(node, 0);
    }
    return filterSubtree(node, filter, needle, 0);
  };

  const pinnedProjects: T3ThreadNode[] = [];
  const pinnedThreads: T3ThreadNode[] = [];
  const pinnedIdSet = new Set<string>();

  for (const node of nodeById.values()) {
    if (!node.isPinned) continue;
    const adapted = adaptNodeForDisplay(node);
    if (!adapted) continue;
    pinnedIdSet.add(node.thread.id);
    if (node.isProjectMode) pinnedProjects.push(adapted);
    else pinnedThreads.push(adapted);
  }
  pinnedProjects.sort(comparePinnedNodes);
  pinnedThreads.sort(comparePinnedNodes);

  // Build project directory groups from non-pinned items (roots when nested, all non-pinned nodes when flat).
  const candidateNodes: T3ThreadNode[] = nested
    ? fullRoots.filter(root => !pinnedIdSet.has(root.thread.id))
    : [...nodeById.values()].filter(n => !pinnedIdSet.has(n.thread.id));

  const groupMap = new Map<string, { projectId: string | null; projectName: string; nodes: T3ThreadNode[] }>();
  const unassignedLabel = filter.unassignedLabel ?? 'Other';

  for (const candidate of candidateNodes) {
    const adapted = adaptNodeForDisplay(candidate);
    if (!adapted) continue;
    const pid = adapted.thread.projectId ?? null;
    const key = pid ?? '__none__';
    const pname =
      adapted.thread.projectName ??
      (pid ? projectNameById.get(pid) : null) ??
      unassignedLabel;
    let group = groupMap.get(key);
    if (!group) {
      group = { projectId: pid, projectName: pname, nodes: [] };
      groupMap.set(key, group);
    }
    group.nodes.push(adapted);
  }

  const projectGroups: T3ProjectGroup[] = [];
  for (const group of groupMap.values()) {
    group.nodes.sort(compareNodesByActivity);
    const stats = countTreeStats(group.nodes);
    let latestActivityAt = '';
    for (const node of group.nodes) {
      const t = nodeLatestTime(node);
      if (t > latestActivityAt) latestActivityAt = t;
    }
    projectGroups.push({
      projectId: group.projectId,
      projectName: group.projectName,
      nodes: group.nodes,
      totalThreads: stats.total,
      activeCount: stats.active,
      waitingCount: stats.waiting,
      latestActivityAt,
    });
  }

  projectGroups.sort((a, b) => {
    const aWait = a.waitingCount > 0 ? 1 : 0;
    const bWait = b.waitingCount > 0 ? 1 : 0;
    if (aWait !== bWait) return bWait - aWait;
    const aAct = a.activeCount > 0 ? 1 : 0;
    const bAct = b.activeCount > 0 ? 1 : 0;
    if (aAct !== bAct) return bAct - aAct;
    const timeCmp = b.latestActivityAt.localeCompare(a.latestActivityAt);
    if (timeCmp !== 0) return timeCmp;
    return a.projectName.localeCompare(b.projectName);
  });

  // Compute total unique visible thread count across pinned + project groups.
  const countedVisible = new Set<string>();
  const collectVisible = (list: readonly T3ThreadNode[]) => {
    for (const n of list) {
      countedVisible.add(n.thread.id);
      if (n.children.length > 0) collectVisible(n.children);
    }
  };
  collectVisible(pinnedProjects);
  collectVisible(pinnedThreads);
  for (const g of projectGroups) collectVisible(g.nodes);

  return {
    pinnedProjects,
    pinnedThreads,
    projectGroups,
    nodeById,
    parentById,
    totalVisibleCount: countedVisible.size,
    activeCount,
    waitingCount,
  };
}

/** Collects all ancestor thread IDs for a selected thread (for auto-expanding branches). */
export function collectT3AncestorIds(parentById: ReadonlyMap<string, string>, threadId: string | null): Set<string> {
  const out = new Set<string>();
  if (!threadId) return out;
  let cur = parentById.get(threadId);
  const guard = new Set<string>([threadId]);
  while (cur && !guard.has(cur)) {
    guard.add(cur);
    out.add(cur);
    cur = parentById.get(cur);
  }
  return out;
}

/** Short, calm display name for a model slug (strips optional provider prefix like `anthropic/`). */
export function formatShortModel(model: string | null | undefined, provider?: string | null): string {
  const raw = model?.trim();
  if (raw) {
    const slash = raw.lastIndexOf('/');
    return slash >= 0 && slash < raw.length - 1 ? raw.slice(slash + 1) : raw;
  }
  if (provider === 'claude') return 'Claude';
  if (provider === 'codex') return 'Codex';
  if (provider === 'gemini') return 'Gemini';
  return provider ?? 'Agent';
}

/**
 * Opening system/orchestration directive prepended when launching a thread in Project Mode (Dispatcher).
 * Instructs the agent to stay strictly in orchestration mode: decompose work, delegate sub-agents
 * across providers (Claude, Codex, Gemini) as best suited, monitor progress, and synthesize results.
 */
export function buildProjectDispatcherPrompt(goal: string, fr: boolean): string {
  const trimmed = goal.trim();
  if (fr) {
    return [
      '[MODE PROJET · DISPATCHER]',
      'Tu es en Mode Projet (Dispatcher). Ton rôle est strictement d’orchestrer :',
      '- Décompose l’objectif en tâches claires et indépendantes.',
      '- Délègue l’exécution à des sous-agents spécialisés (Claude, Codex ou Gemini selon la tâche la plus adaptée) au lieu de tout faire toi-même en direct.',
      '- Suis l’avancement des sous-agents, arbitre les blocages, vérifie leurs livrables et synthétise un point clair.',
      '',
      `Objectif du projet : ${trimmed}`,
    ].join('\n');
  }
  return [
    '[PROJECT MODE · DISPATCHER]',
    'You are operating in Project Mode (Dispatcher). Your role is strictly to orchestrate:',
    '- Break the objective into clear, well-scoped tasks.',
    '- Dispatch specialized sub-agents (across Claude, Codex, or Gemini as best suited) instead of implementing everything directly yourself.',
    '- Monitor sub-agent progress, unblock issues, verify outputs, and synthesize concise results.',
    '',
    `Project objective: ${trimmed}`,
  ].join('\n');
}
