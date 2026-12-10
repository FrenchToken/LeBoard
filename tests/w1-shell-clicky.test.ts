import test from 'node:test';
import assert from 'node:assert/strict';
import {
  collectLiveAgentNeeds,
  filterAgentTargets,
  isClickySummonHotkey,
  parseAgentMention,
  stripAgentMention,
  summarizeConnectorHealth,
} from '../src/lib/clickySummon';
import type { AgentSession, ConnectorStatus } from '../shared/contracts';
import type { InputRequest } from '../shared/attention';
import type { MainAgentEntry } from '../shared/main-agents';
import type { PersonalAgentSnapshot } from '../shared/personal-agents';

test('parseAgentMention & stripAgentMention handle start-of-line and mid-sentence @mentions', () => {
  const m1 = parseAgentMention('@co');
  assert.deepEqual(m1, { query: 'co', start: 0, end: 3 });
  assert.equal(stripAgentMention('@co', m1!), '');

  const m2 = parseAgentMention('check this @tut');
  assert.deepEqual(m2, { query: 'tut', start: 11, end: 15 });
  assert.equal(stripAgentMention('check this @tut', m2!), 'check this ');

  // Emails should not trigger @agent completion
  assert.equal(parseAgentMention('email@example.com'), null);
  // Caret on line 1 ignores a trailing @coach on line 2
  assert.equal(parseAgentMention('first line\n@coach', 5), null);
  assert.deepEqual(parseAgentMention('first line\n@coach', 17), { query: 'coach', start: 11, end: 17 });
});

test('filterAgentTargets matches main agents and board assistant', () => {
  const entries: MainAgentEntry[] = [
    { id: 'role:coach', label: 'Coach', backing: { kind: 'role', role: 'coach' }, sessionId: 's-coach', provider: 'claude', order: 0, removable: false },
    { id: 'role:tutor', label: 'Tutor', backing: { kind: 'role', role: 'tutor' }, sessionId: 's-tutor', provider: 'claude', order: 1, removable: false },
  ];
  const all = filterAgentTargets(entries, '', e => e.label, 'Board assistant', 'Assistant', () => 'Main');
  assert.equal(all.length, 3);
  const coach = filterAgentTargets(entries, 'coa', e => e.label, 'Board assistant', 'Assistant', () => 'Main');
  assert.deepEqual(coach.map(x => x.id), ['role:coach']);
  // Masked private entries cannot be found via raw ID or raw private text
  const priv: MainAgentEntry[] = [
    { id: 'main:secret-topic', label: 'Secret Project', backing: { kind: 'session', sessionId: 's-sec' }, sessionId: 's-sec', provider: 'claude', order: 0, removable: true },
  ];
  const hiddenMatch = filterAgentTargets(priv, 'secret', () => 'Private conversation', 'Board assistant', 'Assistant', () => 'Main', () => true);
  assert.deepEqual(hiddenMatch, []);
});

test('collectLiveAgentNeeds counts distinct agents and separates problems from decisions', () => {
  const entries: MainAgentEntry[] = [
    { id: 'role:coach', label: 'Coach', backing: { kind: 'role', role: 'coach' }, sessionId: 's-coach', provider: 'claude', order: 0, removable: false },
    { id: 'role:tutor', label: 'Tutor', backing: { kind: 'role', role: 'tutor' }, sessionId: 's-tutor', provider: 'claude', order: 1, removable: false },
    { id: 'main:quiet', label: 'Quiet', backing: { kind: 'session', sessionId: 's-quiet' }, sessionId: 's-quiet', provider: 'codex', order: 2, removable: true },
  ];
  const agents: PersonalAgentSnapshot[] = [
    {
      role: 'coach',
      status: 'idle',
      enabled: true,
      mode: 'auto',
      hold: null,
      retry: null,
      runs: [],
      lastRun: { id: 'r1', nativeId: 'n1', status: 'failed', startedAt: '2026-11-30T09:00:00Z', finishedAt: '2026-11-30T09:01:00Z', reply: '', error: 'boom', notice: null, diagnostic: null },
      inbox: { unseenCount: 0, latestReply: null, seenAt: null },
    } as unknown as PersonalAgentSnapshot,
    {
      role: 'tutor',
      status: 'idle',
      enabled: true,
      mode: 'auto',
      hold: null,
      retry: null,
      runs: [],
      lastRun: null,
      inbox: { unseenCount: 2, latestReply: null, seenAt: null },
    } as unknown as PersonalAgentSnapshot,
  ];
  const sessions = new Map<string, AgentSession>([
    ['s-worker', { id: 's-worker', title: 'Worker A', state: 'waiting' } as unknown as AgentSession],
  ]);
  const attentionItems: InputRequest[] = [
    { id: 'req-1', kind: 'question', asker: { sessionId: 's-worker', name: 'Worker A', provider: 'codex' }, askedAt: '2026-11-30T10:00:00Z', answer: null, closed: null, deleted: null, routes: [] } as unknown as InputRequest,
  ];
  const needs = collectLiveAgentNeeds({
    entries,
    agents,
    sessions,
    attentionItems,
    resolveEntryName: e => e.label,
    resolveSessionName: s => s.title === 'Secret' ? 'Private conversation' : (s.title || s.id),
    labels: { problem: 'Problem', decision: n => `${n} decision`, unread: n => `${n} unread`, running: 'Running' },
  });
  assert.deepEqual(needs.map(n => [n.label, n.kind]), [
    ['Coach', 'problem'],
    ['Worker A', 'decision'],
    ['Tutor', 'unread'],
  ]);
  assert.equal(needs[1].href, '/inbox/req-1');
  // Quiet environment returns empty array
  const empty = collectLiveAgentNeeds({
    entries: [entries[2]],
    agents: [],
    sessions: new Map(),
    attentionItems: [],
    resolveEntryName: e => e.label,
    resolveSessionName: s => s.title === 'Secret' ? 'Private conversation' : (s.title || s.id),
    labels: { problem: 'Problem', decision: n => `${n} decision`, unread: n => `${n} unread`, running: 'Running' },
  });
  assert.deepEqual(empty, []);
});

test('summarizeConnectorHealth accurately classifies ok, degraded, stale, and offline states', () => {
  const ok: ConnectorStatus[] = [
    { id: 'github', name: 'GitHub', state: 'connected', detail: '', checkedAt: '' },
    { id: 'local-sessions', name: 'Native', state: 'connected', detail: '', checkedAt: '' },
  ];
  assert.deepEqual(summarizeConnectorHealth(ok, false, false), { worst: 'ok', connected: 2, total: 2, degraded: 0, offline: false, stale: false });
  assert.equal(summarizeConnectorHealth(ok, true, false).worst, 'warn');
  assert.equal(summarizeConnectorHealth(ok, false, true).worst, 'error');
  const deg: ConnectorStatus[] = [...ok, { id: 'happier', name: 'Happier', state: 'unavailable', detail: '', checkedAt: '' }];
  assert.deepEqual(summarizeConnectorHealth(deg, false, false), { worst: 'warn', connected: 2, total: 3, degraded: 1, offline: false, stale: false });
});

test('isClickySummonHotkey matches clean Alt+Space and ignores repeats/IME/other modifiers', () => {
  assert.equal(isClickySummonHotkey({ altKey: true, metaKey: false, ctrlKey: false, key: ' ', code: 'Space' }), true);
  assert.equal(isClickySummonHotkey({ altKey: true, metaKey: false, ctrlKey: false, key: ' ', code: 'Space' }), true);
  assert.equal(isClickySummonHotkey({ altKey: true, metaKey: false, ctrlKey: false, key: ' ', code: 'Space', repeat: true }), false);
  assert.equal(isClickySummonHotkey({ altKey: true, metaKey: false, ctrlKey: false, key: ' ', code: 'Space', isComposing: true }), false);
  assert.equal(isClickySummonHotkey({ altKey: true, metaKey: true, ctrlKey: false, key: ' ', code: 'Space' }), false);
});

test('collectLiveAgentNeeds masks non-main session titles via resolveSessionName', () => {
  const sessions = new Map<string, AgentSession>([
    ['s-priv', { id: 's-priv', title: 'Secret', state: 'waiting' } as unknown as AgentSession],
  ]);
  const attentionItems: InputRequest[] = [
    { id: 'req-priv', kind: 'question', asker: { sessionId: 's-priv', name: 'Secret', provider: 'codex' }, askedAt: '2026-11-30T10:00:00Z', answer: null, closed: null, deleted: null, routes: [] } as unknown as InputRequest,
  ];
  const needs = collectLiveAgentNeeds({
    entries: [],
    agents: [],
    sessions,
    attentionItems,
    resolveEntryName: e => e.label,
    resolveSessionName: () => 'Private conversation',
    labels: { problem: 'Problem', decision: n => `${n} decision`, unread: n => `${n} unread`, running: 'Running' },
  });
  assert.equal(needs.length, 1);
  assert.equal(needs[0].label, 'Private conversation');
});
