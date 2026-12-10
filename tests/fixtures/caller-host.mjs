// A synthetic native parent and MCP helper. IPC replaces HTTP only in this test.
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

if (process.env.SYNTHETIC_CALLER_TRANSPORT === 'helper') {
  let sequence = 0;
  const pending = new Map();
  process.on('message', message => {
    if (message.kind !== 'response') return;
    pending.get(message.id)?.(new Response(message.body, { status: message.status }));
    pending.delete(message.id);
  });
  globalThis.fetch = (url, init) => new Promise(resolve => {
    const id = ++sequence; pending.set(id, resolve);
    const { signal, ...request } = init;
    process.send({ kind: 'request', id, url: String(url), init: request });
  });
} else {
  const [home, config, inherited, current] = process.argv.slice(2);
  if (!home || home !== process.env.HOME || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Synthetic home required');
  const folder = join(home, '.claude/sessions'); mkdirSync(folder, { recursive: true });
  const register = sessionId => writeFileSync(join(folder, `${process.pid}.json`), JSON.stringify({ pid: process.pid, sessionId, cwd: home }));
  register(current);
  const helper = spawn(process.execPath, ['--import', import.meta.url, resolve('scripts/human-input.mjs'), '--config', config], {
    env: { ...process.env, SYNTHETIC_CALLER_TRANSPORT: 'helper', CLAUDE_CODE_SESSION_ID: inherited },
    stdio: ['pipe', 'pipe', 'pipe', 'ipc'],
  });
  process.stdin.pipe(helper.stdin); helper.stdout.pipe(process.stdout); helper.stderr.pipe(process.stderr);
  helper.on('message', message => process.send(message));
  process.on('message', message => {
    if (message.kind === 'rotate') { register(message.sessionId); process.send({ kind: 'rotated' }); }
    else helper.send(message);
  });
  // Only stop the child this synthetic host created.
  process.on('SIGTERM', () => { helper.kill(); });
  process.on('disconnect', () => { helper.kill(); });
  helper.on('exit', code => process.exit(code ?? 0));
  process.send({ kind: 'ready' });
}
