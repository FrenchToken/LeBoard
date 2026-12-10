import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright-core';
import type { CalendarDefinition, CalendarEvent, CalendarSnapshot } from '../../shared/calendar';

// Run only with: node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/calendar-block-link-446.ts --no-write -- --out <dir> [--baseline]
// #446: a calendar block opens the Board object its notes name (« OÙ : »). The calendar is a routed synthetic snapshot:
// invented Mac calendar blocks, never the owner's calendar, and the real bridge app is never opened.
// `--baseline` (on main, before the change) takes the same captures and asserts nothing new.
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Run under scripts/chat-bench/run.ts.');
const outAt = process.argv.indexOf('--out');
const out = resolve(outAt >= 0 ? process.argv[outAt + 1] : '.local/e2e/calendar-block-link-446');
const baseline = process.argv.includes('--baseline');
mkdirSync(out, { recursive: true });
const { Bench } = await import('../chat-bench/server');
const bench = new Bench();
await bench.start(process.env.CHAT_BENCH_DIST!);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));

const errors: string[] = [];
let checks = 0;
function check(value: unknown, message: string) { if (baseline) return; assert.ok(value, message); checks++; }

const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Paris' }).format(new Date());
const at = (time: string) => {
  const offset = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Paris', timeZoneName: 'longOffset' }).formatToParts(new Date(`${day}T12:00:00Z`))
    .find(part => part.type === 'timeZoneName')!.value.replace('GMT', '') || '+00:00';
  return `${day}T${time}:00${offset}`;
};
const calendar: CalendarDefinition = { id: 'eventkit:demo', source: 'eventkit', title: 'Calendrier démo', account: null, color: '#3b82f6', enabled: true, agentAccess: 'busy' };

function block(id: string, title: string, start: string, end: string, detail: string | null): CalendarEvent {
  return { id: `eventkit:${id}`, calendarId: calendar.id, source: 'eventkit', title, start: at(start), end: at(end), allDay: false, due: null, type: null,
    state: 'planned', sourceState: null, link: null, ...(detail ? { detail } : {}), revision: id, editableBy: [], editableFields: [], reminders: [],
    provenance: { sourceId: calendar.id, label: 'Calendrier', observedAt: new Date().toISOString(), conversationId: null, messageId: null, commandId: null },
    externalLink: null };
}

const browser: Browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM, args: ['--use-mock-keychain', '--password-store=basic', '--no-first-run', '--no-default-browser-check'] });
try {
  // A demo project in the bench, so « Ouvrir » lands on a real project Home.
  const client = await (await import('playwright-core')).request.newContext({ baseURL: bench.base });
  const created = await client.post('/api/work/projects', { data: { title: 'Projet démo' }, headers: { 'X-Master-Board-Action': 'local', Origin: bench.base } });
  assert.ok(created.ok(), `project created: ${created.status()} ${await created.text()}`);
  const project = await created.json() as { id: string; slug?: string };
  await client.dispose();
  const projectPath = `/projects/${encodeURIComponent(project.slug || project.id)}`;

  const events = [
    block('network', 'NETWORK · Écrire à deux contacts', '15:00', '15:30',
      `1. Ouvrir la liste des contacts\n2. Écrire deux messages courts\n3. Noter les réponses\nOÙ : http://127.0.0.1:47831${projectPath}`),
    block('learn', 'LEARN · Relire le chapitre 3', '10:00', '11:00', 'Relire les pages 40 à 52.\nOÙ : https://example.com/chapitre-3'),
    block('admin', 'ADMIN · Classer les reçus', '17:00', '17:30', 'Classer les reçus du mois dans le dossier.'),
  ];

  async function open(width: number, theme: 'light' | 'dark', mode: 'jour' | 'semaine') {
    const context = await browser.newContext({ viewport: { width, height: 900 }, colorScheme: theme, reducedMotion: 'reduce' });
    await context.addInitScript(() => { try { localStorage.setItem('master-board.locale', 'fr'); } catch { /* sandboxed frame */ } });
    const page = await context.newPage(); page.on('pageerror', error => errors.push(error.message));
    await page.route(url => url.pathname === '/api/calendar', async route => {
      const real = await (await route.fetch()).json() as CalendarSnapshot;
      await route.fulfill({ json: { ...real, events: [...real.events.filter(event => event.source !== 'eventkit'), ...events],
        settings: { ...real.settings, calendars: [...real.settings.calendars, calendar] } } });
    });
    await page.goto(`${bench.base}/calendrier?${mode === 'jour' ? 'vue=jour&' : ''}date=${day}`);
    await page.locator('.fc-event', { hasText: 'Écrire à deux contacts' }).first().waitFor();
    await page.evaluate(async () => { await document.fonts.ready; });
    return { context, page };
  }
  const scroller = (page: Page) => page.locator('.fc-timegrid-body').locator('xpath=ancestor::div[contains(@class,"fc-scroller")][1]');
  const shot = (page: Page, name: string) => page.screenshot({ path: join(out, `${name}.png`) });

  for (const width of [1440, 900]) for (const theme of ['light', 'dark'] as const) {
    const { context, page } = await open(width, theme, 'jour');
    await page.locator('.fc-event', { hasText: 'Écrire à deux contacts' }).first().click();
    const panel = page.locator('.cal__panel .cal-panel');
    await panel.waitFor();
    await page.waitForTimeout(150);
    await shot(page, `day-${width}-${theme}`);
    await panel.screenshot({ path: join(out, `day-${width}-${theme}-panel.png`) });
    const go = panel.locator('.cal-panel__go');
    if (!baseline) {
      check(await go.getByRole('link', { name: 'Ouvrir' }).count() === 1, `${width} ${theme}: one « Ouvrir »`);
      check((await go.getAttribute('data-block-target')) === projectPath, `${width} ${theme}: « Ouvrir » goes to ${projectPath}`);
      check((await panel.locator('.cal-panel__notes').textContent())!.includes('Écrire deux messages courts'), `${width} ${theme}: the notes are shown`);
    }
    check(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `${width} ${theme}: no page overflow`);
    const fontSizes = await panel.locator('.cal-panel__go, .cal-panel__notes').evaluateAll(nodes => nodes.flatMap(node => [...node.querySelectorAll('*')])
      .filter(node => node.textContent?.trim()).map(node => parseFloat(getComputedStyle(node).fontSize)));
    check(fontSizes.every(size => size >= 14), `${width} ${theme}: no text under 14 px (${Math.min(...fontSizes)})`);
    await context.close();
  }

  // Ouvrir, then Back: the same day, the same block open, the same scroll.
  {
    const { context, page } = await open(1440, 'light', 'jour');
    await page.waitForTimeout(500);
    await scroller(page).evaluate(node => { node.scrollTop = 420; });
    await page.waitForTimeout(300);
    const top = await scroller(page).evaluate(node => node.scrollTop);
    await page.locator('.fc-event', { hasText: 'Écrire à deux contacts' }).first().click();
    const panel = page.locator('.cal__panel .cal-panel');
    await panel.waitFor();
    const windowY = await page.evaluate(() => scrollY);
    await page.waitForTimeout(300);
    // Principle 2: the click opens the panel and moves nothing. Before #446 the grid jumped back to 07:30.
    const clicked = await scroller(page).evaluate(node => node.scrollTop);
    console.log(`grid scroll before and after a block click: ${top} → ${clicked} px`);
    check(Math.abs(clicked - top) <= 2, 'a block click keeps the grid scroll');
    if (!baseline) {
      await panel.getByRole('link', { name: 'Ouvrir' }).click();
      await page.waitForURL(url => url.pathname === projectPath);
      check(true, 'Ouvrir opens the project Home');
      await page.waitForTimeout(300);
      await shot(page, 'opened-project-1440-light');
      await page.goBack();
      await page.waitForURL(url => url.pathname === '/calendrier');
      check(new URL(page.url()).searchParams.get('date') === day, `Back returns to the same day (${page.url()})`);
      await panel.waitFor();
      check((await panel.locator('.cal-panel__title').textContent())!.includes('Écrire à deux contacts'), 'Back shows the same block');
      await page.waitForTimeout(300);
      const after = await scroller(page).evaluate(node => node.scrollTop);
      check(Math.abs(after - top) <= 2, `Back keeps the grid scroll (${top} → ${after})`);
      check(await page.evaluate(() => scrollY) === windowY, 'the window did not scroll');
    }
    await context.close();
  }

  // An outside address and no link: no « Ouvrir », the quiet line, the address as text only.
  {
    const { context, page } = await open(1440, 'light', 'jour');
    const panel = page.locator('.cal__panel .cal-panel');
    await page.locator('.fc-event', { hasText: 'Relire le chapitre 3' }).first().click();
    await panel.waitFor();
    await page.waitForTimeout(150);
    await panel.screenshot({ path: join(out, 'day-1440-light-outside-panel.png') });
    if (!baseline) {
      check(await panel.locator('.cal-panel__go').getByRole('link').count() === 0, 'outside: no « Ouvrir »');
      check((await panel.locator('.cal-panel__go').textContent())!.includes('Aucun lien vers le Board'), 'outside: the quiet line');
      check(await panel.locator('a[href^="https://example.com"]').count() === 0, 'outside: the address is never a link');
    }
    await page.locator('.fc-event', { hasText: 'Classer les reçus' }).first().click();
    await page.waitForTimeout(150);
    await panel.screenshot({ path: join(out, 'day-1440-light-none-panel.png') });
    if (!baseline) check((await panel.locator('.cal-panel__go').textContent())!.trim() === 'Aucun lien vers le Board', 'no link: the quiet line only');
    await context.close();
  }

  // Week view: the same panel.
  for (const theme of ['light', 'dark'] as const) {
    const { context, page } = await open(1440, theme, 'semaine');
    await page.locator('.fc-event', { hasText: 'Écrire à deux contacts' }).first().click();
    const panel = page.locator('.cal__panel .cal-panel');
    await panel.waitFor();
    await page.waitForTimeout(150);
    await shot(page, `week-1440-${theme}`);
    if (!baseline) check(await panel.getByRole('link', { name: 'Ouvrir' }).count() === 1, `week ${theme}: « Ouvrir »`);
    await context.close();
  }
  check(errors.length === 0, `no browser errors: ${errors.join(' | ')}`);
  console.log(`Calendar block link (#446)${baseline ? ' baseline' : ''}: ${checks} assertions passed; captures in ${out}.`);
} finally { await browser.close(); await bench.stop(); }
