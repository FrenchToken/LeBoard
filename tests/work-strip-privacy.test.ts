import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { I18nProvider } from '../src/i18n';
import { AgentsStrip } from '../src/components/WorkTop';
import { stripAgentPrivate, ticketStrip, stripSummary, type StripAgent } from '../src/lib/workStrip';
import { emptyPrivateWords, setPrivateWords } from '../shared/private-text';

/* Sol review of PR 211 (#209): a strip card is private when any shown field is private, the reason included. */
const agent = (over: Partial<StripAgent>): StripAgent => ({ sessionId: 'claude:x', name: 'Sample builder', provider: 'claude', state: 'working',
  since: new Date().toISOString(), tickets: [{ id: 't', ref: '#4', title: 'Sample ticket' }], here: true, reason: null, paths: [], lastSeen: null, job: false, ...over });

test('a private reason hides the whole strip card and counts it as private', () => {
  setPrivateWords({ words: [], phrases: ['Hidden sample'], allow: [] });
  try {
    const secret = agent({ reason: 'Approve reading Hidden sample salary table' });
    const open = agent({ sessionId: 'claude:y', name: 'Sample planning chat' });
    assert.equal(stripAgentPrivate(secret), true);
    assert.equal(stripAgentPrivate(open), false);
    for (const field of [{ name: 'Hidden sample chat' }, { tickets: [{ id: 't', ref: '#4', title: 'Hidden sample budget' }] }, { paths: ['/tmp/Hidden sample.md'] }])
      assert.equal(stripAgentPrivate(agent(field)), true, JSON.stringify(field));
    const summary = stripSummary([secret, open]);
    assert.equal(summary.counts.working, 1, 'the shared count excludes hidden ticket agents');
    const html = renderToStaticMarkup(h(I18nProvider, { children: h(AgentsStrip, { summary, loading: false, failed: false }) }));
    assert.doesNotMatch(html, /Hidden sample|salary|Sample builder/);
    assert.match(html, /Sample planning chat/);
    assert.match(html, /1 private conversation hidden/);
  } finally { setPrivateWords(emptyPrivateWords()); }
});

test('the strip shows scoped ticket agents and counts only working conversations outside tickets', () => {
  const here = agent({});
  const outside = agent({ sessionId: 'claude:outside', tickets: [], here: false, name: 'Sample conversation' });
  const rows = [here, outside,
    agent({ sessionId: 'claude:elsewhere', here: false }),
    agent({ sessionId: 'claude:idle', tickets: [], state: 'idle', here: false }),
    agent({ sessionId: 'claude:unknown', tickets: [], state: 'unknown', here: false }),
    agent({ sessionId: 'claude:job', tickets: [], job: true, here: false }),
  ];
  assert.deepEqual(ticketStrip(rows), { agents: [here], outsideWorking: 1 });
  const summary = stripSummary(rows);
  assert.equal(summary.counts.working, 1, 'the shared header count follows visible ticket agents');
  const html = renderToStaticMarkup(h(I18nProvider, { children: h(AgentsStrip, { summary, loading: false, failed: false }) }));
  assert.match(html, /Sample builder/);
  assert.doesNotMatch(html, /Sample conversation|No ticket|In this scope|ws-where/);
  assert.match(html, /href="\/agents"[^>]*>1 working outside tickets/);
});

test('idle ticket agents and inactive outside conversations never add to working counts', () => {
  const idleTicket = agent({ state: 'idle' });
  const workingTicket = agent({ sessionId: 'claude:ticket-two' });
  const idleOutside = agent({ sessionId: 'claude:outside-idle', tickets: [], here: false, state: 'idle' });
  const summary = stripSummary([idleTicket, workingTicket, idleOutside]);
  assert.equal(summary.counts.working, 1);
  assert.equal(summary.counts.idle, 1);
  assert.equal(summary.outsideWorking, 0, 'a working ticket agent is not outside tickets');
  const html = renderToStaticMarkup(h(I18nProvider, { children: h(AgentsStrip, { summary, loading: false, failed: false }) }));
  assert.doesNotMatch(html, /ws-outside|working outside tickets|In this scope/);
});
