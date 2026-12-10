import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, utimesSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, type Page } from 'playwright-core';
import { WorkflowGraphService } from '../../server/workflow-graph';
import { WorkflowRepair } from '../../server/workflow-repair';
import type { WorkflowGraph } from '../../shared/workflow-graph';

// Synthetic files and power events only. The guarded launcher owns HOME and the browser.
// node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/workflow-freshness.ts --no-write --shots <directory>
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_DATA_DIR !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Run through scripts/chat-bench/run.ts.');
const shotArg = process.argv.indexOf('--shots');
const shots = shotArg >= 0 && process.argv[shotArg + 1] && !process.argv[shotArg + 1].startsWith('--') ? resolve(process.argv[shotArg + 1]) : null;
if (shots) mkdirSync(shots, { recursive: true });
const { Bench } = await import('../chat-bench/server');
const bench = new Bench();
await bench.start(process.env.CHAT_BENCH_DIST!);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));

const at = (time: string) => new Date(`2026-11-13T${time}:00+01:00`);
const sleep = [{ start: +at('01:12'), end: +at('11:00') }];
const registry = join(home, 'freshness-registry'), output = join(home, 'synthetic-output.txt'), log = join(home, 'synthetic-publication.log');
mkdirSync(registry); mkdirSync(join(home, 'Library/LaunchAgents'), { recursive: true });
writeFileSync(join(home, 'Library/LaunchAgents/sample.plist'), '<plist><dict><key>Label</key><string>com.sample.publish</string><key>StartInterval</key><integer>3600</integer></dict></plist>');
writeFileSync(join(registry, 'sample.json'), JSON.stringify({ id: 'sample', title: 'Sample publication', purpose: 'Publish the latest synthetic result.', steps: [
  { id: 'publish', title: 'Publish the result', actor: 'script:sample', trigger: 'Every hour', reads: [], writes: ['Output'], source: { kind: 'launchd', id: 'com.sample.publish' },
    expects: [{ kind: 'file-fresh', path: output, withinHours: 3 }, { kind: 'log-line', path: log, pattern: 'published', withinHours: 3 }] },
] }));
function receipt(time: string) {
  writeFileSync(log, `2026-11-13 ${time}:00+01:00 published\n`);
  writeFileSync(output, 'Synthetic output.'); utimesSync(output, at(time), at(time));
}
receipt('00:28');
let now = at('03:30'), available = false, actions = 0;
const graphs = new WorkflowGraphService({ home, registryDir: registry, now: () => now, sleepPeriods: async () => available ? sleep : null,
  launchctl: async () => '- 0 com.sample.publish' });
const repair = new WorkflowRepair(bench.store.db, bench.service.attention, {
  graph: () => graphs.get(true), retry: async () => { actions++; return null; },
  diagnose: async () => { actions++; return { diagnosis: { cause: 'Synthetic output is late.', evidence: [], fixKind: 'code', plan: 'Inspect synthetic data.' }, nativeId: null, costUsd: null }; },
  handOff: async () => { actions++; return { state: 'blocked', code: 'NO_BOARD_MANAGER' }; }, changed: () => {},
}, () => now.toISOString());
Object.defineProperty(bench.service, 'workflowGraph', { value: graphs });
Object.defineProperty(bench.service, 'workflowRepair', { value: repair });

let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
try {
  browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM, args: ['--use-mock-keychain', '--password-store=basic'] });
  const page = await browser.newPage({ viewport: { width: 1440, height: 950 } });
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  async function open(status: 'missing' | 'waiting' | 'ok', scenario: string) {
    const response = await page.request.get(`${bench.base}/api/workflow-graph?refresh=1`);
    assert.equal(response.status(), 200);
    const graph: WorkflowGraph = await response.json();
    assert.equal(graph.steps[0].status, status);
    await page.goto(`${bench.base}/workflows/sample`);
    await page.getByRole('heading', { name: 'Sample publication', exact: true }).waitFor();
    await page.locator(`.wp-head .wg-state--${status}`).waitFor();
    if (status === 'waiting') {
      assert.ok(graph.steps[0].checks.every(c => c.met === null && c.waiting));
      await page.locator('.wp-reason').filter({ hasText: 'Waiting: the Mac was asleep.' }).waitFor();
      assert.match(await page.locator('.wp-reason').innerText(), /3 awake hours/);
    }
    await layouts(page, scenario);
  }
  // This is the explicit no-history fallback, not a capture of the pre-change build.
  await open('missing', 'fallback-no-history');
  available = true;
  await open('waiting', 'sleep-0330'); await repair.sync();
  now = at('11:01'); await open('waiting', 'wake-1101'); await repair.sync();
  assert.deepEqual(repair.list(), []); assert.equal(actions, 0);
  receipt('11:01'); now = at('11:02'); await open('ok', 'recovered'); await repair.sync();
  assert.deepEqual(repair.list(), []);
  receipt('00:28'); now = at('14:30'); await open('missing', 'awake-expired'); await repair.sync();
  assert.equal(repair.list(true).length, 1); assert.ok(actions > 0);
  assert.deepEqual(errors, []);
  console.error('pass: sleep waiting, awake expiry, recovery, fallback, and repair suppression.');
} finally { await browser?.close(); await bench.stop(); }

async function layouts(page: Page, scenario: string) {
  for (const theme of ['light', 'dark']) {
    await page.evaluate(value => { localStorage.setItem('master-board.theme', value); document.documentElement.dataset.theme = value; }, theme);
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 950 });
      const layout = await page.locator('.wp-head').evaluate(element => ({ width: element.clientWidth, content: element.scrollWidth,
        viewport: innerWidth, left: element.getBoundingClientRect().left, right: element.getBoundingClientRect().right }));
      assert.ok(layout.left >= 0 && layout.right <= layout.viewport + 1, `${scenario} fits ${theme} ${width}`);
      assert.ok(layout.content <= layout.width + 1, `${scenario} text stays within the header`);
      if (shots) await page.screenshot({ path: join(shots, `${scenario}-${theme}-${width}.png`), fullPage: true });
    }
  }
}
