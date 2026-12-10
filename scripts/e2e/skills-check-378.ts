import assert from 'node:assert/strict';
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright-core';
import { WorkflowGraphService } from '../../server/workflow-graph';
import { skillsGuard } from '../../server/skills-guard';

// #378: the skills line on Workflows. Synthetic skills home and agent folders inside the bench HOME only.
// node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/skills-check-378.ts --no-write --shots <directory>
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_DATA_DIR !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Run through scripts/chat-bench/run.ts.');
const shotArg = process.argv.indexOf('--shots');
const shots = shotArg >= 0 && process.argv[shotArg + 1] && !process.argv[shotArg + 1].startsWith('--') ? resolve(process.argv[shotArg + 1]) : null;
if (shots) mkdirSync(shots, { recursive: true });
const { Bench } = await import('../chat-bench/server');
const bench = new Bench();
await bench.start(process.env.CHAT_BENCH_DIST!);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));

const store = join(home, 'skills-home'), templates = join(home, 'app/templates/skills');
const skill = (dir: string, name: string) => { mkdirSync(join(dir, name), { recursive: true }); writeFileSync(join(dir, name, 'SKILL.md'), `---\nname: ${name}\n---\n`); };
const names = ['alpha', 'beta', 'gamma'];
for (const name of names) skill(join(store, 'skills'), name);
skill(templates, 'generic-one');
for (const dir of ['.claude/skills', '.agents/skills']) {
  mkdirSync(join(home, dir), { recursive: true });
  for (const name of names) symlinkSync(join(store, 'skills', name), join(home, dir, name));
}
const registry = join(home, 'registry'); mkdirSync(registry);
Object.defineProperty(bench.service, 'workflowGraph', { value: new WorkflowGraphService({ home, registryDir: registry, launchctl: async () => '' }) });
skillsGuard.configure({ home, skillsHome: store, allow: ['synced'] });

let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
try {
  browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM, args: ['--use-mock-keychain', '--password-store=basic'] });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => { try { localStorage.setItem('master-board.theme', 'light'); } catch { /* none */ } });
  async function open(scenario: string, expected: RegExp) {
    await page.goto(`${bench.base}/workflows`);
    const line = page.getByTestId('skills-line');
    await line.filter({ hasText: expected }).waitFor();
    const box = await line.boundingBox(); const title = await page.locator('.wg-title').boundingBox();
    assert.ok(box && title && Math.abs(box.x - title.x) < 1, `${scenario}: the line shares the title's left edge`);
    const size = await line.evaluate(element => parseFloat(getComputedStyle(element).fontSize));
    assert.ok(size >= 14, `${scenario}: text is at least 14 px`);
    if (shots) await page.screenshot({ path: join(shots, `skills-${scenario}-light-1440.png`) });
  }
  await open('ok', /^Skills: 3 for Claude, 3 for Codex, all from the home\.$/);
  symlinkSync(join(templates, 'generic-one'), join(home, '.claude/skills/generic-one'));
  skillsGuard.configure({ home, skillsHome: store, allow: ['synced'] });
  await open('failing', /Skills: 1 failing: generic-one \(Claude, SKILL_GENERIC\)\./);
  assert.deepEqual(errors, []);
  console.error('pass: the skills line shows ok, then the failing name with its code.');
} finally { skillsGuard.configure(null); await browser?.close(); await bench.stop(); }
