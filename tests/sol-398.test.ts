import assert from 'node:assert/strict';
import test from 'node:test';
import { parseRoute } from '../src/router';
import { readQuery } from '../server/read-query';
import { KnowledgeActivityQuerySchema } from '../server/knowledge-changes';

// #398 line 4: the English names an agent may type open the same pages as the sidebar's addresses.
test('English names: /calendar, /today and /work open the calendar, Today and Work', () => {
  assert.deepEqual(parseRoute('/calendar'), parseRoute('/calendrier'));
  assert.deepEqual(parseRoute('/calendar?vue=day&date=2026-11-18'), parseRoute('/calendrier?vue=day&date=2026-11-18'));
  assert.deepEqual(parseRoute('/today'), parseRoute('/'));
  assert.deepEqual(parseRoute('/work'), parseRoute('/tickets'));
  assert.equal(parseRoute('/calendar/x').view, 'missing');
  assert.equal(parseRoute('/today/x').view, 'missing');
  // Unchanged: the item page and the names that already existed.
  assert.equal(parseRoute('/work/item/github%3AI_1').view, 'workItem');
  for (const [path, view] of [['/library', 'library'], ['/learn', 'apprendre'], ['/tickets', 'tickets'], ['/inbox', 'inbox'], ['/agents', 'agents'], ['/notes', 'notes'], ['/workflows', 'workflowGraph'], ['/projects', 'tickets']] as const)
    assert.equal(parseRoute(path).view, view, path);
});

// #398 line 3: `observer=1` never fails a strict GET schema; any other unknown key still does.
test('readQuery drops only the observer flag before a strict schema reads the query', () => {
  assert.deepEqual(readQuery({ limit: '15', observer: '1' }), { limit: '15' });
  assert.deepEqual(KnowledgeActivityQuerySchema.parse(readQuery({ limit: '15', observer: '1' })), { limit: 15 });
  assert.throws(() => KnowledgeActivityQuerySchema.parse(readQuery({ limit: '15', observer: '1', nope: '1' })), /nope/);
});
