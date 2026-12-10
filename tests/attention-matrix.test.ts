import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MATRIX_GROUPS, matrixGroup, matrixValues } from '../shared/attention-matrix';
import { compareRequestMatrix, type QuestionDocument } from '../shared/attention';
import { AttentionStore, QuestionSchema } from '../server/attention';
import { CatalogueNeeds } from '../server/catalogue-needs';
import { BoardStore } from '../server/store';
import { PageStore } from '../server/page-store';
import { ArtifactStore } from '../server/artifacts';
import { buildEntries } from '../server/catalogue';
import { DEFAULT_LIBRARY_DISPLAY, displaySort } from '../src/lib/libraryDisplay';
import { ticketDocument } from '../scripts/ticket-question.mjs';

const caller = { sessionId: 'claude:sample-author', parent: 'sample-author', toolUseId: 'sample-tool', attribution: 'connection' as const };
const coach = { provider: 'claude' as const, sessionId: 'sample-coach', role: 'coach' as const };
const doc: QuestionDocument = { schema: 'board.question/1', format: 'open', purpose: 'decision', title: 'Sample setting', ask: 'Describe the sample setting.', accepts: { text: true } };
const pageInput = { id: 'sample-page', title: 'Sample page', project: 'none', purpose: 'decide' as const, origin: 'work' as const, html: '<html><body>Sample page</body></html>' };
const source = { provider: 'claude' as const, sessionId: 'sample-author', path: null };

test('cards use independent defaults without rewriting old content or its hash', () => {
  const db = new BoardStore(':memory:');
  try {
    const store = new AttentionStore(db.db);
    const decision = store.ask(caller, { requestId: randomUUID(), document: doc });
    assert.deepEqual([decision.importance, decision.learning], ['important', 'low']);
    const practice = store.ask(caller, { requestId: randomUUID(), document: { ...doc, purpose: 'practice' } });
    assert.deepEqual([practice.importance, practice.learning], ['not-important', 'high']);
    const plain = store.ask(caller, { requestId: randomUUID(), question: 'Describe the sample.' });
    assert.deepEqual([plain.importance, plain.learning], ['important', 'low'], 'the existing card contract calls a plain question a blocker');
    const linked = store.ask(caller, { requestId: randomUUID(), question: 'Describe /artifacts/sample-page.' });
    assert.deepEqual([linked.importance, linked.learning], ['not-important', 'high'], 'a plain page-linked question is participation');
    const payload = () => (db.db.prepare('SELECT payload FROM input_requests WHERE id=?').get(decision.id) as { payload: string }).payload;
    const before = payload();
    assert.equal(store.get(decision.id).contentHash, decision.contentHash);
    assert.equal(store.list().find(card => card.id === decision.id)?.importance, 'important');
    assert.equal(payload(), before, 'reading defaults never migrates saved question content');
    assert.equal(QuestionSchema.safeParse({ ...doc, importance: 'urgent' }).success, false);
    assert.equal(QuestionSchema.safeParse({ ...doc, learning: 'medium' }).success, false);
  } finally { db.close(); }
});

test('ticket tools accept proposals; blockers and participation receive the specified defaults', () => {
  const ticket = { stakes: 'blocker', mode: 'design', subject: 'sample setting', title: doc.title, ask: doc.ask,
    goal: 'Choose a sample setting.', answerUse: 'Set the sample default.', competence: 'core:system-design' };
  const db = new BoardStore(':memory:');
  try {
    const store = new AttentionStore(db.db);
    const ask = (raw: unknown) => store.ask(caller, { requestId: randomUUID(), document: ticketDocument(raw) });
    const blocker = ask(ticket), participation = ask({ ...ticket, stakes: 'participation' });
    assert.deepEqual([blocker.importance, blocker.learning], ['important', 'low']);
    assert.deepEqual([participation.importance, participation.learning], ['not-important', 'high']);
    const explicit = ask({ ...ticket, importance: 'not-important', learning: 'high' });
    assert.deepEqual([explicit.importance, explicit.learning], ['not-important', 'high']);
    assert.throws(() => ticketDocument({ ...ticket, importance: 'urgent' }));
  } finally { db.close(); }
});

test('Coach overrides survive author revisions, answers, and a reopened store', () => {
  const db = new BoardStore(':memory:');
  try {
    const ranks = new CatalogueNeeds(db.db);
    const store = new AttentionStore(db.db, undefined, undefined, undefined, id => ranks.get(id));
    const card = store.ask(caller, { requestId: randomUUID(), document: doc });
    ranks.rank({ key: card.id, rank: 2, reason: 'Study this later.', importance: 'not-important', learning: 'high' }, coach);
    assert.equal(store.get(card.id).contentHash, card.contentHash, 'a Coach change is not an authored revision');
    const revised = store.revise(card.id, caller, card.revision, { ...doc, importance: 'important', learning: 'low', ask: 'Describe the revised sample setting.' });
    assert.deepEqual([revised.importance, revised.learning], ['not-important', 'high']);
    ranks.rank({ key: card.id, rank: 1, reason: 'Read this first in its group.' }, coach);
    const answered = store.answer(card.id, { requestId: randomUUID(), revision: revised.revision, contentHash: revised.contentHash, route: 'tool-response', text: 'Use the sample.' });
    assert.deepEqual([answered.importance, answered.learning, answered.priority?.rank], ['not-important', 'high', 1]);
    const reopened = new AttentionStore(db.db, undefined, undefined, undefined, id => new CatalogueNeeds(db.db).get(id));
    assert.deepEqual([reopened.get(card.id).importance, reopened.get(card.id).learning], ['not-important', 'high']);
  } finally { db.close(); }
});

test('page defaults and explicit values persist without adding versions or read receipts', () => {
  const root = mkdtempSync(join(tmpdir(), 'board-matrix-pages-'));
  try {
    const pages = new PageStore(root);
    pages.publish(pageInput, source);
    assert.deepEqual([pages.get(pageInput.id).importance, pages.get(pageInput.id).learning], ['important', 'low']);
    pages.publish({ ...pageInput, importance: 'not-important', learning: 'high' }, source);
    pages.publish(pageInput, source);
    const reopened = new PageStore(root).get(pageInput.id);
    assert.deepEqual([reopened.importance, reopened.learning, reopened.versionCount, reopened.read], ['not-important', 'high', 1, false]);
    const index = readFileSync(join(root, 'pages/index.json'), 'utf8');
    pages.list();
    assert.equal(readFileSync(join(root, 'pages/index.json'), 'utf8'), index);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('registered documents carry the fields and use teaching defaults', () => {
  const root = mkdtempSync(join(tmpdir(), 'board-matrix-artifacts-')), db = new BoardStore(':memory:');
  try {
    const bundle = join(root, 'bundle'); mkdirSync(bundle); writeFileSync(join(bundle, 'index.html'), '<h1>Sample</h1>');
    const store = new ArtifactStore(db.db, { home: root, dataDir: join(root, 'data'), port: 0, demo: true, config: { sessionRoots: [] } });
    const manifest = { schema: 'master-board.artifact/1', id: 'sample-document', title: 'Sample document', kind: 'explanation', summary: 'Sample.', entry: 'index.html', creator: null, links: [], conceptIds: [], questions: [], purpose: 'teach' };
    const first = store.register(manifest, bundle).artifact;
    assert.deepEqual([first.importance, first.learning], ['not-important', 'high']);
    const changed = store.register({ ...manifest, importance: 'important', learning: 'low' }, bundle).artifact;
    assert.deepEqual([changed.importance, changed.learning], ['important', 'low']);
    assert.equal(store.summary(first.id).importance, 'important');
  } finally { db.close(); rmSync(root, { recursive: true, force: true }); }
});

test('the Inbox uses four fixed groups before rank or time; the Library sorts by the chosen column only (#443)', () => {
  const root = mkdtempSync(join(tmpdir(), 'board-matrix-order-')), db = new BoardStore(':memory:');
  try {
    const pages = new PageStore(root), store = new AttentionStore(db.db);
    const values = [
      { importance: 'important', learning: 'high' }, { importance: 'important', learning: 'low' },
      { importance: 'not-important', learning: 'high' }, { importance: 'not-important', learning: 'low' },
    ] as const;
    const cards = values.map((fields, i) => {
      pages.publish({ ...pageInput, id: `sample-${i}`, title: `Sample ${3 - i}`, ...fields }, source);
      return store.ask(caller, { requestId: randomUUID(), document: { ...doc, ...fields } });
    });
    const rows = buildEntries({ pages: pages.list(), artifacts: [], paths: [], requests: [], tickets: [], facts: new Map() });
    // #443 (owner, 18 Nov 2026): the importance × learning grouping left the Library. Titles run Sample 3 … Sample 0, so
    // a title sort reverses the matrix order: the column decides, not the group.
    assert.deepEqual(displaySort(rows.reverse(), { ...DEFAULT_LIBRARY_DISPLAY, sort: 'title', dir: 'asc' }, () => '').map(matrixGroup), [...MATRIX_GROUPS].reverse());
    assert.deepEqual(cards.reverse().sort(compareRequestMatrix).map(matrixGroup), MATRIX_GROUPS);
    const second = { ...cards[0], priority: { rank: 1, reason: 'Sample.', at: '', by: coach } };
    const first = { ...cards[0], id: 'sample-first', priority: { rank: 2, reason: 'Sample.', at: '', by: coach } };
    assert.deepEqual([first, second].sort(compareRequestMatrix).map(card => card.priority?.rank), [1, 2]);
    assert.deepEqual(matrixValues({}), { importance: 'not-important', learning: 'low' });
  } finally { db.close(); rmSync(root, { recursive: true, force: true }); }
});
