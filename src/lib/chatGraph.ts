import type { AgentSession } from '../../shared/contracts';
import type { RosterFilters } from './roster';
import { continueSourceOf, forkSourceOf, inArchiveView, interactionTime, isFiltering, matchesChat, type ChatEnv } from './chats';

/*
 * The relationship graph: one band per project, each family laid out as a
 * left-to-right tree. Only reported relations are drawn: a proven launch, a
 * subagent inside a conversation whose launcher is not known, and a fork the
 * provider recorded. Nothing is inferred from names, folders or timing, and no
 * waiting edge exists. The layout is computed, not simulated: the same data
 * always gives the same picture, so a refresh never reshuffles it.
 */

/** `continue`: a new conversation started from a copy of another's visible messages (verified `continuedFrom`); it shares no native history. */
export type EdgeKind = 'spawn' | 'inside' | 'fork' | 'continue';

export const NODE_W = 220;
export const NODE_H = 54;
const GAP_X = 44;
const GAP_Y = 10;
const FAMILY_GAP = 22;
/** More children than this fold into one "+N" node until opened. */
export const FANOUT = 6;

export interface GraphNode {
  session: AgentSession;
  x: number;
  y: number;
  depth: number;
  /** The chat it is drawn from: its launcher, its conversation, or the chat it was forked from. */
  parentId: string | null;
  via: EdgeKind | null;
  childIds: string[];
  family: string;
  /** Does not match the filters itself; part of a family that does. */
  dim: boolean;
}

export interface GraphMore { id: string; parentId: string; x: number; y: number; count: number }
export interface GraphEdge { key: string; from: string; to: string; kind: EdgeKind | 'more'; d: string }

export interface GraphBand {
  key: string;
  name: string | null;
  width: number;
  height: number;
  nodes: GraphNode[];
  more: GraphMore[];
  edges: GraphEdge[];
  families: number;
  chats: number;
  latest: number | null;
}

export interface GraphModel {
  bands: GraphBand[];
  /** Chats with no reported relation, left out by the linked-only view. */
  unlinked: number;
  /** Chats in this archive view, and those placed in the graph. */
  total: number;
  placed: number;
  familyOf: Map<string, string>;
  /** Every member of each family, placed or folded. */
  members: Map<string, string[]>;
}

const newest = (a: AgentSession, b: AgentSession) =>
  (interactionTime(b) ?? 0) - (interactionTime(a) ?? 0) || (a.nativeId ?? a.id).localeCompare(b.nativeId ?? b.id);

function curve(x1: number, y1: number, x2: number, y2: number): string {
  const bend = Math.max(18, Math.abs(x2 - x1) / 2);
  return `M${x1},${y1} C${x1 + bend},${y1} ${x2 - bend},${y2} ${x2},${y2}`;
}

export function buildGraph(env: ChatEnv, filters: RosterFilters, selectedId: string | null, opened: Set<string>): GraphModel {
  const { sessions, lineage } = env;
  const visible = sessions.filter(session => inArchiveView(session, filters, env));
  const inView = new Set(visible.map(session => session.id));
  const byId = new Map(visible.map(session => [session.id, session] as const));

  // The relation each chat is drawn from: its lineage parent first, else the chat it was forked from.
  const lineageParent = (session: AgentSession) => {
    const link = lineage.parentOf.get(session.id);
    return link && inView.has(link.session.id) ? link : null;
  };
  const forkOf = new Map<string, AgentSession>();
  const continueOf = new Map<string, AgentSession>();
  for (const session of visible) {
    const source = forkSourceOf(session, sessions);
    if (source && inView.has(source.id)) forkOf.set(session.id, source);
    const copied = continueSourceOf(session, sessions);
    if (copied && inView.has(copied.id)) continueOf.set(session.id, copied);
  }
  const drawnFrom = new Map<string, { id: string; via: EdgeKind }>();
  for (const session of visible) {
    const link = lineageParent(session);
    if (link) { drawnFrom.set(session.id, { id: link.session.id, via: link.relation === 'spawn' ? 'spawn' : 'inside' }); continue; }
    const fork = forkOf.get(session.id);
    const copied = continueOf.get(session.id);
    const source = fork ?? copied;
    if (!source) continue;
    // A fork or a continuation never closes a loop: the source must not already be drawn from this chat.
    const seen = new Set([session.id]);
    let cursor: string | undefined = source.id;
    let loop = false;
    while (cursor) {
      if (seen.has(cursor)) { loop = true; break; }
      seen.add(cursor);
      cursor = drawnFrom.get(cursor)?.id ?? lineageParent(byId.get(cursor)!)?.session.id ?? forkOf.get(cursor)?.id ?? continueOf.get(cursor)?.id;
    }
    if (!loop) drawnFrom.set(session.id, { id: source.id, via: fork ? 'fork' : 'continue' });
  }

  // Families: connected by any drawn relation, plus forks drawn as extra edges.
  const root = new Map<string, string>();
  const find = (id: string): string => {
    let cursor = id;
    while (root.get(cursor) !== undefined && root.get(cursor) !== cursor) cursor = root.get(cursor)!;
    root.set(id, cursor);
    return cursor;
  };
  const join = (a: string, b: string) => { const ra = find(a); const rb = find(b); if (ra !== rb) root.set(ra, rb); };
  visible.forEach(session => root.set(session.id, session.id));
  drawnFrom.forEach((from, id) => join(id, from.id));
  forkOf.forEach((source, id) => join(id, source.id));
  continueOf.forEach((source, id) => join(id, source.id));
  const members = new Map<string, string[]>();
  for (const session of visible) {
    const family = find(session.id);
    members.set(family, [...(members.get(family) ?? []), session.id]);
  }
  const familyOf = new Map<string, string>();
  members.forEach((ids, family) => ids.forEach(id => familyOf.set(id, family)));

  const filtering = isFiltering(filters);
  const matched = new Set(visible.filter(session => matchesChat(session, filters, env)).map(session => session.id));
  const selectedFamily = selectedId ? familyOf.get(selectedId) ?? null : null;
  let unlinked = 0;
  const families = [...members.entries()].filter(([family, ids]) => {
    if (filtering && !ids.some(id => matched.has(id))) return false;
    if (filters.family && selectedFamily && family !== selectedFamily) return false;
    // The chat you asked to see is drawn even with no relation: "Linked only" never hides an explicit selection.
    if (filters.linked && ids.length < 2 && family !== selectedFamily) { unlinked += 1; return false; }
    return true;
  });

  // Folded children are opened on the path to the selected chat, so it is always on screen.
  const open = new Set(opened);
  for (let cursor = selectedId ? drawnFrom.get(selectedId)?.id : undefined, guard = 0; cursor && guard < 64; cursor = drawnFrom.get(cursor)?.id, guard += 1) open.add(cursor);

  const childrenOf = new Map<string, AgentSession[]>();
  drawnFrom.forEach((from, id) => childrenOf.set(from.id, [...(childrenOf.get(from.id) ?? []), byId.get(id)!]));
  childrenOf.forEach(list => list.sort(newest));

  interface Placed { node: GraphNode; row: number }
  const bands = new Map<string, GraphBand>();
  const bandOf = (session: AgentSession): GraphBand => {
    const key = session.project?.id ?? '';
    let band = bands.get(key);
    if (!band) {
      band = { key, name: session.project?.name ?? null, width: 0, height: 0, nodes: [], more: [], edges: [], families: 0, chats: 0, latest: null };
      bands.set(key, band);
    }
    return band;
  };

  const ordered = families.map(([family, ids]) => {
    const roots = ids.map(id => byId.get(id)!).filter(session => !drawnFrom.has(session.id)).sort(newest);
    // Loops are dropped upstream; should one remain, its newest chat stands as the root rather than hiding the family.
    if (!roots.length) roots.push(ids.map(id => byId.get(id)!).sort(newest)[0]);
    return { family, ids, roots };
  }).sort((a, b) => newest(a.roots[0], b.roots[0]));

  let placed = 0;
  for (const { family, ids, roots } of ordered) {
    const band = bandOf(roots[0]);
    const top = band.height === 0 ? 0 : band.height + FAMILY_GAP;
    const rows: Placed[] = [];
    const more: { parentId: string; depth: number; row: number; count: number }[] = [];
    let next = 0;
    const place = (session: AgentSession, depth: number, trail: Set<string>): number => {
      const kids = (childrenOf.get(session.id) ?? []).filter(child => !trail.has(child.id));
      const folded = kids.length > FANOUT && !open.has(session.id);
      const shown = folded ? kids.slice(0, FANOUT - 1) : kids;
      const childRows = shown.map(child => place(child, depth + 1, new Set(trail).add(child.id)));
      if (folded) { const row = next++; more.push({ parentId: session.id, depth: depth + 1, row, count: kids.length - shown.length }); childRows.push(row); }
      const row = childRows.length ? (childRows[0] + childRows[childRows.length - 1]) / 2 : next++;
      const from = drawnFrom.get(session.id) ?? null;
      rows.push({
        row,
        node: {
          session, x: depth * (NODE_W + GAP_X), y: 0, depth, parentId: from?.id ?? null, via: from?.via ?? null,
          childIds: shown.map(child => child.id), family, dim: filtering && !matched.has(session.id),
        },
      });
      return row;
    };
    roots.forEach(session => place(session, 0, new Set([session.id])));

    const step = NODE_H + GAP_Y;
    rows.forEach(({ node, row }) => { node.y = top + row * step; });
    const height = Math.max(1, next) * step - GAP_Y;
    const at = new Map(rows.map(({ node }) => [node.session.id, node] as const));
    for (const { node } of rows) {
      band.nodes.push(node);
      band.width = Math.max(band.width, node.x + NODE_W);
      const parent = node.parentId ? at.get(node.parentId) : undefined;
      if (parent && node.via) {
        band.edges.push({ key: `${parent.session.id}>${node.session.id}`, from: parent.session.id, to: node.session.id, kind: node.via,
          d: curve(parent.x + NODE_W, parent.y + NODE_H / 2, node.x, node.y + NODE_H / 2) });
      }
      // A relation the layout did not draw from (a subagent that is also a fork, say) is drawn as an extra edge.
      for (const [kind, sources] of [['fork', forkOf], ['continue', continueOf]] as const) {
        const source = sources.get(node.session.id);
        const sourceNode = source && node.parentId !== source.id ? at.get(source.id) : undefined;
        if (!source || !sourceNode) continue;
        band.edges.push({ key: `${source.id}~${kind}~${node.session.id}`, from: source.id, to: node.session.id, kind,
          d: curve(sourceNode.x + NODE_W, sourceNode.y + NODE_H / 2, node.x, node.y + NODE_H / 2) });
      }
    }
    for (const item of more) {
      const parent = at.get(item.parentId)!;
      const x = item.depth * (NODE_W + GAP_X);
      const y = top + item.row * step;
      band.more.push({ id: `more:${item.parentId}`, parentId: item.parentId, x, y, count: item.count });
      band.width = Math.max(band.width, x + NODE_W);
      band.edges.push({ key: `${item.parentId}>more`, from: item.parentId, to: `more:${item.parentId}`, kind: 'more',
        d: curve(parent.x + NODE_W, parent.y + NODE_H / 2, x, y + NODE_H / 2) });
    }
    band.height = top + height;
    band.families += 1;
    band.chats += ids.length;
    placed += rows.length;
    const latest = interactionTime(roots[0]);
    if (latest !== null && (band.latest === null || latest > band.latest)) band.latest = latest;
  }

  const list = [...bands.values()].sort((a, b) => (b.latest ?? 0) - (a.latest ?? 0) || (a.name ?? '').localeCompare(b.name ?? ''));
  return { bands: list, unlinked, total: visible.length, placed, familyOf, members };
}

/** The chats a selection is related to, through any drawn relation: the family path is emphasised. */
export function relatedTo(model: GraphModel, id: string | null): Set<string> {
  const out = new Set<string>();
  if (!id) return out;
  const nodes = new Map(model.bands.flatMap(band => band.nodes.map(node => [node.session.id, node] as const)));
  out.add(id);
  for (let cursor = nodes.get(id)?.parentId, guard = 0; cursor && guard < 64; cursor = nodes.get(cursor)?.parentId, guard += 1) out.add(cursor);
  const down = (from: string, guard: number) => {
    if (guard > 64) return;
    for (const child of nodes.get(from)?.childIds ?? []) { out.add(child); down(child, guard + 1); }
  };
  down(id, 0);
  for (const band of model.bands) for (const edge of band.edges) {
    if ((edge.kind === 'fork' || edge.kind === 'continue') && (edge.from === id || edge.to === id)) { out.add(edge.from); out.add(edge.to); }
  }
  return out;
}
