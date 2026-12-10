import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NativeRpc, STANDARD_TIER_ARGS } from '../server/native-rpc';

/* Owner, 6 Nov: never fast mode. His Codex config sets service_tier = "priority"; the app-server the Board spawns must get the standard tier. */
test('the Codex app-server is spawned with the standard service tier before any caller config', async () => {
  const root = mkdtempSync(join(tmpdir(), 'native-rpc-tier-')), record = join(root, 'args.txt'), fake = join(root, 'codex');
  writeFileSync(fake, `#!/bin/sh\nprintf '%s\\n' "$@" > "${record}"\nexit 0\n`); chmodSync(fake, 0o755);
  try {
    const rpc = new NativeRpc(root, undefined, undefined, fake, ['-c', 'developer_instructions="synthetic"']);
    await rpc.exited.catch(() => undefined);
    const args = readFileSync(record, 'utf8').trim().split('\n');
    assert.deepEqual(args.slice(0, 2), [...STANDARD_TIER_ARGS]);
    assert.deepEqual(args.slice(2, 4), ['-c', 'developer_instructions="synthetic"'], 'the caller config comes after the tier');
    assert.deepEqual(args.slice(4), ['app-server', '--listen', 'stdio://']);
    assert.ok(!args.some(a => /priority|fast/.test(a)));
    await rpc.close().catch(() => undefined);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
