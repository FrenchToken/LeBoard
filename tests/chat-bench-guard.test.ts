import test from 'node:test';
import assert from 'node:assert/strict';
import { findViolations, isForbiddenCommand, parseProcessList } from '../scripts/chat-bench/guard';

test('the bench guard names a real model process and leaves the bench own tools alone', () => {
  for (const command of ['/opt/homebrew/bin/codex app-server --listen stdio://', 'codex exec', '/usr/local/bin/claude --resume x', '/bin/sh /tmp/x/selftest/codex',
    '/x/node --import tsx /repo/scripts/newsroom.ts daily catch-up', 'node scripts/work-brief.ts', '/x/codex-aarch64-apple-darwin', 'node /r/node_modules/@anthropic-ai/claude-agent-sdk/cli.js']) {
    assert.equal(isForbiddenCommand(command), true, command);
  }
  for (const command of ['/x/Chromium --user-data-dir=/private/tmp/claude-501/abc/chat-bench-chromium-1 about:blank', 'sleep 600', '/usr/bin/python3 /repo/scripts/native-processes.py',
    '/x/node --import tsx scripts/chat-bench/round.ts --label a', 'ps -axo pid=', 'git -C /tmp/claude-501/x rev-parse',
    '/x/node --import tsx --test tests/account-limits.test.ts tests/codex-activity.test.ts tests/claude-limits.test.ts', '/x/node --import tsx /repo/tests/codex-work-inventory.test.ts']) {
    assert.equal(isForbiddenCommand(command), false, command);
  }
});

test('the bench guard fails only on a new process under the bench', () => {
  const rows = parseProcessList(['   10    1    10 /x/codex app-server', '   20    1    20 /x/node round.ts', '   21   20    20 /x/chromium', '   22   21    20 /x/codex exec', '   23    1    23 /x/codex exec', '   24    1    24 /x/codex --cd /tmp/bench-home'].join('\n'));
  // 10: older than the bench. 22: its descendant. 23: someone else's. 24: names its home, though it left the group.
  assert.deepEqual(findViolations(rows, new Set([10]), 20, '/tmp/bench-home').map(row => row.pid), [22, 24]);
});

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

test('chat-bench --help and -h print usage without running or writing docs/chat-quality-scores.md', () => {
  const repo = resolve(import.meta.dirname, '..');
  const scoresPath = resolve(repo, 'docs/chat-quality-scores.md');
  const before = readFileSync(scoresPath, 'utf8');
  for (const flag of ['--help', '-h']) {
    const out = execFileSync(process.execPath, ['--import', 'tsx', 'scripts/chat-bench/run.ts', flag], {
      cwd: repo,
      encoding: 'utf8',
      timeout: 10_000,
    });
    assert.match(out, /Usage:.*scripts\/chat-bench\/run\.ts/);
    assert.match(out, /--script/);
  }
  assert.equal(readFileSync(scoresPath, 'utf8'), before);
});
