import { useSyntheticProjects } from './fixtures/project-config';
useSyntheticProjects();
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ownerOf, routeNote, projectManagerAmong, type NoteTarget } from '../server/note-routing';
import type { AgentSession } from '../shared/contracts';
import { en } from '../src/i18n/en';
import { fr } from '../src/i18n/fr';

const target: NoteTarget = { creator: 'claude:maker', project: 'atlas', space: 'work', ticketRef: null };
const session = (id: string, patch: Partial<AgentSession> = {}) => ({ id, title: 'Synthetic agent', ...patch } as AgentSession);

test('owners come from project, ticket or space, and private material never uses owner fallback', () => {
  for (const [patch, owner] of [
    [{ project: 'atlas' }, 'atlas'], [{ project: 'learning' }, 'learning'], [{ project: 'master-board' }, 'board'],
    [{ project: null, ticketRef: 'example/regie#66' }, 'board'], [{ project: null, ticketRef: 'acme-ai/atlas_app#12' }, 'atlas'],
    [{ project: null, space: 'learning' }, 'learning'], [{ project: null, space: 'harness' }, 'atlas'],
    [{ project: 'career' }, null], [{ space: 'private' }, null], [{ project: 'acme-os' }, null],
  ] as const) assert.equal(ownerOf({ ...target, ...patch }), owner);
});

test('the creator gets the note; its current Desktop session continues the same conversation', async () => {
  const maker = session('claude:maker', { desktopConversation: { id: 'desktop', currentSessionId: 'claude:current', previousSessionIds: ['claude:maker'], source: 'synthetic' } });
  let owners = 0;
  const deps = { session: async (id: string) => id === maker.id ? maker : session(id), owner: async () => { owners++; return 'claude:owner'; } };
  assert.deepEqual(await routeNote(target, deps), { to: 'claude:current', via: 'continued', owner: 'atlas' });
  assert.equal(owners, 0);
  assert.deepEqual(await routeNote(target, { ...deps, session: async () => null }), { to: maker.id, via: 'creator', owner: 'atlas' }, 'an unlisted creator is tried before owner fallback');
});

test('task-only creators and unknown creators use the owner; no owner is an honest refusal', async () => {
  const task = session('claude:maker', { spawnedBy: { address: 'task-only' } as AgentSession['spawnedBy'] });
  const deps = { session: async () => task, owner: async () => 'claude:owner' };
  assert.deepEqual(await routeNote(target, deps), { to: 'claude:owner', via: 'owner', owner: 'atlas' });
  assert.deepEqual(await routeNote({ ...target, creator: null }, deps), { to: 'claude:owner', via: 'owner', owner: 'atlas' });
  assert.deepEqual(await routeNote(target, { ...deps, owner: async () => null }), { to: null, code: 'NOTE_OWNER_NOT_FOUND', owner: 'atlas' });
  let ownerCalls = 0;
  assert.deepEqual(await routeNote({ ...target, space: 'private' }, { ...deps, owner: async () => { ownerCalls++; return 'claude:owner'; } }), { to: null, code: 'PAGE_CREATOR_GONE', owner: null });
  assert.equal(ownerCalls, 0);
});

test('atlas manager discovery chooses an exact name, current conversation and newest activity', () => {
  const old = session('claude:old', { title: 'atlas manager', lastActivityAt: '2026-11-01T00:00:00Z' });
  const current = session('claude:current', { title: 'atlas manager', lastActivityAt: '2026-11-02T00:00:00Z' });
  const prior = session('claude:prior', { title: 'atlas manager', lastActivityAt: '2026-11-04T00:00:00Z', desktopConversation: { id: 'desktop', currentSessionId: current.id, previousSessionIds: ['claude:prior'], source: 'synthetic' } });
  const archived = session('claude:archived', { title: 'atlas manager', lastActivityAt: '2026-11-05T00:00:00Z', archived: { at: '2026-11-05T00:00:00Z' } });
  assert.equal(projectManagerAmong([old, current, prior, archived, session('claude:other', { title: 'atlas manager investigation' })], 'atlas'), current.id);
  assert.equal(projectManagerAmong([session('claude:unknown', { title: 'atlas-manager' }), old], 'atlas'), old.id);
  assert.equal(projectManagerAmong([], 'atlas'), null);
});

test('delivery copy names owner fallback and reports blocked and uncertain outcomes in words', () => {
  for (const messages of [en, fr]) {
    for (const code of ['NOTE_OWNER_NOT_FOUND', 'PAGE_CREATOR_UNKNOWN', 'NOTE_SEND_INTERRUPTED']) {
      const copy = messages.pageNotes.delivery('blocked', code, undefined, 'atlas');
      assert.ok(!copy.includes(code));
    }
    assert.notEqual(messages.pageNotes.delivery('queued', null, 'owner', 'learning'), messages.pageNotes.delivery('queued', null));
    assert.notEqual(messages.pageNotes.delivery('queued', null, 'continued'), messages.pageNotes.delivery('queued', null));
    assert.ok(messages.pageNotes.retry);
  }
});
