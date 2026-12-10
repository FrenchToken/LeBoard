import * as childProcess from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { basename, join, resolve } from 'node:path';
import { promisify } from 'node:util';

/*
 * One scorecard round (docs/chat-quality.md), started only by `run.ts`, which sets its environment and watches its
 * processes. One value per criterion, measured on a synthetic chat in a real headless Chromium with real input events.
 * The launcher adds each round to docs/chat-quality-scores.md, after its last look at the processes.
 */

const HOME = process.env.CHAT_BENCH_HOME;
if (!HOME || process.env.HOME !== HOME || !process.env.MASTER_BOARD_NO_JOBS) {
  console.error('Start the bench with scripts/chat-bench/run.ts: this file needs its temporary HOME and MASTER_BOARD_NO_JOBS.');
  process.exit(2);
}

/*
 * Before any server module is loaded: only these programs may start, and only the loopback address may be reached.
 * The Board reads process lists and git; it has no other business here. Anything else ends the round.
 */
const ALLOWED_PROGRAMS = new Set(['sleep', 'ps', 'lsof', 'python3', 'git', process.env.CHAT_BENCH_CHROMIUM ? basename(process.env.CHAT_BENCH_CHROMIUM) : '']);
const refuse = (what: string): never => {
  appendFileSync(join(HOME, 'refused'), `${what}\n`);
  console.error(`Refused: ${what}\n${new Error().stack?.split('\n').slice(2, 7).join('\n')}`);
  process.kill(process.pid, 'SIGKILL');
  throw Error(`Refused: ${what}`);
};
const realSpawn = childProcess.spawn;
const mutable = childProcess as unknown as { default: Record<string, unknown> };
const allowed = (name: string, input: unknown[]) => {
  const command = String(input[0]);
  const program = name === 'exec' || name === 'execSync' ? command.trim().split(/\s+/)[0] : command;
  if (name === 'fork' || !ALLOWED_PROGRAMS.has(basename(program))) refuse(`${name} ${command.slice(0, 200)}`);
  if (basename(program) === 'python3' && /native-terminal|native-desktop|today-action/.test(JSON.stringify(input[1] ?? ''))) refuse(`python3 ${JSON.stringify(input[1]).slice(0, 200)}`);
};
for (const name of ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork'] as const) {
  const real = mutable.default[name] as ((...input: unknown[]) => unknown) & { [promisify.custom]?: (...input: unknown[]) => unknown };
  const wrapped = (...input: unknown[]) => { allowed(name, input); return real(...input); };
  // `promisify(execFile)` answers { stdout, stderr } through this symbol. Without it the Board reads a bare string and every `ps` fails.
  const custom = real[promisify.custom];
  if (custom) Object.defineProperty(wrapped, promisify.custom, { value: (...input: unknown[]) => { allowed(name, input); return custom(...input); } });
  mutable.default[name] = wrapped;
}
syncBuiltinESMExports();
const realFetch = globalThis.fetch;
globalThis.fetch = (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) refuse(`fetch ${url.origin}`);
  return realFetch(input, init);
};
// The launcher is gone: nothing here may outlive it.
const launcher = process.ppid;
setInterval(() => { if (process.ppid !== launcher) process.kill(0, 'SIGKILL'); }, 500).unref();

const { Bench } = await import('./server');
const { Page } = await import('./cdp');
type TurnControl = import('./server').TurnControl;

if (process.env.CHAT_BENCH_SELFTEST) {
  // Proves the guard: a harmless script of ours with a forbidden name, started around the real check.
  mkdirSync(join(HOME, 'selftest'), { recursive: true });
  writeFileSync(join(HOME, 'selftest/codex'), '#!/bin/sh\nsleep 30\nexit 0\n', { mode: 0o755 });
  realSpawn(join(HOME, 'selftest/codex'), [], { stdio: 'ignore' });
}

const args = process.argv.slice(2);
const option = (name: string) => { const at = args.indexOf(`--${name}`); return at >= 0 ? args[at + 1] : null; };
const label = option('label') ?? 'round';
const only = option('only')?.split(',') ?? null;
const shots = option('shots');
const repo = resolve(import.meta.dirname, '../..');

const INPUT = '.nchat-composer textarea';
const SEND = '.nchat-composer .composer__send';
const SCROLLER = '.convo__scroll';
const STATUS = '[data-live-status], .nchat-reply__status';
const sleep = (ms: number) => new Promise(done => setTimeout(done, ms));
const q = JSON.stringify;

type Result = { value: unknown; pass: boolean; target: string; note?: string };
const results: Record<string, Result> = {};
const every = (sub: Record<string, unknown>) => Object.values(sub).every(value => value === true);

const bench = new Bench();
const page = new Page();

/** Time from the input event to a painted frame that shows `condition`, measured inside the page. */
const armTimer = (condition: string, events = ['click', 'keydown']) => page.eval(`(() => {
  window.__lap = new Promise((done, fail) => {
    let t0 = 0;
    const start = event => { if (!t0) t0 = event.timeStamp; };
    ${q(events)}.forEach(name => document.addEventListener(name, start, { capture: true, once: true }));
    const limit = performance.now() + 15000;
    const check = () => {
      if (t0 && (${condition})) { requestAnimationFrame(() => done(performance.now() - t0)); return; }
      if (performance.now() > limit) { fail(new Error('never on screen')); return; }
      requestAnimationFrame(check);
    };
    requestAnimationFrame(check);
  });
})()`);
const visibleUser = (text: string) => `[...document.querySelectorAll('.msg--user')].some(e => e.textContent.includes(${q(text)}) && e.getBoundingClientRect().height > 0)`;
const countUser = (text: string) => `[...document.querySelectorAll('.msg--user')].filter(e => e.textContent.includes(${q(text)})).length`;
const countReply = (text: string) => `[...document.querySelectorAll('.msg--assistant')].filter(e => e.textContent.includes(${q(text)})).length`;
const inputValue = () => page.eval<string>(`document.querySelector(${q(INPUT)})?.value ?? null`);

/** Opens a chat and gets to its composer the way a person would; returns the clicks it took. */
async function openComposer(key: string): Promise<number> {
  await page.goto(bench.url(key));
  await page.until(`document.querySelector(${q(INPUT)}) || document.querySelector('.nchat-start--ready .btn--primary')`, 12000, 'a composer or its start button');
  if (await page.has(INPUT)) return 0;
  await page.click('.nchat-start--ready .btn--primary');
  await page.until(`document.querySelector(${q(INPUT)})`);
  return 1;
}
/** Ready when a typed message can leave: the send button is enabled with text in the box. */
async function typeAndWaitReady(text: string) {
  await page.focus(INPUT);
  await page.type(text);
  await page.until(`document.querySelector(${q(SEND)}) && !document.querySelector(${q(SEND)}).disabled`, 12000, 'send enabled');
}
async function startTurn(key: string, text: string): Promise<TurnControl> {
  await openComposer(key);
  await typeAndWaitReady(text);
  const next = bench.nextTurn();
  await page.click(SEND);
  const turn = await next;
  await page.until(`${countUser(text)} >= 1`);
  return turn;
}
async function endTurn(turn: TurnControl, tools = 0) {
  turn.finish(tools);
  await page.until(`!document.querySelector('.nchat-stop')`, 8000, 'the turn to end');
}
const distance = () => page.eval<number>(`(() => { const s = document.querySelector(${q(SCROLLER)}); return s.scrollHeight - s.scrollTop - s.clientHeight; })()`);

/* ─────────── Speed ─────────── */

async function S1() {
  await openComposer('s1');
  const laps: number[] = [];
  bench.sendDelay = 250;
  for (let i = 0; i < 3; i += 1) {
    const text = `S1-probe-${i}`;
    await typeAndWaitReady(text);
    const next = bench.nextTurn();
    await armTimer(visibleUser(text));
    await page.click(SEND);
    laps.push(await page.eval<number>('window.__lap'));
    await endTurn(await next);
    await page.until(`${countUser(text)} === 1`);
    await sleep(300);
  }
  bench.sendDelay = 0;
  const value = Math.round(Math.max(...laps));
  return { value: { ms: value, laps: laps.map(Math.round), note: 'server answers after 250 ms' }, pass: value <= 100, target: '≤ 100 ms' };
}

async function S2() {
  await openComposer('s2');
  const gaps: number[] = [];
  for (const [i, wait] of [20, 120, 220].entries()) {
    const text = `S2-probe-${i}`;
    await typeAndWaitReady(text);
    const next = bench.nextTurn();
    await page.click(SEND);
    const turn = await next;
    await sleep(wait);
    const token = `FIRST-TOKEN-${i}`;
    await page.eval(`(() => { window.__seen = new Promise(done => { const check = () => { if (${countReply(token)} > 0) requestAnimationFrame(() => done(Date.now())); else requestAnimationFrame(check); }; check(); }); })()`);
    turn.token(token);
    const seen = await page.eval<number>('window.__seen');
    gaps.push(seen - turn.firstTokenAt);
    await endTurn(turn);
    await page.until(`${countUser(text)} === 1`);
    await sleep(300);
  }
  const value = Math.max(...gaps);
  return { value: { ms: value, gaps }, pass: value <= 150, target: '≤ 150 ms' };
}

async function S3() {
  const laps: number[] = [];
  const id = bench.chats.get('long')!.id;
  for (let i = 0; i < 3; i += 1) {
    await page.goto(`${bench.base}/agents`);
    const row = `a[data-chat=${q(id)}]`;
    await page.until(`document.querySelector(${q(row)})`, 15000, 'the chat row');
    await armTimer(`[...document.querySelectorAll('.convo__scroll .msg')].some(e => {
      if (!e.textContent.includes('LAST-MESSAGE-long')) return false;
      const r = e.getBoundingClientRect(), s = e.closest('.convo__scroll').getBoundingClientRect();
      return r.height > 0 && r.top >= s.top - 1 && r.top < s.bottom;
    })`, ['click']);
    await page.click(row);
    laps.push(await page.eval<number>('window.__lap'));
  }
  const value = Math.round(Math.max(...laps));
  return { value: { ms: value, laps: laps.map(Math.round) }, pass: value <= 500, target: '≤ 500 ms' };
}

async function S4() {
  const turn = await startTurn('long', 'S4-probe');
  turn.tools(30);
  turn.stream(50);
  await sleep(300);
  const measured = await page.eval<{ longest: number; nodes: number; frames: number; revealed: number }>(`new Promise(done => {
    const scroller = document.querySelector(${q(SCROLLER)});
    const end = performance.now() + 8000;
    let last = performance.now(), longest = 0, nodes = 0, frames = 0, direction = -1, revealed = 0, measuring = 0;
    const allNodes = () => { const walker = document.createTreeWalker(document, NodeFilter.SHOW_ALL); let count = 1; while (walker.nextNode()) count += 1; return count; };
    const frame = now => {
      // Counting the nodes is the bench's own work: its time is left out of the longest frame.
      longest = Math.max(longest, now - last - measuring); last = now; frames += 1; measuring = 0;
      if (frames % 10 === 0) { const t0 = performance.now(); nodes = Math.max(nodes, allNodes()); revealed = Math.max(revealed, scroller.querySelectorAll('.msg').length); measuring = performance.now() - t0; }
      scroller.scrollTop += direction * 90;
      if (scroller.scrollTop <= 0 && frames > 60) direction = 1;
      if (now >= end) done({ longest, nodes, frames, revealed }); else requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  })`);
  await endTurn(turn);
  const frame = Math.round(measured.longest);
  return { value: { longestFrameMs: frame, domNodes: measured.nodes, frames: measured.frames, messagesInDom: measured.revealed }, pass: frame <= 50 && measured.nodes <= 3000, target: '≤ 50 ms; ≤ 3,000' };
}

/* ─────────── Flow ─────────── */

async function F1() {
  let clicks = await openComposer('f1');
  // No programmatic focus here: a click on the box counts as a step, and typing goes wherever the focus already is.
  await sleep(100);
  if (!(await page.eval<boolean>(`document.activeElement === document.querySelector(${q(INPUT)})`))) { clicks += 1; await page.click(INPUT); }
  await page.type('F1-probe');
  await page.until(`document.querySelector(${q(SEND)}) && !document.querySelector(${q(SEND)}).disabled`, 12000, 'send enabled');
  const next = bench.nextTurn();
  await page.click(SEND);
  const turn = await next;
  const sent = turn.input.text === 'F1-probe';
  await endTurn(turn);
  return { value: { clicks, sent }, pass: clicks === 0 && sent, target: '0' };
}

async function F2() {
  await page.goto(bench.url('desktop'));
  const bring = `[...document.querySelectorAll('button')].find(b => /bring here|amener ici/i.test(b.textContent))`;
  await page.until(`${bring} || document.querySelector(${q(INPUT)})`, 12000, 'bring here');
  let clicks = 0;
  if (!(await page.has(INPUT))) {
    await page.eval(`${bring}.setAttribute('data-bench-bring', '1')`);
    await page.click('[data-bench-bring]');
    clicks += 1;
    await page.until(`document.querySelector(${q(INPUT)}) || document.querySelector('.nchat-start--ready .btn--primary')`, 12000, 'the composer after bring here');
    if (!(await page.has(INPUT))) { await page.click('.nchat-start--ready .btn--primary'); clicks += 1; await page.until(`document.querySelector(${q(INPUT)})`); }
  }
  await typeAndWaitReady('F2-probe');
  const next = bench.nextTurn();
  await page.click(SEND);
  const turn = await next;
  const sent = turn.input.text === 'F2-probe';
  await endTurn(turn);
  return { value: { clicks, sent }, pass: clicks <= 1 && sent, target: '≤ 1, then type' };
}

async function F3() {
  const sub: Record<string, boolean> = { type: false, queue: false, edit: false, remove: false, queuedRuns: false, stopClick: false, stopEsc: false };
  let turn = await startTurn('f3', 'F3-probe-1');
  turn.stream(100);
  const notes: string[] = [];
  try {
    await page.focus(INPUT);
    await page.type('typed while running');
    sub.type = (await inputValue()) === 'typed while running';
    await page.press('Enter');
    await sleep(200);
    sub.queue = await page.eval(`[...document.querySelectorAll('[data-queue-item]')].some(e => e.textContent.includes('typed while running'))`) && (await inputValue()) === '';
    if (sub.queue) {
      await page.click('[data-queue-item] [data-queue-edit]');
      await sleep(100);
      const loaded = (await inputValue()) === 'typed while running';
      await page.focus(INPUT);
      await page.type(' and edited');
      await page.press('Enter');
      await sleep(200);
      sub.edit = loaded && await page.eval(`[...document.querySelectorAll('[data-queue-item]')].some(e => e.textContent.includes('typed while running and edited'))`);
      await page.focus(INPUT);
      await page.type('to be removed');
      await page.press('Enter');
      await sleep(200);
      const two = await page.eval<number>(`document.querySelectorAll('[data-queue-item]').length`);
      await page.click('[data-queue-item]:last-child [data-queue-remove]');
      await sleep(200);
      sub.remove = two === 2 && await page.eval<number>(`document.querySelectorAll('[data-queue-item]').length`) === 1;
      const next = bench.nextTurn();
      await sleep(200);
      turn.finish();
      const second = await next;
      sub.queuedRuns = second.input.text === 'typed while running and edited';
      turn = second;
      await sleep(200);
      turn.finish();
      await page.until(`!document.querySelector('.nchat-stop')`);
      await sleep(400);
    }
  } catch (error) { notes.push(String(error)); }
  if (!turn.aborted && bench.turns.at(-1) === turn) { turn.finish(); await sleep(400); }
  await page.until(`!document.querySelector('.nchat-stop')`, 8000).catch(() => undefined);
  await page.eval(`document.querySelector(${q(INPUT)}).value`);
  // Stop, by one click.
  await page.reload();
  await page.until(`document.querySelector(${q(INPUT)})`);
  let run = await startTurnHere('F3-probe-stop');
  await page.until(`document.querySelector('.nchat-stop')`);
  await page.click('.nchat-stop');
  await sleep(500);
  sub.stopClick = run.aborted;
  await page.until(`!document.querySelector('.nchat-stop')`, 8000).catch(() => undefined);
  await sleep(500);
  // Stop, by Esc from the composer.
  run = await startTurnHere('F3-probe-esc');
  await page.until(`document.querySelector('.nchat-stop')`);
  await page.focus(INPUT);
  await page.press('Escape');
  await sleep(500);
  sub.stopEsc = run.aborted;
  if (!run.aborted) run.finish();
  await sleep(400);
  return { value: { ...sub, ...(notes.length ? { error: notes[0].slice(0, 160) } : {}) }, pass: every(sub), target: 'pass' };
}
async function startTurnHere(text: string) {
  await typeAndWaitReady(text);
  const next = bench.nextTurn();
  await page.click(SEND);
  return next;
}

async function F4() {
  const text = 'F4-probe-message';
  const turn = await startTurn('f4', text);
  turn.token('BEFORE-RELOAD ');
  turn.commit();
  await page.until(`${countReply('BEFORE-RELOAD')} >= 1`);
  await page.focus(INPUT);
  await page.type('draft kept across reload');
  await sleep(100);
  await page.reload();
  await page.until(`document.querySelector(${q(INPUT)}) && ${countReply('BEFORE-RELOAD')} >= 1`, 12000, 'the chat after reload');
  await sleep(500);
  const draftKept = (await inputValue()) === 'draft kept across reload';
  turn.token('AFTER-RELOAD ');
  let replyContinues = false;
  try { await page.until(`[...document.querySelectorAll('.msg--assistant')].some(e => e.textContent.includes('BEFORE-RELOAD') && e.textContent.includes('AFTER-RELOAD'))`, 3000); replyContinues = true; } catch { /* Said below. */ }
  const during = { user: await page.eval<number>(countUser(text)), reply: await page.eval<number>(countReply('BEFORE-RELOAD')) };
  await endTurn(turn);
  await sleep(1200);
  const after = { user: await page.eval<number>(countUser(text)), reply: await page.eval<number>(countReply('AFTER-RELOAD')) };
  const noDuplicate = during.user === 1 && during.reply === 1 && after.user === 1 && after.reply === 1;
  return { value: { replyContinues, noDuplicate, draftKept, during, after }, pass: replyContinues && noDuplicate && draftKept, target: 'pass' };
}

/* ─────────── Reading ─────────── */

async function R1() {
  const turn = await startTurn('r1', 'R1-probe');
  turn.token('The reply of this turn. '.repeat(30));
  turn.tools(30);
  await page.until(`document.querySelector('.nchat-reply__steps .ract-run__head')`, 4000).catch(() => undefined);
  await sleep(500);
  const measure = () => page.eval<{ height: number; line: number; reply: number }>(`(() => {
    const steps = document.querySelector('.nchat-reply__steps'), body = document.querySelector('.nchat-reply .msg__body');
    return { height: steps ? steps.getBoundingClientRect().height : 9999, line: parseFloat(getComputedStyle(body ?? document.body).lineHeight) || 24, reply: body ? body.getBoundingClientRect().height : 0 };
  })()`);
  const live = await measure();
  const lines = Math.round((live.height / live.line) * 100) / 100;
  const dominant = live.reply > live.height * 2;
  await page.click('.nchat-reply__steps .ract-run__head').catch(() => undefined);
  await sleep(200);
  const opens = await page.eval<number>(`document.querySelectorAll('.nchat-reply__steps .ract').length`) >= 30;
  await page.click('.nchat-reply__steps .ract-run__head').catch(() => undefined);
  await endTurn(turn, 30);
  await sleep(1200);
  const history = await page.eval<{ height: number; line: number; heads: number }>(`(() => {
    const run = [...document.querySelectorAll('.ract-run')].at(-1);
    return { height: run ? run.getBoundingClientRect().height : 9999, line: parseFloat(getComputedStyle(document.querySelector('.msg__body')).lineHeight) || 24, heads: document.querySelectorAll('.ract-run__head').length };
  })()`);
  const historyLines = Math.round((history.height / history.line) * 100) / 100;
  return { value: { foldedLines: lines, historyLines, opens, dominant }, pass: lines <= 2 && historyLines <= 2 && opens && dominant, target: '≤ 2 lines folded' };
}

async function R2() {
  const turn = await startTurn('r2', 'R2-probe');
  turn.tool('running', 'Run synthetic-suite');
  await sleep(500);
  const samples = await page.eval<string[]>(`new Promise(done => {
    const out = []; const end = performance.now() + 4500;
    const timer = setInterval(() => { out.push(document.querySelector(${q(STATUS)})?.textContent ?? ''); if (performance.now() > end) { clearInterval(timer); done(out); } }, 100);
  })`);
  let longest = 0, run = 0;
  for (let i = 1; i < samples.length; i += 1) { if (samples[i] === samples[i - 1]) { run += 100; longest = Math.max(longest, run); } else run = 0; }
  const text = samples.at(-1) ?? '';
  const saysWhat = text.includes('Run synthetic-suite');
  const saysHowLong = /\d+\s*(s|m|min)\b/.test(text);
  const eachSecond = samples.length > 20 && longest <= 1100;
  turn.tool('completed', 'Run synthetic-suite');
  await sleep(500);
  const afterTool = await page.eval<string>(`document.querySelector(${q(STATUS)})?.textContent ?? ''`);
  const alwaysSays = afterTool.trim().length > 0 && /\d+\s*(s|m|min)\b/.test(afterTool);
  await endTurn(turn);
  return { value: { saysWhat, saysHowLong, eachSecond, alwaysSays, longestSameMs: longest, sample: text.slice(0, 80) }, pass: saysWhat && saysHowLong && eachSecond && alwaysSays, target: 'pass' };
}

async function R3() {
  const sub: Record<string, boolean> = { follows: false, stops: false, stopsSmall: false, jump: false, followsAgain: false, noJumpOnExpand: false, noJumpAtBottom: false };
  // Opening the tool row while it sits at the bottom: the case a follow would pull away from under the pointer.
  const short = await startTurn('r3b', 'R3-short');
  short.tools(30);
  short.token('A short reply.');
  await sleep(500);
  await page.eval(`(() => { const s = document.querySelector(${q(SCROLLER)}); s.scrollTop = s.scrollHeight; })()`);
  await sleep(200);
  const steps = '.nchat-reply__steps .ract-run__head';
  const atBottom = await page.eval<number>(`document.querySelector(${q(steps)}).getBoundingClientRect().top`);
  await page.click(steps);
  await sleep(500);
  sub.noJumpAtBottom = Math.abs((await page.eval<number>(`document.querySelector(${q(steps)}).getBoundingClientRect().top`)) - atBottom) <= 2;
  await endTurn(short);
  const turn = await startTurn('r3', 'R3-probe');
  turn.tools(30);
  turn.stream(30, index => `Sentence ${index} of the synthetic reply goes on for a while.\n\n`);
  await sleep(1200);
  let worst = 0;
  for (let i = 0; i < 10; i += 1) { await sleep(200); worst = Math.max(worst, await distance()); }
  sub.follows = worst <= 80 + 400; // A batch of tokens may land between two samples; the sample after it must return.
  sub.follows = sub.follows && (await sleep(350), await distance()) <= 80;
  await page.wheel(SCROLLER, -400);
  await sleep(300);
  const top = await page.eval<number>(`document.querySelector(${q(SCROLLER)}).scrollTop`);
  await sleep(1500);
  const after = await page.eval<number>(`document.querySelector(${q(SCROLLER)}).scrollTop`);
  sub.stops = Math.abs(after - top) <= 2;
  const pill = await page.has('.reader__pill');
  if (pill) {
    await page.click('.reader__pill');
    await sleep(600);
    // A trackpad moves a little at a time: a small move up also stops the follow, however near the bottom.
    await page.wheel(SCROLLER, -40);
    await sleep(300);
    const small = await page.eval<number>(`document.querySelector(${q(SCROLLER)}).scrollTop`);
    await sleep(1200);
    sub.stopsSmall = Math.abs((await page.eval<number>(`document.querySelector(${q(SCROLLER)}).scrollTop`)) - small) <= 2;
  }
  if (pill) {
    await page.click('.reader__pill');
    await sleep(900);
    sub.jump = (await distance()) <= 200;
    await sleep(800);
    sub.followsAgain = (await distance()) <= 200 && !(await page.has('.reader__pill'));
  }
  // At the bottom, with the reply still streaming: opening the steps leaves them where they are.
  await page.eval(`(() => { const s = document.querySelector(${q(SCROLLER)}); s.scrollTop = s.scrollHeight; })()`);
  await sleep(400);
  const head = '.nchat-reply__steps .ract-run__head';
  await page.eval(`document.querySelector(${q(head)}).scrollIntoView({ block: 'center' })`);
  await sleep(300);
  const before = await page.eval<number>(`document.querySelector(${q(head)}).getBoundingClientRect().top`);
  await page.click(head);
  await sleep(1200);
  const moved = await page.eval<number>(`document.querySelector(${q(head)}).getBoundingClientRect().top`);
  sub.noJumpOnExpand = Math.abs(moved - before) <= 2;
  // The same, starting exactly at the bottom: the case a follow would pull away.
  await page.click(head);
  await page.eval(`(() => { const s = document.querySelector(${q(SCROLLER)}); s.scrollTop = s.scrollHeight; })()`);
  await sleep(350);
  await endTurn(turn);
  return { value: sub, pass: every(sub), target: 'pass' };
}

async function R4() {
  const sub: Record<string, boolean> = { inThread: false, questionOneClick: false, approvalOneClick: false, questionKeyboard: false, approvalKeyboard: false, ownWords: false };
  const turn = await startTurn('r4', 'R4-probe');
  const question = (id: string) => ({ kind: 'question' as const, title: 'Synthetic question', detail: '', toolName: 'AskUserQuestion', schema: null, url: null, decisions: ['cancel' as const],
    questions: [{ id, header: 'Pick', question: 'Which synthetic option?', multiSelect: false, options: [{ label: 'Option one', description: 'The first' }, { label: 'Option two', description: 'The second' }] }] });
  const approval = () => ({ kind: 'approval' as const, title: 'Approve Bash', detail: 'synthetic command', toolName: 'Bash', schema: null, url: null, decisions: ['allow' as const, 'deny' as const, 'cancel' as const], questions: [] });
  const race = <T,>(promise: Promise<T>, ms = 1500) => Promise.race([promise, sleep(ms).then(() => null)]);
  // One click on a question's option.
  let answer = turn.ask(question('q1'));
  await page.until(`document.querySelector('.nchat-prompt')`);
  sub.inThread = await page.eval(`Boolean(document.querySelector('.nchat-prompt').closest(${q(SCROLLER)}))`);
  await page.click('.nchat-prompt .nchat-option input');
  let got: any = await race(answer);
  sub.questionOneClick = got?.answers?.q1?.[0] === 'Option one';
  if (!got) { await page.click('.nchat-prompt button[type=submit]').catch(() => undefined); got = await race(answer); }
  await page.until(`!document.querySelector('.nchat-prompt')`, 4000).catch(() => undefined);
  // One click on Allow.
  answer = turn.ask(approval());
  await page.until(`document.querySelector('.nchat-prompt')`);
  await page.click('.nchat-prompt--approval .btn--primary');
  got = await race(answer);
  sub.approvalOneClick = got?.decision === 'allow';
  await page.until(`!document.querySelector('.nchat-prompt')`, 4000).catch(() => undefined);
  // The keyboard, from the empty composer: the number on the option.
  answer = turn.ask(question('q2'));
  await page.until(`document.querySelector('.nchat-prompt')`);
  await page.focus(INPUT);
  await page.press('2');
  got = await race(answer);
  sub.questionKeyboard = got?.answers?.q2?.[0] === 'Option two' && (await inputValue()) === '';
  if (!got) {
    await page.eval(`(() => { const e = document.querySelector(${q(INPUT)}); e.focus(); e.select(); })()`);
    await page.press('Enter').catch(() => undefined);
    await page.click('.nchat-prompt .nchat-option input');
    await page.click('.nchat-prompt button[type=submit]').catch(() => undefined);
    await race(answer);
  }
  await page.until(`!document.querySelector('.nchat-prompt')`, 4000).catch(() => undefined);
  await page.eval(`document.querySelector(${q(INPUT)}) && (document.querySelector(${q(INPUT)}).value)`);
  answer = turn.ask(approval());
  await page.until(`document.querySelector('.nchat-prompt')`);
  await page.focus(INPUT);
  await page.press('1');
  got = await race(answer);
  sub.approvalKeyboard = got?.decision === 'allow';
  if (!got) { await page.click('.nchat-prompt--approval .btn--primary').catch(() => undefined); await race(answer); }
  await page.until(`!document.querySelector('.nchat-prompt')`, 4000).catch(() => undefined);
  // Your own words: one place to write them, and they reach the question.
  answer = turn.ask(question('q3'));
  await page.until(`document.querySelector('.nchat-prompt')`);
  const places = await page.eval<number>(`document.querySelectorAll('.nchat-prompt input[type=text], .nchat-prompt textarea').length`);
  await page.focus(INPUT);
  await page.type('My own answer');
  await page.press('Enter');
  got = await race(answer);
  sub.ownWords = places === 0 && got?.answers?.q3?.[0] === 'My own answer' && (await inputValue()) === '';
  if (!got) { await page.click('.nchat-prompt .nchat-option input').catch(() => undefined); await race(answer); }
  await endTurn(turn);
  return { value: sub, pass: every(sub), target: 'pass' };
}

/* ─────────── Composer, code, keyboard ─────────── */

async function C1() {
  const sub: Record<string, boolean> = { modelEffort: false, pasteImage: false, atFile: false, slashCommand: false, draftPerChat: false, enterSends: false, shiftEnter: false, upArrowEdits: false };
  await openComposer('c1');
  await typeAndWaitReady('C1-first');
  // Shift+Enter: a new line, nothing sent.
  await page.press('Enter', 'shift');
  await sleep(100);
  sub.shiftEnter = ((await inputValue()) ?? '').includes('\n');
  // Enter sends.
  let next = bench.nextTurn(1500);
  await page.press('Enter');
  let turn = await next.catch(() => null);
  sub.enterSends = turn?.input.text.trim() === 'C1-first';
  if (!turn) { next = bench.nextTurn(); await page.click(SEND); turn = await next; }
  await endTurn(turn);
  await sleep(800);
  // Up-arrow in an empty composer: your last message, to edit.
  await page.eval(`(() => { const e = document.querySelector(${q(INPUT)}); e.focus(); })()`);
  await page.press('ArrowUp');
  await sleep(100);
  sub.upArrowEdits = ((await inputValue()) ?? '').trim() === 'C1-first';
  await page.eval(`(() => { const e = document.querySelector(${q(INPUT)}); e.select(); })()`);
  await page.press('Backspace').catch(() => undefined);
  await page.send('Input.insertText', { text: '' });
  await clearInput();
  // @file.
  await page.focus(INPUT);
  await page.type('look at @bench');
  await sleep(600);
  const fileListed = await page.eval(`[...document.querySelectorAll('[data-composer-menu] [role=option]')].some(e => e.textContent.includes('bench-file.ts'))`);
  if (fileListed) { await page.press('Enter'); await sleep(150); }
  sub.atFile = fileListed && ((await inputValue()) ?? '').includes('@bench-file.ts');
  await clearInput();
  // /command.
  await page.focus(INPUT);
  await page.type('/synth');
  await sleep(600);
  const commandListed = await page.eval(`[...document.querySelectorAll('[data-composer-menu] [role=option]')].some(e => e.textContent.includes('synth-review'))`);
  if (commandListed) { await page.press('Enter'); await sleep(150); }
  sub.slashCommand = commandListed && ((await inputValue()) ?? '').startsWith('/synth-review');
  await clearInput();
  // Model and effort: what you pick reaches the engine.
  const picks = await page.eval<{ model: string; effort: string } | null>(`(() => {
    const m = document.querySelector('select[data-composer-model]'), e = document.querySelector('select[data-composer-effort]');
    if (!m || !e) return null;
    return { model: [...m.options].map(o => o.value).filter(Boolean).at(-1) ?? '', effort: [...e.options].map(o => o.value).filter(Boolean).at(-1) ?? '' };
  })()`);
  if (picks?.model && picks.effort) {
    await page.eval(`(() => {
      const set = (selector, value) => { const e = document.querySelector(selector); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(e, value); e.dispatchEvent(new Event('change', { bubbles: true })); };
      set('select[data-composer-model]', ${q(picks.model)}); set('select[data-composer-effort]', ${q(picks.effort)});
    })()`);
    await sleep(100);
    await typeAndWaitReady('C1-model');
    next = bench.nextTurn();
    await page.click(SEND);
    turn = await next;
    sub.modelEffort = turn.input.settings.model === picks.model && turn.input.settings.effort === picks.effort;
    await endTurn(turn);
    await sleep(800);
  }
  // Paste an image: a chip, and the engine receives the same bytes.
  const pixel = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
  await page.focus(INPUT);
  await page.eval(`(() => {
    const bytes = Uint8Array.from(atob(${q(pixel)}), c => c.charCodeAt(0));
    const data = new DataTransfer(); data.items.add(new File([bytes], 'synthetic.png', { type: 'image/png' }));
    document.querySelector(${q(INPUT)}).dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  })()`);
  await sleep(800);
  if (await page.has('[data-attachment]')) {
    await typeAndWaitReady('C1-image');
    next = bench.nextTurn();
    await page.click(SEND);
    turn = await next;
    const files = (turn.input as any).attachments as { path: string; mediaType: string }[] | undefined;
    sub.pasteImage = Boolean(files?.length) && existsSync(files![0].path) && readFileSync(files![0].path).toString('base64') === pixel;
    await endTurn(turn);
    await sleep(800);
  }
  // A draft per chat.
  await clearInput();
  await page.focus(INPUT);
  await page.type('draft of chat one');
  await sleep(100);
  await page.eval(`history.pushState({}, '', ${q(new URL(bench.url('c1b')).pathname)}); dispatchEvent(new PopStateEvent('popstate'))`);
  await page.until(`document.querySelector(${q(INPUT)}) || document.querySelector('.nchat-start--ready .btn--primary')`, 12000, 'the other chat');
  if (!(await page.has(INPUT))) { await page.click('.nchat-start--ready .btn--primary'); await page.until(`document.querySelector(${q(INPUT)})`); }
  await sleep(200);
  const other = await inputValue();
  await page.focus(INPUT);
  await page.type('draft of chat two');
  await sleep(100);
  await page.eval(`history.pushState({}, '', ${q(new URL(bench.url('c1')).pathname)}); dispatchEvent(new PopStateEvent('popstate'))`);
  await sleep(600);
  await page.until(`document.querySelector(${q(INPUT)})`);
  sub.draftPerChat = other === '' && (await inputValue()) === 'draft of chat one';
  await clearInput();
  return { value: sub, pass: every(sub), target: 'pass, each' };
}
async function clearInput() {
  await page.eval(`(() => { const e = document.querySelector(${q(INPUT)}); if (!e) return; Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(e, ''); e.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await sleep(60);
}

async function C2() {
  await page.goto(bench.url('code'));
  await page.until(`document.querySelector('.md-pre')`, 12000, 'a code block');
  const block = `[...document.querySelectorAll('.md-pre')].at(-1)`;
  const highlighted = await page.eval<number>(`${block}.querySelectorAll('code span[class]').length`) >= 3;
  await page.eval(`window.__copied = null; navigator.clipboard.writeText = text => { window.__copied = text; return Promise.resolve(); }`);
  await page.eval(`(() => { ${block}.scrollIntoView({ block: 'center' }); ${block}.querySelector('button').setAttribute('data-bench-copy', '1'); })()`);
  await page.click('[data-bench-copy]');
  await sleep(150);
  const copied = await page.eval<string | null>('window.__copied');
  const copy = Boolean(copied?.includes('export function total'));
  const wide = await page.eval<boolean>(`(() => {
    const pre = ${block}.querySelector('pre'), s = document.querySelector(${q(SCROLLER)});
    return pre.scrollWidth > pre.clientWidth + 20 && ['auto', 'scroll'].includes(getComputedStyle(pre).overflowX) && s.scrollWidth <= s.clientWidth + 1;
  })()`);
  let paths = false;
  const link = '[data-file-path]';
  if (await page.has(link)) {
    await page.eval(`document.querySelector(${q(link)}).scrollIntoView({ block: 'center' })`);
    const before = bench.opened.length;
    await page.click(link);
    await sleep(500);
    paths = bench.opened.length === before + 1 && bench.opened.at(-1)!.endsWith('src/widgets/ledger.ts:12');
  }
  const sub = { highlighted, copy, wide, paths };
  return { value: sub, pass: every(sub), target: 'pass' };
}

async function C3() {
  const sub: Record<string, boolean> = { newChat: false, nextChat: false, previousChat: false, focusComposer: false, stop: false };
  await openComposer('c3');
  const current = () => page.eval<string>('decodeURIComponent(location.pathname)');
  await page.eval(`document.activeElement?.blur?.()`);
  // Focus the composer.
  await page.press('l', 'alt');
  await sleep(150);
  sub.focusComposer = await page.eval(`document.activeElement === document.querySelector(${q(INPUT)})`);
  // Next and previous chat, from the composer.
  const start = await current();
  await page.press('ArrowDown', 'alt');
  await sleep(500);
  const down = await current();
  await page.press('ArrowUp', 'alt');
  await sleep(500);
  const up = await current();
  sub.nextChat = down !== start && /^\/agents\//.test(down);
  sub.previousChat = up === start;
  // Stop, with the focus outside the composer.
  await page.goto(bench.url('c3'));
  await page.until(`document.querySelector(${q(INPUT)})`, 12000);
  await typeAndWaitReady('C3-probe');
  const next = bench.nextTurn();
  await page.click(SEND);
  const turn = await next;
  await page.until(`document.querySelector('.nchat-stop')`);
  await page.eval(`document.activeElement?.blur?.()`);
  await page.press('Escape');
  await sleep(500);
  sub.stop = turn.aborted;
  if (!turn.aborted) turn.finish();
  await sleep(400);
  // A new chat: an empty box to write in, wherever you are.
  await page.goto(bench.url('c3'));
  await page.until(`document.querySelector(${q(INPUT)})`, 12000);
  await page.press('n', 'alt');
  await sleep(500);
  sub.newChat = await page.eval(`(() => { const e = document.activeElement; return e?.tagName === 'TEXTAREA' && !e.matches(${q(INPUT)}) && e.value === ''; })()`);
  await page.press('Escape').catch(() => undefined);
  return { value: sub, pass: every(sub), target: 'pass, each' };
}

/* ─────────── Screenshots for V1 ─────────── */

async function screenshots(directory: string) {
  mkdirSync(directory, { recursive: true });
  const turn = await startTurn('shot', 'Please check why the synthetic ledger total is off by one, and fix it.');
  turn.tools(12);
  turn.token('The total is off by one because `rows.reduce` starts from the first row. I am reading the tests now.\n\n```ts\nexport function total(rows: { amount: number }[]): number {\n  return rows.reduce((sum, row) => sum + row.amount, 0);\n}\n```\n\nNext I run the synthetic suite.');
  turn.tool('running', 'Run synthetic-suite');
  await sleep(700);
  await page.focus(INPUT);
  await page.type('Also add a test for an empty ledger.');
  for (const scheme of ['light', 'dark'] as const) {
    await page.setColorScheme(scheme);
    await sleep(300);
    writeFileSync(join(directory, `chat-${scheme}-running.png`), await page.screenshot());
  }
  await clearInput();
  const answer = turn.ask({ kind: 'question', title: 'Synthetic question', detail: '', toolName: 'AskUserQuestion', schema: null, url: null, decisions: ['cancel'],
    questions: [{ id: 'shot', header: 'Scope', question: 'Fix only the total, or also the rounding?', multiSelect: false, options: [{ label: 'Only the total', description: 'The smallest change' }, { label: 'Also the rounding', description: 'Touches two more files' }] }] });
  await page.until(`document.querySelector('.nchat-prompt')`);
  await sleep(300);
  for (const scheme of ['light', 'dark'] as const) {
    await page.setColorScheme(scheme);
    await sleep(300);
    writeFileSync(join(directory, `chat-${scheme}-question.png`), await page.screenshot());
  }
  void answer;
  await endTurn(turn).catch(() => undefined);
  await sleep(1200);
  for (const scheme of ['light', 'dark'] as const) {
    await page.setColorScheme(scheme);
    await sleep(300);
    writeFileSync(join(directory, `chat-${scheme}-done.png`), await page.screenshot());
  }
  await page.setColorScheme('light');
}

/* ─────────── Round ─────────── */

const CRITERIA: [string, () => Promise<Omit<Result, 'note'>>, string][] = [
  ['S1', S1, '≤ 100 ms'], ['S2', S2, '≤ 150 ms'], ['S3', S3, '≤ 500 ms'], ['S4', S4, '≤ 50 ms; ≤ 3,000'],
  ['F1', F1, '0'], ['F2', F2, '≤ 1, then type'], ['F3', F3, 'pass'], ['F4', F4, 'pass'],
  ['R1', R1, '≤ 2 lines folded'], ['R2', R2, 'pass'], ['R3', R3, 'pass'], ['R4', R4, 'pass'],
  ['C1', C1, 'pass, each'], ['C2', C2, 'pass'], ['C3', C3, 'pass, each'],
];

async function main() {
  const dist = process.env.CHAT_BENCH_DIST!;

  await bench.start(dist);
  for (const key of ['s1', 's2', 'f1', 'f3', 'f4', 'r1', 'r2', 'r4', 'c1', 'c1b', 'c3', 'c3b', 'shot']) bench.chat(key, `Synthetic chat ${key}`, 8);
  bench.chat('r3', 'Synthetic chat r3', 60);
  bench.chat('r3b', 'Synthetic chat r3b', 8);
  bench.chat('code', 'Synthetic chat code', 10);
  bench.chat('long', 'Synthetic long chat', 2000, 1);
  bench.desktopChat('desktop', 'Synthetic desktop chat');
  await bench.listen(dist);
  await page.launch();
  // A throwaway look at the page, under the same guard: `--probe file.ts` exports `run({ bench, page, sleep })`.
  const probe = option('probe');
  if (probe) { await (await import(resolve(probe))).run({ bench, page, sleep }); return; }
  for (const [name, run, target] of CRITERIA) {
    if (only && !only.includes(name)) continue;
    const started = Date.now();
    try {
      results[name] = await Promise.race([run(), new Promise<never>((_, reject) => setTimeout(() => reject(Error('criterion timed out after 90 s')), 90_000))]);
    } catch (error) {
      results[name] = { value: null, pass: false, target, note: String(error).slice(0, 300) };
      console.error(`${name} unanswered:`, [...bench.inflight].map(entry => `${entry.path} ${Date.now() - entry.at} ms`).join(' ; '));
      console.error(`${name} open streams:`, await page.eval(`window.__streams.filter(s => s.readyState !== 2).map(s => s.url.split('/api/')[1]?.slice(0, 40) + '#' + s.readyState).join(' ; ')`).catch(() => 'unknown'));
      console.error(`${name} snapshot:`, await page.eval(`Promise.race([new Promise(r => setTimeout(() => r('no answer in 2 s'), 2000)), fetch('/api/sessions/' + location.pathname.split('/').at(-1) + '/native').then(r => r.json()).then(s => JSON.stringify({ owner: s.owner, canSend: s.canSend, reason: s.reason, turn: s.turn && { status: s.turn.status, error: s.turn.error, text: s.turn.text } }))])`).catch(failure => String(failure).slice(0, 120)), 'draft:', await inputValue().catch(() => null));
      console.error(`${name} page state:`, await page.eval(`location.pathname + ' | ' + (document.querySelector('.convo__foot')?.innerText ?? '').replaceAll('\\n', ' / ').slice(0, 300) + ' | reply: ' + (document.querySelector('.nchat-reply')?.innerText ?? '').replaceAll('\\n', ' / ').slice(0, 200)`).catch(failure => String(failure).slice(0, 120)));
    }
    bench.sendDelay = 0;
    // A turn a failed test left open must not leak into the next criterion.
    for (const turn of bench.turns) turn.finish();
    bench.turns = [];
    console.error(`${name} ${results[name].pass ? 'PASS' : 'fail'} ${JSON.stringify(results[name].value)} ${results[name].note ?? ''} (${Date.now() - started} ms)`);
  }
  if (shots) { await screenshots(resolve(shots)); console.error(`Screenshots in ${resolve(shots)}`); }
  const card = { label, at: new Date().toISOString(), commit: String(childProcess.default.execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: repo })).trim(), passed: Object.values(results).filter(r => r.pass).length, measured: Object.keys(results).length, results };
  console.log(JSON.stringify(card, null, 1));
  writeFileSync(join(HOME!, 'card.json'), JSON.stringify(card));
}

main().catch(error => { console.error(error); process.exitCode = 1; }).finally(async () => {
  await page.close().catch(() => undefined);
  await bench.stop().catch(() => undefined);
  process.exit(process.exitCode ?? 0);
});
