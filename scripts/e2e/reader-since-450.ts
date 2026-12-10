import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, type Page } from 'playwright-core';

/*
 * #450 part 4 (a page read before shows what is new since then). Synthetic data only, in the launcher's temporary
 * HOME; no real Board, jobs or native agents.
 *   node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/reader-since-450.ts --no-write -- --out <dir> [--before]
 * --before runs on the base build: the same data and captures, without the #450 assertions.
 * Each case: a page of three sections, republished once and read at version 2, then republished with two new sections.
 * Real clicks: in Artifacts and on a project's Home tab, the two new sections say « Nouveau depuis ta lecture du
 * <date> », the line above the page counts them, « Reprendre ici » scrolls to the first one, and opening the page (which
 * marks it read) keeps the marks. Captures at 1440 and 900, light and dark, in French.
 */

const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_DATA_DIR !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Use the guarded chat-bench launcher.');
const before = process.argv.includes('--before');
const outAt = process.argv.indexOf('--out');
const out = resolve(outAt > 0 ? process.argv[outAt + 1] : '.local/e2e/reader-since-450');
const prefix = before ? 'before' : 'after';
mkdirSync(out, { recursive: true });

const { Bench } = await import('../chat-bench/server');
const bench = new Bench();
bench.config = { sessionRoots: [], personal: { agentsEnabled: false, liveRoles: [], reader: { enabled: false } }, projects: [] } as never;
await bench.start(process.env.CHAT_BENCH_DIST!);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
assert.notEqual(new URL(bench.base).port, '47831', 'never the real Board');
const { startArtifactContent } = await import('../../server/artifact-content');
const content = await startArtifactContent(bench.service.artifacts, bench.service.pages);
const service = bench.service, store = service.store;
const AGENT = randomUUID();
const NAMES = ['Pourquoi ce projet', 'Ce qui existe', 'Les options', 'Le choix', 'Le plan daté'];
const html = (n: number) => `<!doctype html><html lang="fr"><head><meta name="viewport" content="width=device-width"><style>body{font:17px/1.55 system-ui;margin:0;padding:20px 24px}@media (max-width:600px){body{padding:20px 16px}}h1{font-size:28px}section{min-height:520px}</style></head><body>`
  + `<h1>Audit synthétique du banc d'évaluation</h1><p>Une page lue en partie, puis enrichie.</p>`
  + NAMES.slice(0, n).map((name, i) => `<section id="s${i + 1}"><h2>${i + 1}. ${name}</h2><p>Texte synthétique de la partie ${i + 1}.</p></section>`).join('') + '</body></html>';
/** A page he read at version 2, then republished with two new sections (version 3). */
function readThenGrown(title: string) {
  const meta = { title, project: 'none', purpose: 'explain', origin: 'work', reason: 'asked' } as const;
  const first = service.pages.publish({ ...meta, html: html(3) } as never, { provider: 'claude', sessionId: AGENT, path: null });
  service.pages.publish({ ...meta, id: first.id, html: html(3).replace('partie 1.', 'partie 1, relue.') } as never, { provider: 'claude', sessionId: AGENT, path: null });
  service.pages.markRead(first.id, 2);
  service.pages.publish({ ...meta, id: first.id, html: html(5).replace('partie 1.', 'partie 1, relue.'), note: 'Ajouté les parties 4 et 5' } as never, { provider: 'claude', sessionId: AGENT, path: null });
  return first.id;
}

const browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM });
const step = (label: string) => console.error('step', label);
let checks = 0;
const ok = (value: unknown, message: string) => { assert.ok(value, message); checks++; };
const eq = <T>(actual: T, expected: T, message: string) => { assert.deepEqual(actual, expected, message); checks++; };
const captures: string[] = [];
async function open(width: number, theme: 'light' | 'dark', path: string) {
  service.displayPreferences.write({ values: { 'master-board.theme': theme } });
  const context = await browser.newContext({ viewport: { width, height: 1000 }, colorScheme: theme, locale: 'fr-FR', deviceScaleFactor: 1 });
  await context.addInitScript(value => { try { localStorage.setItem('master-board.theme', value); localStorage.setItem('master-board.locale', 'fr'); } catch { /* A sandboxed frame. */ } }, theme);
  await context.route('**/*', route => (new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort()));
  const page = await context.newPage();
  page.setDefaultTimeout(20_000);
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(`${bench.base}${path}`);
  return { context, page, errors };
}
const frame = (page: Page) => page.frameLocator('iframe.pages-frame').first();
/** The y of a section's top on screen. In document mode (#312) the page answers rects as if it scrolled: rect + scrollY is its own y. */
const sectionY = async (page: Page, id: string) => {
  const frameTop = (await page.locator('iframe.pages-frame').first().boundingBox())!.y;
  return frameTop + await frame(page).locator(`#${id}`).evaluate(el => (el.parentElement?.hasAttribute('data-mb-fold') ? el.parentElement : el).getBoundingClientRect().top + window.scrollY);
};
async function check(page: Page, tag: string, where: string) {
  const line = page.locator('[data-resume]');
  await line.waitFor();
  const text = (await line.innerText()).replace(/\s+/g, ' ');
  ok(/^2 sections nouvelles depuis ta lecture du \d{1,2} \S+/.test(text), `${tag} ${where}: the line counts the two new sections and names the day (${text})`);
  await frame(page).locator('#s4[data-mb-state="new"]').waitFor();
  eq(await frame(page).locator('section[data-mb-state="new"]').evaluateAll(els => els.map(el => el.id)), ['s4', 's5'], `${tag} ${where}: the two added sections are marked, and only them`);
  const mark = (await frame(page).locator('[data-mb-fold][data-mb-state="new"] > summary').first().innerText()).trim();
  ok(/^Nouveau depuis ta lecture du \d{1,2} \S+/.test(mark), `${tag} ${where}: the mark says « Nouveau depuis ta lecture du <date> » (${mark})`);
  ok(await frame(page).locator('#s1[data-mb-state="new"]').count() === 0, `${tag} ${where}: a section he read unchanged is not marked`);
  const small = await line.evaluate(el => [...el.querySelectorAll('*'), el].filter(node => node.textContent!.trim() && parseFloat(getComputedStyle(node).fontSize) < 14).length);
  eq(small, 0, `${tag} ${where}: no text under 14 px in the line`);
  const lineBox = (await line.boundingBox())!;
  const below = await sectionY(page, 's4');
  ok(below > 1000, `${tag} ${where}: the first new section starts below the window (${Math.round(below)})`);
  await line.getByRole('button').click();
  await page.waitForTimeout(1200);
  const landed = await sectionY(page, 's4');
  ok(landed > 0 && landed < 360, `${tag} ${where}: « Reprendre ici » brings the first new section to the top (${Math.round(landed)})`);
  ok(Math.abs((await line.boundingBox())!.x - lineBox.x) < 1, `${tag} ${where}: the line keeps its left edge`);
  await page.waitForTimeout(400);
  ok(await frame(page).locator('#s4[data-mb-state="new"]').count() === 1, `${tag} ${where}: the marks stay after the page is marked read`);
}

try {
  for (const [theme, width] of [['light', 1440], ['dark', 1440], ['light', 900], ['dark', 900]] as const) {
    const tag = `${width}-${theme}`;
    step(`${tag} artifacts`);
    const id = readThenGrown(`Audit synthétique ${tag}`);
    const reader = await open(width, theme, `/artifacts/${id}`);
    await reader.page.locator('iframe.pages-frame').first().waitFor();
    await reader.page.waitForTimeout(1500);
    const file = join(out, `${prefix}-artifact-${tag}.png`);
    await reader.page.screenshot({ path: file }); captures.push(file);
    if (!before) {
      // The marks survive his return: opening marked version 3 read, and a reload shows the same line.
      await reader.page.locator('[data-resume]').waitFor();
      await reader.page.reload();
      await reader.page.locator('iframe.pages-frame').first().waitFor();
      await reader.page.locator('[data-resume]').waitFor();
      ok(/^2 sections nouvelles/.test(await reader.page.locator('[data-resume]').innerText()), `${tag} artifacts: after a reload the line and the marks are still there`);
      await reader.page.waitForTimeout(1200);
      if (width === 1440) {
        // The « Sommaire » column marks the two new sections with a dot; a click on one jumps there.
        const rail = reader.page.locator('.page-outline__rail');
        await rail.locator('.page-outline__item[data-new]').first().waitFor();
        eq(await rail.locator('.page-outline__item[data-new]').evaluateAll(els => els.map(el => el.textContent!.replace(' · Nouveau', '').trim())), ['4. Le choix', '5. Le plan daté'], `${tag}: the contents mark the two new sections, and only them`);
        eq(await rail.locator('.page-outline__item:not([data-new]) .page-outline__new').count(), 0, `${tag}: no dot on a section he read`);
        await rail.locator('.page-outline__item[data-new]').nth(1).click();
        await reader.page.waitForTimeout(1200);
        const at = await sectionY(reader.page, 's5');
        ok(at > 0 && at < 360, `${tag}: a click on a marked section jumps there (${Math.round(at)})`);
        await rail.locator('.page-outline__item').first().click();
        await reader.page.waitForTimeout(1200);
      }
      await check(reader.page, tag, 'artifacts');
      if (width === 1440 && theme === 'light') { const after = join(out, `${prefix}-artifact-resumed-${tag}.png`); await reader.page.screenshot({ path: after }); captures.push(after); }
    }
    ok(!reader.errors.length, `${tag} artifacts: no JavaScript errors ${JSON.stringify(reader.errors)}`);
    await reader.context.close();

    step(`${tag} project home`);
    const pageId = readThenGrown(`Accueil synthétique ${tag}`);
    const project = store.workProjects.create(`Projet synthétique ${tag}`);
    store.workProjects.addLink(project.id, { kind: 'page', ref: pageId }, `claude:${AGENT}`);
    // The page Accueil shows: `setHome` once #452 (two slots) is in the tree, the one slot (`setAudit`) before it.
    const slots = store.workProjects as unknown as { setHome?: (id: string, page: string, by: string) => unknown; setAudit: (id: string, page: string, by: string) => unknown };
    (slots.setHome ?? slots.setAudit).call(store.workProjects, project.id, pageId, `claude:${AGENT}`);
    const ph = await open(width, theme, `/projects/${project.slug}`);
    await ph.page.locator('.ph-tabpanel iframe.pages-frame').waitFor();
    await ph.page.waitForTimeout(1500);
    const shot = join(out, `${prefix}-project-${tag}.png`);
    await ph.page.screenshot({ path: shot }); captures.push(shot);
    if (!before) {
      // Accueil → Work → Accueil, then a reload: the marks stay (owner's case, 18 Nov).
      await ph.page.locator('[data-resume]').waitFor();
      await ph.page.locator('.ph-tab[data-tab="work"]').click();
      await ph.page.locator('.ph-tabpanel[data-tab="work"]').waitFor();
      await ph.page.locator('.ph-tab[data-tab="home"]').click();
      await ph.page.locator('.ph-tabpanel iframe.pages-frame').waitFor();
      await ph.page.locator('[data-resume]').waitFor();
      ok(true, `${tag} project: the line is back after Accueil → Work → Accueil`); 
      await ph.page.reload();
      await ph.page.locator('.ph-tabpanel iframe.pages-frame').waitFor();
      await ph.page.locator('[data-resume]').waitFor();
      ok(true, `${tag} project: the line is back after a reload`);
      await ph.page.waitForTimeout(1200);
      await check(ph.page, tag, 'project Home');
      // He reaches the end of the page: the next opening has nothing new.
      for (let i = 0; i < 8; i++) { await ph.page.mouse.move(width - 300, 600); await ph.page.mouse.wheel(0, 1500); await ph.page.waitForTimeout(150); }
      await ph.page.waitForTimeout(2500);
      await ph.page.reload();
      await ph.page.locator('.ph-tabpanel iframe.pages-frame').waitFor();
      await ph.page.waitForTimeout(1500);
      eq(await ph.page.locator('[data-resume]').count(), 0, `${tag} project: after he reached the end, the next opening shows no line`);
      eq(await frame(ph.page).locator('[data-mb-state="new"]').count(), 0, `${tag} project: and no mark`);
    }
    ok(!ph.errors.length, `${tag} project: no JavaScript errors ${JSON.stringify(ph.errors)}`);
    await ph.context.close();
  }

  if (!before) {
    step('« Lu » at the end of the page drops the marks');
    const id = readThenGrown('Audit marqué lu');
    const { context, page } = await open(1440, 'light', `/artifacts/${id}`);
    await page.locator('[data-resume]').waitFor();
    const response = await page.evaluate(async ({ base, id }) => (await fetch(`${base}/api/page-record/read`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-master-board-action': 'local' }, body: JSON.stringify({ key: `page:${id}`, version: '3', read: true }) })).status, { base: bench.base, id });
    eq(response, 200, 'the page record takes « Lu »');
    await page.reload();
    await page.locator('iframe.pages-frame').first().waitFor();
    await page.waitForTimeout(1500);
    eq(await page.locator('[data-resume]').count(), 0, 'after « Lu », no line on the next opening');
    await context.close();
  }

  if (!before) {
    step('a page never read and a page read at its latest version show no line');
    const fresh = service.pages.publish({ title: 'Jamais lue', html: html(5), project: 'none', purpose: 'explain', origin: 'work', reason: 'asked' } as never, { provider: 'claude', sessionId: AGENT, path: null });
    const { context, page } = await open(1440, 'light', `/artifacts/${fresh.id}`);
    await page.locator('iframe.pages-frame').first().waitFor();
    await page.waitForTimeout(1200);
    eq(await page.locator('[data-resume]').count(), 0, 'a page never read: no line, no mark');
    await page.reload();
    await page.locator('iframe.pages-frame').first().waitFor();
    await page.waitForTimeout(1200);
    eq(await page.locator('[data-resume]').count(), 0, 'read at its latest version: no line');
    await context.close();
  }
  console.log(JSON.stringify({ ok: true, checks, captures }, null, 1));
} finally { await browser.close(); await content.close(); await bench.stop(); }
