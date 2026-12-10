import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright-core';
import { PageStore } from '../../server/page-store';

/*
 * Reading kit only. No real Board, jobs, credentials, or native sessions.
 * node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/figure-reading.ts --no-build --no-write
 * Screenshots are local synthetic component checks and a form-only source excerpt.
 */
const benchHome = process.env.CHAT_BENCH_HOME;
if (!benchHome || process.env.HOME !== benchHome || process.env.MASTER_BOARD_NO_JOBS !== '1') {
  throw Error('Run under scripts/chat-bench/run.ts with its temporary HOME and jobs disabled.');
}
const root = resolve(import.meta.dirname, '../..');
const shots = join(root, 'output/playwright/figure4');
mkdirSync(shots, { recursive: true });
const store = new PageStore(join(benchHome, 'reading-pages'));
const source = { provider: 'claude' as const, sessionId: 'synthetic-reading-author', path: null };
const pages = new Map<string, string>();
for (const name of ['cases', 'components']) {
  const html = readFileSync(join(root, `docs/samples/figure4-${name}.html`), 'utf8');
  const receipt = store.publish({ title: `Reading kit ${name}`, html, project: 'master-board', purpose: 'explain', origin: 'work' }, source);
  pages.set(`/${name}`, store.served(receipt.id, receipt.version));
}
const server = createServer((request, response) => {
  const html = pages.get(request.url ?? '');
  response.writeHead(html ? 200 : 404, { 'Content-Type': 'text/html; charset=utf-8' });
  response.end(html ?? 'Not found');
});
await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
const address = server.address();
if (!address || typeof address === 'string') throw Error('No local test address');
const base = `http://127.0.0.1:${address.port}`;
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
try {
  browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM,
    args: ['--use-mock-keychain', '--password-store=basic'] });
  const page = await browser.newPage();
  const errors: string[] = [], outside: string[] = [];
  page.on('pageerror', (error) => errors.push(String(error)));
  await page.route('**/*', async (route) => {
    if (!route.request().url().startsWith(`${base}/`)) { outside.push(route.request().url()); await route.abort(); }
    else await route.continue();
  });
  for (const theme of ['light', 'dark'] as const) for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 1000 });
    await page.emulateMedia({ colorScheme: theme, reducedMotion: 'no-preference' });
    for (const name of ['cases', 'components']) {
      await page.goto(`${base}/${name}`);
      await page.locator('.code-block').first().waitFor();
      await page.evaluate(() => document.fonts.ready);
      const layout = await page.evaluate(() => {
        const body = getComputedStyle(document.body), main = document.querySelector('main')!;
        return {
          font: parseFloat(body.fontSize), width: main.getBoundingClientRect().width,
          overflow: document.documentElement.scrollWidth - window.innerWidth,
          small: [...main.querySelectorAll('*')].filter((node) => node.textContent?.trim() && getComputedStyle(node).display !== 'none' && parseFloat(getComputedStyle(node).fontSize) < 14).map((node) => node.tagName),
          background: body.backgroundColor, ink: body.color,
          rows: [...main.querySelectorAll('.cases > .case')].map((node) => { const b = node.getBoundingClientRect(); return { x: b.x, y: b.y, width: b.width }; }),
        };
      });
      assert.equal(layout.font, 17);
      assert.ok(layout.width <= 680);
      assert.ok(layout.overflow <= 1, `no page-wide scrolling: ${name}, ${theme}, ${width}`);
      assert.deepEqual(layout.small, []);
      assert.ok(layout.rows.every((row, i, rows) => !i || (row.y > rows[i - 1].y && row.x === rows[i - 1].x)), 'cases stack vertically');
      assert.equal(layout.background, theme === 'dark' ? 'rgb(27, 27, 26)' : 'rgb(255, 255, 255)');
      if (name === 'cases') {
        assert.deepEqual(await page.locator('.rank-verdict').evaluateAll((nodes) => nodes.map((node) => (node as HTMLElement).dataset.verdict)), ['pass', 'fail', 'fail', 'pass']);
        assert.equal(await page.locator('.ranked > li > .rank-rule').evaluateAll((nodes) => nodes.map((node) => [...node.parentElement!.parentElement!.children].indexOf(node.parentElement!) + 1).join(',')), '1,3');
        assert.equal(await page.locator('details').count(), 0, 'source has no scores to disclose');
      } else {
        assert.deepEqual(await page.locator('.code-lang').allTextContents(), ['Python', 'JSON', 'TypeScript', 'Shell', 'Diff', 'Text', 'Python', 'Python', 'Python', 'Python', 'Python', 'Python']);
        assert.equal(await page.locator('#python-code .code-line').count(), 6, 'blank lines remain');
        assert.equal(await page.locator('#python-code .code-text').allTextContents().then((lines) => lines.join('\n')), 'tools = search_tools("sample")\nprint(tools[0])\n\n# Notes stay outside the code.\nif tools:\n    print("ready")');
        const notesUnder = await page.locator('#python-code').evaluate((node) => node.parentElement!.classList.contains('notes-under'));
        assert.equal(notesUnder, width === 390);
        const positions = await page.locator('#python-code .code-line').first().evaluate((node) => {
          const code = node.querySelector('.code-text')!.getBoundingClientRect(), note = node.querySelector('.code-note')!.getBoundingClientRect();
          return { codeTop: code.top, codeBottom: code.bottom, codeRight: code.right, noteTop: note.top, noteLeft: note.left };
        });
        if (width === 390) assert.ok(positions.noteTop >= positions.codeBottom);
        else assert.ok(positions.noteLeft > positions.codeRight && Math.abs(positions.noteTop - positions.codeTop) < 3);
        assert.ok(await page.locator('#typescript-code').evaluate((node) => node.scrollWidth > node.clientWidth), 'long code scrolls locally');
        assert.equal(await page.locator('.ranked details[open]').count(), 0);
        const detail = page.locator('#top-three details').first();
        await detail.locator('summary').click();
        assert.equal(await detail.getAttribute('open'), '');
        assert.match(await detail.innerText(), /Matched terms: sample\. Score: 3\.1/);
        await page.screenshot({ path: join(shots, `disclosure-${theme}-${width}.png`), fullPage: true });
        await detail.locator('summary').press('Enter');
        assert.equal(await detail.getAttribute('open'), null);
        const rule = page.locator('#top-three > li:nth-child(3) > .rank-rule');
        assert.equal(await rule.innerText(), 'Must be in the top 3');
        await page.locator('#sample-figure').scrollIntoViewIfNeeded();
        assert.equal(await page.locator('#sample-figure .fig-play').innerText(), 'Play', 'no autoplay on visibility');
        assert.ok(await page.locator('#sample-figure svg text').evaluateAll((nodes) => nodes.every((node) => {
          const svg = node.closest('svg')!; return parseFloat(getComputedStyle(node).fontSize) * svg.getBoundingClientRect().width / svg.viewBox.baseVal.width >= 14;
        })), 'SVG labels remain at least 14 px');
        await page.locator('#sample-figure .fig-play').click();
        await page.waitForFunction(() => document.querySelector('#sample-figure input')?.getAttribute('aria-valuetext') === '2.0 s');
        await page.screenshot({ path: join(shots, `figure-${theme}-${width}.png`), fullPage: true });
      }
      await page.screenshot({ path: join(shots, `${name}-${theme}-${width}.png`), fullPage: true });
      console.error(`pass: ${name}, ${theme}, ${width}px`);
    }
  }
  // A resize changes only note placement. It must not cause a ResizeObserver loop.
  await page.goto(`${base}/components`);
  for (const width of [1440, 390, 900, 390]) {
    await page.setViewportSize({ width, height: 1000 });
    await page.waitForFunction((under) => document.querySelector('#python-code')!.parentElement!.classList.contains('notes-under') === under, width === 390);
  }
  // Dynamic content and short result lists use the same components, once.
  const extra = await page.evaluate(() => {
    const fig = (window as unknown as { Fig: { code: (pre: Element) => unknown; ranked: (list: Element) => unknown } }).Fig;
    const pre = document.createElement('pre'); pre.className = 'code'; pre.dataset.lang = 'text'; pre.textContent = '<script>safe</script>\nnext'; document.querySelector('main')!.append(pre);
    fig.code(pre); fig.code(pre);
    const list = document.createElement('ol'); list.className = 'ranked'; list.dataset.pass = '3'; list.innerHTML = '<li data-tool="sample_tool" data-expected><code>sample_tool</code></li>'; pre.parentElement!.after(list);
    fig.ranked(list); fig.ranked(list);
    return { blocks: pre.parentElement!.querySelectorAll('.code-lang').length, lines: pre.querySelectorAll('.code-line').length, scripts: pre.querySelectorAll('script').length, placeholders: list.querySelectorAll('.rank-placeholder').length, ruleRank: [...list.children].indexOf(list.querySelector('.rank-rule')!.parentElement!) + 1 };
  });
  assert.deepEqual(extra, { blocks: 1, lines: 2, scripts: 0, placeholders: 2, ruleRank: 3 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.reload();
  await page.locator('#sample-figure .fig-play').waitFor();
  await page.evaluate(() => (window as unknown as { __figs: { seek: (t: number) => void }[] }).__figs[0].seek(0));
  await page.locator('#sample-figure .fig-play').click();
  assert.equal(await page.locator('#sample-figure input').getAttribute('aria-valuetext'), '2.0 s');
  assert.deepEqual(outside, [], 'the kit makes no outside request');
  assert.deepEqual(errors, [], 'no page errors or ResizeObserver loops');
  console.error('pass: dynamic components, exact rule positions, resizing, keyboard disclosures, reduced motion, and no external requests');
} finally {
  await browser?.close();
  await new Promise<void>((done) => server.close(() => done()));
}
