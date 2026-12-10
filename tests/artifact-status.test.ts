import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { runInNewContext } from 'node:vm';
import { ArtifactStatusSource, ArtifactStatusStore, StatusInputSchema, type StatusReader, type StatusTarget } from '../server/artifact-status';
import { githubStatusReader } from '../server/github-links';
import { featureState, parseRef, type CodeCheck, type LinkState, type StatusInput } from '../shared/artifact-status';
import { PageStore } from '../server/page-store';
import { BoardStore } from '../server/store';
import { BoardService } from '../server/service';
import { createApi } from '../server/app';
import { withPageLinks } from '../server/artifact-content';
import { publishArtifactTool, withBoardEdition } from '../scripts/page-publish.mjs';

const sha = 'a'.repeat(40), head = 'b'.repeat(40), blob = 'c'.repeat(40);
const citation = { repository: 'sample/engine', sha, branch: 'main', paths: ['server/synthetic.ts:12'] };
const feature = { id: 'saved-row', title: 'Saved rows', anchor: 'b-saved-row', pr: 'sample/engine#2' };
const target = (declaration: StatusInput = { features: [feature] }): StatusTarget => ({ key: 'page:synthetic', refs: [], urls: [], private: false, by: 'claude:synthetic', declaration });
const link = (state: LinkState['state'] = 'open', ref = 'sample/engine#2'): LinkState => ({
  ref, kind: 'pr', title: 'Save a row', url: 'https://github.com/sample/engine/pull/2', state,
  mergeCommit: state === 'merged' ? sha : null, mergedAt: state === 'merged' ? '2026-11-05T22:00:00Z' : null, checkedAt: null, error: null,
});
function fixture(initial = target()) {
  const db = new DatabaseSync(':memory:');
  const store = new ArtifactStatusStore(db);
  let clock = Date.parse('2026-11-05T20:00:00Z'), state: LinkState['state'] = 'open', fail = false, codeState: CodeCheck['state'] = 'same';
  let current = initial, calls = 0;
  const notices: unknown[] = [];
  const reader: StatusReader = {
    links: async targets => { calls++; if (fail) throw Error('Synthetic offline'); return targets.map(item => link(state, item.ref)); },
    code: async check => { calls++; if (fail) throw Error('Synthetic offline'); return { ...check, state: codeState, head, changed: codeState === 'changed' ? ['server/synthetic.ts'] : [], error: codeState === 'unknown' ? 'Unavailable.' : null, checkedAt: null }; },
  };
  const source = new ArtifactStatusSource(store, reader, async () => [current], () => new Map(), async notice => { notices.push(notice); return true; }, () => clock);
  return { db, store, reader, source, notices, get calls() { return calls; }, get current() { return current; }, set current(value) { current = value; },
    state(value: LinkState['state']) { state = value; }, offline(value: boolean) { fail = value; }, code(value: CodeCheck['state']) { codeState = value; },
    tick() { clock += 3 * 60_000; }, close() { source.stop(); db.close(); } };
}

test('GitHub states cannot be authored; features have stable IDs and anchors', () => {
  assert.deepEqual(StatusInputSchema.parse({ features: [feature], code: [citation] }).features?.[0], feature);
  for (const state of ['live', 'merged', 'draft', 'not-merged']) assert.equal(StatusInputSchema.safeParse({ features: [{ ...feature, state }] }).success, false);
  assert.equal(StatusInputSchema.safeParse({ features: [{ ...feature, id: undefined }] }).success, false);
  assert.equal(StatusInputSchema.safeParse({ features: [feature, feature] }).success, false);
  assert.equal(StatusInputSchema.safeParse({ features: [{ ...feature, anchor: 'bad anchor' }] }).success, false);
  assert.equal(StatusInputSchema.safeParse({ code: [{ ...citation, paths: ['../outside.ts'] }] }).success, false);
  assert.equal(StatusInputSchema.safeParse({ features: [{ ...feature, deployment: { url: 'javascript:alert(1)', sha, at: '2026-11-05T22:00:00Z' } }] }).success, false);
  assert.deepEqual(publishArtifactTool.inputSchema.properties.status.properties.features.items.properties.state.enum, ['started', 'owed', 'not-started']);
});

test('a merge alone cannot prove Live; a matching deployment receipt can', () => {
  assert.deepEqual(featureState(feature, link('merged')), { resolvedState: 'merged', source: 'github' });
  const deployed = { ...feature, deployment: { url: 'https://example.test/deploy/1', sha, at: '2026-11-05T23:00:00Z' } };
  assert.equal(featureState(deployed, link('merged')).resolvedState, 'live');
  assert.equal(featureState({ ...deployed, deployment: { ...deployed.deployment, sha: head } }, link('merged')).resolvedState, 'merged');
  assert.equal(featureState(deployed, link('draft')).resolvedState, 'draft');
  assert.equal(featureState(deployed, link('open')).resolvedState, 'not-merged');
  assert.equal(featureState(deployed, null).resolvedState, 'unknown');
  assert.equal(featureState({ ...feature, state: 'owed' }, null).resolvedState, 'unknown');
  assert.equal(featureState({ id: 'work', title: 'Work', anchor: 'work', state: 'owed' }, null).resolvedState, 'owed');
});

test('PR merges update without a republish; each state change is new once, including concurrent changes', async () => {
  const f = fixture();
  try {
    const first = await f.source.view(f.current);
    assert.equal(first.features[0].resolvedState, 'not-merged'); assert.equal(first.news.length, 0);
    f.tick(); f.state('merged');
    const second = await f.source.view(f.current);
    assert.equal(second.features[0].resolvedState, 'merged'); assert.equal(second.news.length, 1);
    assert.ok(second.version > second.seenVersion);
    f.store.seen(f.current.key, second.version);
    assert.equal((await f.source.view(f.current)).news.filter(item => item.version > f.store.view(f.current).seenVersion).length, 0);
    f.tick(); f.state('closed-unmerged');
    const third = await f.source.view(f.current);
    // A delayed acknowledgement of the earlier block must not swallow a newer change.
    f.store.seen(f.current.key, second.version);
    const seen = await f.source.view(f.current);
    assert.equal(seen.version, third.version); assert.equal(seen.seenVersion, second.version);
    assert.equal(seen.news.filter(item => item.version > seen.seenVersion).length, 1);
    f.store.seen(f.current.key, 99_999); assert.equal((await f.source.view(f.current)).seenVersion, third.version);
  } finally { f.close(); }
});

test('manual refresh bypasses the cache; concurrent reads share one GitHub check', async () => {
  const f=fixture();
  try {
    await Promise.all([f.source.view(f.current),f.source.view(f.current)]);
    assert.equal(f.calls,1);
    f.state('merged');
    assert.equal((await f.source.view(f.current)).features[0].resolvedState,'not-merged');
    assert.equal((await f.source.view(f.current,false,true)).features[0].resolvedState,'merged');
    assert.equal(f.calls,2);
    await f.source.view(f.current,true,true);assert.equal(f.calls,2,'observers cannot force external reads');
  } finally {f.close();}
});

test('the page anchor bridge accepts only its parent and reports the passage position',()=>{
  const script=withPageLinks('<!doctype html><html><head></head><body></body></html>').match(/<script>([\s\S]*?)<\/script>/)![1];
  const handlers=new Map<string,((event?:any)=>void)[]>(),messages:any[]=[];
  let focused=false;
  const parent={postMessage:(message:any)=>messages.push(message)};
  const element={tabIndex:0,focus:()=>{focused=true;},getBoundingClientRect:()=>({top:240})};
  runInNewContext(script,{
    addEventListener:(kind:string,handler:(event?:any)=>void)=>handlers.set(kind,[...(handlers.get(kind)??[]),handler]),parent,scrollY:20,
    document:{documentElement:{scrollHeight:800},getElementById:(id:string)=>id==='saved-row'?element:null},ResizeObserver:class{observe(){}},
  });
  handlers.get('load')![0]();messages.length=0;
  for(const handler of handlers.get('message')!){
    handler({source:{},data:{type:'master-board:anchor',id:'saved-row',serial:1}});
    handler({source:parent,data:{type:'master-board:anchor',id:'invalid anchor',serial:1}});
  }
  assert.equal(messages.length,0);assert.equal(focused,false);
  for(const handler of handlers.get('message')!)handler({source:parent,data:{type:'master-board:anchor',id:'saved-row',serial:2}});
  assert.equal(focused,true);assert.equal(element.tabIndex,-1);
  assert.equal(messages[0].type,'master-board:anchor-top');assert.equal(messages[0].serial,2);assert.equal(messages[0].top,260);
});

test('errors retain confirmed states and their age; recovery does not invent a change', async () => {
  const f = fixture(target({ features: [feature], code: [citation] }));
  try {
    const first = await f.source.view(f.current);
    f.tick(); f.offline(true);
    const stale = await f.source.view(f.current);
    assert.equal(stale.links[0].state, 'open'); assert.equal(stale.code[0].state, 'same');
    assert.equal(stale.checkedAt, first.checkedAt); assert.equal(stale.links[0].checkedAt, first.links[0].checkedAt);
    assert.equal(stale.code[0].checkedAt, first.code[0].checkedAt); assert.ok(stale.errors.length);
    assert.notEqual(stale.attemptedAt, stale.checkedAt);
    f.tick(); f.offline(false);
    const recovered = await f.source.view(f.current);
    assert.equal(recovered.errors.length, 0); assert.notEqual(recovered.checkedAt, first.checkedAt); assert.equal(recovered.news.length, 0);
    f.tick(); f.code('unknown');
    const unknown = await f.source.view(f.current);
    assert.equal(unknown.code[0].state, 'same'); assert.ok(unknown.code[0].error); assert.equal(unknown.code[0].checkedAt, recovered.code[0].checkedAt);
  } finally { f.close(); }
});

test('cited file changes produce a revision pair and one durable owner notice', async () => {
  const root = mkdtempSync(join(tmpdir(), 'artifact-status-'));
  const path = join(root, 'status.sqlite');
  let db = new DatabaseSync(path);
  try {
    let store = new ArtifactStatusStore(db), count = 0;
    const current = target({ code: [citation] });
    const reader: StatusReader = { links: async () => [], code: async check => ({ ...check, head, state: 'changed', changed: ['server/synthetic.ts'], checkedAt: null, error: null }) };
    const send = async () => { count++; return true; };
    let source = new ArtifactStatusSource(store, reader, async () => [current], undefined, send);
    const view = await source.view(current);
    assert.equal(view.code[0].state, 'changed'); assert.equal(view.code[0].sha, sha); assert.equal(view.code[0].head, head);
    assert.equal(count, 1); assert.match(view.news[0].text, /aaaaaaa → bbbbbbb/);
    store.seen(current.key, view.version);
    await source.refresh(); assert.equal(count, 1);
    db.close(); db = new DatabaseSync(path); store = new ArtifactStatusStore(db);
    source = new ArtifactStatusSource(store, reader, async () => [current], undefined, send);
    await source.refresh(); assert.equal(count, 1);
    assert.equal((await source.view(current)).seenVersion, view.version);
  } finally { db.close(); rmSync(root, { recursive: true, force: true }); }
});

test('private artifacts are masked and observer reads never refresh or mark seen', async () => {
  const f = fixture();
  try {
    const observed = await f.source.view(f.current, true); assert.equal(observed.checkedAt, null); assert.equal(f.calls, 0);
    await f.source.view(f.current);
    f.current = { ...f.current, private: true };
    const before = f.calls;
    const hidden = await f.source.view(f.current);
    await f.source.refresh();
    assert.equal(f.calls, before); assert.equal(hidden.masked, true);
    assert.deepEqual([hidden.links, hidden.features, hidden.code, hidden.news], [[], [], [], []]); assert.equal(f.notices.length, 0);
  } finally { f.close(); }
});

test('an uncertain owner notice is not replayed; a known blocked admission can retry',async()=>{
  const f=fixture(target({code:[citation]}));
  let attempts=0,blocked=true;
  const source=new ArtifactStatusSource(f.store,f.reader,async()=>[f.current],undefined,async()=>{
    attempts++;
    if(blocked)return false;
    throw Error('Synthetic uncertain admission');
  });
  try{
    f.code('changed');await source.refresh();assert.equal(attempts,1);
    blocked=false;await source.refresh();assert.equal(attempts,2);
    await source.refresh();assert.equal(attempts,2,'the uncertain send is never replayed');
    const reopened=new ArtifactStatusStore(f.db);
    await reopened.notify(f.current,async()=>{attempts++;return true;});assert.equal(attempts,2);
  }finally{source.stop();f.close();}
});

test('owners remain distinct; ambiguous short refs never borrow another owner', async () => {
  assert.equal(parseRef('Sample/Engine#2')?.ref, 'sample/engine#2');
  assert.equal(parseRef('https://github.com/sample/engine/pull/2/files')?.ref, 'sample/engine#2');
  assert.equal(parseRef('https://github.com/sample/engine/pull/2bad'), null);
  assert.equal(parseRef('sample/engine#0'), null);
  const f = fixture(target({ prs: ['sample/engine#2', 'other/engine#2', 'engine#2'] }));
  try {
    const view = await f.source.view(f.current);
    assert.equal(view.links.length, 3);
    assert.equal(view.links.find(link => link.ref === 'engine#2')?.state, null);
    assert.equal(view.links.find(link => link.ref === 'other/engine#2')?.state, 'open');
  } finally { f.close(); }
});

test('GitHub GraphQL uses per-field errors, exact merge commits and immutable file comparisons', async () => {
  const calls: string[] = [];
  const reader = githubStatusReader(async query => {
    calls.push(query);
    if (query.includes('issueOrPullRequest')) return { data: { repository: {
      n0: { __typename: 'PullRequest', title: 'Synthetic PR', state: 'MERGED', mergedAt: '2026-11-05T22:00:00Z', mergeCommit: { oid: sha } }, n1: null,
    } }, errors: [{ path: ['repository', 'n1'], message: 'Synthetic missing field' }] };
    if (query.includes('head:')) return { data: { repository: { head: { target: { oid: head } }, at: { __typename: 'Commit', oid: sha } } } };
    return { data: { repository: { a0: { __typename: 'Blob', oid: blob }, b0: { __typename: 'Blob', oid: head } } } };
  });
  const rows = await reader.links([2, 3].map(number => ({ owner: 'sample', repo: 'engine', number, ref: `sample/engine#${number}`, url: `https://github.com/sample/engine/pull/${number}` })));
  assert.equal(rows[0].state, 'merged'); assert.equal(rows[0].mergeCommit, sha); assert.ok(rows[1].error); assert.equal(rows[1].state, null);
  const changed = await reader.code({ ...citation, paths: ['server/file name.ts'] });
  assert.equal(changed.state, 'changed'); assert.equal(changed.head, head);
  assert.ok(calls[2].includes(`${head}:server/file name.ts`)); assert.equal(calls[2].includes('refs/heads/main:'), false);
});

test('missing or unreadable cited files and missing revisions are unknown', async () => {
  for (const bad of [null, { __typename: 'Tree', oid: blob }]) {
    const reader = githubStatusReader(async query => query.includes('head:')
      ? { data: { repository: { head: { target: { oid: head } }, at: { __typename: 'Commit', oid: sha } } } }
      : { data: { repository: { a0: { __typename: 'Blob', oid: blob }, b0: bad } } });
    const result = await reader.code(citation);
    assert.equal(result.state, 'unknown'); assert.ok(result.error);
  }
  const reader = githubStatusReader(async () => ({ data: { repository: null } }));
  assert.equal((await reader.code(citation)).state, 'unknown');
});

test('publishing accepts declarations independently of HTML versions; mirror copy starts with Board edition', () => {
  const root = mkdtempSync(join(tmpdir(), 'artifact-status-publish-'));
  try {
    const pages = new PageStore(root), source = { provider: 'claude' as const, sessionId: '11111111-1111-4111-8111-111111111111', path: null };
    const input = { title: 'Synthetic', html: '<!doctype html><html><body><h1>Old heading</h1></body></html>', project: 'master-board' as const, purpose: 'explain' as const, origin: 'work' as const };
    const first = pages.publish({ ...input, status: { features: [feature] } }, source);
    const second = pages.publish({ ...input, id: first.id, status: { features: [{ ...feature, state: 'owed' }] } }, { ...source, provider: 'codex', sessionId: '22222222-2222-4222-8222-222222222222' });
    assert.equal(second.changed, false); assert.equal(second.version, 1);
    assert.equal(pages.get(first.id).status?.features?.[0].state, 'owed');
    assert.match(pages.get(first.id).statusBy!, /^codex:/);
    const html = withBoardEdition(input.html, 'http://127.0.0.1:47831/artifacts/synthetic');
    assert.ok(html.indexOf('Open the Board edition') < html.indexOf('Old heading'));
    assert.match(html, /href="http:\/\/127.0.0.1:47831\/artifacts\/synthetic"/);
    assert.throws(() => withBoardEdition(input.html, 'javascript:alert(1)'));
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('status routes cover documents, missing keys, private masking, local write guards and observer reads', async () => {
  const root = mkdtempSync(join(tmpdir(), 'artifact-status-api-'));
  mkdirSync(join(root, 'learning')); mkdirSync(join(root, 'bundle'));
  writeFileSync(join(root, 'bundle', 'index.html'), '<h1 id="saved-row">Synthetic document</h1>');
  const board = new BoardStore(join(root, 'board.sqlite'));
  const service = new BoardService({ home: root, dataDir: root, demo: true, port: 47831, config: { sessionRoots: [], personal: { learningRoot: join(root, 'learning'), agentsEnabled: false, reader: { enabled: false } } } }, board);
  const f = fixture();
  Object.defineProperty(service, 'artifactStatus', { value: new ArtifactStatusSource(service.artifactStatusStore, f.reader, () => service.statusTargets()) });
  const source = { provider: 'cli' as const, sessionId: null, path: null };
  const page = service.pages.publish({ title: 'Synthetic status', html: '<h1>Synthetic</h1>', project: 'master-board', purpose: 'explain', origin: 'work', status: { features: [feature] } }, source);
  const doc = service.artifacts.register({ schema: 'master-board.artifact/1', id: 'synthetic-status-doc', title: 'Synthetic status document', kind: 'explanation', summary: '', entry: 'index.html', creator: null,
    links: [], conceptIds: [], questions: [], status: { features: [{ ...feature, anchor: 'saved-row' }] } }, join(root, 'bundle')).artifact;
  const app = createApi(service), key = `page:${page.id}`;
  const read = (key: string, observer = false) => app.request(`http://127.0.0.1:47831/api/catalogue/status?key=${encodeURIComponent(key)}`, { headers: observer ? { cookie: 'mb_observer=1' } : {} });
  const seen = (headers: Record<string, string> = {}) => app.request('http://127.0.0.1:47831/api/catalogue/status/seen', { method: 'POST', headers: { origin: 'http://127.0.0.1:47831', 'X-Master-Board-Action': 'local', 'Content-Type': 'application/json', ...headers }, body: JSON.stringify({ key, version: 1 }) });
  try {
    await read(key, true); assert.equal(f.calls, 0);
    const response = await read(key); assert.equal(response.status, 200); assert.equal((await response.json()).features[0].resolvedState, 'not-merged');
    assert.equal((await read(`artifact:${doc.id}`)).status, 200);
    assert.equal((await read('page:missing')).status, 404);
    assert.equal((await seen()).status, 200); assert.equal((await seen({ cookie: 'mb_observer=1' })).status, 403);
    assert.equal((await seen({ origin: 'https://example.test' })).status, 403);
    const hidden = service.pages.publish({ title: 'Synthetic private entry', html: '<h1>Synthetic</h1>', project: 'career', purpose: 'explain', origin: 'work', status: { features: [feature] } }, source);
    const calls = f.calls, masked = await (await read(`page:${hidden.id}`)).json();
    assert.equal(masked.masked, true); assert.equal(masked.features.length, 0); assert.equal(f.calls, calls);
  } finally { service.artifactStatus.stop(); service.workDelivery.stop(); service.inputDelivery.stop(); service.channel.stop(); board.close(); f.close(); rmSync(root, { recursive: true, force: true }); }
});
