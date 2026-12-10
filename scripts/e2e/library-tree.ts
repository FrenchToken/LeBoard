import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { chromium, type Page } from 'playwright-core';
import { startArtifactContent } from '../../server/artifact-content';

/*
 * #443 PR B: the Library is a tree on the left (Recent, then projects › kinds › pages, newest first) and the selected page
 * opens on the right without leaving the Library. Synthetic data only, on the bench's temporary home.
 * node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/library-tree.ts --no-write -- --out <dir> [--baseline]
 * `--baseline` captures the same screens on a build without the tree, and asserts nothing.
 */
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_DATA_DIR !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') {
  throw Error('Run library-tree.ts through scripts/chat-bench/run.ts with its temporary home.');
}
const baseline = process.argv.includes('--baseline');
const outAt = process.argv.indexOf('--out');
const out = resolve(outAt >= 0 ? process.argv[outAt + 1] : '.local/e2e/library-tree', baseline ? 'before' : 'after');
mkdirSync(out, { recursive: true });
const { Bench } = await import('../chat-bench/server');
const bench = new Bench();
await bench.start(process.env.CHAT_BENCH_DIST!);
const author = bench.chat('library-tree-author', 'Synthetic author', 2);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
const content = await startArtifactContent(bench.service.artifacts, bench.service.pages);

const page = (title: string) => `<!doctype html><html><body style="font:17px/1.6 system-ui;margin:32px;color:CanvasText;background:Canvas"><h1>${title}</h1>`
  + '<p>A synthetic page for the Library tree. It explains one small thing in plain words, with one example.</p>'
  + '<h2>The example</h2><p>Three records go in; one receipt comes out. Nothing else changes.</p></body></html>';
const source = { provider: 'claude' as const, sessionId: author.nativeId, path: null };
const hour = 3_600_000, now = Date.now();
const store = bench.service.store;
const launch = store.workProjects.create('Launch review', 'Prepare the launch checklist.');
// [id, title, project, purpose, hours ago, extra]
const rows: [string, string, string, string, number, Record<string, unknown>?][] = [
  ['tree-launch-plan', 'How the launch checklist is checked', 'none', 'explain', 1],
  ['tree-launch-choice', 'Which launch day: Tuesday or Thursday', 'none', 'decide', 3],
  ['tree-launch-notes', 'Work notes: launch rehearsal', 'none', 'explain', 30],
  ['tree-atlas-cache', 'Why the cache keeps one copy per user', 'atlas', 'explain', 2],
  ['tree-atlas-queue', 'How the job queue retries a failed run', 'atlas', 'explain', 26],
  ['tree-atlas-store', 'Pick the store for receipts', 'atlas', 'decide', 50],
  ['tree-atlas-course', 'Retries, step by step', 'atlas', 'teach', 74],
  ['tree-atlas-video', 'A synthetic talk on queues', 'atlas', 'explain', 100, { origin: 'external' }],
  ['tree-atlas-old', 'An older cache explanation', 'atlas', 'explain', 200],
  ['tree-atlas-new', 'The cache explanation, rewritten', 'atlas', 'explain', 5],
  ['tree-atlas-week', 'What the retry budget means', 'atlas', 'explain', 240],
  ['tree-loose-idea', 'A loose idea about naming', 'none', 'explain', 6],
  // Published under the Board config project `learning` (no local project): its own folder, never « No project ».
  ['tree-learn-post', 'How a post you read becomes knowledge', 'learning', 'explain', 9],
  // Names the private topic (a synthetic private word, served below): masked in the tree and in the list.
  ['tree-atlas-private', 'Secretplan for the cache', 'atlas', 'explain', 8],
  ['tree-loose-course', 'Naming, a short course', 'none', 'teach', 400],
];
for (const [id, title, project, purpose, ago, extra] of rows) {
  bench.service.pages.publish({ id, title, summary: `${title}, in one line.`, html: page(title), project, purpose, origin: 'work', topics: ['sandbox'], ...(extra ?? {}) } as never,
    source, new Date(now - ago * hour));
}
for (const id of ['tree-launch-plan', 'tree-launch-choice', 'tree-launch-notes']) store.workProjects.addLink(launch.id, { kind: 'page', ref: id }, 'synthetic-writer');
bench.service.catalogueFacts.merge('page:tree-launch-notes', { kind: 'record', source: 'publish' } as never);
// A replaced page stays hidden: only its newer version is in the tree.
bench.service.catalogueFacts.merge('page:tree-atlas-old', { replacedBy: 'page:tree-atlas-new', tier: 'quiet', source: 'publish' } as never);
for (const id of ['tree-atlas-queue', 'tree-atlas-week', 'tree-loose-course']) bench.service.pages.markRead(id, 1);
bench.service.attention.ask({ sessionId: author.id, parent: author.nativeId, toolUseId: 'toolu_library_tree', attribution: 'confirmed-transcript' },
  { requestId: randomUUID(), question: 'A synthetic choice: /artifacts/tree-atlas-store' } as never);

// One raw source, unfiled, so the Sources line and its « Add source » show (the same on both builds).
{
  const text = 'A synthetic post nobody filed yet.\n', sha = createHash('sha256').update(text).digest('hex');
  const dir = join(home, 'Regie', 'learning', 'knowledge', 'sources', 'synthetic-tree-post');
  mkdirSync(join(dir, 'versions'), { recursive: true });
  writeFileSync(join(dir, 'versions', `${sha}.md`), text);
  writeFileSync(join(dir, 'meta.json'), JSON.stringify({ id: 'synthetic-tree-post', key: 'url:synthetic.invalid/tree-post', url: 'https://synthetic.invalid/tree-post', added: '2026-11-07', use: 'study',
    current: sha, versions: [{ sha256: sha, file: `versions/${sha}.md`, added: '2026-11-07T10:00:00+01:00', supersedes: null }], page_artifact: null, kind: 'post', title: 'Synthetic post to file', author: 'Synthetic Blogger', authority: 'blog', published: '2026-11-01' }));
}

const browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM, args: ['--use-mock-keychain', '--password-store=basic'] });
let checks = 0;
const check = (ok: unknown, name: string) => { assert.ok(ok, name); checks++; console.error(`pass ${name}`); };
const treeItems = (p: Page) => p.locator('[role="tree"] [role="treeitem"]');
const item = (p: Page, name: string) => p.locator('[role="tree"] [role="treeitem"]', { hasText: name }).first();
const tooSmall = (p: Page, selector: string) => p.locator(selector).evaluateAll(nodes => nodes.flatMap(node => [node, ...node.querySelectorAll('*')])
  .filter(node => (node as HTMLElement).getClientRects().length && node.childNodes.length && [...node.childNodes].some(child => child.nodeType === 3 && child.textContent!.trim()))
  .filter(node => parseFloat(getComputedStyle(node).fontSize) < 14).map(node => `${node.tagName}.${(node as HTMLElement).className}:${getComputedStyle(node).fontSize}`));
const noSideways = (p: Page) => p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1);

try {
  for (const width of [1440, 900, 390]) for (const theme of ['light', 'dark'] as const) {
    if (width === 390 && theme === 'dark') continue;
    bench.resetDisplay({ 'master-board.theme': theme });
    const context = await browser.newContext({ viewport: { width, height: 900 }, colorScheme: theme });
    await context.addInitScript(theme => { try { localStorage.setItem('master-board.locale', 'en'); localStorage.setItem('master-board.theme', theme); } catch { /* sandboxed frame */ } try { if (!sessionStorage.getItem('mb-hide-seeded')) { localStorage.setItem('mb.showPrivate', '0'); sessionStorage.setItem('mb-hide-seeded', '1'); } } catch { /* none */ } }, theme);
    await context.route('**/api/private-words', route => route.fulfill({ json: { rules: { words: ['Secretplan'], phrases: [], allow: [] }, error: false, path: 'synthetic' } }));
    const p = await context.newPage();
    const errors: string[] = [];
    p.on('pageerror', error => errors.push(error.message));
    const tag = `${width}-${theme}`;
    await p.goto(`${bench.base}/bibliotheque`);
    if (baseline) {
      await p.locator('.alibrary__title').first().waitFor();
      await p.waitForTimeout(400);
      await p.screenshot({ path: join(out, `library-${tag}.png`) });
      await p.locator('.alibrary__title', { hasText: 'How the job queue retries a failed run' }).first().click();
      await p.locator('.alibrary__reader').waitFor();
      await p.waitForTimeout(900);
      await p.screenshot({ path: join(out, `library-open-${tag}.png`) });
      await context.close();
      continue;
    }
    await p.locator('[role="tree"]').waitFor();
    // Recent first, selected; the right pane lists it, newest first. No importance × learning group anywhere.
    const names = await treeItems(p).evaluateAll(nodes => nodes.map(node => (node.querySelector('.ltree__name') as HTMLElement | null)?.innerText ?? ''));
    const counts = await p.locator('[role="treeitem"][data-tree-folder]').evaluateAll(nodes => Object.fromEntries(nodes.filter(node => node.getAttribute('aria-level') === '1')
      .map(node => [node.getAttribute('data-tree-folder'), node.querySelector('.ltree__count')?.textContent])));
    console.error(`COUNTS ${tag} ${JSON.stringify(counts)}`);
    check(counts['project:learning'] === '1' && counts.none === '2', `${tag}: a page published under learning has its folder; No project keeps only its two pages (${JSON.stringify(counts)})`);
    check(names[0] === 'Recent', `${tag}: Recent is the first row (${names.slice(0, 5)})`);
    check(await item(p, 'Recent').getAttribute('aria-selected') === 'true', `${tag}: Recent is selected on load`);
    check(names.indexOf('Launch review') >= 0 && names.indexOf('atlas') >= 0 && names.indexOf('Learning') >= 0 && !names.includes('learning') && names.at(-1) === 'No project', `${tag}: projects, then No project last (${names})`);
    check(await p.locator('[data-matrix-group], [data-library-group]').count() === 0, `${tag}: no importance × learning group and no New group`);
    check(!/\bnew\b/i.test(await p.locator('.ltree').innerText()), `${tag}: the tree shows no « new » count`);
    if (width > 860) {
      const listed = await p.locator('.ltree-folder [data-key] .alibrary__title').allInnerTexts();
      check(listed[0] === 'How the launch checklist is checked' && listed[1] === 'Why the cache keeps one copy per user', `${tag}: Recent lists newest first (${listed.slice(0, 3)})`);
      check(!listed.includes('An older cache explanation'), `${tag}: a replaced page is hidden from Recent`);
      check(await p.locator('.ltree-folder [data-key="page:tree-atlas-store"] .ltree-folder__need').innerText() === 'Needs you', `${tag}: an open card says Needs you`);
      check(await p.getByRole('button', { name: 'Add source', exact: true }).count() === 1, `${tag}: Sources keeps Add source`);
    }
    check((await tooSmall(p, '.ltree, .ltree-folder')).length === 0, `${tag}: no text under 14 px (${await tooSmall(p, '.ltree, .ltree-folder')})`);
    check(await noSideways(p), `${tag}: no sideways scroll`);
    await p.waitForTimeout(300);
    await p.screenshot({ path: join(out, `library-${tag}.png`) });
    if (width <= 860) {
      // One column: Recent opens its list on its own screen, with a way back to the tree (like Notes on a phone).
      await item(p, 'Recent').click();
      await p.locator('.ltree-folder [data-key]').first().waitFor();
      check(!await p.locator('[role="tree"]').isVisible(), `${tag}: Recent opens its list on its own screen`);
      check(await noSideways(p), `${tag}: the list has no sideways scroll`);
      await p.screenshot({ path: join(out, `library-list-${tag}.png`) });
      await p.locator('.ltree-folder__back').click();
      await p.locator('[role="tree"]').waitFor();
    }

    // Expand atlas: kinds in the fixed order, counts quiet; the replaced page is not in the tree.
    await item(p, 'atlas').locator('.ltree__twist').click();
    const kinds = await p.locator('[role="treeitem"][aria-level="2"] .ltree__name').allInnerTexts();
    check(JSON.stringify(kinds) === JSON.stringify(['Decisions', 'Explanations', 'Courses', 'Sources']), `${tag}: atlas kinds in order (${kinds})`);
    check(await item(p, 'atlas').locator('.ltree__count').innerText() === '8', `${tag}: atlas counts its eight pages, not the replaced one`);
    await item(p, 'Explanations').locator('.ltree__twist').click();
    const leaves = await p.locator('[role="treeitem"][aria-level="3"] .ltree__name').allInnerTexts();
    check(!(await p.locator('.alibrary').innerHTML()).includes('Secretplan') && await p.locator('.ltree .private-group').count() === 1, `${tag}: a private page is one masked count in the tree, its words never in the page`);
    check(JSON.stringify(leaves) === JSON.stringify(['Why the cache keeps one copy per user', 'The cache explanation, rewritten', 'How the job queue retries a failed run', 'What the retry budget means']), `${tag}: pages newest first (${leaves})`);

    // A click on a page opens it on the right; the tree and the row clicked do not move, the window does not scroll.
    const leaf = item(p, 'How the job queue retries a failed run');
    const before = await leaf.boundingBox();
    const treeTop = await p.locator('.ltree__scroll').evaluate(node => node.scrollTop);
    await leaf.click();
    await p.waitForURL(/\/artifacts\/tree-atlas-queue/);
    await p.locator('.alibrary__reader').waitFor();
    await p.waitForTimeout(500);
    if (width > 860) {
      const after = await leaf.boundingBox();
      check(before && after && Math.abs(before.y - after.y) < 1 && Math.abs(before.x - after.x) < 1, `${tag}: the clicked row stays in place (${before?.y} → ${after?.y})`);
      check(await p.locator('.ltree__scroll').evaluate(node => node.scrollTop) === treeTop, `${tag}: the tree keeps its scroll`);
      check(await leaf.getAttribute('aria-selected') === 'true', `${tag}: the open page is selected in the tree`);
      check(await p.evaluate(() => window.scrollY) === 0, `${tag}: the window does not scroll`);
      check(await p.locator('[role="tree"]').isVisible(), `${tag}: the tree stays beside the page`);
    } else {
      check(!await p.locator('[role="tree"]').isVisible(), `${tag}: one column, the page alone`);
    }
    check(await noSideways(p), `${tag}: open page, no sideways scroll`);
    await p.screenshot({ path: join(out, `library-open-${tag}.png`) });

    // Escape (or Back to the list on a phone) returns to the Library with the tree as it was.
    if (width > 860) await p.keyboard.press('Escape');
    else await p.getByRole('button', { name: 'Back to the list' }).click();
    await p.waitForURL(/\/bibliotheque$/);
    check(await item(p, 'Explanations').getAttribute('aria-expanded') === 'true', `${tag}: the tree keeps its open folders`);

    if (width === 1440) {
      // Keyboard: the tree is reachable, arrows move, Right opens a folder, Enter opens a page.
      await item(p, 'Recent').focus();
      await p.keyboard.press('ArrowDown');
      check(await p.evaluate(() => (document.activeElement as HTMLElement | null)?.querySelector('.ltree__name')?.textContent) === 'Launch review', `${tag}: ArrowDown moves to the next row`);
      await p.keyboard.press('ArrowRight');
      check(await item(p, 'Launch review').getAttribute('aria-expanded') === 'true', `${tag}: ArrowRight opens a folder`);
      await p.keyboard.press('ArrowRight'); await p.keyboard.press('ArrowRight');
      await p.keyboard.press('ArrowDown');
      await p.keyboard.press('Enter');
      await p.waitForURL(/\/artifacts\/tree-launch-choice/);
      check(true, `${tag}: Enter opens the page under the cursor`);
      await p.keyboard.press('Escape');
      await p.waitForURL(/\/bibliotheque$/);

      // A folder click lists that folder on the right; search filters the tree.
      await item(p, 'No project').locator('.ltree__label').click();
      const loose = await p.locator('.ltree-folder [data-key] .alibrary__title').allInnerTexts();
      check(JSON.stringify(loose) === JSON.stringify(['A loose idea about naming', 'Naming, a short course']), `${tag}: a project lists its pages (${loose})`);
      await p.keyboard.press('/');
      await p.keyboard.type('retries');
      await p.locator('[role="treeitem"]', { hasText: 'Results' }).waitFor();
      await p.waitForFunction(() => document.querySelectorAll('.ltree-folder [data-key]').length >= 1);
      const found = await p.locator('.ltree-folder [data-key] .alibrary__title').allInnerTexts();
      check(found.includes('How the job queue retries a failed run'), `${tag}: search lists the matching pages (${found})`);
      check(!await item(p, 'Launch review').count(), `${tag}: search hides folders without a match`);
      await p.locator('.alibrary__top input').fill('');
      await item(p, 'Recent').waitFor();

      // The table stays a second view, without the importance × learning grouping; the tree comes back from it.
      await p.getByRole('button', { name: 'Table', exact: true }).click();
      await p.locator('.library-table__row').first().waitFor();
      check(await p.locator('[data-matrix-group]').count() === 0, `${tag}: the table has no importance × learning group`);
      const saved = () => JSON.parse(bench.service.displayPreferences.read().values['master-board:library:display'] ?? '{}');
      await p.waitForFunction(() => true); await p.waitForTimeout(300);
      check(saved().mode === 'table' && saved().v === 3, `${tag}: the server keeps the Table choice (${JSON.stringify(saved())})`);
      // Review of PR 448: a lens chosen in the Table never empties the tree.
      await p.locator('[role="tab"][data-lens="work"]').click();
      await p.waitForFunction(() => document.querySelector('[role="tab"][data-lens="work"]')?.getAttribute('aria-selected') === 'true');
      await p.getByRole('radio', { name: 'Tree', exact: true }).click();
      await p.locator('[role="tree"]').waitFor();
      await item(p, 'Recent').locator('.ltree__label').click();
      check((await p.locator('.ltree-folder [data-key] .alibrary__title').allInnerTexts()).includes('A loose idea about naming'), `${tag}: a page outside the Work lens stays in Recent after Table › Work › Tree`);
      check(await item(p, 'No project').locator('.ltree__count').innerText() === '2', `${tag}: and stays in its project`);
      await p.waitForTimeout(300);
      check(saved().mode === 'tree', `${tag}: the tree comes back from the table, and the server keeps it`);
      // v cycles Tree → Table → Groups → Tree.
      await p.locator('body').click({ position: { x: 5, y: 890 } }).catch(() => undefined);
      await p.keyboard.press('Escape');
      await p.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      await p.keyboard.press('v'); await p.locator('[data-library-view="table"]').waitFor();
      await p.keyboard.press('v'); await p.locator('[data-library-view="groups"]').waitFor();
      await p.keyboard.press('v'); await p.locator('[role="tree"]').waitFor();
      check(true, `${tag}: v cycles Tree, Table, Groups, Tree`);
    }
    check(errors.length === 0, `${tag}: no page error (${errors.join(' | ')})`);
    await context.close();
  }
  console.log(baseline ? `BASELINE captures in ${out}` : `PASS: ${checks} checks; captures in ${out}`);
} finally {
  await browser.close(); await content.close(); await bench.stop();
}
