import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, type BrowserContext, type Page } from 'playwright-core';
import { startArtifactContent } from '../../server/artifact-content';
import { parisDay, parisTime } from '../../server/calendar-validation';
import type { CalendarEvent } from '../../shared/calendar';
import type { LibraryTreeView } from '../../shared/library';
import type { LearningSkill, LearningSnapshot } from '../../shared/personal';
import type { TodaySnapshot } from '../../shared/today';
import { demoLearning } from '../../server/personal';

/*
 * #398, Learn, Calendar, Today, documents and observer mode, on synthetic data in a temporary home. At 1440×900 and
 * 2000×1100:
 * 3. A GET with `observer=1` never fails validation (knowledge changes, library resolve and export).
 * 4. `/calendar`, `/today` and `/work` open the calendar, Today and Work.
 * 6. The « Observer · read-only » badge covers no control, and its text is readable (14 px, not white on light).
 * 8. The Calendar « +2 more » label is 14 px.
 * 11. In observer mode the page sends no request but GET (no `POST /api/ui-events`), after clicks and page changes.
 * 14. A video document: the scene list shows all its rows; a transcript click keeps the player in view.
 * 15. Learn's chart key and Today's 24-hour labels are not cut.
 * node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/observer-pages-398.ts --no-write -- --out <dir> [--before] [--ffmpeg <path>]
 */
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Run under scripts/chat-bench/run.ts.');
const arg = (name: string) => { const at = process.argv.indexOf(name); return at < 0 ? null : process.argv[at + 1]; };
const before = process.argv.includes('--before');
const out = resolve(arg('--out') ?? join(home, 'observer-pages-398'));
mkdirSync(out, { recursive: true });
const { Bench } = await import('../chat-bench/server');
const bench = new Bench(); await bench.start(process.env.CHAT_BENCH_DIST!);
const worker = bench.chat('observer-398', 'Synthetic writer', 2);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
assert.notEqual(new URL(bench.base).port, '47831', 'never the real Board');
const content = await startArtifactContent(bench.service.artifacts, bench.service.pages);

// An Inbox card, so the badge check sees Send and the assistant button.
const caller = { sessionId: worker.id, parent: worker.nativeId, toolUseId: 'toolu_observer_398', attribution: 'confirmed-transcript' as const };
bench.service.attention.ask(caller, { requestId: randomUUID(), document: { schema: 'board.question/1', format: 'choose', purpose: 'decision', title: 'Sample decision card',
  ask: 'Which sample option?', comesFrom: 'A synthetic question.', standsNow: 'Two options.', accepts: { text: true }, options: [{ id: 'a', label: 'Option A' }, { id: 'b', label: 'Option B' }] } });

// A practice card: Learn lists it under « Waiting for you » with its « Open card » button (the assistant check).
bench.service.attention.ask(caller, { requestId: randomUUID(), document: { schema: 'board.question/1', format: 'predict', purpose: 'practice', activityContext: 'study', title: 'Sample practice card',
  ask: 'Which item leaves the sample queue first?', comesFrom: 'Practise reading a queue.', standsNow: 'Two items entered in order.', context: [{ type: 'text', md: 'Item A entered before item B.' }], accepts: { text: true } } } as never);

// Learn's plan, so Learn shows « Goal of the week » and « Waiting for you » beside the chart (as on the live Board).
bench.service.store.plans.apply('@learning', { goal: { text: 'Sample goal of the week.', proof: 'A sample proof.', due: parisDay(new Date(Date.now() + 4 * 86_400_000)), source: 'Coach' },
  now: { text: 'Sample next action', who: 'You', minutes: 30 } }, 0, 'coach');

// A video document: 60 s, eight scenes, a long transcript.
const bundle = join(home, 'synthetic-video-398'); mkdirSync(bundle);
execFileSync(arg('--ffmpeg') ?? 'ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=0x36454f:s=320x180:r=1:d=60', '-c:v', 'libvpx', '-b:v', '40k', join(bundle, 'video.webm')]);
const cue = (s: number) => `00:${String(s).padStart(2, '0')}.000`;
writeFileSync(join(bundle, 'captions.vtt'), 'WEBVTT\n\n' + Array.from({ length: 30 }, (_, i) => `${cue(i * 2)} --> ${cue(i * 2 + 2)}\nSynthetic transcript line ${i + 1}, long enough to take a full row in the transcript.\n`).join('\n'));
writeFileSync(join(bundle, 'index.html'), '<html><body><p>Synthetic video page.</p></body></html>');
writeFileSync(join(bundle, 'document.json'), JSON.stringify({ schema: 'master-board.document/1', lang: 'en', blocks: [
  { type: 'heading', id: 'top', level: 2, text: 'A synthetic video' },
  { type: 'video', id: 'video', src: 'video.webm', mime: 'video/webm', width: 1280, height: 720, duration: 60, wide: true,
    description: 'A synthetic video with eight scenes.', captions: [{ src: 'captions.vtt', lang: 'en', label: 'English', default: false }],
    scenes: Array.from({ length: 16 }, (_, i) => ({ id: `s${i + 1}`, title: `Synthetic scene ${i + 1}`, start: i * 3.5, end: i * 3.5 + 3.5 })) }, // 16 scenes, as the live video
  { type: 'text', id: 'after', markdown: 'Synthetic text after the video.' },
] }));
bench.service.artifacts.register({ schema: 'master-board.artifact/1', id: 'synthetic-video-398', title: 'Synthetic video document', summary: 'A synthetic video.', kind: 'explanation',
  entry: 'index.html', document: 'document.json', project: 'master-board', creator: { provider: 'claude', nativeId: worker.nativeId }, links: [], questions: [], conceptIds: [] } as never, bundle);

// Learn: eight areas with long names (the setup of scripts/e2e/learn-dashboard.ts, smaller).
const axes = [['agents', 'Harness and agents'], ['design', 'System design'], ['systems', 'ML systems: GPUs, parallelism and inference'], ['economics', 'AI hardware and economics'],
  ['models', 'Architectures and pre-training'], ['tuning', 'Post-training'], ['evals', 'Evals and failure analysis'], ['code', 'Code and debugging']] as const;
const base = demoLearning();
const skills: LearningSkill[] = axes.map(([id], i) => ({ id: `${id}:0`, label: `${id} skill`, category: 'core', level: 1 + (i % 3) * 0.5, assessment: 'estimated' as const, sourceId: base.sources[0].id, evidenceIds: [], note: null }));
// Third Sol pass: a skill with a very long name, cited by an attempt (Learn → More shows it as a chip).
skills[1] = { ...skills[1], label: 'Design a system: object ownership, invariants, life cycles, failures and costs; defend a choice against reference projects by the constraints of the system' };
const learning: LearningSnapshot = { ...base, observedAt: new Date().toISOString(), skills, evidence: base.evidence.map(item => ({ ...item, skillIds: [skills[1].id] })) };
const tree: LibraryTreeView = { revision: 'a'.repeat(64), aliases: {}, diagnostics: [], tree: { schema: 'board.library-tree/1', writtenBy: 'tutor', builtAt: parisDay(new Date()),
  axes: axes.map(([id, label]) => ({ id, label: { en: label, fr: label }, competences: [`${id}:0`] })), topics: [] } } as LibraryTreeView;

// Today and Calendar: long titles today; six all-day events on one day (four shown, « +2 more »).
const day = parisDay(new Date()), at = (time: string) => parisTime(day, time)!;
const event = (id: string, from: string, to: string, title: string, allDay = false): CalendarEvent => ({
  id: `board:${id}`, calendarId: 'board', source: 'board', title, start: allDay ? day : at(from), end: allDay ? day : at(to), allDay, due: null,
  type: null, state: 'planned', sourceState: null, link: null, revision: '1', editableBy: [], editableFields: [], reminders: [], externalLink: null,
  provenance: { sourceId: 'board', label: 'Board', observedAt: at('08:00'), conversationId: null, messageId: null, commandId: null },
} as CalendarEvent);
const timed = [
  event('brief', '08:45', '09:15', 'BRIEF · the morning brief, prepared by the agents, to read before work'),
  event('advisor', '08:30', '08:40', 'CALL · two sample questions to send before the sample meeting'),
  event('read', '11:30', '12:30', 'READ · ten sample pages on the scale of a synthetic benchmark'),
  event('course', '18:15', '19:30', 'LEARN · sample course, lesson twelve: evaluation, with its video'),
  // Third Sol pass: a two-hour block beside a shorter one (side by side, narrow), with a title that needs wrapping.
  event('block', '14:00', '16:00', 'Sample two-hour block with a title long enough to need several lines'),
  event('call', '14:30', '15:00', 'Sample call'),
];
const allDay = Array.from({ length: 6 }, (_, i) => event(`all-${i}`, '', '', `Sample all-day item ${i + 1}`, true));

const errors: string[] = [], checks: Record<string, string> = {}, captures: string[] = [], writes: string[] = [];
const browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM, args: ['--use-mock-keychain', '--password-store=basic', '--no-first-run', '--no-default-browser-check'] });
async function context(width: number, height: number, observer: boolean): Promise<BrowserContext> {
  bench.resetDisplay({ 'master-board.theme': 'light', 'master-board:inbox-view': 'card' });
  const ctx = await browser.newContext({ viewport: { width, height }, colorScheme: 'light', locale: 'en-US' });
  await ctx.addInitScript('window.__name = (f) => f');
  await ctx.addInitScript(() => { try { localStorage.setItem('master-board.locale', 'en'); } catch {} });
  if (observer) await ctx.addCookies([{ name: 'mb_observer', value: '1', url: bench.base }]);
  await ctx.route('**/*', async route => {
    const request = route.request(), url = new URL(request.url());
    if (url.hostname !== '127.0.0.1') return route.abort();
    if (observer && request.method() !== 'GET') writes.push(`${request.method()} ${url.pathname}`);
    if (url.pathname === '/api/learning') return route.fulfill({ json: learning });
    if (url.pathname === '/api/library/tree') return route.fulfill({ json: tree });
    if (url.pathname === '/api/today') { const real = await (await route.fetch()).json() as TodaySnapshot; return route.fulfill({ json: { ...real, today: { ...real.today, events: timed, available: true } } }); }
    if (url.pathname === '/api/calendar') { const real = await (await route.fetch()).json(); return route.fulfill({ json: { ...real, events: [...real.events, ...allDay, ...timed] } }); }
    return route.continue();
  });
  return ctx;
}
async function open(ctx: BrowserContext, path: string) {
  const page = await ctx.newPage();
  page.setDefaultTimeout(15_000);
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(`${bench.base}${path}`);
  await page.waitForFunction(() => !document.querySelector('.is-booting, .route-loading'));
  return page;
}
async function capture(page: Page, name: string) {
  const file = join(out, `${before ? 'before' : 'after'}-${name}.png`);
  await page.waitForTimeout(300);
  await page.screenshot({ path: file }); captures.push(file);
}
async function check(name: string, run: () => Promise<void>) { if (before) return; await run(); checks[name] = 'pass'; }
/**
 * The badge: in the sidebar footer's flow (a `::after`, after the last control there), or a fixed `body::after` with a
 * compact sidebar. Returns where it is, what it covers and how it reads. A fixed badge is measured with a probe.
 */
const badgeCovers = (page: Page) => page.evaluate(() => {
  const foot = document.querySelector<HTMLElement>('.sidebar__foot');
  const inFoot = foot ? getComputedStyle(foot, '::after') : null;
  const fixed = getComputedStyle(document.body, '::after');
  const style = inFoot && inFoot.content && inFoot.content !== 'none' ? inFoot : fixed.content && fixed.content !== 'none' ? fixed : null;
  if (!style) return { missing: true, place: '', covered: [] as string[], font: 0, color: '', inView: false };
  if (style === inFoot) {
    // In the flow after the footer's controls: it covers nothing by construction; it must be in view under them.
    const last = foot!.lastElementChild!.getBoundingClientRect(), box = foot!.getBoundingClientRect();
    return { missing: false, place: 'sidebar', covered: [], font: parseFloat(style.fontSize), color: style.color, inView: box.bottom <= innerHeight + 1 && box.bottom - last.bottom >= 18 };
  }
  const probe = document.createElement('div');
  for (const key of ['position', 'top', 'right', 'bottom', 'left', 'width', 'height', 'padding', 'font', 'box-sizing', 'transform']) probe.style.setProperty(key, style.getPropertyValue(key));
  probe.textContent = style.content.replace(/^"|"$/g, ''); probe.style.visibility = 'hidden';
  document.body.appendChild(probe); const r = probe.getBoundingClientRect(); probe.remove();
  const covered = [...document.querySelectorAll<HTMLElement>('button, a[href], input, textarea, select, [role="tab"], [role="button"], h1, h2')].filter(el => {
    const b = el.getBoundingClientRect(); if (!b.width || !b.height || getComputedStyle(el).visibility === 'hidden') return false;
    return b.left < r.right - 1 && r.left < b.right - 1 && b.top < r.bottom - 1 && r.top < b.bottom - 1;
  }).map(el => `${el.tagName.toLowerCase()} ${(el.getAttribute('aria-label') || el.textContent || '').trim().slice(0, 40)}`);
  return { missing: false, place: 'fixed', covered, font: parseFloat(style.fontSize), color: style.color, inView: r.top >= 0 && r.bottom <= innerHeight };
});

try {
  // Line 3: a GET with observer=1, straight to the server.
  for (const [path, bad] of [['/api/knowledge/changes?limit=15&observer=1', false], ['/api/library/export?target=tree&observer=1', false], ['/api/knowledge/changes?limit=15&observer=1&nope=1', true]] as const) {
    const response = await fetch(`${bench.base}${path}`);
    const text = await response.text();
    await check(`line 3: GET ${path} ${bad ? 'still refuses an unknown key' : 'passes validation'}`, async () => {
      // The export has no tree on a fresh bench (404); what matters is that the query passes validation.
      if (bad) { assert.equal(response.status, 400); assert.match(text, /nope/); } else assert.ok(path.includes('export') ? response.status !== 400 : response.status === 200, `${response.status} ${text.slice(0, 200)}`);
      assert.doesNotMatch(text, /"observer"/);
    });
    if (before) console.error(`before: ${path} -> ${response.status} ${text.slice(0, 120)}`);
  }

  for (const [width, height] of [[1440, 900], [2000, 1100]] as const) {
    const observer = await context(width, height, true);
    // Line 4: the English names.
    for (const [path, selector] of [['/calendar', '.cal'], ['/today', '.today-zones, [data-day-list]'], ['/work', '.work-page']] as const) {
      const page = await open(observer, path);
      await page.waitForTimeout(500);
      if (path === '/calendar') await capture(page, `calendar-alias-${width}`);
      await check(`line 4: ${path} opens its page (${width})`, async () => {
        await page.locator(selector).first().waitFor();
        assert.equal(await page.getByText('This page does not exist').count(), 0);
      });
      await page.close();
    }

    // Lines 6 and 8: the badge on five screens; the Calendar « +2 more ».
    for (const [name, path, ready] of [['inbox-card', '/inbox', '.inbox-question, .qform'], ['today', '/', '.today-clock__bar'], ['work', '/tickets?vue=list', '.work-page'],
      ['calendar', '/calendrier?vue=week', '.fc'], ['learn', '/learn', '.pradar__key']] as const) {
      const page = await open(observer, path);
      await page.locator(ready).first().waitFor();
      await page.waitForTimeout(400);
      await capture(page, `${name}-${width}`);
      await check(`line 6: the badge covers no control on ${name} and is readable (${width})`, async () => {
        const badge = await badgeCovers(page);
        assert.equal(badge.missing, false);
        assert.equal(badge.place, 'sidebar', 'a full sidebar holds the badge');
        assert.equal(badge.inView, true, 'the badge is in view, under the footer controls');
        assert.deepEqual(badge.covered, []);
        assert.ok(badge.font >= 14, `font ${badge.font}`);
        assert.notEqual(badge.color, 'rgb(255, 255, 255)', 'no white text on the light badge');
      });
      if (name === 'inbox-card') await check(`observer: the card's options and its Refuse and Delete look read-only (${width})`, async () => {
        const options = await page.locator('.inbox-document .qopts__item').evaluateAll(nodes => nodes.map(node => ({ aria: node.getAttribute('aria-disabled'), opacity: parseFloat(getComputedStyle(node).opacity) })));
        assert.ok(options.length > 0 && options.every(option => option.aria === 'true' && option.opacity < 1), JSON.stringify(options));
        const writes = await page.locator('.qdispose button').evaluateAll(nodes => nodes.map(node => ({ text: node.textContent?.trim(), aria: node.getAttribute('aria-disabled'), disabled: (node as HTMLButtonElement).disabled })));
        assert.ok(writes.every(button => button.aria === 'true' || button.disabled), JSON.stringify(writes));
      });
      if (name === 'calendar') await check(`line 8: « +2 more » is at least 14 px (${width})`, async () => {
        const more = page.locator('.fc-daygrid-more-link, .fc-more-link').first();
        await more.waitFor();
        assert.match((await more.innerText()).trim(), /^\+2/);
        assert.ok(await more.evaluate(el => parseFloat(getComputedStyle(el).fontSize)) >= 14);
      });
      if (name === 'calendar') await check(`Calendar: a short event's tile shows one line of its title (${width})`, async () => {
        const short = await page.locator('.fc-timegrid-event').evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().height).filter(height => height > 0));
        assert.ok(short.length > 0 && short.every(height => height >= 20), JSON.stringify(short));
      });
      if (name === 'calendar') await check(`Calendar: close short events never overlap, and a long block's label is never cut (${width})`, async () => {
        const seen = await page.evaluate(() => {
          const tiles = [...document.querySelectorAll<HTMLElement>('.fc-timegrid-event')].map(el => ({ el, r: el.getBoundingClientRect() })).filter(t => t.r.height > 0);
          const overlaps: string[] = [];
          for (let i = 0; i < tiles.length; i++) for (let j = i + 1; j < tiles.length; j++) {
            const [a, b] = [tiles[i].r, tiles[j].r];
            if (a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1) overlaps.push(`${tiles[i].el.textContent} / ${tiles[j].el.textContent}`);
          }
          // A title wraps instead of ending in an ellipsis; a block's time always shows whole (the tile is tall enough).
          const cut = [...document.querySelectorAll<HTMLElement>('.cal-ev__label--two > span')].filter(span => span.scrollWidth > span.clientWidth + 1 || getComputedStyle(span).textOverflow === 'ellipsis'
            || (span.classList.contains('cal-ev__time') && span.getBoundingClientRect().bottom > span.closest('.fc-timegrid-event')!.getBoundingClientRect().bottom + 1)).map(span => span.textContent);
          return { overlaps, cut };
        });
        assert.deepEqual(seen, { overlaps: [], cut: [] });
      });
      if (name === 'learn') await check(`line 15: no skill name is cut in the chart's key (${width})`, async () => {
        const cut = await page.locator('.pradar__key-name').evaluateAll(nodes => nodes.filter(node => node.scrollWidth > node.clientWidth + 1).map(node => node.textContent));
        assert.deepEqual(cut, []);
        assert.ok(await page.locator('.pradar__key-name', { hasText: 'Architectures and pre-training' }).count() === 1);
        // Second Sol pass: never a break inside a word (57 and 83 px name columns split « hardware »).
        const split = await page.locator('.pradar__key-name').evaluateAll(nodes => nodes.filter(node => {
          const range = document.createRange(), text = [...node.childNodes].find(child => child.nodeType === 3 && child.textContent!.trim());
          if (!text) return false;
          const words = text.textContent!.split(/(\s+)/); let at = 0;
          for (const word of words) {
            if (word.trim()) { range.setStart(text, at); range.setEnd(text, at + word.length); if (range.getClientRects().length > 1) return true; }
            at += word.length;
          }
          return false;
        }).map(node => node.textContent));
        assert.deepEqual(split, []);
      });
      if (name === 'learn') await check(`Learn → More: a long skill name wraps in its chip (${width})`, async () => {
        await page.locator('.lov-more > summary, details.lov-more summary').first().click().catch(() => undefined);
        const chip = page.locator('.pskill-chip', { hasText: 'Design a system' }).first();
        await chip.waitFor();
        const seen = await chip.evaluate(el => ({ cut: el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1, whiteSpace: getComputedStyle(el).whiteSpace, ellipsis: getComputedStyle(el).textOverflow }));
        assert.deepEqual(seen, { cut: false, whiteSpace: 'normal', ellipsis: 'clip' });
      });
      if (name === 'today') await check(`Today: the tiles' Start buttons stay clear of the assistant button (${width})`, async () => {
        const buttons = page.locator('.today-zones button', { hasText: /^Start$/ });
        await buttons.first().waitFor();
        const covered = await buttons.evaluateAll(nodes => nodes.flatMap(node => {
          const bubble = document.querySelector('.cbubble')?.getBoundingClientRect(); if (!bubble) return [];
          let box: HTMLElement | null = node.parentElement;
          while (box && !(/(auto|scroll)/.test(getComputedStyle(box).overflowY) && box.scrollHeight > box.clientHeight + 1)) box = box.parentElement;
          const scroller = (box ?? document.scrollingElement) as HTMLElement;
          scroller.scrollTop += node.getBoundingClientRect().top + node.getBoundingClientRect().height / 2 - (bubble.top + bubble.height / 2);
          const r = node.getBoundingClientRect();
          if (Math.abs(r.top + r.height / 2 - (bubble.top + bubble.height / 2)) > 2) return []; // never reaches that height
          const hit = document.elementFromPoint(r.right - 2, r.top + r.height / 2);
          return hit && node.contains(hit) ? [] : [`${node.textContent} at x ${Math.round(r.right)} → ${(hit as HTMLElement | null)?.className}`];
        }));
        assert.deepEqual(covered, []);
      });
      if (name === 'learn') await check(`Learn: a card's button stays clear of the assistant button (${width})`, async () => {
        const buttons = page.locator('.pl-wait__btn');
        await buttons.first().waitFor();
        const covered = await buttons.evaluateAll(nodes => nodes.flatMap(node => {
          const bubble = document.querySelector('.cbubble')?.getBoundingClientRect(); if (!bubble) return [];
          // Put the button at the bubble's height, as when the page is scrolled there.
          const scroller = (node.closest('.view--scroll') ?? document.scrollingElement) as HTMLElement;
          scroller.scrollTop += node.getBoundingClientRect().top + node.getBoundingClientRect().height / 2 - (bubble.top + bubble.height / 2);
          const r = node.getBoundingClientRect(), hit = document.elementFromPoint(r.right - 2, r.top + r.height / 2);
          return hit && node.contains(hit) ? [] : [`${node.textContent} → ${(hit as HTMLElement | null)?.className}`];
        }));
        assert.deepEqual(covered, []);
      });
      // #478 part 2: the 24-hour label cloud became a strip with no label; the titles are rows of the day's list. A row's
      // title wraps and is never cut.
      if (name === 'today') await check(`line 15: a row of the day shows its whole title (${width})`, async () => {
        const cut = await page.locator('[data-day-list] .work-request__title').evaluateAll(nodes => nodes.filter(node => node.scrollWidth > node.clientWidth + 1 || node.scrollHeight > node.clientHeight + 1).map(node => node.textContent));
        assert.deepEqual(cut, []);
      });
      // #553: the compact 24-hour line: at most 64 px high, one title that is not cut, nothing over its neighbours.
      if (name === 'today') await check(`line 15: the 24-hour line is compact and its one title is whole (${width})`, async () => {
        const block = await page.locator('.today-clock').boundingBox();
        assert.ok(block && block.height <= 64.01, `the line block is ${block?.height} px high`);
        const titles = await page.locator('.today-clock__next').evaluateAll(nodes => nodes.map(node => ({ text: node.textContent, cut: node.scrollWidth > node.clientWidth + 1, box: node.getBoundingClientRect().toJSON() })));
        assert.ok(titles.length <= 1, 'one title at most');
        assert.deepEqual(titles.filter(title => title.cut), []);
        const line = await page.locator('.today-clock__line').evaluate(node => node.getBoundingClientRect().toJSON());
        for (const title of titles) assert.ok(title.box.left >= line.left - 0.5 && title.box.right <= line.right + 0.5, 'the title sits inside the line');
        // Nothing sits over the title or the hour numbers but the tooltip, which shows on hover only.
        const boxes = await page.locator('.today-clock__next, .today-clock__hour:not(.is-quiet), .today-clock__now-time, .today-clock__fold span').evaluateAll(nodes => nodes.map(node => ({ name: node.textContent, box: node.getBoundingClientRect().toJSON() })));
        const overlap: string[] = [];
        for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
          const [a, b] = [boxes[i].box, boxes[j].box];
          if (a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5) overlap.push(`${boxes[i].name} / ${boxes[j].name}`);
        }
        assert.deepEqual(overlap, []);
        assert.equal(await page.locator('.today-clock__line').evaluate(node => node.scrollWidth <= node.clientWidth + 1), true, 'no sideways scroll in the line');
      });
      // Line 11: a click and a page change in observer mode.
      await page.locator('.sidebar a, nav a').first().click({ trial: true }).catch(() => undefined);
      await page.locator('body').click({ position: { x: 5, y: height - 5 } }).catch(() => undefined);
      await page.goto(`${bench.base}/notes`); // pagehide: the moment the client used to send its usage batch
      await page.close();
    }

    // Line 14: the video document.
    const page = await open(observer, '/bibliotheque/synthetic-video-398');
    await page.locator('.nscenes__list').waitFor();
    await page.waitForFunction(() => (document.querySelector('video')?.readyState ?? 0) >= 1);
    await capture(page, `video-${width}`);
    await check(`observer: the document's Pin, Mark read and Comment controls look read-only (${width})`, async () => {
      const controls = await page.locator('.ndoc__bar button, .alibrary__reader-header button').evaluateAll(nodes => nodes
        .filter(node => /^(Pin|Unpin|Mark as read|Mark as unread|Edit topics|Comment on the page)$/.test(node.textContent?.trim() ?? ''))
        .map(node => ({ text: node.textContent?.trim(), aria: node.getAttribute('aria-disabled'), opacity: parseFloat(getComputedStyle(node).opacity) })));
      assert.ok(controls.length >= 3, JSON.stringify(controls));
      assert.deepEqual(controls.filter(control => control.aria !== 'true' || control.opacity >= 1), []);
    });
    await check(`line 14: the scene list shows all its scenes (${width})`, async () => {
      const list = await page.locator('.nscenes__list').evaluate(el => ({ rows: el.querySelectorAll('.nscene').length, hidden: el.scrollHeight > el.clientHeight + 1 }));
      assert.deepEqual(list, { rows: 16, hidden: false });
    });
    // Sol passes 4 and 6: the floating assistant sat 28 px into the player's right edge and over the scene times. Put
    // each control at the assistant's height, as when the page is scrolled there, and hit-test it.
    await check(`video: the player's controls and every scene time stay clear of the assistant (${width})`, async () => {
      const covered = await page.evaluate(() => {
        const bubble = document.querySelector('.cbubble')!.getBoundingClientRect(), out: string[] = [];
        const stageNode = document.querySelector('.nvideo__stage')!;
        let scroller: HTMLElement | null = stageNode.parentElement;
        while (scroller && !(/(auto|scroll)/.test(getComputedStyle(scroller).overflowY) && scroller.scrollHeight > scroller.clientHeight + 1)) scroller = scroller.parentElement;
        const box = (scroller ?? document.scrollingElement) as HTMLElement;
        // Returns false when the page cannot scroll the point to the assistant's height (it never reaches that corner).
        const at = (node: Element, y: number) => { box.scrollTop += node.getBoundingClientRect().top + y - (bubble.top + bubble.height / 2);
          return Math.abs(node.getBoundingClientRect().top + y - (bubble.top + bubble.height / 2)) <= 2; };
        const stage = document.querySelector('.nvideo__stage')!;
        // When the page cannot bring a point to the assistant's height, it never sits under it: hit-test what can.
        const reached = at(stage, stage.getBoundingClientRect().height - 12); // the control bar's row
        const s = stage.getBoundingClientRect();
        if (reached) for (const x of [s.right - 4, s.right - 24, s.right - 44]) { const hit = document.elementFromPoint(x, s.bottom - 12); if (!hit || !stage.contains(hit)) out.push(`player at x ${Math.round(x)} → ${(hit as HTMLElement | null)?.className}`); }
        for (const time of document.querySelectorAll('.nscene__time')) {
          if (!at(time, time.getBoundingClientRect().height / 2)) continue;
          const r = time.getBoundingClientRect(), hit = document.elementFromPoint(r.right - 2, r.top + r.height / 2);
          if (!hit || !time.closest('.nscene')!.contains(hit)) out.push(`${time.textContent} → ${(hit as HTMLElement | null)?.className}`);
        }
        return out;
      });
      assert.deepEqual(covered, []);
    });
    // Third Sol pass: the rendered caption computed to 13.56 px in a 291 px player. Read the caption the browser draws
    // (inside the video's own shadow tree, through the DevTools protocol) with English captions showing.
    const captionSizes = await (async () => {
      await page.evaluate(() => { const v = document.querySelector('video')!; v.textTracks[0].mode = 'showing'; v.currentTime = 1; });
      await page.waitForTimeout(600);
      const cdp = await page.context().newCDPSession(page);
      const { root } = await cdp.send('DOM.getDocument', { depth: -1, pierce: true }) as { root: any };
      const found: number[] = [];
      const walk = async (node: any, inTrack: boolean) => {
        const pseudo = (node.attributes ?? []).join(' ');
        const track = inTrack || /-webkit-media-text-track-display|cue/.test(pseudo);
        if (track && node.nodeType === 3 && node.nodeValue?.trim() && node.parentId) {
          const { computedStyle } = await cdp.send('CSS.getComputedStyleForNode', { nodeId: node.parentId }) as { computedStyle: { name: string; value: string }[] };
          found.push(parseFloat(computedStyle.find(item => item.name === 'font-size')!.value));
        }
        for (const child of [...(node.children ?? []), ...(node.shadowRoots ?? [])]) await walk(child, track);
      };
      await cdp.send('DOM.enable'); await cdp.send('CSS.enable');
      await walk(root, false);
      await cdp.detach();
      return found;
    })();
    console.error(`caption ${width}: ${JSON.stringify(captionSizes)}`);
    await check(`video: a rendered caption is at least 14 px (${width})`, async () => {
      assert.ok(captionSizes.length > 0 && captionSizes.every(size => size >= 14 - 0.01), JSON.stringify(captionSizes));
    });
    // Coordinator: a scene click seeks to its `start`. Measure, do not change: the time reported after the seek and the
    // time of the frame the player presents, against the stated start (is an offset the Board's or the video's?).
    const seekReport: { scene: number; start: number; currentTime: number; frameTime: number | null }[] = [];
    for (const index of [1, 3, 6]) {
      await page.locator('.nscene').nth(index).click();
      seekReport.push(await page.evaluate(async ({ index }) => {
        const video = document.querySelector('video')!;
        await new Promise<void>(resolve => { if (!video.seeking) resolve(); else video.addEventListener('seeked', () => resolve(), { once: true }); });
        const currentTime = video.currentTime;
        const frameTime = await new Promise<number | null>(resolve => {
          const v = video as HTMLVideoElement & { requestVideoFrameCallback?: (cb: (now: number, meta: { mediaTime: number }) => void) => void };
          if (!v.requestVideoFrameCallback) return resolve(null);
          v.requestVideoFrameCallback((_now, meta) => resolve(meta.mediaTime)); setTimeout(() => resolve(null), 1500);
        });
        video.pause();
        return { scene: index + 1, start: index * 3.5, currentTime, frameTime };
      }, { index }));
    }
    console.error(`seek ${width}: ${JSON.stringify(seekReport)}`);
    writeFileSync(join(out, `${before ? 'before' : 'after'}-seek-${width}.json`), JSON.stringify(seekReport, null, 2));
    await page.locator('.nvideo__more summary', { hasText: 'Transcript' }).click();
    const time = page.locator('.ntranscript__time').nth(12);
    await time.scrollIntoViewIfNeeded();
    await page.evaluate(() => window.scrollBy(0, 200));
    await time.click();
    await page.waitForTimeout(400);
    await capture(page, `video-transcript-seek-${width}`);
    // Third Sol pass: with 16 scenes the whole player and the line do not fit together; the player's control row and the
    // clicked line both stay in view (the line left the screen at y = 1252 and 1381 px).
    await check(`line 14: after a transcript click the player's controls and the clicked line are in view (${width})`, async () => {
      const box = await page.locator('.nvideo__stage').evaluate(el => { const r = el.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, height: innerHeight }; });
      assert.ok(box.bottom - 60 >= -1 && box.bottom <= box.height + 1, JSON.stringify(box));
      assert.ok(await time.evaluate(el => { const r = el.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight; }), 'the transcript row clicked stays in view');
    });
    // Second Sol pass (18 Nov): the pinned player covered 5 of 8 scene rows at 1440 and 8 of 8 at 2000. Nothing may.
    await check(`line 14: after a seek every scene row takes its own click; the player covers no control (${width})`, async () => {
      const blocked = await page.locator('.nscene').evaluateAll(rows => rows.flatMap(row => {
        row.scrollIntoView({ block: 'nearest' });
        const r = row.getBoundingClientRect(), hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return hit && row.contains(hit) ? [] : [`${row.textContent?.trim().slice(0, 24)} → ${hit?.className ?? 'nothing'}`];
      }));
      assert.deepEqual(blocked, []);
      assert.equal(await page.locator('.nvideo__stage').evaluate(el => getComputedStyle(el).position), 'relative', 'the player is not pinned over the page');
    });
    // The client's usage timer sends every 20 s: wait past it on this page.
    await page.waitForTimeout(21_000);
    await page.close();
    // Line 11: no write left the browser, and the server stored no usage event from the observer.
    const stored = ((bench.service.uiEvents as unknown as { db: { prepare: (sql: string) => { get: () => { n: number } } } }).db
      .prepare("SELECT COUNT(*) AS n FROM ui_events WHERE actor='tester'").get()).n;
    if (before) console.error(`before: ${width}: writes ${JSON.stringify(writes)}, tester usage events stored ${stored}`);
    await check(`line 11: the server stored no observer usage event (${width})`, async () => assert.equal(stored, 0));
    await observer.close();
    await check(`line 11: observer mode sent no request but GET (${width})`, async () => assert.deepEqual(writes, []));
  }
  await check('no page error', async () => assert.deepEqual(errors, []));
} finally {
  writeFileSync(join(out, `${before ? 'before' : 'after'}-findings.json`), JSON.stringify({ checks, captures, errors, writes }, null, 2));
  console.log(JSON.stringify({ checks, errors, writes }, null, 2));
  await browser.close(); await content.close(); await bench.stop();
}
