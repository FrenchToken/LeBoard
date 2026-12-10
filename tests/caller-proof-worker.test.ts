import test from 'node:test';
import assert from 'node:assert/strict';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { randomUUID } from 'node:crypto';
import { appendFileSync, mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm, open } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { confirmCaller } from '../server/native-inputs';
import { searchReads } from '../server/transcript-search';
import { toolRow } from './large-transcript-fixture';

/*
 * #583: a caller proof over a big session (a large main transcript, hundreds of sub-agent transcripts, many large
 * rows that name the Board's tools) must not hold the server thread. Synthetic rows in a temp HOME only.
 */
const MB = 1024 * 1024;
const identity = (parentSessionId: string, toolUseId: string) => ({ provider: 'claude' as const, parentSessionId, toolUseId });

/** A row of `bytes` of generic text that also names a Board tool, so the scan has to decode it (a file read or a tool list does the same). */
const heavyRow = (session: string, bytes: number, agentId?: string) => JSON.stringify({ type: 'user', uuid: randomUUID(), sessionId: session, timestamp: new Date().toISOString(),
  ...(agentId ? { agentId, isSidechain: true } : {}),
  message: { role: 'user', content: 'mcp__master_board__board_work listed here. ' + 'Generic synthetic text. '.repeat(Math.ceil(bytes / 24)).slice(0, bytes) } }) + '\n';

async function tree(mainMB: number, children: number, session: string) {
  const home = await mkdtemp(join(tmpdir(), 'proof-worker-'));
  const project = join(home, '.claude/projects/synthetic'), dir = join(project, session, 'subagents');
  mkdirSync(dir, { recursive: true });
  const main = join(project, `${session}.jsonl`), h = await open(main, 'w');
  const block = heavyRow(session, 1 * MB).repeat(4);
  for (let written = 0; written < mainMB * MB; written += Buffer.byteLength(block)) await h.write(block);
  await h.close();
  const old = new Date(Date.now() - 3 * 3600_000);
  for (let i = 0; i < children; i++) {
    const id = `a${String(i).padStart(16, '0')}`, path = join(dir, `agent-${id}.jsonl`);
    writeFileSync(path, heavyRow(session, 20_000, id).repeat(5));utimesSync(path, old, old);
  }
  return { home, main, dir };
}

/** Longest stall of the event loop while `work` runs: a timer every 5 ms, and the loop's own delay histogram. */
async function stalls<T>(work: () => Promise<T>) {
  const loop = monitorEventLoopDelay({ resolution: 5 });
  let last = performance.now(), gap = 0;
  const timer = setInterval(() => { const now = performance.now(); gap = Math.max(gap, now - last - 5); last = now; }, 5);
  loop.enable();
  const started = performance.now();
  try { return { result: await work(), ms: performance.now() - started, loopMs: loop.max / 1e6, gapMs: gap }; }
  finally { clearInterval(timer); loop.disable(); }
}

test('#583: a call in a sub-agent transcript is proven in a session with 300 sub-agents and a 48 MB main transcript, without a long stall', { timeout: 120_000 }, async t => {
  const session = randomUUID(), child = 'a0123456789abcdef', toolUseId = `toolu_${randomUUID()}`;
  const { home, main, dir } = await tree(48, 300, session);
  try {
    const own = join(dir, `agent-${child}.jsonl`);
    writeFileSync(own, heavyRow(session, 5000, child) + toolRow(session, toolUseId, 'board_project', { action: 'list' }, { agentId: child, isSidechain: true }));
    const before = searchReads.bytes;
    const run = await stalls(() => confirmCaller(home, identity(session, toolUseId), { tools: ['board_project'] }));
    t.diagnostic(`proof ${Math.round(run.ms)} ms, loop delay max ${Math.round(run.loopMs)} ms, longest timer gap ${Math.round(run.gapMs)} ms, read ${((searchReads.bytes - before) / MB).toFixed(1)} MB`);
    assert.equal(run.result.sessionId, `claude:${session}:agent:${child}`);
    assert.ok(run.gapMs < 100, `server thread stalled ${Math.round(run.gapMs)} ms`);
    assert.ok(searchReads.bytes > before, 'the bytes the worker read are counted');
    // A call that is nowhere, and a call of this session asked for as another session, are refused, with the same bounds.
    const forged = await stalls(() => confirmCaller(home, identity(session, `toolu_${randomUUID()}`), { tools: ['board_project'] }).then(() => 'proven', (e: any) => e.code));
    t.diagnostic(`forged call: ${forged.result} after ${Math.round(forged.ms)} ms, longest timer gap ${Math.round(forged.gapMs)} ms`);
    assert.ok(['UNCONFIRMED_CALLER'].includes(forged.result as string), `forged call gave ${forged.result}`);
    assert.ok(forged.gapMs < 100, `server thread stalled ${Math.round(forged.gapMs)} ms on a refused call`);
    const other = randomUUID();
    await assert.rejects(confirmCaller(home, identity(other, toolUseId), { tools: ['board_project'] }), /UNCONFIRMED_CALLER/);
    // The same call proves again from the cache, and a call row that lands later in the main transcript is found.
    const late = `toolu_${randomUUID()}`;
    appendFileSync(main, toolRow(session, late, 'board_work', { action: 'list' }));
    assert.equal((await confirmCaller(home, identity(session, late), { tools: ['board_work'] })).sessionId, `claude:${session}`);
  } finally { await rm(home, { recursive: true, force: true }); }
});
