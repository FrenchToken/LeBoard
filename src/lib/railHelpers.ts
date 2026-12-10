import type { TeamNode } from '../../shared/agents-team';

/*
 * The helpers of one main agent, grouped for the rail beside its conversation.
 * Only direct helpers (level 2) are rows. Their own helpers (level 3 and deeper) stay folded under them.
 * A group is active when its helper or any helper below it works, waits or is open elsewhere.
 */

const ACTIVE_RANK: Partial<Record<TeamNode['presence']['state'], number>> = { working: 0, waiting: 1, elsewhere: 2 };
/** Rows of the "earlier" fold rendered at once; "Show more" adds the next page. */
export const EARLIER_PAGE = 30;

const recency = (node: TeamNode) => Date.parse(node.presence.since ?? node.createdAt ?? '') || 0;
const selfRank = (node: TeamNode) => ACTIVE_RANK[node.presence.state] ?? (node.assignmentActive ? 3 : Infinity);

export interface HelperGroup { node: TeamNode; below: TeamNode[]; rank: number; at: number }

/** Direct helpers with the helpers below each one. A helper whose parent is not in the list counts as direct. */
export function groupHelpers(helpers: TeamNode[], root: string | null | undefined): { active: HelperGroup[]; earlier: HelperGroup[] } {
  const ids = new Set(helpers.map(node => node.sessionId));
  const children = new Map<string, TeamNode[]>();
  for (const node of helpers) if (node.parentId && ids.has(node.parentId) && node.parentId !== root) {
    const list = children.get(node.parentId) ?? []; list.push(node); children.set(node.parentId, list);
  }
  const direct = helpers.filter(node => !node.parentId || node.parentId === root || !ids.has(node.parentId));
  const groups = direct.map(node => {
    const below: TeamNode[] = [], seen = new Set([node.sessionId]), queue = [...(children.get(node.sessionId) ?? [])];
    while (queue.length) {
      const next = queue.shift()!;
      if (seen.has(next.sessionId)) continue;
      seen.add(next.sessionId); below.push(next); queue.push(...(children.get(next.sessionId) ?? []));
    }
    const rank = Math.min(selfRank(node), ...below.map(selfRank));
    const at = Math.max(recency(node), ...below.map(recency));
    return { node, below, rank, at };
  });
  groups.sort((a, b) => a.rank - b.rank || b.at - a.at);
  return { active: groups.filter(group => group.rank !== Infinity), earlier: groups.filter(group => group.rank === Infinity) };
}

