import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync, appendFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { confirmCaller } from '../server/native-inputs';
import { currentSearchWorker } from '../server/transcript-search-client';
import { writeLargeTranscript, toolRow, chatRow } from './large-transcript-fixture';

/*
 * #583: every way the transcript-search worker can fail refuses the proof (UNCONFIRMED_CALLER) and never accepts one,
 * and the next proof works. Synthetic transcripts in a temp HOME only. The tests share one process, so they run in order:
 * the last one makes the process give up the worker.
 */
const MB = 1024 * 1024;
const identity = (parentSessionId: string, toolUseId: string) => ({ provider: 'claude' as const, parentSessionId, toolUseId });
const expect = { tools: ['board_project'] };

async function session(extraMB = 0) {
  const home = await mkdtemp(join(tmpdir(), 'proof-fail-')), id = randomUUID();
  const project = join(home, '.claude/projects/synthetic');
  mkdirSync(project, { recursive: true });
  const path = join(project, `${id}.jsonl`);
  if (extraMB) await writeLargeTranscript(path, id, extraMB * MB, {}); else writeFileSync(path, chatRow(id, 0));
  /** Add a call row; returns its id. */
  const call = () => { const toolUseId = `toolu_${randomUUID()}`; appendFileSync(path, toolRow(id, toolUseId, 'board_project', {})); return toolUseId; };
  return { home, id, call, close: () => rm(home, { recursive: true, force: true }) };
}
const refused = (p: Promise<unknown>) => p.then(() => 'proven', (e: any) => e.code === 'UNCONFIRMED_CALLER' ? `refused:${e.evidence ?? ''}` : `other:${e.code ?? e.message}`);
async function untilWorker() { for (let i = 0; i < 400 && !currentSearchWorker(); i++) await delay(5); return currentSearchWorker(); }

test('#583: a call that is not in the last 16 MB still gives the transcript-too-large evidence from the worker', { timeout: 120_000 }, async () => {
  const s = await session();
  try {
    const old = s.call();
    await writeLargeTranscript(join(s.home, '.claude/projects/synthetic', `${s.id}.jsonl`), s.id, 40 * MB, { append: true });
    assert.equal(await refused(confirmCaller(s.home, identity(s.id, old), expect)), 'refused:transcript-too-large');
    assert.ok(currentSearchWorker(), 'the worker served this proof');
    const fresh = s.call();
    assert.equal((await confirmCaller(s.home, identity(s.id, fresh), expect)).sessionId, `claude:${s.id}`);
  } finally { await s.close(); }
});

test('#583: a worker killed in the middle of a search refuses that proof, and the next proof works with a new worker', async () => {
  const s = await session();
  try {
    const warm = s.call();
    assert.equal((await confirmCaller(s.home, identity(s.id, warm), expect)).sessionId, `claude:${s.id}`);
    const first = currentSearchWorker();
    // A call that is not written yet: the proof is searching when the worker dies.
    const proof = refused(confirmCaller(s.home, identity(s.id, `toolu_${randomUUID()}`), expect));
    await currentSearchWorker()!.terminate();
    assert.match(await proof, /^refused/);
    const next = s.call();
    assert.equal((await confirmCaller(s.home, identity(s.id, next), expect)).sessionId, `claude:${s.id}`);
    assert.notEqual(currentSearchWorker(), first, 'a new worker serves the next proof');
  } finally { await s.close(); }
});

test('#583: a stuck worker is refused by the run timeout, then replaced', async () => {
  const s = await session(), dir = await mkdtemp(join(tmpdir(), 'proof-stuck-')), stuck = join(dir, 'stuck.mjs');
  const saved = { file: process.env.MASTER_BOARD_PROOF_WORKER_FILE, ms: process.env.MASTER_BOARD_PROOF_RUN_TIMEOUT_MS };
  try {
    writeFileSync(stuck, "import { parentPort } from 'node:worker_threads'; parentPort.on('message', () => {}); setInterval(() => {}, 1000);");
    await currentSearchWorker()?.terminate(); await delay(50);
    process.env.MASTER_BOARD_PROOF_WORKER_FILE = pathToFileURL(stuck).pathname;
    process.env.MASTER_BOARD_PROOF_RUN_TIMEOUT_MS = '300';
    const started = Date.now();
    assert.match(await refused(confirmCaller(s.home, identity(s.id, s.call()), expect)), /^refused/);
    assert.ok(Date.now() - started < 3000, 'the timeout ended the proof');
    delete process.env.MASTER_BOARD_PROOF_WORKER_FILE; delete process.env.MASTER_BOARD_PROOF_RUN_TIMEOUT_MS;
    assert.equal((await confirmCaller(s.home, identity(s.id, s.call()), expect)).sessionId, `claude:${s.id}`);
  } finally {
    for (const [k, v] of [['MASTER_BOARD_PROOF_WORKER_FILE', saved.file], ['MASTER_BOARD_PROOF_RUN_TIMEOUT_MS', saved.ms]] as const) if (v === undefined) delete process.env[k]; else process.env[k] = v;
    await s.close(); await rm(dir, { recursive: true, force: true });
  }
});

test('#583: MASTER_BOARD_PROOF_IN_THREAD=1 proves in the server thread, without a worker', async () => {
  const s = await session();
  try {
    await currentSearchWorker()?.terminate(); await delay(50);
    process.env.MASTER_BOARD_PROOF_IN_THREAD = '1';
    assert.equal((await confirmCaller(s.home, identity(s.id, s.call()), expect)).sessionId, `claude:${s.id}`);
    assert.equal(currentSearchWorker(), null);
    assert.equal(await refused(confirmCaller(s.home, identity(s.id, `toolu_${randomUUID()}`), expect)), 'refused:');
  } finally { delete process.env.MASTER_BOARD_PROOF_IN_THREAD; await s.close(); }
});

test('#583: a worker that cannot load is given up after two early failures, with one log line, and proofs still work', async () => {
  const s = await session(), dir = await mkdtemp(join(tmpdir(), 'proof-noload-')), bad = join(dir, 'bad.mjs');
  const warnings: string[] = [], warn = console.warn;
  try {
    writeFileSync(bad, "throw new Error('cannot load');");
    await currentSearchWorker()?.terminate(); await delay(50);
    process.env.MASTER_BOARD_PROOF_WORKER_FILE = pathToFileURL(bad).pathname;
    console.warn = (...a: unknown[]) => { warnings.push(a.join(' ')); };
    assert.match(await refused(confirmCaller(s.home, identity(s.id, s.call()), expect)), /^refused/);
    assert.match(await refused(confirmCaller(s.home, identity(s.id, s.call()), expect)), /^refused/);
    // Given up: the third proof scans in this thread, whatever the worker file is.
    assert.equal((await confirmCaller(s.home, identity(s.id, s.call()), expect)).sessionId, `claude:${s.id}`);
    assert.equal(await refused(confirmCaller(s.home, identity(s.id, `toolu_${randomUUID()}`), expect)), 'refused:');
    assert.equal(warnings.filter(w => w.includes('transcript-search')).length, 1);
  } finally { console.warn = warn; delete process.env.MASTER_BOARD_PROOF_WORKER_FILE; await s.close(); await rm(dir, { recursive: true, force: true }); }
});
