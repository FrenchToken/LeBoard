import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright-core';
import { startArtifactContent } from '../../server/artifact-content';
import type { InputRequest, QuestionDocument } from '../../shared/attention';
import type { Ticket, TicketProject } from '../../shared/contracts';

/*
 * #384, step 2: a `ref` context block names a real object, and the Board draws it in the card's pane. One part per kind,
 * each with one ref in its own context: page-step, document, file-range, table-row, project, ticket. For each kind:
 * - the pane shows the object itself (the page at its step, the document section, the file lines, the CSV record, the
 *   project header, the ticket summary), never « Not found » and never a copy written by the agent;
 * - a click on the object's title opens it in the Board, and Back returns to the card on the same part with its draft.
 * A broken ref says « Not found ». The lines show with two dimmed lines around them, the CSV row in its table (owner, 18 Nov:
 * show the object where it lives). Synthetic data only. 2000×1100, then 1440, 900 and 390 px, light and dark.
 * node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/inbox-card-ref-384.ts --no-write [-- --out <directory>]
 */
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Run through scripts/chat-bench/run.ts.');
const outAt = process.argv.indexOf('--out');
const out = resolve(outAt >= 0 && process.argv[outAt + 1] ? process.argv[outAt + 1] : join(home, 'inbox-card-ref-384'));
mkdirSync(out, { recursive: true });
const { Bench } = await import('../chat-bench/server');
const bench = new Bench(); await bench.start(process.env.CHAT_BENCH_DIST!);
const worker = bench.chat('card-ref-384', 'Sample planner', 2);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
const content = await startArtifactContent(bench.service.artifacts, bench.service.pages);
const caller = { sessionId: worker.id, parent: worker.nativeId, toolUseId: 'synthetic-card-ref-384', attribution: 'confirmed-transcript' as const };

// The objects. A page with a step far down, a native document with a section, a project with a text file and a CSV, a ticket.
const pageHtml = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{margin:0;font:17px/1.5 system-ui,sans-serif}section{padding:24px}.filler{height:1600px}</style></head>
<body><section><h1>Sample entry page</h1></section><section class="filler"><p>Earlier parts.</p></section>
<section id="words" data-mb-step="words"><h2>In your words</h2><p>The sample answer, kept apart.</p></section></body></html>`;
bench.service.pages.publish({ id: 'sample-entry-page', title: 'Sample entry page', project: 'master-board', purpose: 'explain', origin: 'work', html: pageHtml } as never, { provider: 'claude', sessionId: worker.nativeId, path: null });
const bundle = join(home, 'sample-notes'); mkdirSync(bundle, { recursive: true });
writeFileSync(join(bundle, 'document.json'), JSON.stringify({ schema: 'master-board.document/1', lang: 'en', blocks: [
  { type: 'heading', id: 'idea', level: 2, text: 'The idea' }, { type: 'text', id: 'idea-text', markdown: 'One sample idea.' },
  { type: 'heading', id: 'words', level: 2, text: 'In your words' }, { type: 'text', id: 'words-text', markdown: 'Your sample answer, dated.' },
  { type: 'heading', id: 'lineage', level: 2, text: 'Lineage' }, { type: 'text', id: 'lineage-text', markdown: 'Three sample sources.' },
] }));
bench.service.artifacts.register({ schema: 'master-board.artifact/1', id: 'sample-notes', title: 'Sample notes', kind: 'explanation', summary: 'Sample notes.', document: 'document.json',
  project: 'master-board', links: [], questions: [], conceptIds: [], creator: null } as never, bundle);
const files = join(realpathSync(home), 'sample-files'); mkdirSync(files, { recursive: true });
writeFileSync(join(files, 'rules.md'), Array.from({ length: 20 }, (_, i) => `line ${i + 1}: sample rule ${i + 1}`).join('\n'));
writeFileSync(join(files, 'concepts.csv'), 'concept,state,seen\nSample score,seen,17/11\nSample agreement,never seen,\nSample interval,not tried,12/11\n');
const store = bench.service.store;
const project = store.workProjects.create('Sample wiki project', 'A synthetic project for references.');
const textLink = store.workProjects.addLink(project.id, { kind: 'file', ref: join(files, 'rules.md') }, 'owner');
const csvLink = store.workProjects.addLink(project.id, { kind: 'file', ref: join(files, 'concepts.csv') }, 'owner');
const now = new Date().toISOString(), statuses = ['To do', 'In progress', 'To validate', 'Done'];
const projects: TicketProject[] = [{ id: 'sample:project', title: 'Sample project', number: 1, url: '', statuses, available: true }];
const ticket: Ticket = { id: 'github:I_ref384', externalId: 'I_ref384', number: 61, title: 'Sample wiki: keep your own words apart', body: 'Synthetic.', status: 'Ouvert', source: 'github',
  repository: 'example/sample', url: 'https://github.com/example/sample/issues/61', labels: [], assignees: [], updatedAt: now,
  threadIds: [], issueState: 'open', aliases: [], projects: [{ projectId: 'sample:project', itemId: 'item:61', status: 'In progress' }] } as Ticket;
bench.service.github.get = bench.service.github.forView = async () => ({ project: { title: 'example/sample', repository: 'example/sample', url: null }, projects, tickets: [ticket],
  statuses, fetchedAt: now, stale: false, repositoryCoverage: { complete: true, projectsComplete: true, total: 1, warning: null } }) as any;
bench.service.work.mutate({ action: 'start', requestId: randomUUID(), assignmentId: randomUUID(), expectedRevision: 0, ticket: ticket.id, role: 'implementer' } as never, { kind: 'agent', sessionId: worker.id, ref: 'synthetic' }, ticket);

const ref = (kind: string, value: string, range?: string) => [{ type: 'ref', kind, ref: value, ...(range ? { range } : {}) }];
const two = [{ id: 'a', label: 'Keep it' }, { id: 'b', label: 'Change it' }];
const card = bench.service.attention.ask(caller, { requestId: randomUUID(), document: { schema: 'board.question/1', format: 'choose', purpose: 'decision', subject: 'other',
  title: 'Six sample references', ask: 'Six sample references.', comesFrom: 'Goal: a sample wiki.', standsNow: 'Part: references in a card.', accepts: { text: true },
  parts: [
    { id: 'page', ask: 'Keep the sample page step?', options: two, context: ref('page-step', 'sample-entry-page', 'words') },
    { id: 'doc', ask: 'Keep the sample section?', options: two, context: ref('document', 'sample-notes', 'words') },
    { id: 'file', ask: 'Keep the sample rules?', options: two, context: ref('file-range', `${project.id}/${textLink.linkId}`, '3-5') },
    { id: 'row', ask: 'Keep the sample concept?', options: two, context: ref('table-row', `${project.id}/${csvLink.linkId}`, '2') },
    { id: 'project', ask: 'Keep the sample project?', options: two, context: ref('project', project.id) },
    { id: 'ticket', ask: 'Keep the sample ticket?', options: two, context: ref('ticket', 'example/sample#61') },
    { id: 'broken', ask: 'Keep the missing page?', options: two, context: ref('page-step', 'sample-missing-page') },
  ] } as QuestionDocument });

// #395: a page-step ref pinned to version 1 of a page that has a version 2 shows version 1 and says a newer one exists.
const pinnedHtml = (n: number) => pageHtml.replace('Sample entry page</h1>', `Sample pinned page, version ${n}</h1>`);
for (const n of [1, 2]) bench.service.pages.publish({ id: 'sample-pinned-page', title: 'Sample pinned page', project: 'master-board', purpose: 'explain', origin: 'work', html: pinnedHtml(n) } as never, { provider: 'claude', sessionId: worker.nativeId, path: null });
const pinnedCard = bench.service.attention.ask(caller, { requestId: randomUUID(), document: { schema: 'board.question/1', format: 'choose', purpose: 'decision', subject: 'other',
  title: 'A pinned sample page', ask: 'Keep the pinned sample step?', comesFrom: 'Goal: a sample verdict on version 1.', standsNow: 'Part: a pinned reference.', accepts: { text: true },
  options: two, context: ref('page-step', 'sample-pinned-page@1', 'words') } as QuestionDocument });

// What each kind must show, and where its title leads.
const kinds: { part: string; kind: string; shows: RegExp; path: RegExp }[] = [
  { part: 'page', kind: 'page-step', shows: /Sample entry page/, path: /^\/artifacts\/sample-entry-page/ },
  { part: 'doc', kind: 'document', shows: /Your sample answer, dated\./, path: /^\/bibliotheque\/sample-notes/ },
  { part: 'file', kind: 'file-range', shows: /line 1: sample rule 1[\s\S]*line 3: sample rule 3[\s\S]*line 5: sample rule 5[\s\S]*line 7: sample rule 7/, path: /^\/projects\// },
  { part: 'row', kind: 'table-row', shows: /concept[\s\S]*state[\s\S]*seen[\s\S]*Sample score[\s\S]*Sample agreement[\s\S]*never seen[\s\S]*Sample interval/, path: /^\/projects\// },
  { part: 'project', kind: 'project', shows: /A synthetic project for references\./, path: /^\/projects\// },
  { part: 'ticket', kind: 'ticket', shows: /Sample wiki: keep your own words apart/, path: /^\/tickets\/github%3AI_ref384/ },
];

async function open(page: Page, r: InputRequest) {
  await page.goto(`${bench.base}/inbox/${encodeURIComponent(r.id)}`);
  await page.locator(`.inbox-document[data-question="${r.id}"] .inbox-question`).waitFor({ timeout: 15000 });
  await page.waitForTimeout(500);
}
const goTo = async (page: Page, index: number) => { await page.locator('.inbox-stepper').getByRole('button', { name: new RegExp(`^${index + 1}\\.`) }).click(); await page.waitForTimeout(400); };
const frame = (page: Page, kind: string) => page.locator(`.inbox-document .card-ref[data-kind="${kind}"]:visible`).first();

let browser: Browser | undefined;
try {
  browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM, args: ['--use-mock-keychain', '--password-store=basic', '--no-first-run', '--no-default-browser-check'] });
  for (const [width, theme, height = 900, view = 'list'] of [[2000, 'light', 1100], [2000, 'dark', 1100, 'card'], [1440, 'light'], [1440, 'dark'], [900, 'light'], [900, 'dark'], [390, 'light'], [390, 'dark']] as const) {
    // 2000 px with the list folded: the pane is about 1650 px wide, as on his own window.
    bench.resetDisplay({ 'master-board:inbox-view': view });
    const context = await browser.newContext({ viewport: { width, height }, colorScheme: theme });
    await context.addInitScript('globalThis.__name = value => value;');
    await context.addInitScript(({ theme }) => { try { localStorage.setItem('master-board.locale', 'en'); localStorage.setItem('master-board.theme', theme); } catch {} }, { theme });
    const page = await context.newPage(), errors: string[] = []; page.on('pageerror', e => errors.push(e.message));
    const at = `${width}-${theme}${view === 'card' ? '-card' : ''}`, wide = width >= 1100;
    await open(page, card);
    for (const [i, k] of kinds.entries()) {
      await goTo(page, i);
      const ref = frame(page, k.kind);
      await page.waitForFunction(kind => document.querySelector(`.inbox-document .card-ref[data-kind="${kind}"]`)?.getAttribute('data-state') !== 'loading', k.kind, { timeout: 15000 });
      assert.equal(await ref.getAttribute('data-state'), 'ready', `${at} ${k.kind}: the object is found`);
      if (wide) assert.equal(await page.locator(`.inbox-document > .inbox-page-pane .card-ref[data-kind="${k.kind}"]`).count(), 1, `${at} ${k.kind}: the object is in the pane`);
      if (k.kind === 'page-step') {
        const pageFrame = await (async () => { for (let n = 0; n < 60; n++) { const f = page.frames().find(f => f.url().includes('/pages/sample-entry-page/')); if (f) return f; await page.waitForTimeout(100); } return null; })();
        assert.ok(pageFrame, `${at}: the page is drawn in the card`);
        await pageFrame!.locator('#words').waitFor();
        await page.waitForTimeout(600);
        const seen = await page.evaluate(() => { const box = document.querySelector<HTMLElement>('.card-ref:not([hidden]) .card-ref__page'); return box ? box.scrollTop : -1; });
        assert.ok(seen > 200, `${at}: the page opens at its step, far down the page (${seen})`);
      } else assert.match(await ref.innerText(), k.shows, `${at} ${k.kind}: the object itself shows`);
      // Where it lives (owner, 18 Nov): the lines with two dimmed lines around, true numbers; the row in its table.
      if (k.kind === 'file-range') assert.deepEqual(await ref.locator('.card-ref__lines > span').evaluateAll(spans => spans.map(s => `${s.getAttribute('data-line')}:${s.className}`)),
        ['1:is-around', '2:is-around', '3:is-in', '4:is-in', '5:is-in', '6:is-around', '7:is-around'], `${at}: the range with two lines of context each side`);
      if (k.kind === 'table-row') {
        assert.deepEqual(await ref.locator('thead th').allInnerTexts(), ['#', 'concept', 'state', 'seen'], `${at}: the table's real header`);
        assert.deepEqual(await ref.locator('tbody tr').evaluateAll(rows => rows.map(r => `${r.querySelector('th')?.textContent}:${r.className}`)), ['1:is-around', '2:is-in', '3:is-around'], `${at}: the row lit, its neighbours dimmed`);
      }
      await page.screenshot({ path: join(out, `${k.kind}-${at}.png`) });
      if (at === '2000-light') {
        // A click opens the object; Back returns to the card, on this part, with its draft.
        await page.locator('.inbox-document .qopts__item').filter({ hasText: 'Change it' }).click(); await page.waitForTimeout(500);
        await ref.locator('.card-ref__open').click();
        await page.waitForFunction(() => !location.pathname.startsWith('/inbox'), undefined, { timeout: 10000 });
        assert.match(await page.evaluate(() => location.pathname), k.path, `${k.kind}: the title opens the object`);
        await page.goBack(); await page.locator(`.inbox-document[data-question="${card.id}"] .inbox-question`).waitFor({ timeout: 15000 }); await page.waitForTimeout(500);
        assert.equal(await page.locator('.inbox-stepper__count').innerText(), `${i + 1}/7`, `${k.kind}: Back returns to the same part`);
        assert.equal(await page.locator('.inbox-document .qopts__item.is-checked').innerText().then(t => t.includes('Change it')), true, `${k.kind}: the draft is kept`);
      }
    }
    await goTo(page, 6);
    await page.waitForFunction(() => document.querySelector('.inbox-document .card-ref[data-kind="page-step"]')?.getAttribute('data-state') === 'missing', undefined, { timeout: 15000 });
    assert.match(await frame(page, 'page-step').innerText(), /Not found/, `${at}: a broken ref says « Not found »`);
    assert.deepEqual(errors, [], `${at}: no page errors`);
    await context.close();
  }
  {
    // #395: the pinned version, at 2000 px, light.
    bench.resetDisplay({ 'master-board:inbox-view': 'list' });
    const context = await browser.newContext({ viewport: { width: 2000, height: 1100 }, colorScheme: 'light' });
    await context.addInitScript('globalThis.__name = value => value;');
    await context.addInitScript(() => { try { localStorage.setItem('master-board.locale', 'en'); } catch {} });
    const page = await context.newPage(), errors: string[] = []; page.on('pageerror', e => errors.push(e.message));
    await open(page, pinnedCard);
    await page.waitForFunction(() => document.querySelector('.inbox-document .card-ref[data-kind="page-step"]')?.getAttribute('data-state') === 'ready', undefined, { timeout: 15000 });
    const pinned = frame(page, 'page-step');
    assert.match(await pinned.locator('.card-ref__version').innerText(), /^v1 · a newer version exists · Open the newest$/, 'pinned: a quiet line says a newer version exists');
    assert.equal(await pinned.locator('.card-ref__version a').getAttribute('href'), '/artifacts/sample-pinned-page#words', 'pinned: the link opens the newest');
    assert.equal(await pinned.locator('.card-ref__open').getAttribute('href'), '/artifacts/sample-pinned-page?v=1#words', 'pinned: the title opens version 1');
    const pinnedFrame = await (async () => { for (let n = 0; n < 60; n++) { const f = page.frames().find(f => f.url().includes('/pages/sample-pinned-page/')); if (f) return f; await page.waitForTimeout(100); } return null; })();
    assert.ok(pinnedFrame && /\/pages\/sample-pinned-page\/1(?:[?#/]|$)/.test(pinnedFrame.url()), `pinned: version 1 is drawn (${pinnedFrame?.url()})`);
    assert.match(await pinnedFrame!.locator('h1').innerText(), /version 1/, 'pinned: the frame holds version 1');
    await page.screenshot({ path: join(out, 'page-step-pinned-2000-light.png') });
    assert.deepEqual(errors, [], 'pinned: no page errors');
    await context.close();
  }
  console.log(`inbox-card-ref-384: ok · captures in ${out}`);
} finally {
  await browser?.close(); await content.close();
  await bench.stop();
}
