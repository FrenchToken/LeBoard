import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { join, resolve } from 'node:path';
import { chromium, type Page } from 'playwright-core';
import { startArtifactContent } from '../../server/artifact-content';
import { Bench } from '../chat-bench/server';

/*
 * #314: a native Board document written through the MCP path (board_document), one section updated, the Library row,
 * and the reader at 1440, 900 and 390 px, light and dark. Synthetic data only, on the guarded bench:
 *   node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/native-documents.ts --no-write
 * `--baseline` (run on main) registers the same document with the register path and only takes the before captures.
 */
const home = process.env.CHAT_BENCH_HOME;
if (!home || home !== process.env.HOME || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Use the guarded chat-bench launcher.');
const baseline = process.argv.includes('--baseline');
const out = resolve('.local/e2e/native-documents', baseline ? 'before' : 'after');
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

const figure = `<!doctype html><html><head><meta name="viewport" content="width=device-width"><style>
body{margin:0;padding:12px 14px;font:15px/1.5 system-ui;color:#1d1b18;background:#fbfaf7}label{display:flex;gap:10px;align-items:center}output{font-weight:600}
</style></head><body><label>Cache size <input id="size" type="range" min="1" max="10" value="4"></label><p>Hit rate: <output id="rate">64 %</output></p>
<script>const size=document.getElementById('size'),rate=document.getElementById('rate');const draw=()=>{rate.textContent=Math.round(100*(1-Math.exp(-size.value/4)))+' %';};
size.oninput=draw;draw();document.body.dataset.ran='1';const send=()=>parent.postMessage({protocol:'master-board.figure/1',type:'size',token:new URLSearchParams(location.search).get('boardFigureToken'),height:document.documentElement.scrollHeight},'*');send();</script></body></html>`;
const para = (topic: string, n: number) => Array.from({ length: n }, (_, i) => `${topic} note ${i + 1}. A cache keeps a copy of a value near the reader, so the next read is short. The copy can be old; the rule for each copy says how old it may be.`).join('\n\n');
const documentJson = {
  schema: 'master-board.document/1', lang: 'en', lead: 'A synthetic wiki entry: what a cache keeps, and what it costs.',
  blocks: [
    { type: 'heading', id: 'keeps', level: 2, text: '1. What a cache keeps' },
    { type: 'text', id: 'keeps-text', markdown: `A cache is a small store in front of a slow one.\n\n${para('Keep', 3)}` },
    { type: 'heading', id: 'hit-rate', level: 2, text: '2. Hit rate' },
    { type: 'text', id: 'hit-rate-text', markdown: 'The hit rate is the share of reads the cache answers.' },
    { type: 'interactive', id: 'hit-figure', entry: 'figures/hit-rate.html', title: 'Hit rate against cache size', minHeight: 120, maxHeight: 400, fallback: { text: 'The hit rate rises with the cache size, then flattens.' } },
    { type: 'text', id: 'hit-rate-more', markdown: para('Rate', 3) },
    { type: 'heading', id: 'eviction', level: 2, text: '3. Eviction' },
    { type: 'text', id: 'eviction-text', markdown: `When the cache is full, one entry leaves.\n\n${para('Evict', 4)}` },
    { type: 'heading', id: 'staleness', level: 2, text: '4. Staleness' },
    { type: 'text', id: 'staleness-text', markdown: `A copy older than its rule allows is stale. A stale read returns an old value.\n\n${para('Stale', 6)}` },
  ],
};

const bench = new Bench();
await bench.start(process.env.CHAT_BENCH_DIST!);
const author = bench.chat('wiki-author', 'Tutor', 2);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
const content = await startArtifactContent(bench.service.artifacts, bench.service.pages);
const work = join(home, 'native-document-source');
mkdirSync(join(work, 'figures'), { recursive: true });
writeFileSync(join(work, 'figures/hit-rate.html'), figure);
let checks = 0;
const check = (ok: unknown, label: string) => { assert.ok(ok, label); checks++; console.error(`pass ${label}`); };

if (baseline) {
  // main has no board_document: the same document through the register path.
  writeFileSync(join(work, 'document.json'), JSON.stringify(documentJson));
  bench.service.artifacts.register({ schema: 'master-board.artifact/1', id: 'wiki-caching', title: 'Wiki · Caching', kind: 'explanation', context: 'study', origin: { kind: 'work' },
    project: 'learning', purpose: 'teach', summary: '', document: 'document.json', creator: { provider: 'claude', nativeId: author.nativeId }, links: [], conceptIds: [], questions: [] }, work);
} else {
  // The real MCP helper, as an agent session runs it.
  bench.service.inputCredential.initialize();
  const helper = spawn(process.execPath, [resolve('scripts/human-input.mjs'), '--config', bench.service.inputCredential.file], {
    env: { ...process.env, CLAUDE_CODE_SESSION_ID: author.nativeId }, stdio: ['pipe', 'pipe', 'inherit'],
  });
  const lines = createInterface({ input: helper.stdout });
  const pending = new Map<number, (value: any) => void>(); let sequence = 0;
  lines.on('line', line => { const message = JSON.parse(line); pending.get(message.id)?.(message.result); pending.delete(message.id); });
  const call = (name: string, input: unknown) => new Promise<any>((done, fail) => {
    const id = ++sequence, timer = setTimeout(() => { pending.delete(id); fail(Error('MCP call timed out')); }, 15_000);
    pending.set(id, result => { clearTimeout(timer); result.isError ? fail(Error(result.content[0].text)) : done(JSON.parse(result.content[0].text)); });
    helper.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: input, _meta: { 'claudecode/toolUseId': `toolu_${id}` } } }) + '\n');
  });
  try {
    const published = await call('board_document', { action: 'publish', title: 'Wiki · Caching', project: 'learning', topics: ['sandbox'], summary: 'What a cache keeps and what it costs.',
      document: documentJson, assets: [{ path: 'figures/hit-rate.html', filePath: join(work, 'figures/hit-rate.html') }] });
    check(published.id === 'wiki-caching' && published.changed, 'MCP publish registers the document');
    const read = await call('board_document', { action: 'get', id: 'wiki-caching' });
    check(read.revision === published.revision && read.sections.length === 4, 'MCP get returns the revision and four sections');
    const updated = await call('board_document', { action: 'section', id: 'wiki-caching', sectionId: 'eviction', expectedRevision: read.revision,
      blocks: [{ type: 'text', id: 'eviction-text', markdown: `When the cache is full, the least recently used entry leaves.\n\n${para('Evict', 4)}` }] });
    check(updated.changed && updated.revision !== read.revision, 'MCP section update makes a new revision');
    const stale = await call('board_document', { action: 'section', id: 'wiki-caching', sectionId: 'eviction', expectedRevision: read.revision, blocks: [{ type: 'text', id: 'eviction-text', markdown: 'Late.' }] }).then(() => null, (error: Error) => error.message);
    check(stale?.includes('DOCUMENT_STALE'), 'a stale section update is refused');
    const blocks = bench.service.artifacts.detail('wiki-caching').document!.blocks;
    check((blocks[7] as { markdown: string }).markdown.includes('least recently used') && (blocks[1] as { markdown: string }).markdown.startsWith('A cache is a small store'), 'only that section changed');
  } finally { helper.kill(); }
  // An imported document (register CLI path) keeps its kind label in the Library: only board_document rows say "Native document".
  const imported = join(home, 'imported-course');
  mkdirSync(join(imported, 'figures'), { recursive: true });
  writeFileSync(join(imported, 'figures/hit-rate.html'), figure);
  writeFileSync(join(imported, 'document.json'), JSON.stringify({ ...documentJson, lead: 'An imported synthetic course.' }));
  bench.service.artifacts.register({ schema: 'master-board.artifact/1', id: 'imported-course', title: 'Imported course', kind: 'explanation', context: 'study', origin: { kind: 'work' },
    project: 'learning', purpose: 'teach', summary: '', document: 'document.json', creator: null, links: [], conceptIds: [], questions: [] }, imported);
}

const browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM, args: ['--use-mock-keychain', '--password-store=basic'] });
// A string, not a function: the bundler's helper names do not exist in the page.
const METRICS = `(() => {
  const view = document.querySelector('.alibrary__reader') || document.querySelector('.ndoc-view'), frame = view.getBoundingClientRect();
  const visible = (node) => { const b = node.getBoundingClientRect(); return b.width > 0 && b.height > 0 && b.bottom > frame.top && b.top < frame.bottom; };
  const small = [...view.querySelectorAll('*')].filter(node => [...node.childNodes].some(child => child.nodeType === 3 && child.textContent.trim())
    && visible(node) && getComputedStyle(node).display !== 'none' && parseFloat(getComputedStyle(node).fontSize) < 14).map(node => \`\${node.tagName}.\${node.className}:\${parseFloat(getComputedStyle(node).fontSize)}\`);
  const side = document.querySelector('.ndoc__side, .ndoc-cbar'), title = document.querySelector('.ndoc__title').getBoundingClientRect();
  const first = document.querySelector('.ndoc__article > *').getBoundingClientRect();
  return { windowY: window.scrollY, scrollTop: view.scrollTop, viewTop: frame.top, small, sideTop: side ? side.getBoundingClientRect().top : null,
    titles: view.querySelectorAll('h1').length, searchFont: getComputedStyle(document.querySelector('.ndoc-search__box input') || document.body).fontSize, current: document.querySelector('.ntoc__link.is-current')?.textContent ?? document.querySelector('.ndoc-cbar__here')?.textContent ?? null,
    titleX: Math.round(title.left), textX: Math.round(first.left), width: Math.round(frame.width), overflow: view.scrollWidth - view.clientWidth };
})()`;
const metrics = async (page: Page) => page.evaluate(METRICS) as Promise<any>;
try {
  for (const width of [1440, 900, 390]) for (const theme of ['light', 'dark'] as const) {
    bench.resetDisplay({ 'master-board.theme': theme, 'master-board:library:display': JSON.stringify({ v: 3, mode: 'table' }) });
    const context = await browser.newContext({ viewport: { width, height: 900 }, colorScheme: theme });
    await context.addInitScript(value => { try { localStorage.setItem('master-board.theme', value); } catch { /* sandbox */ } }, theme);
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
    const tag = `${width}-${theme}`;
    await page.goto(`${bench.base}/bibliotheque`);
    const row = page.locator('[data-key="artifact:wiki-caching"]');
    await row.waitFor();
    await page.screenshot({ path: join(out, `library-${tag}.png`) });
    // The bench names the synthetic author by its app (no Tutor role runs here): the row says who and when.
    const agent = (await row.innerText()).match(/Native document · ([^·\n]+) · /)?.[1]?.trim();
    if (!baseline) check(agent, `${tag}: Library row reads Native document · ${agent} · date`);
    if (!baseline) {
      const importedRow = await page.locator('[data-key="artifact:imported-course"] .library-table__tags, [data-key="artifact:imported-course"] .library-table__mobile').first().innerText();
      // The bench configures no "Learning" project, so main labels this row "Course" here; the real Board adds " · Learning".
      check(/^Course( · |$)/.test(importedRow.split('\n')[0]) && !importedRow.includes('Native document'), `${tag}: an imported course keeps "${importedRow.split('\n')[0]}"`);
    }
    await page.goto(`${bench.base}/bibliotheque/wiki-caching`);
    await page.locator('.ndoc__title').waitFor();
    // The figure's frame mounts within 600 px of the view: at 900 px it can sit just below that, so wait for the figure itself.
    await page.locator('.nfigure').waitFor();
    await page.waitForTimeout(600);
    await page.screenshot({ path: join(out, `reader-top-${tag}.png`) });
    let m = await metrics(page);
    console.error(`${tag}: reader width ${m.width}, title x ${m.titleX}, text x ${m.textX}, search font ${m.searchFont}`);
    // Scroll the pane to section 4: the Contents stay in view and follow.
    await page.locator('#s-staleness').evaluate(node => { const view = node.closest('.alibrary__reader')!; view.scrollTop += node.getBoundingClientRect().top - view.getBoundingClientRect().top - 40; });
    await page.waitForTimeout(400);
    await page.screenshot({ path: join(out, `reader-scrolled-${tag}.png`) });
    if (baseline) { await context.close(); continue; }
    m = await metrics(page);
    check(m.titles === 1, `${tag}: one title`);
    check(m.windowY === 0 && m.overflow <= 1, `${tag}: one scroll, no window scroll, no sideways scroll`);
    check(m.small.length === 0, `${tag}: no text under 14 px (${m.small.slice(0, 4).join(', ')})`);
    check(m.titleX === m.textX, `${tag}: the title and the text share one left edge`);
    check(m.sideTop !== null && m.scrollTop > 500 && m.sideTop >= m.viewTop - 1 && m.sideTop <= m.viewTop + 24, `${tag}: Contents stay at the top after scrolling (${m.sideTop} vs ${m.viewTop})`);
    check(m.current?.includes('4. Staleness'), `${tag}: Contents follow the section read (${m.current})`);
    // The Library keeps its list beside the reading: below 720 px of pane (390, and 900 with the list open), the bar replaces the column.
    const phone = m.width < 720;
    check(await page.locator(phone ? '.ndoc-cbar' : '.ndoc__side').count() === 1 && await page.locator(phone ? '.ndoc__side' : '.ndoc-cbar').count() === 0, `${tag}: ${phone ? 'phone bar' : 'left Contents column'}`);
    // The figure runs alone in its frame.
    await page.locator('#b-hit-figure').scrollIntoViewIfNeeded();
    await page.locator('.nfigure__frame').waitFor();
    await page.waitForTimeout(500);
    const frame = page.frames().find(item => item.url().includes('hit-rate.html'));
    check(frame && await frame.evaluate(() => document.body.dataset.ran === '1') && await page.locator('.nfigure__frame').getAttribute('sandbox') === 'allow-scripts', `${tag}: interactive figure runs isolated`);
    // Search: highlight, then Enter jumps inside the pane.
    if (phone) await page.locator('.ndoc-cbar__line').click();
    const search = page.getByRole('searchbox', { name: 'Search this document' });
    await search.fill('least recently');
    await page.locator('.ndoc-search__status', { hasText: /match/ }).waitFor();
    const status = await page.locator(".ndoc-search__status").innerText();
    check(status.includes("1 match"), `${tag}: search counts the match (${status})`);
    if (phone) await page.screenshot({ path: join(out, `reader-search-${tag}.png`) });
    await search.press('Enter');
    await page.waitForTimeout(500);
    const hit = await page.evaluate(() => {
      const view = document.querySelector('.alibrary__reader')!.getBoundingClientRect();
      const node = [...document.querySelectorAll('.ndoc__article p')].find(item => item.textContent!.includes('least recently'))!.getBoundingClientRect();
      return { inView: node.top >= view.top && node.bottom <= view.bottom, windowY: window.scrollY };
    });
    check(hit.inView && hit.windowY === 0, `${tag}: Enter jumps to the match inside the pane`);
    if (!phone) await page.screenshot({ path: join(out, `reader-search-${tag}.png`) });
    else check(await page.locator('.ndoc-cbar__panel').count() === 0, `${tag}: the bar closes on the jump`);
    // Markers: an agent changed every section; the updated one says so with its date.
    const marks = await page.locator('.ndoc-edited__who').allInnerTexts();
    check(marks.length === 4 && marks.every(text => /^Edited by [^·]+ · \d{1,2} \w{3}/.test(text)), `${tag}: each section shows Edited by <agent> · date (${marks[0]})`);
    if (theme === 'light') {
      // #608: the owner writes in section 1 directly: no Edit button, the text saves by itself.
      const before = await page.evaluate(() => window.scrollY);
      check(await page.locator('.ndoc__article').getByRole('button', { name: /^Edit\b/ }).count() === 0, `${tag}: no Edit button in the document`);
      const paragraph = page.locator('#b-keeps-text .md-p').first();
      await paragraph.waitFor();
      await paragraph.evaluate(node => { const range = document.createRange(); range.selectNodeContents(node); range.collapse(false); const selection = getSelection()!; selection.removeAllRanges(); selection.addRange(range); (node.closest('[contenteditable]') as HTMLElement).focus({ preventScroll: true }); });
      await page.screenshot({ path: join(out, `reader-edit-${tag}.png`) });
      const [saved] = await Promise.all([page.waitForResponse(response => response.url().includes('/api/artifacts/wiki-caching/text'), { timeout: 10_000 }), page.keyboard.type(` Owner note ${width}.`)]);
      check(saved.status() === 200, `${tag}: owner text saves by itself`);
      await page.getByText(`Owner note ${width}.`).waitFor();
      const after = await page.evaluate(`(() => { const view = document.querySelector('.alibrary__reader').getBoundingClientRect(), h = document.getElementById('s-keeps').getBoundingClientRect(); return { y: window.scrollY, inView: h.top >= view.top - 60 && h.top < view.bottom }; })()`) as { y: number; inView: boolean };
      check(before === 0 && after.y === 0 && after.inView, `${tag}: typing keeps the section in place, no window scroll`);
      await page.screenshot({ path: join(out, `reader-edited-${tag}.png`) });
    }
    check(errors.length === 0, `${tag}: no client errors (${errors.join(' | ')})`);
    await context.close();
  }
  if (!baseline) {
    // A stale owner save is refused (from the Board page: the route is browser-only).
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.goto(`${bench.base}/bibliotheque`);
    const stale = await page.evaluate(`fetch('/api/artifacts/wiki-caching/text', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Master-Board-Action': 'local' },
      body: JSON.stringify({ blocks: [{ type: 'text', id: 'x', markdown: 'Late.' }], expectedRevision: '${'f'.repeat(64)}' }) }).then(async r => ({ status: r.status, body: await r.json() }))`) as { status: number; body: { code: string } };
    check(stale.status === 409 && stale.body.code === 'DOCUMENT_STALE', 'a stale owner save is refused');
    await context.close();
  }
  console.error(`native-documents: ${checks} checks passed${baseline ? ' (baseline captures only)' : ''}. Captures in ${out}`);
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  await browser.close();
  await content.close?.();
  process.exit(process.exitCode ?? 0);
}
