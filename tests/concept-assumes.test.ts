import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { BoardStore } from '../server/store';
import { BoardService } from '../server/service';
import { ConceptEvidenceStore } from '../server/concept-evidence';
import { createApi } from '../server/app';
import type { LibraryTree } from '../shared/library';
import { boardTools } from '../scripts/board-tools.mjs';

/*
 * #497 phase 3: `assumes` on pages and documents, the owner's claim (« I know this » / « I do not know this »), and the state read's
 * `earlier` and `ownerClaim`. Synthetic tree, pages and documents only.
 */
const TREE: LibraryTree = { schema: 'board.library-tree/1', writtenBy: 'tutor', builtAt: '2026-11-18', axes: [{ id: 'maths', label: { en: 'Maths', fr: 'Maths' }, competences: ['core:maths'] }], topics: [
  { id: 'fractions', kind: 'topic', title: 'Fractions', axis: 'maths', parent: null, homeArtifactId: 'home-fractions', homeKind: 'savoir', aliases: ['rationals'], learning: null },
  { id: 'algebra', kind: 'group', title: 'Algebra', axis: 'maths', parent: null, homeArtifactId: null, homeKind: null, aliases: [], learning: null },
  { id: 'ratios', kind: 'topic', title: 'Ratios', axis: 'maths', parent: 'algebra', homeArtifactId: 'home-ratios', homeKind: 'savoir', aliases: [], learning: null },
] };
const HOST = 'http://127.0.0.1:47831';
const BROWSER = { origin: HOST, 'x-master-board-action': 'local', 'content-type': 'application/json', 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'cors', 'user-agent': 'Synthetic browser' };

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'concept-assumes-'));
  const learning = join(root, 'learning');
  mkdirSync(join(learning, 'tutor/library'), { recursive: true });
  const store = new BoardStore(join(root, 'board.sqlite'));
  const runtime = { home: root, dataDir: root, port: 47831, demo: false, config: { sessionRoots: [], personal: { learningRoot: learning, agentsEnabled: false, reader: { enabled: false } } } };
  const service = new BoardService(runtime as never, store);
  const token = randomBytes(32).toString('hex');
  writeFileSync(service.inputCredential.file, JSON.stringify({ url: HOST, token }));
  for (const id of ['home-fractions', 'home-ratios']) {
    const bundle = join(root, id); mkdirSync(bundle);
    writeFileSync(join(bundle, 'document.json'), JSON.stringify({ schema: 'master-board.document/1', lang: 'en', blocks: [{ id: 'intro', type: 'text', markdown: 'Synthetic.' }] }));
    service.artifacts.register({ schema: 'master-board.artifact/1', id, title: id, kind: 'explanation', summary: 'Synthetic.', document: 'document.json', creator: null, links: [], conceptIds: [], questions: [] } as never, bundle);
  }
  const text = JSON.stringify(TREE, null, 1) + '\n'; writeFileSync(join(learning, 'tutor/library/tree.json'), text);
  service.library.write({ role: 'tutor', agentName: 'Tutor', provider: 'claude', nativeSessionId: '10000000-0000-4000-8000-000000000001' }, { command: 'import-tree', requestId: randomUUID(),
    expectedRevision: service.library.tree().revision, reason: 'Import the synthetic tree.', sha256: createHash('sha256').update(text).digest('hex') });
  const app = createApi(service);
  const tool = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
  const agent = randomUUID();
  const publish = (input: Record<string, unknown>) => app.request(`${HOST}/artifact-api/publish`, { method: 'POST', headers: tool,
    body: JSON.stringify({ source: { provider: 'claude', sessionId: agent, path: null }, input: { title: input.id, project: 'none', origin: 'work', reason: 'course', purpose: 'consolidate', topics: ['maths'], html: '<!doctype html><p>Synthetic.</p>', ...input } }) });
  const document = (input: Record<string, unknown>) => app.request(`${HOST}/artifact-api/document`, { method: 'POST', headers: tool,
    body: JSON.stringify({ source: { provider: 'claude', sessionId: agent }, input }) });
  const claim = (body: unknown, headers: Record<string, string> = BROWSER, query = '') => app.request(`${HOST}/api/concepts/claim${query}`, { method: 'POST', headers, body: JSON.stringify(body) });
  const get = (path: string, headers: Record<string, string> = BROWSER) => app.request(`${HOST}${path}`, { headers });
  const state = (concepts: string[]) => app.request(`${HOST}/input-api/library/read`, { method: 'POST', headers: tool,
    body: JSON.stringify({ identity: { provider: 'claude', parentSessionId: randomUUID(), toolUseId: 'toolu_1' }, input: { action: 'state', concepts } }) });
  return { service, app, tool, publish, document, claim, get, state, close: () => { service.inputDelivery.stop(); store.close(); rmSync(root, { recursive: true, force: true }); } };
}
const send = async (response: Response | Promise<Response>, status: number, code?: string) => {
  const r = await response, text = await r.text();
  assert.equal(r.status, status, text);
  if (code) assert.equal(JSON.parse(text).code ?? JSON.parse(text).error?.split(':')[0], code, text);
  return JSON.parse(text);
};
const DOC = { schema: 'master-board.document/1', lang: 'en', blocks: [{ id: 'intro', type: 'text', markdown: 'Synthetic text.' }] };

test('#497 phase 3: a page stores assumes with its version; validation; omitted keeps; [] clears', async () => {
  const f = fixture();
  try {
    await send(f.publish({ id: 'p1', assumes: [{ concept: 'fractions', degree: 3 }, { concept: 'ratios', degree: 2 }] }), 200);
    const detail = await send(f.get('/api/pages/p1'), 200);
    assert.deepEqual(detail.versions[0].assumes, [{ concept: 'fractions', degree: 3 }, { concept: 'ratios', degree: 2 }]);
    // An alias, a group and a free name are refused with the code; nothing is written.
    for (const bad of ['rationals', 'algebra', 'made up']) {
      const r = await send(f.publish({ id: 'p2', assumes: [{ concept: bad, degree: 1 }] }), 400);
      assert.match(r.error, /^ASSUMES_CONCEPT_UNKNOWN: assumes: these are not tree topic ids/);
    }
    await send(f.get('/api/pages/p2'), 404);
    // Degree 0 to 4, at most 8, each concept once.
    await send(f.publish({ id: 'p3', assumes: [{ concept: 'fractions', degree: 5 }] }), 400);
    await send(f.publish({ id: 'p3', assumes: Array.from({ length: 9 }, () => ({ concept: 'fractions', degree: 1 })) }), 400);
    await send(f.publish({ id: 'p3', assumes: [{ concept: 'fractions', degree: 1 }, { concept: 'fractions', degree: 2 }] }), 400);
    // Omitted on a republish: the list stays and no new version is made. Another list: a new version. []: cleared.
    await send(f.publish({ id: 'p1' }), 200);
    assert.equal((await send(f.get('/api/pages/p1'), 200)).versions.length, 1);
    await send(f.publish({ id: 'p1', assumes: [{ concept: 'fractions', degree: 4 }] }), 200);
    const second = await send(f.get('/api/pages/p1'), 200);
    assert.deepEqual([second.versions.length, second.versions.find((v: { version: number }) => v.version === 2).assumes], [2, [{ concept: 'fractions', degree: 4 }]]);
    await send(f.publish({ id: 'p1', assumes: [] }), 200);
    const third = await send(f.get('/api/pages/p1'), 200);
    assert.deepEqual([third.versions.length, third.versions.find((v: { version: number }) => v.version === 3).assumes], [3, undefined]);
    // A page with no assumes has none.
    await send(f.publish({ id: 'plain' }), 200);
    assert.equal((await send(f.get('/api/pages/plain'), 200)).versions[0].assumes, undefined);
  } finally { f.close(); }
});

test('#497 phase 3: a native document stores assumes in its revision; unknown concept refused; omitted keeps', async () => {
  const f = fixture();
  try {
    const published = await send(f.document({ action: 'publish', id: 'doc1', title: 'Doc one', project: 'none', document: DOC, assumes: [{ concept: 'ratios', degree: 2 }] }), 200);
    assert.deepEqual((await send(f.document({ action: 'get', id: 'doc1' }), 200)).document.assumes, [{ concept: 'ratios', degree: 2 }]);
    const refused = await send(f.document({ action: 'publish', id: 'doc2', title: 'Doc two', project: 'none', document: DOC, assumes: [{ concept: 'algebra', degree: 2 }] }), 400);
    assert.match(refused.error, /^ASSUMES_CONCEPT_UNKNOWN/);
    // Replacing without assumes keeps the list; with another list it changes.
    const again = await send(f.document({ action: 'publish', id: 'doc1', title: 'Doc one', project: 'none', expectedRevision: published.revision, document: { ...DOC, lead: 'A lead.' } }), 200);
    assert.deepEqual((await send(f.document({ action: 'get', id: 'doc1' }), 200)).document.assumes, [{ concept: 'ratios', degree: 2 }]);
    await send(f.document({ action: 'publish', id: 'doc1', title: 'Doc one', project: 'none', expectedRevision: again.revision, document: { ...DOC, lead: 'A lead.' }, assumes: [] }), 200);
    assert.equal((await send(f.document({ action: 'get', id: 'doc1' }), 200)).document.assumes, undefined);
  } finally { f.close(); }
});

test('#497 phase 3: the owner claim: write, undo by the other, never changes the degree, owner only', async () => {
  const f = fixture();
  try {
    const before = (await send(f.state(['fractions']), 200)).concepts[0];
    assert.deepEqual([before.degree, before.ownerClaim], [0, null]);
    const written = await send(f.claim({ concept: 'fractions', claim: 'knows' }), 200);
    assert.deepEqual([written.claim.concept, written.claim.claim], ['fractions', 'knows']);
    const afterKnows = (await send(f.state(['fractions']), 200)).concepts[0];
    assert.deepEqual([afterKnows.degree, afterKnows.degreeName, afterKnows.ownerClaim.claim, typeof afterKnows.ownerClaim.at], [0, 'Not known', 'knows', 'string'], 'a claim is not evidence');
    await send(f.claim({ concept: 'fractions', claim: 'does-not-know' }), 200);
    assert.equal((await send(f.state(['fractions']), 200)).concepts[0].ownerClaim.claim, 'does-not-know', 'the other button undoes it');
    // A null claim clears it (a second click on the chosen choice).
    await send(f.claim({ concept: 'fractions', claim: null }), 200);
    assert.equal((await send(f.state(['fractions']), 200)).concepts[0].ownerClaim, null);
    await send(f.claim({ concept: 'fractions', claim: 'does-not-know' }), 200);
    // The Board app's read returns it; an observer, a tool token and an unmarked request do not.
    assert.equal((await send(f.get('/api/concepts/degrees?ids=fractions'), 200)).concepts[0].ownerClaim.claim, 'does-not-know');
    for (const [label, headers, query] of [['observer query', BROWSER, '&observer=1'], ['observer cookie', { ...BROWSER, cookie: 'mb_observer=1' }, ''], ['tool token', { ...BROWSER, ...f.tool }, '']] as const)
      assert.equal((await send(f.get(`/api/concepts/degrees?ids=fractions${query}`, headers as Record<string, string>), 200)).concepts[0].ownerClaim, null, label);
    // The write is the owner's only.
    const { 'x-master-board-action': _marker, ...unmarked } = BROWSER;
    await send(f.claim({ concept: 'ratios', claim: 'knows' }, BROWSER, '?observer=1'), 403, 'OBSERVER_READ_ONLY');
    await send(f.claim({ concept: 'ratios', claim: 'knows' }, { ...BROWSER, cookie: 'mb_observer=1' }), 403, 'OBSERVER_READ_ONLY');
    await send(f.claim({ concept: 'ratios', claim: 'knows' }, unmarked), 403, 'INVALID_ORIGIN');
    await send(f.claim({ concept: 'ratios', claim: 'knows' }, { ...BROWSER, origin: 'http://evil.test' }), 403, 'INVALID_ORIGIN');
    assert.equal((await send(f.state(['ratios']), 200)).concepts[0].ownerClaim, null, 'nothing was written');
    // Not a topic, or a wrong claim.
    await send(f.claim({ concept: 'made up', claim: 'knows' }), 400, 'CONCEPT_CLAIM_UNKNOWN');
    await send(f.claim({ concept: 'ratios', claim: 'maybe' }), 400, 'CONCEPT_CLAIM_INVALID');
    // The new route is declared for an observer.
    const observed = await send(f.get('/api/concepts/degrees?ids=fractions&observer=1'), 200);
    assert.equal(observed.concepts[0].known, true);
  } finally { f.close(); }
});

test('#497 phase 3: the state read returns earlier with the page link; the tool words are exact', async () => {
  const f = fixture();
  try {
    await send(f.publish({ id: 'source', topics: ['maths', 'fractions'] }), 200);
    const none = (await send(f.state(['fractions']), 200)).concepts[0];
    assert.deepEqual([none.earlier, none.earlierLink], [false, undefined]);
    // An old record on a page that names the concept (it does not teach it): the flag and the page link.
    f.service.pages.markRead('source', 1); f.service.pageRecords.opened({ key: 'page:source', version: '1' });
    const read = (await send(f.state(['fractions']), 200)).concepts[0];
    assert.deepEqual([read.earlier, read.earlierLink, read.degree], [true, '/artifacts/source', 0], 'the degree stays as computed');
    const description = boardTools().find((tool: { name: string }) => tool.name === 'board_library')!.description as string;
    assert.ok(description.includes('earlier: older answers exist on a page that names this concept but are not linked to it; the degree stays as computed until they are linked.'));
    assert.ok(description.includes('ownerClaim: what he said himself about this concept (knows or does-not-know), with its date. It is a claim, not a proof: it never changes the degree. You may explain faster on "knows" and from the prerequisites on "does-not-know"; say which you did.'));
  } finally { f.close(); }
});

test('#497 phase 3: an observer gets no link to a private page; the owner and a public page keep theirs', async () => {
  const f = fixture();
  try {
    await send(f.publish({ id: 'open-source', topics: ['maths', 'fractions'] }), 200);
    await send(f.publish({ id: "zephyr-source", project: 'career', topics: ['maths', 'ratios'] }), 200);
    for (const id of ['open-source', "zephyr-source"]) { f.service.pages.markRead(id, 1); f.service.pageRecords.opened({ key: `page:${id}`, version: '1' }); }
    const owner = (await send(f.get('/api/concepts/degrees?ids=fractions,ratios'), 200)).concepts;
    assert.deepEqual(owner.map((c: { earlierLink?: string }) => c.earlierLink), ['/artifacts/open-source', "/artifacts/zephyr-source"]);
    const observed = (await send(f.get('/api/concepts/degrees?ids=fractions,ratios&observer=1'), 200)).concepts;
    assert.deepEqual(observed.map((c: { earlierLink?: string }) => c.earlierLink), ['/artifacts/open-source', undefined], 'the private page link is masked');
    assert.equal(observed[1].earlier, true, 'the flag stays');
    // An evidence link to a private page is masked too (kind and date stay).
    new ConceptEvidenceStore(f.service.store.db).write([{ kind: 'mock', at: '2026-11-19T10:00:00.000Z', interview: 'i1', round: 'r', question: 'q1', concept: 'ratios', result: 'pass', help: 'none', graders: ['tutor'], agreed: true, ref: "/artifacts/zephyr-source#q" }], new Set(['ratios']));
    const evidence = (await send(f.get('/api/concepts/degrees?ids=ratios&observer=1'), 200)).concepts[0].evidence;
    assert.deepEqual([evidence.kind, evidence.at, evidence.link], ['mock', '2026-11-19T10:00:00.000Z', null]);
    assert.equal((await send(f.get('/api/concepts/degrees?ids=ratios'), 200)).concepts[0].evidence.link, "/artifacts/zephyr-source#q");
    // One request carries many ids (the cap is 200 for the Board app's route).
    await send(f.get(`/api/concepts/degrees?ids=${Array.from({ length: 30 }, (_, i) => `c${i}`).join(',')}`), 200);
    await send(f.get(`/api/concepts/degrees?ids=${Array.from({ length: 201 }, (_, i) => `c${i}`).join(',')}`), 400, 'CONCEPT_STATE_IDS');
  } finally { f.close(); }
});
