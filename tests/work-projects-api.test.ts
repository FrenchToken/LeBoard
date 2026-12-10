import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BoardStore } from '../server/store';
import { BoardService } from '../server/service';
import { createApi } from '../server/app';
const headers = {
  'Content-Type': 'application/json',
  Origin: 'http://127.0.0.1:5176',
  'X-Master-Board-Action': 'local',
};
test('project and task APIs preserve browser intent, observer refusal, foreign keys and exact task revisions', async () => {
  const store = new BoardStore(':memory:');
  const service = new BoardService(
    { config: { sessionRoots: [] }, dataDir: '/unused', home: '/unused', demo: true, port: 47831 },
    store,
  );
  const app = createApi(service);
  const post = (path: string, body: unknown, h = headers) =>
    app.request(path, { method: 'POST', headers: h, body: JSON.stringify(body) });
  try {
    assert.equal(
      (await post('/api/work/projects', { title: 'Sample' }, { ...headers, Origin: 'https://example.invalid' })).status,
      403,
    );
    assert.equal((await post('/api/work/projects?observer=1', { title: 'Sample' })).status, 403);
    assert.equal((await post('/api/tasks?observer=1', { title: 'Sample' })).status, 403);
    const response = await post('/api/work/projects', { title: 'Sample garden' });
    assert.equal(response.status, 201);
    const project = await response.json();
    assert.equal(
      (await post('/api/tasks', { title: 'Bad project', localProjectId: 'missing', due: null })).status,
      404,
    );
    assert.equal((await post('/api/tasks', { title: 'Bad date', due: '2026-02-31' })).status, 400);
    const task = await (
      await post('/api/tasks', { title: 'Sample call', localProjectId: project.id, due: '2026-11-08' })
    ).json();
    assert.equal(task.localProjectId, project.id);
    const move = await (
      await post(`/api/tickets/${encodeURIComponent(task.id)}/status`, {
        to: 'In progress',
        expectedFrom: 'To do',
        requestId: crypto.randomUUID(),
      })
    ).json();
    assert.equal(move.outcome, 'confirmed');
    const input = { action: 'update', requestId: crypto.randomUUID(), id: task.id, expectedRevision: 2, state: 'done' };
    const saved = await post('/api/work-board/todos', input);
    assert.equal(saved.status, 200);
    const row = await saved.json();
    assert.equal(row.revision, 3);
    assert.equal(row.state, 'done');
    assert.deepEqual(await (await post('/api/work-board/todos', input)).json(), row);
    assert.equal((await post('/api/work-board/todos', { ...input, requestId: crypto.randomUUID() })).status, 409);
  } finally {
    store.close();
  }
});
