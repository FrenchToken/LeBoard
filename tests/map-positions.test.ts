import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { MAP_POSITIONS_MAX, MapPositionsInputSchema, mapMainKey, mapRegionKey, savedPoint, withMoved } from '../shared/agents-layout';
import { layoutGroups, layoutMap, mapEdges, membersInside, placeMap, shiftMap, type MapPlace } from '../src/components/agents/mapLayout';
import { agentsApi } from '../server/agents-api';
import type { TeamNode } from '../shared/agents-team';

// #220, Map positions: drag to place, one set per Board, automatic layout around the placed nodes.
const node = (sessionId: string, extra: Partial<TeamNode> = {}) => ({ sessionId, mainId: null, ownerId: null, parentId: null, ticket: null, earlierSessionIds: [], ...extra } as unknown as TeamNode);
const ticket = (id: string) => ({ id, title: `Ticket ${id}`, number: Number(id), status: 'In progress' });
const mains = [node('s:bm', { mainId: 'manager' }), node('s:coach', { mainId: 'role:coach' })];
const helpers = [
  node('s:h1', { ownerId: 's:bm', parentId: 's:bm', ticket: ticket('220') }), node('s:h2', { ownerId: 's:bm', parentId: 's:bm', ticket: ticket('220') }),
  node('s:h3', { ownerId: 's:bm', parentId: 's:bm', ticket: ticket('221') }), node('s:c1', { ownerId: 's:coach', parentId: 's:coach' }),
];
const overlaps = (a: { x: number; y: number; w: number; h: number }, b: typeof a) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
const places = (nodes: Record<string, MapPlace>, regions: Record<string, MapPlace> = {}) => ({ node: (id: string) => nodes[id] ?? null, region: (key: string) => regions[key] ?? null });

test('a saved place is found under the node key or an earlier session of the same conversation', () => {
  const positions = { 's:old': { x: 10, y: 20 }, [mapMainKey('role:coach')]: { x: 1, y: 2 } };
  assert.deepEqual(savedPoint(positions, 's:new', ['s:older', 's:old']), { x: 10, y: 20 }, 'a continued conversation keeps its place');
  assert.deepEqual(savedPoint(positions, mapMainKey('role:coach')), { x: 1, y: 2 });
  assert.equal(savedPoint(positions, 's:absent'), null);
});

test('a move saves under the current key, drops the earlier-session key, and keeps every other place', () => {
  const positions = { 's:old': { x: 10, y: 20 }, 's:filtered-out': { x: 500, y: 500 }, [mapRegionKey('220')]: { x: 0, y: 0 } };
  const next = withMoved(positions, [{ key: 's:new', point: { x: 33.4, y: -12.6 }, aliases: ['s:old'] }]);
  assert.deepEqual(next, { 's:filtered-out': { x: 500, y: 500 }, [mapRegionKey('220')]: { x: 0, y: 0 }, 's:new': { x: 33, y: -13 } });
  assert.deepEqual(positions['s:old'], { x: 10, y: 20 }, 'pure');
  // Above the limit, places of agents that are not present go first; the moved one always stays.
  const many = Object.fromEntries(Array.from({ length: MAP_POSITIONS_MAX }, (_, i) => [`s:${i}`, { x: i, y: i }]));
  const capped = withMoved(many, [{ key: 's:moved', point: { x: 1, y: 1 } }], new Set(['s:0']));
  assert.equal(Object.keys(capped).length, MAP_POSITIONS_MAX);
  assert.ok(capped['s:moved'] && capped['s:0'] && !capped['s:1'], 'the oldest absent place is dropped');
});

test('placed nodes keep their place; new nodes take the automatic layout without overlapping them; removed nodes are ignored', () => {
  for (const cluster of [false, true]) {
    const auto = layoutMap(mains, helpers, cluster);
    assert.equal(placeMap(auto, places({})), auto, 'nothing placed: the automatic layout');
    // Drop h1 exactly where the first main agent sits, and keep a place for an agent that left.
    const bm = auto.nodes.find(n => n.id === 's:bm')!;
    const placed = placeMap(auto, places({ 's:h1': { x: bm.x, y: bm.y }, 's:gone': { x: 0, y: 0 } }));
    assert.deepEqual([placed.nodes.find(n => n.id === 's:h1')!.x, placed.nodes.find(n => n.id === 's:h1')!.y], [bm.x, bm.y]);
    assert.equal(placed.nodes.length, auto.nodes.length, 'no node for a removed agent');
    for (const a of placed.nodes) for (const b of placed.nodes) if (a !== b) assert.ok(!overlaps(a, b), `${cluster}: ${a.id} and ${b.id} do not overlap`);
    for (const region of placed.regions) assert.ok(!overlaps(placed.nodes.find(n => n.id === 's:h1')!, region) || region.key === '220', 'regions avoid the placed node');
    assert.equal(placed.edges.length, auto.edges.length + (cluster ? 1 : 0), cluster ? 'an agent placed out of its region keeps a line to it' : 'same lines');
  }
});

test('a placed region carries its agents; a region drag moves the agents drawn inside it; lines follow', () => {
  const auto = layoutMap(mains, helpers, true), region = auto.regions.find(r => r.key === '220')!;
  const h1 = auto.nodes.find(n => n.id === 's:h1')!;
  const moved = placeMap(auto, places({}, { '220': { x: region.x + 900, y: region.y + 300 } }));
  const after = moved.nodes.find(n => n.id === 's:h1')!;
  assert.deepEqual([after.x - h1.x, after.y - h1.y], [900, 300], 'its agent follows');
  assert.deepEqual(membersInside(auto, '220').sort(), ['s:h1', 's:h2']);
  const live = shiftMap(auto, { nodes: new Set(['s:h1', 's:h2']), regions: new Set(['220']), dx: 40, dy: 10 });
  assert.notDeepEqual(mapEdges(live), auto.edges, 'the line to the region follows it live');
  assert.equal(live.regions.find(r => r.key === '220')!.x, region.x + 40);
});

test('a placed group node stays where it was put; the others avoid it', () => {
  const world = layoutMap(mains, helpers, false);
  const rooms = [{ id: 'a', memberIds: ['s:bm'] }, { id: 'b', memberIds: ['s:coach'] }];
  const auto = layoutGroups(world, rooms), first = auto.groups[0];
  const placed = layoutGroups(world, rooms, id => id === 'b' ? { x: first.x, y: first.y } : null);
  assert.deepEqual([placed.groups[1].x, placed.groups[1].y], [first.x, first.y]);
  assert.ok(!overlaps(placed.groups[0], placed.groups[1]));
  const left = layoutGroups(world, rooms, id => id === 'a' ? { x: -400, y: -100 } : null);
  assert.ok(left.x0 < -400 && left.y0 < -100, 'the world grows to the left and up');
  assert.equal(left.edges.length, 2);
});

test('the Board saves Map positions with a version, refuses a stale one, and refuses observers', async () => {
  const db = new DatabaseSync(':memory:'), app = new Hono();
  agentsApi(app, { store: { db } } as any);
  const read = async () => (await app.request('/api/agents/map-positions')).json();
  assert.deepEqual(await read(), { version: 0, positions: {}, updatedAt: null });
  const save = (expectedVersion: number, positions: Record<string, { x: number; y: number }>, query = '') => app.request(`/api/agents/map-positions${query}`,
    { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ expectedVersion, positions }) });
  const first = await save(0, { 's:h1': { x: 10, y: 20 } }); assert.equal(first.status, 200);
  assert.equal((await first.json()).version, 1);
  const stale = await save(0, {});
  assert.equal(stale.status, 409);
  const body = await stale.json();
  assert.equal(body.code, 'MAP_POSITIONS_CHANGED'); assert.deepEqual(body.positions.positions, { 's:h1': { x: 10, y: 20 } });
  assert.equal((await save(1, {}, '?observer=1')).status, 403);
  assert.equal((await save(1, {})).status, 200, 'reset');
  assert.deepEqual((await read()).positions, {});
  assert.equal(MapPositionsInputSchema.safeParse({ expectedVersion: 0, positions: { a: { x: Infinity, y: 0 } } }).success, false);
  assert.equal(MapPositionsInputSchema.safeParse({ expectedVersion: 0, positions: { a: { x: 1, y: 0, z: 1 } } }).success, false);
});
