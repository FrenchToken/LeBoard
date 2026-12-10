import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { BoardStore } from '../server/store';
import { AttentionStore } from '../server/attention';
import { countAttention, owedRows } from '../src/lib/attention';
import { UndeliveredQuestions } from '../src/components/UndeliveredQuestions';
import { en } from '../src/i18n/en';
import { formatFor } from '../src/i18n';
import type { DeliveryIncident } from '../shared/attention';
import './private-patterns';

test('the shared You owe count excludes Practice and native-only prompts, and groups repair decisions once', () => {
  const board = new BoardStore(':memory:'), store = new AttentionStore(board.db);
  try {
    const ask = (purpose: 'practice' | 'decision') => store.ask({ sessionId: 'claude:synthetic', parent: 'synthetic', toolUseId: randomUUID(), attribution: 'confirmed-transcript' },
      { requestId: randomUUID(), document: { schema: 'board.question/1', format: 'open', purpose, title: 'A synthetic question', ask: 'Explain the synthetic output.', accepts: { text: true } } });
    const practice = Array.from({ length: 5 }, () => ask('practice'));
    assert.equal(owedRows(practice).length, 0);
    assert.equal(countAttention(practice).practice, 5);
    const decision = ask('decision');
    const repair = { ...decision, id: 'first-repair', asker: { ...decision.asker, sessionId: 'board:workflow-repair' } };
    const native = { ...ask('decision'), kind: 'permission' as const };
    const closed = { ...decision, id: 'closed-question', closed: { at: '2026-11-03T00:00:00Z', by: 'source-resolved' as const } };
    assert.equal(owedRows([...practice, decision, repair, { ...repair, id: 'another-repair' }, native, closed]).length, 2);
  } finally { board.close(); }
});

test('undelivered rows show both causes in words, mask private titles and provide no answer action', () => {
  const incidents: DeliveryIncident[] = ['UNCONFIRMED_CALLER', 'VERIFICATION_EXPIRED'].map((cause, index) => ({
    id: `synthetic-${index}`, firstAt: '2026-11-03T00:00:00Z', lastAt: '2026-11-03T01:00:00Z', attempts: 2,
    provider: 'claude', declaredSession: 'claude:synthetic', title: index ? "zephyr SYNTHETIC_PRIVATE_77" : 'Synthetic output question',
    cause: cause as DeliveryIncident['cause'],
  }));
  const html = renderToStaticMarkup(createElement(UndeliveredQuestions, { incidents, t: en, f: formatFor('en'), now: Date.parse('2026-11-03T02:00:00Z') }));
  assert.equal((html.match(/data-delivery-incident=/g) ?? []).length, 2);
  assert.match(html, /could not confirm which agent sent this question/);
  assert.match(html, /could not verify this question before the check timed out/);
  assert.match(html, /Private question/);
  assert.doesNotMatch(html, /SYNTHETIC_PRIVATE_77|UNCONFIRMED_CALLER|VERIFICATION_EXPIRED|<button|<a /);
});
