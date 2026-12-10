import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { chromium } from 'playwright-core';
import { demoLearning } from '../../server/personal';

/*
 * #566 « Keep »: another agent's principle shows « proposed by … » with a Keep button for the owner only. His real click
 * records him as validator (the text does not change) and the section reaches agents; a second click removes it.
 * Observer mode shows no button. Synthetic data only.
 *   node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/learn-keep-566.ts --no-write -- --out <dir> [--before]
 * --before only captures the base commit (no button).
 */
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_DATA_DIR !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Use the guarded chat-bench launcher.');
const outAt = process.argv.indexOf('--out');
const out = resolve(outAt > 0 ? process.argv[outAt + 1] : '.local/e2e/learn-keep-566');
mkdirSync(out, { recursive: true });
const before = process.argv.includes('--before');

const { Bench } = await import('../chat-bench/server');
const bench = new Bench();
bench.config = { sessionRoots: [], personal: { agentsEnabled: false, liveRoles: [], reader: { enabled: false } }, projects: [] } as never;
await bench.start(process.env.CHAT_BENCH_DIST!);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
bench.service.github.get = bench.service.github.forView = async () => ({
  project: { title: 'Sample workspace', repository: 'example/sample', url: null }, projects: [], tickets: [], statuses: [], fetchedAt: new Date().toISOString(), stale: false,
});
const learning = { ...demoLearning(), observedAt: new Date().toISOString() };
const browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM });

const coach = { provider: 'claude' as const, sessionId: 'cccccccc-3333-4333-8333-333333333333' };
const other = { provider: 'codex' as const, sessionId: 'bbbbbbbb-2222-4222-8222-222222222222' };
bench.service.personalAgents.historicalRoleOf = (id: string) => (id === coach.sessionId ? 'coach' : null);
const text = (id: string, sentence: string) => [{ type: 'heading' as const, id, level: 2 as const, text: `Synthetic ${id}` }, { type: 'text' as const, id: `${id}-t`, markdown: sentence }];
const document = { schema: 'master-board.document/1', lang: 'en', blocks: text('tide', 'A synthetic rule by the Coach.') };
const first = bench.service.nativeDocuments.handle({ action: 'publish', id: 'user-profile', title: 'Synthetic profile', project: 'none', document }, coach) as { revision: string };
bench.service.nativeDocuments.handle({ action: 'publish', id: 'user-profile', title: 'Synthetic profile', project: 'none', expectedRevision: first.revision,
  document: { ...document, blocks: [...document.blocks, ...text('proposal', 'A synthetic proposal by another agent.')] } }, other);

let checks = 0;
const ok = (value: unknown, message: string) => { assert.ok(value, message); checks++; };
const reaching = async () => ((await (await fetch(`${bench.base}/api/profile`)).json()).agentText as string | null) ?? '';
async function open(observer = false, lang: 'en' | 'fr' = 'en') {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: lang === 'fr' ? 'fr-FR' : 'en-US' });
  await context.addInitScript(value => { localStorage.setItem('master-board.locale', value); }, lang);
  if (observer) await context.addCookies([{ name: 'mb_observer', value: '1', url: bench.base }]);
  await context.route('**/*', route => (new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort()));
  const page = await context.newPage();
  page.setDefaultTimeout(20_000);
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/api/learning', route => route.fulfill({ json: learning }));
  await page.goto(`${bench.base}/apprendre/progres`);
  await page.locator('.prof__title').first().waitFor();
  return { context, page, errors };
}
const shot = async (page: import('playwright-core').Page, name: string) => { await page.waitForTimeout(300); await page.locator('.prof').screenshot({ path: join(out, name) }); };

try {
  ok(!(await reaching()).includes('Synthetic proposal'), 'the proposal reaches no agent at first');
  if (before) {
    const { context, page } = await open();
    ok(await page.locator('.prof__keep').count() === 0, 'base: no Keep button');
    await shot(page, 'keep-before-1440.png');
    await context.close();
  } else {
    const observer = await open(true);
    ok(await observer.page.locator('.prof__proposed').count() === 1, 'observer sees the proposal');
    ok(await observer.page.locator('.prof__keep').count() === 0, 'observer mode shows no Keep button');
    await observer.context.close();

    const { context, page, errors } = await open();
    const keep = page.locator('.prof__keep');
    ok(await keep.count() === 1 && (await keep.textContent()) === 'Keep', 'one proposal: one Keep button');
    ok(await page.locator('.prof__item', { hasText: 'Synthetic tide' }).locator('.prof__keep').count() === 0, 'the Coach\'s section has none');
    await shot(page, 'keep-after-proposal-1440.png');
    const revision = (await (await fetch(`${bench.base}/api/profile`)).json()).profile.revision;
    await keep.click();
    await page.locator('.prof__keep', { hasText: 'Remove from agents' }).waitFor();
    ok((await reaching()).includes('Synthetic proposal'), 'after Keep the section reaches agents');
    ok((await (await fetch(`${bench.base}/api/profile`)).json()).profile.revision === revision, 'Keep did not change the text');
    await shot(page, 'keep-after-kept-1440.png');
    await page.locator('.prof__keep').click();
    await page.locator('.prof__keep', { hasText: /^Keep$/ }).waitFor();
    ok(!(await reaching()).includes('Synthetic proposal'), 'a second click removes it from agents');
    ok(errors.length === 0, `no JavaScript errors ${errors}`);
    await context.close();

    const french = await open(false, 'fr');
    ok((await french.page.locator('.prof__keep').textContent()) === 'Garder', 'French: « Garder »');
    await shot(french.page, 'keep-after-fr-1440.png');
    await french.context.close();
  }
  console.error(`learn keep (#566): ${checks} checks passed; captures in ${out}`);
} finally { await browser.close(); await bench.stop(); }
