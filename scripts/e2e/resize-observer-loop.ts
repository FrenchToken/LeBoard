import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, type Page } from 'playwright-core';
import { addDays, parisDayOf } from '../../shared/work-board';

/*
 * #320: no ResizeObserver loop on the project Audit tab (/projects/<slug>, reported as /:id/:id), a native document
 * (/bibliotheque/<id>) and a chat whose reply streams (the same reader as the assistant panel). Synthetic data only:
 *   node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/resize-observer-loop.ts --no-write
 * The window resizes 1440 → 900 → 390 → 1440, the pane scrolls, the Audit and Work tabs switch, a reply streams while
 * the window resizes. Before the fix the chat step failed: the reader sized the spacer under the reply inside the
 * observer of the element that holds it (ConversationReader `grown`). Every error is recorded:
 * `pageerror`, console errors, window `error` events (a ResizeObserver loop has no Error object), unhandled rejections and
 * the reports the Board's reporter POSTs to /api/client-errors. On a loop, a trace names the observers of that frame.
 */
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Run under scripts/chat-bench/run.ts.');

const { Bench } = await import('../chat-bench/server');
const bench = new Bench();
bench.config = { sessionRoots: [], personal: { agentsEnabled: false, liveRoles: [], reader: { enabled: false } }, projects: [] } as never;
await bench.start(process.env.CHAT_BENCH_DIST!);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
const chat = bench.chat('resize-chat', 'Synthetic resize chat', 6);
const { startArtifactContent } = await import('../../server/artifact-content');
const content = await startArtifactContent(bench.service.artifacts, bench.service.pages);
bench.service.github.get = bench.service.github.forView = async () => ({
  project: { title: 'Sample workspace', repository: 'example/sample', url: null }, projects: [], tickets: [], statuses: [], fetchedAt: new Date().toISOString(), stale: false,
});

/* ── A project with an Audit page: a sticky table of contents with a scroll-spy, like the Coach's page (#306). ── */
const COACH = randomUUID();
(bench.service.personalAgents as unknown as { roleOf: (id: string) => string | null }).roleOf = id => (id === COACH ? 'coach' : null);
const store = bench.service.store;
const project = store.workProjects.create('Synthetic resize project', '## Synthetic notes\n\n- one\n- two\n');
store.plans.apply(project.id, {
  goal: { text: 'Synthetic goal.', proof: 'A table.', due: addDays(parisDayOf(new Date()), 4), source: 'Coach' },
  now: { text: 'Predict the synthetic score', who: 'You', minutes: 5 },
}, 0, 'coach');
const SECTIONS = ['Why', 'Context', 'Research', 'Charts', 'Decision log'];
const auditHtml = `<!doctype html><html><head><meta name="viewport" content="width=device-width"><style>`
  + `body{font:17px/1.5 system-ui;margin:0;padding:20px 24px}@media (max-width:600px){body{padding:20px 16px}}.wrap{display:grid;grid-template-columns:200px minmax(0,1fr);gap:32px}`
  + `#toc{position:sticky;top:calc(var(--board-view-top,0px) + 16px);align-self:start}#toc a{display:block;padding:4px 8px;color:inherit}#toc a.on{font-weight:700}`
  + `section{min-height:100vh}@media (max-width:560px){.wrap{display:block}#toc{display:flex;overflow:hidden;top:0;z-index:2;background:Canvas}}</style></head><body>`
  + `<h1>Why this synthetic project</h1><div class="wrap"><nav id="toc">${SECTIONS.map((name, i) => `<a href="#s${i}" data-spy="s${i}">${name}</a>`).join('')}</nav>`
  + `<main>${SECTIONS.map((name, i) => `<section id="s${i}"><h2>${name}</h2><p>Synthetic text for ${name}.</p></section>`).join('')}</main></div>`
  + `<script>const spy=()=>{let on='s0';for(const s of document.querySelectorAll('section'))if(s.getBoundingClientRect().top<=80)on=s.id;`
  + `for(const a of document.querySelectorAll('#toc a'))a.classList.toggle('on',a.dataset.spy===on);};addEventListener('scroll',spy,{passive:true});spy();</script></body></html>`;
const audit = bench.service.pages.publish({ title: 'Synthetic audit', html: auditHtml, project: 'none', purpose: 'explain', origin: 'work', reason: 'asked' } as never, { provider: 'claude', sessionId: COACH, path: null });
const { runProjectTool } = await import('../../server/project-tool');
const service = bench.service;
runProjectTool({ action: 'home', project: project.slug, page: audit.id }, `claude:${COACH}`, {
  projects: store.workProjects, sources: () => service.projectSources(), link: (id, input, by) => service.linkProject(id, input, by),
  addTodo: todo => service.workBoard.write(todo, service.notes), origin: bench.base, plans: store.plans, planView: ref => service.planView(ref),
  agentName: actor => service.planDeps().agentName(actor), todos: service.workBoard });

/* ── A native document with Contents and an interactive figure (#314), through the register path. ── */
const work = join(home, 'resize-document');
mkdirSync(join(work, 'figures'), { recursive: true });
writeFileSync(join(work, 'figures/rate.html'), `<!doctype html><html><body style="margin:0;padding:12px;font:15px system-ui"><p>Hit rate rises with size.</p>`
  + `<script>const send=()=>parent.postMessage({protocol:'master-board.figure/1',type:'size',token:new URLSearchParams(location.search).get('boardFigureToken'),height:document.documentElement.scrollHeight},'*');send();new ResizeObserver(send).observe(document.body);</script></body></html>`);
const para = (topic: string, n: number) => Array.from({ length: n }, (_, i) => `${topic} note ${i + 1}. A cache keeps a copy of a value near the reader, so the next read is short. The copy can be old.`).join('\n\n');
const topics = ['Keeps', 'Rate', 'Eviction', 'Staleness', 'Sizing'];
writeFileSync(join(work, 'document.json'), JSON.stringify({ schema: 'master-board.document/1', lang: 'en', lead: 'A synthetic wiki entry.', blocks: topics.flatMap((topic, i) => [
  { type: 'heading', id: `h${i}`, level: 2, text: `${i + 1}. ${topic}` },
  { type: 'text', id: `t${i}`, markdown: para(topic, 6) },
  ...(i === 1 ? [{ type: 'interactive', id: 'figure', entry: 'figures/rate.html', title: 'Hit rate', minHeight: 120, maxHeight: 400, fallback: { text: 'The rate rises.' } }] : []),
]) }));
bench.service.artifacts.register({ schema: 'master-board.artifact/1', id: 'wiki-resize', title: 'Wiki · Resize', kind: 'explanation', context: 'study', origin: { kind: 'work' },
  project: 'none', purpose: 'teach', summary: '', document: 'document.json', creator: { provider: 'claude', nativeId: randomUUID() }, links: [], conceptIds: [], questions: [] } as never, work);

/** Collect every error the Board page can raise, before any Board script runs (as in inbox-answer-errors). */
async function watch(page: Page) {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(`pageerror: ${error.name}: ${error.message}`));
  page.on('console', message => { if (message.type() === 'error') errors.push(`console: ${message.text()}`); });
  await page.addInitScript(() => {
    if (window !== window.top) return;
    const seen: string[] = ((window as any).__mbErrors = []);
    window.addEventListener('error', event => {
      if (!(event instanceof ErrorEvent)) return;
      seen.push(`error event: ${event.message} (error object: ${event.error instanceof Error ? event.error.name : String(event.error)})`);
    }, true);
    // Name the observers that ran just before a loop error: its event carries no stack.
    const Native = window.ResizeObserver; const log: string[] = ((window as any).__roLog = []);
    (window as any).ResizeObserver = class extends Native { constructor(cb: ResizeObserverCallback) {
      const site = (new Error().stack ?? '').split('\n').slice(2, 4).map(line => line.trim()).join(' <- ');
      super((entries, obs) => { log.push(`${performance.now().toFixed(0)} ${site} :: ${entries.map(e => (e.target as HTMLElement).className || e.target.nodeName).join(',')}`); if (log.length > 400) log.splice(0, 200); cb(entries, obs); });
    } };
    window.addEventListener('error', event => { if (String(event.message).includes('ResizeObserver')) seen.push('RO TRACE\n' + log.slice(-10).join('\n')); }, true);
    window.addEventListener('unhandledrejection', event => seen.push(`unhandledrejection: ${String(event.reason)}`));
  });
  return async () => [...errors, ...await page.evaluate(() => (window as any).__mbErrors as string[]).catch(() => [] as string[])];
}
const settle = (page: Page) => page.evaluate(() => new Promise<void>(done => setTimeout(() => requestAnimationFrame(() => requestAnimationFrame(() => done())), 500)));
/** Resize the window through the widths of the spec, scrolling the pane at each one. */
async function shake(page: Page, scroller: string) {
  for (const width of [1440, 900, 390, 1440]) {
    await page.setViewportSize({ width, height: width < 800 ? 844 : 900 });
    await settle(page);
    for (const top of [400, 1600, 3200, 0]) {
      await page.evaluate(([selector, y]) => { const view = document.querySelector(selector as string); if (view) view.scrollTop = y as number; else scrollTo(0, y as number); }, [scroller, top]);
      await page.waitForTimeout(80);
    }
    await page.mouse.move(Math.min(width / 2, 300), 500); await page.mouse.wheel(0, 1200); await settle(page);
  }
}

let browser;
try {
  browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM });
  // The owner often works with the assistant panel open beside the page: once closed, once open (over the page when narrow).
  for (const [theme, panel] of [['light', false], ['dark', true]] as const) {
    bench.service.displayPreferences.write({ values: { 'master-board.theme': theme } });
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: theme, locale: 'en-US' });
    await context.addInitScript(([value, open]) => { try {
      localStorage.setItem('master-board.theme', value as string); localStorage.setItem('master-board.locale', 'en');
      localStorage.setItem('master-board:companion', JSON.stringify({ open, lastProvider: 'claude' }));
    } catch { /* A sandboxed frame. */ } }, [theme, panel]);
    await context.route('**/*', route => (new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort()));
    const page = await context.newPage();
    page.setDefaultTimeout(20_000);
    const errors = await watch(page);

    // 1. The project's Audit tab: resize, scroll, then Work and back, twice.
    await page.goto(`${bench.base}/projects/${project.slug}`);
    await page.locator('.ph-tab[data-tab="home"][aria-selected="true"]').waitFor();
    await page.locator('.ph-audit iframe.pages-frame').waitFor();
    await settle(page);
    const tag = `${theme}${panel ? ', panel open' : ''}`;
    await shake(page, '.work-page');
    for (const width of [1440, 900, 390]) {
      await page.setViewportSize({ width, height: width < 800 ? 844 : 900 });
      for (let round = 0; round < 2; round++) {
        await page.locator('.ph-tab[data-tab="work"]').evaluate((tab: HTMLElement) => tab.click()); // A narrow window shows the panel over the page.
        await page.locator('.ph-tabpanel[data-tab="work"] [data-plan-section]').first().waitFor();
        await settle(page);
        await page.locator('.ph-tab[data-tab="home"]').evaluate((tab: HTMLElement) => tab.click());
        await page.locator('.ph-audit iframe.pages-frame').waitFor();
        await settle(page);
      }
    }
    await shake(page, '.work-page');
    console.error(`  ${tag}: audit done`);

    // 2. The native document: resize, scroll, open the Contents on a phone.
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${bench.base}/bibliotheque/wiki-resize`);
    await page.locator('.ndoc__title').waitFor();
    await page.locator('.nfigure__frame').waitFor();
    await settle(page);
    await shake(page, '.alibrary__reader');
    await page.setViewportSize({ width: 390, height: 844 });
    await settle(page);
    if (await page.locator('.ndoc-cbar__line').count()) { await page.locator('.ndoc-cbar__line').evaluate((line: HTMLElement) => line.click()); await settle(page); await page.keyboard.press('Escape'); }
    await page.setViewportSize({ width: 1440, height: 900 });
    await settle(page);
    console.error(`  ${tag}: document done`);

    // 3. A chat reply streams while the window resizes. The reader keeps the sent message near the top: its spacer under
    // the reply is sized while the reply grows (ConversationReader `positionMessageAnchor`).
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${bench.base}/agents/${encodeURIComponent(chat.id)}`);
    const input = page.locator('.nchat-composer textarea'), start = page.locator('.nchat-start--ready .btn--primary');
    await input.or(start).first().waitFor();
    if (await start.isVisible()) { await start.click(); await input.waitFor(); }
    await input.fill(`Synthetic question ${tag}.`);
    const next = bench.nextTurn();
    await page.locator('.nchat-composer .composer__send').click();
    const turn = await next;
    turn.stream(25, index => `Sentence ${index} of the synthetic reply goes on for a while.${index % 3 ? ' ' : '\n\n'}`);
    for (const width of [1440, 900, 390, 1440]) { await page.setViewportSize({ width, height: width < 800 ? 844 : 900 }); await page.waitForTimeout(700); }
    turn.finish();
    await page.locator('.nchat-stop').waitFor({ state: 'detached' });
    await settle(page);
    console.error(`  ${tag}: chat done`);

    await page.waitForTimeout(1200); // The reporter batches its POST.
    const found = await errors();
    const reports = bench.service.clientErrors.list();
    assert.deepEqual({ found, reports }, { found: [], reports: [] }, `client errors in ${tag}`);
    await context.close();
    console.error(`pass: ${tag}, zero client errors.`);
  }
  console.error('pass: resize-observer-loop.');
} finally { await browser?.close(); await content.close(); await bench.stop(); }
