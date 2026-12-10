import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { seedDemoNews } from '../server/news-demo';
import { NewsStore } from '../server/news-store';

test('demo editions seed with routines disabled and preserve the disabled preference', () => {
  const db = new DatabaseSync(':memory:');
  try {
    const store = new NewsStore(db, false);
    assert.equal(store.preferences().enabled, false);
    seedDemoNews(store);
    assert.equal(store.preferences().enabled, false);
    assert.equal((db.prepare('SELECT count(*) n FROM news_editions').get() as { n: number }).n, 2);
    seedDemoNews(store);
    assert.equal((db.prepare('SELECT count(*) n FROM news_editions').get() as { n: number }).n, 2);
  } finally { db.close(); }
});

test('demo restart on the next day preserves existing editions and their attempt identity', t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-11-07T16:00:00Z') });
  const db = new DatabaseSync(':memory:');
  try {
    const store = new NewsStore(db, false);
    seedDemoNews(store);
    const previous = store.edition('2026-11-06'), current = store.edition('2026-11-07');
    assert.equal(current?.startedAt, '2026-11-07T16:00:00.000Z');
    t.mock.timers.setTime(new Date('2026-11-08T16:00:00Z').getTime());
    seedDemoNews(store);
    assert.deepEqual(store.edition('2026-11-06'), previous);
    assert.deepEqual(store.edition('2026-11-07'), current);
    assert.equal(store.edition('2026-11-08')?.startedAt, '2026-11-08T16:00:00.000Z');
    assert.equal(store.preferences().enabled, false);
    assert.equal((db.prepare('SELECT count(*) n FROM news_editions').get() as { n: number }).n, 3);
    assert.equal((db.prepare('SELECT count(*) n FROM news_edition_attempts').get() as { n: number }).n, 3);
    seedDemoNews(store);
    assert.deepEqual(store.edition('2026-11-07'), current);
  } finally { db.close(); }
});
