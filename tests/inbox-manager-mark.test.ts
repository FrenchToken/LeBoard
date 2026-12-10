import test from 'node:test';
import assert from 'node:assert/strict';
import type { MainAgentEntry } from '../shared/main-agents';
import { isMainAgentSession } from '../src/lib/mainAgents';

// #111 (Owner, 12/11): the Inbox "Manager" mark goes on a card asked by ANY main agent, whatever its name.
const role = (role: 'coach' | 'tutor', nativeId: string, order: number): MainAgentEntry =>
  ({ id: `role:${role}`, label: role === 'coach' ? 'Coach' : 'Tutor', backing: { kind: 'role', role }, sessionId: `claude:${nativeId}`, provider: 'claude', order, removable: false });
const session = (sessionId: string, label: string, order: number, desktopId?: string): MainAgentEntry =>
  ({ id: `main:${order}`, label, backing: { kind: 'session', sessionId, desktopId }, sessionId, provider: sessionId.startsWith('codex:') ? 'codex' : 'claude', order, removable: true });

const entries = [
  role('coach', 'coach-native', 0),
  role('tutor', 'tutor-native', 1),
  session('claude:board-manager', 'Board manager', 2),
  session('codex:launch-lead', 'Launch lead', 3),
];

test('the Coach and the Tutor (role agents) get the mark', () => {
  assert.equal(isMainAgentSession(entries, 'claude:coach-native'), true);
  assert.equal(isMainAgentSession(entries, 'claude:tutor-native'), true);
});

test('a registered main agent gets the mark whatever its name', () => {
  assert.equal(isMainAgentSession(entries, 'claude:board-manager'), true);
  assert.equal(isMainAgentSession(entries, 'codex:launch-lead'), true, 'the name does not say manager');
});

test('an agent outside the main list has no mark, even when its name says manager', () => {
  assert.equal(isMainAgentSession(entries, 'claude:launch-manager-worker'), false);
});

test('no list yet or no asker: no mark', () => {
  assert.equal(isMainAgentSession(null, 'claude:coach-native'), false);
  assert.equal(isMainAgentSession(undefined, 'claude:coach-native'), false);
  assert.equal(isMainAgentSession(entries, ''), false);
  assert.equal(isMainAgentSession([], 'claude:board-manager'), false);
});
