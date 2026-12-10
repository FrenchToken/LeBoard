import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import { nativeNewsCall } from '../server/news-native';
import { stopReaderProcess } from '../server/reader-process';

const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
async function until(check: () => boolean, milliseconds = 2000) {
  const end = Date.now() + milliseconds;
  while (!check() && Date.now() < end) await delay(20);
  assert.ok(check(), 'synthetic process condition reached before deadline');
}
function fixture(exitLauncherEarly = false) {
  const root = mkdtempSync(join(tmpdir(), 'news-native-')), bin = join(root, 'bin'); mkdirSync(bin);
  const pids = join(root, 'pids.json'), ready = join(root, 'ready'), signalled = join(root, 'signalled');
  const child = join(root, 'child.cjs');
  writeFileSync(child, `const fs=require('node:fs');process.on('SIGTERM',()=>{});fs.writeFileSync(${JSON.stringify(ready)},'ready');setInterval(()=>{},100);`);
  const launcher = join(bin, 'codex');
  writeFileSync(launcher, `#!${process.execPath}
const fs=require('node:fs'),{spawn}=require('node:child_process'),args=process.argv.slice(2);
process.stdin.resume();
if(process.env.SYNTHETIC_READER_NORMAL==='1'){
 process.on('SIGTERM',()=>fs.writeFileSync(${JSON.stringify(signalled)},'term'));
 fs.writeFileSync(args[args.indexOf('--output-last-message')+1],JSON.stringify({ready:true}));
 console.log(JSON.stringify({type:'thread.started',thread_id:'10000000-0000-4000-8000-000000000001'}));
}else{
 const child=spawn(process.execPath,[${JSON.stringify(child)}],{stdio:'inherit'});
 fs.writeFileSync(${JSON.stringify(pids)},JSON.stringify([process.pid,child.pid]));
 if(${JSON.stringify(exitLauncherEarly)}){
  const ready=setInterval(()=>{if(fs.existsSync(${JSON.stringify(ready)})){clearInterval(ready);process.exit(0);}},10);
 }else setInterval(()=>{},100);
}
`, { mode: 0o700 });
  return { root, bin, pids, ready, signalled, launcher, async close() {
    if (existsSync(pids)) for (const pid of JSON.parse(readFileSync(pids, 'utf8'))) {
      if (alive(pid)) { try { process.kill(pid, 'SIGKILL'); } catch { /* Only this fixture's children. */ } }
    }
    rmSync(root, { recursive: true, force: true });
  } };
}

test('news timeout kills a launcher and its TERM-resistant child within two seconds', async () => {
  const f = fixture(), previous = process.env.PATH; process.env.PATH = f.bin;
  try {
    // The default TERM action ends the launcher first. Its child must still receive KILL.
    const call = nativeNewsCall({ provider: 'codex', selection: { provider: 'codex', model: 'gpt-6-luna', effort: 'max' }, directory: join(f.root, 'run'), prompt: 'Synthetic input.', schema: z.object({ ready: z.boolean() }), onSession: () => {}, timeoutMs: 500 });
    const rejected = assert.rejects(call, /NEWS_MODEL_TIMEOUT/);
    await until(() => existsSync(f.ready));
    const pids: number[] = JSON.parse(readFileSync(f.pids, 'utf8'));
    await rejected;
    await until(() => pids.every(pid => !alive(pid)));
    assert.equal(existsSync(join(f.root, 'run', 'receipt.json')), false);
  } finally { process.env.PATH = previous; await f.close(); }
});

test('a reader that exits normally receives no shutdown signal', async () => {
  const f = fixture(), previous = process.env.PATH; process.env.PATH = f.bin; process.env.SYNTHETIC_READER_NORMAL = '1';
  try {
    const result = await nativeNewsCall({ provider: 'codex', selection: { provider: 'codex', model: 'gpt-6-luna', effort: 'max' }, directory: join(f.root, 'run'), prompt: 'Synthetic input.', schema: z.object({ ready: z.boolean() }), onSession: () => {}, timeoutMs: 2000 });
    assert.deepEqual(result.value, { ready: true });
    assert.ok(existsSync(join(f.root, 'run', 'receipt.json')));
    assert.equal(existsSync(f.signalled), false);
  } finally { process.env.PATH = previous; delete process.env.SYNTHETIC_READER_NORMAL; await f.close(); }
});

test('news timeout stops inherited streams after the launcher has already exited', async () => {
  const f = fixture(true), previous = process.env.PATH; process.env.PATH = f.bin;
  try {
    const call = nativeNewsCall({ provider: 'codex', selection: { provider: 'codex', model: 'gpt-6-luna', effort: 'max' }, directory: join(f.root, 'run'), prompt: 'Synthetic input.', schema: z.object({ ready: z.boolean() }), onSession: () => {}, timeoutMs: 1500 });
    const rejected = assert.rejects(call, /NEWS_MODEL_TIMEOUT/);
    await until(() => existsSync(f.ready));
    const [launcher, descendant]: number[] = JSON.parse(readFileSync(f.pids, 'utf8'));
    await until(() => !alive(launcher), 1000);
    assert.equal(alive(descendant), true, 'the descendant keeps the inherited streams open after launcher exit');
    await rejected;
    await until(() => !alive(launcher) && !alive(descendant));
    assert.equal(existsSync(join(f.root, 'run', 'receipt.json')), false);
  } finally { process.env.PATH = previous; await f.close(); }
});

test('a non-group launcher uses its captured descendants when group signalling is unavailable', async () => {
  const f = fixture();
  const child = spawn(process.execPath, [f.launcher], { cwd: f.root, stdio: 'ignore' });
  try {
    // The child can write ready before the parent finishes writing its PID record.
    await until(() => {
      try { return existsSync(f.ready) && JSON.parse(readFileSync(f.pids, 'utf8')).length === 2; }
      catch { return false; }
    });
    const pids: number[] = JSON.parse(readFileSync(f.pids, 'utf8'));
    stopReaderProcess(child); stopReaderProcess(child);
    await until(() => pids.every(pid => !alive(pid)));
  } finally { await f.close(); }
});
