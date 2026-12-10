import assert from 'node:assert/strict';
import test from 'node:test';
import {
  folderCopyPath,
  folderSupportsFsCreate,
  resolveFolderRenamePath,
  workItemCopyId,
} from '../src/lib/contextMenuHelpers';

test('folderSupportsFsCreate allows custom FS folders, local projects, and root project scopes; blocks locked/kind/topic/private', () => {
  assert.equal(
    folderSupportsFsCreate({ key: 'fs:project:alpha::Design/Specs', isCustomFolder: true, projectScope: 'project:alpha', private: false, icon: 'folder' }, false),
    true,
  );
  assert.equal(
    folderSupportsFsCreate({ key: 'local:p1', localProjectId: 'p1', projectScope: 'local:p1', private: false, icon: 'folder' }, false),
    true,
  );
  assert.equal(
    folderSupportsFsCreate({ key: 'project:alpha', projectScope: 'project:alpha', private: false, icon: 'folder' }, false),
    true,
  );
  assert.equal(
    folderSupportsFsCreate({ key: 'none', projectScope: 'none', private: false, icon: 'none' }, false),
    true,
  );
  assert.equal(
    folderSupportsFsCreate({ key: 'project:alpha/explanation', projectScope: 'project:alpha', kind: 'explanation', private: false, icon: 'explanation' }, false),
    false,
  );
  assert.equal(
    folderSupportsFsCreate({ key: 'topic:runtime', projectScope: 'project:alpha', private: false, icon: 'topic' }, false),
    false,
  );
  assert.equal(
    folderSupportsFsCreate({ key: 'local:secret', localProjectId: 'secret', projectScope: 'local:secret', private: true, icon: 'private' }, false),
    false,
  );
  assert.equal(
    folderSupportsFsCreate({ key: 'local:p1', localProjectId: 'p1', projectScope: 'local:p1', private: false, icon: 'folder' }, true),
    false,
  );
});

test('resolveFolderRenamePath renames in place for bare names, supports explicit paths, and rejects empty or descendant cycles', () => {
  assert.equal(resolveFolderRenamePath('Architecture/Voice', 'Audio'), 'Architecture/Audio');
  assert.equal(resolveFolderRenamePath('Architecture/Voice', 'Platform/Audio'), 'Platform/Audio');
  assert.equal(resolveFolderRenamePath('Notes', 'Drafts'), 'Drafts');
  assert.equal(resolveFolderRenamePath('Architecture/Voice', 'Voice'), 'Architecture/Voice');
  assert.equal(resolveFolderRenamePath('Architecture/Voice', '   '), null);
  assert.equal(resolveFolderRenamePath('Architecture', 'Architecture/Nested'), null);
  assert.equal(resolveFolderRenamePath('Architecture/Voice', '../'), null);
});

test('folderCopyPath prefers explicit fsPath and otherwise joins localized trail labels', () => {
  assert.equal(folderCopyPath({ key: 'fs:project:alpha::Design/UI', fsPath: 'Design/UI' }, ['Alpha', 'Design', 'UI']), 'Design/UI');
  assert.equal(folderCopyPath({ key: 'project:alpha/explanation', fsPath: null }, ['Alpha', 'Explanations']), 'Alpha/Explanations');
  assert.equal(folderCopyPath({ key: 'none', fsPath: undefined }, []), 'none');
});

test('workItemCopyId uses #number for GitHub issues and canonical Board ID for local tickets and todos', () => {
  assert.equal(
    workItemCopyId({ github: 412, item: { kind: 'ticket', entry: { ticket: { id: 'gh:org/repo#412' } } } }),
    '#412',
  );
  assert.equal(
    workItemCopyId({ github: null, item: { kind: 'ticket', entry: { ticket: { id: 'local:task-9' } } } }),
    'local:task-9',
  );
  assert.equal(
    workItemCopyId({ github: null, item: { kind: 'todo', row: { id: 'todo:abc-1' } } }),
    'todo:abc-1',
  );
});
