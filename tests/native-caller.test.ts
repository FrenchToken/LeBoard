import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { claudeCallerSession } from '../scripts/native-caller.mjs';

test('the native parent record refreshes every call; unrelated, malformed and linked records grant nothing', () => {
  const home = mkdtempSync(join(tmpdir(), 'native-caller-')), inherited = randomUUID(), first = randomUUID(), resumed = randomUUID();
  const pid = 42001, folder = join(home, 'sessions'), file = join(folder, `${pid}.json`);
  const env = { CLAUDE_CONFIG_DIR: home, CLAUDE_CODE_SESSION_ID: inherited };
  mkdirSync(folder);
  try {
    writeFileSync(join(folder, '42002.json'), JSON.stringify({ pid: 42002, sessionId: resumed }));
    assert.equal(claudeCallerSession(env, pid), inherited, 'never choose the newest or another process');
    writeFileSync(file, JSON.stringify({ pid, sessionId: first })); assert.equal(claudeCallerSession(env, pid), first);
    writeFileSync(file, JSON.stringify({ pid, sessionId: resumed })); assert.equal(claudeCallerSession(env, pid), resumed);
    for (const bad of ['{', JSON.stringify({ pid: 42002, sessionId: first }), JSON.stringify({ pid, sessionId: '../other' }), 'x'.repeat(256 * 1024 + 1)]) {
      writeFileSync(file, bad); assert.equal(claudeCallerSession(env, pid), inherited);
    }
    rmSync(file); symlinkSync(join(folder, '42002.json'), file); assert.equal(claudeCallerSession(env, pid), inherited);
    assert.equal(claudeCallerSession({ CLAUDE_CONFIG_DIR: home }, pid), undefined);
  } finally { rmSync(home, { recursive: true, force: true }); }
});
