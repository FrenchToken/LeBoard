import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { ownerPrefix, WorkBoardStore } from '../server/work-board';
import type { BoardRequest } from '../shared/work-board';

/*
 * #365: what the owner migration does to a store, on a COPY. The source is opened read-only and copied with
 * `VACUUM INTO` to a temporary folder; the migration runs on the copy, which is then deleted. Only counts are printed,
 * never a title. Usage: node --import tsx scripts/task-owner-dry-run.ts <path to board.sqlite>
 */
const source = process.argv[2];
if (!source) { console.error('Usage: node --import tsx scripts/task-owner-dry-run.ts <path to board.sqlite>'); process.exit(2); }
const dir = mkdtempSync(join(tmpdir(), 'task-owner-dry-run-')), copy = join(dir, 'copy.sqlite');
try {
  const reader = new DatabaseSync(resolve(source), { readOnly: true });
  reader.exec(`VACUUM INTO '${copy.replaceAll("'", "''")}'`);
  reader.close();
  const db = new DatabaseSync(copy);
  const read = () => (db.prepare('SELECT payload FROM work_board_requests ORDER BY rowid').all() as { payload: string }[]).map(row => JSON.parse(row.payload) as BoardRequest);
  const count = (rows: BoardRequest[]) => ({
    rows: rows.length, his: rows.filter(row => row.kind === 'todo').length, agents: rows.filter(row => row.kind === 'agent' && row.id.startsWith('todo:')).length,
    done: rows.filter(row => row.state === 'done').length, labelled: rows.filter(row => row.label).length, backlog: rows.filter(row => row.backlog).length,
    withDue: rows.filter(row => row.due).length, prefixed: rows.filter(row => row.kind === 'todo' && ownerPrefix(row.title)).length,
  });
  const before = read();
  const done = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='workflow_settings_migrations'").get()
    && db.prepare("SELECT 1 FROM workflow_settings_migrations WHERE id='2026-11-17-task-owner-365:work-board'").get();
  new WorkBoardStore(db);
  const after = read(), byId = new Map(after.map(row => [row.id, row]));
  const lost = before.filter(row => !byId.has(row.id)).length;
  const unticked = before.filter(row => row.state === 'done' && byId.get(row.id)?.state !== 'done').length;
  const moved = before.filter(row => { const next = byId.get(row.id); return next && (next.due !== row.due || (next.label ?? null) !== (row.label ?? null) || next.projectId !== row.projectId); }).length;
  console.log(JSON.stringify({ alreadyMigrated: Boolean(done), before: count(before), after: count(after), lostRows: lost, lostTicks: unticked, changedDatesLabelsOrProjects: moved,
    boundByName: after.filter(row => row.owner?.id.startsWith('agent:')).length }, null, 2));
  db.close();
} finally {
  rmSync(dir, { recursive: true, force: true });
}
