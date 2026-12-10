import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { OTHER_TILE, defaultLayout, layoutToSave, mergeLayout, moveTile, AgentsLayoutInputSchema, AgentPinInputSchema, type LayoutTile } from '../shared/agents-layout';
import { DOCK_OPEN_MAX, dockClose, dockKey, dockMinimise, dockOpen, type DockState } from '../src/lib/chatDock';
import { agentsApi } from '../server/agents-api';

const ids = (tiles: LayoutTile[]) => tiles.map(tile => tile.id);

test('the default layout: every agent a normal tile of equal height', () => {
  assert.deepEqual(defaultLayout(['main:a', 'main:b', 'main:c']), [
    { id: 'main:a', size: 'normal' }, { id: 'main:b', size: 'normal' }, { id: 'main:c', size: 'normal' }]);
  assert.deepEqual(defaultLayout(['main:a', 'main:b', 'main:c', OTHER_TILE]).map(tile => tile.size), ['normal', 'normal', 'normal', 'wide']);
  assert.deepEqual(defaultLayout(['main:a', OTHER_TILE]), [{ id: 'main:a', size: 'normal' }, { id: OTHER_TILE, size: 'wide' }]);
});

test('merge keeps the saved order and sizes, and drops agents that are not here', () => {
  const saved: LayoutTile[] = [{ id: 'main:c', size: 'wide' }, { id: 'main:a', size: 'normal' }, { id: 'main:gone', size: 'tall' }, { id: OTHER_TILE, size: 'normal' }];
  assert.deepEqual(mergeLayout(saved, ['main:a', 'main:c', OTHER_TILE]), [{ id: 'main:c', size: 'wide' }, { id: 'main:a', size: 'normal' }, { id: OTHER_TILE, size: 'normal' }]);
});

test('a new agent takes a normal tile before Other agents when that tile is last', () => {
  const saved: LayoutTile[] = [{ id: 'main:a', size: 'tall' }, { id: OTHER_TILE, size: 'wide' }];
  assert.deepEqual(ids(mergeLayout(saved, ['main:a', 'main:new', OTHER_TILE])), ['main:a', 'main:new', OTHER_TILE]);
  const otherFirst: LayoutTile[] = [{ id: OTHER_TILE, size: 'wide' }, { id: 'main:a', size: 'tall' }];
  assert.deepEqual(ids(mergeLayout(otherFirst, ['main:a', 'main:new', OTHER_TILE])), [OTHER_TILE, 'main:a', 'main:new']);
  assert.equal(mergeLayout(saved, ['main:a', 'main:new', OTHER_TILE])[1].size, 'normal');
});

test('no saved layout, or a duplicate in it, still gives one tile per agent', () => {
  assert.deepEqual(ids(mergeLayout(null, ['main:a', OTHER_TILE])), ['main:a', OTHER_TILE]);
  assert.deepEqual(ids(mergeLayout([{ id: 'main:a', size: 'normal' }, { id: 'main:a', size: 'wide' }], ['main:a'])), ['main:a']);
});

test('saving keeps an absent agent after the tile that preceded it', () => {
  const saved: LayoutTile[] = [{ id: 'main:a', size: 'tall' }, { id: 'main:away', size: 'wide' }, { id: 'main:b', size: 'normal' }, { id: OTHER_TILE, size: 'wide' }];
  const shown = moveTile(mergeLayout(saved, ['main:a', 'main:b', OTHER_TILE]), 'main:b', 'main:a');
  assert.deepEqual(ids(shown), ['main:b', 'main:a', OTHER_TILE]);
  const next = layoutToSave(shown, saved);
  assert.deepEqual(ids(next), ['main:b', 'main:a', 'main:away', OTHER_TILE]);
  assert.equal(next[2].size, 'wide');
  // When it comes back, it is where it was.
  assert.deepEqual(ids(mergeLayout(next, ['main:a', 'main:b', 'main:away', OTHER_TILE])), ['main:b', 'main:a', 'main:away', OTHER_TILE]);
});

test('move a tile before another one or to the end', () => {
  const tiles = defaultLayout(['main:a', 'main:b', 'main:c', OTHER_TILE]);
  assert.deepEqual(ids(moveTile(tiles, 'main:c', 'main:a')), ['main:c', 'main:a', 'main:b', OTHER_TILE]);
  assert.deepEqual(ids(moveTile(tiles, 'main:a', null)), ['main:b', 'main:c', OTHER_TILE, 'main:a']);
  assert.deepEqual(ids(moveTile(tiles, 'missing', 'main:a')), ids(tiles));
});

test('the layout input refuses unknown sizes and extra fields', () => {
  assert.equal(AgentsLayoutInputSchema.safeParse({ expectedVersion: 0, tiles: [{ id: 'a', size: 'huge' }] }).success, false);
  assert.equal(AgentsLayoutInputSchema.safeParse({ expectedVersion: 0, tiles: [], extra: 1 }).success, false);
});

test('the Board saves the layout with a version and refuses a stale one', async () => {
  const db = new DatabaseSync(':memory:'), app = new Hono();
  agentsApi(app, { store: { db } } as any);
  const read = async () => (await app.request('/api/agents/layout')).json();
  assert.deepEqual(await read(), { version: 0, tiles: [], updatedAt: null });
  const tiles = [{ id: 'main:a', size: 'tall' }, { id: OTHER_TILE, size: 'wide' }];
  const save = (expectedVersion: number, body = tiles) => app.request('/api/agents/layout', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ expectedVersion, tiles: body }) });
  const first = await save(0); assert.equal(first.status, 200);
  assert.equal((await first.json()).version, 1);
  const stale = await save(0, [{ id: OTHER_TILE, size: 'normal' }]);
  assert.equal(stale.status, 409);
  const body = await stale.json();
  assert.equal(body.code, 'AGENTS_LAYOUT_CHANGED'); assert.deepEqual(body.layout.tiles, tiles);
  assert.equal((await read()).version, 1);
  assert.equal((await app.request('/api/agents/layout?observer=1', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ expectedVersion: 1, tiles }) })).status, 403);
});

test('dock: up to three chats; a fourth minimises the oldest; reopening restores it', () => {
  let state: DockState = { open: [], minimised: [] };
  for (const id of ['a', 'b', 'c', 'd']) state = dockOpen(state, { kind: 'agent', id });
  assert.equal(DOCK_OPEN_MAX, 3);
  assert.deepEqual(state.open.map(dockKey), ['agent:b', 'agent:c', 'agent:d']);
  assert.deepEqual(state.minimised.map(dockKey), ['agent:a']);
  state = dockOpen(state, { kind: 'agent', id: 'a' });
  assert.deepEqual(state.open.map(dockKey), ['agent:c', 'agent:d', 'agent:a']);
  assert.deepEqual(state.minimised.map(dockKey), ['agent:b']);
  // Opening an open chat again moves its focus, not its place.
  state = dockOpen(state, { kind: 'agent', id: 'c', focus: 'm1' });
  assert.deepEqual(state.open.map(dockKey), ['agent:c', 'agent:d', 'agent:a']);
  assert.equal((state.open[0] as { focus?: string }).focus, 'm1');
  state = dockMinimise(state, 'agent:d');
  assert.deepEqual(state.minimised.map(dockKey), ['agent:d', 'agent:b']);
  state = dockClose(dockOpen(state, { kind: 'room', id: 'r' }), 'agent:b');
  assert.deepEqual(state.open.map(dockKey), ['agent:c', 'agent:a', 'room:r']);
  assert.deepEqual(state.minimised.map(dockKey), ['agent:d']);
});

test('the Board keeps pinned main agents in pin order; pinning twice keeps the first time; observers cannot pin', async () => {
  const db = new DatabaseSync(':memory:'), app = new Hono();
  agentsApi(app, { store: { db } } as any);
  const read = async () => (await app.request('/api/agents/pins')).json();
  const pin = (mainId: string, pinned: boolean, query = '') => app.request(`/api/agents/pins${query}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ mainId, pinned }) });
  assert.deepEqual(await read(), { agents: [] });
  assert.equal((await pin('coach', true)).status, 200);
  await new Promise(resolve => setTimeout(resolve, 5));
  await pin('tutor', true);
  const first = (await read()).agents;
  assert.deepEqual(first.map((p: { mainId: string }) => p.mainId), ['coach', 'tutor']);
  await pin('coach', true);
  assert.equal((await read()).agents[0].pinnedAt, first[0].pinnedAt, 'a second pin keeps the first time');
  const after = await (await pin('coach', false)).json();
  assert.deepEqual(after.agents.map((p: { mainId: string }) => p.mainId), ['tutor']);
  assert.equal((await pin('coach', true, '?observer=1')).status, 403);
  assert.deepEqual((await read()).agents.map((p: { mainId: string }) => p.mainId), ['tutor']);
  assert.equal(AgentPinInputSchema.safeParse({ mainId: 'x', pinned: true, extra: 1 }).success, false);
  assert.equal(AgentPinInputSchema.safeParse({ mainId: '', pinned: true }).success, false);
});
