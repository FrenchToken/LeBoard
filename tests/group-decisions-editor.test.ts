import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { BoardService } from '../server/service';
import { BoardStore } from '../server/store';
import { createApi } from '../server/app';
import { decisionsChangedElsewhere, decisionsEditorChanges, openDecisionsEditor, roomListRows } from '../src/lib/rooms';

const human = { 'Content-Type': 'application/json', Origin: 'http://127.0.0.1:5176', 'X-Master-Board-Action': 'local' };

test('a poll never moves the editor revision: a concurrent save gives ROOM_DECISIONS_STALE, keeps B, and Reload shows [A, B]', async () => {
  const store = new BoardStore(':memory:');
  const service = new BoardService({ config: { sessionRoots: [] }, dataDir: '/unused', home: '/unused', demo: true, port: 47831 }, store);
  const app = createApi(service);
  try {
    const sessions = (await service.sessions()).slice(0, 2);
    const created = await (await app.request('/api/rooms', { method: 'POST', headers: human, body: JSON.stringify({ title: 'Launch review', members: sessions.map(s => ({ sessionId: s.id, join: 'direct' })), requestId: randomUUID() }) })).json() as any;
    const put = (decisions: string[], revision: number) => app.request(`/api/rooms/${created.id}/decisions`, { method: 'PUT', headers: human, body: JSON.stringify({ decisions, revision }) });
    const get = async () => await (await app.request(`/api/rooms/${created.id}`)).json() as any;
    assert.equal((await put(['A'], 0)).status, 200);
    // The pane opens on [A] and the user drafts [A, C].
    let editor = openDecisionsEditor(await get());
    editor = { ...editor, text: '– A\n– C' };
    // Someone else saves [A, B]; the 2 s poll brings it, but the editor keeps its revision.
    assert.equal((await put(['A', 'B'], editor.base.revision)).status, 200);
    const polled = await get();
    assert.deepEqual(polled.decisions, ['A', 'B']);
    assert.equal(decisionsChangedElsewhere(editor, polled), true);
    const change = decisionsEditorChanges(editor).decisions!;
    assert.deepEqual(change, { decisions: ['A', 'C'], revision: 1 });
    const stale = await put(change.decisions, change.revision);
    assert.equal(stale.status, 409);
    assert.equal(((await stale.json()) as any).code, 'ROOM_DECISIONS_STALE');
    const after = await get();
    assert.deepEqual(after.decisions, ['A', 'B']);
    // Reload: the editor now shows the saved list and its revision.
    editor = openDecisionsEditor(after);
    assert.equal(editor.text, '– A\n– B');
    assert.equal(decisionsChangedElsewhere(editor, after), false);
    assert.deepEqual(decisionsEditorChanges(editor), {});
  } finally { await service.rooms.stop(); store.close(); }
});

test('the Groups block lists open groups first, then the 5 most recent closed ones; the shown one always stays', () => {
  const closed = (n: number) => ({ id: `c${n}`, status: 'closed' as const, closedAt: new Date(Date.UTC(2026, 10, n)).toISOString() });
  const rooms = [closed(1), { id: 'o1', status: 'open' as const, closedAt: null }, ...[2, 3, 4, 5, 6, 7].map(closed)];
  const rows = roomListRows(rooms, null, false);
  assert.deepEqual(rows.open.map(r => r.id), ['o1']);
  assert.deepEqual(rows.closed.map(r => r.id), ['c7', 'c6', 'c5', 'c4', 'c3']);
  assert.equal(rows.hiddenClosed, 2); assert.equal(rows.totalClosed, 7);
  assert.deepEqual(roomListRows(rooms, 'c1', false).closed.map(r => r.id), ['c7', 'c6', 'c5', 'c4', 'c3', 'c1']);
  assert.equal(roomListRows(rooms, null, true).closed.length, 7);
});
