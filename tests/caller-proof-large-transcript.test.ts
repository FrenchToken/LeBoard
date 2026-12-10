import test from 'node:test';
import assert from 'node:assert/strict';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { randomUUID } from 'node:crypto';
import { appendFileSync, mkdirSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { DatabaseSync } from 'node:sqlite';
import { cardOwnerFixture } from './card-owner-fixture';
import { writeLargeTranscript, toolRow, chatRow } from './large-transcript-fixture';
import { searchReads, PROOF_SCAN_BYTES } from '../server/transcript-search';
import { chainReads } from '../server/compaction-chain';
import { confirmCaller, sameArgs } from '../server/native-inputs';

/*
 * #369: on 17 Nov 2026 a caller proof parsed a 107 MB transcript and 96 sub-agent transcripts again and again on the
 * main thread, and the Board stopped answering for about 20 minutes. Synthetic transcripts in temp folders only;
 * nothing reads ~/.claude, ~/.codex or the real Board.
 */
process.env.MASTER_BOARD_NO_JOBS = '1';
const MB = 1024 * 1024;
type Fixture = ReturnType<typeof cardOwnerFixture>;

/** The work's time, the event loop's longest delay, and the slowest Inbox read made every 10 ms while it ran. */
async function measured<T>(f: Fixture, work: () => Promise<T>) {
  const page = async () => { const response = await f.api.request('http://127.0.0.1:47899/api/requests'); assert.equal(response.status, 200); await response.json(); };
  await page(); // A cold first read is not the proof's cost.
  const loop = monitorEventLoopDelay({ resolution: 10 });
  let stop = false, slowest = 0, reads = 0;
  loop.enable();
  const pages = (async () => {
    while (!stop) { const started = performance.now(); await page(); slowest = Math.max(slowest, performance.now() - started); reads++; await delay(10); }
  })();
  const started = performance.now();
  try {
    const result = await work();
    return { result, ms: performance.now() - started, loopMaxMs: loop.max / 1e6, slowestReadMs: slowest, reads };
  } finally { stop = true; await pages; loop.disable(); }
}
const identity = (parentSessionId: string, toolUseId: string) => ({ provider: 'claude' as const, parentSessionId, toolUseId });

test('#369 check 1: a call in the last lines of a 120 MB transcript is proven in under 1 s, and the Inbox keeps answering', { timeout: 120_000 }, async t => {
  const f = cardOwnerFixture(), current = randomUUID(), toolUseId = `toolu_${randomUUID()}`, input = { action: 'list' };
  try {
    f.seed(randomUUID()); // A card of another session: the proof also reads this transcript's card-creating calls.
    await writeLargeTranscript(join(f.project, `${current}.jsonl`), current, 120 * MB,
      { after: [toolRow(current, toolUseId, 'board_project', input), ...Array.from({ length: 9 }, (_, i) => chatRow(current, i))] });
    const run = await measured(f, () => f.request('project', current, input, { identity: identity(current, toolUseId) }));
    assert.equal(run.result.status, 200, JSON.stringify(run.result.body));
    t.diagnostic(`proof ${Math.round(run.ms)} ms, event loop max ${Math.round(run.loopMaxMs)} ms, slowest Inbox read ${Math.round(run.slowestReadMs)} ms over ${run.reads} reads`);
    assert.ok(run.ms < 1000, `proof took ${Math.round(run.ms)} ms`);
    assert.ok(run.reads > 0 && run.slowestReadMs < 200, `slowest Inbox read ${Math.round(run.slowestReadMs)} ms`);
    assert.ok(run.loopMaxMs < 50, `event loop blocked ${Math.round(run.loopMaxMs)} ms`);
  } finally { await f.close(); }
});

test('#369 check 2: a call 50 MB from the end gets UNCONFIRMED_CALLER transcript-too-large inside its window, never a blocked loop', { timeout: 120_000 }, async t => {
  const f = cardOwnerFixture(), current = randomUUID(), toolUseId = `toolu_${randomUUID()}`, input = { action: 'list' };
  const path = join(f.project, `${current}.jsonl`), wait = process.env.MASTER_BOARD_PROOF_WAIT_MS;
  process.env.MASTER_BOARD_PROOF_WAIT_MS = '1500';
  try {
    await writeLargeTranscript(path, current, 70 * MB, { after: [toolRow(current, toolUseId, 'board_project', input)] });
    await writeLargeTranscript(path, current, 50 * MB, { append: true });
    // The session keeps writing while the proof waits: each attempt reads only these new rows.
    let n = 0;
    const writer = setInterval(() => appendFileSync(path, chatRow(current, n++)), 50);
    const before = searchReads.bytes;
    const run = await measured(f, () => f.request('project', current, input, { identity: identity(current, toolUseId) })).finally(() => clearInterval(writer));
    t.diagnostic(`answer ${Math.round(run.ms)} ms, event loop max ${Math.round(run.loopMaxMs)} ms, slowest Inbox read ${Math.round(run.slowestReadMs)} ms, read ${((searchReads.bytes - before) / MB).toFixed(1)} MB`);
    assert.equal(run.result.status, 403);
    assert.equal(run.result.body.code, 'UNCONFIRMED_CALLER');
    assert.equal(run.result.body.evidence, 'transcript-too-large');
    assert.match(run.result.body.hint, /16 MB/);
    assert.ok(run.ms < 1500 + 1000, `answered after ${Math.round(run.ms)} ms`);
    assert.ok(run.loopMaxMs < 50, `event loop blocked ${Math.round(run.loopMaxMs)} ms`);
    assert.ok(run.slowestReadMs < 200, `slowest Inbox read ${Math.round(run.slowestReadMs)} ms`);
    assert.ok(searchReads.bytes - before < PROOF_SCAN_BYTES + 2 * MB, `read ${searchReads.bytes - before} bytes`);
  } finally {
    if (wait === undefined) delete process.env.MASTER_BOARD_PROOF_WAIT_MS; else process.env.MASTER_BOARD_PROOF_WAIT_MS = wait;
    await f.close();
  }
});

test('#369 check 3: the second proof on the same transcript reads only the bytes appended since the first', { timeout: 120_000 }, async () => {
  const f = cardOwnerFixture(), current = randomUUID(), first = `toolu_${randomUUID()}`, second = `toolu_${randomUUID()}`, input = { action: 'list' };
  const path = join(f.project, `${current}.jsonl`);
  try {
    f.seed(randomUUID());
    await writeLargeTranscript(path, current, 40 * MB, { after: [toolRow(current, first, 'board_project', input), chatRow(current, 0)] });
    const expect = { tools: ['board_project'], accept: sameArgs(input) };
    assert.equal((await f.service.inputDelivery.prove(identity(current, first), expect)).sessionId, `claude:${current}`);
    const size = statSync(path).size;
    appendFileSync(path, chatRow(current, 1) + toolRow(current, second, 'board_project', input) + chatRow(current, 2));
    const added = statSync(path).size - size, search = searchReads.bytes, chain = chainReads.bytes;
    assert.equal((await f.service.inputDelivery.prove(identity(current, second), expect)).sessionId, `claude:${current}`);
    // The call search reads the new rows, plus its 64-byte seam twice and a marker's overlap. The card index also
    // checks the rows it relies on. Neither reads older bytes again.
    assert.ok(searchReads.bytes - search <= added + 256, `call search read ${searchReads.bytes - search} bytes for ${added} new bytes`);
    assert.ok(chainReads.bytes - chain <= added + 16 * 1024, `card index read ${chainReads.bytes - chain} bytes for ${added} new bytes`);
  } finally { await f.close(); }
});

test('#369: a sub-agent call in a session with 60 idle sub-agent transcripts is found when its row lands late, within the bound', { timeout: 120_000 }, async t => {
  const f = cardOwnerFixture(), current = randomUUID(), child = 'a0123456789abcdef', toolUseId = `toolu_${randomUUID()}`, input = { action: 'list' };
  const wait = process.env.MASTER_BOARD_PROOF_WAIT_MS;
  process.env.MASTER_BOARD_PROOF_WAIT_MS = '3000';
  try {
    await writeLargeTranscript(join(f.project, `${current}.jsonl`), current, 40 * MB);
    const children = join(f.project, current, 'subagents');mkdirSync(children, { recursive: true });
    const old = new Date(Date.now() - 2 * 3600_000);
    for (let i = 0; i < 60; i++) {
      const path = join(children, `agent-a${String(i).padStart(16, '0')}.jsonl`);
      await writeLargeTranscript(path, current, 2 * MB);utimesSync(path, old, old);
    }
    const own = join(children, `agent-${child}.jsonl`);
    writeFileSync(own, chatRow(current, 0));
    const before = searchReads.bytes;
    const run = await measured(f, async () => {
      const proof = f.service.inputDelivery.prove(identity(current, toolUseId), { tools: ['board_project'], accept: sameArgs(input) });
      await delay(300); // Claude Code writes the call row after the call has started.
      appendFileSync(own, toolRow(current, toolUseId, 'board_project', input, { agentId: child, isSidechain: true }));
      return proof;
    });
    t.diagnostic(`proof ${Math.round(run.ms)} ms, event loop max ${Math.round(run.loopMaxMs)} ms, read ${((searchReads.bytes - before) / MB).toFixed(1)} MB`);
    assert.equal(run.result.sessionId, `claude:${current}:agent:${child}`);
    assert.ok(run.ms < 1500, `proof took ${Math.round(run.ms)} ms`);
    assert.ok(run.loopMaxMs < 50, `event loop blocked ${Math.round(run.loopMaxMs)} ms`);
    assert.ok(searchReads.bytes - before < PROOF_SCAN_BYTES + MB, `read ${searchReads.bytes - before} bytes`);
  } finally {
    if (wait === undefined) delete process.env.MASTER_BOARD_PROOF_WAIT_MS; else process.env.MASTER_BOARD_PROOF_WAIT_MS = wait;
    await f.close();
  }
});

test('#369: a call row read while it was still being written is read again when it is complete', async () => {
  const home = await mkdtemp(join(tmpdir(), 'proof-partial-')), session = randomUUID(), toolUseId = `toolu_${randomUUID()}`;
  const project = join(home, '.claude/projects/synthetic'), path = join(project, `${session}.jsonl`);
  try {
    await mkdir(project, { recursive: true });
    const row = toolRow(session, toolUseId, 'board_mailbox', {});
    writeFileSync(path, chatRow(session, 0) + row.slice(0, 40));
    await assert.rejects(confirmCaller(home, identity(session, toolUseId), { tools: ['board_mailbox'] }), /UNCONFIRMED_CALLER/);
    appendFileSync(path, row.slice(40));
    assert.equal((await confirmCaller(home, identity(session, toolUseId), { tools: ['board_mailbox'] })).sessionId, `claude:${session}`);
  } finally { await rm(home, { recursive: true, force: true }); }
});

test('#369: a Codex call near the end of a large rollout is found from its last bytes', { timeout: 60_000 }, async () => {
  const home = await mkdtemp(join(tmpdir(), 'proof-codex-')), id = randomUUID(), item = `ctc_${randomUUID().slice(0, 8)}`;
  let db: DatabaseSync | undefined;
  try {
    const dir = join(home, '.codex/sessions/2026/11/17');await mkdir(dir, { recursive: true });
    const path = join(dir, `rollout-2026-11-17T22-00-00-${id}.jsonl`);
    writeFileSync(path, JSON.stringify({ type: 'session_meta', payload: { id, cwd: home, source: 'cli' } }) + '\n');
    await writeLargeTranscript(path, id, 30 * MB, { append: true,
      after: [JSON.stringify({ type: 'response_item', payload: { type: 'custom_tool_call', id: item, call_id: `call_${item}`, name: 'exec', input: 'synthetic' } }) + '\n'] });
    db = new DatabaseSync(join(home, '.codex/state_1.sqlite'));
    db.exec('CREATE TABLE threads(id TEXT,rollout_path TEXT)');db.prepare('INSERT INTO threads VALUES(?,?)').run(id, path);
    const before = searchReads.bytes;
    assert.equal((await confirmCaller(home, { provider: 'codex', parentSessionId: id, toolUseId: item })).sessionId, `codex:${id}`);
    assert.ok(searchReads.bytes - before < MB, `read ${searchReads.bytes - before} bytes`);
  } finally { db?.close(); await rm(home, { recursive: true, force: true }); }
});
