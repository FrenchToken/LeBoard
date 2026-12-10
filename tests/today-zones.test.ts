import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { BoardStore } from '../server/store';
import { AttentionStore, QuestionSchema } from '../server/attention';
import { TodayService, todayNowItem } from '../server/today';
import { PageNotes } from '../server/page-notes';
import { NewsStore } from '../server/news-store';
import { WorkBriefStore } from '../server/work-brief-store';
import { createApi } from '../server/app';
import type { BoardService } from '../server/service';
import type { InputRequest, QuestionDocument } from '../shared/attention';
import type { CalendarEvent, CalendarSnapshot } from '../shared/calendar';
import type { CatalogueEntry } from '../shared/catalogue';
import type { MergeCatchUp } from '../shared/work-reconcile';
import type { TodayJobResult, TodaySnapshot } from '../shared/today';
import { mergeTodaySnapshot } from '../src/lib/todayZones';
import { en } from '../src/i18n/en';
import { fr } from '../src/i18n/fr';

const NOW = '2026-11-06T12:00:00.000Z';
const document = (over: Partial<QuestionDocument> = {}): QuestionDocument => ({
  schema: 'board.question/1', purpose: 'decision', format: 'choose', title: 'Synthetic retry limit',
  comesFrom: 'Finish the synthetic upload.', standsNow: 'The two limits are ready to compare.',
  ask: 'Which retry limit should the upload use?', accepts: { text: true },
  options: [{ id: 'one', label: 'One try' }, { id: 'two', label: 'Two tries' }], ...over,
});
const metadata = (over = {}): NonNullable<QuestionDocument['ticket']> => ({
  mode: 'design', subject: 'Synthetic upload', goal: 'Choose a retry limit.', answerUse: 'Choose the limit.', competence: 'core:system-design', ...over,
});
const page = (id: string, at = NOW, over: Partial<CatalogueEntry> = {}): CatalogueEntry => ({
  key: `page:${id}`, store: 'page', id, title: `Synthetic page ${id}`, summary: '', at, createdAt: at, url: `/artifacts/${id}`,
  space: 'work', subject: { id: 'upload', title: 'Upload', ticketRef: null }, tier: 'main', kind: 'explanation', reason: 'explanation',
  line: id, startHere: false, read: false, fresh: 'new', opens: 0, lastOpenedAt: null, rating: null, hasVideo: false, ticket: null,
  subjectTicket: null, otherTicketRefs: [], pullRequests: [], creator: null, openCards: [], replacedBy: null, order: null, answered: 0,
  isLesson: false, opensInLearn: false, private: false, lenses: ['work'], topics: [], domains: [], project: null, purpose: null, origin: null, lead: null, ...over,
});
const event = (id: string, start: string, over: Partial<CalendarEvent> = {}): CalendarEvent => ({
  id, calendarId: 'board', source: 'board', title: 'Synthetic appointment', start, end: null, allDay: false, due: null,
  type: null, state: 'planned', sourceState: null, revision: '1', link: null, editableBy: [], editableFields: [], reminders: [], externalLink: null,
  provenance: { sourceId: id, label: 'Board', observedAt: NOW, conversationId: null, messageId: null, commandId: null }, ...over,
});
function fixture(t: test.TestContext) {
  const store = new BoardStore(':memory:');
  t.after(() => store.close());
  const attention = new AttentionStore(store.db);
  const notes = new PageNotes(store.db, () => state.time);
  const news = new NewsStore(store.db), recall = new WorkBriefStore(store.db);
  const state = { time: NOW, requests: null as InputRequest[] | null, pages: [] as CatalogueEntry[], events: [] as CalendarEvent[],
    moves: [] as MergeCatchUp[], news: [] as TodayJobResult[], recall: [] as TodayJobResult[], calendarDown: false, pagesDown: false };
  const today = new TodayService(store.db, {
    requests: () => state.requests ?? attention.list(), catalogue: async () => {
      if (state.pagesDown) throw Error('Synthetic unavailable page source');
      return { entries: state.pages, paths: [] };
    },
    calendar: async () => {
      if (state.calendarDown) throw Error('Synthetic unavailable calendar');
      return { events: state.events } as CalendarSnapshot;
    },
    moves: () => state.moves, comments: (since, through) => notes.answeredComments(since, through),
    news: () => state.news, recall: () => state.recall,
  }, () => new Date(state.time));
  function ask(over: Partial<QuestionDocument> = {}) {
    return attention.ask({ sessionId: 'claude:synthetic-worker', parent: 'synthetic-worker', toolUseId: randomUUID(), attribution: 'connection' },
      { requestId: randomUUID(), document: document(over) });
  }
  return { store, attention, notes, news, recall, state, today, ask };
}

test('Today returns the four zones in order, ranks cards, and shows three of five', async t => {
  const f = fixture(t);
  const practice = f.ask({ purpose: 'practice', format: 'predict', options: undefined, estimatedMinutes: 2 });
  const design = f.ask({ ticket: metadata({ stakes: 'participation', page: '/artifacts/design' }) });
  const blocker = f.ask({ ticket: metadata({ stakes: 'blocker' }) });
  const plainDecision = f.ask();
  const secondPractice = f.ask({ purpose: 'practice', format: 'open', options: undefined });
  f.state.requests = [practice, design, blocker, secondPractice, plainDecision];
  const view = await f.today.snapshot();
  assert.deepEqual(Object.keys(view).slice(0, 4), ['now', 'today', 'sinceLastVisit', 'doneToday']);
  assert.deepEqual(view.now.items.map(item => item.request.id), [blocker.id, plainDecision.id, design.id]);
  assert.equal(view.now.more, 2);
  assert.equal(en.today.zones.more(view.now.more), '2 more');
  assert.equal(view.now.inboxUrl, '/inbox');
  f.state.requests = [practice, design, blocker];
  assert.deepEqual((await f.today.snapshot()).now.items.map(item => item.request.id), [blocker.id, design.id, practice.id]);
  assert.equal(f.today.lastVisitAt(), null, 'GET never records a visit');
});

test('matrix labels and agent state come from the card fields, including parts', t => {
  const f = fixture(t);
  const decision = f.ask({ options: [{ id: 'a', label: 'A', recommended: { reason: 'Synthetic reason' } }, { id: 'b', label: 'B' }] });
  assert.equal(todayNowItem(decision).matrixCell, 'decision');
  assert.equal(todayNowItem(decision).agentState, 'has-view');
  assert.equal(todayNowItem(f.ask()).agentState, 'unsure');
  const design = f.ask({ ticket: metadata({ stakes: 'participation', page: '/artifacts/diagram' }) });
  assert.equal(todayNowItem(design).matrixCell, 'design');
  const practice = f.ask({ purpose: 'practice', format: 'predict', options: undefined, estimatedMinutes: 4 });
  const prediction = todayNowItem(practice);
  assert.equal(prediction.matrixCell, 'prediction');
  assert.equal(en.today.zones.matrix.prediction(prediction.minutes!), 'Prediction · 4 minutes');
  assert.equal(fr.today.zones.matrix.prediction(4), 'Prédiction · 4 minutes');
  practice.document!.estimatedMinutes = undefined;
  assert.equal(todayNowItem(practice).matrixCell, null, 'a missing duration is never guessed for a matrix label');
  const legacy = { ...decision, document: null };
  assert.equal(todayNowItem(legacy).matrixCell, null);
  assert.equal(todayNowItem(legacy).agentState, null);
  const parts = f.ask({ options: undefined, parts: [
    { id: 'a', ask: 'Keep the first limit?', options: [{ id: 'yes', label: 'Yes', recommended: { reason: 'Synthetic reason' } }, { id: 'no', label: 'No' }] },
    { id: 'b', ask: 'Keep the second limit?' },
  ] });
  assert.equal(todayNowItem(parts).agentState, 'has-view');
  assert.equal(todayNowItem(parts).choices, 2);
  assert.equal(todayNowItem(design, page('diagram', NOW, { space: 'private' })).private, true);
  assert.equal(QuestionSchema.parse(document({ estimatedMinutes: 3 })).estimatedMinutes, 3);
  assert.throws(() => QuestionSchema.parse(document({ estimatedMinutes: 0 })));
});

test('the Coach orders cards inside their matrix cell, without moving practice above decisions', async t => {
  const f = fixture(t), a = f.ask(), b = f.ask(), practice = f.ask({ purpose: 'practice', format: 'open', options: undefined });
  const ranked = (request: InputRequest, rank: number) => page(request.id, NOW, {
    openCards: [{ id: request.id, title: 'Synthetic', stakes: null, step: null, askedAt: NOW }],
    priority: { rank, reason: 'Synthetic order', by: { role: 'coach', provider: 'claude', sessionId: 'synthetic' }, at: NOW },
  });
  f.state.pages = [ranked(a, 2), ranked(b, 1), ranked(practice, 0)];
  assert.deepEqual((await f.today.snapshot()).now.items.map(item => item.request.id), [b.id, a.id, practice.id]);
});

test('Since your last visit uses the stored time, sorts newest first, and caps at eight', async t => {
  const f = fixture(t);
  f.state.time = '2026-11-06T09:00:00.000Z';
  assert.equal(f.today.visit((await f.today.snapshot()).visitThrough!).visitedAt, f.state.time);
  f.state.time = NOW;
  f.state.pages = [page('old', '2026-11-06T08:59:00.000Z'), page('boundary', '2026-11-06T09:00:00.000Z'),
    ...Array.from({ length: 10 }, (_, i) => page(`new-${i}`, `2026-11-06T10:${String(i).padStart(2, '0')}:00.000Z`)),
    page('future', '2026-11-06T13:00:00.000Z')];
  const view = await f.today.snapshot();
  assert.equal(view.lastVisitAt, '2026-11-06T09:00:00.000Z');
  assert.equal(view.sinceLastVisit.length, 8);
  assert.deepEqual(view.sinceLastVisit.map(item => item.title), Array.from({ length: 8 }, (_, i) => `Synthetic page new-${9 - i}`));
  assert.equal(f.today.lastVisitAt(), view.lastVisitAt);
  f.today.visit(view.visitThrough!);
  assert.equal((f.store.db.prepare('SELECT count(*) n FROM today_visit').get() as { n: number }).n, 1);
});

test('the first visit uses 24 hours; refresh keeps its visible changes after the visit write', async t => {
  const f = fixture(t);
  f.state.pages = [page('outside', '2026-11-05T11:59:00.000Z'), page('boundary', '2026-11-05T12:00:00.000Z'), page('inside', '2026-11-05T12:01:00.000Z')];
  const initial = await f.today.snapshot();
  assert.equal(initial.lastVisitAt, null);
  assert.equal(initial.sinceLastVisit.length, 1);
  f.today.visit(initial.visitThrough!);
  const next = await f.today.snapshot();
  assert.equal(next.sinceLastVisit.length, 0);
  const visible = mergeTodaySnapshot(initial, next);
  assert.deepEqual(visible.sinceLastVisit, initial.sinceLastVisit);
  assert.equal(visible.lastVisitAt, null);
});

test('a snapshot with a failed source never moves the visit, so its unseen changes come back', async t => {
  const f = fixture(t);
  f.state.time = '2026-11-06T09:00:00.000Z';
  f.today.visit((await f.today.snapshot()).visitThrough!);
  f.state.pages = [page('missed', '2026-11-06T10:00:00.000Z')];
  f.state.time = NOW;
  f.state.pagesDown = true;
  const broken = await f.today.snapshot();
  assert.deepEqual(broken.unavailable, ['pages']);
  assert.equal(broken.visitThrough, null, 'no visit bound while a source failed');
  assert.throws(() => f.today.visit(broken.generatedAt), /TODAY_VISIT_UNKNOWN_BOUND/);
  assert.equal(f.today.lastVisitAt(), '2026-11-06T09:00:00.000Z');
  f.state.time = '2026-11-06T12:05:00.000Z';
  f.state.pagesDown = false;
  const back = await f.today.snapshot();
  assert.deepEqual(back.sinceLastVisit.map(change => change.title), ['Synthetic page missed']);
  f.state.calendarDown = true;
  assert.equal((await f.today.snapshot()).visitThrough, null, 'a calendar failure also keeps the bound');
  f.state.calendarDown = false;
  assert.equal(f.today.visit(back.visitThrough!).visitedAt, '2026-11-06T12:05:00.000Z', 'the visit ends at the snapshot shown');
});

test('calendar entries and timed agent slots stay in time order, on the Paris day', async t => {
  const f = fixture(t);
  f.state.time = '2026-11-06T23:30:00.000Z'; // Already 7 November in Paris.
  f.state.events = [event('routine:late', '2026-11-07T18:00:00+01:00', { source: 'routine' }),
    event('board:early', '2026-11-06T23:15:00Z'), event('trial:recall', '2026-11-07T15:30:00+01:00', { source: 'trial' }),
    event('board:old', '2026-11-06T22:30:00Z'), event('board:proposed', '2026-11-07T08:00:00+01:00', { state: 'proposed' })];
  const view = await f.today.snapshot();
  assert.equal(view.today.day, '2026-11-07');
  assert.deepEqual(view.today.events.map(item => item.id), ['board:early', 'trial:recall', 'routine:late']);
  f.state.events = [];
  assert.deepEqual((await f.today.snapshot()).today.events, []);
  f.state.calendarDown = true;
  assert.equal((await f.today.snapshot()).today.available, false, 'an unavailable source is not an empty day');
});

test('Done today contains actual answers on the Paris day, and excludes dismissals', async t => {
  const f = fixture(t), answered = f.ask(), chat = f.ask(), old = f.ask(), dismissed = f.ask();
  f.state.requests = [
    { ...answered, answer: { savedAt: '2026-11-05T23:30:00.000Z' } as InputRequest['answer'] },
    { ...chat, chatAnswer: { at: '2026-11-06T10:00:00.000Z', text: 'Keep it.', nativeMessageId: 'm', linkedAt: NOW, revision: 1 } },
    { ...old, conversationAnswer: { at: '2026-11-05T22:30:00.000Z', text: 'A', callId: 'c' } },
    { ...dismissed, closed: { at: NOW, by: 'user' } },
  ];
  assert.deepEqual((await f.today.snapshot()).doneToday.map(item => item.request.id), [chat.id, answered.id]);
});

test('activity includes confirmed ticket moves, merged PRs, replies, and the exact job status', async t => {
  const f = fixture(t);
  f.state.time = '2026-11-06T08:00:00.000Z';
  const root = f.notes.create('diagram', { requestId: randomUUID(), pageVersion: 1, kind: 'comment', text: 'Explain the synthetic limit.' }, { kind: 'owner' });
  f.state.time = NOW;
  f.state.pages = [page('diagram', '2026-11-05T10:00:00.000Z')];
  assert.equal(f.notes.answeredComments('2026-11-06T00:00:00Z', NOW).length, 0, 'a comment in the outbox is not a reply');
  f.notes.create('diagram', { requestId: randomUUID(), pageVersion: 1, kind: 'reply', replyTo: root.id, text: 'Synthetic explanation.' },
    { kind: 'agent', provider: 'claude', sessionId: 'synthetic', name: 'Synthetic worker' });
  const move: MergeCatchUp = { requestId: randomUUID(), ticketId: 'synthetic-ticket', projectId: 'synthetic-project', prUrl: 'https://github.com/example/upload/pull/7',
    from: 'En cours', to: 'À valider', claimedAt: '2026-11-06T10:00:00.000Z', finishedAt: '2026-11-06T10:01:00.000Z', state: 'finished',
    result: { outcome: 'confirmed', observedStatus: 'À valider', readAt: NOW, writtenAt: NOW, message: 'Confirmed' } };
  f.state.moves = [move, { ...move, requestId: randomUUID(), prUrl: 'https://github.com/example/upload/pull/8', result: { ...move.result!, outcome: 'uncertain' } }];
  f.state.news = [{ id: 'news', date: '2026-11-06', at: '2026-11-06T08:30:00.000Z', status: 'partial', count: 6, attempt: 2 }];
  f.state.recall = [{ id: 'recall', date: '2026-11-06', at: '2026-11-06T08:40:00.000Z', status: 'failed', count: 0 }];
  const changes = (await f.today.snapshot()).sinceLastVisit;
  assert.equal(changes.filter(item => item.kind === 'merged-pr').length, 2);
  assert.equal(changes.filter(item => item.kind === 'moved-ticket').length, 1);
  assert.equal(changes.filter(item => item.kind === 'comment').length, 1);
  assert.equal(changes.find(item => item.kind === 'morning-brief')?.status, 'partial');
  assert.equal(changes.find(item => item.kind === 'work-recall')?.status, 'failed');
  assert.ok(changes.every(item => item.url));
  assert.equal(changes.find(item => item.kind === 'morning-brief')?.url, '/matin/2026-11-06?attempt=2');
});

test('job projections read finished editions and attempts without starting or recovering jobs', t => {
  const f = fixture(t), since = '2026-11-06T00:00:00.000Z';
  const news = { id: 'news', date: '2026-11-06', finishedAt: NOW, status: 'partial', attempt: 2, brief: { stories: [{}, {}] } };
  f.store.db.prepare('INSERT INTO news_editions VALUES(?,?,?)').run(news.id, news.date, JSON.stringify(news));
  f.store.db.prepare('INSERT INTO news_edition_attempts VALUES(?,?,?)').run(news.id, 1, JSON.stringify({ ...news, attempt: 1, status: 'failed', finishedAt: '2026-11-06T08:00:00.000Z', brief: null }));
  const recall = { id: 'recall', date: '2026-11-06', finishedAt: NOW, status: 'partial', topics: [{}] };
  f.store.db.prepare('INSERT INTO work_brief_editions VALUES(?,?)').run(recall.date, JSON.stringify(recall));
  const before = f.store.db.prepare('SELECT total_changes() n').get()!.n;
  assert.deepEqual(f.news.resultsSince(since, NOW).map(item => [item.status, item.count]), [['partial', 2], ['failed', 0]]);
  assert.equal(f.recall.resultsSince(since, NOW)[0].status, 'partial');
  assert.equal(f.store.db.prepare('SELECT total_changes() n').get()!.n, before);
});

test('HTTP visit is server timed, refuses observers, and Now uses the Inbox answer route once', async t => {
  const f = fixture(t), card = f.ask();
  const api = createApi({ runtime: { port: 47831 }, store:f.store, noteOutbox:{forAnswers:async()=>[],attachInTransaction:()=>''},questionAnswers:{bundleInTransaction:()=>{}}, today: f.today, attention: f.attention, decorateAnswer: (r: InputRequest) => r } as unknown as BoardService);
  const base = 'http://127.0.0.1:47831';
  const headers = { origin: base, 'content-type': 'application/json', 'x-master-board-action': 'local' };
  const write = (path: string, body: unknown = {}, cookie?: string) => api.request(`${base}${path}`, {
    method: 'POST', headers: { ...headers, ...(cookie ? { cookie } : {}) }, body: JSON.stringify(body),
  });
  assert.equal((await api.request(`${base}/api/today?observer=1`)).status, 200);
  assert.equal(f.today.lastVisitAt(), null);
  assert.equal((await write('/api/today/visit', {}, 'mb_observer=1')).status, 403);
  assert.equal((await write('/api/today/visit?observer=1')).status, 403);
  assert.equal(f.today.lastVisitAt(), null);
  assert.equal((await write('/api/today/visit', { visitedAt: '2000-01-01T00:00:00Z' })).status, 400, 'the browser cannot choose the timestamp');
  assert.equal((await write('/api/today/visit')).status, 400, 'a visit names the snapshot it saw');
  assert.equal((await write('/api/today/visit', { through: '2000-01-01T00:00:00.000Z' })).status, 409, 'only a served bound is accepted');
  const shown = await (await api.request(`${base}/api/today`)).json() as TodaySnapshot;
  assert.deepEqual(await (await write('/api/today/visit', { through: shown.visitThrough })).json(), { visitedAt: NOW });
  const payload = { requestId: randomUUID(), revision: card.revision, contentHash: card.contentHash, route: 'tool-response', choice: 'one', text: 'Use one try.' };
  const response = await write(`/api/requests/${encodeURIComponent(card.id)}/answer`, payload);
  assert.equal(response.status, 200);
  const saved = await response.json() as InputRequest;
  assert.equal(saved.answer?.requestId, payload.requestId);
  assert.equal(saved.answer?.deliveredTo, card.asker.sessionId);
  assert.equal(saved.answer?.choice, 'one');
  assert.equal((await write(`/api/requests/${encodeURIComponent(card.id)}/answer`, payload)).status, 200);
  assert.equal(f.store.db.prepare('SELECT count(*) n FROM input_answers').get()!.n, 1, 'a retry has one answer identity');
  assert.equal((await f.today.snapshot()).now.items.length, 0);
});

test('private page metadata also masks neutral legacy cards after their answer', async t => {
  const f = fixture(t), card = f.ask({ context: [{ type: 'text', md: 'See /artifacts/closed-page for the synthetic diagram.' }] });
  f.state.pages = [page('closed-page', NOW, { space: 'private' })];
  assert.equal((await f.today.snapshot()).now.items[0].private, true);
  f.state.requests = [{ ...card, chatAnswer: { text: 'Keep it.', at: NOW, linkedAt: NOW, nativeMessageId: 'synthetic-message', revision: 1 } }];
  assert.equal((await f.today.snapshot()).doneToday[0].private, true);
  assert.equal((await f.today.snapshot()).sinceLastVisit[0].private, true);
});

test('a missing catalogue is reported explicitly while known cards stay answerable', async t => {
  const f = fixture(t), card = f.ask();
  f.state.pagesDown = true;
  const before = f.store.db.prepare('SELECT total_changes() n').get()!.n;
  const snapshot = await f.today.snapshot();
  assert.equal(snapshot.now.items[0].request.id, card.id);
  assert.deepEqual(snapshot.unavailable, ['pages']);
  assert.equal(f.store.db.prepare('SELECT total_changes() n').get()!.n, before, 'a read does not change the database');
});

test('ticket authoring preserves the duration; a page-backed design ranks above a live practice question', async t => {
  const { ticketDocument, ticketTool } = await import('../scripts/ticket-question.mjs');
  const input = { stakes: 'participation', mode: 'design', subject: 'Upload', title: 'Which store should keep the upload result?',
    goal: 'Finish the synthetic upload.', answerUse: 'Choose the result store.', competence: 'core:system-design',
    page: 'http://127.0.0.1:47831/artifacts/upload-design', comesFrom: 'Finish the synthetic upload.', standsNow: 'Two stores can keep the result.',
    ask: 'Which store should keep the result?', estimatedMinutes: 3 };
  const doc = QuestionSchema.parse(ticketDocument(input));
  assert.equal(doc.purpose, 'practice', 'the canonical ticket adapter marks participation as practice');
  assert.equal(doc.estimatedMinutes, 3);
  assert.equal(ticketTool.inputSchema.properties.estimatedMinutes.maximum, 120);
  assert.throws(() => ticketDocument({ ...input, estimatedMinutes: 0 }), /estimatedMinutes/);
  assert.throws(() => ticketDocument({ ...input, estimatedMinutes: 121 }), /estimatedMinutes/);
  const f = fixture(t), design = f.ask({ ...doc, options: undefined }), practice = f.ask({ purpose: 'practice', format: 'predict', options: undefined, estimatedMinutes: 2 });
  f.state.requests = [practice, design];
  const items = (await f.today.snapshot()).now.items;
  assert.deepEqual(items.map(item => item.request.id), [design.id, practice.id]);
  assert.equal(items[0].matrixCell, 'design');
  assert.equal(items[0].needs, 'answer');
  assert.equal(items[1].matrixCell, 'prediction');
});
