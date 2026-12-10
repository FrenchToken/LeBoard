import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { NewsStore, NewsStoreError } from '../server/news-store';
import type { NewsEdition, NewsInteractionKind, NewsWeeklyReview } from '../shared/news';

const text = { en: 'A sourced update', fr: 'Une actualité sourcée' };
function fixture() {
  const db = new DatabaseSync(':memory:');
  return { db, store: new NewsStore(db) };
}
function complete(date = '2026-10-07'): NewsEdition {
  return {
    id: `news:${date}`, date, status: 'complete', scheduledAt: `${date}T06:30:00.000Z`, startedAt: `${date}T06:00:00.000Z`,
    finishedAt: `${date}T06:15:00.000Z`, trigger: 'schedule', attempt: 1, runs: [], coverage: [], error: null,
    items: [{ id: `item:${date}`, url: 'https://example.com/paper', title: 'A paper', sourceId: 'papers', publishedAt: null, observedAt: `${date}T06:00:00.000Z`,
      kind: 'primary', scope: 'abstract', topics: ['agents'], note: 'Abstract only', claims: [], caveats: [] }],
    brief: { lede: text, alsoNoted: [], stories: [{ id: `story:${date}`, headline: text, whatChanged: text, whyItMatters: text, nextStep: text,
      itemIds: [`item:${date}`], depth: 'read', topics: ['agents'], readingMinutes: 5 }] },
  };
}
function event(store: NewsStore, kind: NewsInteractionKind, id: string, at = '2026-10-07T08:00:00.000Z', date = '2026-10-07') {
  return store.interact({ id, editionId: `news:${date}`, targetId: `story:${date}`, kind }, at);
}
function review(overrides: Partial<NewsWeeklyReview> = {}): NewsWeeklyReview {
  return {
    id: 'review-1', weekOf: '2026-10-12', createdAt: '2026-10-12T18:00:00.000Z', summary: text, revertedAt: null,
    changes: [{ topic: 'agents', before: 1, after: 1.25, reason: text, evidence: { more: 1, less: 0, saved: 0, done: 0, requests: 0 } }],
    traces: { from: '2026-10-05T00:00:00.000Z', to: '2026-10-12T00:00:00.000Z', sessions: 0, requests: 0, topics: [], excluded: 0, truncated: false, enabled: false },
    run: { id: 'weekly-run', role: 'weekly', group: null, provider: 'claude', model: 'opus', effort: 'max', nativeSessionId: null,
      startedAt: '2026-10-12T17:00:00.000Z', finishedAt: '2026-10-12T17:01:00.000Z', outcome: 'complete', error: null, items: 0, inputTokens: null, outputTokens: null },
    ...overrides,
  };
}
function errorCode(code: NewsStoreError['code']) {
  return (error: unknown) => error instanceof NewsStoreError && error.code === code;
}

test('news settings persist beside unrelated board tables and preserve opt-outs', () => {
  const { db, store } = fixture();
  db.exec("CREATE TABLE existing_board(id TEXT); INSERT INTO existing_board VALUES('retained')");
  assert.deepEqual(store.preferences().topics.map(t => t.weight), Array(9).fill(1));
  assert.deepEqual({ ...store.preferences(), topics: [] }, { enabled: true, includeConversations: true, readingMinutes: 20, topics: [], targetTime: '08:30', timezone: 'Europe/Paris' });
  store.updatePreferences({ enabled: false, includeConversations: false, readingMinutes: 35 });
  store.setSchedule({ dailyAutomationId: 'daily', installedAt: '2026-10-14T00:00:00.000Z' });
  const reopened = new NewsStore(db);
  assert.equal(reopened.preferences().enabled, false);
  assert.equal(reopened.preferences().includeConversations, false);
  assert.equal(reopened.schedule().collectionTime, '07:45');
  assert.equal(reopened.schedule().dailyAutomationId, 'daily');
  assert.equal(db.prepare('SELECT id FROM existing_board').get()!.id, 'retained');
  assert.equal(store.begin('2026-10-14', 'manual', '2026-10-14T07:00:00Z').receipt.reason, 'disabled');
  assert.throws(() => store.updatePreferences({ readingMinutes: NaN }), errorCode('invalid'));
  assert.throws(() => store.setSchedule({ targetTime: '25:00' }), errorCode('invalid'));
  db.close();
});

test('same-date begin is idempotent for running, complete, and useful partial editions', () => {
  const { db, store } = fixture();
  const first = store.begin('2026-10-07', 'schedule', '2026-10-07T05:45:00Z');
  assert.equal(first.receipt.accepted, true);
  assert.equal(first.edition!.scheduledAt, '2026-10-07T06:30:00.000Z');
  const second = store.begin('2026-10-07', 'manual', '2026-10-07T07:00:00Z');
  assert.equal(second.receipt.reason, 'running');
  assert.deepEqual(second.edition, first.edition);
  const finished = { ...complete(), startedAt: first.edition!.startedAt };
  store.saveEdition(finished);
  assert.equal(store.begin('2026-10-07', 'catch-up', '2026-10-07T10:00:00Z').receipt.reason, 'complete');
  store.saveEdition({ ...complete('2026-10-08'), status: 'partial' });
  assert.equal(store.begin('2026-10-08', 'manual', '2026-10-08T10:00:00Z').receipt.reason, 'complete');
  assert.throws(() => store.saveEdition({ ...finished, status: 'failed', brief: null }), errorCode('conflict'));
  db.close();
});
test('an explicit completed revision retains saved stories and feedback from the prior edition',()=>{
 const {db,store}=fixture();try{
  const old=complete();store.saveEdition(old);event(store,'saved','save-before-revision');event(store,'more','more-before-revision');
  const revised={...structuredClone(old),attempt:2,startedAt:'2026-10-07T09:00:00Z',finishedAt:'2026-10-07T09:01:00Z'};
  revised.brief!.stories=[{...old.brief!.stories[0],id:'revised-story'}];
  store.reviseCompleted(revised,old.finishedAt!);
  assert.equal(store.snapshot([], '2026-10-07T10:00:00Z').saved[0].story.id,old.brief!.stories[0].id);
  assert.equal(store.feedback('2026-10-07T00:00:00Z','2026-10-08T00:00:00Z').find(t=>t.topic==='agents')!.more,1);
  event(store,'done','done-after-revision','2026-10-07T10:00:00Z');
  assert.equal(store.editionForTarget(old.id,old.brief!.stories[0].id)!.attempt,1);
  assert.throws(()=>store.reviseCompleted(revised,old.finishedAt!),errorCode('conflict'));
  assert.equal(db.prepare('SELECT count(*) n FROM news_edition_attempts').get()!.n,2);
 }finally{db.close();}
});

test('failed runs use a 15-minute cooldown and stop after three attempts per date', () => {
  const { db, store } = fixture();
  const first = store.begin('2026-10-07', 'schedule', '2026-10-07T05:45:00Z').edition!;
  store.saveEdition({ ...first, status: 'failed', finishedAt: '2026-10-07T05:50:00Z', error: 'Timed out' });
  assert.equal(store.begin(first.date, 'catch-up', '2026-10-07T06:04:59Z').receipt.reason, 'cooldown');
  const second = store.begin(first.date, 'catch-up', '2026-10-07T06:05:00Z').edition!;
  assert.equal(second.id, first.id); assert.equal(second.attempt, 2);
  assert.throws(() => store.saveEdition({ ...first, status: 'failed' }), errorCode('conflict'));
  store.saveEdition({ ...second, status: 'interrupted', finishedAt: '2026-10-07T06:06:00Z' });
  const third = store.begin(first.date, 'manual', '2026-10-07T06:21:00Z').edition!;
  assert.equal(third.attempt, 3);
  store.saveEdition({ ...third, status: 'failed', finishedAt: '2026-10-07T06:22:00Z' });
  assert.equal(store.begin(first.date, 'manual', '2026-10-07T23:00:00Z').receipt.reason, 'cooldown');
  assert.equal(db.prepare('SELECT count(*) n FROM news_edition_attempts').get()!.n, 3);
  db.close();
});

test('interaction IDs replay once and reject conflicting payloads and unknown targets', () => {
  const { db, store } = fixture(); store.saveEdition(complete());
  const first = event(store, 'saved', 'one');
  assert.deepEqual(event(store, 'saved', 'one', '2026-10-07T12:00:00Z'), first);
  assert.throws(() => event(store, 'done', 'one'), errorCode('conflict'));
  assert.throws(() => store.interact({ id: 'bad', editionId: 'news:missing', targetId: 'story:2026-10-07', kind: 'saved' }, first.at), errorCode('not-found'));
  assert.throws(() => store.interact({ id: 'bad', editionId: first.editionId, targetId: 'unknown', kind: 'saved' }, first.at), errorCode('not-found'));
  assert.throws(() => store.interact({ id: 'item-save', editionId: first.editionId, targetId: 'item:2026-10-07', kind: 'saved' }, first.at), errorCode('not-found'));
  store.interact({ id: 'item-open', editionId: first.editionId, targetId: 'item:2026-10-07', kind: 'opened' }, first.at);
  assert.equal(db.prepare('SELECT count(*) n FROM news_interactions').get()!.n, 2);
  db.close();
});

test('reading state honors undo actions and never treats unopened or expanded stories as dislike', () => {
  const { db, store } = fixture(); store.saveEdition(complete()); store.saveEdition(complete('2026-10-08'));
  event(store, 'expanded', 'expand'); event(store, 'opened', 'open');
  event(store, 'saved', 'save'); event(store, 'done', 'done'); event(store, 'more', 'more');
  event(store, 'unsaved', 'unsave'); event(store, 'undone', 'undo'); event(store, 'not-now', 'later');
  assert.deepEqual(store.reading(), [{ targetId: 'story:2026-10-07', saved: false, done: false, feedback: 'not-now', openedAt: '2026-10-07T08:00:00.000Z' }]);
  assert.ok(store.feedback('2026-10-01', '2026-10-15').every(row => row.less === 0 && row.more === 0 && row.saved === 0 && row.done === 0));
  assert.equal(db.prepare('SELECT count(*) n FROM news_interactions').get()!.n, 8);
  db.close();
});

test('weekly feedback uses the final explicit state per story within the evidence window', () => {
  const { db, store } = fixture(); store.saveEdition(complete());
  event(store, 'saved', 'old-save', '2026-10-07T01:00:00Z');
  event(store, 'more', 'more-1', '2026-10-07T08:00:00Z');
  event(store, 'more', 'more-2', '2026-10-07T09:00:00Z');
  event(store, 'less', 'less', '2026-10-07T10:00:00Z');
  event(store, 'done', 'done-1', '2026-10-07T10:00:00Z');
  event(store, 'done', 'done-2', '2026-10-07T11:00:00Z');
  event(store, 'more', 'after-window', '2026-10-08T00:00:00Z');
  assert.deepEqual(store.feedback('2026-10-07T07:00:00Z', '2026-10-08T00:00:00Z').find(row => row.topic === 'agents'), { topic: 'agents', more: 0, less: 1, saved: 0, done: 1 });
  db.close();
});

test('weekly changes require current weights, actual evidence, bounded counts and at most 25 percent', () => {
  const { db, store } = fixture(); store.saveEdition(complete()); event(store, 'more', 'more');
  const good = review();
  for (const after of [1.251, 0.49, 2.01, NaN]) {
    assert.throws(() => store.applyWeekly({ ...good, changes: [{ ...good.changes[0], after }] }), errorCode('invalid'));
  }
  assert.throws(() => store.applyWeekly({ ...good, changes: [{ ...good.changes[0], before: 0.8, after: 1 }] }), errorCode('conflict'));
  assert.throws(() => store.applyWeekly({ ...good, changes: [{ ...good.changes[0], evidence: { more: 2, less: 0, saved: 0, done: 0, requests: 0 } }] }), errorCode('invalid'));
  assert.throws(() => store.applyWeekly({ ...good, changes: [{ ...good.changes[0], after: 0.75 }] }), errorCode('invalid'));
  assert.equal(store.preferences().topics[0].weight, 1);
  store.applyWeekly(good); store.applyWeekly(structuredClone(good));
  assert.equal(store.preferences().topics[0].weight, 1.25);
  assert.equal(store.latestWeekly()!.id, good.id);
  assert.throws(() => store.applyWeekly({ ...good, id: 'different-review' }), errorCode('conflict'));
  assert.throws(() => store.applyWeekly({ ...good, id: 'second-in-week', weekOf: '2026-10-13' }), errorCode('invalid'));
  assert.throws(() => store.applyWeekly({ ...good, id: 'future-week', weekOf: '2026-10-19' }), errorCode('invalid'));
  db.close();
});

test('trace evidence stays within authorized request counts and cannot manufacture a negative vote', () => {
  const { db, store } = fixture();
  const withTrace = review();
  withTrace.traces = { ...withTrace.traces, enabled: true, sessions: 1, requests: 2, topics: [{ topic: 'agents', count: 2 }] };
  withTrace.changes[0].evidence = { more: 0, less: 0, saved: 0, done: 0, requests: 2 };
  store.updatePreferences({ includeConversations: false });
  assert.throws(() => store.applyWeekly(withTrace), errorCode('invalid'));
  store.updatePreferences({ includeConversations: true });
  assert.throws(() => store.applyWeekly({ ...withTrace, traces: { ...withTrace.traces, topics: [{ topic: 'agents', count: 3 }] } }), errorCode('invalid'));
  assert.throws(() => store.applyWeekly({ ...withTrace, changes: [{ ...withTrace.changes[0], after: 0.75 }] }), errorCode('invalid'));
  store.applyWeekly(withTrace);
  assert.equal(store.preferences().topics[0].weight, 1.25);
  db.close();
});

test('weekly reversal is idempotent and rejects a later conflicting preference change', () => {
  const { db, store } = fixture(); store.saveEdition(complete()); event(store, 'more', 'more');
  const first = review(); store.applyWeekly(first);
  store.saveEdition(complete('2026-10-14'));
  event(store, 'more', 'later-more', '2026-10-14T08:00:00Z', '2026-10-14');
  const second = review({ id: 'review-2', weekOf: '2026-10-19', createdAt: '2026-10-19T18:00:00Z',
    traces: { ...first.traces, from: '2026-10-12T00:00:00Z', to: '2026-10-19T00:00:00Z' },
    changes: [{ ...first.changes[0], before: 1.25, after: 1.5 }] });
  store.applyWeekly(second);
  assert.throws(() => store.revertWeekly(first.id, '2026-10-20T00:00:00Z'), errorCode('conflict'));
  const reverted = store.revertWeekly(second.id, '2026-10-20T00:00:00Z');
  assert.equal(store.preferences().topics[0].weight, 1.25);
  assert.deepEqual(store.revertWeekly(second.id, '2026-10-21T00:00:00Z'), reverted);
  store.revertWeekly(first.id, '2026-10-20T00:00:00Z');
  assert.equal(store.preferences().topics[0].weight, 1);
  assert.throws(() => store.applyWeekly(second), errorCode('conflict'));
  db.close();
});

test('snapshot retains the last useful briefing and a cross-edition reading queue', () => {
  const { db, store } = fixture();
  const before = store.snapshot([], '2026-10-14T06:29:59Z');
  assert.equal(before.edition, null); assert.equal(before.lastGood, null); assert.equal(before.catchUpDue, false);
  assert.equal(store.snapshot([], '2026-10-14T06:30:00Z').catchUpDue, true);
  store.saveEdition(complete('2026-10-13'));
  event(store, 'saved', 'yesterday-save', '2026-10-13T08:00:00Z', '2026-10-13');
  const current = store.begin('2026-10-14', 'catch-up', '2026-10-14T07:00:00Z').edition!;
  const running = store.snapshot([], '2026-10-14T07:01:00Z', true);
  assert.equal(running.running, true); assert.equal(running.catchUpDue, false); assert.equal(running.demo, true);
  assert.equal(running.lastGood!.date, '2026-10-13'); assert.equal(running.saved[0].date, '2026-10-13');
  assert.equal(running.saved[0].items[0].id, 'item:2026-10-13');
  store.saveEdition({ ...current, status: 'partial', finishedAt: '2026-10-14T07:02:00Z' });
  assert.equal(store.snapshot([], '2026-10-14T07:16:59Z').catchUpDue, false);
  assert.equal(store.snapshot([], '2026-10-14T07:17:00Z').catchUpDue, true);
  store.updatePreferences({ enabled: false });
  assert.equal(store.snapshot([], '2026-10-14T08:00:00Z').catchUpDue, false);
  db.close();
});

test('snapshot uses Paris dates and daylight-saving time, with thirty archive entries', () => {
  const { db, store } = fixture();
  assert.equal(store.begin('2026-10-25', 'manual', '2026-10-25T05:00:00Z').edition!.scheduledAt, '2026-10-25T07:30:00.000Z');
  assert.equal(store.begin('2026-03-29', 'manual', '2026-03-29T04:00:00Z').edition!.scheduledAt, '2026-03-29T06:30:00.000Z');
  assert.equal(store.snapshot([], '2026-10-25T23:30:00Z').today, '2026-10-26');
  for (let day = 1; day <= 30; day++) store.saveEdition(complete(`2026-09-${String(day).padStart(2, '0')}`));
  assert.equal(store.snapshot([], '2026-10-26T10:00:00Z').archive.length, 30);
  assert.throws(() => store.edition('2026-02-30'), errorCode('invalid'));
  assert.throws(() => store.edition('2026-99-30'), errorCode('invalid'));
  db.close();
});

test('saved stories stay in the reading queue after their edition leaves the thirty-entry archive', () => {
  const { db, store } = fixture();
  const oldDate = '2026-08-31';
  store.saveEdition(complete(oldDate));
  event(store, 'saved', 'keep-old-story', `${oldDate}T08:00:00Z`, oldDate);
  for (let offset = 1; offset <= 35; offset++) {
    const date = new Date(Date.parse(`${oldDate}T00:00:00Z`) + offset * 86_400_000).toISOString().slice(0, 10);
    store.saveEdition(complete(date));
  }
  event(store, 'done', 'old-story-done', '2026-10-05T08:00:00Z', oldDate);
  const snapshot = store.snapshot([], '2026-10-06T10:00:00Z');
  assert.equal(snapshot.archive.length, 30);
  assert.equal(snapshot.archive.some(edition => edition.date === oldDate), false);
  assert.deepEqual(snapshot.saved.map(entry => ({ id: entry.story.id, date: entry.date, item: entry.items[0].id })), [
    { id: `story:${oldDate}`, date: oldDate, item: `item:${oldDate}` },
  ]);
  event(store, 'unsaved', 'remove-old-story', '2026-10-06T11:00:00Z', oldDate);
  assert.deepEqual(store.snapshot([], '2026-10-06T12:00:00Z').saved, []);
  db.close();
});
