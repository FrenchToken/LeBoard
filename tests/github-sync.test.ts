import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { GITHUB_SYNC_MS, GithubSource } from '../server/github';

const EPOCH = Date.parse('2026-10-15T10:00:00Z');
async function fixture(now: () => number = () => Date.now()) {
  const dir = await mkdtemp(join(tmpdir(), 'github-sync-'));
  const remote = { title: 'Before', state: 'open', status: 'Backlog', member: true, removed: false, added: false, issuesOffline: false, projectsOffline: false, reads: 0, writes: 0 };
  let block: Promise<void> | null = null;
  const runtime = { home: dir, dataDir: dir, demo: false, port: 1, config: { sessionRoots: [], github: { owner: 'test', project: 1, repository: 'test/demo' } } };
  const run = async (_command: string, args: string[]) => {
    if (args[0] !== 'api') { remote.writes++; throw Error('Read-only fixture'); }
    if (args[1].startsWith('repos/')) {
      remote.reads++;
      if (block) await block;
      if (remote.issuesOffline) throw Error('GitHub offline');
      return [
        ...remote.removed ? [] : [{ node_id: 'ISSUE_1', number: 1, title: remote.title, state: remote.state, updated_at: '2026-10-15T10:00:00Z', html_url: 'https://github.com/test/demo/issues/1' }],
        ...remote.added ? [{ node_id: 'ISSUE_2', number: 2, title: 'New issue', state: 'open' }] : [],
      ];
    }
    if (remote.projectsOffline) throw Error('Projects offline');
    if (args.some(arg => arg.includes('nodes(ids:$ids)'))) return { data: { nodes: [{ id: 'PROJECT', fields: { nodes: [{ id: 'FIELD', name: 'Status', options: [{ id: 'BACKLOG', name: 'Backlog' }, { id: 'DONE', name: 'Done' }] }] } }] } };
    return { data: { repository: { issues: { nodes: [{ id: 'ISSUE_1', projectItems: { totalCount: remote.member ? 1 : 0, nodes: remote.member ? [{ id: 'ITEM', project: { id: 'PROJECT', number: 1, title: 'Test project', url: '' }, status: { name: remote.status } }] : [] } }], pageInfo: { hasNextPage: false } } } } };
  };
  const source = new GithubSource(runtime, run, now);
  return { source, remote, runtime, run, block: (gate: Promise<void> | null) => { block = gate; }, close: async () => { source.stop(); await rm(dir, { recursive: true, force: true }); } };
}

test('external title, issue state and project-only changes arrive without a manual refresh', async () => {
  let now = EPOCH;
  const f = await fixture(() => now);
  try {
    const first = await f.source.get();
    Object.assign(f.remote, { title: 'Edited on GitHub', state: 'closed', status: 'Done', added: true });
    now += GITHUB_SYNC_MS - 1;
    assert.equal((await f.source.get()).tickets[0].title, 'Before');
    now++;
    const next = await f.source.get();
    assert.equal(next.tickets[0].id, first.tickets[0].id);
    assert.equal(next.tickets[0].title, 'Edited on GitHub');
    assert.equal(next.tickets[0].issueState, 'closed');
    assert.equal(next.tickets[0].projects?.[0].status, 'Done');
    assert.equal(next.tickets[0].updatedAt, first.tickets[0].updatedAt);
    assert.equal(next.tickets.length, 2);
    assert.notEqual(next.sync?.syncedAt, first.sync?.syncedAt);
    f.remote.member = false;
    now += GITHUB_SYNC_MS;
    assert.deepEqual((await f.source.get()).tickets[0].projects, []);
    f.remote.removed = true;
    now += GITHUB_SYNC_MS;
    assert.deepEqual((await f.source.get()).tickets.map(t => t.number), [2]);
    assert.equal(f.remote.writes, 0);
  } finally { await f.close(); }
});

test('a refresh already in flight is shared instead of returning an older cached ticket', async () => {
  let now = EPOCH;
  const f = await fixture(() => now);
  try {
    await f.source.get();
    f.remote.status = 'Done';
    let release!: () => void;
    f.block(new Promise<void>(resolve => { release = resolve; }));
    now += 1_000;
    const refresh = f.source.get(true);
    const otherTab = f.source.get();
    release();
    const results = await Promise.all([refresh, otherTab]);
    assert.ok(results.every(r => r.tickets[0].projects?.[0].status === 'Done'));
    assert.equal(f.remote.reads, 2);
  } finally { await f.close(); }
});

test('readonly views return the completed source while an explicit fresh read remains blocked on refresh', {timeout:3000}, async()=>{
 let now=EPOCH;const f=await fixture(()=>now);let release=()=>{};
 try{
  const first=await f.source.get();f.remote.title='New source';f.block(new Promise<void>(r=>release=r));now+=GITHUB_SYNC_MS;
  const view=await f.source.forView();assert.equal(view.tickets[0].title,first.tickets[0].title);assert.equal(view.sync?.syncedAt,first.sync?.syncedAt);
  let settled=false;const fresh=f.source.get(true).then(v=>{settled=true;return v;});await Promise.resolve();assert.equal(settled,false,'Fresh checks must not reuse the render cache');
  release();assert.equal((await fresh).tickets[0].title,'New source');assert.equal((await f.source.forView()).tickets[0].title,'New source');assert.equal(f.remote.writes,0);
 }finally{release();await f.close();}
});

test('cold readonly startup reads the existing disk snapshot before a slow GitHub connection finishes', {timeout:3000}, async()=>{
 let now=EPOCH;const f=await fixture(()=>now);let release=()=>{};let restarted:GithubSource|undefined;
 try{
  const first=await f.source.get();f.remote.title='After restart';now+=60000;f.block(new Promise<void>(r=>release=r));
  restarted=new GithubSource(f.runtime,f.run,()=>now);const view=await restarted.forView();
  assert.equal(view.tickets[0].title,first.tickets[0].title);assert.equal(view.fetchedAt,first.fetchedAt);assert.equal(view.sync?.syncedAt,first.sync?.syncedAt);
  release();assert.equal((await restarted.get()).tickets[0].title,'After restart');
 }finally{release();restarted?.stop();await f.close();}
});

test('malformed or structurally incomplete disk caches never become render data',async()=>{
 for(const body of ['{broken',JSON.stringify({project:{title:'Incomplete'},tickets:[{id:'bad'}],statuses:[],stale:false,fetchedAt:new Date(EPOCH).toISOString()}),JSON.stringify({project:{title:'Another repository',repository:'other/repo',url:null},tickets:[{id:'foreign',title:'Foreign ticket',status:'Open',body:'',labels:[],assignees:[]}],statuses:['Open'],stale:false,fetchedAt:new Date(EPOCH).toISOString()})]){
  const f=await fixture(()=>EPOCH);
  try{await writeFile(join(f.runtime.dataDir,'github-cache.json'),body);const data=await f.source.forView();assert.equal(data.tickets[0].title,'Before');assert.ok(Array.isArray(data.tickets[0].labels));}
  finally{await f.close();}
 }
});

test('partial reads retain the last complete sync time and failures recover automatically after backoff', async () => {
  let now = EPOCH;
  const f = await fixture(() => now);
  try {
    const first = await f.source.get();
    f.remote.projectsOffline = true;
    f.remote.title = 'New title';
    now += GITHUB_SYNC_MS;
    const partial = await f.source.get();
    assert.equal(partial.tickets[0].title, 'New title');
    assert.equal(partial.projects?.[0].available, false);
    assert.equal(partial.sync?.syncedAt, first.sync?.syncedAt);
    assert.notEqual(partial.sync?.checkedAt, first.sync?.checkedAt);
    f.remote.issuesOffline = true;
    now += GITHUB_SYNC_MS;
    const offline = await f.source.get();
    assert.equal(offline.stale, true);
    assert.equal(offline.repositoryCoverage?.complete, false);
    assert.equal(offline.sync?.syncedAt, first.sync?.syncedAt);
    assert.equal(offline.sync?.nextCheckAt, new Date(now + 60_000).toISOString());
    f.remote.issuesOffline = f.remote.projectsOffline = false;
    const reads = f.remote.reads;
    now += 59_999;
    assert.equal((await f.source.get()).stale, true);
    assert.equal(f.remote.reads, reads);
    now++;
    const recovered = await f.source.get();
    assert.equal(recovered.stale, false);
    assert.equal(recovered.repositoryCoverage?.projectsComplete, true);
    assert.equal(recovered.sync?.syncedAt, new Date(now).toISOString());
    assert.equal(recovered.sync?.nextCheckAt, new Date(now + GITHUB_SYNC_MS).toISOString());
  } finally { await f.close(); }
});

test('the server sync loop reads GitHub with no browser requests and stops cleanly', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: EPOCH });
  const f = await fixture();
  try {
    await f.source.get();
    f.source.start();
    f.remote.status = 'Done';
    t.mock.timers.tick(GITHUB_SYNC_MS);
    // The timer has initiated the read before any consumer joins it.
    assert.equal(f.remote.reads, 2);
    assert.equal((await f.source.get()).tickets[0].projects?.[0].status, 'Done');
    f.source.stop();
    t.mock.timers.tick(10 * GITHUB_SYNC_MS);
    assert.equal(f.remote.reads, 2);
  } finally { await f.close(); }
});

test('restart revalidates disk data and demo mode never starts a GitHub loop', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: EPOCH });
  const f = await fixture();
  try {
    await f.source.get();
    f.remote.status = 'Done';
    const restarted = new GithubSource(f.runtime, f.run);
    assert.equal((await restarted.get()).tickets[0].projects?.[0].status, 'Done');
    const demo = new GithubSource({ ...f.runtime, demo: true }, f.run);
    demo.start();
    t.mock.timers.tick(10 * GITHUB_SYNC_MS);
    assert.equal(f.remote.reads, 2);
    demo.stop();
  } finally { await f.close(); }
});
