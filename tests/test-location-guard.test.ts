import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { refuseDefaultLocationInTest, underNodeTest } from '../scripts/test-location-guard.mjs';
import { resolveDataDirectory } from '../server/config';
import { boardPaths } from '../scripts/config-paths.mjs';

const inTest = { NODE_TEST_CONTEXT: 'child-v8' };
const refused = (error: NodeJS.ErrnoException) => error.code === 'TEST_DEFAULT_LOCATION';

test('the node test runner is detected, and a plain run is not', () => {
  assert.equal(underNodeTest(inTest), true);
  assert.equal(underNodeTest({}), false);
  assert.equal(Boolean(process.env.NODE_TEST_CONTEXT), true, 'this file runs under node --test');
});

test('a default location outside the temp folder is refused in a test, with the code and what to set', () => {
  assert.throws(() => refuseDefaultLocationInTest('/tmp/regie-home/someone/checkout/.local', inTest), (error: NodeJS.ErrnoException) =>
    refused(error) && /MASTER_BOARD_DATA_DIR/.test(error.message));
  assert.doesNotThrow(() => refuseDefaultLocationInTest('/tmp/regie-home/someone/checkout/.local', {}));
  assert.doesNotThrow(() => refuseDefaultLocationInTest(join(tmpdir(), 'x', '.local'), inTest));
});

test('resolveDataDirectory refuses the repository default in a test, and takes an explicit folder or demo', () => {
  const repo = resolve('.');
  assert.throws(() => resolveDataDirectory(repo, false), refused);
  const temp = mkdtempSync(join(tmpdir(), 'location-guard-'));
  try {
    assert.equal(resolveDataDirectory(repo, false, temp), temp);
    assert.equal(resolveDataDirectory(repo, true), join(repo, '.local/demo'));
    assert.equal(resolveDataDirectory(temp, false), join(temp, '.local'), 'a temp checkout is not the owner\'s location');
  } finally { rmSync(temp, { recursive: true, force: true }); }
});

test('boardPaths refuses the default data folder in a test unless MASTER_BOARD_DATA_DIR is set', () => {
  const saved = process.env.MASTER_BOARD_DATA_DIR; delete process.env.MASTER_BOARD_DATA_DIR;
  const temp = mkdtempSync(join(tmpdir(), 'location-guard-'));
  try {
    assert.throws(() => boardPaths(temp, resolve('.')).dataDir, refused);
    process.env.MASTER_BOARD_DATA_DIR = temp;
    assert.equal(boardPaths(temp, resolve('.')).dataDir, temp);
  } finally {
    if (saved === undefined) delete process.env.MASTER_BOARD_DATA_DIR; else process.env.MASTER_BOARD_DATA_DIR = saved;
    rmSync(temp, { recursive: true, force: true });
  }
});

test('reading learningRoot does not resolve the data folder; reading dataDir does', () => {
  const saved = process.env.MASTER_BOARD_DATA_DIR; delete process.env.MASTER_BOARD_DATA_DIR;
  const temp = mkdtempSync(join(tmpdir(), 'location-guard-'));
  try {
    const paths = boardPaths(temp, temp);
    assert.equal(paths.learningRoot, join(temp, 'Regie/learning'));
    assert.equal(paths.dataDir, join(temp, '.local'), 'a temp checkout is not the owner\'s location');
    assert.throws(() => boardPaths(temp, resolve('.')).dataDir, refused);
  } finally { if (saved !== undefined) process.env.MASTER_BOARD_DATA_DIR = saved; rmSync(temp, { recursive: true, force: true }); }
});

test('under the test runner a pointer file and its config.json are not read; with MASTER_BOARD_DATA_DIR they are', () => {
  const saved = process.env.MASTER_BOARD_DATA_DIR; delete process.env.MASTER_BOARD_DATA_DIR;
  const checkout = mkdtempSync(join(tmpdir(), 'location-guard-')), data = mkdtempSync(join(tmpdir(), 'location-guard-'));
  try {
    mkdirSync(join(checkout, '.local'));
    writeFileSync(join(checkout, '.local/service-data.json'), JSON.stringify({ directory: data }));
    writeFileSync(join(data, 'config.json'), JSON.stringify({ personal: { learningRoot: '/synthetic/learning', memoryRoot: '/synthetic/memory' } }));
    const closed = boardPaths(checkout, checkout);
    assert.equal(closed.learningRoot, join(checkout, 'Regie/learning'));
    assert.equal(closed.memoryRoot, join(checkout, 'Regie/memory'));
    assert.deepEqual(closed.config, {});
    process.env.MASTER_BOARD_DATA_DIR = data;
    const open = boardPaths(checkout, checkout);
    assert.equal(open.learningRoot, '/synthetic/learning');
    assert.equal(open.dataDir, data);
  } finally {
    if (saved === undefined) delete process.env.MASTER_BOARD_DATA_DIR; else process.env.MASTER_BOARD_DATA_DIR = saved;
    rmSync(checkout, { recursive: true, force: true }); rmSync(data, { recursive: true, force: true });
  }
});

test('resolveDataDirectory does not read the pointer of a non-temp checkout in a test', () => {
  assert.throws(() => resolveDataDirectory(resolve('.'), false), refused);
});
