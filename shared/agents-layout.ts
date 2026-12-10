import { z } from 'zod';

/**
 * The Agents home is a grid of tiles the owner arranges: one per main agent, plus "Other agents".
 * The layout is presentation only. It is saved per Board with a version, so two browsers never overwrite each other silently.
 */
export const TILE_SIZES = ['normal', 'tall', 'wide'] as const;
export type TileSize = typeof TILE_SIZES[number];
export interface LayoutTile { id: string; size: TileSize }
export interface AgentsLayout { version: number; tiles: LayoutTile[]; updatedAt: string | null }

export const OTHER_TILE = 'other';
/** A main agent's tile follows its directory entry, never a native conversation ID that can advance. */
export const mainTileId = (mainId: string) => `main:${mainId}`;

const TileSchema = z.object({ id: z.string().min(1).max(200), size: z.enum(TILE_SIZES) }).strict();
export const AgentsLayoutInputSchema = z.object({
  expectedVersion: z.number().int().min(0),
  tiles: z.array(TileSchema).max(200),
}).strict();
export type AgentsLayoutInput = z.infer<typeof AgentsLayoutInputSchema>;

/** Every agent a normal tile of equal height (15 Nov: a whole-column first tile left an empty half). "Other agents" two columns wide. */
export function defaultLayout(present: readonly string[]): LayoutTile[] {
  const mains = present.filter(id => id !== OTHER_TILE);
  return [...mains.map((id): LayoutTile => ({ id, size: 'normal' })),
    ...(present.includes(OTHER_TILE) ? [{ id: OTHER_TILE, size: 'wide' as const }] : [])];
}

/**
 * The tiles to show now. Saved tiles keep their order and size. An agent that appeared since takes a normal tile
 * after the last saved main agent (before "Other agents" when that tile is last). An agent that disappeared is not shown.
 */
export function mergeLayout(saved: readonly LayoutTile[] | null, present: readonly string[]): LayoutTile[] {
  if (!saved?.length) return defaultLayout(present);
  const here = new Set(present), seen = new Set<string>();
  const kept = saved.filter(tile => here.has(tile.id) && !seen.has(tile.id) && seen.add(tile.id));
  const added = present.filter(id => !seen.has(id)).map((id): LayoutTile => ({ id, size: id === OTHER_TILE ? 'wide' : 'normal' }));
  if (!added.length) return kept;
  const otherLast = kept.at(-1)?.id === OTHER_TILE;
  return otherLast ? [...kept.slice(0, -1), ...added, kept.at(-1)!] : [...kept, ...added];
}

/**
 * The layout to save after a change on screen. A tile saved earlier for an agent that is absent now keeps its place
 * after the tile that preceded it, so a briefly unavailable agent comes back where it was.
 */
export function layoutToSave(shown: readonly LayoutTile[], saved: readonly LayoutTile[] | null): LayoutTile[] {
  const result = [...shown];
  if (!saved) return result;
  const ids = new Set(shown.map(tile => tile.id));
  saved.forEach((tile, index) => {
    if (ids.has(tile.id)) return;
    const before = saved.slice(0, index).reverse().find(previous => result.some(t => t.id === previous.id));
    const at = before ? result.findIndex(t => t.id === before.id) + 1 : 0;
    result.splice(at, 0, tile); ids.add(tile.id);
  });
  return result;
}

/** Move one tile to the place of another one (or to the end with `null`). Pure, for the drag and the keyboard. */
export function moveTile(tiles: readonly LayoutTile[], id: string, beforeId: string | null): LayoutTile[] {
  const moving = tiles.find(tile => tile.id === id);
  if (!moving || id === beforeId) return [...tiles];
  const rest = tiles.filter(tile => tile.id !== id);
  const at = beforeId === null ? rest.length : rest.findIndex(tile => tile.id === beforeId);
  rest.splice(at < 0 ? rest.length : at, 0, moving);
  return rest;
}

export const sameLayout = (a: readonly LayoutTile[], b: readonly LayoutTile[]) =>
  a.length === b.length && a.every((tile, index) => tile.id === b[index].id && tile.size === b[index].size);

/**
 * Main agents pinned at the top of the Agents home, one list per Board. A pin follows the directory entry, never a
 * native conversation ID. Conversations are pinned with their own preference (`AgentPreferences.pinned`).
 */
export interface AgentPin { mainId: string; pinnedAt: string }
export interface AgentPins { agents: AgentPin[] }
export const AgentPinInputSchema = z.object({ mainId: z.string().min(1).max(200), pinned: z.boolean() }).strict();
export type AgentPinInput = z.infer<typeof AgentPinInputSchema>;

/**
 * Where the owner placed things on the Agents Map (#220), one set per Board, for every filter.
 * Keys: `main:<directory id>` for a main agent, the conversation id for any other agent, `room:<id>` for a group node,
 * `region:<ticket id or none>` for a ticket cluster. Presentation only, versioned like the tile layout.
 */
export interface MapPoint { x: number; y: number }
export interface MapPositions { version: number; positions: Record<string, MapPoint>; updatedAt: string | null }
export const MAP_POSITIONS_MAX = 2000;
const Coordinate = z.number().finite().min(-1_000_000).max(1_000_000);
export const MapPositionsInputSchema = z.object({
  expectedVersion: z.number().int().min(0),
  positions: z.record(z.string().min(1).max(300), z.object({ x: Coordinate, y: Coordinate }).strict())
    .refine(value => Object.keys(value).length <= MAP_POSITIONS_MAX, 'Too many positions.'),
}).strict();
export type MapPositionsInput = z.infer<typeof MapPositionsInputSchema>;

/** A main agent is placed by its directory entry, never by a native conversation id that can advance. */
export const mapMainKey = (mainId: string) => `main:${mainId}`;
export const mapRoomKey = (roomId: string) => `room:${roomId}`;
export const mapRegionKey = (key: string) => `region:${key}`;

/** The saved place of a node: under its own key, or under one of its earlier sessions (a conversation that continued). */
export function savedPoint(positions: Readonly<Record<string, MapPoint>>, key: string, aliases: readonly string[] = []): MapPoint | null {
  return positions[key] ?? aliases.map(alias => positions[alias]).find(Boolean) ?? null;
}

/**
 * Positions to save after a move: the moved points under their current keys, the earlier-session keys they replace removed,
 * everything else kept (filtered-out agents keep their places). Above the limit, places of absent agents go first.
 */
export function withMoved(positions: Readonly<Record<string, MapPoint>>, moved: readonly { key: string; point: MapPoint; aliases?: readonly string[] }[], present?: ReadonlySet<string>): Record<string, MapPoint> {
  const next: Record<string, MapPoint> = { ...positions };
  for (const { key, point, aliases = [] } of moved) {
    for (const alias of aliases) delete next[alias];
    delete next[key];
    next[key] = { x: Math.round(point.x), y: Math.round(point.y) };
  }
  const keys = Object.keys(next);
  if (keys.length > MAP_POSITIONS_MAX) {
    const keep = new Set(moved.map(m => m.key)), drop = keys.filter(key => !keep.has(key) && !present?.has(key));
    for (const key of drop.slice(0, keys.length - MAP_POSITIONS_MAX)) delete next[key];
    for (const key of Object.keys(next).filter(key => !keep.has(key)).slice(0, Math.max(0, Object.keys(next).length - MAP_POSITIONS_MAX))) delete next[key];
  }
  return next;
}

/**
 * What the owner hid from the Agents rail (#278), one list per Board. Display only: a hidden conversation is not
 * archived, and a hidden project group keeps its conversations. Keys: a conversation's Board id, or
 * `group:<project key>` for a project group (`board:<id>`, `name:<folder>`, `''` for no project).
 */
export const RAIL_GROUP_PREFIX = 'group:';
export const railGroupKey = (projectKey: string) => `${RAIL_GROUP_PREFIX}${projectKey}`;
export interface RailHiddenItem { key: string; kind: 'conversation' | 'group'; /** A group's name when it was hidden, shown if the group is gone. */ label: string | null; hiddenAt: string }
export interface RailHidden { items: RailHiddenItem[] }
export const RailHiddenInputSchema = z.object({
  key: z.string().min(1).max(400),
  kind: z.enum(['conversation', 'group']),
  label: z.string().max(200).nullable().optional(),
  hidden: z.boolean(),
}).strict().refine(input => (input.kind === 'group') === input.key.startsWith(RAIL_GROUP_PREFIX), 'A group key starts with "group:"; a conversation key does not.');
export type RailHiddenInput = z.infer<typeof RailHiddenInputSchema>;
