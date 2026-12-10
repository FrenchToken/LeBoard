import type { TeamNode } from '../../shared/agents-team';
import { agentDisplayText } from '../../shared/agents-team';

/**
 * Pure hierarchy & project-grouping helpers for the Agents rail.
 * Supports:
 * - Multiple switchable views (`project`, `tree`, `team`)
 * - Arbitrary-depth recursive sub-agent nesting (`agent › sub-agent › sub-sub-agent`)
 * - Cycle-safe tree construction, active-first ordering, scratch-project folding, and privacy masking
 */

export const AGENT_RAIL_VIEWS = ['project', 'tree', 'team'] as const;
export type AgentRailView = typeof AGENT_RAIL_VIEWS[number];

export const AGENT_RAIL_VIEW_KEY = 'mb.agentsRailView';
export const AGENT_RAIL_NESTED_KEY = 'mb.agentsRailNested';
export const AGENT_RAIL_ACTIVE_KEY = 'mb.agentsRailActiveOnly';

export interface AgentTreeNode {
  node: TeamNode;
  children: AgentTreeNode[];
  depth: number;
  totalCount: number;
  activeCount: number;
  rank: number;
  latestAt: number;
}

export interface AgentProjectGroup {
  key: string;
  rawProject: string | null;
  label: string;
  isPrivate: boolean;
  isScratch: boolean;
  roots: AgentTreeNode[];
  totalCount: number;
  activeCount: number;
  rank: number;
  latestAt: number;
}

export interface AgentProjectTag {
  label: string;
  isPrivate: boolean;
  isScratch: boolean;
}

export interface ResolveProjectTagOptions {
  reveal?: boolean;
  isPrivateProject?: (project: string) => boolean;
  privateLabel?: string;
  scratchLabel?: string;
}

const STATE_RANK: Record<TeamNode['presence']['state'], number> = {
  working: 0,
  waiting: 1,
  elsewhere: 2,
  ready: 4,
  off: 5,
  finished: 5,
  failed: 5,
};

const SCRATCH_PROJECT_RE = /^(?:scratch|tmp|temp|eval|cards|reader|test)[-_]/i;

export function isActiveNode(node: TeamNode): boolean {
  const s = node.presence.state;
  return s === 'working' || s === 'waiting' || s === 'elsewhere' || Boolean(node.assignmentActive);
}

export function nodeRank(node: TeamNode): number {
  const base = STATE_RANK[node.presence.state] ?? 5;
  if (base <= 2) return base;
  return node.assignmentActive ? 3 : base;
}

export function nodeActivityAt(node: TeamNode): number {
  const a = Date.parse(node.lastActivityAt ?? '') || 0;
  const b = Date.parse(node.presence.since ?? '') || 0;
  const c = Date.parse(node.createdAt ?? '') || 0;
  return Math.max(a, b, c);
}

export function isScratchProject(project: string | null | undefined): boolean {
  if (!project) return false;
  return SCRATCH_PROJECT_RE.test(project.trim());
}

/**
 * Resolves a quiet project tag for a node in global `Arbre` view.
 * Returns null when the node has no project or matches its parent's project (avoiding visual noise),
 * while surfacing cross-project sub-agents and masking private projects when `!reveal`.
 */
export function resolveProjectTag(
  node: TeamNode,
  parentProject?: string | null,
  options: ResolveProjectTagOptions = {},
): AgentProjectTag | null {
  const raw = node.project?.trim() || null;
  if (!raw) return null;
  const parent = parentProject?.trim() || null;
  if (parent && raw === parent) return null;

  const {
    reveal = true,
    isPrivateProject,
    privateLabel = 'Projet privé',
    scratchLabel = 'Brouillon',
  } = options;

  if (isScratchProject(raw)) {
    return { label: scratchLabel, isPrivate: false, isScratch: true };
  }
  if (!reveal && isPrivateProject?.(raw)) {
    return { label: privateLabel, isPrivate: true, isScratch: false };
  }
  return { label: raw, isPrivate: false, isScratch: false };
}

export function readRailView(): AgentRailView {
  try {
    const saved = localStorage.getItem(AGENT_RAIL_VIEW_KEY);
    if (saved === 'project' || saved === 'tree' || saved === 'team') return saved;
  } catch { /* ignore */ }
  return 'project';
}

export function writeRailView(view: AgentRailView): void {
  try { localStorage.setItem(AGENT_RAIL_VIEW_KEY, view); } catch { /* ignore */ }
}

export function readRailBool(key: string, fallback: boolean): boolean {
  try {
    const saved = localStorage.getItem(key);
    if (saved === '1') return true;
    if (saved === '0') return false;
  } catch { /* ignore */ }
  return fallback;
}

export function writeRailBool(key: string, value: boolean): void {
  try { localStorage.setItem(key, value ? '1' : '0'); } catch { /* ignore */ }
}

function sortTreeNodes(list: AgentTreeNode[]): AgentTreeNode[] {
  return list.sort((a, b) => {
    const aLive = a.rank <= 3 ? a.rank : 99;
    const bLive = b.rank <= 3 ? b.rank : 99;
    if (aLive !== bLive) return aLive - bLive;
    if (b.latestAt !== a.latestAt) return b.latestAt - a.latestAt;
    if (a.rank !== b.rank) return a.rank - b.rank;
    return a.node.name.localeCompare(b.node.name);
  });
}

/**
 * Builds a cycle-safe recursive forest of arbitrary depth from flat TeamNodes.
 * When `nested` is false, returns every node as a flat depth-0 root.
 */
export function buildAgentForest(
  nodes: TeamNode[],
  options: { nested?: boolean; fallbackToOwner?: boolean } = {},
): AgentTreeNode[] {
  const { nested = true, fallbackToOwner = true } = options;

  if (!nested) {
    const flat: AgentTreeNode[] = nodes.map(node => ({
      node,
      children: [],
      depth: 0,
      totalCount: 1,
      activeCount: isActiveNode(node) ? 1 : 0,
      rank: nodeRank(node),
      latestAt: nodeActivityAt(node),
    }));
    return sortTreeNodes(flat);
  }

  const byId = new Map<string, TeamNode>();
  for (const node of nodes) byId.set(node.sessionId, node);

  // Resolve parent links and break cycles safely so every node is placed exactly once.
  const parentOf = new Map<string, string | null>();
  for (const node of nodes) {
    let parent: string | null = null;
    if (node.parentId && node.parentId !== node.sessionId && byId.has(node.parentId)) {
      parent = node.parentId;
    } else if (fallbackToOwner && !node.mainId && node.ownerId && node.ownerId !== node.sessionId && byId.has(node.ownerId)) {
      parent = node.ownerId;
    }
    parentOf.set(node.sessionId, parent);
  }

  // Break any cycle by severing the link that closes the loop.
  for (const node of nodes) {
    const visited = new Set<string>([node.sessionId]);
    let cur = parentOf.get(node.sessionId) ?? null;
    while (cur) {
      if (visited.has(cur)) {
        parentOf.set(node.sessionId, null);
        break;
      }
      visited.add(cur);
      cur = parentOf.get(cur) ?? null;
    }
  }

  const childrenMap = new Map<string, TeamNode[]>();
  const rootNodes: TeamNode[] = [];
  for (const node of nodes) {
    const p = parentOf.get(node.sessionId);
    if (p) {
      const bucket = childrenMap.get(p) ?? [];
      bucket.push(node);
      childrenMap.set(p, bucket);
    } else {
      rootNodes.push(node);
    }
  }

  const buildSubtree = (node: TeamNode, depth: number, seen: Set<string>): AgentTreeNode => {
    seen.add(node.sessionId);
    const rawChildren = (childrenMap.get(node.sessionId) ?? []).filter(c => !seen.has(c.sessionId));
    const children = sortTreeNodes(rawChildren.map(child => buildSubtree(child, depth + 1, seen)));
    let totalCount = 1;
    let activeCount = isActiveNode(node) ? 1 : 0;
    let rank = nodeRank(node);
    let latestAt = nodeActivityAt(node);
    for (const child of children) {
      totalCount += child.totalCount;
      activeCount += child.activeCount;
      if (child.rank < rank) rank = child.rank;
      if (child.latestAt > latestAt) latestAt = child.latestAt;
    }
    return { node, children, depth, totalCount, activeCount, rank, latestAt };
  };

  const seen = new Set<string>();
  const forest = rootNodes.map(root => buildSubtree(root, 0, seen));
  // Safety net: if any node remained unvisited (disconnected cycle), attach as root.
  for (const node of nodes) {
    if (!seen.has(node.sessionId)) forest.push(buildSubtree(node, 0, seen));
  }
  return sortTreeNodes(forest);
}

export function treeContainsId(tree: AgentTreeNode, targetId: string | null): boolean {
  if (!targetId) return false;
  if (tree.node.sessionId === targetId) return true;
  return tree.children.some(child => treeContainsId(child, targetId));
}

export function forestContainsId(forest: AgentTreeNode[], targetId: string | null): boolean {
  if (!targetId) return false;
  return forest.some(tree => treeContainsId(tree, targetId));
}

export function forestHasNestedChildren(forest: AgentTreeNode[]): boolean {
  return forest.some(tree => tree.children.length > 0);
}

export function countNestedBranches(forest: AgentTreeNode[]): number {
  let count = 0;
  for (const tree of forest) {
    if (tree.children.length > 0) {
      count += 1 + countNestedBranches(tree.children);
    }
  }
  return count;
}

/** Collects all ancestor sessionIds leading down to `selectedId` so the tree auto-expands to reveal it. */
export function collectAncestorIds(forest: AgentTreeNode[], selectedId: string | null): Set<string> {
  const ancestors = new Set<string>();
  if (!selectedId) return ancestors;
  const walk = (tree: AgentTreeNode): boolean => {
    if (tree.node.sessionId === selectedId) return true;
    for (const child of tree.children) {
      if (walk(child)) {
        ancestors.add(tree.node.sessionId);
        return true;
      }
    }
    return false;
  };
  for (const root of forest) walk(root);
  return ancestors;
}

/** Filters a forest while keeping ancestor chains for any matching descendant. */
export function filterAgentForest(
  forest: AgentTreeNode[],
  predicate: (node: TeamNode) => boolean,
): AgentTreeNode[] {
  const out: AgentTreeNode[] = [];
  for (const tree of forest) {
    const filteredChildren = filterAgentForest(tree.children, predicate);
    if (!predicate(tree.node) && filteredChildren.length === 0) continue;
    let totalCount = 1;
    let activeCount = isActiveNode(tree.node) ? 1 : 0;
    let rank = nodeRank(tree.node);
    let latestAt = nodeActivityAt(tree.node);
    for (const child of filteredChildren) {
      totalCount += child.totalCount;
      activeCount += child.activeCount;
      if (child.rank < rank) rank = child.rank;
      if (child.latestAt > latestAt) latestAt = child.latestAt;
    }
    out.push({
      ...tree,
      children: filteredChildren,
      totalCount,
      activeCount,
      rank,
      latestAt,
    });
  }
  return sortTreeNodes(out);
}

export function nodeMatchesQuery(
  node: TeamNode,
  rawQuery: string,
  options: { reveal?: boolean; isPrivateProject?: (project: string) => boolean } = {},
): boolean {
  const q = rawQuery.trim().toLowerCase();
  if (!q) return true;
  const { reveal = true, isPrivateProject } = options;
  const rawProject = node.project?.trim() || '';
  const searchableProject = rawProject && (!reveal && isPrivateProject?.(rawProject)) ? '' : rawProject;
  const hay = [
    agentDisplayText(node.name, ''),
    node.task ? agentDisplayText(node.task, '') : '',
    searchableProject,
    node.ticket?.title ?? '',
    node.mainId ?? '',
  ].join(' ').toLowerCase();
  return hay.includes(q);
}

export interface GroupByProjectOptions {
  nested?: boolean;
  activeOnly?: boolean;
  query?: string;
  reveal?: boolean;
  isPrivateProject?: (project: string) => boolean;
  privateLabel?: string;
  unassignedLabel?: string;
  scratchLabel?: string;
}

export function groupAgentsByProject(
  nodes: TeamNode[],
  options: GroupByProjectOptions = {},
): { projects: AgentProjectGroup[]; scratch: AgentProjectGroup | null } {
  const {
    nested = true,
    activeOnly = false,
    query = '',
    reveal = true,
    isPrivateProject,
    privateLabel = 'Projet privé',
    unassignedLabel = 'Sans projet',
    scratchLabel = 'Brouillons & tests',
  } = options;

  const visible = nodes.filter(n => !n.background);
  const buckets = new Map<string, { rawProject: string | null; label: string; isPrivate: boolean; isScratch: boolean; nodes: TeamNode[] }>();

  for (const node of visible) {
    const raw = node.project?.trim() || null;
    let key: string;
    let label: string;
    let isPrivate = false;
    let isScratch = false;

    if (!raw) {
      key = '__none__';
      label = unassignedLabel;
    } else if (isScratchProject(raw)) {
      key = '__scratch__';
      label = scratchLabel;
      isScratch = true;
    } else if (!reveal && isPrivateProject?.(raw)) {
      key = '__private__';
      label = privateLabel;
      isPrivate = true;
    } else {
      key = `proj:${raw}`;
      label = raw;
    }

    const bucket = buckets.get(key) ?? { rawProject: isPrivate || isScratch ? null : raw, label, isPrivate, isScratch, nodes: [] };
    bucket.nodes.push(node);
    buckets.set(key, bucket);
  }

  const projects: AgentProjectGroup[] = [];
  let scratch: AgentProjectGroup | null = null;
  const q = query.trim();

  for (const [key, bucket] of buckets.entries()) {
    let roots = buildAgentForest(bucket.nodes, { nested, fallbackToOwner: true });
    if (activeOnly) roots = filterAgentForest(roots, isActiveNode);
    if (q) {
      const projMatches = !bucket.isPrivate && bucket.label.toLowerCase().includes(q.toLowerCase());
      if (!projMatches) {
        roots = filterAgentForest(roots, node => nodeMatchesQuery(node, q, { reveal, isPrivateProject }));
      }
    }
    if (!roots.length) continue;

    let totalCount = 0;
    let activeCount = 0;
    let rank = 99;
    let latestAt = 0;
    for (const r of roots) {
      totalCount += r.totalCount;
      activeCount += r.activeCount;
      if (r.rank < rank) rank = r.rank;
      if (r.latestAt > latestAt) latestAt = r.latestAt;
    }

    const group: AgentProjectGroup = {
      key,
      rawProject: bucket.rawProject,
      label: bucket.label,
      isPrivate: bucket.isPrivate,
      isScratch: bucket.isScratch,
      roots,
      totalCount,
      activeCount,
      rank,
      latestAt,
    };

    if (bucket.isScratch) scratch = group;
    else projects.push(group);
  }

  projects.sort((a, b) => {
    const aLive = a.activeCount > 0 ? 0 : 1;
    const bLive = b.activeCount > 0 ? 0 : 1;
    if (aLive !== bLive) return aLive - bLive;
    // Keep unassigned bucket after named projects when both have the same live status
    const aNone = a.key === '__none__' ? 1 : 0;
    const bNone = b.key === '__none__' ? 1 : 0;
    if (aNone !== bNone) return aNone - bNone;
    if (b.latestAt !== a.latestAt) return b.latestAt - a.latestAt;
    if (b.totalCount !== a.totalCount) return b.totalCount - a.totalCount;
    return a.label.localeCompare(b.label);
  });

  return { projects, scratch };
}
