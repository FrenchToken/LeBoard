import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { BoardService } from '../server/service';
import { BoardStore } from '../server/store';
import { createApi } from '../server/app';
import { emptyPrivateWords, setPrivateWords, setPrivateWordsReader } from '../shared/private-text';
import type { AgentSession, Ticket, WorkspaceSnapshot } from '../shared/contracts';

/*
 * #425: « New thread with this session » sent twice with one requestId makes one thread; an observer's reads carry no
 * private thread title, thread note or pin title. Synthetic data; « Zephyr » and « Quokka » are the private words.
 */
const headers = { Origin: 'http://127.0.0.1:47831', 'Content-Type': 'application/json', 'X-Master-Board-Action': 'local' };
const RULES = { words: ['Zephyr', 'Quokka'], phrases: [], allow: [] };
function fixture() {
  const store = new BoardStore(':memory:');
  const service = new BoardService({ home: '/unused', dataDir: '/unused', demo: false, port: 47831, config: { sessionRoots: [] } }, store);
  setPrivateWordsReader(() => RULES);
  const nativeId = randomUUID(), id = `claude:${nativeId}`;
  const session: AgentSession = { id, nativeId, bridgeId: null, provider: 'claude', source: 'claude', title: 'Synthetic linked chat', state: 'unknown', observation: 'history', observedAt: '', lastActivityAt: null, directory: '/outside-discovery', branch: null, controllable: false, controlReason: null, capabilities: { send: false, attach: false, resume: false, switchProvider: false }, threadIds: [] };
  service.native.pinQuestions = () => {};
  service.native.list = async () => [session];
  service.bridge.list = async () => [];
  service.nativeActions.decorate = async sessions => sessions;
  service.native.detail = async requested => requested === id ? { session, messages: [], truncated: false } : null;
  // The ticket source: a test can make a ticket leave it.
  const source = { gone: new Set<string>() };
  const tickets = (): Ticket[] => store.tasks().filter(ticket => !source.gone.has(ticket.id));
  // A test can hold the next source read until it releases it (source.hold), to order two sends.
  const hold: { next: { reached: () => void; release: Promise<void> } | null } = { next: null };
  service.snapshot = async () => { const held = hold.next; if (held) { hold.next = null; held.reached(); await held.release; } return snapshotOf(); };
  const snapshotOf = () => ({ project: { title: '', repository: null, url: null }, sessions: [session], tickets: tickets(), threads: store.threads(), statuses: [], connectors: [], fetchedAt: '', stale: false, warnings: [], demo: false } satisfies WorkspaceSnapshot);
  service.nativeActions.act = async () => { throw Error('Linking must never launch or focus a runtime'); };
  return { store, service, id, source, hold, app: createApi(service) };
}
const done = () => { setPrivateWordsReader(() => emptyPrivateWords()); setPrivateWords(emptyPrivateWords()); };

test('two sends of « New thread with this session » with one requestId create one thread', async () => {
  const f = fixture();
  try {
    const requestId = randomUUID();
    const send = (title = 'Synthetic linked chat') => f.app.request('/api/threads', { method: 'POST', headers, body: JSON.stringify({ title, ticketIds: [], sessionIds: [f.id], requestId }) });
    const [a, b] = await Promise.all([send(), send()]);
    assert.equal(a.status, 201); assert.equal(b.status, 201);
    const [first, second] = [await a.json(), await b.json()];
    assert.equal(first.thread.id, second.thread.id);
    assert.equal(f.store.threads().filter(thread => thread.sessionIds.includes(f.id)).length, 1);
    // A later retry returns the same thread; the same id with other content is refused, never a second thread.
    assert.equal((await (await send()).json()).thread.id, first.thread.id);
    const other = await send('Another synthetic title');
    assert.equal(other.status, 409); assert.equal((await other.json()).code, 'THREAD_REQUEST_CONFLICT');
    assert.equal(f.store.threads().length, 1);
    // Without a requestId (older callers), each request still makes its own thread.
    for (let i = 0; i < 2; i++) await f.app.request('/api/threads', { method: 'POST', headers, body: JSON.stringify({ title: 'Synthetic plain', ticketIds: [], sessionIds: [] }) });
    assert.equal(f.store.threads().length, 3);
  } finally { f.store.close(); done(); }
});

test('an observer never receives a private thread title, thread note or pin title', async () => {
  const f = fixture();
  try {
    const hidden = f.store.createThread('Zephyr synthetic thread', [], []).thread;
    f.store.addEvent(hidden.id, 'note', 'Quokka synthetic note');
    f.store.createThread('Synthetic neutral thread', [], []);
    const pinId = randomUUID();
    f.service.nativeApps.pins = async () => ({ observedAt: new Date().toISOString(), sources: [{ provider: 'codex', available: true, count: 1, reason: null }],
      pins: [{ id: `codex:${pinId}`, provider: 'codex', nativeId: pinId, desktopId: null, title: 'Quokka pinned notes', directory: '/synthetic/zephyr-prep' }] });
    const reads = ['/api/workspace', `/api/threads/${hidden.id}`, '/api/native/pins'];
    const observerForms: { query: string; headers: Record<string, string> }[] = [{ query: '?observer=1', headers: {} }, { query: '', headers: { cookie: 'mb_observer=1' } }];
    for (const path of reads) {
      for (const form of observerForms) {
        const text = await (await f.app.request(`${path}${form.query}`, { headers: form.headers })).text();
        assert.doesNotMatch(text, /zephyr|quokka/i, `${path}${form.query || ' (cookie)'}`);
      }
      // The owner's own read is unchanged: his Board masks it in the page, and « Show private » reveals it.
      assert.match(await (await f.app.request(path)).text(), /Zephyr|Quokka/);
    }
    const observed = await (await f.app.request('/api/workspace?observer=1')).json();
    assert.deepEqual(observed.threads.map((thread: { title: string }) => thread.title).sort(), ['Synthetic neutral thread', '[Private content]']);
    // The observer's copy never replaces the owner's cached one.
    assert.match(await (await f.app.request('/api/workspace')).text(), /Zephyr synthetic thread/);
  } finally { f.store.close(); done(); }
});

test('a resend after a lost answer returns the first thread, even when its ticket has left the sources', async () => {
  const f = fixture();
  try {
    const ticket = f.store.createTask('Synthetic ticket');
    const requestId = randomUUID();
    const send = (body: object) => f.app.request('/api/threads', { method: 'POST', headers, body: JSON.stringify({ title: 'Synthetic resend', ticketIds: [ticket.id], sessionIds: [f.id], requestId, ...body }) });
    const first = await send({});
    assert.equal(first.status, 201);
    const created = (await first.json()).thread.id;
    f.source.gone.add(ticket.id); // The answer was lost; the ticket left the source before the resend.
    const again = await send({});
    assert.equal(again.status, 201);
    assert.equal((await again.json()).thread.id, created);
    const other = await send({ title: 'Other synthetic content' });
    assert.equal(other.status, 409); assert.equal((await other.json()).code, 'THREAD_REQUEST_CONFLICT');
    // A new request still checks its references.
    assert.equal((await send({ requestId: randomUUID() })).status, 404);
    assert.equal(f.store.threads().length, 1);
  } finally { f.store.close(); done(); }
});

test('an observer reads no private thread title or note in Work, a ticket\'s work or the assistant context', async () => {
  const f = fixture();
  try {
    const ticket = f.store.createTask('Synthetic ticket');
    const hidden = f.store.createThread('Zephyr synthetic thread', [ticket.id], []).thread;
    f.store.addEvent(hidden.id, 'note', 'Quokka synthetic note');
    const reads = ['/api/work', `/api/tickets/${encodeURIComponent(ticket.id)}/work`, `/api/companion/context?kind=thread&id=${hidden.id}`];
    for (const path of reads) {
      const owner = await f.app.request(path);
      assert.equal(owner.status, 200, path);
      assert.match(await owner.text(), /Zephyr/, `${path}: the owner's read holds the seeded title`);
      for (const form of [{ query: path.includes('?') ? '&observer=1' : '?observer=1', headers: {} as Record<string, string> }, { query: '', headers: { cookie: 'mb_observer=1' } as Record<string, string> }]) {
        const response = await f.app.request(`${path}${form.query}`, { headers: form.headers });
        assert.equal(response.status, 200, `${path}${form.query}`);
        assert.doesNotMatch(await response.text(), /zephyr|quokka/i, `${path}${form.query || ' (cookie)'}`);
      }
    }
    // The owner's cached Work is not the observer's copy.
    assert.match(await (await f.app.request('/api/work')).text(), /Zephyr synthetic thread/);
  } finally { f.store.close(); done(); }
});

test('both observer forms are refused before any effect: link, new thread, import, export', async () => {
  const f = fixture();
  try {
    const thread = f.store.createThread('Synthetic thread', [], []).thread;
    f.store.addEvent(thread.id, 'note', 'Quokka synthetic note');
    let reached = 0;
    f.service.exportCompanion = async () => { reached++; throw Error('the export must not run'); };
    f.service.nativeApps.pins = async () => { reached++; throw Error('the import must not run'); };
    const writes: [string, object][] = [
      [`/api/threads/${thread.id}/sessions`, { sessionId: f.id }],
      ['/api/threads', { title: 'Synthetic observer thread', ticketIds: [], sessionIds: [f.id], requestId: randomUUID() }],
      ['/api/native/pins/import', { requestId: randomUUID() }],
      [`/api/companion/conversations/${randomUUID()}/export`, { requestId: randomUUID() }],
    ];
    for (const [path, body] of writes) {
      for (const form of [{ query: '?observer=1', cookie: null }, { query: '', cookie: 'mb_observer=1' }]) {
        const response = await f.app.request(`${path}${form.query}`, { method: 'POST', headers: form.cookie ? { ...headers, cookie: form.cookie } : headers, body: JSON.stringify(body) });
        assert.equal(response.status, 403, `${path}${form.query || ' (cookie)'}`);
        const text = await response.text();
        assert.match(text, /OBSERVER_READ_ONLY/);
        assert.doesNotMatch(text, /quokka/i);
      }
    }
    assert.equal(reached, 0);
    assert.equal(f.store.threads().length, 1);
    assert.deepEqual(f.store.threads()[0].sessionIds, []);
  } finally { f.store.close(); done(); }
});

const OBSERVER_FORMS: { name: string; query: string; headers: Record<string, string> }[] = [
  { name: '?observer=1', query: '?observer=1', headers: {} }, { name: 'cookie', query: '', headers: { cookie: 'mb_observer=1' } }];

test('round 3: an observer is refused HEAD, OPTIONS and an oversized write before any read or body limit', async () => {
  const f = fixture();
  try {
    let reads = 0;
    const workSnapshot = f.service.workSnapshot.bind(f.service);
    f.service.workSnapshot = async () => { reads++; return workSnapshot(); };
    for (const form of OBSERVER_FORMS) {
      const head = await f.app.request(`/api/work${form.query}`, { method: 'HEAD', headers: form.headers });
      assert.equal(head.status, 403, `HEAD /api/work (${form.name})`);
      const options = await f.app.request(`/api/ui-events${form.query}`, { method: 'OPTIONS', headers: { ...headers, ...form.headers } });
      assert.equal(options.status, 403, `OPTIONS /api/ui-events (${form.name})`);
      assert.equal((await options.json()).code, 'OBSERVER_READ_ONLY');
      const big = JSON.stringify({ title: 'x'.repeat(200_000), ticketIds: [], sessionIds: [] });
      const oversized = await f.app.request(`/api/threads${form.query}`, { method: 'POST', headers: { ...headers, ...form.headers, 'Content-Length': String(big.length) }, body: big });
      assert.equal(oversized.status, 403, `oversized POST /api/threads (${form.name})`);
      assert.equal((await oversized.json()).code, 'OBSERVER_READ_ONLY');
    }
    assert.equal(reads, 0, 'no observer HEAD reached the Work reader');
    assert.equal(f.store.threads().length, 0);
  } finally { f.store.close(); done(); }
});

test('round 3: an observer\'s click record is kept as tester with either form, and writes nothing else', async () => {
  const f = fixture();
  try {
    const changes = () => (f.store.db.prepare('SELECT total_changes() AS n').get() as { n: number }).n;
    const before = changes();
    for (const form of OBSERVER_FORMS) {
      const response = await f.app.request(`/api/ui-events${form.query}`, { method: 'POST', headers: { ...headers, ...form.headers },
        body: JSON.stringify({ events: [{ kind: 'view', route: '/fils', at: new Date().toISOString() }] }) });
      assert.equal(response.status, 200, form.name);
    }
    assert.equal(f.service.uiEvents.report(7, 'tester').events, 2);
    assert.equal(f.service.uiEvents.report(7, 'owner').events, 0);
    assert.equal(changes() - before, 2, 'the two event rows are the only writes');
  } finally { f.store.close(); done(); }
});

test('round 3: a send that read its sources while another created the thread answers with that thread', async () => {
  for (const [label, otherTitle, status] of [['same content', null, 201], ['other content', 'Other synthetic content', 409]] as const) {
    const f = fixture();
    try {
      const ticket = f.store.createTask('Synthetic ticket');
      const requestId = randomUUID();
      const send = (title: string) => f.app.request('/api/threads', { method: 'POST', headers, body: JSON.stringify({ title, ticketIds: [ticket.id], sessionIds: [f.id], requestId }) });
      let release!: () => void, reached!: () => void;
      const atSource = new Promise<void>(resolve => { reached = resolve; });
      f.hold.next = { reached, release: new Promise<void>(resolve => { release = resolve; }) };
      const late = send(otherTitle ?? 'Synthetic race'); // Passes the receipt read, then waits at its source read.
      await atSource;
      const first = await send('Synthetic race'); // The other send creates the thread meanwhile.
      assert.equal(first.status, 201, label);
      const created = (await first.json()).thread.id;
      f.source.gone.add(ticket.id); // Then the ticket leaves the source before the late send validates.
      release();
      const answer = await late;
      assert.equal(answer.status, status, label);
      const body = await answer.json();
      if (status === 201) assert.equal(body.thread.id, created);
      else assert.equal(body.code, 'THREAD_REQUEST_CONFLICT');
      assert.equal(f.store.threads().length, 1, `${label}: exactly one thread`);
    } finally { f.store.close(); done(); }
  }
});

test('round 3: an observer\'s masked Work and workspace keep the source freshness', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-11-18T12:00:00Z') });
  const f = fixture();
  try {
    // Builds of each observer copy: Work's reader, and the workspace reader when /api/workspace (not Work) calls it.
    let work = 0, workspace = 0, inWork = false;
    const workSnapshot = f.service.workSnapshot.bind(f.service);
    f.service.workSnapshot = async () => { work++; inWork = true; try { return await workSnapshot(); } finally { inWork = false; } };
    const view = f.service.workspaceView.get.bind(f.service.workspaceView);
    f.service.workspaceView.get = (refresh?: boolean) => { if (!inWork) workspace++; return view(refresh); };
    const read = async () => { for (const form of OBSERVER_FORMS) for (const path of ['/api/work', '/api/workspace']) {
      const response = await f.app.request(`${path}${form.query}`, { headers: form.headers });
      assert.equal(response.status, 200, `${path} (${form.name})`); await response.arrayBuffer();
    } };
    await read();
    assert.deepEqual([work, workspace], [1, 1], 'two observer reads, one masked build each');
    t.mock.timers.tick(1000); // The source's freshness ends (1 s render window).
    await read();
    assert.deepEqual([work, workspace], [2, 2], 'a new build once the source expires');
  } finally { f.store.close(); done(); }
});
