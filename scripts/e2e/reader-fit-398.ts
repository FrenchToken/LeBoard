import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, type Page } from 'playwright-core';
import { startArtifactContent } from '../../server/artifact-content';

/*
 * #398 (third Sol pass, major): the standalone page reader (/artifacts/<id>) slid sideways at 899, 1,024 and 1,120 px
 * (its holder measured 360–518 px for a 627 px scroll width). At 360, 899, 1024, 1120, 1440 and 2000 px: the reader
 * and the window have no sideways overflow, and a sideways wheel moves nothing. The same for the native document
 * reader (/bibliotheque/<id>). A page load cancels no GET /api/catalogue (the reader read it twice and aborted one).
 * node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/reader-fit-398.ts --no-write -- --out <dir> [--before]
 */
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Run under scripts/chat-bench/run.ts.');
const arg = (name: string) => { const at = process.argv.indexOf(name); return at < 0 ? null : process.argv[at + 1]; };
const before = process.argv.includes('--before');
const out = resolve(arg('--out') ?? join(home, 'reader-fit-398'));
mkdirSync(out, { recursive: true });
const { Bench } = await import('../chat-bench/server');
const bench = new Bench(); await bench.start(process.env.CHAT_BENCH_DIST!);
const worker = bench.chat('reader-fit-398', 'Synthetic writer', 2);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
const content = await startArtifactContent(bench.service.artifacts, bench.service.pages);
const page0 = bench.service.pages.publish({ id: 'reader-fit-page', title: 'Synthetic reader page with a title long enough to wrap on a narrow window', project: 'master-board', purpose: 'explain', origin: 'work',
  html: '<!doctype html><html><head><meta name="viewport" content="width=device-width"><style>body{font:17px/1.6 system-ui;margin:0;padding:24px}</style></head><body><h1>Synthetic page</h1>'
    + Array.from({ length: 8 }, (_, i) => `<h2 id="s${i}">Section ${i + 1}</h2><p>Synthetic paragraph ${i + 1}, long enough to wrap over several lines on a narrow window.</p>`).join('') + '</body></html>' } as never,
  { provider: 'claude', sessionId: worker.nativeId, path: null });
// Sixth Sol pass: while the page loads, a step card's Send read « Send to claude:<session id> » (the asker's name comes
// with the workspace, later) and pushed the reader 20–51 px wider than its holder. A card on a step of the page.
const { randomUUID } = await import('node:crypto');
bench.service.attention.ask({ sessionId: worker.id, parent: worker.nativeId, toolUseId: 'toolu_reader_fit', attribution: 'confirmed-transcript' as const },
  { requestId: randomUUID(), document: { schema: 'board.question/1', format: 'choose', purpose: 'decision', title: 'Sample question in parts', ask: 'Choose each section.',
    comesFrom: 'A synthetic page.', standsNow: 'Two sections.', accepts: { text: true }, context: [{ type: 'text', md: `[The page](/artifacts/${page0.id})` }],
    parts: ['s1', 's2'].map(id => ({ id, title: `Section ${id}`, ask: `Which ${id}?`, options: [{ id: 'a', label: 'Keep today' }, { id: 'b', label: 'The new one' }] })) } } as never);
const bundle = join(home, 'reader-fit-doc'); mkdirSync(bundle);
writeFileSync(join(bundle, 'index.html'), '<html><body><p>Synthetic.</p></body></html>');
writeFileSync(join(bundle, 'document.json'), JSON.stringify({ schema: 'master-board.document/1', lang: 'en', blocks: [
  ...Array.from({ length: 6 }, (_, i) => [{ type: 'heading', id: `h${i}`, level: 2, text: `Section ${i + 1}` }, { type: 'text', id: `t${i}`, markdown: 'Synthetic paragraph, long enough to wrap over several lines on a narrow window.' }]).flat(),
] }));
bench.service.artifacts.register({ schema: 'master-board.artifact/1', id: 'reader-fit-doc', title: 'Synthetic native document', summary: 'A synthetic document.', kind: 'explanation',
  entry: 'index.html', document: 'document.json', project: 'master-board', creator: { provider: 'claude', nativeId: worker.nativeId }, links: [], questions: [], conceptIds: [] } as never, bundle);
void execFileSync;

const errors: string[] = [], checks: Record<string, string> = {}, report: unknown[] = [];
const browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM, args: ['--use-mock-keychain', '--password-store=basic', '--no-first-run', '--no-default-browser-check'] });
async function check(name: string, run: () => Promise<void>) { if (before) return; await run(); checks[name] = 'pass'; }
/** Every element that scrolls sideways, and the widest children that make it do so. */
const sideways = (page: Page) => page.evaluate(() => {
  const out: { el: string; client: number; scroll: number; wide: string[] }[] = [];
  for (const el of [document.scrollingElement as HTMLElement, ...document.querySelectorAll<HTMLElement>('*')]) {
    if (!el || el.scrollWidth <= el.clientWidth + 1) continue;
    const style = getComputedStyle(el);
    if (el !== document.scrollingElement && !/(auto|scroll)/.test(style.overflowX)) continue;
    if (el.closest('.nav, .sidebar')) continue; // the phone's icon bar scrolls sideways by design
    const box = el.getBoundingClientRect();
    const wide = [...el.querySelectorAll<HTMLElement>('*')].filter(child => child.getBoundingClientRect().right > box.left + el.clientWidth + 1)
      .slice(0, 4).map(child => `${child.tagName.toLowerCase()}.${String(child.className).slice(0, 40)} ${Math.round(child.getBoundingClientRect().width)}`);
    out.push({ el: `${el.tagName.toLowerCase()}.${String(el.className).slice(0, 40)}`, client: el.clientWidth, scroll: el.scrollWidth, wide });
  }
  return out;
});
try {
  for (const [path, name] of [[`/artifacts/${page0.id}`, 'page-reader'], ['/bibliotheque/reader-fit-doc', 'document-reader']] as const) {
    for (const width of [360, 899, 1024, 1120, 1440, 2000]) {
      const context = await browser.newContext({ viewport: { width, height: 900 } });
      await context.addInitScript('window.__name = (f) => f');
      await context.addInitScript(() => { try { localStorage.setItem('master-board.locale', 'en'); } catch {} });
      // The live page that slid is linked to a ticket with a long title: give the bench pages the same header link.
      await context.route('**/api/catalogue', async route => {
        const real = await (await route.fetch()).json();
        for (const entry of real.entries ?? []) entry.ticket = { ref: 'example/sample#355', title: 'One source of skills, and one target model for the whole Board, before the builders start', ticketId: null, url: 'https://github.com/example/sample/issues/355' };
        return route.fulfill({ json: real });
      });
      const page = await context.newPage(); page.setDefaultTimeout(15_000);
      const aborted: string[] = [];
      page.on('pageerror', error => errors.push(error.message));
      page.on('requestfailed', request => { if (new URL(request.url()).pathname === '/api/catalogue') aborted.push(request.failure()?.errorText ?? 'failed'); });
      await page.goto(`${bench.base}${path}`);
      await page.waitForFunction(() => !document.querySelector('.is-booting, .route-loading'));
      await page.locator('.pages-frame, .ndoc').first().waitFor();
      await page.waitForTimeout(1200);
      const seen = await sideways(page);
      // A sideways wheel over the middle of the reader.
      const target = await page.locator('.alibrary__reader, main').first().boundingBox();
      await page.mouse.move(target ? target.x + target.width / 2 : width / 2, 450); await page.mouse.wheel(400, 0); await page.waitForTimeout(300);
      const moved = await page.evaluate(() => [document.scrollingElement!.scrollLeft, ...[...document.querySelectorAll<HTMLElement>('*')].map(el => el.scrollLeft)].filter(x => x > 0).length);
      report.push({ name, width, seen, moved, aborted });
      console.error(`${before ? 'before' : 'after'} ${name} ${width}: ${JSON.stringify({ seen, moved, aborted })}`);
      if ([899, 1024, 1120, 2000].includes(width)) { const file = join(out, `${before ? 'before' : 'after'}-${name}-${width}.png`); await page.screenshot({ path: file }); }
      await check(`${name} fits at ${width} px: no sideways overflow, a sideways wheel moves nothing`, async () => {
        assert.deepEqual(seen, []); assert.equal(moved, 0);
      });
      await check(`${name} at ${width} px: no cancelled GET /api/catalogue`, async () => assert.deepEqual(aborted, []));
      await context.close();
    }
  }
  // Cold load at 899 and 1 024 px, the workspace (names) held back 2.5 s: wheel right every 100 ms while it loads.
  for (const width of [899, 1024]) {
    const context = await browser.newContext({ viewport: { width, height: 900 } });
    await context.addInitScript('window.__name = (f) => f');
    await context.addInitScript(() => { try { localStorage.setItem('master-board.locale', 'en'); } catch {} });
    await context.route('**/api/workspace*', async route => { await new Promise(resolve => setTimeout(resolve, 2500)); return route.continue(); });
    const page = await context.newPage(); page.setDefaultTimeout(15_000);
    page.on('pageerror', error => errors.push(error.message));
    void page.goto(`${bench.base}/artifacts/${page0.id}`).catch(() => undefined);
    let widest = 0, moved = 0, sends: string[] = [];
    for (let i = 0; i < 30; i++) {
      await page.waitForTimeout(100);
      const box = await page.locator('.alibrary__reader').boundingBox().catch(() => null);
      if (!box) continue;
      await page.mouse.move(box.x + box.width / 2, 450).catch(() => undefined);
      await page.mouse.wheel(300, 0).catch(() => undefined);
      const seen = await page.evaluate(() => { const r = document.querySelector<HTMLElement>('.alibrary__reader'); if (!r) return null;
        return { extra: r.scrollWidth - r.clientWidth, left: r.scrollLeft, sends: [...r.querySelectorAll('.qform__send')].map(b => b.textContent ?? '') }; }).catch(() => null);
      if (!seen) continue;
      widest = Math.max(widest, seen.extra); moved = Math.max(moved, seen.left); sends = [...new Set([...sends, ...seen.sends])];
    }
    const file = join(out, `${before ? 'before' : 'after'}-cold-${width}.png`); await page.screenshot({ path: file });
    console.error(`${before ? 'before' : 'after'} cold ${width}: ${JSON.stringify({ widest, moved, sends })}`);
    await check(`cold load at ${width} px: the reader never pans sideways while it loads`, async () => assert.deepEqual({ moved }, { moved: 0 }));
    await check(`cold load at ${width} px: nothing in the reader is wider than its holder while it loads`, async () => assert.ok(widest <= 1, `${widest} px`));
    await context.close();
  }
  await check('no page error', async () => assert.deepEqual(errors, []));
} finally {
  writeFileSync(join(out, `${before ? 'before' : 'after'}-findings.json`), JSON.stringify({ checks, report, errors }, null, 2));
  console.log(JSON.stringify({ checks, errors }, null, 2));
  await browser.close(); await content.close(); await bench.stop();
}
