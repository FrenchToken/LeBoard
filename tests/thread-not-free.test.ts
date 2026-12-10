import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { decideOwnership, physicalFolders } from '../server/native-ownership';
import { BoardStore } from '../server/store';
import { PersonalAgentError, PersonalAgentRuntime } from '../server/personal-agent-runtime';

const id = '11111111-1111-4111-8111-111111111111';
const session = (directory: string | null) => ({ provider: 'claude', nativeId: id, presence: null, directory }) as never;
const unnamed = (cwd?: string) => ({ available: true, processes: [{ pid: 55, sessionId: null, surface: 'terminal' as const, uncertain: true, ...(cwd ? { cwd } : {}) }] });

test('a process we cannot name holds only a thread of its own folder', () => {
  const owner = (cwd: string | undefined, directory: string | null) => decideOwnership('claude', id, [session(directory)], true, unnamed(cwd), new Set()).reason;
  assert.equal(owner('/other/project', '/my/project'), null, 'another folder stops nothing');
  assert.equal(owner('/my/project', '/my/project'), 'NATIVE_OWNER_UNVERIFIED', 'its own folder: it may hold this thread');
  assert.equal(owner(undefined, '/my/project'), 'NATIVE_OWNER_UNVERIFIED', 'no folder known: the old caution');
  assert.equal(owner('/other/project', null), 'NATIVE_OWNER_UNVERIFIED', 'no folder known: the old caution');
  assert.equal(decideOwnership('claude', id, [], true, unnamed('/other/project'), new Set()).reason, 'NATIVE_OWNER_UNVERIFIED', 'a thread with no record: the old caution');
});

// Found by Sol's review on 2/11: the Board's own folder has two names, and a process under the other name looked foreign.
test('one folder with two names is one folder; a name that does not resolve keeps the old caution', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'two-names-'))), real = join(root, 'real'), link = join(root, 'link');
  try {
    mkdirSync(real); symlinkSync(real, link);
    const owner = async (cwd: string, directory: string) => {
      const physical = await physicalFolders([{ provider: 'claude', nativeId: id, presence: null, directory }], id, unnamed(cwd));
      return decideOwnership('claude', id, physical.sessions as never, true, physical.processes, new Set()).reason;
    };
    assert.equal(await owner(link, real), 'NATIVE_OWNER_UNVERIFIED', 'the process is under the other name');
    assert.equal(await owner(real, link), 'NATIVE_OWNER_UNVERIFIED', 'the thread is under the other name');
    assert.equal(await owner(join(root, 'gone'), real), 'NATIVE_OWNER_UNVERIFIED', 'its folder does not resolve');
    assert.equal(await owner(real, join(root, 'gone')), 'NATIVE_OWNER_UNVERIFIED', 'the thread folder does not resolve');
    mkdirSync(join(root, 'other'));
    assert.equal(await owner(join(root, 'other'), real), null, 'another folder stops nothing');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a thread that is not free is no incident: nothing ran, the events wait, and a restart frees what an old refusal held', async () => {
  for (const code of ['NATIVE_OWNER_UNVERIFIED', 'NATIVE_PRESENCE_UNAVAILABLE']) {
    const root = mkdtempSync(join(tmpdir(), 'thread-not-free-')), path = join(root, 'b.sqlite');
    const config = [{ role: 'coach' as const, directory: root, nativeId: randomUUID(), resume: true }];
    let held = true, calls = 0, store = new BoardStore(path);
    const options = { enabled: true, autoPump: false, oneThread: true, assertUnowned: async () => { if (held) throw new PersonalAgentError(code); } };
    const driver = async (input: { nativeId: string }) => { calls++; return { nativeId: input.nativeId, text: 'Done' }; };
    let runtime = new PersonalAgentRuntime(store.db, config, driver as never, options);
    try {
      runtime.enqueue('coach', { type: 'evidence', source: 't', key: 'a', payload: {} });
      await runtime.pump('coach');
      assert.equal(calls, 0);
      assert.notEqual(runtime.snapshot('coach').status, 'uncertain', code);
      assert.equal(runtime.snapshot('coach').pendingCount, 1, 'it waits in the queue');
      // The state left on the real Board on 2/11, by the version before this fix.
      await runtime.shutdown(); 
      const run = { id: randomUUID(), role: 'coach', nativeId: config[0].nativeId, eventIds: [], status: 'uncertain', error: code, startedAt: '2026-11-02T00:00:00Z', finishedAt: null, reply: '', turnKind: 'human', ownerId: 'gone', attempts: [] };
      store.db.prepare('INSERT INTO personal_agent_runs VALUES(?,?,?,?)').run(run.id, 'coach', 'uncertain', JSON.stringify(run));
      store.db.prepare("UPDATE personal_agent_events SET state='uncertain',run_id=? WHERE type='evidence'").run(run.id);
      held = false;
      store.close(); store = new BoardStore(path);
      runtime = new PersonalAgentRuntime(store.db, config, driver as never, options);
      assert.notEqual(runtime.snapshot('coach').status, 'uncertain', 'a restart ends the old incident');
      await runtime.pump('coach');
      assert.equal(calls, 1, 'and what it held runs');
    } finally { await runtime.shutdown(); store.close(); rmSync(root, { recursive: true, force: true }); }
  }
});
