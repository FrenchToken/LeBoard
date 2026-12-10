import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BoardStore } from '../server/store';
import { BoardService } from '../server/service';
import { createApi } from '../server/app';

const OWNER_HEADERS = {
  'Content-Type': 'application/json',
  Origin: 'http://127.0.0.1:47899',
  'X-Master-Board-Action': 'local',
};

function makeFixture() {
  const home = mkdtempSync(join(tmpdir(), 'mb-598-'));
  const store = new BoardStore(':memory:');
  const service = new BoardService(
    { home, dataDir: home, port: 47899, demo: false, config: { sessionRoots: [], personal: { agentsEnabled: false } } } as never,
    store,
  );
  service.inputDelivery.stop();
  service.workDelivery.stop();
  service.native.reference = async () => null;
  const app = createApi(service);
  const stop = () => {
    service.github?.stop?.();
    service.channel?.stop?.();
    rmSync(home, { recursive: true, force: true });
  };
  return { home, store, service, app, stop };
}

test('#598: deleting an Inbox card closes it as user-deleted, notifies asker in mailbox (not as an answer), keeps it on disk, and undo restores it', async () => {
  const f = makeFixture();
  try {
    const askerSession = 'claude:' + randomUUID();
    const q = f.service.attention.ask(
      { sessionId: askerSession, parent: 'parent-598', toolUseId: 'call-598', attribution: 'connection' },
      { requestId: randomUUID(), question: 'Should we keep the draft note?' },
    );

    // Owner deletes the card via /api/requests/:id/delete.
    const delRes = await f.app.request(`http://127.0.0.1:47899/api/requests/${encodeURIComponent(q.id)}/delete`, {
      method: 'POST',
      headers: OWNER_HEADERS,
      body: JSON.stringify({ revision: q.revision, contentHash: q.contentHash }),
    });
    assert.equal(delRes.status, 200);
    const deleted = await delRes.json() as any;
    assert.ok(deleted.disposition?.deletedAt, 'deletedAt is set');
    assert.equal(deleted.answer, null, 'deleting is never an answer');
    assert.equal(deleted.closed?.by, 'user-deleted');
    assert.equal(deleted.closed?.reason, 'supprimée par Owner');

    // Kept on disk (still readable from store).
    const stored = f.service.attention.get(q.id);
    assert.ok(stored, 'deleted card stays on disk');
    assert.equal(stored!.closed?.by, 'user-deleted');

    // Asking agent checks board_mailbox: sees closure, NOT an answer.
    const mail1 = f.service.attention.mailbox({ sessionId: askerSession, parent: 'parent-598', toolUseId: 'mail-598', attribution: 'connection' });
    assert.equal(mail1.unread.length, 0, 'not delivered as an unread answer');
    assert.equal(mail1.unsettled.length, 0, 'not in unsettled answers');
    assert.equal(mail1.closed?.length, 1, 'asker sees the deleted card as closed');
    assert.equal(mail1.closed![0].questionId, q.id);
    assert.equal(mail1.closed![0].closedBy, 'user-deleted');
    assert.equal(mail1.closed![0].reason, 'supprimée par Owner');

    // Second mailbox read does not repeat the already-collected closure.
    const mail2 = f.service.attention.mailbox({ sessionId: askerSession, parent: 'parent-598', toolUseId: 'mail-598', attribution: 'connection' });
    assert.equal(mail2.closed, undefined);

    // Owner restores the card via Undo (/api/requests/:id/restore).
    const restoreRes = await f.app.request(`http://127.0.0.1:47899/api/requests/${encodeURIComponent(q.id)}/restore`, {
      method: 'POST',
      headers: OWNER_HEADERS,
      body: JSON.stringify({ revision: deleted.revision, contentHash: deleted.contentHash }),
    });
    assert.equal(restoreRes.status, 200);
    const restored = await restoreRes.json() as any;
    assert.equal(restored.disposition?.deletedAt, null);
    assert.equal(restored.closed, null, 'restoring a user-deleted card reopens it');
  } finally {
    f.stop();
  }
});

test('#598: deleting own todo, agent task, and local project task marks state deleted, hides them, logs them on disk, and undo restores them', async () => {
  const f = makeFixture();
  try {
    const project = f.store.workProjects.create('Sample study', 'Synthetic project for delete test.');

    // 1. Own to-do (todo:*)
    const ownTodo = f.service.workBoard.write(
      { action: 'create', requestId: randomUUID(), title: 'Draft the summary', projectId: project.id },
      f.service.notes,
    );
    const delOwn = await f.app.request(`http://127.0.0.1:47899/api/tasks/${encodeURIComponent(ownTodo.id)}/delete`, {
      method: 'POST',
      headers: OWNER_HEADERS,
      body: JSON.stringify({ requestId: randomUUID(), expectedRevision: ownTodo.revision }),
    });
    assert.equal(delOwn.status, 200);
    const delOwnBody = await delOwn.json() as any;
    assert.ok(delOwnBody.deleted?.at);
    assert.equal(delOwnBody.deleted?.by, 'owner');
    assert.ok(!f.service.workBoard.list().some(r => r.id === ownTodo.id), 'hidden from active workBoard snapshot');
    assert.ok(f.service.workBoard.all().find(r => r.id === ownTodo.id)?.deleted?.at, 'kept on disk as deleted');
    const ownEvents = f.service.workBoard.db.prepare('SELECT action,actor FROM work_board_task_log WHERE task_id=?').all(ownTodo.id) as { action: string; actor: string }[];
    assert.ok(ownEvents.some(e => e.action === 'delete' && e.actor === 'owner'), 'recorded in work_board_task_log');

    const resOwn = await f.app.request(`http://127.0.0.1:47899/api/tasks/${encodeURIComponent(ownTodo.id)}/restore`, {
      method: 'POST',
      headers: OWNER_HEADERS,
      body: JSON.stringify({ requestId: randomUUID(), expectedRevision: delOwnBody.revision }),
    });
    assert.equal(resOwn.status, 200);
    assert.ok(f.service.workBoard.list().some(r => r.id === ownTodo.id), 'restored own todo is visible again');

    // 2. Agent task (todo:* with owner)
    const agentTask = f.service.workBoard.write(
      { action: 'create', requestId: randomUUID(), title: 'Run synthetic audit', projectId: project.id, assignee: 'coach' },
      f.service.notes,
    );
    const delAgent = await f.app.request(`http://127.0.0.1:47899/api/tasks/${encodeURIComponent(agentTask.id)}/delete`, {
      method: 'POST',
      headers: OWNER_HEADERS,
      body: JSON.stringify({ requestId: randomUUID(), expectedRevision: agentTask.revision }),
    });
    assert.equal(delAgent.status, 200);
    const delAgentBody = await delAgent.json() as any;
    assert.ok(delAgentBody.deleted?.at);
    assert.equal(delAgentBody.deleted?.by, 'owner');
    assert.ok(!f.service.workBoard.list().some(r => r.id === agentTask.id));
    const resAgent = await f.app.request(`http://127.0.0.1:47899/api/tasks/${encodeURIComponent(agentTask.id)}/restore`, {
      method: 'POST',
      headers: OWNER_HEADERS,
      body: JSON.stringify({ requestId: randomUUID(), expectedRevision: delAgentBody.revision }),
    });
    assert.equal(resAgent.status, 200);
    assert.ok(f.service.workBoard.list().some(r => r.id === agentTask.id), 'restored agent task is visible again');

    // 3. Local project task (local:*)
    const localTask = f.store.createTask('Collect sample notes', 'Details', { localProjectId: project.id });
    const delLocal = await f.app.request(`http://127.0.0.1:47899/api/tasks/${encodeURIComponent(localTask.id)}/delete`, {
      method: 'POST',
      headers: OWNER_HEADERS,
      body: JSON.stringify({ requestId: randomUUID() }),
    });
    assert.equal(delLocal.status, 200);
    const delLocalBody = await delLocal.json() as any;
    assert.ok(delLocalBody.deletedAt);
    assert.equal(delLocalBody.status, 'deleted');
    assert.ok(!f.store.tasks().some(t => t.id === localTask.id), 'hidden from active local tasks');
    const rawLocal = f.store.db.prepare('SELECT status FROM local_tasks WHERE id=?').get(localTask.id) as { status: string } | undefined;
    assert.equal(rawLocal?.status, 'deleted', 'kept on disk in local_tasks');
    const logAfterDel = f.store.taskLog(localTask.id);
    assert.equal(logAfterDel.length, 1);
    assert.equal(logAfterDel[0].action, 'delete');
    assert.equal(logAfterDel[0].toStatus, 'deleted');

    const resLocal = await f.app.request(`http://127.0.0.1:47899/api/tasks/${encodeURIComponent(localTask.id)}/restore`, {
      method: 'POST',
      headers: OWNER_HEADERS,
      body: JSON.stringify({ requestId: randomUUID() }),
    });
    assert.equal(resLocal.status, 200);
    const restoredLocal = f.store.tasks().find(t => t.id === localTask.id);
    assert.ok(restoredLocal, 'restored local task is visible again');
    assert.equal(restoredLocal!.status, 'To do');
    const logAfterRestore = f.store.taskLog(localTask.id);
    assert.equal(logAfterRestore.length, 2);
    assert.equal(logAfterRestore[1].action, 'restore');

    // 4. GitHub ticket cannot be deleted via local task route
    const delGh = await f.app.request('http://127.0.0.1:47899/api/tasks/github%3A123/delete', {
      method: 'POST',
      headers: OWNER_HEADERS,
      body: JSON.stringify({}),
    });
    assert.equal(delGh.status, 409);
  } finally {
    f.stop();
  }
});

test('#598: delete and restore routes are owner-only (observer and non-local callers rejected with 403)', async () => {
  const f = makeFixture();
  try {
    const q = f.service.attention.ask(
      { sessionId: 'claude:' + randomUUID(), parent: 'parent-598', toolUseId: 'call-auth', attribution: 'connection' },
      { requestId: randomUUID(), question: 'Can an observer delete this?' },
    );
    const todo = f.service.workBoard.write({ action: 'create', requestId: randomUUID(), title: 'Owner task' }, f.service.notes);

    const endpoints = [
      [`/api/requests/${encodeURIComponent(q.id)}/delete`, { revision: q.revision, contentHash: q.contentHash }],
      [`/api/requests/${encodeURIComponent(q.id)}/restore`, { revision: q.revision, contentHash: q.contentHash }],
      [`/api/requests/${encodeURIComponent(q.id)}/disposition`, { revision: q.revision, contentHash: q.contentHash, action: 'delete' }],
      [`/api/tasks/${encodeURIComponent(todo.id)}/delete`, { requestId: randomUUID(), expectedRevision: todo.revision }],
      [`/api/tasks/${encodeURIComponent(todo.id)}/restore`, { requestId: randomUUID(), expectedRevision: todo.revision }],
    ] as const;

    for (const [url, body] of endpoints) {
      // Missing local action header (agent / direct HTTP call)
      const noHeader = await f.app.request(`http://127.0.0.1:47899${url}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      assert.equal(noHeader.status, 403, `missing X-Master-Board-Action rejected on ${url}`);

      // Observer mode (?observer=1)
      const observerRes = await f.app.request(`http://127.0.0.1:47899${url}?observer=1`, {
        method: 'POST',
        headers: OWNER_HEADERS,
        body: JSON.stringify(body),
      });
      assert.equal(observerRes.status, 403, `observer query rejected on ${url}`);

      // Foreign / sandboxed Origin
      const foreignRes = await f.app.request(`http://127.0.0.1:47899${url}`, {
        method: 'POST',
        headers: { ...OWNER_HEADERS, Origin: 'null' },
        body: JSON.stringify(body),
      });
      assert.equal(foreignRes.status, 403, `foreign origin rejected on ${url}`);
    }
  } finally {
    f.stop();
  }
});
