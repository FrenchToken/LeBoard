import type { TeamNode } from '../../../shared/agents-team';

/** The Map's world, in world pixels. Hand-placed HTML nodes under one transform: about a hundred nodes, no library. */
export const NODE_W = 250, NODE_H = 66, MAIN_H = 84, COL = 266, ROW = 78, GAP = 40;
export interface MapNodeBox { id: string; x: number; y: number; w: number; h: number; main: boolean }
export interface MapRegion { key: string; title: string; number: number | null; status: string | null; count: number; x: number; y: number; w: number; h: number }
/** A line: from a node to a node, or (cluster) from a main agent to a ticket region. */
export interface MapLink { from: string; to: string; region?: boolean }
/**
 * `x0`, `y0`: the top-left of the world (below zero when the owner placed a node left of or above the automatic layout).
 * `width`, `height` run from there. `regionOf`: the ticket region each clustered agent belongs to.
 */
export interface MapWorld { nodes: MapNodeBox[]; regions: MapRegion[]; links: MapLink[]; regionOf: Record<string, string>; edges: string[]; x0: number; y0: number; width: number; height: number }
type Box = { x: number; y: number; w: number; h: number };
export type MapPlace = { x: number; y: number };

const curve = (x1: number, y1: number, x2: number, y2: number) => `M${x1} ${y1} C${x1} ${y1 + 60},${x2} ${y2 - 60},${x2} ${y2}`;
/** A vertical line between two boxes: from the bottom of the upper one to the top of the lower one. */
const join = (a: Box, b: Box) => b.y + b.h / 2 >= a.y + a.h / 2
  ? curve(a.x + a.w / 2, a.y + a.h, b.x + b.w / 2, b.y)
  : curve(b.x + b.w / 2, b.y + b.h, a.x + a.w / 2, a.y);
const closed = (status: string | null) => Boolean(status && /done|closed|termin|fait|merged/i.test(status));
const inside = (box: Box, region: Box) => { const cx = box.x + box.w / 2, cy = box.y + box.h / 2; return cx >= region.x && cx <= region.x + region.w && cy >= region.y && cy <= region.y + region.h; };
const overlap = (a: Box, b: Box, margin = 0) => a.x < b.x + b.w + margin && b.x < a.x + a.w + margin && a.y < b.y + b.h + margin && b.y < a.y + a.h + margin;

/** The lines of a world from its boxes now: they follow every moved node. A clustered agent placed outside its region keeps a line to it. */
export function mapEdges(world: Pick<MapWorld, 'nodes' | 'regions' | 'links' | 'regionOf'>): string[] {
  const at = new Map(world.nodes.map(n => [n.id, n])), regions = new Map(world.regions.map(r => [r.key, r]));
  const paths: string[] = [];
  for (const link of world.links) {
    const from = at.get(link.from), to = link.region ? regions.get(link.to) : at.get(link.to);
    if (from && to) paths.push(join(from, to));
  }
  for (const node of world.nodes) {
    const region = regions.get(world.regionOf[node.id] ?? '');
    if (region && !inside(node, region)) paths.push(join(region, node));
  }
  return paths;
}

/** The world's bounds with a margin: it may start below zero when something was placed there. */
function bounded<T extends Omit<MapWorld, 'x0' | 'y0' | 'width' | 'height' | 'edges'>>(world: T, extra: Box[] = []): T & Pick<MapWorld, 'x0' | 'y0' | 'width' | 'height' | 'edges'> {
  const boxes: Box[] = [...world.nodes, ...world.regions, ...extra];
  const x0 = Math.min(0, ...boxes.map(b => b.x - GAP)), y0 = Math.min(0, ...boxes.map(b => b.y - GAP));
  const right = Math.max(...boxes.map(b => b.x + b.w), 600) + GAP, bottom = Math.max(...boxes.map(b => b.y + b.h), 300) + GAP;
  return { ...world, edges: mapEdges(world), x0, y0, width: right - x0, height: bottom - y0 };
}

/**
 * Main agents on top. With `cluster`, agents on the same ticket sit inside one labelled region,
 * regions packed in columns under their main agents; without it, each main agent's helpers sit under it.
 */
export function layoutMap(mains: readonly TeamNode[], others: readonly TeamNode[], cluster: boolean): MapWorld {
  const nodes: MapNodeBox[] = [], regions: MapRegion[] = [], links: MapLink[] = [], regionOf: Record<string, string> = {};
  const top = 40, below = top + MAIN_H + 66;
  const box = (node: TeamNode, x: number, y: number): MapNodeBox => ({ id: node.sessionId, x, y, w: NODE_W, h: NODE_H, main: false });
  const ownerOf = (node: TeamNode) => mains.find(main => main.sessionId === node.ownerId)?.sessionId ?? null;
  const centres = new Map<string, number[]>();
  const regionW = (n: number) => GAP + (n > 1 ? 2 : 1) * NODE_W + (n > 1 ? COL - NODE_W : 0);
  if (cluster) {
    const groups = new Map<string, TeamNode[]>();
    for (const node of others) { const key = node.ticket?.id ?? 'none'; groups.set(key, [...groups.get(key) ?? [], node]); }
    const ordered = [...groups.entries()].sort(([a, x], [b, y]) => (a === 'none' ? 1 : 0) - (b === 'none' ? 1 : 0)
      || Number(closed(x[0].ticket?.status ?? null)) - Number(closed(y[0].ticket?.status ?? null)) || y.length - x.length);
    const columns = Math.max(1, Math.min(3, ordered.length)), step = regionW(2) + GAP, heights = Array(columns).fill(below);
    for (const [key, members] of ordered) {
      const cols = members.length > 1 ? 2 : 1, rows = Math.ceil(members.length / cols);
      const w = regionW(members.length), h = 56 + rows * ROW - (ROW - NODE_H) + 10;
      const column = heights.indexOf(Math.min(...heights)), x = GAP + column * step, y = heights[column];
      heights[column] = y + h + GAP;
      const ticket = members[0].ticket;
      regions.push({ key, title: ticket?.title ?? '', number: ticket?.number ?? null, status: ticket?.status ?? null, count: members.length, x, y, w, h });
      members.forEach((node, i) => { nodes.push(box(node, x + 20 + (cols > 1 ? (i % 2) * COL : 0), y + 46 + Math.floor(i / cols) * ROW)); regionOf[node.sessionId] = key; });
      for (const owner of new Set(members.map(ownerOf))) if (owner) { centres.set(owner, [...centres.get(owner) ?? [], x + w / 2]); links.push({ from: owner, to: key, region: true }); }
    }
  } else {
    let x = GAP;
    const blocks = [...mains.map(main => ({ owner: main.sessionId as string | null, members: others.filter(n => ownerOf(n) === main.sessionId) })),
      { owner: null, members: others.filter(n => !ownerOf(n)) }].filter(block => block.members.length);
    for (const block of blocks) {
      const cols = block.members.length > 4 ? 2 : 1;
      block.members.forEach((node, i) => nodes.push(box(node, x + (i % cols) * COL, below + Math.floor(i / cols) * ROW)));
      if (block.owner) { centres.set(block.owner, [x + (cols * COL - (COL - NODE_W)) / 2]); for (const node of block.members) links.push({ from: block.owner, to: node.sessionId }); }
      x += cols * COL + GAP;
    }
  }
  // Main agents above the centre of their work, never overlapping; those with no work shown follow at the right.
  const placed = mains.map(main => ({ main, want: centres.get(main.sessionId) ? centres.get(main.sessionId)!.reduce((a, b) => a + b, 0) / centres.get(main.sessionId)!.length - NODE_W / 2 : Infinity }))
    .sort((a, b) => a.want - b.want);
  let next = GAP;
  for (const { main, want } of placed) {
    const x = Math.max(next, Number.isFinite(want) ? want : next);
    nodes.push({ id: main.sessionId, x, y: top, w: NODE_W, h: MAIN_H, main: true });
    next = x + NODE_W + 24;
  }
  return bounded({ nodes, regions, links, regionOf });
}

/**
 * The owner's places over the automatic layout (#220). A placed region carries its agents that have no place of their own.
 * Everything still automatic keeps its layout, moved right or down only as far as needed not to overlap anything placed.
 */
export function placeMap(world: MapWorld, place: { node: (id: string) => MapPlace | null; region: (key: string) => MapPlace | null }): MapWorld {
  const nodes = world.nodes.map(n => ({ ...n })), regions = world.regions.map(r => ({ ...r }));
  const own = new Map(nodes.flatMap(n => { const p = place.node(n.id); return p ? [[n.id, p] as const] : []; }));
  const fixedRegions = new Set<string>();
  for (const region of regions) {
    const p = place.region(region.key); if (!p) continue;
    const dx = p.x - region.x, dy = p.y - region.y;
    region.x = p.x; region.y = p.y; fixedRegions.add(region.key);
    for (const node of nodes) if (world.regionOf[node.id] === region.key && !own.has(node.id)) { node.x += dx; node.y += dy; }
  }
  for (const node of nodes) { const p = own.get(node.id); if (p) { node.x = p.x; node.y = p.y; } }
  if (!own.size && !fixedRegions.size) return world;
  // A region whose agent was placed outside it closes up around the agents still inside (the line keeps the other linked).
  // Never narrower than its label (about 8 px a character at 15 px); with no agent left inside, just the label.
  for (const region of regions) {
    const members = nodes.filter(n => world.regionOf[n.id] === region.key), kept = members.filter(n => inside(n, region));
    if (kept.length === members.length) continue;
    const label = 40 + 8 * (region.title.length + (region.number ? 7 : 0) + (region.status ? region.status.length + 3 : 0) + 10);
    region.w = Math.min(region.w, Math.max(NODE_W + GAP, label, ...kept.map(n => n.x + n.w + 20 - region.x)));
    region.h = kept.length ? Math.min(region.h, Math.max(...kept.map(n => n.y + n.h + 10 - region.y))) : 46;
  }
  // Obstacles: placed nodes and placed regions. Units to settle: automatic regions (with their automatic agents) and automatic agents outside a region.
  const obstacles: (Box & { region?: string; member?: string })[] = [
    ...regions.filter(r => fixedRegions.has(r.key)),
    ...nodes.filter(n => own.has(n.id)).map(n => ({ ...n, member: world.regionOf[n.id] })),
  ];
  const units = [
    ...regions.filter(r => !fixedRegions.has(r.key)).map(r => ({ box: r as Box, region: r.key, members: nodes.filter(n => world.regionOf[n.id] === r.key && !own.has(n.id)) })),
    ...nodes.filter(n => !own.has(n.id) && !world.regionOf[n.id]).map(n => ({ box: n as Box, region: undefined as string | undefined, members: [n] })),
  ].sort((a, b) => a.box.y - b.box.y || a.box.x - b.box.x);
  const settled: Box[] = [];
  for (const unit of units) {
    const start = { x: unit.box.x, y: unit.box.y }, probe = { ...unit.box };
    for (let step = 0; step < 400; step++) {
      // A region never moves away from one of its own agents placed inside it.
      const hit = [...obstacles.filter(o => !(unit.region && o.member === unit.region)), ...settled].find(o => overlap(probe, o, 16));
      if (!hit) break;
      const down = hit.y + hit.h + 16 + 1 - probe.y, right = hit.x + hit.w + 16 + 1 - probe.x;
      if (down <= right) probe.y += down; else probe.x += right;
    }
    const dx = probe.x - start.x, dy = probe.y - start.y;
    if (dx || dy) {
      if (unit.region) { const r = regions.find(r => r.key === unit.region)!; r.x += dx; r.y += dy; }
      for (const member of unit.members) { if (member === unit.box) continue; member.x += dx; member.y += dy; }
      if (!unit.region) { unit.box.x = probe.x; unit.box.y = probe.y; }
    }
    settled.push({ ...probe });
  }
  return bounded({ nodes, regions, links: world.links, regionOf: world.regionOf });
}

/** Move the given nodes, regions and groups by (dx, dy) in world pixels: the live drag, before it is saved. */
export function shiftMap<W extends Pick<MapWorld, 'nodes' | 'regions'>>(world: W, move: { nodes: ReadonlySet<string>; regions: ReadonlySet<string>; dx: number; dy: number }): W {
  if (!move.dx && !move.dy) return world;
  return { ...world,
    nodes: world.nodes.map(n => move.nodes.has(n.id) ? { ...n, x: n.x + move.dx, y: n.y + move.dy } : n),
    regions: world.regions.map(r => move.regions.has(r.key) ? { ...r, x: r.x + move.dx, y: r.y + move.dy } : r) };
}
/** The agents a region drag carries: those drawn inside it now. An agent placed outside its region stays where it is. */
export const membersInside = (world: Pick<MapWorld, 'nodes' | 'regions' | 'regionOf'>, key: string) => {
  const region = world.regions.find(r => r.key === key);
  return region ? world.nodes.filter(n => inside(n, region)).map(n => n.id) : [];
};

/** Clamp a zoom factor and keep the point under the cursor still. */
export function zoomAround(view: { s: number; tx: number; ty: number }, factor: number, cx: number, cy: number) {
  const s = Math.min(2.5, Math.max(0.25, view.s * factor));
  return { s, tx: cx - (cx - view.tx) * (s / view.s), ty: cy - (cy - view.ty) * (s / view.s) };
}
/** Everything in view, top-aligned. On a narrow screen, a readable floor: the rest is one drag away. */
export function fitView(world: { width: number; height: number; x0?: number; y0?: number }, w: number, h: number, floor = 0.25) {
  const s = Math.min(1.2, Math.max(floor, Math.min(w / (world.width + 40), h / (world.height + 40))));
  const x0 = world.x0 ?? 0, y0 = world.y0 ?? 0;
  return { s, tx: (world.width * s <= w ? (w - world.width * s) / 2 : 0) - x0 * s, ty: 8 - y0 * s };
}

/** The level of an agent in its family: 1 for a main agent or a conversation of its own, 2 for its direct helpers, and so on. */
export function levelOf(node: Pick<TeamNode, 'sessionId' | 'parentId'>, byId: ReadonlyMap<string, Pick<TeamNode, 'sessionId' | 'parentId'>>): number {
  let level = 1, next = node.parentId; const seen = new Set([node.sessionId]);
  while (next && !seen.has(next) && byId.has(next)) { seen.add(next); level++; next = byId.get(next)!.parentId; }
  return level;
}
export type Depth = 1 | 2 | 3;
/** Depth control: Level 1 shows main agents (and other conversations), Level 2 adds direct helpers, Level 3+ shows all. */
export const withinDepth = (level: number, depth: Depth) => depth === 3 || level <= depth;

/** Even-odd rule: is the point inside the closed lasso? */
export function insidePolygon(x: number, y: number, points: readonly { x: number; y: number }[]): boolean {
  let inside = false;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    const a = points[i], b = points[j];
    if ((a.y > y) !== (b.y > y) && x < (b.x - a.x) * (y - a.y) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

/** Groups (Rooms) on the Map: one node per open group, in a column at the right, near the height of its members; a placed group stays where it was put. */
export const GROUP_W = 230, GROUP_H = 58;
export interface MapGroupBox { id: string; x: number; y: number; w: number; h: number; members: string[] }
export function layoutGroups(world: Pick<MapWorld, 'nodes' | 'regions' | 'width' | 'height'> & Partial<Pick<MapWorld, 'x0' | 'y0'>>, rooms: readonly { id: string; memberIds: readonly string[] }[], place: (id: string) => MapPlace | null = () => null): { groups: MapGroupBox[]; edges: string[]; x0: number; y0: number; width: number; height: number } {
  const at = new Map(world.nodes.map(n => [n.id, n]));
  const x0 = world.x0 ?? 0, y0 = world.y0 ?? 0;
  const shown = rooms.map(room => ({ id: room.id, members: [...new Set(room.memberIds)].filter(id => at.has(id)) })).filter(room => room.members.length);
  if (!shown.length) return { groups: [], edges: [], x0, y0, width: world.width, height: world.height };
  const x = Math.max(...world.nodes.map(n => n.x + n.w), ...world.regions.map(r => r.x + r.w)) + 90;
  const groups: MapGroupBox[] = [];
  for (const room of shown) { const p = place(room.id); if (p) groups.push({ id: room.id, x: p.x, y: p.y, w: GROUP_W, h: GROUP_H, members: room.members }); }
  const wanted = shown.filter(room => !groups.some(g => g.id === room.id))
    .map(room => ({ ...room, want: room.members.reduce((sum, id) => sum + at.get(id)!.y + at.get(id)!.h / 2, 0) / room.members.length - GROUP_H / 2 }))
    .sort((a, b) => a.want - b.want);
  let next = 40;
  for (const room of wanted) {
    let y = Math.max(next, room.want);
    for (let guard = 0; guard < 200; guard++) { const hit = groups.find(g => overlap({ x, y, w: GROUP_W, h: GROUP_H }, g, 8)); if (!hit) break; y = hit.y + hit.h + 16; }
    groups.push({ id: room.id, x, y, w: GROUP_W, h: GROUP_H, members: room.members });
    next = y + GROUP_H + 16;
  }
  const order = new Map(shown.map((room, i) => [room.id, i]));
  groups.sort((a, b) => order.get(a.id)! - order.get(b.id)!);
  const right = Math.max(x0 + world.width, ...groups.map(g => g.x + g.w + GAP)), bottom = Math.max(y0 + world.height, ...groups.map(g => g.y + g.h + GAP));
  const gx0 = Math.min(x0, ...groups.map(g => g.x - GAP)), gy0 = Math.min(y0, ...groups.map(g => g.y - GAP));
  return { groups, edges: groupEdges(world.nodes, groups), x0: gx0, y0: gy0, width: right - gx0, height: bottom - gy0 };
}
/** A line from each member to its group node, from the side that faces it. */
export function groupEdges(nodes: readonly MapNodeBox[], groups: readonly MapGroupBox[]): string[] {
  const at = new Map(nodes.map(n => [n.id, n])), edges: string[] = [];
  for (const group of groups) for (const id of group.members) {
    const from = at.get(id); if (!from) continue;
    const right = group.x >= from.x + from.w / 2, x1 = right ? from.x + from.w : from.x, x2 = right ? group.x : group.x + group.w, bend = right ? 60 : -60;
    const y1 = from.y + from.h / 2, y2 = group.y + GROUP_H / 2;
    edges.push(`M${x1} ${y1} C${x1 + bend} ${y1},${x2 - bend} ${y2},${x2} ${y2}`);
  }
  return edges;
}
