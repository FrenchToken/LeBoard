import type { TeamNode, TeamPresence } from '../../shared/agents-team';
import type { T3OverviewView, T3ThreadSummary } from '../../shared/t3-chat';

const STALE_TELEMETRY_MS = 5 * 60_000;

/**
 * Format an evidenced run duration ONLY when the node is actively working and reports
 * a real `presence.since` timestamp. Never fabricates a clock from `updatedAt` or `lastActivityAt`.
 * Returns null when unmeasured so the UI can display "Not measured" / "Non mesuré".
 */
export function formatEvidencedElapsed(presence: TeamPresence, nowMs: number, fr: boolean): string | null {
  if (presence.state !== 'working' || !presence.since) return null;
  const started = Date.parse(presence.since);
  if (!Number.isFinite(started)) return null;
  const diffSec = Math.max(0, Math.floor((nowMs - started) / 1000));
  if (diffSec < 60) return `${diffSec}s`;
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return fr ? `${mins} min` : `${mins}m`;
  const hrs = Math.floor(mins / 60);
  const rem = mins % 60;
  return rem ? `${hrs}h ${rem}m` : `${hrs}h`;
}

/** True when a node reports `working` without fresh observation evidence. */
export function isTelemetryStale(presence: TeamPresence, nowMs: number): boolean {
  if (presence.state !== 'working') return false;
  if (!presence.observedAt) return true;
  const observed = Date.parse(presence.observedAt);
  if (!Number.isFinite(observed)) return true;
  return nowMs - observed > STALE_TELEMETRY_MS;
}

export interface HelperTreeItem {
  node: TeamNode;
  level: number;
  active: boolean;
  /** True when this node or any descendant in its top-level branch is active, keeping parent-child subtrees intact. */
  branchActive: boolean;
}

export function isHelperActive(node: TeamNode): boolean {
  return node.presence.state === 'working' || node.presence.state === 'waiting';
}

/**
 * Build a depth-first ordered list of helper sub-agents belonging to a root manager node,
 * preserving parent -> nested child hierarchy using `parentId` / `ownerId` without duplicating nodes.
 */
export function buildHelperTree(allNodes: readonly TeamNode[], rootSessionId: string): HelperTreeItem[] {
  const owned = allNodes.filter(n => n.sessionId !== rootSessionId && (n.ownerId === rootSessionId || n.parentId === rootSessionId));
  if (owned.length === 0) return [];
  const byParent = new Map<string, TeamNode[]>();
  const ownedIds = new Set(owned.map(n => n.sessionId));
  for (const node of owned) {
    const parent = node.parentId && (node.parentId === rootSessionId || ownedIds.has(node.parentId))
      ? node.parentId
      : rootSessionId;
    const list = byParent.get(parent);
    if (list) list.push(node);
    else byParent.set(parent, [node]);
  }
  const subtreeActiveMemo = new Map<string, boolean>();
  const hasActiveInSubtree = (sessionId: string, seen: Set<string>): boolean => {
    const cached = subtreeActiveMemo.get(sessionId);
    if (cached !== undefined) return cached;
    if (seen.has(sessionId)) return false;
    seen.add(sessionId);
    const node = owned.find(n => n.sessionId === sessionId);
    let active = node ? isHelperActive(node) : false;
    for (const child of byParent.get(sessionId) ?? []) {
      if (hasActiveInSubtree(child.sessionId, seen)) active = true;
    }
    subtreeActiveMemo.set(sessionId, active);
    return active;
  };

  const sortNodes = (list: TeamNode[]) => [...list].sort((a, b) => {
    const aAct = hasActiveInSubtree(a.sessionId, new Set()) ? 0 : 1;
    const bAct = hasActiveInSubtree(b.sessionId, new Set()) ? 0 : 1;
    if (aAct !== bAct) return aAct - bAct;
    return (b.lastActivityAt ?? '').localeCompare(a.lastActivityAt ?? '') || a.name.localeCompare(b.name);
  });

  const out: HelperTreeItem[] = [];
  const visited = new Set<string>([rootSessionId]);
  const walk = (parentId: string, level: number, branchActive: boolean) => {
    const children = sortNodes(byParent.get(parentId) ?? []);
    for (const child of children) {
      if (visited.has(child.sessionId)) continue;
      visited.add(child.sessionId);
      const nextBranchActive = level === 1 ? hasActiveInSubtree(child.sessionId, new Set()) : branchActive;
      out.push({ node: child, level, active: isHelperActive(child), branchActive: nextBranchActive });
      walk(child.sessionId, level + 1, nextBranchActive);
    }
  };
  walk(rootSessionId, 1, false);
  return out;
}

export interface ManagerTelemetry {
  workTitle: string | null;
  ticketNumber: number | null;
  projectLabel: string | null;
  helpers: HelperTreeItem[];
  activeHelperCount: number;
  earlierHelperCount: number;
  decisionCount: number;
  elapsed: string | null;
  stale: boolean;
}

export function buildManagerTelemetry(node: TeamNode, allNodes: readonly TeamNode[], nowMs: number, fr: boolean): ManagerTelemetry {
  const helpers = buildHelperTree(allNodes, node.sessionId);
  const activeHelperCount = helpers.filter(h => h.active).length;
  const workTitle = node.ticket?.title?.trim() || node.task?.trim() || null;
  const projectLabel = node.project?.trim() || null;
  return {
    workTitle,
    ticketNumber: node.ticket?.number ?? null,
    projectLabel,
    helpers,
    activeHelperCount,
    earlierHelperCount: helpers.length - activeHelperCount,
    decisionCount: node.familyCardIds.length,
    elapsed: formatEvidencedElapsed(node.presence, nowMs, fr),
    stale: isTelemetryStale(node.presence, nowMs),
  };
}

export interface T3ProjectThreadGroup {
  projectId: string | null;
  projectTitle: string;
  threads: Array<{
    thread: T3ThreadSummary;
    displayTitle: string;
    masked: boolean;
  }>;
  workingCount: number;
  approvalCount: number;
}

/**
 * Group non-archived T3 threads strictly by their reported `projectId`.
 * Never heuristically joins T3 threads onto native sessions by title, folder, or branch.
 * Preserves privacy masking and observer empty-overview isolation.
 */
export function groupT3ThreadsByProject(
  overview: T3OverviewView | null | undefined,
  options: {
    unassignedLabel: string;
    maskedLabel: string;
    isPrivate: (fields: ReadonlyArray<string | null | undefined>) => boolean;
  },
): T3ProjectThreadGroup[] {
  if (!overview || overview.engine.state !== 'connected' || overview.threads.length === 0) return [];
  const projectTitleById = new Map<string, string>();
  for (const project of overview.projects) projectTitleById.set(project.id, project.title);

  const byProject = new Map<string, T3ProjectThreadGroup>();
  for (const thread of overview.threads) {
    if (thread.archived) continue;
    const pid = thread.projectId ?? null;
    const rawProjectTitle = (pid ? projectTitleById.get(pid) : null) ?? thread.projectName ?? options.unassignedLabel;
    const projectMasked = options.isPrivate([rawProjectTitle]);
    const key = pid ?? '__unassigned__';
    let group = byProject.get(key);
    if (!group) {
      group = {
        projectId: pid,
        projectTitle: projectMasked ? options.maskedLabel : rawProjectTitle,
        threads: [],
        workingCount: 0,
        approvalCount: 0,
      };
      byProject.set(key, group);
    }
    const masked = projectMasked || options.isPrivate([thread.title, thread.projectName]);
    group.threads.push({
      thread,
      displayTitle: masked ? options.maskedLabel : (thread.title.trim() || options.unassignedLabel),
      masked,
    });
    if (thread.working || thread.status === 'working') group.workingCount += 1;
    if (thread.waitingForApproval) group.approvalCount += 1;
  }

  return [...byProject.values()].sort((a, b) =>
    (b.approvalCount - a.approvalCount)
    || (b.workingCount - a.workingCount)
    || a.projectTitle.localeCompare(b.projectTitle),
  );
}
