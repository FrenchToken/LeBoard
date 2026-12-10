/**
 * #583 bench: one caller proof over a synthetic transcript tree (a big main transcript and many sub-agent transcripts)
 * in a temp HOME. Prints the proof time and the event-loop delay while it runs. Generic rows only.
 * Usage: node --import tsx scripts/bench-caller-proof.ts [mainMB=300] [children=800] [where=main|child|missing]
 */
import { randomUUID } from 'node:crypto';
import { mkdtempSync, mkdirSync, rmSync, appendFileSync, utimesSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { confirmCaller, transcriptSignature } from '../server/native-inputs';

const MB = 1024 * 1024;
const [mainMB = 300, children = 800, where = 'main'] = [Number(process.argv[2] ?? 300), Number(process.argv[3] ?? 800), process.argv[4] ?? 'main'];
const home = mkdtempSync(join(tmpdir(), 'mb-bench-583-'));
const session = randomUUID();
const dir = join(home, '.claude/projects/-bench-project');
mkdirSync(join(dir, session, 'subagents'), { recursive: true });

// MB_BENCH_HEAVY=1: most text rows also hold the tool-name marker (a tool list, a file that names the tools), and some are large.
const heavy = process.env.MB_BENCH_HEAVY === '1';
const pad = (n: number) => 'Generic synthetic text for a transcript row. '.repeat(Math.ceil(n / 45)).slice(0, n);
const textOf = (n: number) => heavy ? (pad(n) + ' mcp__master_board__board_work mcp__master_board__board_project ').repeat(1).slice(0, n) + ' mcp__master_board__board_x' : pad(n);
const base = (extra: object) => ({ uuid: randomUUID(), sessionId: session, timestamp: new Date().toISOString(), ...extra });
const user = (n: number) => JSON.stringify(base({ type: 'user', message: { role: 'user', content: textOf(n) } })) + '\n';
const result = (id: string, n: number) => JSON.stringify(base({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: pad(n) }] } })) + '\n';
const call = (id: string, tool: string, n: number, agentId?: string) => JSON.stringify(base({ type: 'assistant', ...(agentId ? { agentId, isSidechain: true } : {}),
  message: { role: 'assistant', content: [{ type: 'tool_use', id, name: `mcp__master_board__${tool}`, input: { action: 'list', note: pad(n) } }] } })) + '\n';
const tools = ['board_work', 'board_project', 'board_ask_ticket', 'board_room_read', 'board_document'];

/** Rows of mixed size; one in 8 is a Board call (a long session of a Board manager), each followed by its result. */
async function fill(path: string, bytes: number, agentId?: string, tail: string[] = []) {
  const h = await open(path, 'w');
  let n = 0, written = 0;
  const chunk: string[] = [];
  const flush = async () => { const s = chunk.join(''); chunk.length = 0; written += Buffer.byteLength(s); await h.write(s); };
  let size = 0;
  while (written + size < bytes) {
    n++;
    const sz = heavy ? [3000, 40000, 300000, 1500000][n % 4] : [800, 3000, 12000, 40000][n % 4];
    if (n % 8 === 0) { const id = `toolu_${n}_${randomUUID()}`; chunk.push(call(id, tools[n % tools.length], sz, agentId), result(id, sz)); size += 2 * sz + 600; }
    else { chunk.push(user(sz)); size += sz + 300; }
    if (size > 8 * MB) { await flush(); size = 0; }
  }
  await flush();
  for (const row of tail) await h.write(row);
  await h.close();
}

const target = `toolu_${randomUUID()}`;
const t0 = performance.now();
const childIds = Array.from({ length: children }, (_, i) => `a${i.toString(16).padStart(6, '0')}`);
const targetChild = where === 'child' ? childIds[Math.floor(children / 2)] : undefined;
await fill(join(dir, `${session}.jsonl`), mainMB * MB, undefined, where === 'main' ? [call(target, 'board_work', 500)] : []);
const childTotal = Math.max(0, 1000 - mainMB) * MB;
for (const id of childIds) await fill(join(dir, session, 'subagents', `agent-${id}.jsonl`), Math.max(20_000, Math.round(childTotal / Math.max(1, children) * (id.endsWith('7') ? 3 : 0.8))), id,
  id === targetChild ? [call(target, 'board_work', 500, id)] : []);
// Like a live session: the main transcript is the newest file; sub-agent files are spread over the last hours.
childIds.forEach((id, i) => { const t = new Date(Date.now() - (i % 40 === 0 ? 5 : 60 + i) * 60_000); utimesSync(join(dir, session, 'subagents', `agent-${id}.jsonl`), t, t); });
if (where === 'child') { const t = new Date(Date.now() - 2 * 60_000); utimesSync(join(dir, session, 'subagents', `agent-${targetChild}.jsonl`), t, t); }
console.log(`built ${mainMB} MB main + ${children} children in ${Math.round(performance.now() - t0)} ms`);

const loop = monitorEventLoopDelay({ resolution: 5 });
let last = performance.now(), maxGap = 0;
const ping = setInterval(() => { const now = performance.now(); maxGap = Math.max(maxGap, now - last - 10); last = now; }, 10);
async function proof(label: string, id: string) {
  loop.reset(); maxGap = 0; last = performance.now(); loop.enable();
  const started = performance.now();
  let outcome = 'proven';
  try { await confirmCaller(home, { provider: 'claude', parentSessionId: session, toolUseId: id }); } catch (e: any) { outcome = `refused ${e.evidence ?? e.code ?? e.message}`; }
  const ms = performance.now() - started; loop.disable();
  console.log(`${label}: ${outcome} in ${Math.round(ms)} ms; event-loop delay max ${Math.round(loop.max / 1e6)} ms, longest stall ${Math.round(maxGap)} ms`);
}
{
  const source = { provider: 'claude' as const, path: join(dir, `${session}.jsonl`) };
  const a = performance.now(); for (let i = 0; i < 20; i++) await transcriptSignature(source);
  console.log(`transcriptSignature over ${children + 1} files: ${((performance.now() - a) / 20).toFixed(1)} ms per call`);
}
await proof('proof 1 (cold)', target);
await proof('proof 2 (another call id, same session: forged)', `toolu_${randomUUID()}`);
appendFileSync(join(dir, `${session}.jsonl`), user(2000));
const fresh = `toolu_${randomUUID()}`;
appendFileSync(join(dir, `${session}.jsonl`), call(fresh, 'board_work', 500));
await proof('proof 3 (new call after growth)', fresh);
if (process.env.MB_BENCH_LIVE === '1') {
  // A live session: the main transcript and 40 sub-agents keep growing while a call that is not flushed yet is waited for (as input-delivery does).
  const writers = [join(dir, `${session}.jsonl`), ...childIds.slice(0, 40).map(id => join(dir, session, 'subagents', `agent-${id}.jsonl`))];
  const timer = setInterval(() => { for (const w of writers) appendFileSync(w, user(w.includes('agent-') ? 3000 : 12000)); }, 100);
  const source = { provider: 'claude' as const, path: join(dir, `${session}.jsonl`) };
  const missing = `toolu_${randomUUID()}`, until = performance.now() + 15_000;
  loop.reset(); maxGap = 0; last = performance.now(); loop.enable();
  const elu0 = performance.eventLoopUtilization();
  let attempts = 0, slowest = 0, seen = await transcriptSignature(source);
  const started = performance.now();
  while (performance.now() < until) {
    await new Promise(r => setTimeout(r, 100));
    const now = await transcriptSignature(source);
    if (now === seen) continue;
    seen = now; attempts++;
    const a = performance.now();
    try { await confirmCaller(home, { provider: 'claude', parentSessionId: session, toolUseId: missing }); } catch { /* refused */ }
    slowest = Math.max(slowest, performance.now() - a);
  }
  clearInterval(timer); loop.disable();
  const elu = performance.eventLoopUtilization(elu0);
  console.log(`live wait 15 s: ${attempts} attempts, slowest ${Math.round(slowest)} ms, event-loop utilization ${(elu.utilization * 100).toFixed(0)} %, delay max ${Math.round(loop.max / 1e6)} ms, longest stall ${Math.round(maxGap)} ms, cpu ${Math.round((process.cpuUsage().user + process.cpuUsage().system) / 1000)} ms total`);
}
clearInterval(ping);
rmSync(home, { recursive: true, force: true });
