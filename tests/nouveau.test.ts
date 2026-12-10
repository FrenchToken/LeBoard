import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { BoardStore } from '../server/store';
import { BoardService, PAGE_GO_AFTER_MS } from '../server/service';
import { createApi } from '../server/app';
import { Nouveau, nouveauFingerprint, observerNouveau, rowTitle, type NouveauSources } from '../server/nouveau';
import { setBoardSettings, boardSettings } from '../shared/board-settings';
import { emptyPrivateWords, setPrivateWords } from '../shared/private-text';
import type { CatalogueEntry } from '../shared/catalogue';
import type { InputRequest } from '../shared/attention';
import type { AskedRow } from '../shared/work-board';

/*
 * #443 « Nouveau » (the bell and the Inbox tab) and the safety-net fix of the same ticket. Synthetic values only; a
 * temporary HOME and database. Nothing touches ~/.claude, ~/.codex or the real Board.
 */
const NOW = Date.parse('2026-11-18T15:00:00.000Z');
const at = (minutesAgo: number) => new Date(NOW - minutesAgo * 60_000).toISOString();
const row = (over: Partial<AskedRow>): AskedRow => ({ id: `todo:${randomUUID()}`, kind: 'todo', title: 'Sample task', label: null, backlog: false, state: 'open', projectId: null, ticketId: null,
  ticket: null, agent: { id: 'claude:writer', name: 'Writer' }, askedAt: at(10), due: null, revision: 1, owner: { id: 'claude:writer', name: 'Writer' }, ...over });
const entry = (over: Partial<CatalogueEntry>): CatalogueEntry => ({ key: 'page:sample', store: 'page', id: 'sample', title: 'Sample page', at: at(5), read: false, fresh: 'new', url: '/artifacts/sample',
  openCards: [], replacedBy: null, archivedAt: null, project: null, space: 'work', localProjects: [], isLesson: false, opensInLearn: false, native: false, lastOpenedAt: null, ticket: null, ...over } as never);
const card = (over: Partial<InputRequest>): InputRequest => ({ id: `input:${randomUUID()}`, kind: 'question', text: 'Which sample layout ships?', askedAt: at(3), ...over } as never);
const base = (over: Partial<NouveauSources> = {}): NouveauSources => ({ asked: [], cards: [], entries: [], deliveries: [], doneReads: {}, assignments: [],
  projects: [{ id: 'board:launch', title: 'Sample launch', private: false } as never, { id: 'board:hidden', title: 'Sample hidden', private: true } as never], ...over });

test('#443 every kind arrives, grouped by its project, newest first; « pour toi » on what needs him; private rows carry no project', () => {
  const saved = boardSettings();
  setBoardSettings({ ...saved, projects: [{ id: 'sample-app', label: 'Sample app', repositories: ['example/sample'] }] });
  try {
    const store = new Nouveau(new DatabaseSync(':memory:'), () => new Date(NOW));
    const ticketRef = { id: 'github:example/sample#41', number: 41, title: 'Sample export', url: 'https://github.com/example/sample/issues/41', slot: null };
    const view = store.snapshot(base({
      asked: [
        row({ title: 'Confirm the order', projectId: 'board:launch', owner: null, askedAt: at(30) }),
        row({ title: 'Sort the photos', projectId: 'board:launch', askedAt: at(20) }),
        row({ title: 'Private step', projectId: 'board:hidden', askedAt: at(15) }),
        row({ id: ticketRef.id, kind: 'ticket', title: 'Sample export', ticketId: ticketRef.id, ticket: ticketRef, askedAt: at(25), owner: undefined }),
      ],
      entries: [entry({ project: 'sample-app', at: at(5) }), entry({ key: 'page:old', id: 'old', title: 'Replaced page', replacedBy: 'page:sample' })],
      cards: [card({ askedAt: at(3) }), card({ askedAt: at(2), answer: { savedAt: at(1) } as never })],
      deliveries: [{ requestId: 'd1', ticketId: ticketRef.id, assignmentId: 'a1', sessionId: 'claude:writer', actor: { kind: 'agent' }, at: at(1), summary: 'Ready.', prs: [] } as never],
      assignments: [{ ticketId: ticketRef.id, ticket: ticketRef } as never],
    }));
    assert.deepEqual(view.items.map(item => `${item.kind}:${item.title}`), ['delivery:#41 Sample export', 'card:Which sample layout ships?', 'task:Confirm the order',
      'page:Sample page', 'task:Private step', 'task:Sort the photos', 'ticket:#41 Sample export'], 'what needs him first, then newest first; an answered card and a replaced page are not new');
    const by = (title: string) => view.items.find(item => item.title === title)!;
    assert.deepEqual(by('#41 Sample export').project, { key: 'sample-app', label: 'Sample app' }, 'a ticket: its repository\'s Board project');
    assert.deepEqual(by('Sort the photos').project, { key: 'board:launch', label: 'Sample launch' });
    assert.deepEqual([by('Private step').private, by('Private step').project], [true, null]);
    assert.deepEqual(view.items.filter(item => item.forYou).map(item => item.kind).sort(), ['card', 'delivery', 'task']);
    assert.deepEqual([view.unseen, view.unseenAll, view.forYou], [4, 7, 3], 'the bell counts the 3 rows for him plus the pushed page, not agent tasks/tickets');
    // Observer mode: a private row keeps its place and loses its words.
    const observed = observerNouveau(view).items.find(item => item.private)!;
    assert.deepEqual([observed.title, observed.url], ['', '']);
  } finally { setBoardSettings(saved); }
});

test('#443 seen: a row mark, « Tout marquer vu », a page he read and a delivery he read in Done; the fingerprint moves with what is unseen', () => {
  let now = NOW;
  const store = new Nouveau(new DatabaseSync(':memory:'), () => new Date(now));
  const task = row({ title: 'Sample task', askedAt: at(30) });
  const sources = base({ asked: [task], entries: [entry({ at: at(10) })],
    deliveries: [{ requestId: 'd1', ticketId: 't1', at: at(5), summary: 'Ready to validate.' } as never] });
  const first = store.snapshot(sources);
  assert.equal(first.unseenAll, 3);
  store.mark({ ids: [`added:${task.id}`] });
  assert.equal(store.snapshot(sources).unseenAll, 2);
  // He read the page's latest version, and the delivery in Inbox › Done: both count as seen.
  const read = { ...sources, entries: [entry({ at: at(10), read: true, fresh: null, lastOpenedAt: at(1) })], doneReads: { t1: at(4) } };
  assert.equal(store.snapshot(read).unseenAll, 0);
  assert.notEqual(nouveauFingerprint(store.snapshot(read)), nouveauFingerprint(first));
  // A new version of the page is new again; « Tout marquer vu » marks everything up to now.
  const updated = { ...read, entries: [entry({ at: at(0), read: false, fresh: 'updated' })] };
  // The delivery read in Done stays, greyed, while it waits for his validation (its action is open).
  assert.deepEqual(store.snapshot(updated).items.map(item => [item.kind, !!item.seenAt]), [['delivery', true], ['page-updated', false]]);
  store.mark({ all: true });
  now += 60_000;
  assert.equal(store.snapshot(updated).unseen, 0);
});

test('#443 a row title never shows a URL: a card without a title shows its question with the linked page title in place of the link', () => {
  const store = new Nouveau(new DatabaseSync(':memory:'), () => new Date(NOW));
  const text = 'Which sample layout ships? See http://127.0.0.1:61730/artifacts/sample-layout-choice';
  const view = store.snapshot(base({ cards: [card({ text })], entries: [entry({ key: 'page:sample-layout-choice', id: 'sample-layout-choice', title: 'Sample layout: two options' })] }));
  assert.equal(view.items.find(item => item.kind === 'card')!.title, 'Which sample layout ships? See Sample layout: two options');
  // A card with a title shows its title; any other address leaves; an unknown page link leaves too.
  const titled = store.snapshot(base({ cards: [card({ text, document: { title: 'Pick the sample layout' } as never })] }));
  assert.equal(titled.items.find(item => item.kind === 'card')!.title, 'Pick the sample layout');
  assert.equal(rowTitle(text), 'Which sample layout ships? See');
  assert.equal(rowTitle('Read https://example.com/notes?x=1 before /artifacts/other-page .'), 'Read before.');
  for (const item of view.items) assert.doesNotMatch(item.title, /https?:|\/artifacts\//);
});

test('#443 round 2: a row is private when it touches what the Board masks elsewhere; a private page never lends its title; an observer sees no title', () => {
  const hidden = 'zorblatvex';
  setPrivateWords({ words: [hidden], phrases: [], allow: [] });
  try {
    const store = new Nouveau(new DatabaseSync(':memory:'), () => new Date(NOW));
    const neutral = (over: Partial<InputRequest>) => card({ document: { title: 'A neutral sample title' } as never, asker: { sessionId: 'claude:plain' } as never, ...over });
    const view = store.snapshot(base({
      cards: [
        neutral({ id: 'input:context', context: `About ${hidden}.` }),
        neutral({ id: 'input:session', asker: { sessionId: 'claude:hidden-session' } as never }),
        neutral({ id: 'input:names-page', text: 'Read /artifacts/secret-page first' }),
        neutral({ id: 'input:plain' }),
      ],
      entries: [
        entry({ key: 'page:summary', id: 'summary', title: 'A neutral page', summary: `On ${hidden}.` } as never),
        entry({ key: 'page:ticketed', id: 'ticketed', title: 'Another neutral page', ticket: { ref: 'example/sample#9', title: `The ${hidden} plan`, ticketId: 't9', url: null } }),
        entry({ key: 'page:secret-page', id: 'secret-page', title: 'Secret page title', space: 'private' } as never),
      ],
      asked: [
        row({ id: 'todo:ticket-title', title: 'A neutral task', ticket: { id: 't8', number: 8, title: `Fix ${hidden}`, url: null, slot: null } }),
        row({ id: 'todo:link', title: 'Relire /artifacts/secret-page' }),
      ],
      privateSessions: new Set(['claude:hidden-session']),
    }));
    const by = (id: string) => view.items.find(item => item.id === id)!;
    for (const id of ['card:input:context', 'card:input:session', 'card:input:names-page', 'added:todo:ticket-title', 'added:todo:link'])
      assert.equal(by(id).private, true, id);
    for (const key of ['summary', 'ticketed', 'secret-page']) assert.equal(view.items.find(item => item.id.startsWith(`page:page:${key}@`))!.private, true, key);
    assert.equal(by('card:input:plain').private, false);
    assert.equal(by('added:todo:link').title, 'Relire une page privée', 'a private page never lends its title');
    assert.equal(by('card:input:names-page').title, 'A neutral sample title');
    assert.ok(!JSON.stringify(view.items.filter(item => !item.private)).includes('Secret page title'));
    // Observer: no private title or address; the rows still count (the list shows them as « N privés »).
    const observed = observerNouveau(view);
    assert.equal(observed.items.filter(item => item.private).length, 8, 'five probes, three pages');
    for (const item of observed.items.filter(item => item.private)) assert.deepEqual([item.title, item.url], ['', '']);
    assert.ok(!JSON.stringify(observed).includes(hidden) && !JSON.stringify(observed).includes('Secret page title'));
  } finally { setPrivateWords(emptyPrivateWords()); }
});

test('#443 round 2: Today\'s kinds arrive (agent reply, brief and recall with status, merged PR); a delivery done elsewhere is not « pour toi »; old #376 ticket marks hold; 300 rows at most', () => {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE inbox_activity_seen(id TEXT PRIMARY KEY,at TEXT NOT NULL)');
  db.prepare('INSERT INTO inbox_activity_seen VALUES(?,?)').run('finished:github:example/sample#41', at(60));
  const store = new Nouveau(db, () => new Date(NOW));
  const ticketRef = { id: 'github:example/sample#41', number: 41, title: 'Sample export', url: 'https://github.com/example/sample/issues/41', slot: null };
  const view = store.snapshot(base({
    entries: [entry({ key: 'page:noted', id: 'noted', title: 'The page he noted', read: true, fresh: null })],
    replies: [{ id: 'n2', pageId: 'noted', store: 'page', createdAt: at(4), text: 'Done, see section 2.', author: { kind: 'agent' } } as never],
    briefs: [{ id: 'b1', date: '2026-11-18', at: at(3), status: 'failed', count: 0 }],
    recalls: [{ id: 'r1', date: '2026-11-18', at: at(2), status: 'complete', count: 4 }],
    merges: [{ requestId: 'm1', ticketId: 't1', projectId: 'p', prUrl: 'https://github.com/example/sample/pull/52', from: 'In progress', to: 'To validate', claimedAt: at(1), finishedAt: null, state: 'claimed', result: null }],
    asked: [row({ id: ticketRef.id, kind: 'ticket', title: 'Sample export', ticketId: ticketRef.id, ticket: ticketRef, askedAt: at(90), owner: undefined })],
    deliveries: [{ requestId: 'd1', ticketId: 'done-ticket', at: at(5), summary: 'Ready.' } as never, { requestId: 'd2', ticketId: 'open-ticket', at: at(6), summary: 'Ready too.' } as never],
    ticketLane: id => id === 'done-ticket' ? 'done' : 'review',
  }));
  const kinds = Object.fromEntries(view.items.map(item => [item.kind + (item.kind === 'delivery' ? item.id : ''), item]));
  assert.equal(kinds.reply.title, 'The page he noted');
  assert.deepEqual([kinds.brief.status, kinds.brief.forYou], ['failed', true], 'a failed brief is « pour toi »');
  assert.deepEqual([kinds.recall.status, kinds.recall.count, kinds.recall.forYou], ['complete', 4, false]);
  assert.deepEqual([kinds.merged.title, kinds.merged.url], ['sample · PR 52', 'https://github.com/example/sample/pull/52']);
  assert.equal(kinds['deliverydelivery:d1'].forYou, false, 'validated elsewhere: no longer « pour toi »');
  assert.equal(kinds['deliverydelivery:d2'].forYou, true);
  assert.equal(view.items.some(item => item.kind === 'ticket'), false, 'a ticket marked « finished » on the #376 chip stays seen');
  // At most 300 rows; the counts are of all.
  const many = store.snapshot(base({ asked: Array.from({ length: 310 }, (_, i) => row({ id: `todo:m${i}`, askedAt: at(10 + i) })) }));
  assert.deepEqual([many.items.length, many.unseen, many.unseenAll], [300, 0, 310], 'agent tasks are activity: the bell counts none');
});

test('#443 baseline: at the first start, items before today (Paris) count as seen, except what still needs him; written once', () => {
  const db = new DatabaseSync(':memory:');
  const today = Date.parse('2026-11-18T16:00:00.000Z'), yesterday = '2026-11-17T12:00:00.000Z';
  let now = today;
  const store = new Nouveau(db, () => new Date(now));
  assert.equal(store.baseline(), '2026-11-17T23:00:00.000Z', 'the start of 18 Nov in Paris');
  const old = Array.from({ length: 100 }, (_, i) => row({ id: `todo:old${i}`, askedAt: yesterday }));
  const sources = base({
    asked: [...old, row({ id: 'todo:new1', askedAt: at(30) }), row({ id: 'todo:his-old', owner: null, askedAt: yesterday })],
    cards: [card({ askedAt: yesterday })],
    briefs: [{ id: 'b-old', date: '2026-11-17', at: yesterday, status: 'failed', count: 0 }],
    entries: [entry({ at: at(20) })],
  });
  const view = store.snapshot(sources, new Date(today));
  assert.equal(view.unseenAll, 5, '3 old « pour toi » (his task, the card, the failed brief) + 2 from today');
  assert.equal(view.unseen, 4, 'the bell: his task, the card, the failed brief, and today\'s pushed page');
  assert.deepEqual(view.items.map(item => item.id).filter(id => id.startsWith('added:todo:old')), []);
  // A second start does not move it; items after it count normally.
  now = Date.parse('2026-11-20T10:00:00.000Z');
  const again = new Nouveau(db, () => new Date(now));
  assert.equal(again.baseline(), '2026-11-17T23:00:00.000Z', 'never applied twice');
  assert.equal(again.snapshot(sources, new Date(now)).unseenAll, 5);
});

test('#443 « Pour toi »: each row that needs him says what to do; every one sits in the first section, never under a project', async () => {
  const store = new Nouveau(new DatabaseSync(':memory:'), () => new Date(NOW));
  const view = store.snapshot(base({
    asked: [row({ title: 'His task', owner: null, projectId: 'board:launch', askedAt: at(9) }), ...Array.from({ length: 12 }, (_, i) => row({ id: `todo:agent${i}`, projectId: 'board:launch', askedAt: at(20 + i) }))],
    cards: [card({ askedAt: at(3) })],
    entries: [entry({ at: at(5), openCards: [{ id: 'input:x' }] as never }), entry({ key: 'page:plain', id: 'plain', title: 'Plain page', at: at(6) })],
    deliveries: [{ requestId: 'd1', ticketId: 't1', at: at(2), summary: 'Ready.' } as never],
    briefs: [{ id: 'b1', date: '2026-11-18', at: at(1), status: 'failed', count: 0 }],
    recalls: [{ id: 'r1', date: '2026-11-18', at: at(4), status: 'complete', count: 2 }],
    ticketLane: () => 'review',
  }));
  const actions = Object.fromEntries(view.items.filter(item => item.forYou).map(item => [item.kind, item.action]));
  assert.deepEqual(actions, { brief: 'job-failed', delivery: 'validate', card: 'answer', task: 'your-task' }, 'a page with an open card is not a second « Répondre »: the card is');
  assert.ok(view.items.filter(item => !item.forYou).every(item => item.action === null), 'a row that only informs has no action');
  const { arrangeNouveau } = await import('../src/lib/nouveau');
  const { rows, groups } = arrangeNouveau(view.items.map(item => ({ ...item, seenAt: null })), new Set(), 'unseen', () => false);
  assert.deepEqual(rows.filter(item => item.relevance === 'you').map(item => item.kind), ['brief', 'delivery', 'card', 'page', 'task'], 'all five, newest first (pushed page included in bell)');
  assert.ok(rows.every(item => item.relevance !== 'activity'), 'agent activity is not in the main rows');
  const launch = groups.find(group => group.key === 'board:launch')!;
  assert.deepEqual(launch.sections.map(part => part.section), ['todo'], 'three headings at most, the empty ones left out');
});

test('#443 « À toi d’agir »: never cut by the 300-row cap; « Vu » and « Tout marquer vu » only grey a row whose action is open; it leaves when done', () => {
  const store = new Nouveau(new DatabaseSync(':memory:'), () => new Date(NOW));
  const his = row({ id: 'todo:his-old', title: 'His old task', owner: null, askedAt: new Date(NOW - 10 * 86_400_000).toISOString() });
  const many = store.snapshot(base({ asked: [...Array.from({ length: 320 }, (_, i) => row({ id: `todo:a${i}`, askedAt: at(1 + i) })), his] }));
  assert.equal(many.items.length, 300);
  assert.equal(many.items[0].id, 'added:todo:his-old', 'his task is in the GET, first, though 10 days old and past the cap');
  // « Vu » on an open card greys it; it stays. « Tout marquer vu » too. Answered, it leaves.
  const open = card({ id: 'input:open', askedAt: at(3) });
  const informs = row({ id: 'todo:informs', askedAt: at(4) });
  let view = store.snapshot(base({ cards: [open], asked: [informs] }));
  assert.deepEqual([view.unseen, view.unseenAll], [1, 2]);
  store.mark({ ids: ['card:input:open'] });
  view = store.snapshot(base({ cards: [open], asked: [informs] }));
  assert.deepEqual(view.items.map(item => [item.id, !!item.seenAt]), [['card:input:open', true], ['added:todo:informs', false]]);
  assert.deepEqual([view.unseen, view.unseenAll], [0, 1], 'the bell no longer counts it');
  store.mark({ all: true });
  view = store.snapshot(base({ cards: [open], asked: [informs] }));
  assert.deepEqual(view.items.map(item => item.id), ['card:input:open'], 'the informing row left; the open card stays, greyed');
  view = store.snapshot(base({ cards: [{ ...open, answer: { savedAt: at(1) } } as never], asked: [informs] }));
  assert.equal(view.items.length, 0, 'answered: it leaves');
  // A failed brief needs him until a later run of the same day ends well.
  const failed = { id: 'b1', date: '2026-11-18', at: at(30), status: 'failed' as const, count: 0 };
  assert.equal(store.snapshot(base({ briefs: [failed] }), new Date(NOW)).items.find(item => item.kind === 'brief')?.action, 'job-failed');
  const rerun = store.snapshot(base({ briefs: [failed, { id: 'b2', date: '2026-11-18', at: at(10), status: 'complete', count: 5 }] }));
  assert.ok(rerun.items.every(item => item.action === null), 'rerun: no « Job en échec » left');
});

test('#443 a failed brief or recall needs him only while it is the job\'s latest run; its title says the job, the day and how it ended', async () => {
  const store = new Nouveau(new DatabaseSync(':memory:'), () => new Date(NOW));
  const day = (d: number) => new Date(NOW - d * 86_400_000).toISOString();
  const failed = (id: string, d: number) => ({ id, date: day(d).slice(0, 10), at: day(d), status: 'failed' as const, count: 0 });
  // 18 Nov on his Board: old failures, and today's run went fine.
  const history = store.snapshot(base({ recalls: [failed('r12', 6), failed('r14', 4), failed('r17', 1), { id: 'r18', date: day(0).slice(0, 10), at: at(60), status: 'complete', count: 3 }] }));
  assert.equal(history.items.filter(item => item.forYou).length, 0, 'no « pour toi » for old failures');
  assert.ok(history.items.every(item => item.action === null));
  // A failed run today, with no later run: it needs him.
  const today = store.snapshot(base({ recalls: [failed('r17', 1), { ...failed('r18', 0), at: at(30) }], briefs: [failed('b16', 2), { id: 'b18', date: day(0).slice(0, 10), at: at(40), status: 'complete', count: 9 }] }));
  assert.deepEqual(today.items.filter(item => item.forYou).map(item => [item.kind, item.action]), [['recall', 'job-failed']]);
  // The title: never a bare date.
  const { nouveauFr } = await import('../src/i18n/nouveau.fr');
  const { nouveauEn } = await import('../src/i18n/nouveau.en');
  assert.equal(nouveauFr.jobTitle('brief', '2026-11-17', 'échec'), 'Point du matin du 17/11 : échec');
  assert.equal(nouveauFr.jobTitle('recall', '2026-11-17', 'interrompu'), 'Rappel du travail du 17/11 : interrompu');
  assert.equal(nouveauEn.jobTitle('brief', '2026-11-17', 'failed'), 'Morning brief, 17 Nov: failed');
});

/* The safety net (#111), as #443 fixes it. The same fixture as tests/page-go.test.ts. */
const ORIGIN = 'http://127.0.0.1:47831';
const writer = randomUUID();
const page = { project: 'none', purpose: 'decide', origin: 'work', reason: 'asked', html: '<!doctype html><html><body><h1>Sample layout</h1><p>Two layouts.</p></body></html>' };
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'nouveau-'));
  mkdirSync(join(root, 'learning'), { recursive: true });
  const store = new BoardStore(join(root, 'board.sqlite'));
  const service = new BoardService({ home: root, dataDir: root, port: 47831, demo: false, config: { sessionRoots: [], personal: { learningRoot: join(root, 'learning'), agentsEnabled: false, reader: { enabled: false } } } }, store);
  service.github.forView = async () => ({ tickets: [], project: {}, statuses: [], fetchedAt: new Date().toISOString(), stale: false }) as never;
  let token = ((service.inputCredential as unknown as { token: Buffer | null }).token)?.toString('hex');
  if (!token) { token = randomBytes(32).toString('hex'); writeFileSync(service.inputCredential.file, JSON.stringify({ url: ORIGIN, token })); }
  const app = createApi(service);
  service.cleanupStalePageGo();
  const publish = async (input: Record<string, unknown>) => {
    const response = await app.request(`${ORIGIN}/artifact-api/publish`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ source: { provider: 'claude', sessionId: writer, path: null }, input: { ...page, ...input } }) });
    const text = await response.text(); assert.equal(response.status, 200, text); return JSON.parse(text);
  };
  const creator = { sessionId: `claude:${writer}`, parent: writer, toolUseId: 'toolu_synthetic', attribution: 'confirmed-transcript' as const };
  return { service, publish, creator, async close() {
    service.workflowSettings.stop(); service.inputDelivery.stop(); service.workDelivery.stop(); service.channel.stop();
    await Promise.all([service.questionAnswers.shutdown(), service.personalAgents.shutdown(), service.personalAgentInputs.shutdown(), service.personalReaderJobs.shutdown(), service.nightBlockRoutine.shutdown()]);
    store.close(); rmSync(root, { recursive: true, force: true });
  } };
}
const later = (f: ReturnType<typeof fixture>, id: string) => Date.parse(f.service.pages.get(id).createdAt) + PAGE_GO_AFTER_MS + 1000;

test('#443 safety net: it skips a replaced page, a page published with reason question, and a page a card names in ticket.page', async () => {
  const f = fixture();
  try {
    // 18 Nov 16:03: two pages replaced by a third, whose card he answered, still got « Waiting for your go ».
    const old = await f.publish({ title: 'Sample layout, first draft' });
    const replacing = await f.publish({ title: 'Sample layout, two choices', replaces: old.id });
    const answered = f.service.attention.ask(f.creator, { requestId: randomUUID(), document: { schema: 'board.question/1', format: 'open', purpose: 'decision', title: 'Pick a layout', ask: 'Which one?',
      accepts: { text: true }, context: [{ type: 'text', md: `See [the page](${ORIGIN}/artifacts/${replacing.id}).` }] } });
    f.service.attention.answer(answered.id, { requestId: randomUUID(), revision: answered.revision, contentHash: answered.contentHash, route: 'tool-response', text: 'The second.' });
    assert.deepEqual(f.service.sweepPageGo(later(f, old.id)), [], 'a replaced page is not asked; the replacing page has an answered card');
    // Published to put a question in context: its own card follows.
    const forQuestion = await f.publish({ title: 'Sample question context', reason: 'question' });
    assert.deepEqual(f.service.sweepPageGo(later(f, forQuestion.id)), []);
    // A card that names the page by its id in ticket.page (no /artifacts/ link in its text).
    const named = await f.publish({ title: 'Sample named page' });
    f.service.attention.ask(f.creator, { requestId: randomUUID(), document: { schema: 'board.question/1', format: 'open', purpose: 'decision', title: 'Named', ask: 'Go?', accepts: { text: true },
      ticket: { mode: 'design', subject: 'Sample', goal: 'Pick one.', answerUse: 'The build.', page: named.id } } });
    assert.equal(f.service.pageHasCard(named.id), true);
    assert.deepEqual(f.service.sweepPageGo(later(f, named.id)), []);
  } finally { await f.close(); }
});

test('#443 safety net: the « Waiting for your go » card on a decision page always has options', async () => {
  const f = fixture();
  try {
    const published = await f.publish({ title: 'Sample decision without a card' });
    const [id] = f.service.sweepPageGo(later(f, published.id));
    assert.ok(id);
    const net = f.service.attention.get(id);
    assert.equal(net.document?.format, 'choose');
    assert.deepEqual(net.document?.options?.map(option => option.id), ['go', 'not-yet']);
    assert.equal(net.document?.accepts.text, true, 'his words still go with it');
    // A choice alone is a valid answer, and reaches the creator.
    const answered = f.service.attention.answer(id, { requestId: randomUUID(), revision: net.revision, contentHash: net.contentHash, route: 'tool-response', choice: 'go' });
    assert.equal(answered.answer?.deliveredTo, `claude:${writer}`);
  } finally { await f.close(); }
});

test('#508 relevance: each kind is for him, to read, or agent activity; the bell counts only what is for him', () => {
  const store = new Nouveau(new DatabaseSync(':memory:'), () => new Date(NOW));
  const ticketRef = { id: 'github:example/sample#41', number: 41, title: 'Sample export', url: 'https://github.com/example/sample/issues/41', slot: null };
  const view = store.snapshot(base({
    asked: [
      row({ id: 'todo:his', title: 'His task', owner: null, askedAt: at(30) }),
      row({ id: 'todo:agent', title: 'Agent task', askedAt: at(29) }),
      row({ id: 'todo:closed', title: 'Closed task', state: 'done', doneAt: at(28), askedAt: at(40) } as never),
      row({ id: ticketRef.id, kind: 'ticket', title: 'Filed ticket', ticketId: ticketRef.id, ticket: ticketRef, askedAt: at(27), owner: undefined }),
    ],
    entries: [entry({ key: 'page:none', id: 'none', title: 'Undeclared page' }), entry({ key: 'page:nothing', id: 'nothing', title: 'Needs nothing', needs: 'nothing' } as never),
      entry({ key: 'page:read', id: 'read', title: 'Needs reading', needs: 'read' } as never), entry({ key: 'page:decide', id: 'decide', title: 'Needs a decision', needs: 'decide' } as never),
      entry({ key: 'page:card', id: 'card', title: 'Has a card', needs: 'answer', openCards: [{ id: 'input:x' }] } as never)],
    cards: [card({})],
    replies: [{ id: 'n1', pageId: 'read', store: 'page', createdAt: at(9), text: 'Because.' } as never],
    deliveries: [{ requestId: 'd1', ticketId: 't1', at: at(2), summary: 'To validate.' } as never, { requestId: 'd2', ticketId: 't2', at: at(1), summary: 'Validated.' } as never],
    ticketLane: id => id === 't1' ? 'review' : 'done',
    briefs: [{ id: 'b1', date: '2026-11-18', at: at(6), status: 'failed', count: 0 }],
    recalls: [{ id: 'r1', date: '2026-11-18', at: at(7), status: 'complete', count: 2 }],
    merges: [{ requestId: 'm1', ticketId: 't1', projectId: 'p', prUrl: 'https://github.com/example/sample/pull/9', from: 'In progress', to: 'To validate', claimedAt: at(8), finishedAt: null, state: 'claimed', result: null } as never],
  }));
  const rel = Object.fromEntries(view.items.map(item => [item.title.startsWith('example') ? item.id : item.title || item.kind, item.relevance]));
  assert.equal(rel['His task'], 'you');
  assert.equal(rel['Agent task'], 'activity', 'a task an agent added for itself');
  assert.equal(rel['Closed task'], 'activity', 'a task an agent closed');
  assert.equal(rel['#41 Filed ticket'], 'activity', 'a ticket an agent filed');
  assert.equal(rel['Undeclared page'], 'you', '#722: every pushed page without an open card counts in the bell');
  assert.equal(rel['Needs nothing'], 'you', '#722: even a page deferred to needs=nothing counts in the bell when pushed');
  assert.equal(rel['Needs reading'], 'you');
  assert.equal(rel['Needs a decision'], 'you');
  assert.equal(rel['Has a card'], 'activity', 'its open card is the row for him');
  assert.deepEqual(view.items.filter(item => item.kind === 'delivery').map(item => [item.id, item.relevance]), [['delivery:d1', 'you'], ['delivery:d2', 'activity']].sort(), 'only the delivery to validate is for him');
  assert.equal(view.items.find(item => item.kind === 'card')!.relevance, 'you');
  assert.equal(view.items.find(item => item.kind === 'reply')!.relevance, 'you', 'an agent\'s answer to his note: he waits for it');
  assert.equal(view.items.find(item => item.kind === 'brief')!.relevance, 'you', 'a failed job');
  assert.equal(view.items.find(item => item.kind === 'recall')!.relevance, 'activity', 'a job that ran fine');
  assert.equal(view.items.find(item => item.kind === 'merged')!.relevance, 'activity');
});

test('#508 the badge: 20 agent rows and 2 for him show 2; « Tout marquer vu » shows 0; a new agent ticket keeps 0 and adds 1 to activity', () => {
  const store = new Nouveau(new DatabaseSync(':memory:'), () => new Date(NOW));
  const agentRows = Array.from({ length: 20 }, (_, i) => row({ id: `todo:a${i}`, title: `Agent step ${i}`, askedAt: at(20 + i) }));
  const his = [row({ id: 'todo:h1', title: 'His first', owner: null, askedAt: at(5) }), row({ id: 'todo:h2', title: 'His second', owner: null, askedAt: at(4) })];
  const ticketRef = (n: number) => ({ id: `github:example/sample#${n}`, number: n, title: `Filed ${n}`, url: `https://github.com/example/sample/issues/${n}`, slot: null });
  const sources = base({ asked: [...agentRows, ...his] });
  const first = store.snapshot(sources);
  assert.deepEqual([first.unseen, first.unseenAll], [2, 22]);
  assert.equal(first.items.filter(item => item.relevance === 'activity').length, 20);
  store.mark({ all: true });
  const marked = store.snapshot(sources);
  assert.deepEqual([marked.unseen, marked.unseenAll], [0, 0]);
  // An agent files a ticket after the mark: the bell stays 0, activity shows 1.
  const filed = ticketRef(77);
  const later = new Nouveau((store as unknown as { db: DatabaseSync }).db, () => new Date(NOW + 60_000));
  const after = later.snapshot({ ...sources, asked: [...sources.asked, row({ id: filed.id, kind: 'ticket', title: filed.title, ticketId: filed.id, ticket: filed, askedAt: new Date(NOW + 30_000).toISOString(), owner: undefined })] }, new Date(NOW + 60_000));
  assert.deepEqual([after.unseen, after.unseenAll], [0, 1]);
  assert.deepEqual(after.items.filter(item => !item.seenAt).map(item => item.relevance), ['activity']);
});

test('#722 every pushed artifact (HTML page with/without needs, past 3/day budget, and native document) counts in the bell and pokes live listeners', async () => {
  const f = fixture();
  let liveEvents = 0;
  const off = f.service.onNouveauChange(() => { liveEvents += 1; });
  try {
    // Establish initial fingerprint before pushes.
    await f.service.pokeNouveau(true);
    const eventsBefore = liveEvents;
    // Publish 4 HTML artifacts: 3 with needs='read', 1 past the 3/day budget (deferred to needs='nothing'), plus 1 with no needs field at all.
    await f.publish({ title: 'Artifact One', needs: 'read' });
    await f.publish({ title: 'Artifact Two', needs: 'read' });
    await f.publish({ title: 'Artifact Three', needs: 'read' });
    const deferred = await f.publish({ title: 'Artifact Four Past Budget', needs: 'read' });
    assert.equal(deferred.attention?.status, 'deferred', 'Today reading-head budget still caps at 3/day');
    await f.publish({ title: 'Artifact Five No Needs' });
    // Publish a native document via /artifact-api/document.
    const token = ((f.service.inputCredential as unknown as { token: Buffer | null }).token)!.toString('hex');
    const app = createApi(f.service);
    const docResp = await app.request(`${ORIGIN}/artifact-api/document`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        source: { provider: 'claude', sessionId: writer },
        input: {
          action: 'publish',
          title: 'Native Document Six',
          project: 'none',
          topics: ['architecture'],
          purpose: 'explain',
          origin: 'work',
          summary: 'A pushed native document.',
          document: { schema: 'master-board.document/1', lang: 'fr', blocks: [{ id: 'b1', type: 'text', markdown: 'Contenu clair.' }] },
        },
      }),
    });
    assert.equal(docResp.status, 200, await docResp.text());
    await f.service.pokeNouveau(true);
    const snap = await f.service.nouveauSnapshot();
    const titles = new Map(snap.items.map(item => [item.title, item]));
    for (const title of ['Artifact One', 'Artifact Two', 'Artifact Three', 'Artifact Four Past Budget', 'Artifact Five No Needs', 'Native Document Six']) {
      const item = titles.get(title);
      assert.ok(item, `${title} must appear in Nouveau`);
      assert.equal(item.relevance, 'you', `${title} must be relevance=you so it appears in the top-right bell`);
      assert.equal(item.seenAt, null, `${title} must start unseen`);
    }
    assert.equal(titles.get('Native Document Six')!.kind, 'document');
    assert.equal(snap.unseen, 6, 'all 6 pushed artifacts increment the top-right bell badge');
    assert.ok(liveEvents > eventsBefore, 'pushing artifacts triggers live nouveau updates');
  } finally {
    off();
    await f.close();
  }
});
