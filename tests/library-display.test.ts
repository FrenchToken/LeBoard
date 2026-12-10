import test from 'node:test';
import assert from 'node:assert/strict';
import type { CatalogueEntry } from '../shared/catalogue';
import { buildEntries } from '../server/catalogue';
import { DEFAULT_COLUMNS, DEFAULT_LIBRARY_DISPLAY, displaySort, isTemporary, librarySection, parseLibraryDisplay, PROJECT_COLUMNS } from '../src/lib/libraryDisplay';

const now = Date.parse('2026-11-08T12:00:00Z');
const entry = (patch: Partial<CatalogueEntry> = {}): CatalogueEntry => ({ key: 'page:sample', title: 'Sample', at: new Date(now).toISOString(), openCards: [], tier: 'main', replacedBy: null,
  project: null, origin: null, purpose: 'explain', kind: 'explanation', reason: 'explanation', ...patch } as CatalogueEntry);
test('Library display defaults and stale preferences remain usable', () => {
  assert.deepEqual(parseLibraryDisplay(null), DEFAULT_LIBRARY_DISPLAY);
  assert.deepEqual(parseLibraryDisplay('{'), DEFAULT_LIBRARY_DISPLAY);
  assert.deepEqual(parseLibraryDisplay('{}').columns, DEFAULT_COLUMNS);
  // Library v2: a saved choice from before loses the mostly empty columns once; Kind and Project become Kind · project.
  const old = parseLibraryDisplay(JSON.stringify({ mode: 'groups', columns: PROJECT_COLUMNS, sort: 'needs', dir: 'desc' }));
  assert.deepEqual(old.columns, ['tags', 'updated']); assert.equal(old.sort, 'needs', 'the saved sort stays'); assert.equal(old.v, 3);
  // #443: a choice saved before the tree opens the tree once; a choice saved since stays.
  assert.equal(old.mode, 'tree'); assert.equal(parseLibraryDisplay(JSON.stringify({ v: 2, mode: 'table' })).mode, 'tree');
  assert.equal(parseLibraryDisplay(JSON.stringify({ v: 3, mode: 'table' })).mode, 'table'); assert.equal(parseLibraryDisplay(JSON.stringify({ v: 3, mode: 'groups' })).mode, 'groups');
  assert.deepEqual(parseLibraryDisplay(JSON.stringify({ v: 2, columns: ['tags', 'origin', 'opened'] })).columns, ['tags', 'origin', 'opened'], 'later choices stay');
  assert.deepEqual(parseLibraryDisplay(JSON.stringify({ columns: ['from', 'kind', 'updated', 'created'] })).columns, ['from', 'tags', 'updated', 'created']);
  const display = parseLibraryDisplay(JSON.stringify({ v: 3, mode: 'groups', group: 'project', columns: ['from', 'from', 'invalid'], sort: 'created', dir: 'asc', widths: { from: 180, title: -1, origin: '80' } }));
  assert.equal(display.mode, 'groups'); assert.equal(display.group, 'project');
  assert.deepEqual(display.columns, ['from']); assert.deepEqual(display.widths, { from: 180 });
  assert.equal(display.sort, 'created'); assert.equal(display.dir, 'asc');
});
test('temporary pages fold at seven days after change, independently of reading', () => {
  for (const patch of [{ purpose: 'decide' }, { purpose: 'status' }, { reason: 'work-notes' }, { publicationReason: 'question' }]) {
    const row = entry(patch as Partial<CatalogueEntry>);
    assert.ok(isTemporary(row));
    assert.equal(librarySection({ ...row, at: new Date(now - 7 * 864e5 + 1).toISOString() }, now), 'active');
    for (const read of [false, true]) assert.equal(librarySection({ ...row, read, at: new Date(now - 7 * 864e5).toISOString() }, now), 'answered');
    assert.equal(librarySection({ ...row, at: 'unknown' }, now), 'active');
    assert.equal(librarySection({ ...row, at: new Date(now - 20 * 864e5).toISOString(), openCards: [{ id: 'open' }] as never }, now), 'active');
  }
  assert.equal(librarySection(entry({ at: new Date(now - 20 * 864e5).toISOString() }), now), 'active');
  assert.equal(librarySection(entry({ tier: 'quiet' }), now), 'archived');
  assert.equal(librarySection(entry({ purpose: 'status', tier: 'quiet' }), now), 'active');
  assert.equal(librarySection(entry({ publicationReason: 'question', replacedBy: 'page:new' }), now), 'archived');
  const temporary = entry({ purpose: 'decide', read: true, at: new Date(now - 20 * 864e5).toISOString() });
  assert.equal(librarySection(temporary, now, 'manual'), 'active');
  assert.equal(librarySection(temporary, now, 'answered'), 'answered');
  assert.equal(librarySection({ ...temporary, read: false }, now, 'answered'), 'active');
});
test('every Library sort respects both directions, including open questions', () => {
  const a = entry({ key: 'page:a', title: 'A', project: 'Alpha', origin: 'external', initiative: 'asked', at: '2026-11-01', openCards: [] });
  const b = entry({ key: 'page:b', title: 'B', project: 'Beta', origin: 'work', initiative: 'pushed', at: '2026-11-02', openCards: [{ id: 'open' }] as never });
  for (const sort of ['title', 'project', 'origin', 'updated', 'needs'] as const) {
    assert.deepEqual(displaySort([b, a], { ...DEFAULT_LIBRARY_DISPLAY, sort, dir: 'asc' }, () => '').map(row => row.key), ['page:a', 'page:b']);
    assert.deepEqual(displaySort([a, b], { ...DEFAULT_LIBRARY_DISPLAY, sort, dir: 'desc' }, () => '').map(row => row.key), ['page:b', 'page:a']);
  }
});
test('explicit archives override every retirement rule and Keep; open requests still surface', () => {
  for (const leave of ['week', 'answered', 'manual'] as const) for (const kept of [false, true]) {
    const row = entry({ purpose: 'decide', tier: 'quiet', reason: 'fact', kept, read: true, at: new Date(now - 20 * 864e5).toISOString() });
    assert.equal(librarySection(row, now, leave), 'archived');
    assert.equal(librarySection({ ...row, tier: 'fold', archivedAt: new Date(now).toISOString() }, now, leave), 'archived');
    assert.equal(librarySection({ ...row, openCards: [{ id: 'pending' }] as never }, now, leave), 'active');
  }
  assert.equal(librarySection(entry({ purpose: 'decide', kept: true, at: '2026-10-01' }), now), 'active');
});
test('catalogue carries the publication reason without changing filing', () => {
  const pages = [{ id: 'context', title: 'Synthetic context', purpose: 'explain', reason: 'question', project: 'master-board', kind: null, origin: 'work', topics: [],
    summary: null, updatedAt: new Date(now).toISOString(), createdAt: new Date(now).toISOString(), read: false, latest: { source: { provider: 'cli', sessionId: null } } }];
  const rows = buildEntries({ pages: pages as never, artifacts: [], paths: [], requests: [], tickets: [], facts: new Map() });
  assert.equal(rows[0].publicationReason, 'question'); assert.equal(rows[0].reason, 'explanation');
});
