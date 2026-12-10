import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, type Browser } from 'playwright-core';

/*
 * #500: the sidebar « Agents » lists the Coach and the Tutor, and the Skills editor once its folder holds a session.
 * Synthetic bench only. With --editor the editor folder exists; without it the Board is as it was (two rows).
 * node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/editor-role-500.ts --no-write -- --out DIR --label before|after [--editor]
 */
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_DATA_DIR !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Use the guarded chat bench launcher.');
const { Bench } = await import('../chat-bench/server');
const bench = new Bench(home);
bench.rolesOn = true;
const dist = resolve(process.env.CHAT_BENCH_DIST!);
const arg = (name: string) => { const at = process.argv.indexOf(name); return at < 0 ? null : process.argv[at + 1]; };
const out = arg('--out') ? resolve(arg('--out')!) : null, label = arg('--label') ?? 'run', withEditor = process.argv.includes('--editor');
if (out) mkdirSync(out, { recursive: true });
await bench.start(dist);
const roles = (withEditor ? ['coach', 'tutor', 'editor'] : ['coach', 'tutor']) as ('coach' | 'tutor' | 'editor')[];
for (const role of roles) {
  const directory = join(home, 'Regie/learning', role);
  mkdirSync(directory, { recursive: true });
  const chat = bench.chat(role, `Synthetic ${role} conversation`, 4);
  writeFileSync(join(directory, '.session-id'), `${chat.nativeId}\n`);
  writeFileSync(join(directory, '.started'), '');
}
await bench.listen(dist);

const errors: string[] = [], passed: string[] = [];
let browser: Browser | undefined;
try {
  browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM, args: ['--use-mock-keychain', '--password-store=basic'] });
  const state = await (await fetch(`${bench.base}/api/main-agents`)).json() as { entries: { id: string; label: string; backing: { kind: string; role?: string } }[] };
  const labels = state.entries.filter(e => e.backing.kind === 'role').map(e => e.label);
  assert.deepEqual(labels, withEditor ? ['Coach', 'Tutor', 'Skills editor'] : ['Coach', 'Tutor'], 'the server lists the roles in order');
  passed.push(`server: roles ${labels.join(', ')}`);
  for (const width of [1440, 900]) for (const theme of ['light', 'dark'] as const) {
    bench.resetDisplay({ 'master-board.theme': theme });
    const ctx = await browser.newContext({ viewport: { width, height: 900 }, colorScheme: theme, reducedMotion: 'reduce' });
    await ctx.addInitScript('globalThis.__name = value => value;');
    await ctx.addInitScript(t => { localStorage.setItem('master-board.locale', 'en'); localStorage.setItem('master-board.theme', t); }, theme);
    const page = await ctx.newPage();
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(`${bench.base}/inbox`);
    await page.locator('.nav__item--role').first().waitFor();
    // Wait until the row count settles on what the server lists.
    await page.waitForFunction(n => document.querySelectorAll('.nav__item--role').length >= n, roles.length);
    const rows = (await page.locator('.nav__item--role .nav__label').allInnerTexts()).map(text => text.replace(/\s+/g, ' ').trim());
    assert.equal(rows.length, roles.length, `${width} ${theme}: rows ${rows.join(' | ')}`);
    assert.ok(rows[0].startsWith('Coach') && rows[1].startsWith('Tutor'), 'Coach and Tutor first, in their order');
    if (withEditor) assert.ok(rows[2].startsWith('Skills editor'), `the third row: ${rows[2]}`);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false, `${width} ${theme}: no page overflow`);
    const group = page.locator('.nav__item--role').first().locator('xpath=ancestor::*[self::aside or self::nav][1]');
    if (out) await group.screenshot({ path: join(out, `${label}-sidebar-${width}-${theme}.png`) });
    if (withEditor && width === 1440 && theme === 'light') {
      await page.locator('.nav__item--role', { hasText: 'Skills editor' }).click();
      await page.waitForFunction(() => /Skills editor/.test(document.querySelector('.agent-bar__name')?.textContent ?? ''), null, { timeout: 15000 });
      assert.match(await page.locator('.agent-bar__name').innerText(), /Skills editor/, 'the editor row opens its chat');
      if (out) await page.screenshot({ path: join(out, `${label}-editor-chat-${width}-${theme}.png`) });
      passed.push('the editor row opens its chat page');
    }
    passed.push(`${width} ${theme}: ${rows.join(' | ')}`);
    await ctx.close();
  }
  assert.deepEqual(errors, [], 'no page error');
  console.log(JSON.stringify({ label, withEditor, passed }, null, 2));
} finally { await browser?.close(); await bench.stop?.(); }
