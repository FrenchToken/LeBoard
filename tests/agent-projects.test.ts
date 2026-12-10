import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setBoardSettings } from '../shared/board-settings';
import { SCRATCH_KEY, foldKey, groupByProject, isScratchName, nestByParent, projectIdentity } from '../src/lib/agentProjects';

const NOW = Date.parse('2026-11-15T12:00:00Z'), DAY = 86_400_000;
const ago = (days: number) => NOW - days * DAY;

test('a project is the configured Board project first, then the repository or folder name', () => {
  setBoardSettings({ owner: 'Sam', timezone: 'UTC', projects: [{ id: 'board', label: 'La Régie', paths: ['/work/board'] }, { id: 'site', repositories: ['sample/site'] }] });
  try {
    assert.deepEqual(projectIdentity({ name: 'board', directory: '/work/board/.worktrees/x', source: 'git-common-dir' }), { key: 'board:board', label: 'La Régie', configured: true, private: false, scratch: false });
    assert.equal(projectIdentity({ name: 'site', directory: '/elsewhere/site' }).key, 'board:site', 'a configured repository name matches');
    assert.deepEqual(projectIdentity({ name: 'learning', directory: '/work/learning', source: 'git-common-dir' }), { key: 'name:learning', label: 'learning', configured: false, private: false, scratch: false });
    assert.equal(projectIdentity({ directory: '/work/notes/' }).label, 'notes', 'without a provider project, the folder name');
    assert.deepEqual(projectIdentity({}), { key: '', label: null, configured: false, private: false, scratch: false });
  } finally { setBoardSettings({ owner: '', timezone: 'UTC', projects: null }); }
});

test('scratch, temporary and worktree temp folders are scratch; real names are not', () => {
  for (const name of ['scratch-2026-11-07-000edf', 'scratch-2026-11-14', 'tmp', 'temp', 'tmp-build', 'Scratch_2026-11-15-102cf9']) assert.equal(isScratchName(name), true, name);
  for (const name of ['learning', 'source', 'scratchpad-notes', 'template', 'pieces3', 'temperature']) assert.equal(isScratchName(name), false, name);
  assert.equal(projectIdentity({ name: 'x1', directory: '/private/tmp/x1', source: 'cwd' }).scratch, true, 'a folder in /tmp');
  assert.equal(projectIdentity({ name: 'abc', directory: '/tmp/regie-home/a/repo/.claude/worktrees/abc', source: 'cwd' }).scratch, true, 'a worktree temp folder');
  assert.equal(projectIdentity({ name: 'repo', directory: '/tmp/regie-home/a/repo/.claude/worktrees/abc', source: 'git-common-dir' }).scratch, false, 'a git worktree stays its repository');
});

type Row = { id: string; parent?: string; at: number };
test('sub-agents sit under their parent, newest first; a missing parent or a cycle never drops a row', () => {
  const rows: Row[] = [
    { id: 'p', at: ago(1) }, { id: 'c1', parent: 'p', at: ago(3) }, { id: 'c2', parent: 'p', at: ago(0.5) }, { id: 'g', parent: 'c1', at: ago(2) },
    { id: 'orphan', parent: 'gone', at: ago(4) }, { id: 'x', parent: 'y', at: ago(5) }, { id: 'y', parent: 'x', at: ago(6) },
  ];
  const trees = nestByParent(rows, row => row.id, row => row.parent, row => row.at);
  assert.deepEqual(trees.map(tree => tree.item.id), ['p', 'orphan', 'x']);
  const p = trees[0];
  assert.deepEqual(p.children.map(child => child.item.id), ['c2', 'c1']);
  assert.deepEqual(p.children[1].children.map(child => child.item.id), ['g']);
  assert.equal(p.size, 4); assert.equal(p.at, ago(0.5), 'a parent is as recent as its newest sub-agent');
  assert.deepEqual(trees[2].children.map(child => child.item.id), ['y'], 'the cycle breaks at its smallest ID');
});

type Chat = { id: string; project: string; at: number; scratch?: boolean; configured?: boolean };
const identity = (chat: Chat) => ({ key: `name:${chat.project}`, label: chat.project, configured: chat.configured ?? false, private: false, scratch: chat.scratch ?? false });

test('groups sort by last activity; noise folds into one Scratch & one-off group at the end', () => {
  const chats: Chat[] = [
    { id: 'l1', project: 'learning', at: ago(2) }, { id: 'l2', project: 'learning', at: ago(10) },
    { id: 's1', project: 'scratch-2026-11-07-000edf', at: ago(0.1), scratch: true }, { id: 's2', project: 'scratch-2026-11-07-000edf', at: ago(1), scratch: true },
    { id: 'one-old', project: 'quitter', at: ago(9) }, { id: 'one-new', project: 'fresh', at: ago(3) },
    { id: 'board', project: 'board', at: ago(40), configured: true },
    { id: 'old1', project: 'archive', at: ago(30) }, { id: 'old2', project: 'archive', at: ago(31) },
  ];
  const plain = groupByProject(chats, { identity, at: chat => chat.at, now: NOW });
  assert.deepEqual(plain.map(group => group.label), ['scratch-2026-11-07-000edf', 'learning', 'fresh', 'quitter', 'archive', 'board']);
  assert.deepEqual(plain.filter(group => group.noise).map(group => group.label), ['scratch-2026-11-07-000edf', 'quitter']);
  const folded = groupByProject(chats, { identity, at: chat => chat.at, now: NOW, foldNoise: true });
  assert.deepEqual(folded.map(group => group.key), ['name:learning', 'name:fresh', 'name:archive', 'name:board', SCRATCH_KEY]);
  const scratch = folded.at(-1)!;
  assert.deepEqual(scratch.items.map(chat => chat.id), ['s1', 's2', 'one-old']);
  assert.equal(scratch.count, 3);
  assert.equal(groupByProject(chats.slice(0, 2), { identity, at: chat => chat.at, now: NOW, foldNoise: true }).some(group => group.key === SCRATCH_KEY), false, 'no empty scratch group');
});

test('a group counts every conversation, sub-agents included; two recent conversations make a real project', () => {
  type Tree = { id: string; project: string; at: number; times: number[] };
  const trees: Tree[] = [{ id: 'a', project: 'pieces', at: ago(9), times: [ago(9), ago(12)] }];
  const [group] = groupByProject(trees, { identity: tree => ({ key: `name:${tree.project}`, label: tree.project, configured: false, private: false, scratch: false }), at: tree => tree.at, size: tree => tree.times.length, times: tree => tree.times, now: NOW });
  assert.equal(group.count, 2);
  assert.equal(group.noise, false, 'one parent with one recent sub-agent is a real project');
});

test('fold keys never hold a project name', () => {
  const key = foldKey('name:tangerine harbour');
  assert.match(key, /^[0-9a-z]+$/);
  assert.equal(key, foldKey('name:tangerine harbour'));
  assert.notEqual(key, foldKey('name:learning'));
});
