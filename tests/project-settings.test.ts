import test from 'node:test';
import assert from 'node:assert/strict';
import { boardSettings, setBoardSettings } from '../shared/board-settings';
import { projectForPath, projectForPaths, projectForRepository, projectForLink, isProjectManager, noteOwnerName, repositoryLabel } from '../shared/project-settings';
import { publicBoardSettings } from '../server/board-display-settings';
import { ConfigSchema } from '../server/config';
import { ownerOf } from '../server/note-routing';

const config = { defaultsProfile: 'legacy', projects: [
  { id: 'atlas', label: 'Atlas', paths: ['/example/atlas'], pathPatterns: ['/alias(?:/|$)'], canvasPathPatterns: ['/canvas(?:/|$)'], repositories: ['acme/atlas_app'], shortLabel: 'app',
    noteOwner: 'atlas', noteOwnerNames: { en: 'the project lead', fr: 'au responsable du projet' }, managerNames: ['Atlas manager'], noteSpaces: ['harness'],
    links: [{ pattern: 'projects/7$', topics: ['sandbox'] }], catalogueTags: { 'page:synthetic': { topics: ['sandbox'], purpose: 'teach' } } },
  { id: 'private-example', private: true, noteOwner: 'atlas', repositories: ['private/notes'] },
] };

function configured(run: () => void) {
  const before = boardSettings();
  try { setBoardSettings(publicBoardSettings(ConfigSchema.parse(config))); run(); }
  finally { setBoardSettings(before); }
}

test('configured roots, aliases, links, labels and exact manager names stay in config', () => configured(() => {
  assert.equal(projectForPath('/example/atlas/child')?.id, 'atlas');
  assert.equal(projectForPath('/example/atlas-sibling'), null);
  assert.equal(projectForPath('/example/alias/child')?.id, 'atlas');
  assert.equal(projectForPaths(['/example/alias'], true), null);
  assert.equal(projectForPaths(['/example/canvas'], true)?.id, 'atlas');
  assert.equal(projectForRepository('ATLAS_APP')?.id, 'atlas');
  assert.equal(projectForRepository('other/atlas_app'), null);
  assert.equal(repositoryLabel('atlas_app'), 'app');
  assert.deepEqual(projectForLink('https://github.com/orgs/acme/projects/7'), { project: 'atlas', topics: ['sandbox'] });
  assert.equal(isProjectManager(' Atlas MANAGER ', 'atlas'), true);
  assert.equal(isProjectManager('Atlas manager investigation', 'atlas'), false);
  assert.equal(noteOwnerName('atlas'), 'the project lead');
  assert.equal(noteOwnerName('atlas', 'fr'), 'au responsable du projet');
  assert.equal(ownerOf({ project: null, ticketRef: 'acme/atlas_app#12', space: 'work' }), 'atlas');
  assert.equal(ownerOf({ project: 'private-example', ticketRef: null, space: 'work' }), null);
  assert.equal(ownerOf({ project: 'atlas', ticketRef: null, space: 'private' }), null);
}));

test('inventory tags stay server-side and unconfigured legacy projects stay empty', () => configured(() => {
  assert.equal('catalogueTags' in boardSettings().projects![0], false);
  assert.deepEqual(publicBoardSettings(ConfigSchema.parse({ defaultsProfile: 'legacy' })).projects, []);
}));

test('config rejects invalid patterns and ambiguous short repository refs remain unresolved', () => configured(() => {
  assert.equal(ConfigSchema.safeParse({ ...config, projects: [{ id: 'atlas', pathPatterns: ['['] }] }).success, false);
  setBoardSettings({ ...boardSettings(), projects: [...boardSettings().projects!, { id: 'other', repositories: ['other/atlas_app'] }] });
  assert.equal(projectForRepository('atlas_app'), null);
  assert.equal(projectForRepository('acme/atlas_app')?.id, 'atlas');
}));

test('built-in source keepers remain available without company project mappings', () => {
  const before = boardSettings();
  try {
    setBoardSettings({ ...before, projects: [] });
    assert.equal(ownerOf({ project: 'learning', space: null, ticketRef: null, fallbackOwner: 'learning' }), 'learning');
    assert.equal(ownerOf({ project: 'master-board', space: null, ticketRef: null, fallbackOwner: 'board' }), 'board');
    assert.equal(ownerOf({ project: 'learning', space: 'private', ticketRef: null, fallbackOwner: 'learning' }), null);
    assert.equal(ownerOf({ project: 'unconfigured', space: null, ticketRef: null }), null);
  } finally { setBoardSettings(before); }
});
