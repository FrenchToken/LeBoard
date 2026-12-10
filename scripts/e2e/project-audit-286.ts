import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, type Page } from 'playwright-core';
import { addDays, parisDayOf } from '../../shared/work-board';

/*
 * #286 (project page: Audit tab, files that open, drop anywhere + small "+"). Synthetic data only.
 *   node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/project-audit-286.ts --no-write -- --out <dir>
 * Real clicks: Audit is the default tab before the first NOW is done and Work after; switching tabs never moves the
 * header or scrolls the window; the Audit tab shows its page, "updated … by …", "What changed" and the project notes in
 * Markdown; a file click opens a formatted preview (Markdown, code, picture, PDF, folder) and Reveal calls the mocked
 * `open -R`; an unlinked path, an observer and a foreign origin are refused; a drop anywhere and /file add a file;
 * a note renders Markdown. Captures 1440 light and dark, 900 and 390.
 * #306: on Audit the properties are one slim line and the page spans the main area; on a desktop width the frame fills
 * the view and a sticky table of contents in the page stays in view after 2,000 px of wheel inside it; no switch scrolls.
 * #308: the Workflows stylesheet (a lazy chunk) never moves the project header: forced in, then switched off and on.
 * #310: one left edge. On Audit the title, the properties line, the tabs and "What changed" start where the page's first
 * line starts (the fixture pads 24 px, 16 px at 600 px or less, like the Coach's page); on Work, where the first section starts.
 * #312 (replaces the #306 frame that filled the view): no page in a page. On Audit the header is one slim sticky bar (tabs,
 * name, "updated … by … · What changed ▸" popover, Open full page); no properties. The frame is as tall as its page: one
 * visible H1, one scroll container (the Work pane; the page never scrolls), the bar stays at the pane's top, and after
 * 2,000 px of wheel over the page its sticky table of contents is still in view under the bar with the scroll-spy
 * following; a ToC link scrolls the pane to its section. At 1440 light/dark, 900 and 390.
 */

const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_DATA_DIR !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Use the guarded chat-bench launcher.');
const outAt = process.argv.indexOf('--out');
const out = resolve(outAt > 0 ? process.argv[outAt + 1] : '.local/e2e/project-audit-286');
mkdirSync(out, { recursive: true });

/* ───────────── Synthetic files, linked and not ───────────── */
const files = realpathSync(home);
const dir = join(files, 'synthetic-files');
mkdirSync(join(dir, 'folder', 'inner'), { recursive: true });
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64');
const PDF = '%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n';
const paths = {
  md: join(dir, 'README.md'), code: join(dir, 'eval.py'), png: join(dir, 'chart.png'), pdf: join(dir, 'paper.pdf'), folder: join(dir, 'folder'), secret: join(dir, 'unlinked.txt'),
};
writeFileSync(paths.md, '# Synthetic eval pipeline\n\nA **bold** claim and a list:\n\n- first\n- second\n\n| Set | Score |\n|---|---:|\n| A | 17.9 |\n| B | 21.0 |\n');
writeFileSync(paths.code, 'def score(rows):\n    return sum(r["ok"] for r in rows) / len(rows)\n');
writeFileSync(paths.png, PNG);
writeFileSync(paths.pdf, PDF);
writeFileSync(join(dir, 'folder', 'notes.txt'), 'x');
writeFileSync(join(dir, 'folder', 'b.md'), '# b');
writeFileSync(paths.secret, 'not linked');

/* ───────────── The bench and its records ───────────── */
const { Bench } = await import('../chat-bench/server');
const bench = new Bench();
bench.config = { sessionRoots: [], personal: { agentsEnabled: false, liveRoles: [], reader: { enabled: false } }, projects: [] } as never;
await bench.start(process.env.CHAT_BENCH_DIST!);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
// The pages' own sandboxed origin, as on the Board: the Audit tab draws its page there.
const { startArtifactContent } = await import('../../server/artifact-content');
const content = await startArtifactContent(bench.service.artifacts, bench.service.pages);
bench.service.github.get = bench.service.github.forView = async () => ({
  project: { title: 'Sample workspace', repository: 'example/sample', url: null }, projects: [], tickets: [], statuses: [], fetchedAt: new Date().toISOString(), stale: false,
});
const COACH = randomUUID();
(bench.service.personalAgents as unknown as { roleOf: (id: string) => string | null }).roleOf = id => (id === COACH ? 'coach' : null);
const store = bench.service.store;
const today = parisDayOf(new Date());
const project = store.workProjects.create('Synthetic audit project', '## Synthetic notes\n\nThe notes keep **Markdown**:\n\n- one\n- two\n');
const plan = store.plans.apply(project.id, {
  goal: { text: 'Synthetic goal: one table of three scores.', proof: 'The table.', due: addDays(today, 4), source: 'Coach' },
  now: { text: 'Predict the synthetic score', who: 'You', minutes: 5 },
}, 0, 'coach');
// #306: like the Coach's audit page, a left table of contents that is sticky, with a scroll-spy, beside five long sections.
const SECTIONS = ['Why', 'Context', 'Research', 'Charts', 'Decision log'];
const auditHtml = (line: string) => `<!doctype html><html><head><meta name="viewport" content="width=device-width"><style>`
  + `body{font:17px/1.5 system-ui;margin:0;padding:20px 24px}@media (max-width:600px){body{padding:20px 16px}}h1{font-size:26px}.wrap{display:grid;grid-template-columns:200px minmax(0,1fr);gap:32px}`
  + `#toc{position:sticky;top:16px;align-self:start}#toc a{display:block;padding:4px 8px;color:inherit;text-decoration:none}#toc a.on{font-weight:700;background:#8883}`
  + `section{min-height:900px}@media (max-width:560px){.wrap{display:block}#toc{display:flex;overflow:hidden;top:0;z-index:2;background:Canvas}}</style></head><body>`
  + `<h1>Why this synthetic project</h1><p>${line}</p><div class="wrap"><nav id="toc">${SECTIONS.map((name, i) => `<a href="#s${i}" data-spy="s${i}"${i ? '' : ' class="on"'}>${name}</a>`).join('')}</nav>`
  + `<main>${SECTIONS.map((name, i) => `<section id="s${i}"><h2>${name}</h2><p>Synthetic text for ${name}.</p>${i === 4 ? '<ul><li>16 Nov · Coach · chose three local models</li></ul>' : ''}</section>`).join('')}</main></div>`
  + `<script>const spy=()=>{let on='s0';for(const s of document.querySelectorAll('section'))if(s.getBoundingClientRect().top<=80)on=s.id;`
  + `for(const a of document.querySelectorAll('#toc a'))a.classList.toggle('on',a.dataset.spy===on);};addEventListener('scroll',spy,{passive:true});spy();</script></body></html>`;
const audit = bench.service.pages.publish({ title: 'Synthetic audit', html: auditHtml('First version.'), project: 'none', purpose: 'explain', origin: 'work', reason: 'asked' } as never, { provider: 'claude', sessionId: COACH, path: null });
bench.service.pages.publish({ id: audit.id, title: 'Synthetic audit', html: auditHtml('Second version, with the gap chart.'), project: 'none', purpose: 'explain', origin: 'work', reason: 'asked', note: 'Added the synthetic gap chart' } as never, { provider: 'claude', sessionId: COACH, path: null });
// board_project home, as an agent calls it (#450: the living page is the home slot; audit has its own tab).
const { runProjectTool } = await import('../../server/project-tool');
const service = bench.service;
const set = runProjectTool({ action: 'home', project: project.slug, page: audit.id }, `claude:${COACH}`, {
  projects: store.workProjects, sources: () => service.projectSources(), link: (id, input, by) => service.linkProject(id, input, by),
  addTodo: todo => service.workBoard.write(todo, service.notes), origin: bench.base, plans: store.plans, planView: ref => service.planView(ref),
  agentName: actor => service.planDeps().agentName(actor), todos: service.workBoard });
const links: Record<string, string> = {};
for (const [key, path] of Object.entries(paths)) if (key !== 'secret') links[key] = store.workProjects.addLink(project.id, { kind: 'file', ref: path }, 'owner').linkId;

const browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM });
const step = (label: string) => console.error('step', label);
let checks = 0;
const ok = (value: unknown, message: string) => { assert.ok(value, message); checks++; if (process.env.E2E_TRACE) console.error('ok', message); };
const eq = <T>(actual: T, expected: T, message: string) => { assert.deepEqual(actual, expected, message); checks++; };

async function open(width: number, theme: 'light' | 'dark', observer = false) {
  bench.service.displayPreferences.write({ values: { 'master-board.theme': theme } });
  const context = await browser.newContext({ viewport: { width, height: 900 }, colorScheme: theme, locale: 'en-US' });
  // The sandboxed audit page has no storage: the script sets it on the Board's own page only.
  await context.addInitScript(value => { try { localStorage.setItem('master-board.theme', value); localStorage.setItem('master-board.locale', 'en'); } catch { /* A sandboxed frame. */ } }, theme);
  await context.route('**/*', route => (new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort()));
  const page = await context.newPage();
  page.setDefaultTimeout(20_000);
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(`${bench.base}/projects/${project.slug}${observer ? '?observer=1' : ''}`);
  await page.locator('.ph-tabs .ph-tab[aria-selected="true"]').waitFor();
  return { context, page, errors };
}
const selected = (page: Page) => page.locator('.ph-tabs .ph-tab[aria-selected="true"]').getAttribute('data-tab');
/** #310: the x of the first character, not of the box (a title's box has a hover padding). */
const textX = (page: Page, selector: string) => page.locator(selector).first().evaluate(el => {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (!n.textContent!.trim()) continue;
    const range = document.createRange(); range.selectNodeContents(n); const r = range.getBoundingClientRect();
    if (r.width > 0) return Math.round(r.left);
  }
  return Math.round(el.getBoundingClientRect().left);
});
/** #310: the header's left edges: the title's first letter, the properties line (its dot comes first), the tabs. */
const edges = async (page: Page) => ({ title: await textX(page, '.ph-title'), props: (await box(page, '[data-prop-line], .doc-props'))!.x, tabs: (await box(page, '.ph-tabs'))!.x });
const near = (a: number, b: number) => Math.abs(a - b) <= 2;
/** The page scrolls in its Work container, never the window. Both must stay put on a click. */
const scrolls = (page: Page) => page.evaluate(() => ({ window: window.scrollY, pane: document.querySelector('.work-page')?.scrollTop ?? 0 }));
const box = async (page: Page, selector: string) => { const b = await page.locator(selector).first().boundingBox(); return b && { x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.width) }; };
async function layout(page: Page, label: string) {
  const result = await page.evaluate(() => ({
    sideways: document.documentElement.scrollWidth > innerWidth + 1 || [...document.querySelectorAll('.view--scroll, .work-page')].some(el => el.scrollWidth > el.clientWidth + 1),
    small: [...document.querySelectorAll<HTMLElement>('.ph-tabrow *, .ph-bar *, .ph-propline *, .doc-props *, .ph-audit *, .pl-add *, .ph-peek *, .ph-sec *, .pl-drop *')]
      .filter(el => el.checkVisibility() && [...el.childNodes].some(n => n.nodeType === 3 && n.textContent!.trim()) && parseFloat(getComputedStyle(el).fontSize) < 14)
      .map(el => `${el.className}:${getComputedStyle(el).fontSize}`).slice(0, 4),
  }));
  ok(!result.sideways, `${label}: no sideways scroll`);
  eq(result.small, [], `${label}: no text under 14 px`);
}

try {
  step('tool');
  eq((set as { home: { pageId: string } }).home.pageId, audit.id, 'board_project home sets the living page (#450: home, not audit, is what Accueil shows)');
  ok(store.workProjects.links(project.id).some(link => link.kind === 'page' && link.ref === audit.id), 'the audit page is linked to the project');

  step('server guards');
  const headers = { 'x-master-board-action': 'local', 'content-type': 'application/json', origin: bench.base };
  const preview = (link: string, extra: Record<string, string> = {}) => fetch(`${bench.base}/api/work/projects/${encodeURIComponent(project.id)}/files/preview?link=${link}`, { headers: { 'x-master-board-action': 'local', ...extra } });
  eq((await preview(links.md)).status, 200, 'the owner reads a linked file');
  eq((await (await preview(randomUUID())).json()).code, 'PROJECT_FILE_NOT_LINKED', 'an unknown link id is refused');
  eq((await preview(links.md, { cookie: 'mb_observer=1' })).status, 403, 'an observer is refused');
  eq((await preview(links.md, { origin: 'http://evil.example' })).status, 403, 'a foreign origin is refused');
  eq((await preview(links.md, { 'sec-fetch-site': 'cross-site' })).status, 403, 'a cross-site fetch is refused');
  eq((await fetch(`${bench.base}/api/work/projects/${encodeURIComponent(project.id)}/files/preview?link=${links.md}`)).status, 403, 'a read without the Board header is refused');
  const reveal = (body: unknown, extra: Record<string, string> = {}) => fetch(`${bench.base}/api/work/projects/${encodeURIComponent(project.id)}/files/reveal`, { method: 'POST', headers: { ...headers, ...extra }, body: JSON.stringify(body) });
  eq((await (await reveal({ path: paths.secret })).json()).code, 'PROJECT_FILE_NOT_LINKED', 'Reveal refuses an unlinked path');
  eq((await (await reveal({ path: `${dir}/../synthetic-files/unlinked.txt` })).json()).code, 'PROJECT_FILE_NOT_LINKED', 'Reveal refuses an unlinked path written another way');
  eq((await reveal({ path: paths.md }, { origin: 'http://evil.example' })).status, 403, 'Reveal refuses a foreign origin');
  eq((await reveal({ path: paths.md }, { cookie: 'mb_observer=1' })).status, 403, 'Reveal refuses an observer');
  eq(bench.opened.filter(item => item.startsWith('reveal:')), [], 'no refused call reached open -R');
  eq((await reveal({ path: `${dir}/./README.md` })).status, 200, 'Reveal takes a linked path written another way (same real path)');
  eq(bench.opened.pop(), `reveal:${paths.md}`, 'Reveal runs on the real path');

  for (const [theme, width] of [['light', 1440], ['dark', 1440], ['light', 900], ['light', 390]] as const) {
    const { context, page, errors } = await open(width, theme);
    const tag = `${width}-${theme}`;
    const full = width === 1440 && theme === 'light';

    step(`${tag} audit default`);
    eq(await selected(page), 'home', `${tag}: Accueil (#381, was Audit) is the default tab`);
    eq(await page.locator('.ph-tabs .ph-tab').evaluateAll(tabs => tabs.map(tab => [(tab as HTMLElement).dataset.tab, tab.firstChild?.textContent])), [['home', 'Home'], ['work', 'Work'], ['notes', 'Notes']], `${tag}: the tabs are Home · Work · Notes (#381)`);
    await page.frameLocator('.ph-audit__page iframe').locator('h1').waitFor();
    ok((await page.locator('[data-audit-meta]').textContent())?.match(/^updated .+ by Coach$/), `${tag}: "updated <date> by Coach"`);
    // #312: "What changed ▸" opens a popover with the latest version's note; Esc closes it.
    await page.locator('[data-audit-changes]').click();
    eq((await page.locator('[data-audit-changed]').textContent())?.trim(), 'What changed · Added the synthetic gap chart', `${tag}: What changed is the latest version note`);
    await page.keyboard.press('Escape');
    await page.locator('[data-audit-changed]').waitFor({ state: 'detached' });
    // #381: no Markdown body on Accueil: the notes moved to the Notes tab (checked under "notes" below).
    eq([await page.locator('.ph-tabpanel[data-tab="home"] .doc-body').count(), await page.locator('.ph-tabpanel[data-tab="home"] .pl-sec--body').count()], [0, 0], `${tag}: no Markdown body on Accueil`);
    eq(await page.locator('.ph-tabpanel[data-tab="home"] [data-plan-section]').count(), 0, `${tag}: the Work sections are not on Accueil when it has its page`);
    if (full) { await page.waitForFunction(() => !document.querySelector('.ph-tab__dot')); ok(bench.service.pages.get(audit.id).read, 'reading Accueil marks the living page read'); }
    await page.waitForTimeout(400);
    await page.screenshot({ path: join(out, `audit-${tag}.png`) });
    await layout(page, `audit ${tag}`);

    step(`${tag} audit slim bar (#312)`);
    eq([await page.locator('.doc-props').count(), await page.locator('[data-prop-line]').count(), await page.locator('.ph-head').count()], [0, 0, 0], `${tag}: Audit shows no properties and no title block: one slim bar`);
    const bar = (await page.locator('.ph-bar').boundingBox())!;
    ok(bar.height <= (width > 600 ? 64 : 120), `${tag}: the bar is slim (${bar.height} px)`);
    ok(await page.locator('.ph-bar .ph-tabs').count() === 1 && await page.locator('.ph-bar [data-audit-meta]').count() === 1 && await page.locator('.ph-bar .ph-audit__open').count() === 1, `${tag}: the bar holds the tabs, "updated … by" and Open full page`);
    const wide = await page.evaluate(() => {
      const main = document.querySelector<HTMLElement>('.work-page')!, m = main.getBoundingClientRect();
      const b = document.querySelector('.ph-audit__page')!.getBoundingClientRect(), f = document.querySelector('.ph-audit__page iframe')!.getBoundingClientRect();
      return { mainLeft: m.left + main.clientLeft, mainWidth: main.clientWidth, viewBottom: m.top + main.clientTop + main.clientHeight, left: b.left, width: b.width, frameBottom: f.bottom, fill: document.querySelector<HTMLElement>('.ph-audit__page')!.dataset.fill };
    });
    ok(Math.abs(wide.left - wide.mainLeft) <= 1 && Math.abs(wide.width - wide.mainWidth) <= 1, `${tag}: the audit page spans the main area (${Math.round(wide.left)}+${Math.round(wide.width)} vs ${wide.mainLeft}+${wide.mainWidth})`);
    const inner = (await (await page.locator('.ph-audit__page iframe').elementHandle())!.contentFrame())!;

    step(`${tag} one left edge (#310)`);
    const frameX = (await page.locator('.ph-audit__page iframe').boundingBox())!.x;
    const pageX = Math.round(frameX + await inner.locator('h1').evaluate(el => { const r = document.createRange(); r.selectNodeContents(el); return r.getBoundingClientRect().left; }));
    // #312: the bar starts with the tabs, on the page's first line; the project's name follows them.
    const auditTabs = (await box(page, '.ph-bar .ph-tabs'))!;
    ok(near(auditTabs.x, pageX), `${tag}: the bar's tabs start on the page's first line (${JSON.stringify({ tabs: auditTabs.x, page: pageX })})`);
    // #381: with three tabs, the name folds away when the main area is 860 px or less (900 px window): checked where it shows.
    if (width > 1100) ok(await textX(page, '.ph-bar__title') > auditTabs.x + auditTabs.w, `${tag}: the project's name follows the tabs`);
    else eq(await page.locator('.ph-bar__title').isVisible(), false, `${tag}: on a narrow main area the name folds away, nothing is cut to a stub`);
    const gutters = { board: await page.locator('.ph__in').evaluate(el => getComputedStyle(el).getPropertyValue('--board-gutter').trim()), page: await inner.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--board-gutter').trim()) };
    eq(gutters.board, gutters.page, `${tag}: the Board and the framed page share one gutter (${JSON.stringify(gutters)})`);
    eq(gutters.page, width === 390 ? '16px' : '24px', `${tag}: the gutter is 24 px, 16 px on a narrow main area`);
    const right = await page.evaluate(() => ({ bar: Math.max(...[...document.querySelector('.ph-bar')!.children].map(el => el.getBoundingClientRect().right)), frame: document.querySelector('.ph-audit__page iframe')!.getBoundingClientRect().right }));
    ok(near(right.bar, right.frame - Number.parseFloat(gutters.board)), `${tag}: the bar uses the page's width, its right edge one gutter in (${JSON.stringify(right)})`);
    step(`${tag} one title, one scroll (#312)`);
    eq(wide.fill, 'content', `${tag}: the frame is as tall as its page`);
    const visibleH1 = async () => (await page.evaluate(() => [...document.querySelectorAll('h1')].filter(h => { const r = h.getBoundingClientRect(); return r.height > 0 && r.bottom > 0 && r.top < innerHeight; }).length))
      + (await inner.evaluate(() => [...document.querySelectorAll('h1')].filter(h => { const r = h.getBoundingClientRect(); return r.height > 0 && r.bottom > 0 && r.top < innerHeight; }).length));
    eq(await visibleH1(), 1, `${tag}: one visible H1, the page's own`);
    const scrollers = () => page.evaluate(() => [...document.querySelectorAll<HTMLElement>('*')].filter(el => /(auto|scroll)/.test(getComputedStyle(el).overflowY) && el.scrollHeight > el.clientHeight + 1).map(el => el.className));
    const innerScrolls = () => inner.evaluate(() => { const root = document.scrollingElement!; return root.scrollHeight > root.clientHeight + 1 && getComputedStyle(root).overflowY !== 'hidden'; });
    ok((await scrollers()).length === 1 && (await scrollers())[0].includes('work-page') && !(await innerScrolls()), `${tag}: one scroll container, the Work pane; the page never scrolls (${JSON.stringify(await scrollers())})`);
    {
      const fb = (await page.locator('.ph-audit__page iframe').boundingBox())!;
      const start = await scrolls(page);
      await page.mouse.move(fb.x + fb.width / 2, Math.min(fb.y + 200, 860));
      for (let i = 0; i < 4; i++) { await page.mouse.wheel(0, 500); await page.waitForTimeout(120); }
      await page.waitForFunction(y => (document.querySelector('.work-page')?.scrollTop ?? 0) >= y + 1990, start.pane);
      await page.waitForTimeout(250);
      eq((await scrolls(page)).window, start.window, `${tag}: a wheel over the page scrolls the Work pane, not the window`);
      ok(!(await innerScrolls()), `${tag}: the page itself still does not scroll`);
      const stick = await page.evaluate(() => { const pane = document.querySelector('.work-page')!, p = pane.getBoundingClientRect(), b = document.querySelector('.ph-bar')!.getBoundingClientRect(); return { pane: p.top + pane.clientTop, bar: b.top, barBottom: b.bottom }; });
      ok(near(stick.bar, stick.pane), `${tag}: the slim bar stays at the pane's top (${JSON.stringify(stick)})`);
      const frameTop = (await page.locator('.ph-audit__page iframe').boundingBox())!.y;
      const toc = await inner.evaluate(() => { const r = document.getElementById('toc')!.getBoundingClientRect(); return { y: scrollY, top: r.top, bottom: r.bottom, view: innerHeight, on: document.querySelector('#toc a.on')?.textContent, doc: document.documentElement.hasAttribute('data-board-doc') }; });
      const tocScreen = await inner.evaluate(() => Range.prototype.getBoundingClientRect.call((() => { const r = document.createRange(); r.selectNode(document.getElementById('toc')!); return r; })()).top + scrollY);
      ok(toc.doc && toc.y >= 1500 && toc.top >= 0 && toc.bottom <= toc.view && frameTop + tocScreen >= stick.barBottom - 1 && frameTop + tocScreen < 900, `${tag}: after 2,000 px of wheel, the page's sticky table of contents is in view under the bar (${JSON.stringify({ ...toc, screen: Math.round(frameTop + tocScreen) })})`);
      ok(toc.on && toc.on !== 'Why', `${tag}: the page's scroll-spy follows (${toc.on})`);
      eq(await visibleH1(), 0, `${tag}: scrolled, the slim bar adds no title`);
      await page.screenshot({ path: join(out, `audit-scrolled-${tag}.png`) });
      // A ToC link scrolls the Work pane so its section starts under the bar.
      // #398 (PR 424, asked by the coordinator after Astra's read): the section lands 16 px under the bar (ARRIVAL_GAP),
      // as in the reader and the Inbox pane. This check expected 0 px; the tolerance stays 2 px.
      await inner.locator('#toc a[data-spy="s3"]').click();
      await inner.waitForFunction(() => { const r = document.getElementById('s3')!.getBoundingClientRect(); return Math.abs(r.top - 16) <= 2; });
      eq(await inner.evaluate(() => document.querySelector('#toc a.on')?.textContent), 'Charts', `${tag}: a ToC link scrolls the view to its section and the spy marks it`);
      await page.evaluate(() => document.querySelector('.work-page')?.scrollTo(0, 0));
      await page.waitForTimeout(150);
    }

    step(`${tag} switch`);
    const head = await box(page, '.ph-bar'), tabs = await box(page, '.ph-tabs'), before = await scrolls(page);
    await page.locator('.ph-tab[data-tab="work"]').click();
    await page.locator('.ph-tabpanel[data-tab="work"] [data-plan-section="now"]').waitFor();
    // #312 (asked): on Audit the header is one slim bar. #398 (second Sol pass: the tab bar moved from y 10 to y 395):
    // Work and Notes hold the tabs in the same slim bar, so the bar and the tabs keep one place on every tab, and the
    // Work title follows under the bar (this check compared the Work title's top with the Audit bar's top).
    // #310: both tabs start on one gutter edge, so a switch moves nothing sideways at any width.
    const workHead = await box(page, '.ph-bar'), workTabs = await box(page, '.ph-tabs');
    eq(workHead?.y, head?.y, `${tag}: switching to Work does not move the header's top down or up`);
    eq(workTabs?.x, tabs?.x, `${tag}: switching tabs does not move the tabs sideways`);
    eq(workTabs?.y, tabs?.y, `${tag}: switching tabs does not move the tabs up or down (#398)`);
    const workEdges = await edges(page), sectionX = (await box(page, '.ph-tabpanel[data-tab="work"] [data-plan-section]'))!.x;
    ok(near(workEdges.title, sectionX) && near(workEdges.props, sectionX) && near(workEdges.tabs, sectionX), `${tag}: on Work the title, properties and tabs start on the first section's edge (${JSON.stringify({ ...workEdges, section: sectionX })})`);
    const viewX = await textX(page, '.wh .wp-title');
    ok(near(workEdges.title, viewX) && near(workEdges.title, auditTabs.x), `${tag}: on Work the title starts on the Work view's own heading and on Accueil's edge (${JSON.stringify({ title: workEdges.title, view: viewX, audit: auditTabs.x })})`);
    eq(await page.locator('[data-prop-line]').count(), 0, `${tag}: Work has no slim line`);
    eq(await page.locator('.doc-props .doc-props__row').count(), 4, `${tag}: Work keeps the four-row properties block`);
    eq(await scrolls(page), before, `${tag}: switching tabs does not scroll`);
    ok(await page.locator('.ph-tabpanel[data-tab="work"] .pl-sec--body').count() === 0, `${tag}: Project notes left the bottom of Work`);
    // #381: Notes: the Markdown body, whole, under the Work header; the tabs do not move.
    await page.locator('.ph-tab[data-tab="notes"]').click();
    await page.locator('.ph-tabpanel[data-tab="notes"] .doc-body').waitFor();
    ok(await page.locator('.ph-notes .doc-body .md-h').count() === 1 && await page.locator('.ph-notes .doc-body strong').count() === 1 && await page.locator('.ph-notes .doc-body li').count() === 2, `${tag}: Notes renders the whole Markdown body`);
    eq([await box(page, '.ph-bar'), await box(page, '.ph-tabs')], [workHead, workTabs], `${tag}: switching Work → Notes moves nothing`);
    eq(await scrolls(page), before, `${tag}: switching to Notes does not scroll`);
    ok(near(await textX(page, '.ph-notes .doc-body .md-h'), sectionX), `${tag}: Notes start on the Work column's edge`);
    await page.screenshot({ path: join(out, `notes-${tag}.png`) });
    await layout(page, `notes ${tag}`);
    await page.locator('.ph-tab[data-tab="home"]').click();
    await page.locator('.ph-audit').waitFor();
    eq([await box(page, '.ph-bar'), await box(page, '.ph-tabs')], [head, tabs], `${tag}: switching back moves nothing`);
    // #398 (owner's ticket, changed on purpose): a switch while the pane is scrolled opens the new tab at its own top,
    // with the heading and the tabs in view. Before #398 the new tab kept the old tab's scroll position. Second Sol
    // pass: the tab bar keeps its place too (one shell), so the new tab starts right under the stuck bar when he had
    // scrolled past it, and nothing scrolls when he had not.
    for (const [to, panel] of [['work', '.ph-tabpanel[data-tab="work"] [data-plan-section="now"]'], ['home', '.ph-audit']] as const) {
      await page.evaluate(() => document.querySelector('.work-page')?.scrollTo(0, 4000));
      await page.waitForTimeout(150);
      const stuck = await box(page, '.ph-tabs');
      await page.locator(`.ph-tab[data-tab="${to}"]`).click();
      await page.locator(panel).waitFor();
      await page.waitForTimeout(150);
      eq(await box(page, '.ph-tabs'), stuck, `${tag}: a switch to ${to} from a deep scroll keeps the tab bar in place`);
      const panelTop = await page.locator('.ph-tabpanel').evaluate(el => el.getBoundingClientRect().top);
      ok(panelTop >= stuck!.y && panelTop < 900, `${tag}: ${to} opens at its own top, under the bar (${panelTop})`);
    }
    await page.evaluate(() => document.querySelector('.work-page')?.scrollTo(0, 0));
    await page.locator('.ph-tab[data-tab="work"]').click();
    await page.locator('.ph-tabpanel[data-tab="work"]').waitFor();
    await page.waitForTimeout(300);
    await page.screenshot({ path: join(out, `work-${tag}.png`) });
    await layout(page, `work ${tag}`);

    step(`${tag} files`);
    const row = page.locator(`.ph-item[data-link-id="${links.md}"]`);
    await row.scrollIntoViewIfNeeded();
    const rowBox = await row.boundingBox();
    const at = await scrolls(page);
    await row.locator('.ph-file__open').click();
    await page.locator('.ph-peek[data-preview-kind="markdown"] .ph-peek__md .md-h').waitFor();
    ok(await page.locator('.ph-peek .ph-peek__md table').count() === 1 && await page.locator('.ph-peek .ph-peek__md strong').count() === 1, `${tag}: a .md file shows as rendered Markdown`);
    eq(await scrolls(page), at, `${tag}: a file click does not scroll`);
    const rowAfter = await row.boundingBox();
    ok(rowBox && rowAfter && Math.abs(rowBox.y - rowAfter.y) < 1, `${tag}: the clicked row does not move`);
    await page.waitForTimeout(250);
    await page.screenshot({ path: join(out, `preview-md-${tag}.png`) });
    await layout(page, `preview ${tag}`);
    await page.locator('.ph-peek .ph-peek__reveal').click();
    await page.waitForFunction(() => document.body.textContent?.includes('Shown in Finder'));
    eq(bench.opened.pop(), `reveal:${paths.md}`, `${tag}: Reveal in Finder in the preview calls open -R on the file`);
    await page.keyboard.press('Escape');
    await page.locator('.ph-peek').waitFor({ state: 'detached' });

    if (full) {
      for (const [key, kind, inner] of [['code', 'text', 'pre.ph-peek__code'], ['png', 'image', 'img.ph-peek__img'], ['pdf', 'pdf', 'iframe.ph-peek__pdf'], ['folder', 'folder', '.ph-peek__folder li']] as const) {
        await page.locator(`.ph-item[data-link-id="${links[key]}"]`).click({ position: { x: 300, y: 12 } });
        await page.locator(`.ph-peek[data-preview-kind="${kind}"] ${inner}`).first().waitFor();
        checks++;
        if (kind === 'text') ok((await page.locator('.ph-peek__code').evaluate(el => getComputedStyle(el).fontFamily)).match(/mono|Menlo|Courier/i), 'code shows in a monospace block');
        if (kind === 'folder') eq(await page.locator('.ph-peek__folder li').allTextContents(), ['inner', 'b.md', 'notes.txt'], 'a folder lists its first entries, folders first');
        await page.screenshot({ path: join(out, `preview-${kind}-${tag}.png`) });
        await page.locator('.ph-peek .doc-icon').first().click();
        await page.locator('.ph-peek').waitFor({ state: 'detached' });
      }
      step('row reveal');
      const pdfRow = page.locator(`.ph-item[data-link-id="${links.pdf}"]`);
      await pdfRow.hover();
      await pdfRow.locator('[data-reveal]').click();
      await page.waitForFunction(() => document.body.textContent?.includes('Shown in Finder · paper.pdf'));
      eq(bench.opened.pop(), `reveal:${paths.pdf}`, 'Reveal in Finder in the row calls open -R');

      step('add');
      const plus = page.locator('.pl-addbtn');
      await page.evaluate(() => document.querySelector('.work-page')?.scrollTo(0, 0));
      const headBefore = await box(page, '.ph-head'), addScroll = await scrolls(page);
      await plus.click();
      const add = page.locator('.ph-actions .pl-add');
      await add.waitFor();
      eq(await box(page, '.ph-head'), headBefore, 'the "+" input opens over the page: the header does not move');
      eq(await scrolls(page), addScroll, 'the "+" click does not scroll');
      eq(await add.locator('[data-kind]').evaluateAll(nodes => nodes.map(node => node.textContent)), ['Note', 'File', 'Photo', 'Link', 'To-do'], 'the input offers the five kinds');
      await add.locator('.pl-add__in').fill('A synthetic note with **bold** and a [link](https://example.com/n)');
      await add.locator('.pl-add__go').click();
      await page.locator('[data-resource="notes"] .pl-note strong').waitFor();
      ok(await page.locator('[data-resource="notes"] .pl-note a[href="https://example.com/n"]').count() === 1, 'a note renders Markdown (bold and link)');
      step('/file');
      const chooser = page.waitForEvent('filechooser');
      await add.locator('.pl-add__in').pressSequentially('/file');
      await (await chooser).setFiles({ name: 'subset.jsonl', mimeType: 'application/json', buffer: Buffer.from('{"q":1}\n') });
      await page.locator('[data-file-path$="subset.jsonl"]').waitFor();
      checks++;
      await page.screenshot({ path: join(out, `add-${tag}.png`) });
      await page.keyboard.press('Escape');
      await add.waitFor({ state: 'detached' });

      step('drop');
      const dropAt = await scrolls(page);
      const transfer = await page.evaluateHandle(png => {
        const data = new DataTransfer();
        data.items.add(new File([Uint8Array.from(atob(png), c => c.charCodeAt(0))], 'dropped-photo.png', { type: 'image/png' }));
        return data;
      }, PNG.toString('base64'));
      await page.dispatchEvent('.ph-tabpanel', 'dragenter', { dataTransfer: transfer });
      await page.locator('[data-drop-overlay]').waitFor();
      await page.screenshot({ path: join(out, `drop-${tag}.png`) });
      await page.dispatchEvent('.ph-tabpanel', 'drop', { dataTransfer: transfer });
      await page.locator('[data-drop-overlay]').waitFor({ state: 'detached' });
      await page.locator('.ph-item--photo [data-file-path$="dropped-photo.png"], .ph-item--photo[data-file-path$="dropped-photo.png"]').first().waitFor();
      eq(await scrolls(page), dropAt, 'a drop does not scroll');
      checks++;

    }
    eq(errors, [], `${tag}: no JavaScript errors`);
    await context.close();
  }

  {
    const { context, page, errors } = await open(1440, 'light');
    eq(await selected(page), 'home', 'still Accueil while no NOW is done');
    await page.locator('.ph-tab[data-tab="work"]').click();
    step('now done → Work');
    await page.locator('.pl-start').click();
    await page.locator('[data-plan-section="now"] .pl-now[data-task-state="in-progress"]').waitFor();
    await page.locator('[data-plan-section="now"] .pl-now .pl-btn').click();
    await page.locator('[data-plan-section="now"] .pl-now[data-task-state="done"]').waitFor();
    eq(await selected(page), 'work', 'he stays on his tab when a NOW is done');
    // The agent sets the next NOW; the done one stays in the log. #381: a project with its living page still opens on
    // Accueil (before #381 it opened on Work once a NOW was done).
    store.plans.apply(project.id, { now: { text: 'Run the synthetic benchmark', who: 'You', minutes: 30 } }, store.plans.get(project.id).revision, 'coach');
    await page.reload();
    await page.locator('.ph-tabs .ph-tab[aria-selected="true"]').waitFor();
    eq(await selected(page), 'home', 'after the first NOW is done, a project with its living page still opens on Accueil (#381)');
    ok(await page.locator('.ph-tab[data-tab="home"] .ph-tab__dot').count() === 0, 'a read living page shows no dot');
    // A new version read from another tab: the dot shows on Accueil until he opens it.
    await page.locator('.ph-tab[data-tab="work"]').click();
    bench.service.pages.publish({ id: audit.id, title: 'Synthetic audit', html: auditHtml('Third version.'), project: 'none', purpose: 'explain', origin: 'work', reason: 'asked', note: 'Decision log: one new row' } as never, { provider: 'claude', sessionId: COACH, path: null });
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await page.locator('.ph-tab[data-tab="home"] .ph-tab__dot').waitFor({ timeout: 40_000 });
    eq(await selected(page), 'work', 'a new version never switches his tab');
    await page.screenshot({ path: join(out, 'work-dot-after-new-version-1440-light.png') });
    await page.locator('.ph-tab[data-tab="home"]').click();
    await page.locator('[data-audit-changes]').click();
    eq((await page.locator('[data-audit-changed]').textContent())?.trim(), 'What changed · Decision log: one new row', 'What changed follows the new version');
    await page.locator('.ph-tab[data-tab="home"] .ph-tab__dot').waitFor({ state: 'detached' });
    checks += 2;
    eq(errors, [], 'now done: no JavaScript errors');
    await context.close();
  }

  step('workflow stylesheet (#308)');
  {
    const { context, page, errors } = await open(1440, 'light');
    // The Workflows chunk loads its stylesheet lazily (idle preload or a visit). Force it in, then compare the header with it off and on.
    const assets = join(resolve(process.env.CHAT_BENCH_DIST!), 'assets');
    const sheets = readdirSync(assets).filter(name => name.endsWith('.css') && readFileSync(join(assets, name), 'utf8').includes('.wg-page'));
    ok(sheets.length > 0, 'the build has a Workflows stylesheet');
    for (const name of sheets) await page.addStyleTag({ url: `${bench.base}/assets/${name}` });
    const turn = (on: boolean) => page.evaluate(([names, on]) => {
      const found = [...document.styleSheets].filter(sheet => names.some(name => sheet.href?.endsWith(`/assets/${name}`)));
      for (const sheet of found) sheet.disabled = !on;
      return found.length;
    }, [sheets, on] as const);
    // #381: the project opens on Accueil; the project header block (.ph-head) is on Work.
    await page.locator('.ph-tab[data-tab="work"]').click();
    await page.locator('.ph-head').waitFor();
    const heads = async () => [await box(page, '.wh.wp-head'), await box(page, '.ph-head')];
    ok(await turn(false) >= 1, 'the Workflows stylesheet is on the page');
    ok(await page.locator('.wh.wp-head').count() === 1, 'the project page has its Work header');
    const without = await heads();
    await turn(true);
    // The sheet is live: a Workflows class takes its style.
    eq(await page.evaluate(() => { const el = document.body.appendChild(document.createElement('div')); el.className = 'wg-page'; const size = getComputedStyle(el).fontSize; el.remove(); return size; }), '15px', 'the Workflows stylesheet applies');
    eq(await heads(), without, 'the Workflows stylesheet does not move the project header');
    checks++;
    eq(errors, [], 'workflow stylesheet: no JavaScript errors');
    await context.close();
  }

  step('observer');
  {
    const { context, page, errors } = await open(1440, 'light', true);
    eq(await page.locator('.pl-addbtn, .ph-file__open, [data-reveal]').count(), 0, 'observer: no "+", no preview button, no Reveal');
    eq(errors, [], 'observer: no JavaScript errors');
    await context.close();
  }
  void plan;
  console.error(`project audit (#286): ${checks} checks passed; captures in ${out}`);
} finally { await browser.close(); await content.close(); await bench.stop(); }
