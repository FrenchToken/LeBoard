import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { BoardStore } from '../server/store';
import { WorkBoardStore } from '../server/work-board';
import { WorkProjectsStore } from '../server/work-projects';
import { localTaskRequest } from '../shared/work-projects';
import { todayRequests } from '../shared/work-board';
import { demoSnapshot } from '../server/demo';
import { projectWork } from '../server/work-projection';

function projection(store: BoardStore, now: string) {
  const tickets = store.tasks(),
    snapshot = { ...demoSnapshot(), tickets };
  return new WorkBoardStore(store.db, () => new Date(now)).snapshot({
    tickets,
    work: projectWork(snapshot, [], [], now),
    cards: [],
    assignments: [],
  });
}

test('captured requests retain local, GitHub and Unsorted project identities through SQLite', () => {
  const store = new BoardStore(':memory:');
  try {
    const board = new WorkBoardStore(store.db),
      project = store.workProjects.create('Sample garden');
    for (const projectId of [project.id, 'github:sample-project', null]) {
      const row = board.write(
        { action: 'create', requestId: crypto.randomUUID(), title: 'Read the sample plan', projectId },
        { snapshot: () => ({ notes: [] }) },
      );
      assert.equal(row.projectId, projectId);
      assert.equal(new WorkBoardStore(store.db).list().find((saved) => saved.id === row.id)?.projectId, projectId);
      assert.equal(
        projection(store, new Date().toISOString()).rows.find((saved) => saved.id === row.id)?.projectId,
        projectId,
      );
    }
  } finally {
    store.close();
  }
});

test('editing a completed local task preserves its completion date and Today counters', () => {
  let now = '2026-11-07T12:00:00.000Z';
  const store = new BoardStore(':memory:', () => new Date(now));
  try {
    const task = store.createTask('Read the sample plan', '', { due: '2026-11-07' });
    store.updateTask(task.id, { status: 'Done' });
    assert.equal(localTaskRequest(store.tasks()[0]).doneAt, now);
    now = '2026-11-08T12:00:00.000Z';
    assert.equal(projection(store, now).counts.doneToday, 0);
    for (const changes of [
      { title: 'Read the revised sample plan' },
      { body: 'A revised sample description.' },
      { due: '2026-11-09' },
      { status: 'Terminé' },
    ]) {
      const updated = store.updateTask(task.id, changes)!;
      assert.equal(updated.updatedAt, now);
      assert.equal(localTaskRequest(updated).doneAt, '2026-11-07T12:00:00.000Z');
      const view = projection(store, now);
      assert.equal(view.counts.doneToday, 0);
      assert.equal(todayRequests(view.rows, now).done.length, 0);
    }
    assert.equal(store.compareStatus(task.id, 'Terminé', 'To do'), true);
    assert.equal(localTaskRequest(store.tasks()[0]).doneAt, null);
    assert.equal(store.compareStatus(task.id, 'To do', 'Done'), true);
    assert.equal(localTaskRequest(store.tasks()[0]).doneAt, now);
    assert.equal(projection(store, now).counts.doneToday, 1);
    now = '2026-11-09T12:00:00.000Z';
    const before = store.tasks()[0];
    const renamed = store.writeTaskRequest({
      action: 'update',
      requestId: crypto.randomUUID(),
      id: task.id,
      expectedRevision: before.revision!,
      title: 'Renamed sample',
    });
    assert.ok('row' in renamed);
    assert.equal(renamed.row.doneAt, '2026-11-08T12:00:00.000Z');
    assert.equal(projection(store, now).counts.doneToday, 0);
  } finally {
    store.close();
  }
});

test('completion metadata migration preserves the prior displayed date and runs once', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(`CREATE TABLE local_tasks(id TEXT PRIMARY KEY,title TEXT,body TEXT,status TEXT,created_at TEXT,updated_at TEXT);
      CREATE TABLE local_task_details(task_id TEXT PRIMARY KEY,project_id TEXT,due TEXT,revision INTEGER NOT NULL DEFAULT 1);
      INSERT INTO local_tasks VALUES('local:sample','Sample','','Done','2026-11-06T12:00:00.000Z','2026-11-07T12:00:00.000Z');
      INSERT INTO local_task_details VALUES('local:sample',NULL,NULL,1);`);
    new WorkProjectsStore(db);
    assert.equal(
      (db.prepare('SELECT done_at FROM local_task_details').get() as { done_at: string }).done_at,
      '2026-11-07T12:00:00.000Z',
    );
    db.prepare('UPDATE local_tasks SET updated_at=?').run('2026-11-08T12:00:00.000Z');
    new WorkProjectsStore(db);
    assert.equal(
      (db.prepare('SELECT done_at FROM local_task_details').get() as { done_at: string }).done_at,
      '2026-11-07T12:00:00.000Z',
    );
  } finally {
    db.close();
  }
});
