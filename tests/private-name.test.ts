import test from 'node:test';
import assert from 'node:assert/strict';
import { ownProjectShown, privateName, privateNameOrNull, privateNameSeen, projectName, setNameObserver, setNameReveal, setPrivateNameLabels } from '../src/lib/privateName';
import './private-patterns';

test('3/11: resolved names go through one gate; the reveal brings them back', () => {
  setNameReveal(false);
  assert.equal(privateName('Synthetic ledger chat'), 'Synthetic ledger chat');
  assert.equal(privateNameSeen(), false);
  assert.equal(privateName("Acme zephyr"), 'Private conversation');
  assert.equal(privateName("Acme zephyr", 'agent'), 'Private agent');
  assert.equal(privateName("/tmp/regie-home/someone/projects/zephyr-prep"), 'Private conversation', 'a folder path is a label too');
  assert.equal(privateNameSeen(), true);
  assert.equal(privateNameOrNull(null), null);
  setPrivateNameLabels({ conversation: 'Conversation privée', agent: 'Agent privé', untitled: 'Privé' });
  assert.equal(privateName("Globex zephyr", 'agent'), 'Agent privé');
  setNameReveal(true);
  assert.equal(privateName("Acme zephyr"), "Acme zephyr");
  setNameReveal(false);
  setPrivateNameLabels({ conversation: 'Private conversation', agent: 'Private agent', untitled: 'Private' });
});

test('3/11 (Sol, b3db023): privacy decisions read raw names; a masked name reaching one still counts as private', async () => {
  const { privateRow } = await import('../src/lib/todayPage');
  const { agentNamesRaw, agentName } = await import('../src/lib/agents');
  setNameReveal(false);
  const session = { id: 'claude:s', provider: 'claude', nativeId: 's', title: 'Synthetic chat', nativeTitle: null, preferences: { titleOverride: null }, identity: null, registration: { name: "Acme zephyr" } } as never;
  const named = { id: 'claude:n', provider: 'claude', nativeId: 'n', title: "Acme zephyr", nativeTitle: null, preferences: { titleOverride: null }, identity: null } as never;
  // Shown name is masked; the decision still sees the raw one.
  assert.equal(agentName(named), 'Private conversation');
  assert.equal(privateRow(['Confirm the 17:00 appointment?', ...agentNamesRaw(named)]), true);
  assert.equal(privateRow(['Confirm the 17:00 appointment?', ...agentNamesRaw(session)]), true, 'a registration name counts too');
  assert.equal(privateRow(['Confirm the 17:00 appointment?', ...agentNamesRaw(null)]), false);
  // Safety net: a field that is exactly a masked name is private.
  assert.equal(privateRow(['Confirm the 17:00 appointment?', agentName(named)]), true);
  assert.equal(privateRow(['Confirm the 17:00 appointment?', 'Synthetic chat']), false);
});

test('15/11: his own local project shows its real title; an observer and other projects keep the gate', () => {
  setNameReveal(false);
  setNameObserver(false);
  assert.equal(projectName("zephyr garden plan", true), "zephyr garden plan", 'a local project in his own view');
  assert.equal(projectName("zephyr garden plan", false), 'Private conversation', 'a GitHub or configured project');
  assert.equal(privateName("zephyr garden plan"), 'Private conversation', 'conversations and other names are unchanged');
  assert.equal(ownProjectShown(true), true);
  assert.equal(ownProjectShown(false), false);
  setNameObserver(true);
  assert.equal(projectName("zephyr garden plan", true), 'Private conversation', 'an observer never sees it');
  assert.equal(ownProjectShown(true), false);
  setNameObserver(false);
});
