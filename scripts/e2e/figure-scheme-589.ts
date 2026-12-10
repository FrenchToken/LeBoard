import assert from 'node:assert/strict';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, type Page } from 'playwright-core';
import { DARK_FIGURE_PAPER, DEFAULT_CANVAS_TOKENS } from '../../shared/board-canvas';
import { startArtifactContent } from '../../server/artifact-content';
import { Bench } from '../chat-bench/server';

/*
 * #589: a framed figure that asks for a transparent background must show the page paper, whatever the Mac's own theme.
 * Four settings: Mac and Board each light or dark. Synthetic data only, on the guarded bench:
 *   node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/figure-scheme-589.ts --no-write
 * Asserts the native-document figure and the HTML page frame. The artifact frame and the change fold paint white on
 * purpose: they are measured and printed, not asserted.
 */
const home = process.env.CHAT_BENCH_HOME;
if (!home || home !== process.env.HOME || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Use the guarded chat-bench launcher.');
const out = resolve('.local/e2e/figure-scheme-589');
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

const transparent = (extra: string) => `<!doctype html><html><head><meta name="viewport" content="width=device-width"><style>
html,body{background:transparent}body{margin:0;padding:12px 14px;font:15px/1.5 system-ui;color:#1d1b18}</style></head><body><p>Synthetic figure, transparent background.</p>${extra}
<script>document.body.dataset.ran='1';parent.postMessage({protocol:'master-board.figure/1',type:'size',token:new URLSearchParams(location.search).get('boardFigureToken'),height:document.documentElement.scrollHeight},'*');</script></body></html>`;
const figure = transparent('');
const documentJson = {
  schema: 'master-board.document/1', lang: 'en', lead: 'A synthetic entry with one transparent figure.',
  blocks: [
    { type: 'heading', id: 'before', level: 2, text: '1. Before the figure' },
    { type: 'text', id: 'before-text', markdown: 'Text above the figure. The figure sits on the page paper.' },
    { type: 'interactive', id: 'scheme-figure', entry: 'figures/transparent.html', title: 'Transparent figure', minHeight: 160, maxHeight: 400, fallback: { text: 'A transparent figure.' } },
    { type: 'text', id: 'after-text', markdown: 'Text below the figure.' },
  ],
};

const bench = new Bench();
await bench.start(process.env.CHAT_BENCH_DIST!);
const author = bench.chat('figure-author', 'Tutor', 2);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
const content = await startArtifactContent(bench.service.artifacts, bench.service.pages);
const maker = { provider: 'claude' as const, sessionId: author.nativeId, path: null };
const work = join(home, 'figure-scheme-source');
mkdirSync(join(work, 'figures'), { recursive: true });
mkdirSync(join(work, 'bundle'), { recursive: true });
writeFileSync(join(work, 'figures/transparent.html'), figure);
writeFileSync(join(work, 'bundle/index.html'), transparent(''));
const doc = (bench.service.nativeDocuments.handle({ action: 'publish', id: 'figure-scheme', title: 'Figure scheme', project: 'master-board', document: documentJson,
  assets: [{ path: 'figures/transparent.html', text: figure }] }, maker) as { id: string }).id;
const pageId = bench.service.pages.publish({ id: 'scheme-page', title: 'Scheme page', project: 'master-board', purpose: 'explain', origin: 'work', html: transparent('') }, maker).id;
const artifact = bench.service.artifacts.register({ schema: 'master-board.artifact/1', id: 'scheme-artifact', title: 'Scheme artifact', kind: 'explanation', summary: 'Synthetic.',
  entry: 'index.html', creator: { provider: 'claude', nativeId: author.nativeId }, links: [], conceptIds: [], questions: [] }, join(work, 'bundle')).artifact.id;

const hex = (rgb: number[]) => '#' + rgb.slice(0, 3).map(value => value.toString(16).padStart(2, '0')).join('');
/** The pixel at the middle of `selector`, and the paper it should show: the first opaque background above it. Read from a screenshot. */
async function measure(page: Page, selector: string, tag: string) {
  const target = page.locator(selector).first();
  await target.scrollIntoViewIfNeeded();
  await page.waitForTimeout(700);
  const spot = await target.evaluate(node => {
    const box = node.getBoundingClientRect();
    let paper = '', at: Element | null = node.parentElement;
    for (; at; at = at.parentElement) { paper = getComputedStyle(at).backgroundColor; if (!/rgba\(0, 0, 0, 0\)|transparent/.test(paper)) break; }
    return { x: box.left + box.width / 2, y: box.top + box.height / 2, paper };
  });
  const png = await page.screenshot({ path: join(out, `${tag}.png`) });
  const pixel = await page.evaluate(async ({ b64, x, y, paper }) => {
    const img = new Image(); img.src = 'data:image/png;base64,' + b64; await img.decode();
    const canvas = document.createElement('canvas'); canvas.width = img.width; canvas.height = img.height;
    const g = canvas.getContext('2d')!; g.drawImage(img, 0, 0);
    const swatch = document.createElement('canvas').getContext('2d')!; swatch.fillStyle = paper; swatch.fillRect(0, 0, 1, 1);
    return { frame: [...g.getImageData(Math.round(x), Math.round(y), 1, 1).data], paper: [...swatch.getImageData(0, 0, 1, 1).data] };
  }, { b64: png.toString('base64'), x: spot.x, y: spot.y, paper: spot.paper });
  return { frame: hex(pixel.frame), paper: hex(pixel.paper) };
}

const browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM, args: ['--use-mock-keychain', '--password-store=basic', '--no-first-run', '--no-default-browser-check'] });
const results: string[] = [];
let failures = 0;
try {
  for (const mac of ['light', 'dark'] as const) for (const board of ['light', 'dark'] as const) {
    bench.resetDisplay({ 'master-board.theme': board });
    const context = await browser.newContext({ viewport: { width: 1200, height: 900 }, colorScheme: mac });
    await context.addInitScript(theme => { try { localStorage.setItem('master-board.locale', 'en'); localStorage.setItem('master-board.theme', theme); localStorage.setItem('master-board:fold:artifacts', 'folded'); } catch { /* frame */ } }, board);
    const page = await context.newPage();
    const tag = `mac-${mac}-board-${board}`;
    const row = async (name: string, route: string, selector: string, assertIt: boolean, before?: () => Promise<void>) => {
      await page.goto(`${bench.base}${route}`);
      await page.locator(before ? '.ndoc-view' : selector).first().waitFor({ timeout: 25000 });
      await page.waitForTimeout(800);
      await before?.();
      await page.locator(selector).first().waitFor({ timeout: 25000 });
      const seen = await measure(page, selector, `${name}-${tag}`);
      const same = seen.frame === seen.paper;
      results.push(`${tag.padEnd(22)} ${name.padEnd(14)} frame ${seen.frame} paper ${seen.paper} ${same ? 'same' : 'DIFFERENT'}${assertIt ? '' : ' (white on purpose, not asserted)'}`);
      if (assertIt && !same) failures += 1;
      if (name === 'nfigure') assert.equal(seen.frame, board === 'dark' ? DARK_FIGURE_PAPER : DEFAULT_CANVAS_TOKENS.light.bg);
    };
    await row('nfigure', `/artifacts/${doc}`, '.nfigure__frame', true);
    await row('pages-frame', `/artifacts/${pageId}`, 'iframe.pages-frame', true);
    await row('aframe', `/artifacts/${artifact}`, 'iframe.aframe__frame', false);
    // The change fold's old figure: the same element and class as PageNotes.tsx, put on a Board page so the Board CSS applies.
    await row('change-fold', `/artifacts/${doc}`, 'iframe.change-fold__figure', false, async () => {
      await page.evaluate(() => {
        const frame = document.createElement('iframe'); frame.className = 'change-fold__figure'; frame.setAttribute('sandbox', '');
        frame.srcdoc = '<!doctype html><style>body{margin:8px;font:14px/1.4 system-ui;color:#222;background:#fff}</style><p>Old figure</p>';
        (document.querySelector('.ndoc-view') ?? document.body).appendChild(frame);
      });
    });
    await context.close();
  }
  console.error(results.join('\n'));
  assert.equal(failures, 0, `a framed figure shows a block that is not the page paper:\n${results.join('\n')}`);
  console.error('figure-scheme-589: the figure and the HTML page frame show the page paper in all four settings.');
} catch (error) {
  console.error(error);
  console.error(results.join('\n'));
  process.exitCode = 1;
} finally {
  await browser.close();
  await content.close?.();
  process.exit(process.exitCode ?? 0);
}
