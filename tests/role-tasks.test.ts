import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { bindExistingRoleConversation } from '../server/personal-agent-binding';
import { cardOwnerFixture } from './card-owner-fixture';

process.env.MASTER_BOARD_NO_JOBS = '1';

/** #464: a role's project tasks follow its current session, as its cards do. Synthetic words only. */
const move = (db: import('node:sqlite').DatabaseSync, role: 'tutor' | 'coach', from: string, to: string) => bindExistingRoleConversation(db,
  { requestId: randomUUID(), role, expectedNativeId: from, nativeId: to, source: 'provider-continuation', anyMode: true });
const MINE = { owner: 'me', why: 'A synthetic reason.', doneWhen: 'A synthetic check.' };

test('a role task is closed by the role\'s new session; another role, a session with no role and the old session are refused; his task is unchanged', async () => {
  const f = cardOwnerFixture(), A = f.service.personalAgents.snapshot('tutor').nativeId, B = randomUUID(), C = randomUUID();
  const coach = f.service.personalAgents.snapshot('coach').nativeId;
  try {
    await f.request('project', A, { action: 'create', title: 'Sample launch', requestId: randomUUID() });
    const slug = 'sample-launch';
    const add = async (nativeId: string, extra: Record<string, unknown>, title: string) => (await f.request('project', nativeId, { action: 'add_task', project: slug, requestId: randomUUID(), title, ...extra })).body;
    const mine = (await add(A, MINE, 'Synthetic role task')).task;
    const next = (await add(A, MINE, 'Second synthetic role task')).task;
    const his = (await add(A, { owner: 'owner', why: 'A synthetic reason.', doneWhen: 'A synthetic check.', origin: { by: 'Owner', at: '2026-11-19', quote: 'synthetic' } }, 'Synthetic task of his')).task;
    const id = (task: { id: string }) => task.id;
    const state = (nativeId: string, taskId: string, change: Record<string, unknown>) => f.request('project', nativeId, { action: 'task_state', project: slug, task: taskId, ...change });
    const done = { state: 'done', result: 'Done.', proof: ['/artifacts/synthetic'] };

    move(f.service.personalAgents.db, 'tutor', A, B);
    assert.equal((await state(A, id(mine), done)).body.code, 'TASK_NOT_YOURS', 'the released session');
    assert.equal((await state(C, id(mine), done)).body.code, 'TASK_NOT_YOURS', 'a session with no role');
    assert.equal((await state(coach, id(mine), done)).body.code, 'TASK_NOT_YOURS', 'another role');
    const ok = await state(B, id(mine), done);
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.equal((await state(B, id(next), { state: 'start' })).status, 200, 'start works too');
    // His task: an agent still cannot tick it, from any session.
    assert.equal((await state(B, id(his), done)).body.code, 'TASK_NOT_YOURS');
    assert.equal((await state(C, id(his), done)).body.code, 'TASK_NOT_YOURS');
  } finally { await f.close(); }
});
