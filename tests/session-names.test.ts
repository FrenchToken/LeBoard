import test from 'node:test';
import assert from 'node:assert/strict';
import type { AgentSession } from '../shared/contracts';
import type { MainAgentEntry } from '../shared/main-agents';
import { agentName, agentSubtitle, nativeAgentName } from '../src/lib/agents';
import { mainAgentName } from '../src/lib/mainAgents';
import { setNameReveal } from '../src/lib/privateName';
import { en } from '../src/i18n/en';

// #152 review (13 Nov): a session is never named by its id. Agents, Usage, Inbox ("from") and the sidebar use these helpers.
const ID = '0b6f2c3e-4d5a-4e6f-8a9b-1c2d3e4f5a6b';
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}/i;
const session = (over: Partial<AgentSession>): AgentSession => ({ id: `codex:${ID}`, nativeId: ID, provider: 'codex', title: '', ...over } as AgentSession);
setNameReveal(false);

test('Agents and Usage: a fallback title "Codex · <id>" reads as "Codex conversation"', () => {
  const raw = session({ title: `Codex · ${ID}` });
  assert.equal(nativeAgentName(raw), 'Codex conversation');
  assert.equal(agentName(raw), 'Codex conversation');
  assert.doesNotMatch(agentName(session({ title: '' })), UUID, 'no title at all: never the native id');
  assert.equal(agentName(session({ title: 'Release checklist' })), 'Release checklist', 'a real title stays');
});

test('Agents: the subtitle never shows an id', () => {
  assert.equal(agentSubtitle(session({ nativeName: 'Release checklist', nativeTitle: `Codex · ${ID}` })), null);
});

test('Inbox "from": a Claude session with an id title reads as "Claude conversation"', () => {
  assert.equal(agentName(session({ id: `claude:${ID}`, provider: 'claude', title: `Claude Code · ${ID}` })), 'Claude conversation');
});

test('Sidebar: a main agent with no session and an id label shows its provider, not the id', () => {
  const entry = { id: 'main:1', label: `codex:${ID}`, customLabel: false, backing: { kind: 'session', sessionId: `codex:${ID}` }, sessionId: `codex:${ID}`, provider: 'codex', order: 2, removable: true } as unknown as MainAgentEntry;
  assert.equal(mainAgentName(entry, en, null), 'Codex conversation');
  assert.equal(mainAgentName({ ...entry, label: 'Launch lead' } as MainAgentEntry, en, null), 'Launch lead');
});
