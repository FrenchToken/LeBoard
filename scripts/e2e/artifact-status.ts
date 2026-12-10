import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, type Page } from 'playwright-core';
import { ArtifactStatusSource, type StatusReader } from '../../server/artifact-status';
import { startArtifactContent } from '../../server/artifact-content';

// Synthetic data, fake GitHub reader, temporary HOME, no credentials or native jobs.
// node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/artifact-status.ts --no-write --shots <directory>
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_DATA_DIR !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Run through scripts/chat-bench/run.ts.');
const shotArg = process.argv.indexOf('--shots');
const shots = shotArg >= 0 ? resolve(process.argv[shotArg + 1] && !process.argv[shotArg + 1].startsWith('--') ? process.argv[shotArg + 1] : 'output/playwright/artifact-status') : null;
if (shots) mkdirSync(shots, { recursive: true });
const { Bench } = await import('../chat-bench/server');
const bench = new Bench();
await bench.start(process.env.CHAT_BENCH_DIST!);
const worker = bench.chat('artifact-status-author', 'Synthetic author', 1);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
const content = await startArtifactContent(bench.service.artifacts, bench.service.pages);
const sha = 'a'.repeat(40), head = 'b'.repeat(40);
let merged = false, changed = false, offline = false;
let notices = 0;
const reader: StatusReader = {
  links: async targets => {
    if (offline) throw Error('Synthetic offline');
    return targets.map(target => ({ ref: target.ref, kind: target.number === 1 ? 'ticket' : 'pr',
      title: target.number === 1 ? 'Save a row' : 'Keep saved rows', url: target.url,
      state: target.number === 1 || !merged ? 'open' : 'merged',
      mergeCommit: target.number !== 1 && merged ? sha : null, mergedAt: target.number !== 1 && merged ? '2026-11-05T22:00:00Z' : null,
      checkedAt: null, error: null }));
  },
  code: async check => {
    if (offline) throw Error('Synthetic offline');
    return { ...check, head: changed ? head : sha, state: changed ? 'changed' : 'same', changed: changed ? ['server/synthetic.ts'] : [], checkedAt: null, error: null };
  },
};
const source = new ArtifactStatusSource(bench.service.artifactStatusStore, reader, () => bench.service.statusTargets(), undefined, async () => { notices++; return true; });
Object.defineProperty(bench.service, 'artifactStatus', { value: source });
const status = {
  tickets: ['sample/engine#1'], prs: ['sample/engine#2'],
  features: [{ id: 'saved-row', title: 'Saved rows', anchor: 'saved-row', pr: 'sample/engine#2' }, { id: 'export', title: 'Export rows', anchor: 'export', state: 'owed' as const }],
  code: [{ repository: 'sample/engine', sha, branch: 'main', paths: ['server/synthetic.ts:12'] }],
};
const html = '<!doctype html><html><head><title>Synthetic status</title><style>body{font:16px system-ui;margin:28px}#saved-row{margin-top:700px}#export{margin-top:300px}</style></head><body><h1>Synthetic status page</h1><h2 id="saved-row">Saved rows</h2><p>A saved row survives a restart.</p><h2 id="export">Export rows</h2><p>The export is still owed.</p></body></html>';
const receipt = bench.service.pages.publish({ title: 'Synthetic status page', html, project: 'master-board', purpose: 'explain', origin: 'work', status }, { provider: 'claude', sessionId: worker.nativeId, path: null });
const plain = bench.service.pages.publish({ title: 'Synthetic plain page', html: '<!doctype html><html><body><h1>Synthetic plain page</h1><p>No status.</p></body></html>', project: 'master-board', purpose: 'explain', origin: 'work' }, { provider: 'claude', sessionId: worker.nativeId, path: null });
const key = `page:${receipt.id}`;
const bundle = join(home, 'status-document'); mkdirSync(bundle);
writeFileSync(join(bundle, 'document.json'), JSON.stringify({ schema: 'master-board.document/1', lang: 'en', blocks: [
  { id: 'saved-row', type: 'heading', level: 2, text: 'Saved rows' }, { id: 'explanation', type: 'text', markdown: 'A saved row survives a restart.' },
  { id: 'export', type: 'text', markdown: 'The export is still owed.' },
] }));
writeFileSync(join(bundle, 'index.html'), html);
const doc = bench.service.artifacts.register({ schema: 'master-board.artifact/1', id: 'synthetic-status-document', title: 'Synthetic status document', kind: 'explanation', summary: 'Synthetic explanation.',
  entry: 'index.html', document: 'document.json', creator: { provider: 'claude', nativeId: worker.nativeId }, links: [], conceptIds: [], questions: [],
  status: { ...status, features: status.features.map(feature => ({ ...feature, anchor: `b-${feature.id}` })) } }, bundle).artifact;
const card = bench.service.attention.ask({ sessionId: worker.id, parent: worker.nativeId, toolUseId: randomUUID(), attribution: 'confirmed-transcript' },
  { requestId: randomUUID(), question: 'Read the synthetic page.', context: `Page: http://127.0.0.1:47831/artifacts/${receipt.id}` } as never);

let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
try {
  browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM, args: ['--use-mock-keychain', '--password-store=basic'] });
  const page = await browser.newPage({ viewport: { width: 1440, height: 950 } });
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  const open = async (path: string) => { await page.goto(`${bench.base}${path}`); await page.locator('.artifact-status').waitFor(); };
  // A page with nothing linked and nothing declared shows no status box.
  await page.goto(`${bench.base}/artifacts/${plain.id}`); await page.frameLocator('iframe.pages-frame').locator('h1').waitFor(); await page.waitForTimeout(800);
  assert.equal(await page.locator('.artifact-status').count(), 0, 'no empty status box');
  const block = () => page.locator('.artifact-status');
  await open(`/artifacts/${receipt.id}`);
  await block().getByText('Not merged', { exact: true }).waitFor();
  assert.equal(await block().getByText('Live', { exact: true }).count(), 0);
  await layouts(page, 'page-open');
  await block().getByRole('button', { name: 'Saved rows', exact: true }).click();
  await page.waitForFunction(() => {
    const frame = document.querySelector('iframe.pages-frame');
    return frame && frame.getBoundingClientRect().top < 0;
  });

  merged = true; changed = true;
  await source.refresh([key]);
  await block().getByRole('button', { name: 'Refresh status' }).click();
  await block().getByText('Merged', { exact: true }).waitFor();
  await block().locator('.artifact-status__new').waitFor();
  assert.match(await block().textContent() ?? '', /Code changed since this page was checked/);
  assert.equal(bench.service.pages.get(receipt.id).versionCount, 1, 'merge updates without republishing');
  assert.equal(notices, 1);
  await layouts(page, 'page-merged');
  // A block is acknowledged only after it is visible. Poll the version actually shown.
  await block().scrollIntoViewIfNeeded();
  const version = bench.service.artifactStatusStore.read(key).version;
  await page.waitForFunction(async ({ base, key, version }) => {
    const state = await (await fetch(`${base}/api/catalogue/status?key=${encodeURIComponent(key)}`)).json();
    return state.seenVersion === version;
  }, { base: bench.base, key, version });
  await open(`/artifacts/${receipt.id}`);
  await block().getByText('Merged', { exact: true }).waitFor();
  assert.equal(await block().locator('.artifact-status__new').count(), 0, 'change is new once');

  offline = true; await source.refresh([key]);
  await block().getByRole('button', { name: 'Refresh status' }).click();
  await block().getByText('GitHub could not be read. Last confirmed values stay visible.', { exact: true }).waitFor();
  assert.equal(await block().getByText('Merged', { exact: true }).count(), 1);
  await layouts(page, 'page-offline'); offline = false;

  await open(`/bibliotheque/${doc.id}`);
  await block().getByText('Merged', { exact: true }).waitFor();
  await block().getByRole('button', { name: 'Saved rows', exact: true }).click();
  // The feature anchor b-saved-row names a heading block; headings carry the section id s-saved-row.
  await page.waitForFunction(() => document.activeElement?.getAttribute('data-section') === 'saved-row');
  await layouts(page, 'native');
  await open(`/bibliotheque/${doc.id}?view=original`);
  await block().getByText('Merged', { exact: true }).waitFor();
  await layouts(page, 'original');
  // The previous layouts end at 390 px, where the Inbox page pane is a closed sheet: open the card at 1440 first.
  await page.setViewportSize({ width: 1440, height: 950 });
  await open(`/inbox/${encodeURIComponent(card.id)}`);
  // #425: in the card's page pane the status is one folded line under the pane's title, above the page; it opens in place.
  const line = block().locator(':scope > summary');
  await line.getByText('PR #2 Merged', { exact: true }).waitFor();
  assert.match(await line.innerText(), /Code changed since this page was checked/);
  const lineBox = (await line.boundingBox())!, frameBox = (await page.locator('.inbox-page-pane .pages-frame').boundingBox())!;
  assert.ok(lineBox.height <= 44, `the status is one line (${lineBox.height} px)`);
  assert.ok(lineBox.y + lineBox.height <= frameBox.y + 1, 'the page stays right under the line');
  await line.click();
  await block().getByText('Merged', { exact: true }).waitFor();
  await layouts(page, 'inbox', async width => {
    // Below 1100 px the page pane is a sheet behind « See the page »; the line opens there the same way.
    // A resize remounts the pane: wait for its status before reading it (it shows once the status is known).
    if (width < 1100 && !await page.locator('.inbox-page-pane.is-open').count()) await page.getByRole('button', { name: 'See the page' }).click();
    await block().waitFor();
    if (await block().evaluate(element => !(element as HTMLDetailsElement).open)) await line.click();
  });

  assert.deepEqual(errors, []);
  console.error('pass: artifact status, merge, seen marker, stale code, offline cache, anchors and reader layouts.');
} finally { await browser?.close(); source.stop(); await content.close(); await bench.stop(); }

async function layouts(page: Page, screen: string, prepare?: (width: number) => Promise<void>) {
  for (const theme of ['light', 'dark']) {
    await page.evaluate(value => { localStorage.setItem('master-board.theme', value); document.documentElement.dataset.theme = value; }, theme);
    // 1440/390 are the worker matrix; 1280 also covers the issue's acceptance width.
    for (const width of [1440, 1280, 390]) {
      await page.setViewportSize({ width, height: 950 });
      await prepare?.(width);
      const block = page.locator('.artifact-status'); await block.scrollIntoViewIfNeeded();
      const layout = await block.evaluate(element => {
        const rect = element.getBoundingClientRect();
        const fonts = [...element.querySelectorAll('*')].filter(node => node.textContent?.trim()).map(node => Number.parseFloat(getComputedStyle(node).fontSize));
        return { left: rect.left, right: rect.right, viewport: innerWidth, width: element.clientWidth, content: element.scrollWidth, minFont: Math.min(...fonts) };
      });
      assert.ok(layout.left >= 0 && layout.right <= layout.viewport + 1, `${screen} fits ${theme} ${width}`);
      assert.ok(layout.content <= layout.width + 1, `${screen} does not overflow`);
      assert.ok(layout.minFont >= 13, `${screen} text is at least 13 px`);
      if (shots) await page.screenshot({ path: join(shots, `${screen}-${theme}-${width}.png`) });
    }
  }
}
