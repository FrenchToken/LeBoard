import { projectOrder as configuredProjectOrder } from '../../shared/project-settings';
import type { CanvasEdge, CanvasNode, CanvasView } from './agentCanvas';
import { canvasOrder } from './agentCanvasViews';

export interface CanvasPoint { x: number; y: number }
export interface CanvasViewport extends CanvasPoint { zoom: number }
export interface CanvasSize { width: number; height: number }
export interface SavedCanvas {
  version: 1;
  pins: Record<string, CanvasPoint>;
  positions: Record<string, CanvasPoint>;
  sizes: Record<string, CanvasSize>;
  expanded: string[];
  viewport?: CanvasViewport;
}
export const CANVAS_STORAGE_KEY = 'master-board:agents-canvas:tree:v1:agent';
export const canvasStorageKey = (view: CanvasView) => CANVAS_STORAGE_KEY.replace(/agent$/, view);
export const canvasX = (depth: number) => [40, 470, 860, 1180][Math.min(depth, 3)] + Math.max(0, depth - 3) * 320;
export const canvasMaxWidth = (depth: number) => depth === 0 ? 390 : depth === 1 ? 350 : 290;
export const canvasAnchor = (n: Pick<CanvasNode, 'kind'>) => n.kind === 'ticket' ? 23 : 12;
export const canvasSize = (n: Pick<CanvasNode, 'kind'> & Partial<Pick<CanvasNode, 'depth'>>) => ({
  width: n.kind === 'ticket' ? 252 : n.kind === 'project' || n.kind === 'no-ticket' ? 180 : n.kind === 'more' ? 100 : canvasMaxWidth(n.depth ?? 0), height: n.kind === 'ticket' ? 46 : 42,
});
export const emptyCanvas = (): SavedCanvas => ({ version: 1, pins: {}, positions: {}, sizes: {}, expanded: [] });
const point = (p: unknown): p is CanvasPoint => !!p && typeof p === 'object' && Number.isFinite((p as CanvasPoint).x) && Number.isFinite((p as CanvasPoint).y)
  && Math.abs((p as CanvasPoint).x) < 1e7 && Math.abs((p as CanvasPoint).y) < 1e7;

/** Stored layout is untrusted and optional. A blocked or full localStorage never prevents opening the map. */
export function readCanvasState(storage: Pick<Storage, 'getItem'> | null, key = CANVAS_STORAGE_KEY): SavedCanvas {
  try {
    const raw = JSON.parse(storage?.getItem(key) ?? 'null') as SavedCanvas | null;
    if (raw?.version !== 1 || !raw.pins || typeof raw.pins !== 'object') return emptyCanvas();
    const pins = Object.fromEntries(Object.entries(raw.pins).filter(([, value]) => point(value)));
    const positions = { ...Object.fromEntries(Object.entries(raw.positions ?? {}).filter(([, value]) => point(value))), ...pins };
    const sizes = Object.fromEntries(Object.entries(raw.sizes ?? {}).filter(([, value]) => value && Number.isFinite(value.width)
      && Number.isFinite(value.height) && value.width > 0 && value.height > 0 && value.width < 1e7 && value.height < 1e7));
    const v = raw.viewport;
    const expanded = Array.isArray(raw.expanded) ? raw.expanded.filter((id): id is string => typeof id === 'string') : [];
    return { version: 1, pins, positions, sizes, expanded, ...(point(v) && Number.isFinite(v.zoom) && v.zoom >= .08 && v.zoom <= 2 ? { viewport: { ...v, zoom: Math.max(.6, v.zoom) } } : {}) };
  } catch { return emptyCanvas(); }
}
export function saveCanvasState(storage: Pick<Storage, 'setItem'> | null, value: SavedCanvas, key = CANVAS_STORAGE_KEY): boolean {
  try { storage?.setItem(key, JSON.stringify(value)); return storage !== null; } catch { return false; }
}

interface LayoutOptions {
  pins?: Record<string, CanvasPoint>;
  positions?: Record<string, CanvasPoint>;
  sizes?: Record<string, CanvasSize>;
  heights?: Record<string, number>;
}

/** Keep hidden placements too. Folding and removal must not free a returning node's space. */
export function rememberCanvasLayout(saved: SavedCanvas, nodes: CanvasNode[], positions: Record<string, CanvasPoint>, heights: Record<string, number> = {}): SavedCanvas {
  const sizes = { ...saved.sizes };
  for (const n of nodes) sizes[n.id] = { width: saved.sizes[n.id]?.width ?? canvasSize(n).width, height: Math.max(canvasSize(n).height, heights[n.id] ?? saved.sizes[n.id]?.height ?? 0) };
  return { ...saved, positions: { ...saved.positions, ...positions, ...saved.pins }, sizes };
}

/** Keep React Flow's measured dimensions when replacing a card's data or placement. */
export function retainCanvasMeasurements<T extends { id: string; measured?: { width?: number; height?: number } }>(previous: T[], next: T[]): T[] {
  const byId = new Map(previous.map(n => [n.id, n]));
  return next.map(n => ({ ...n, measured: byId.get(n.id)?.measured ?? n.measured }));
}

/** The approved reference curve leaves the text and arrives just before the child's dot. */
export function canvasCurvePath(source: CanvasPoint, target: CanvasPoint): string {
  const middle = source.x + Math.max(30, (target.x - source.x) / 2);
  return `M${source.x},${source.y} C${middle},${source.y} ${target.x - 30},${target.y} ${target.x},${target.y}`;
}

/** Tidy initial forest. Afterwards only new identities are placed; Reset clears the saved forest. */
export async function layoutAgentCanvas(nodes: CanvasNode[], edges: CanvasEdge[], options: LayoutOptions = {}): Promise<Record<string, CanvasPoint>> {
  const byId = new Map(nodes.map(n => [n.id, n]));
  const sizeOf = (id: string) => {
    const base = byId.has(id) ? canvasSize(byId.get(id)!) : { width: 390, height: 42 };
    return { width: options.sizes?.[id]?.width ?? base.width, height: Math.max(base.height, options.heights?.[id] ?? options.sizes?.[id]?.height ?? 0) };
  };
  const children = new Map<string, CanvasNode[]>(), parentOf = new Map<string, string>();
  for (const e of edges) if (e.kind === 'tree' && byId.has(e.source) && byId.has(e.target)) {
    children.set(e.source, [...(children.get(e.source) ?? []), byId.get(e.target)!]); parentOf.set(e.target, e.source);
  }
  children.forEach(list => list.sort(canvasOrder));
  const projectOrder = configuredProjectOrder();
  const roots = nodes.filter(n => !parentOf.has(n.id)).sort((a, b) => a.kind === 'project' && b.kind === 'project'
    ? projectOrder.indexOf(a.groupId) - projectOrder.indexOf(b.groupId) || canvasOrder(a, b) : canvasOrder(a, b));
  const placed: Record<string, CanvasPoint> = { ...options.positions, ...options.pins };
  if (!Object.keys(placed).length) {
    let top = 34;
    const visit = (n: CanvasNode) => {
      if (placed[n.id]) return;
      const list = children.get(n.id) ?? [];
      for (const c of list) visit(c);
      const y = list.length ? (placed[list[0].id].y + canvasAnchor(list[0]) + placed[list.at(-1)!.id].y + canvasAnchor(list.at(-1)!)) / 2 : top;
      placed[n.id] = { x: canvasX(n.depth), y: y - canvasAnchor(n) };
      if (!list.length) top += Math.max(50, sizeOf(n.id).height + 8);
    };
    for (const root of roots) { visit(root); top += 16; }
    for (const n of nodes) if (!placed[n.id]) { visit(n); top += 16; }
  } else {
    const visiting = new Set<string>();
    const place = (n: CanvasNode): CanvasPoint => {
      if (placed[n.id]) return placed[n.id];
      visiting.add(n.id);
      const parent = byId.get(parentOf.get(n.id) ?? '');
      const p = parent && !visiting.has(parent.id) ? place(parent) : undefined;
      const size = sizeOf(n.id);
      const candidate = parent && p ? { x: p.x + canvasX(n.depth) - canvasX(parent.depth), y: p.y + canvasAnchor(parent) - canvasAnchor(n) }
        : { x: canvasX(n.depth), y: Math.max(34, ...Object.entries(placed).map(([id, q]) => q.y + sizeOf(id).height + 24)) };
      for (const sibling of parent ? children.get(parent.id) ?? [] : []) if (sibling.id !== n.id && placed[sibling.id]) {
        candidate.y = Math.max(candidate.y, placed[sibling.id].y + Math.max(50, sizeOf(sibling.id).height + 8));
      }
      // Hidden identities reserve space too, so folding never changes another card's placement.
      for (let attempt = 0; attempt <= Object.keys(placed).length; attempt += 1) {
        let below = candidate.y;
        for (const [id, q] of Object.entries(placed)) {
          const other = sizeOf(id);
          if (candidate.x < q.x + other.width + 12 && candidate.x + size.width + 12 > q.x
            && candidate.y < q.y + other.height + 8 && candidate.y + size.height + 8 > q.y) below = Math.max(below, q.y + Math.max(50, other.height + 8));
        }
        if (below === candidate.y) break;
        candidate.y = below;
      }
      visiting.delete(n.id); placed[n.id] = candidate; return candidate;
    };
    for (const n of [...nodes].sort((a, b) => a.depth - b.depth || canvasOrder(a, b))) place(n);
  }
  return Object.fromEntries(nodes.map(n => [n.id, { ...placed[n.id] }]));
}
