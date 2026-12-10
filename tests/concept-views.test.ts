import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { BoardStore } from '../server/store';
import { BoardService } from '../server/service';
import { createApi } from '../server/app';
import { ConceptViews, NOTHING_TAUGHT, SEEN_CONFLICT, STEP_UNDECLARED, UNMEASURED_PAGE } from '../server/concept-views';
import type { LibraryTree } from '../shared/library';

/*
 * #409 (F2), part C: view events. Synthetic tree, pages and documents only; no real data dir, no native session.
 * What the guard test proves: an agent's tool call, observer mode (cookie or ?observer=1), a request without the
 * browser-only Sec-Fetch headers (curl copying the Board's Origin and action header), a cross-site request and an
 * automated browser (navigator.webdriver) write no view. What it does not cover: a local process that forges the
 * Sec-Fetch-Site and Sec-Fetch-Mode headers too. Such a forged view can only open a practice card earlier (Tutor, #409).
 */
const TREE: LibraryTree = { schema: 'board.library-tree/1', writtenBy: 'tutor', builtAt: '2026-11-18', axes: [{ id: 'evals', label: { en: 'Evals', fr: 'Évaluations' }, competences: ['core:evals'] }], topics: [
  { id: 'rubric', kind: 'topic', title: 'Grille de notation', axis: 'evals', parent: null, homeArtifactId: 'home-rubric', homeKind: 'savoir', aliases: ['grille'], learning: null },
  { id: 'rubric-score', kind: 'topic', title: 'Score d’une grille', axis: 'evals', parent: null, homeArtifactId: 'home-score', homeKind: 'transitional', aliases: [],
    learning: { since: '2026-11-18', goals: ['Turn a rubric into a score.'], prerequisites: ['rubric'] } },
] };
const PAGE = `<!doctype html><html><body><h1>Évaluer un modèle</h1>
<section data-mb-step="grille" data-mb-teaches="grille"><h2>Ce qu’est une grille</h2><p>Une grille liste des critères.</p></section>
<section data-mb-step="score" data-mb-teaches="rubric-score"><h2>Comment une grille devient un score</h2><p>On additionne les points.</p></section>
<section data-mb-step="notes"><p>Sans enseignement.</p></section></body></html>`;
const BROWSER = { origin: 'http://127.0.0.1:47831', 'x-master-board-action': 'local', 'content-type': 'application/json', 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'cors',
  'user-agent': 'Synthetic browser', referer: 'http://127.0.0.1:47831/inbox/x' };

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'concept-views-'));
  const learning = join(root, 'learning');
  mkdirSync(join(learning, 'tutor/library'), { recursive: true });
  const store = new BoardStore(join(root, 'board.sqlite'));
  const runtime = { home: root, dataDir: root, port: 47831, demo: false, config: { sessionRoots: [], personal: { learningRoot: learning, agentsEnabled: false, reader: { enabled: false } } } };
  const service = new BoardService(runtime as never, store);
  const token = randomBytes(32).toString('hex');
  writeFileSync(service.inputCredential.file, JSON.stringify({ url: 'http://127.0.0.1:47831', token }));
  for (const id of ['home-rubric', 'home-score']) {
    const bundle = join(root, id); mkdirSync(bundle);
    writeFileSync(join(bundle, 'document.json'), JSON.stringify({ schema: 'master-board.document/1', lang: 'fr', blocks: [{ id: 'intro', type: 'text', markdown: 'Synthétique.' }] }));
    service.artifacts.register({ schema: 'master-board.artifact/1', id, title: id, kind: 'explanation', summary: 'Synthetic.', document: 'document.json', creator: null, links: [], conceptIds: [], questions: [] } as never, bundle);
  }
  const importTree = (tree: LibraryTree) => {
    const text = JSON.stringify(tree, null, 1) + '\n'; writeFileSync(join(learning, 'tutor/library/tree.json'), text);
    service.library.write({ role: 'tutor', agentName: 'Tutor', provider: 'claude', nativeSessionId: '10000000-0000-4000-8000-000000000001' }, { command: 'import-tree', requestId: randomUUID(),
      expectedRevision: service.library.tree().revision, reason: 'Import the synthetic tree.', sha256: createHash('sha256').update(text).digest('hex') });
  };
  importTree(TREE);
  const app = createApi(service);
  const tool = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
  const agent = randomUUID();
  const publish = (input: Record<string, unknown>) => app.request('http://127.0.0.1:47831/artifact-api/publish', { method: 'POST', headers: tool,
    body: JSON.stringify({ source: { provider: 'claude', sessionId: agent, path: null }, input: { title: input.id, project: 'none', origin: 'work', reason: 'course', purpose: 'consolidate', topics: ['evals'], ...input } }) });
  const document = (input: Record<string, unknown>) => app.request('http://127.0.0.1:47831/artifact-api/document', { method: 'POST', headers: tool,
    body: JSON.stringify({ source: { provider: 'claude', sessionId: agent }, input }) });
  const seen = (body: Record<string, unknown>, headers: Record<string, string> = BROWSER, query = '') => app.request(`http://127.0.0.1:47831/api/concepts/seen${query}`, { method: 'POST', headers,
    body: JSON.stringify({ eventId: randomUUID(), webdriver: false, ...body }) });
  const credits = async (id: string, revision: string) => Object.keys((await (await app.request(`http://127.0.0.1:47831/api/concepts/document-credits?id=${id}&revision=${revision}`)).json()).credits);
  return { service, publish, document, seen, credits, importTree, close: () => { service.inputDelivery.stop(); store.close(); rmSync(root, { recursive: true, force: true }); } };
}
const send = async (response: Response | Promise<Response>, status: number, code?: string) => {
  const r = await response, text = await r.text();
  assert.equal(r.status, status, text);
  if (code) assert.equal(JSON.parse(text).code, code, text);
  return JSON.parse(text);
};
/** The value the hint gives for one field: its « Example: <field>: <json> » line. */
const exampleFor = (error: string, field: string) => {
  const line = error.split('\n').find(l => l.startsWith(`Example: ${field}: `));
  assert.ok(line, `the hint shows a corrected ${field}: ${error}`);
  return JSON.parse(line.slice(`Example: ${field}: `.length));
};

test('#409 C: only the owner\'s Board app in a browser writes a view event', async () => {
  const f = fixture();
  try {
    await send(f.publish({ id: 'eval-page', html: PAGE }), 200);
    const step = { store: 'page', id: 'eval-page', version: 1, step: 'score' };
    const { origin: _o, 'x-master-board-action': _a, ...noBoard } = BROWSER;
    const { 'sec-fetch-site': _s, 'sec-fetch-mode': _m, ...curl } = BROWSER;
    const cases: [string, Response | Promise<Response>, number, string][] = [
      ['an agent tool call (Bearer token, no Origin)', f.seen(step, { authorization: 'Bearer ' + 'a'.repeat(64), 'content-type': 'application/json' }), 403, 'INVALID_ORIGIN'],
      ['no Board Origin or action header', f.seen(step, noBoard), 403, 'INVALID_ORIGIN'],
      ['observer cookie', f.seen(step, { ...BROWSER, cookie: 'mb_observer=1' }), 403, 'OBSERVER_READ_ONLY'],
      ['?observer=1', f.seen(step, BROWSER, '?observer=1'), 403, 'OBSERVER_READ_ONLY'],
      ['curl with the Board Origin and action header, no Sec-Fetch headers', f.seen(step, curl), 403, 'INVALID_ORIGIN'],
      ['Sec-Fetch-Mode no-cors', f.seen(step, { ...BROWSER, 'sec-fetch-mode': 'no-cors' }), 403, 'INVALID_ORIGIN'],
      ['cross-site', f.seen(step, { ...BROWSER, 'sec-fetch-site': 'cross-site' }), 403, 'INVALID_ORIGIN'],
      ['an automated browser', f.seen({ ...step, webdriver: true }), 403, 'CONCEPT_SEEN_AUTOMATED'],
      ['no webdriver flag', f.seen({ ...step, webdriver: undefined }), 403, 'CONCEPT_SEEN_AUTOMATED'],
    ];
    for (const [label, response, status, code] of cases) {
      const r = await response; const text = await r.text();
      assert.equal(r.status, status, `${label}: ${text}`);
      assert.equal(JSON.parse(text).code, code, label);
      assert.equal(f.service.conceptViews.seenAt('rubric-score'), null, `${label}: nothing seen`);
    }
    const ok = await send(f.seen(step), 200);
    assert.equal(ok.recorded, true);
    assert.ok(f.service.conceptViews.seenAt('rubric-score'));
    assert.equal(f.service.conceptViews.seenAt('rubric'), null, 'reaching one region sees only its own concept');
    // Privacy: the log keeps what the read model needs, and no User-Agent or referrer path.
    const columns = (f.service.store.db.prepare('PRAGMA table_info(concept_view_events)').all() as { name: string }[]).map(column => column.name);
    assert.deepEqual(columns, ['event_id', 'at', 'body', 'store', 'target_id', 'version', 'step', 'credited', 'outcome'], 'the stored columns');
    const stored = JSON.stringify(f.service.store.db.prepare('SELECT * FROM concept_view_events').all());
    assert.ok(!stored.includes('Synthetic browser') && !stored.includes('/inbox/x'), `no User-Agent, no referrer path: ${stored}`);
  } finally { f.close(); }
});

test('#409 C: a view credits only what the stored version declares; each hint, followed, is accepted', async () => {
  const f = fixture();
  try {
    await send(f.publish({ id: 'eval-page', html: PAGE }), 200);
    // A region with no teaches: refused, and the hint names a declared one.
    const undeclared = await send(f.seen({ store: 'page', id: 'eval-page', version: 1, step: 'notes' }), 400, STEP_UNDECLARED);
    assert.match(undeclared.error, /^CONCEPT_STEP_UNDECLARED: step:/);
    const followed = await send(f.seen({ store: 'page', id: 'eval-page', version: 1, step: exampleFor(undeclared.error, 'step') }), 200);
    assert.deepEqual(Object.keys(followed.credited), ['grille']);
    assert.equal(followed.credited.grille.topic, 'rubric', 'the alias credits the topic it named at publish');
    // The whole page teaches nothing as a whole: refused, and the hint names a region.
    const whole = await send(f.seen({ store: 'page', id: 'eval-page', version: 1 }), 400, NOTHING_TAUGHT);
    await send(f.seen({ store: 'page', id: 'eval-page', version: 1, step: exampleFor(whole.error, 'step') }), 200);
    // A page that teaches as a whole: its open credits that list only, not its regions.
    await send(f.publish({ id: 'billet', html: '<!doctype html><section data-mb-step="a" data-mb-teaches="rubric-score"><p>Score.</p></section>', teaches: ['rubric'] }), 200);
    assert.deepEqual(Object.keys((await send(f.seen({ store: 'page', id: 'billet', version: 1 }), 200)).credited), ['rubric']);
    await send(f.seen({ store: 'page', id: 'billet', version: 9 }), 404, 'CONCEPT_SEEN_TARGET');

    // A document: a section credits its heading; opening the whole document credits its tree home only, never its headings.
    const doc = { schema: 'master-board.document/1', lang: 'fr', blocks: [{ type: 'heading', id: 'score', level: 2, text: 'Score', teaches: ['rubric-score'] }, { type: 'text', id: 't', markdown: 'Texte.' },
      { type: 'heading', id: 'plain', level: 2, text: 'Sans enseignement' }, { type: 'text', id: 'u', markdown: 'Texte.' }] };
    const plainDoc = await send(f.document({ action: 'publish', id: 'notes-doc', title: 'Notes', project: 'none', document: doc }), 200);
    const notHome = await send(f.seen({ store: 'document', id: 'notes-doc', revision: plainDoc.revision }), 400, NOTHING_TAUGHT);
    assert.deepEqual(Object.keys((await send(f.seen({ store: 'document', id: 'notes-doc', revision: plainDoc.revision, section: exampleFor(notHome.error, 'section') }), 200)).credited), ['rubric-score']);
    const badSection = await send(f.seen({ store: 'document', id: 'notes-doc', revision: plainDoc.revision, section: 'plain' }), 400, STEP_UNDECLARED);
    await send(f.seen({ store: 'document', id: 'notes-doc', revision: plainDoc.revision, section: exampleFor(badSection.error, 'section') }), 200);
    // The tree home of `rubric` is the document `home-rubric`: opening it credits `rubric`, and no heading.
    const home = f.service.artifacts.revision('home-rubric').revision;
    assert.deepEqual((await send(f.seen({ store: 'document', id: 'home-rubric', revision: home }), 200)).credited, { rubric: { topic: 'rubric', tree: f.service.library.tree().revision } });
  } finally { f.close(); }
});

test('#409 C: the same event sent again keeps its first result; a later event is a new one', async () => {
  const f = fixture();
  try {
    await send(f.publish({ id: 'eval-page', html: PAGE }), 200);
    const eventId = randomUUID(), body = { eventId, store: 'page', id: 'eval-page', version: 1, step: 'grille' };
    const first = await send(f.seen(body), 200);
    // The alias moves to another topic: the same event returns its first result; nothing new is written.
    f.importTree({ ...TREE, topics: TREE.topics.map(t => t.id === 'rubric' ? { ...t, aliases: [] } : t.id === 'rubric-score' ? { ...t, aliases: ['grille'] } : t) });
    const again = await send(f.seen(body), 200);
    assert.equal(again.recorded, false);
    assert.deepEqual([again.at, again.credited], [first.at, first.credited]);
    assert.equal((f.service.store.db.prepare('SELECT count(*) AS n FROM concept_view_events').get() as { n: number }).n, 1);
    await send(f.seen({ ...body, step: 'score' }), 409, SEEN_CONFLICT);
    // A later event on the same version (more than a minute later) credits what that version recorded at publish: still `rubric`.
    f.service.store.db.prepare("UPDATE concept_view_events SET at='2026-01-01T00:00:00.000Z'").run();
    const later = await send(f.seen({ store: 'page', id: 'eval-page', version: 1, step: 'grille' }), 200);
    assert.deepEqual([later.recorded, later.credited.grille.topic], [true, 'rubric']);
  } finally { f.close(); }
});

/** The page script in a VM, with fake browser functions that look native (a Proxy prints « [native code] ») and a fake clock. */
async function regionsScript(options: { replace?: string; regions?: number; hitCost?: number } = {}) {
  const { runInNewContext } = await import('node:vm');
  const { PAGE_REGIONS } = await import('../server/page-regions-script');
  const script = PAGE_REGIONS.replace(/^<script>/, '').replace(/<\/script>$/, '');
  const native = <T extends object>(f: T): T => new Proxy(f, {});
  const clock = { t: 1000 };
  type Fake = { id: string; nodeType?: number; rect: { top: number; left: number; width: number; height: number }; step: string | null; visible?: boolean; closed?: boolean; isConnected: boolean; children: Fake[] };
  function Node() { /* a node */ }
  Node.prototype.contains = native(function (this: Fake, other: Fake) { return this === other || this.children.includes(other); });
  function Element() { /* an element */ }
  Object.setPrototypeOf(Element.prototype, Node.prototype);
  Element.prototype.getBoundingClientRect = native(function (this: Fake) { const r = this.rect; return { ...r, bottom: r.top + r.height, right: r.left + r.width }; });
  Element.prototype.getAttribute = native(function (this: Fake) { return this.step; });
  Element.prototype.checkVisibility = native(function (this: Fake) { return this.visible !== false; });
  Element.prototype.closest = native(function (this: Fake, selector: string) { return selector === '[data-mb-step]' ? (this.step ? this : null) : this.closed ? {} : null; });
  const make = (id: string, rect: Fake['rect'], step: string | null, extra: Partial<Fake> = {}): Fake => Object.assign(Object.create(Element.prototype), { id, rect, step, nodeType: 1, isConnected: true, children: [] }, extra);
  const regions = options.regions
    ? Array.from({ length: options.regions }, (_, i) => make(`g${i + 1}`, { top: Math.floor(i / 8) * 70, left: (i % 8) * 70, width: 60, height: 60 }, `g${i + 1}`))
    : [make('A', { top: 100, left: 0, width: 400, height: 100 }, 'seen'), make('B', { top: 250, left: 0, width: 400, height: 100 }, 'covered'),
      make('C', { top: 400, left: 0, width: 400, height: 100 }, 'transparent', { visible: false }), make('D', { top: 550, left: 0, width: 400, height: 100 }, 'collapsed'),
      make('E', { top: 700, left: 0, width: 400, height: 100 }, 'panel', { closed: true }), make('F', { top: 850, left: 0, width: 400, height: 40 }, 'undeclared')];
  const overlay = make('overlay', { top: 250, left: 0, width: 400, height: 100 }, null);
  function Document() { /* a document */ }
  Document.prototype.querySelectorAll = native(() => regions);
  const selection: { anchorNode: Fake | null } = { anchorNode: null };
  Document.prototype.getSelection = native(() => selection);
  // The browser's hit-test: B is under an overlay; anything else is found where it lies. Each call costs `hitCost` ms.
  Document.prototype.elementFromPoint = native((x: number, y: number) => {
    clock.t += options.hitCost ?? 0;
    if (!options.regions && y >= 250 && y < 350) return overlay;
    return regions.find(e => x >= e.rect.left && x < e.rect.left + e.rect.width && y >= e.rect.top && y < e.rect.top + e.rect.height) ?? null;
  });
  function EventTarget() { /* events */ }
  const handlers = new Map<string, ((event: any) => void)[]>();
  EventTarget.prototype.addEventListener = native((type: string, handler: (event: any) => void) => handlers.set(type, [...handlers.get(type) ?? [], handler]));
  let observed: Fake[] = [], report: (entries: any[]) => void = () => {}, tick: () => void = () => {}, running = 0;
  const IntersectionObserver = native(function (this: any, callback: (entries: any[]) => void) { report = callback; this.observe = (el: Fake) => observed.push(el); } as any);
  const performance = { now: () => clock.t };
  const window: any = { IntersectionObserver, performance, setInterval: native((fn: () => void) => { tick = fn; running += 1; return running; }), clearInterval: native(() => { running = 0; tick = () => {}; }) };
  if (options.replace === 'IntersectionObserver') window.IntersectionObserver = function () { /* replaced by a page */ };
  if (options.replace === 'elementFromPoint') Document.prototype.elementFromPoint = () => null;
  const document = Object.assign(Object.create(Document.prototype), { documentElement: { clientWidth: 838, clientHeight: 900 }, visibilityState: 'visible' });
  const parent = {};
  const sandbox = { Element, Document, EventTarget, Node, document, parent, window, Map, Set, performance };
  runInNewContext(script, sandbox);
  /** Code a page script runs after the injected script, in the same realm. */
  const page = (code: string) => runInNewContext(code, sandbox);
  const sent: any[] = [], port: any = { postMessage: (message: unknown) => sent.push(JSON.parse(JSON.stringify(message))) };
  let stopped = 0;
  const open = (source: unknown, steps = regions.filter(r => r.step !== 'undeclared').map(r => r.step!)) =>
    handlers.get('message')![0]({ source, data: { type: 'master-board:regions-port', steps }, ports: [port], stopImmediatePropagation: () => { stopped += 1; } });
  // What the frame's IntersectionObserver says: D is collapsed (no intersection); the others intersect.
  const intersect = () => report(observed.map(target => ({ target, isIntersecting: target.id !== 'D', intersectionRect: target.id === 'D' ? { width: 0, height: 0 } : { width: target.rect.width, height: target.rect.height } })));
  const fire = (type: string) => (handlers.get(type) ?? []).forEach(handler => handler({}));
  /** One tick of the script's timer, `ms` after the last one. */
  const step = (ms = 400) => { clock.t += ms; tick(); };
  const lastRegions = () => Object.fromEntries((sent.at(-1)?.regions ?? []).map((r: any) => [r.step, r]));
  // Every region leaves the frame's viewport (hidden, or pushed off by a late image).
  const leave = () => report(observed.map(target => ({ target, isIntersecting: false, intersectionRect: { width: 0, height: 0 } })));
  /** He touches a region: pointerdown, focusin, click or pointerover on it, or a selection inside it. */
  const touch = (type: string, target: Fake, isTrusted = true) => { if (type === 'selectionchange') selection.anchorNode = target; (handlers.get(type) ?? []).forEach(handler => handler({ target, isTrusted })); };
  return { open, port, sent, observed, intersect, leave, touch, step, fire, regions, lastRegions, stopped: () => stopped, parent, running: () => running, document, handlers, make, clock, page };
}

test('#409 C: an unmeasured region is stored apart: it credits nothing, and the read model names its page and region', async () => {
  const f = fixture();
  try {
    await send(f.publish({ id: 'eval-page', html: PAGE }), 200);
    const views = f.service.conceptViews;
    assert.deepEqual(views.readState('rubric'), { state: 'never' });
    // Unmeasured needs a region: refused, and the hint, followed, is accepted.
    const noStep = await send(f.seen({ store: 'page', id: 'eval-page', version: 1, outcome: 'unmeasured' }), 400, UNMEASURED_PAGE);
    const event = await send(f.seen({ store: 'page', id: 'eval-page', version: 1, outcome: 'unmeasured', step: exampleFor(noStep.error, 'step') }), 200);
    assert.deepEqual([event.outcome, event.credited, event.unmeasured.grille.topic], ['unmeasured', {}, 'rubric']);
    assert.equal(views.seenAt('rubric'), null, 'unmeasured is not seen');
    assert.deepEqual(views.readState('rubric'), { state: 'unmeasured', at: event.at, store: 'page', id: 'eval-page', step: 'grille' }, 'neither seen nor never: the page and region are named');
    assert.equal(views.events().at(-1)!.outcome, 'unmeasured', 'the stored event keeps its state');
    // A view later: seen wins.
    const seen = await send(f.seen({ store: 'page', id: 'eval-page', version: 1, step: 'grille' }), 200);
    assert.deepEqual(views.readState('rubric'), { state: 'seen', at: seen.at, store: 'page', id: 'eval-page', step: 'grille' });
    // A document section is measured by the Board itself: it has no unmeasured state.
    const doc = await send(f.document({ action: 'publish', id: 'notes-doc', title: 'Notes', project: 'none', document: { schema: 'master-board.document/1', lang: 'fr',
      blocks: [{ type: 'heading', id: 'score', level: 2, text: 'Score', teaches: ['rubric-score'] }, { type: 'text', id: 't', markdown: 'Texte.' }] } }), 200);
    await send(f.seen({ store: 'document', id: 'notes-doc', revision: doc.revision, section: 'score', outcome: 'unmeasured' }), 400);
  } finally { f.close(); }
});

test('#409 C: events stored before the unmeasured state read as seen', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE concept_view_events(event_id TEXT PRIMARY KEY, at TEXT NOT NULL, body TEXT NOT NULL, store TEXT NOT NULL, target_id TEXT NOT NULL,
    version TEXT NOT NULL, step TEXT, credited TEXT NOT NULL, user_agent TEXT, route TEXT)`);
  db.prepare('INSERT INTO concept_view_events VALUES(?,?,?,?,?,?,?,?,?,?)').run('e1', '2026-11-18T00:00:00.000Z', '{}', 'page', 'p', '1', 'grille', JSON.stringify({ grille: { topic: 'rubric', tree: null } }), null, null);
  const views = new ConceptViews(db, { page: () => null, document: () => null, currentRevision: () => null, wikiHomes: () => ({ revision: null, homes: [] }) });
  assert.deepEqual(views.events().map(event => [event.outcome, Object.keys(event.credited)]), [['seen', ['grille']]]);
});

test('#409 C: a database written before the read index keeps its readings: the index is rebuilt, and seen wins over unmeasured', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const root = mkdtempSync(join(tmpdir(), 'concept-views-old-')), file = join(root, 'board.sqlite');
  try {
    // The first schema of part C (e3d596a9): the log only, no credits table, no outcome column. Three readings.
    const old = new DatabaseSync(file);
    old.exec(`CREATE TABLE concept_view_events(event_id TEXT PRIMARY KEY, at TEXT NOT NULL, body TEXT NOT NULL, store TEXT NOT NULL, target_id TEXT NOT NULL,
      version TEXT NOT NULL, step TEXT, credited TEXT NOT NULL, user_agent TEXT, route TEXT)`);
    const insert = old.prepare('INSERT INTO concept_view_events VALUES(?,?,?,?,?,?,?,?,?,?)');
    insert.run('e1', '2026-11-17T08:00:00.000Z', '{}', 'page', 'eval-page', '1', 'grille', JSON.stringify({ grille: { topic: 'rubric', tree: null } }), null, null);
    insert.run('e2', '2026-11-17T09:00:00.000Z', '{}', 'page', 'eval-page', '1', 'score', JSON.stringify({ 'rubric-score': { topic: 'rubric-score', tree: null } }), null, null);
    insert.run('e3', '2026-11-17T10:00:00.000Z', '{}', 'document', 'home-rubric', 'r1', null, JSON.stringify({ rubric: { topic: 'rubric', tree: null }, ghost: { topic: null, tree: null } }), null, null);
    old.close();
    const PAGE_V1 = { teaches: { page: [], steps: { grille: ['grille'] } }, teachesTopics: { grille: { topic: 'rubric', tree: null } } };
    const sources = { page: (id: string, version: number) => (id === 'eval-page' && version === 1 ? PAGE_V1 : null) as never, document: () => null,
      currentRevision: () => null, wikiHomes: () => ({ revision: null, homes: [] }) };
    const db = new DatabaseSync(file), views = new ConceptViews(db, sources, () => '2026-11-18T12:00:00.000Z');
    assert.deepEqual(views.readState('rubric'), { state: 'seen', at: '2026-11-17T10:00:00.000Z', store: 'document', id: 'home-rubric', step: null }, 'the last of the old readings');
    assert.equal(views.seenAt('rubric-score'), '2026-11-17T09:00:00.000Z');
    // A later region the Board could not measure: the old reading still wins.
    views.record({ eventId: randomUUID(), store: 'page', id: 'eval-page', version: 1, step: 'grille', outcome: 'unmeasured' });
    assert.equal(views.readState('rubric').state, 'seen', 'seen wins over a later unmeasured');
    db.close();
    // Opened again: nothing is rebuilt twice, nothing is lost.
    const again = new DatabaseSync(file), reopened = new ConceptViews(again, sources);
    assert.equal(reopened.readState('rubric').state, 'seen');
    assert.equal((again.prepare('SELECT count(*) AS n FROM concept_view_credits').get() as { n: number }).n, 3);
    assert.equal((again.prepare('SELECT count(*) AS n FROM concept_view_unmeasured').get() as { n: number }).n, 1);
    again.close();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('#409 C: a database migrated through d9672c9 (tables created, never filled) gets its index rebuilt; the old reading stays seen', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const root = mkdtempSync(join(tmpdir(), 'concept-views-path-')), file = join(root, 'board.sqlite');
  try {
    // e3d596a9: the log only, with a User-Agent and a referrer path. One reading of `rubric`.
    const old = new DatabaseSync(file);
    old.exec(`CREATE TABLE concept_view_events(event_id TEXT PRIMARY KEY, at TEXT NOT NULL, body TEXT NOT NULL, store TEXT NOT NULL, target_id TEXT NOT NULL,
      version TEXT NOT NULL, step TEXT, credited TEXT NOT NULL, user_agent TEXT, route TEXT)`);
    old.prepare('INSERT INTO concept_view_events VALUES(?,?,?,?,?,?,?,?,?,?)').run('e1', '2026-11-17T08:00:00.000Z', '{}', 'page', 'eval-page', '1', 'grille',
      JSON.stringify({ grille: { topic: 'rubric', tree: null } }), 'Synthetic browser', '/inbox/x');
    // d9672c9 opens it: its migration creates both index tables and the outcome column, and fills nothing.
    old.exec(`CREATE TABLE IF NOT EXISTS concept_view_credits(event_id TEXT NOT NULL, topic TEXT NOT NULL, at TEXT NOT NULL, PRIMARY KEY(event_id, topic));
      CREATE INDEX IF NOT EXISTS concept_view_credits_topic ON concept_view_credits(topic, at);
      CREATE TABLE IF NOT EXISTS concept_document_homes(document_id TEXT NOT NULL, revision TEXT NOT NULL, topics TEXT NOT NULL, PRIMARY KEY(document_id, revision));
      CREATE TABLE IF NOT EXISTS concept_view_unmeasured(event_id TEXT NOT NULL, topic TEXT NOT NULL, at TEXT NOT NULL, PRIMARY KEY(event_id, topic));
      CREATE INDEX IF NOT EXISTS concept_view_unmeasured_topic ON concept_view_unmeasured(topic, at);
      ALTER TABLE concept_view_events ADD COLUMN outcome TEXT NOT NULL DEFAULT 'seen';`);
    old.close();
    const PAGE_V1 = { teaches: { page: [], steps: { grille: ['grille'] } }, teachesTopics: { grille: { topic: 'rubric', tree: null } } };
    const sources = { page: (id: string, version: number) => (id === 'eval-page' && version === 1 ? PAGE_V1 : null) as never, document: () => null,
      currentRevision: () => null, wikiHomes: () => ({ revision: null, homes: [] }) };
    const db = new DatabaseSync(file), views = new ConceptViews(db, sources, () => '2026-11-18T12:00:00.000Z');
    assert.deepEqual(views.readState('rubric'), { state: 'seen', at: '2026-11-17T08:00:00.000Z', store: 'page', id: 'eval-page', step: 'grille' }, 'the old reading, through d9672c9');
    views.record({ eventId: randomUUID(), store: 'page', id: 'eval-page', version: 1, step: 'grille', outcome: 'unmeasured' });
    const columns = (db.prepare('PRAGMA table_info(concept_view_events)').all() as { name: string }[]).map(column => column.name);
    assert.ok(!columns.includes('user_agent') && !columns.includes('route'), `the User-Agent and the referrer path are dropped: ${columns.join(', ')}`);
    db.close();
    const again = new DatabaseSync(file);
    assert.equal(new ConceptViews(again, sources).readState('rubric').state, 'seen', 'seen after reopening, and after a later unmeasured');
    again.close();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('#409 C: two Board frames on the same page write one credit per page version, region and outcome per minute', async () => {
  const f = fixture();
  try {
    await send(f.publish({ id: 'eval-page', html: PAGE }), 200);
    const region = { store: 'page', id: 'eval-page', version: 1, step: 'grille' };
    // The reader and the Inbox pane show the same page: each frame sends its own event.
    const first = await send(f.seen(region), 200), second = await send(f.seen(region), 200);
    assert.deepEqual([first.recorded, second.recorded, second.eventId], [true, false, first.eventId], 'the second frame gets the first event back');
    const count = () => (f.service.store.db.prepare('SELECT count(*) AS n FROM concept_view_events').get() as { n: number }).n;
    assert.equal(count(), 1, 'one credit');
    // Another region, or another outcome, is another event.
    assert.equal((await send(f.seen({ ...region, step: 'score' }), 200)).recorded, true);
    assert.equal((await send(f.seen({ ...region, outcome: 'unmeasured' }), 200)).recorded, true);
    assert.equal(count(), 3);
  } finally { f.close(); }
  // A minute later, the same region is a new event.
  const { DatabaseSync } = await import('node:sqlite');
  let clock = Date.parse('2026-11-18T12:00:00.000Z');
  const PAGE_V1 = { teaches: { page: [], steps: { grille: ['grille'] } }, teachesTopics: { grille: { topic: 'rubric', tree: null } } };
  const views = new ConceptViews(new DatabaseSync(':memory:'), { page: () => PAGE_V1 as never, document: () => null, currentRevision: () => null, wikiHomes: () => ({ revision: null, homes: [] }) },
    () => new Date(clock).toISOString());
  const at = (seconds: number) => { clock = Date.parse('2026-11-18T12:00:00.000Z') + seconds * 1000; return views.record({ eventId: randomUUID(), store: 'page', id: 'p', version: 1, step: 'grille' }).recorded; };
  assert.deepEqual([at(0), at(30), at(59.9), at(61)], [true, false, false, true]);
});

test('#409 C: the injected script lets the browser answer: IntersectionObserver for candidates, a hit-test for what is seen', async () => {
  const s = await regionsScript();
  s.open({});
  assert.equal(s.observed.length, 0, 'a port from anything but the Board is ignored');
  s.open(s.parent);
  assert.deepEqual(s.observed.map(el => (el as any).id), ['A', 'B', 'C', 'D', 'E'], 'only the declared regions are observed; "undeclared" never');
  s.intersect();
  assert.equal(s.running(), 0, 'no timer until the Board says what it shows');
  s.port.onmessage({ data: { type: 'view', top: 0, bottom: 900, left: 0, right: 838 } });
  const shares = Object.fromEntries(Object.entries(s.lastRegions()).map(([step, r]: [string, any]) => [step, r.share]));
  assert.deepEqual(shares, { seen: 1, covered: 0, transparent: 0, panel: 0 },
    'seen where the browser finds it; under an overlay, transparent (checkVisibility) or a closed <details>: 0; collapsed: never a candidate');
  assert.equal(s.stopped(), 2, 'no page listener ever sees a port message');
  for (const listener of ['scroll', 'resize', 'toggle', 'transitionend', 'pagehide', 'pageshow', 'visibilitychange', 'freeze']) assert.ok(s.handlers.has(listener), `it listens to ${listener}`);
  // The view moves: a candidate outside what the Board shows is not reported.
  s.port.onmessage({ data: { type: 'view', top: 0, bottom: 210, left: 0, right: 838 } });
  s.step();
  assert.deepEqual(Object.keys(s.lastRegions()), ['seen']);
  // The frame is hidden (empty view): the timer stops.
  s.port.onmessage({ data: { type: 'view', top: 0, bottom: 0, left: 0, right: 0 } });
  assert.equal(s.running(), 0, 'the timer stops while the frame is not shown');
});

test('#409 C: only positive observations in a row count: a negative measure, a gap, a page hidden or restored start the run again', async () => {
  const s = await regionsScript();
  s.open(s.parent); s.intersect();
  s.port.onmessage({ data: { type: 'view', top: 0, bottom: 210, left: 0, right: 838 } });
  for (let i = 0; i < 7; i++) s.step();
  assert.equal(s.lastRegions().seen.reached, false, 'seen in a row for 2.8 s: not yet');
  const before = s.sent.length;
  s.step();
  assert.equal(s.lastRegions().seen.reached, true, 'then 3 s: the Board may credit it');
  assert.equal(s.sent.length, before + 1, 'one report when it is reached');
  for (let i = 0; i < 3; i++) s.step();
  assert.equal(s.sent.length, before + 1, 'a still region sends no report per tick');
  // A gap longer than 1.2 s between two measures: « not seen », the run starts again.
  s.step(1300);
  assert.equal(s.lastRegions().seen.reached, false, 'a gap starts the run again');
  s.step();
  assert.equal(s.lastRegions().seen.reached, false, 'and the next measure, 0.4 s later, does not join the run before the gap');
  // A negative measure ends it: 2.8 s seen, one measure not seen, then seen again: the run starts from there.
  for (let i = 0; i < 7; i++) s.step();
  (s.regions[0] as any).visible = false; s.step();
  assert.equal(s.lastRegions().seen.share, 0);
  (s.regions[0] as any).visible = true; s.step();
  assert.equal(s.lastRegions().seen.reached, false, 'a negative measure ends the run');
  // The page is hidden, then shown again from the back/forward cache: every observation is forgotten.
  for (let i = 0; i < 9; i++) s.step();
  assert.equal(s.lastRegions().seen.reached, true);
  s.fire('pagehide'); s.fire('pageshow');
  s.step();
  assert.equal(s.lastRegions().seen.reached, false, 'after pagehide and pageshow, the run starts again');
  // The only region leaves the view: one last, empty report, then no timer.
  const count = s.sent.length;
  s.leave();
  assert.equal(s.sent.length, count + 1); assert.deepEqual(s.lastRegions(), {}, 'nothing is left in view'); assert.equal(s.running(), 0);
});

test('#409 C: a tick keeps its time budget; the region he touched and the nearest the centre come first; the others, measured too rarely, are unmeasured', async () => {
  // Cheap hit-tests: the grid of 56 is measured in one tick, every region.
  const fast = await regionsScript({ regions: 56 });
  fast.open(fast.parent);
  fast.intersect();
  fast.port.onmessage({ data: { type: 'view', top: 0, bottom: 900, left: 0, right: 838 } });
  assert.equal(Object.keys(fast.lastRegions()).length, 56, 'every candidate is measured');
  assert.equal(fast.lastRegions().g56.share, 1, 'the 56th region too');
  assert.ok(Object.values(fast.lastRegions()).every((r: any) => r.unmeasured === false && r.every <= 1200), 'cheap measures: every region within 1.2 s');
  // Costly hit-tests (0.5 ms each, 4.5 ms per region): one region per tick fits. It is the one nearest the centre of what
  // the Board shows, measured every tick; the others are never measured often enough: `unmeasured`, never a guessed view.
  const slow = await regionsScript({ regions: 56, hitCost: 0.5 });
  slow.open(slow.parent); slow.intersect();
  slow.port.onmessage({ data: { type: 'view', top: 0, bottom: 900, left: 0, right: 838 } });
  for (let i = 0; i < 12; i++) slow.step();
  const worst = Math.max(...slow.sent.map(report => report.ms));
  assert.ok(worst <= 4.5 + 0.001, `one tick stays within the budget plus one region: ${worst} ms`);
  const states = (regions: Record<string, any>) => Object.values(regions).map((r: any) => `${r.step}:${r.reached ? 'reached' : r.unmeasured ? 'unmeasured' : 'measuring'}`);
  // The centre of what is shown is (419, 450): g55 (left 420, top 420) is the nearest.
  assert.deepEqual(states(slow.lastRegions()).filter(state => !state.endsWith(':unmeasured')), ['g55:reached'], 'the region nearest the centre counts after 3 s');
  assert.equal(Object.keys(slow.lastRegions()).length, 56, 'every region in view is in the report, measured or not');
  assert.ok(slow.sent.at(-1).slowest > 1200, `the slowest interval is a measured fact: ${slow.sent.at(-1).slowest} ms`);
  // He clicks g1: from the next tick it comes first, every tick, and counts 3 s later; g55 is now measured too rarely.
  slow.touch('pointerdown', slow.regions[0]);
  for (let i = 0; i < 7; i++) slow.step();
  assert.equal(slow.lastRegions().g1.reached, false, '2.8 s after the click: not yet');
  for (let i = 0; i < 2; i++) slow.step();
  assert.equal(slow.lastRegions().g1.reached, true, 'then the region he clicked counts');
  assert.ok(slow.lastRegions().g1.every < 450, `measured every tick: every ${slow.lastRegions().g1.every} ms`);
  assert.equal(slow.lastRegions().g55.unmeasured, true, 'the others: unmeasured');
  // A selection inside a region, focus or the pointer over it moves the priority the same way.
  for (const [type, target] of [['selectionchange', 9], ['focusin', 20], ['pointerover', 30]] as const) {
    slow.touch(type, slow.regions[target]);
    for (let i = 0; i < 9; i++) slow.step();
    assert.equal(slow.lastRegions()[`g${target + 1}`].reached, true, `${type}: the region counts`);
  }
  // No teaching region declared: no observer, no timer, no report.
  const empty = await regionsScript();
  empty.open(empty.parent, []);
  assert.deepEqual([empty.observed.length, empty.running(), empty.sent.length], [0, 0, 0], 'a page with no teaching region runs nothing');
});

test('#409 C: a touch keeps the priority for a bounded time; he leaves A and reads B at the centre without clicking: B counts', async () => {
  // Six teaching regions in one row; a measure costs 4.5 ms, so one region fits in each tick. B (g4) is at the centre.
  const s = await regionsScript({ regions: 6, hitCost: 0.5 });
  const A = s.regions[0], B = 'g4', page = s.make('page', { top: 0, left: 0, width: 838, height: 900 }, null);
  const pointer = (type: string, target: unknown, extra: Record<string, unknown> = {}) => (s.handlers.get(type) ?? []).forEach(handler => handler({ target, isTrusted: true, ...extra }));
  const run = (ticks: number) => { for (let i = 0; i < ticks; i++) s.step(); };
  s.open(s.parent); s.intersect();
  s.port.onmessage({ data: { type: 'view', top: 0, bottom: 60, left: 0, right: 480 } });
  // The pointer over A, moving: A comes first and counts; B, at the centre, is measured too rarely.
  pointer('pointerover', A);
  for (let i = 0; i < 10; i++) { pointer('pointermove', A); s.step(); }
  assert.deepEqual([s.lastRegions().g1.reached, s.lastRegions()[B].unmeasured], [true, true], 'the region under a moving pointer first');
  // He moves the pointer off A (onto the page around the regions) and reads B: B counts, with no click.
  pointer('pointerover', page);
  run(10);
  assert.equal(s.lastRegions()[B].reached, true, 'he left A: the region at the centre counts');
  assert.equal(s.lastRegions().g1.unmeasured, true);
  // The pointer leaves the frame from A: the same.
  pointer('pointerover', A); pointer('pointerout', A, { relatedTarget: null });
  run(10);
  assert.equal(s.lastRegions()[B].reached, true, 'the pointer left the frame: the centre counts');
  // The pointer rests over A and does not move while he reads B: A keeps the priority a few seconds only.
  pointer('pointerover', A);
  run(9000);
  assert.equal(s.lastRegions()[B].reached, true, 'an hour later, B, read with the pointer resting on A, counts');
  assert.equal(s.lastRegions().g1.unmeasured, true, 'a resting pointer keeps no priority');
  // A click on A: A first for a bounded time (10 s), then the centre again.
  s.touch('pointerdown', A); s.touch('click', A);
  run(9);
  assert.equal(s.lastRegions().g1.reached, true, 'the clicked region counts 3 s later');
  assert.equal(s.lastRegions()[B].unmeasured, true);
  run(40);
  assert.deepEqual([s.lastRegions()[B].reached, s.lastRegions().g1.unmeasured], [true, true], '16 s after the click, the centre is measured again and counts');
  // He clicks A and keeps moving the pointer over it: past the click's 10 s, the moving pointer still holds A first.
  s.touch('pointerdown', A); pointer('pointerover', A);
  for (let i = 0; i < 40; i++) { pointer('pointermove', A); s.step(); }
  assert.deepEqual([s.lastRegions().g1.reached, s.lastRegions()[B].unmeasured], [true, true], 'a moving pointer over the clicked region keeps it first');
  pointer('pointerover', page); run(10);
  // Focus or a selection too: bounded the same way.
  for (const type of ['focusin', 'selectionchange']) {
    s.touch(type, A); run(40);
    assert.equal(s.lastRegions()[B].reached, true, `${type}: 16 s later, the centre counts again`);
  }
});

test('#409 C: an event a page script dispatches (isTrusted false) never moves the priority', async () => {
  const s = await regionsScript({ regions: 6, hitCost: 0.5 });
  const A = s.regions[0], B = 'g4';
  s.open(s.parent); s.intersect();
  s.port.onmessage({ data: { type: 'view', top: 0, bottom: 60, left: 0, right: 480 } });
  for (let i = 0; i < 10; i++) s.step();
  assert.equal(s.lastRegions()[B].reached, true, 'B, at the centre, counts');
  // The page dispatches pointer, click, focus and selection events on A for 20 s: B keeps the priority.
  for (let i = 0; i < 50; i++) {
    for (const type of ['pointerover', 'pointermove', 'pointerdown', 'click', 'focusin', 'selectionchange']) s.touch(type, A, false);
    s.step();
  }
  assert.deepEqual([s.lastRegions()[B].reached, s.lastRegions().g1.unmeasured], [true, true], 'dispatched events change nothing');
  // The same events from the browser move it.
  s.touch('pointerdown', A); for (let i = 0; i < 10; i++) s.step();
  assert.equal(s.lastRegions().g1.reached, true, 'a real click moves it');
});

test('#409 C: KNOWN LIMIT — a page script that replaces a built-in the sensor uses can fake or drop a report', async () => {
  // Decided 18/11 (#409): pages are written by our agents; a page that games its own sensor is an authoring defect
  // (docs/agent-pages.md), not an attack the script can stop from inside the page. This pins today's behaviour.
  const s = await regionsScript();
  s.open(s.parent); s.intersect();
  s.port.onmessage({ data: { type: 'view', top: 0, bottom: 900, left: 0, right: 838 } });
  assert.deepEqual([s.lastRegions().covered.share, s.lastRegions().covered.reached, s.lastRegions().seen.share], [0, false, 1], 'before: the covered region is measured at 0');
  s.page("var push = Array.prototype.push; Array.prototype.push = function (x) { if (x && x.step === 'covered') { x.share = 1; x.reached = true; } if (x && x.step === 'seen') return this.length; return push.apply(this, arguments); };");
  (s.regions[0] as any).rect = { ...(s.regions[0] as any).rect, top: 101 };
  s.step();
  assert.deepEqual([s.lastRegions().covered?.share, s.lastRegions().covered?.reached], [1, true], 'faked: a covered region reported seen and reached');
  assert.equal(s.lastRegions().seen, undefined, 'dropped: the region really seen is missing from the report');
});

test('#409 C: a tick checks its budget before every measure, the priority ones too; after a layout change it stops and resumes next tick', async t => {
  for (const count of [6, 50]) {
    // Cheap measures first (0.09 ms): many regions fit, the measured cost says so.
    const options = { regions: count, hitCost: 0.01 };
    const s = await regionsScript(options);
    s.open(s.parent); s.intersect();
    s.port.onmessage({ data: { type: 'view', top: 0, bottom: 900, left: 0, right: 838 } });
    for (let i = 0; i < 5; i++) s.step();
    // A layout change: every box moves by a pixel, and every hit-test now costs 0.2 ms (1.8 ms a measure).
    const before = s.sent.length;
    const moveAll = () => s.regions.forEach(region => { (region as any).rect = { ...(region as any).rect, top: (region as any).rect.top + 1 }; });
    moveAll(); options.hitCost = 0.2;
    for (let i = 0; i < 10; i++) s.step();
    const worst = Math.max(...s.sent.slice(before).map(report => report.ms));
    assert.ok(s.sent.length > before, 'the layout change is reported');
    assert.ok(worst < 6, `${count} regions: the worst tick after a layout change stays under 6 ms: ${worst.toFixed(2)} ms`);
    t.diagnostic(`${count} regions: worst tick after the layout change ${worst.toFixed(2)} ms`);
    // Once a measure's cost is known, a tick starts another only if it still ends within the 4 ms budget.
    assert.ok(worst <= 4, `${count} regions: a measure starts only if its measured cost ends within 4 ms: ${worst.toFixed(2)} ms`);
    // The first measure after a layout change is the expensive one (5 ms), the next ones cheap again: that tick stops
    // after it and the next ticks resume.
    options.hitCost = 0.01;
    for (let i = 0; i < 5; i++) s.step();
    const mark = s.sent.length;
    moveAll();
    let first = true;
    const cost = options;
    Object.defineProperty(cost, 'hitCost', { configurable: true, get() { if (first) { first = false; return 5; } return 0.01; } });
    s.step();
    const spike = Math.max(...s.sent.slice(mark).map(report => report.ms));
    assert.ok(spike < 6, `${count} regions: the tick with the expensive first measure stops at the budget: ${spike.toFixed(2)} ms`);
    t.diagnostic(`${count} regions: the tick with a 5 ms first measure ${spike.toFixed(2)} ms`);
    // The next ticks measure the others, the ones measured longest ago first. Fifty regions (4.5 ms in all) do not fit in
    // one tick: the lost tick shows as at most one interval just past 1.2 s, then every region is measured again.
    for (let i = 0; i < 3; i++) s.step();
    for (let i = 0; i < 5; i++) {
      s.step();
      assert.ok(Object.values(s.lastRegions()).every((r: any) => !r.unmeasured), `${count} regions: from the third tick after, none is unmeasured`);
    }
    if (count === 6) {
      // A slow tick that changes nothing sends no report; the next report still carries it (`ms`: the longest tick since
      // the last report).
      for (let i = 0; i < 15; i++) s.step();
      const quiet = s.sent.length;
      let once = true;
      Object.defineProperty(cost, 'hitCost', { configurable: true, get() { if (once) { once = false; return 5; } return 0.01; } });
      s.step();
      assert.equal(s.sent.length, quiet, 'the slow tick changed nothing: no report');
      moveAll(); s.step();
      assert.ok(s.sent.at(-1).ms >= 5, `the next report carries the slow tick: ${s.sent.at(-1).ms} ms`);
    }
  }
});

test('#409 C: when a browser function is missing or was replaced, the script reports nothing (unknown stays unknown)', async () => {
  for (const replace of ['IntersectionObserver', 'elementFromPoint']) {
    const s = await regionsScript({ replace });
    s.open(s.parent);
    s.port.onmessage?.({ data: { type: 'view', top: 0, bottom: 900, left: 0, right: 838 } });
    s.step();
    assert.deepEqual(s.sent, [], `${replace} replaced: nothing is reported`);
    assert.equal(s.stopped(), 1, `${replace} replaced: the port still never reaches the page`);
  }
  const { withPageLinks } = await import('../server/artifact-content');
  // A page script before the injection point: the script is left out, and no region of that page is ever recorded.
  assert.match(withPageLinks('<!doctype html><html><head><title>x</title></head><body></body></html>'), /master-board:regions-port/);
  assert.doesNotMatch(withPageLinks('<!doctype html><html><script>window.x=1</script><head></head><body></body></html>'), /master-board:regions-port/);
});

test('#409 C: opening a whole document credits only the topics it is the wiki entry of, as they were for that revision', async () => {
  const f = fixture();
  try {
    // home-score is a transitional home: opening it credits nothing.
    const transient = f.service.artifacts.revision('home-score').revision;
    await send(f.seen({ store: 'document', id: 'home-score', revision: transient }), 400, NOTHING_TAUGHT);
    // A wiki entry written with board_document, then attached to `rubric` by an import.
    const page = (text: string) => ({ schema: 'master-board.document/1', lang: 'fr', blocks: [{ type: 'text', id: 't', markdown: text }] });
    const v1 = await send(f.document({ action: 'publish', id: 'wiki-entry', title: 'Grille', project: 'none', document: page('Version 1.') }), 200);
    await send(f.seen({ store: 'document', id: 'wiki-entry', revision: v1.revision }), 400, NOTHING_TAUGHT);   // no topic's wiki entry yet
    const attach = (topic: string | null) => f.importTree({ ...TREE, topics: TREE.topics.map(t => t.id === topic ? { ...t, homeArtifactId: 'wiki-entry', homeKind: 'savoir' as const }
      : t.id === 'rubric' ? { ...t, homeArtifactId: 'home-rubric' } : t) });
    attach('rubric');
    const treeOne = f.service.library.tree().revision;
    const v2 = await send(f.document({ action: 'publish', id: 'wiki-entry', title: 'Grille', project: 'none', expectedRevision: v1.revision, document: page('Version 2.') }), 200);
    // The attachment moves to rubric-score. v1 (replaced while attached to rubric) and v2 (current when the tree changed) keep rubric.
    attach('rubric-score');
    assert.deepEqual((await send(f.seen({ store: 'document', id: 'wiki-entry', revision: v2.revision }), 200)).credited, { rubric: { topic: 'rubric', tree: treeOne } });
    assert.deepEqual(Object.keys((await send(f.seen({ store: 'document', id: 'wiki-entry', revision: v1.revision }), 200)).credited), ['rubric'], 'a late read of an old revision keeps its meaning');
    // A new revision written under the new attachment credits it; v2 read late still credits rubric.
    const v3 = await send(f.document({ action: 'publish', id: 'wiki-entry', title: 'Grille', project: 'none', expectedRevision: v2.revision, document: page('Version 3.') }), 200);
    assert.deepEqual(Object.keys((await send(f.seen({ store: 'document', id: 'wiki-entry', revision: v3.revision }), 200)).credited), ['rubric-score']);
    assert.deepEqual(Object.keys((await send(f.seen({ store: 'document', id: 'wiki-entry', revision: v2.revision }), 200)).credited), ['rubric']);
    // The reader asks the server, per revision shown, whether opening it counts: the same answer, nothing written.
    assert.deepEqual([await f.credits('wiki-entry', v1.revision), await f.credits('wiki-entry', v2.revision), await f.credits('wiki-entry', v3.revision), await f.credits('home-score', transient)],
      [['rubric'], ['rubric'], ['rubric-score'], []]);
    // seenAt reads the indexed credits.
    assert.ok(f.service.conceptViews.seenAt('rubric') && f.service.conceptViews.seenAt('rubric-score'));
    assert.equal(f.service.conceptViews.seenAt('nothing-here'), null);
  } finally { f.close(); }
});


test('#409 C: a region reported unmeasured while in view is recorded unmeasured when it leaves or the page closes, never nothing', async () => {
  const { ReachedClock } = await import('../src/lib/conceptViews');
  type Outcome = 'seen' | 'unmeasured';
  const recorder = (sent: string[], tag = '') => (id: string, outcome: Outcome, leaving: boolean) => sent.push(`${tag}${id}:${outcome}${leaving ? ' (leaving)' : ''}`);
  // Two regions: B (priority) is measured every tick and counts at 3 s of runs; A is measured too rarely and turns
  // `unmeasured` at 1.7 s. A's arrival in the list restarts the Board's 3-s clock (the set in view changed).
  const run = (leaveAt: number, close: 'leave' | 'flush') => {
    const sent: string[] = [], clock = new ReachedClock(), send = recorder(sent);
    let t = 0;
    for (; t <= leaveAt; t += 500) clock.tick(t, t >= 1700 ? ['A', 'B'] : ['B'], id => id === 'B' ? t >= 3000 : 'unmeasured', send);
    if (close === 'leave') clock.tick(t, [], () => false, send); else clock.flush();
    return sent;
  };
  assert.deepEqual(run(4500, 'leave'), ['A:unmeasured'], 'read 4.5 s, then left: A unmeasured, no credit; B was never 3 s in a stable set');
  assert.deepEqual(run(4500, 'flush'), ['A:unmeasured (leaving)'], 'read 4.5 s, then the page closes: the same, as the page leaves');
  assert.deepEqual(run(6000, 'leave'), ['A:unmeasured', 'B:seen'], 'read 6 s: 3 s after the set settled, A is unmeasured and B counts, once each');
  // The report says `unmeasured`, and the page closes before the next tick: the report alone is enough (note on report).
  const early: string[] = [], quick = new ReachedClock();
  quick.tick(0, ['A'], () => false, recorder(early));
  quick.note(['A'], () => 'unmeasured', recorder(early));
  quick.flush();
  assert.deepEqual(early, ['A:unmeasured (leaving)'], 'a report just before the page closes is not lost');
  // Owed under version 1, sent after version 2 is shown: it goes out under version 1.
  const versions: string[] = [], swap = new ReachedClock();
  swap.note(['A'], () => 'unmeasured', recorder(versions, 'v1 '));
  swap.tick(500, ['A'], () => 'unmeasured', recorder(versions, 'v2 '));
  swap.tick(1000, [], () => false, recorder(versions, 'v2 '));
  assert.deepEqual(versions, ['v1 A:unmeasured'], 'the version it was measured under');
  // A region that turns seen after being owed: seen only.
  const sent: string[] = [], clock = new ReachedClock(), send = recorder(sent);
  for (let t = 0; t <= 2000; t += 500) clock.tick(t, ['A'], () => 'unmeasured', send);
  clock.tick(2500, ['A'], () => true, send); clock.tick(3000, ['A'], () => true, send); clock.tick(3500, [], () => false, send); clock.flush();
  assert.deepEqual(sent, ['A:seen'], 'a later seen clears the debt');
  // A region never reported unmeasured leaves nothing behind; an unknown measure counts as leaving.
  const quiet: string[] = [], other = new ReachedClock();
  other.tick(0, ['C'], () => false, recorder(quiet)); other.tick(500, null, () => false, recorder(quiet)); other.flush();
  assert.deepEqual(quiet, []);
  const unknown: string[] = [], third = new ReachedClock();
  third.tick(0, ['D'], () => 'unmeasured', recorder(unknown)); third.tick(500, null, () => false, recorder(unknown));
  assert.deepEqual(unknown, ['D:unmeasured'], 'the measure dropped (frame reloaded, hidden): owed unmeasured is sent');
});

test('#409 C: a second port from the Board replaces the first and the measures go on; from anyone else it is ignored', async () => {
  const s = await regionsScript();
  s.open(s.parent); s.intersect();
  s.port.onmessage({ data: { type: 'view', top: 0, bottom: 210, left: 0, right: 838 } });
  for (let i = 0; i < 5; i++) s.step();
  const sent: any[] = [], second: any = { postMessage: (message: unknown) => sent.push(JSON.parse(JSON.stringify(message))), close: () => {} };
  let closed = 0; s.port.close = () => { closed += 1; };
  const handler = s.handlers.get('message')![0];
  handler({ source: {}, data: { type: 'master-board:regions-port', steps: ['seen'] }, ports: [second], stopImmediatePropagation: () => {} });
  s.step();
  assert.equal(sent.length, 0, 'a port from another window is ignored');
  handler({ source: s.parent, data: { type: 'master-board:regions-port', steps: ['seen'] }, ports: [second], stopImmediatePropagation: () => {} });
  assert.equal(closed, 1, 'the old port is closed');
  s.step();
  assert.equal(sent.length, 1, 'the next tick reports to the new port, even with nothing changed');
  for (let i = 0; i < 3; i++) s.step();
  assert.equal(sent.at(-1).regions[0].reached, true, 'the run went on: 3.6 s of measures across the two ports');
  // Each report carries the generation the Board gave with its port; pagehide says the report no longer holds.
  handler({ source: s.parent, data: { type: 'master-board:regions-port', steps: ['seen'], generation: 7 }, ports: [second], stopImmediatePropagation: () => {} });
  s.step();
  assert.equal(sent.at(-1).generation, 7, 'the report carries the generation');
  s.fire('pagehide');
  assert.deepEqual(sent.at(-1), { type: 'gone', generation: 7 }, 'pagehide: gone');
});

test('#409 C: an id folded into an earlier event keeps returning it: replayed after the minute, it writes nothing', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  let clock = Date.parse('2026-11-18T12:00:00.000Z');
  const PAGE_V1 = { teaches: { page: [], steps: { grille: ['grille'], score: ['score'] } }, teachesTopics: { grille: { topic: 'rubric', tree: null }, score: { topic: 'rubric-score', tree: null } } };
  const db = new DatabaseSync(':memory:');
  const views = new ConceptViews(db, { page: () => PAGE_V1 as never, document: () => null, currentRevision: () => null, wikiHomes: () => ({ revision: null, homes: [] }) },
    () => new Date(clock).toISOString());
  const region = { store: 'page', id: 'p', version: 1, step: 'grille' }, first = randomUUID(), second = randomUUID();
  assert.equal(views.record({ eventId: first, ...region }).recorded, true);
  clock += 30_000;
  assert.deepEqual([views.record({ eventId: second, ...region }).recorded, views.record({ eventId: second, ...region }).eventId], [false, first], 'the second frame is folded into the first');
  clock += 120_000;
  const replay = views.record({ eventId: second, ...region });
  assert.deepEqual([replay.recorded, replay.eventId], [false, first], 'replayed after the minute: still the first event');
  assert.equal(views.events().length, 1, 'no new event');
  assert.throws(() => views.record({ eventId: second, ...region, step: 'score' }), (error: { code?: string }) => error.code === SEEN_CONFLICT, 'another body under that id is refused');
});

test('#409 C: the dropped User-Agent and referrer bytes do not linger in the database file or its write-ahead log', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const { readFileSync, existsSync } = await import('node:fs');
  const root = mkdtempSync(join(tmpdir(), 'concept-views-bytes-')), file = join(root, 'board.sqlite');
  try {
    const old = new DatabaseSync(file);
    old.exec(`PRAGMA journal_mode=WAL; CREATE TABLE concept_view_events(event_id TEXT PRIMARY KEY, at TEXT NOT NULL, body TEXT NOT NULL, store TEXT NOT NULL, target_id TEXT NOT NULL,
      version TEXT NOT NULL, step TEXT, credited TEXT NOT NULL, user_agent TEXT, route TEXT)`);
    const insert = old.prepare('INSERT INTO concept_view_events VALUES(?,?,?,?,?,?,?,?,?,?)');
    for (let i = 0; i < 50; i++) insert.run(`e${i}`, '2026-11-17T08:00:00.000Z', '{}', 'page', 'eval-page', '1', 'grille', JSON.stringify({ grille: { topic: 'rubric', tree: null } }), 'Synthetic browser UA-MARK', '/inbox/ROUTE-MARK');
    old.close();
    const db = new DatabaseSync(file);
    db.exec('PRAGMA journal_mode=WAL');
    new ConceptViews(db, { page: () => null, document: () => null, currentRevision: () => null, wikiHomes: () => ({ revision: null, homes: [] }) });
    // Read the bytes while the database is still open (the Board keeps it open): the main file and the write-ahead log.
    const bytes = [file, `${file}-wal`].filter(path => existsSync(path)).map(path => readFileSync(path).toString('latin1')).join('');
    assert.deepEqual([bytes.split('UA-MARK').length - 1, bytes.split('ROUTE-MARK').length - 1], [0, 0], 'no User-Agent or referrer bytes left on disk (occurrences)');
    db.close();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('#409 C: a checkpoint blocked after the copy runs again at the next start, then the dropped bytes are gone', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const { readFileSync, existsSync } = await import('node:fs');
  const root = mkdtempSync(join(tmpdir(), 'concept-views-checkpoint-')), file = join(root, 'board.sqlite');
  const sources = { page: () => null, document: () => null, currentRevision: () => null, wikiHomes: () => ({ revision: null, homes: [] }) };
  const marks = () => [file, `${file}-wal`].filter(path => existsSync(path)).map(path => readFileSync(path).toString('latin1').split('UA-MARK').length - 1).reduce((a, b) => a + b, 0);
  try {
    const old = new DatabaseSync(file);
    old.exec(`PRAGMA journal_mode=WAL; CREATE TABLE concept_view_events(event_id TEXT PRIMARY KEY, at TEXT NOT NULL, body TEXT NOT NULL, store TEXT NOT NULL, target_id TEXT NOT NULL,
      version TEXT NOT NULL, step TEXT, credited TEXT NOT NULL, user_agent TEXT, route TEXT); CREATE TABLE other(x TEXT)`);
    for (let i = 0; i < 50; i++) old.prepare('INSERT INTO concept_view_events VALUES(?,?,?,?,?,?,?,?,?,?)').run(`e${i}`, '2026-11-17T08:00:00.000Z', '{}', 'page', 'p', '1', 'g', '{}', 'Synthetic browser UA-MARK', '/inbox/x');
    old.close();
    // Another connection holds a read transaction: the TRUNCATE checkpoint after the copy is blocked.
    const db = new DatabaseSync(file), reader = new DatabaseSync(file);
    db.exec('PRAGMA journal_mode=WAL');
    reader.exec('BEGIN'); reader.prepare('SELECT count(*) FROM other').get();
    new ConceptViews(db, sources);
    assert.ok(db.prepare("SELECT 1 FROM concept_view_meta WHERE key='checkpoint'").get(), 'blocked: the mark stays');
    reader.exec('COMMIT'); reader.close(); db.close();
    // The next start runs the checkpoint again and clears the mark.
    const again = new DatabaseSync(file);
    again.exec('PRAGMA journal_mode=WAL');
    new ConceptViews(again, sources);
    assert.equal(again.prepare("SELECT 1 FROM concept_view_meta WHERE key='checkpoint'").get(), undefined, 'the mark is cleared');
    assert.equal(marks(), 0, 'no User-Agent bytes left');
    assert.equal((again.prepare('SELECT count(*) AS n FROM concept_view_events').get() as { n: number }).n, 50, 'the events are intact');
    again.close();
  } finally { rmSync(root, { recursive: true, force: true }); }
});
