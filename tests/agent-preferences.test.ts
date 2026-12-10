import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { AttentionStore } from '../server/attention';
import { BoardStore } from '../server/store';
import { BoardService } from '../server/service';
import { createApi } from '../server/app';
import { demoSnapshot } from '../server/demo';
import type { AgentPreferences, AgentSession } from '../shared/contracts';
import { NativeSessions } from '../server/native-sessions';
import type { LocalPresence } from '../server/presence';

const nativeId = '11111111-1111-4111-8111-111111111111';
const values = (p: AgentPreferences | undefined) => p && ({ titleOverride:p.titleOverride, pinned:p.pinned, promoted:p.promoted });
const session = (): AgentSession => ({ ...demoSnapshot().sessions[0], id: `codex:${nativeId}`, nativeId, provider: 'codex',
  nativeName: 'Native title', nativeTitle: 'Provider summary', identity: undefined });

test('older archive databases migrate without losing preferences, and changes survive reopening', () => {
  const directory = mkdtempSync(join(tmpdir(), 'board-preferences-'));
  const path = join(directory, 'board.sqlite');
  const db = new DatabaseSync(path);
  db.exec('CREATE TABLE agent_preferences(id TEXT PRIMARY KEY, archived_at TEXT)');
  db.prepare('INSERT INTO agent_preferences VALUES(?,?)').run(session().id, '2026-10-20T10:00:00Z');
  try {
    const store = new AttentionStore(db);
    assert.equal(store.decorate([session()])[0].archived?.at, '2026-10-20T10:00:00Z');
    const first = store.updatePreferences(session(), { titleOverride: ' Release review ', pinned: true });
    assert.equal(first.canonicalId, session().id);
    assert.equal(first.preferences.revision, 1);
    assert.equal(first.preferences.pinnedAt, first.preferences.updatedAt);
    assert.ok(first.preferences.pinnedAt);
    assert.deepEqual(values(first.preferences),
      { titleOverride: 'Release review', pinned: true, promoted: false });
    store.archive(session(), false);
    db.close();
    const reopened = new DatabaseSync(path);
    try {
      const saved = new AttentionStore(reopened).decorate([session()])[0];
      assert.equal(saved.archived, null);
      assert.equal(saved.preferences?.revision, 2);
      assert.equal(saved.preferences?.pinnedAt, first.preferences.pinnedAt);
      assert.deepEqual(values(saved.preferences), { titleOverride: 'Release review', pinned: true, promoted: false });
      assert.equal(saved.nativeName, 'Native title');
      assert.equal(saved.nativeTitle, 'Provider summary');
      assert.deepEqual(saved.capabilities, session().capabilities);
    } finally { reopened.close(); }
  } finally { if (db.isOpen) db.close(); rmSync(directory, { recursive: true, force: true }); }
});

test('preferences share a canonical native identity across bridge aliases and reset independently', () => {
  const db = new DatabaseSync(':memory:');
  try {
    const store = new AttentionStore(db), native = session();
    const bridge = { ...native, id: 'happier:bridge-alias', bridgeId: 'bridge-alias',
      identity: { nativeId, nativeIdSource: 'bridge-metadata' as const, bridgeId: 'bridge-alias', aliases: [native.id] } };
    store.updatePreferences(bridge, { titleOverride: 'Review', pinned: true });
    assert.equal(store.decorate([native])[0].preferences?.titleOverride, 'Review');
    store.archive(native, true);
    store.updatePreferences(native, { titleOverride: null });
    const result = store.decorate([{ ...bridge, nativeName: 'Updated source title' }])[0];
    assert.deepEqual(values(result.preferences), { titleOverride: null, pinned: true, promoted: false });
    assert.ok(result.archived);
    assert.equal(result.preferences?.revision, 3);
    assert.equal(result.nativeName, 'Updated source title');
    assert.deepEqual(store.retainedIds(), [native.id]);
    store.archive(native, false);
    store.updatePreferences(native, { pinned: false });
    assert.deepEqual(store.retainedIds(), []);
  } finally { db.close(); }
});

test('promoting a task-only child preserves its parent, native permissions and separate preferences', () => {
  const db = new DatabaseSync(':memory:');
  try {
    const store = new AttentionStore(db);
    const parent = { ...session(), id: `claude:${nativeId}`, provider: 'claude' as const };
    const child: AgentSession = { ...parent, id: `${parent.id}:agent:a123`, nativeId: 'a123',
      spawnedBy: { parentSessionId: parent.id, parentNativeId: nativeId, childRef: 'a123', address: 'task-only', source: 'Synthetic spawn', relation: 'spawn' },
      identity: { nativeId: 'a123', nativeIdSource: 'provider', bridgeId: null, aliases: [parent.id] },
      capabilities: { send: false, attach: false, resume: false, switchProvider: false } };
    store.updatePreferences(child, { pinned: true, promoted: true, titleOverride: 'Upload review' });
    const [savedParent, savedChild] = store.decorate([parent, child]);
    assert.deepEqual(values(savedParent.preferences), { titleOverride: null, pinned: false, promoted: false });
    assert.equal(savedChild.preferences?.promoted, true);
    assert.deepEqual(savedChild.spawnedBy, child.spawnedBy);
    assert.deepEqual(savedChild.capabilities, child.capabilities);
    assert.deepEqual(store.retainedIds(), [child.id]);
  } finally { db.close(); }
});

test('a bridge-only preference follows its verified native identity even after the bridge disappears', () => {
  const db=new DatabaseSync(':memory:');
  try {
    const store=new AttentionStore(db),native=session();
    const bridgeOnly={...native,id:'happier:unresolved',nativeId:null,bridgeId:'unresolved'};
    store.updatePreferences(bridgeOnly,{titleOverride:'Pinned before identity resolution',pinned:true});
    const resolved={...bridgeOnly,nativeId,identity:{nativeId,nativeIdSource:'bridge-metadata' as const,bridgeId:'unresolved',aliases:[native.id]}};
    // Native-first order must not hide the preference while both routes are present.
    const both=store.decorate([native,resolved]);
    assert.equal(both[0].preferences?.titleOverride,'Pinned before identity resolution');
    assert.deepEqual(both[0].preferences,both[1].preferences);
    assert.equal(store.decorate([native])[0].preferences?.pinned,true);
    assert.equal(store.updatePreferences(resolved,{pinned:false}).canonicalId,native.id);
    assert.equal(store.decorate([native])[0].preferences?.pinned,false);
  } finally {db.close();}
});

test('preference API validates updates and persists independent changes without permitting native mutations', async () => {
  const db = new BoardStore(':memory:');
  const service = new BoardService({ config: { sessionRoots: [] }, dataDir: '/unused', home: '/unused', demo: true, port: 47831 }, db);
  const api = createApi(service);
  const headers = { 'Content-Type': 'application/json', Origin: 'http://127.0.0.1:47831', 'X-Master-Board-Action': 'local' };
  const path = '/api/agents/demo%3Acodex/preferences';
  const send = (body: unknown, h = headers) => api.request(path, { method: 'PATCH', headers: h, body: JSON.stringify(body) });
  try {
    assert.equal((await send({ pinned: true }, { ...headers, Origin: 'https://foreign.example' })).status, 403);
    for (const bad of [{}, { titleOverride: '' }, { titleOverride: 'x'.repeat(181) }, { titleOverride: 'a\nb' }, { pinned: 'yes' }, { nativeId: 'changed' }, { revision: 999 }, { updatedAt: '2026-10-21T10:00:00Z' }]) {
      assert.equal((await send(bad)).status, 400);
    }
    assert.equal((await api.request('/api/agents/missing/preferences', { method: 'PATCH', headers, body: '{"pinned":true}' })).status, 404);
    assert.equal((await send({ titleOverride: 'My review', pinned: true })).status, 200);
    assert.equal((await send({ promoted: true })).status, 200);
    const saved = (await service.snapshot()).sessions.find(s => s.id === 'demo:codex')!;
    assert.deepEqual(values(saved.preferences), { titleOverride: 'My review', pinned: true, promoted: true });
    assert.notEqual(saved.nativeName, 'My review');
    assert.equal((await send({ titleOverride: null })).status, 200);
    assert.equal((await service.snapshot()).sessions.find(s => s.id === saved.id)?.preferences?.pinned, true);
  } finally { db.close(); }
});

test('retained conversations and their known parents survive the configured recent-history cap', async () => {
  const home = mkdtempSync(join(tmpdir(), 'board-retained-chat-'));
  const directory = join(home, '.codex/sessions/2026/10/21');
  mkdirSync(directory, { recursive: true });
  const path = join(directory, `rollout-2026-10-21T10-00-00-${nativeId}.jsonl`);
  writeFileSync(path, JSON.stringify({ type: 'session_meta', payload: { id: nativeId, cwd: join(home, 'old-project'), source: 'cli' } }) + '\n');
  const index = new DatabaseSync(join(home, '.codex/state_1.sqlite'));
  index.exec('CREATE TABLE threads(id TEXT,rollout_path TEXT,name TEXT,title TEXT,source TEXT,updated_at INTEGER)');
  const parentId = '22222222-2222-4222-8222-222222222222';
  const parentPath = join(directory, `rollout-2026-10-21T09-00-00-${parentId}.jsonl`);
  writeFileSync(parentPath, JSON.stringify({type:'session_meta',payload:{id:parentId,cwd:join(home,'old-project'),source:'cli'}})+'\n');
  index.prepare('INSERT INTO threads VALUES(?,?,?,?,?,?)').run(parentId, parentPath, 'Parent outside recent discovery', '', 'cli', 1);
  index.prepare('INSERT INTO threads VALUES(?,?,?,?,?,?)').run(nativeId, path, 'Saved old conversation', '', JSON.stringify({subagent:{thread_spawn:{parent_thread_id:parentId}}}), 1);
  const preferences = new DatabaseSync(':memory:');
  try {
    const store = new AttentionStore(preferences);
    store.updatePreferences(session(), { pinned: true });
    const presence = { read: async () => ({ records: [], sources: [] }) } as unknown as LocalPresence;
    const native = new NativeSessions({ home, dataDir: home, port: 1, demo: false, config: { sessionRoots: [join(home, 'selected')] } }, presence);
    assert.equal((await native.list()).some(s => s.id === session().id), false);
    native.pinQuestions(store.retainedIds());
    const retained = await native.list(true);
    assert.ok(retained.some(s => s.id === `codex:${parentId}`));
    const saved = retained.find(s => s.id === session().id);
    assert.equal(saved?.nativeName, 'Saved old conversation');
    assert.equal(saved?.state, 'unknown');
    assert.equal(saved?.capabilities.send, false);
  } finally { index.close(); preferences.close(); rmSync(home, { recursive: true, force: true }); }
});
