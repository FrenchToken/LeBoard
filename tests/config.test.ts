import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { resolveDataDirectory } from '../server/config';

test('checkout and service use the migrated data while demo stays isolated', () => {
  const root = mkdtempSync(join(tmpdir(), 'board-config-'));
  try {
    mkdirSync(join(root, '.local'));
    assert.equal(resolveDataDirectory(root, false), join(root, '.local'));
    const migrated = join(root, 'application-support', 'data');
    writeFileSync(join(root, '.local/service-data.json'), JSON.stringify({ directory: migrated }));
    assert.equal(resolveDataDirectory(root, false), migrated);
    assert.equal(resolveDataDirectory(root, true), join(root, '.local/demo'));
    assert.equal(resolveDataDirectory(root, false, './explicit'), join(root, 'explicit'));
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a damaged migration pointer fails instead of opening an old or empty board', () => {
  const root = mkdtempSync(join(tmpdir(), 'board-config-'));
  try {
    mkdirSync(join(root, '.local'));
    writeFileSync(join(root, '.local/service-data.json'), JSON.stringify({ directory: '../wrong' }));
    assert.throws(() => resolveDataDirectory(root, false), /Emplacement des données/);
    assert.equal(resolveDataDirectory(root, true), join(root, '.local/demo'));
  } finally { rmSync(root, { recursive: true, force: true }); }
});
