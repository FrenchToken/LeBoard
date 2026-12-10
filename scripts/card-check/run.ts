import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, type Browser, type Frame, type Locator, type Page } from 'playwright-core';
import { startArtifactContent } from '../../server/artifact-content';
import type { QuestionDocument } from '../../shared/attention';
import { ticketDocument } from '../ticket-question.mjs';
import { boardRefusal } from './refusal';
import { svgLine, svgOverflows } from './svg';
import { scenesPerOption } from '../../shared/question-preview';
import { crop, decodePng, diffPictures, encodePng, type Picture } from './png';
import {
  DEFAULT_SIZES, answersDiffer, diffShots, stillWithoutClick, wholeRegionFallback, arrivalInView, buttonsWhole, cardKind, clientErrors, factLines, formatLine, heightsConstant, noSidewaysScroll,
  markedOptions, nothingElseMoves, parseSizes, sceneInPane, sceneRealSize, sendReachable, studyChosenInView, studyClick, studyVisible, summary, textSize, tradeoffRows, visiblePane, isSameScreen,
  type Finding, type Shot, type Snapshot,
} from './decide';

/*
 * `npm run card:check` (#537, part 4): the hand test of skills/ask-owner (look at the card as he will), as one command.
 * Started by scripts/card-check.ts through scripts/chat-bench/run.ts, so the Board runs on a temporary HOME and data folder.
 * It posts the card (and its page) on the bench, opens it in the Inbox at each window size, clicks each REAL answer button
 * (never `apply`), measures, and prints one line per check. The decisions are in decide.ts; this file only measures.
 */
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Run through `npm run card:check` (scripts/chat-bench/run.ts).');
const arg = (name: string) => { const at = process.argv.indexOf(name); return at < 0 ? null : process.argv[at + 1] ?? null; };
const cardFile = arg('--card');
if (!cardFile) throw Error('--card <card.json> is required.');
const pageFile = arg('--page');
const outDir = arg('--out') ? resolve(arg('--out')!) : null;
const theme: 'light' | 'dark' = process.argv.includes('--dark') ? 'dark' : 'light';
const sizes = parseSizes(arg('--sizes') ?? DEFAULT_SIZES);
const views = (arg('--views') ?? 'one,list').split(',').map(v => v.trim()).filter((v): v is 'one' | 'list' => v === 'one' || v === 'list');
if (!views.length) throw Error('--views is one, list or one,list.');
if (outDir) mkdirSync(outDir, { recursive: true });
const started = Date.now();

// ---- The card: a board_ask_ticket input, a board_ask_human input ({document}) or a bare board.question/1 document.
const raw = JSON.parse(readFileSync(cardFile, 'utf8')) as Record<string, unknown>;
const { requestId: _ignored, ...withoutId } = raw;
function buildDocument(): QuestionDocument {
  if (raw.schema === 'board.question/1') return raw as unknown as QuestionDocument;
  if (raw.document && typeof raw.document === 'object') return raw.document as QuestionDocument;
  return ticketDocument(withoutId) as QuestionDocument;
}
let document: QuestionDocument;
try { document = buildDocument(); } catch (error) { console.log(`FAIL the Board refuses the card: ${(error as Error).message}`); process.exit(1); }

const { Bench } = await import('../chat-bench/server');
const bench = new Bench(); await bench.start(process.env.CHAT_BENCH_DIST!);
const worker = bench.chat('card-check', 'Synthetic card worker', 2);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
const content = await startArtifactContent(bench.service.artifacts, bench.service.pages);
const caller = { sessionId: worker.id, parent: worker.nativeId, toolUseId: 'synthetic-card-check', attribution: 'confirmed-transcript' as const };

// A link to the live Board's address points at the bench.
document = JSON.parse(JSON.stringify(document).replaceAll('http://127.0.0.1:47831', bench.base)) as QuestionDocument;
const pageId = /\/artifacts\/([A-Za-z0-9._-]+)/.exec(JSON.stringify(document))?.[1] ?? null;
const kind = cardKind(document as { kind?: string; subject?: string });

const findings: Finding[] = [];
// #597: card:check shows the card; its findings are information. Only a page that cannot load (client errors) still fails.
const LOAD_CHECKS = new Set(['f client errors']);
const report = (tag: string, found: Finding) => {
  const f = found.level === 'fail' && !LOAD_CHECKS.has(found.check) ? { ...found, level: 'warn' as const } : found;
  findings.push(f); console.log(formatLine(tag, f));
};
let browser: Browser | undefined;
/** #595 B3: one plain line per capture, printed at the end for agents that cannot open image files. */
const captureLog: string[] = [];
const seenSvg = new Set<string>();

// ---------------------------------------------------------------------------------------------------------------------

type Part = { id: string; ask: string; step?: string; options: Array<{ id: string; label: string }> };

/** The questions of the card: its parts, or the card itself as one part. */
function partsOf(): Part[] {
  if (document.parts?.length) return document.parts.map(p => ({ id: p.id, ask: p.ask, step: p.step ?? p.id, options: (p.options ?? []).map(o => ({ id: o.id, label: o.label })) }));
  return [{ id: 'card', ask: document.ask ?? '', options: (document.options ?? []).map(o => ({ id: o.id, label: o.label })) }];
}

async function pageFrame(page: Page): Promise<Frame> {
  for (let i = 0; i < 250; i += 1) { const found = page.frames().find(f => f.url().includes(`/pages/${pageId}/`)); if (found) return found; await page.waitForTimeout(60); }
  throw Error('The card page did not open in the Inbox (no frame).');
}

async function checkConfig(b: Browser, size: { width: number; height: number }, view: 'one' | 'list') {
  const tag = `${size.width}x${size.height} ${view === 'one' ? 'one-card' : 'list'}`;
  bench.resetDisplay({ 'master-board.theme': theme, ...(view === 'list' ? { 'master-board:inbox-view': 'list' } : {}) });
  const context = await b.newContext({ viewport: size, colorScheme: theme });
  await context.addInitScript('globalThis.__name = value => value;');
  await context.addInitScript(t => { try { localStorage.setItem('master-board.locale', 'en'); localStorage.setItem('master-board.theme', t); } catch { /* A private window. */ } }, theme);
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
  try {
    const posted = bench.service.attention.ask(caller, { requestId: randomUUID(), document });
    const id = posted.id;
    await page.goto(`${bench.base}/inbox/${encodeURIComponent(id)}`);
    const column = page.locator(`.inbox-document[data-question="${id}"]`);
    await column.locator('.inbox-question').first().waitFor({ timeout: 20_000 });
    // #595: the Inbox shows no page beside a study (document.decision), nor beside a single question with one scene per option.
    const pageShown = !!pageId && !document.decision && (!!document.parts?.length || !scenesPerOption(document as never, false));
    const frame = pageShown ? await pageFrame(page) : null;
    if (frame) await frame.waitForFunction(() => (window as unknown as { masterBoard?: unknown }).masterBoard !== undefined, null, { timeout: 15_000 }).catch(() => { /* A page may lack the hook; the Board refused that already. */ });
    await page.waitForTimeout(1000);
    const m = new Measure(page, frame, id, partsOf().flatMap(p => p.options.map(o => o.label)));

    for (const [index, part] of partsOf().entries()) {
      const here = (f: Finding) => report(tag, f);
      if (index > 0) await m.press(column.getByRole('button', { name: 'Next', exact: true }));
      await column.getByText(part.ask, { exact: true }).first().waitFor({ timeout: 10_000 }).catch(() => here({ check: `${part.id}: question shown`, level: 'fail', detail: `the question "${part.ask.slice(0, 60)}" is not shown (the card did not move to this part)` }));
      await page.waitForTimeout(1200);

      const arrival = await m.main();
      const pane = arrival.pane ? visiblePane(arrival.pane, arrival.windowHeight) : null;
      const regionAtArrival = kind === 'screen' && frame && part.step ? await m.region(part.step) : null;
      // ---- Any card
      here(buttonsWhole(arrival.buttons));
      here(sendReachable({ box: arrival.send, covered: arrival.sendCovered }, { width: arrival.windowWidth, height: arrival.windowHeight, documentWidth: arrival.documentWidth }));

      // #595: a screen question without a page (or a single question) shows one scene per option in the right pane.
      const sceneMode = kind === 'screen' && !(frame && part.step);
      if (kind === 'screen') {
        if (!sceneMode) {
          if (pane) here(arrivalInView(part.id, regionAtArrival ? regionAtArrival.top : null, pane));
          else here({ check: `a ${part.id}: region in view on arrival`, level: 'fail', detail: 'the card shows no page pane' });
        } else here(sceneInPane(part.id, await m.scene(), pane));
      }
      if (kind === 'study') {
        const s = await m.study(part.options.map(o => o.label));
        here(studyVisible(s.options, s.scrolls));
      }
      if (kind === 'fact') here(factLines(arrival.buttonLines.map(x => ({ label: x.label, lines: x.lines, visible: x.visible }))));

      // ---- The screen of a screen question holds still before any click
      const hasRegion = kind === 'screen' && !!frame && !!part.step;
      const shoot = hasRegion ? () => m.capture(part.step!) : sceneMode ? () => m.captureScene() : null;
      let movesAlone = false;
      if (shoot) {
        const one = await shoot();
        await page.waitForTimeout(1500);
        const two = await shoot();
        if (one && two) { const still = stillWithoutClick(part.id, diffShots(one.shots, two.shots, diffPictures)); movesAlone = still.level === 'fail'; here(still); }
      }

      // ---- Each real answer
      const taken: Array<{ id: string; shots: Array<Shot<Picture>> | null }> = [];
      let fellBack = false;
      const heights: Record<string, number> = {};
      for (const option of part.options) {
        // A user who cannot see the button scrolls its column first: the « before » of check d comes after that.
        const point = await m.reachOption(option.label);
        const before = await m.snapshot(part, kind === 'screen', sceneMode);
        const textBefore = kind === 'study' ? (await m.study([option.label])).texts : [];
        await m.clickAt(point);
        const picture = shoot ? await m.settle(shoot) : null;
        await page.waitForTimeout(kind === 'screen' ? 100 : 500);
        const after = await m.snapshot(part, kind === 'screen', sceneMode);
        here(nothingElseMoves(`${part.id}=${option.id}`, before, after));
        if (shoot) {
          taken.push({ id: option.id, shots: picture ? picture.shots : null });
          if (picture?.fallback) fellBack = true;
          const region = hasRegion ? await m.region(part.step!) : await m.scene();
          if (region) heights[option.id] = region.height;
        }
        const base = outDir ? join(outDir, `${size.width}x${size.height}-${view}-${theme}-${part.id}-${option.id}`) : null;
        if (base) await page.screenshot({ path: `${base}-card.png` });
        if (kind === 'study') {
          const s = await m.study([option.label]);
          here(studyClick(`${part.id}=${option.id}`, s.checked, option.label, textBefore, s.texts));
          // #595: a study the Board draws keeps the chosen column in view down to its last row.
          if (s.drawn) {
            const seen = await m.studyChosen(option.label);
            here(studyChosenInView(`${part.id}=${option.id}`, seen));
            if (base) await page.screenshot({ path: `${base}-card-last-row.png` });
            await m.restoreScroll(seen.scrollTop);
          }
        }
        if (base) {
          picture?.shots.forEach(shot => { if (shot.picture) writeFileSync(`${base}-picture-${shot.key}.png`, encodePng(shot.picture)); });
          const last = taken[taken.length - 2]?.shots, now = taken[taken.length - 1]?.shots;
          const pane = !hasRegion ? 'no page pane' : !last || !now ? 'first capture of this question' : isSameScreen(diffShots(last, now, diffPictures)) ? 'right pane unchanged vs previous capture' : 'right pane changed vs previous capture';
          captureLog.push(`${base}-card.png · ${statSync(`${base}-card.png`).size} bytes · clicked "${option.label}" (${part.id}=${option.id}) · ${pane}`);
        }
        // #595 B2: SVG text must stay inside its viewBox and its rect, in the card pane and in the linked page.
        for (const [where, target] of [['card', page], ['page', frame]] as const) for (const o of await svgOverflows(target).catch(() => [])) {
          const key = `${where}|${o.text}|${o.inside}`; if (seenSvg.has(key)) continue; seenSvg.add(key);
          here(svgLine(o, `${size.width}x${size.height}-${view}-${theme}-${part.id}-${option.id}-${where}`));
        }
      }

      // ---- The region (or the scene) of a screen question, over all its answers
      if (shoot) {
        const usable = taken.filter((t): t is { id: string; shots: Array<Shot<Picture>> } => t.shots !== null && t.shots.some(shot => shot.picture !== null));
        if (usable.length < taken.length) here({ check: `b ${part.id}: answers differ`, level: 'fail', detail: `no picture of the region for ${taken.filter(t => !usable.includes(t as never)).map(t => t.id).join(', ')}: the region is not in view after the click` });
        else {
          const pairs = usable.flatMap((a, i) => usable.slice(i + 1).map(c => ({ a: a.id, b: c.id, diff: diffShots(a.shots, c.shots, diffPictures) })));
          // A screen that changes by itself already failed above. Two pictures of it cannot tell the answers apart: whether they match depends on the timer's phase.
          if (movesAlone) here({ check: `b ${part.id}: answers differ`, level: 'warn', detail: 'not compared: the screen changes without a click, so its pictures say nothing about the answers' });
          else for (const f of answersDiffer(part.id, pairs)) here(f);
          if (fellBack) here(wholeRegionFallback(part.id));
        }
        here(heightsConstant(part.id, heights));
        const scene = sceneMode ? await m.scene() : null;
        if (scene) {
          here(sceneRealSize(part.id, scene));
          here(textSize(`${part.id} (scene)`, scene.minFont));
        }
        const region = hasRegion ? await m.region(part.step!) : null;
        if (region) {
          here(tradeoffRows(part.id, region.texts));
          here(textSize(part.id, region.minFont));
          here(noSidewaysScroll(`${part.id} (page)`, { documentWidth: region.documentWidth, windowWidth: region.windowWidth }));
        }
      }
      const end = await m.main();
      here(noSidewaysScroll(`${part.id} (Board)`, { documentWidth: end.documentWidth, windowWidth: end.windowWidth }));
    }
    report(tag, clientErrors(errors));
  } finally {
    await context.close();
  }
}

/** Everything the browser tells us. Positions are in the Board window's frame of reference. */
class Measure {
  constructor(private page: Page, private frame: Frame | null, private id: string, private labels: string[]) {}

  async main() {
    return this.page.evaluate(([id, labels]) => {
      const col = document.querySelector(`.inbox-document[data-question="${id}"]`);
      const scroller = (document.querySelector('.inbox-page-pane__scroll') ?? null) as HTMLElement | null;
      const box = (e: Element | null) => { if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; };
      const shown = (e: Element) => e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden';
      const items = [...(col?.querySelectorAll<HTMLElement>('.qopts__item') ?? [])];
      const lines = (e: HTMLElement) => {
        const tops: number[] = [];
        const walker = document.createTreeWalker(e, NodeFilter.SHOW_TEXT);
        for (let n = walker.nextNode(); n; n = walker.nextNode()) {
          if (!n.textContent?.trim()) continue;
          const range = document.createRange(); range.selectNodeContents(n);
          for (const r of range.getClientRects()) if (!tops.some(t => Math.abs(t - r.top) < 4)) tops.push(r.top);
        }
        return tops.length;
      };
      const label = (e: HTMLElement) => { const text = (e.textContent ?? '').replace(/\s+/g, ' ').trim(); return labels.find(l => text.startsWith(l)) ?? text.slice(0, 40); };
      const buttons = items.map(e => {
        const r = e.getBoundingClientRect(), clippedBy: Array<{ name: string; bottom: number; scrolls: boolean }> = [];
        for (let node = e.parentElement; node && node !== document.documentElement; node = node.parentElement) {
          const overflow = getComputedStyle(node).overflowY;
          if (overflow === 'visible') continue;
          clippedBy.push({ name: String(node.className || node.tagName).split(' ')[0], bottom: node.getBoundingClientRect().bottom, scrolls: /(auto|scroll)/.test(overflow) });
        }
        return { label: label(e), bottom: r.bottom, borderBottom: parseFloat(getComputedStyle(e).borderBottomWidth), clippedBy, contentClipped: e.scrollHeight > e.clientHeight + 1 };
      });
      const send = [...document.querySelectorAll<HTMLElement>('.inbox-actions button')].find(b => /send answer/i.test(b.textContent ?? ''));
      let sendCovered = false;
      if (send) { const r = send.getBoundingClientRect(); const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); sendCovered = !!top && !send.contains(top); }
      const frameEl = document.querySelector('.inbox-page-pane iframe') as HTMLIFrameElement | null;
      return {
        pane: scroller ? { top: scroller.getBoundingClientRect().top, bottom: scroller.getBoundingClientRect().bottom, left: scroller.getBoundingClientRect().left, right: scroller.getBoundingClientRect().right, scrollTop: scroller.scrollTop } : null,
        windowWidth: innerWidth, windowHeight: innerHeight, documentWidth: document.documentElement.scrollWidth, scrollX: scrollX, scrollY: scrollY,
        questionTop: (col?.querySelector('.inbox-question')?.getBoundingClientRect().top) ?? null,
        columnTop: (col?.querySelector('.inbox-document__question')?.getBoundingClientRect().top) ?? null,
        items: items.map(e => { const r = e.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; }),
        buttons, buttonLines: items.map(e => ({ label: label(e), lines: lines(e), visible: shown(e) })),
        send: box(send ?? null), sendCovered,
        iframeTop: frameEl ? frameEl.getBoundingClientRect().top + frameEl.clientTop : null,
      };
    }, [this.id, this.labels] as [string, string[]]);
  }

  /** The region of a part, in the page, with its top in the Board window's frame of reference. */
  async region(step: string) {
    if (!this.frame) return null;
    const inPage = await this.frame.evaluate(step => {
      const region = document.querySelector(`[data-mb-step="${step}"]`) as HTMLElement | null;
      if (!region) return null;
      const r = region.getBoundingClientRect();
      const shown = (e: Element) => e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden';
      const leaves = [...region.querySelectorAll('*')].filter(e => e.children.length === 0 && (e.textContent ?? '').trim());
      return { top: r.top, left: r.left, width: r.width, height: r.height, texts: leaves.map(e => (e.textContent ?? '').trim()),
        minFont: Math.min(...leaves.filter(shown).map(e => parseFloat(getComputedStyle(e).fontSize)), Infinity),
        documentWidth: document.documentElement.scrollWidth, windowWidth: innerWidth };
    }, step);
    if (!inPage) return null;
    const outer = await this.page.evaluate(() => { const f = document.querySelector('.inbox-page-pane iframe') as HTMLIFrameElement | null; if (!f) return null; const r = f.getBoundingClientRect(); return { x: r.left + f.clientLeft, y: r.top + f.clientTop }; });
    if (!outer) return null;
    return { ...inPage, top: outer.y + inPage.top, left: outer.x + inPage.left, minFont: Number.isFinite(inPage.minFont) ? inPage.minFont : null };
  }

  /** What must not move when an answer is clicked (check d). Names are stable between a snapshot and the next. */
  async snapshot(part: Part, withRegion: boolean, withScene = false): Promise<Snapshot> {
    const main = await this.main();
    const snap: Snapshot = { 'question top': main.questionTop ?? NaN, 'card column top': main.columnTop ?? NaN, 'window scroll x': main.scrollX, 'window scroll y': main.scrollY };
    main.items.forEach((item, i) => { snap[`answer ${i + 1} top`] = item.y; snap[`answer ${i + 1} left`] = item.x; });
    if (main.pane) snap['pane scroll'] = main.pane.scrollTop;
    if (withRegion && part.step && !withScene) { const region = await this.region(part.step); if (region) snap['region top'] = region.top; }
    if (withScene) { const scene = await this.scene(); if (scene) snap['scene top'] = scene.top; }
    return snap;
  }

  async study(labels: string[]) {
    const seen = await this.page.evaluate(([id]) => {
      const col = document.querySelector(`.inbox-document[data-question="${id}"]`);
      const compare = col?.querySelector('.qcompare') as HTMLElement | null;
      const items = [...(col?.querySelectorAll<HTMLElement>('.qopts__item') ?? [])];
      const text = (e: HTMLElement) => (e.textContent ?? '').replace(/\s+/g, ' ').trim();
      // #595: a study the Board draws (document.decision) marks the chosen option with aria-pressed, OptionsCompare with is-checked.
      const drawn = col?.querySelector('.decision-card') as HTMLElement | null;
      const scroll = (compare?.querySelector('.qcompare__scroll') ?? drawn?.querySelector('.decision-table-scroll') ?? null) as HTMLElement | null;
      return {
        drawn: !!drawn,
        options: items.map(e => { const r = e.getBoundingClientRect(); return { label: text(e).slice(0, 40), visible: e.getClientRects().length > 0, inWindow: r.left >= -0.5 && r.right <= innerWidth + 0.5 && r.top < innerHeight }; }),
        scrolls: !!scroll && scroll.scrollWidth > scroll.clientWidth + 1,
        marks: items.map(e => ({ text: text(e), isChecked: e.classList.contains('is-checked'), pressed: e.getAttribute('aria-pressed') })),
        texts: [...(compare?.querySelectorAll('td, dd') ?? []), ...(drawn?.querySelectorAll('[role=cell]') ?? [])].map(e => text(e as HTMLElement)),
      };
    }, [this.id] as [string]);
    const { marks, ...rest } = seen;
    return { ...rest, checked: markedOptions(marks, labels) };
  }

  /** #595: scroll the card's column to its end, then say whether the chosen option is still in view and every row marks it. */
  async studyChosen(label: string) {
    return this.page.evaluate(([id, label]) => {
      const col = document.querySelector(`.inbox-document[data-question="${id}"]`);
      const scroller = col?.querySelector('.inbox-document__question') as HTMLElement | null;
      const scrollTop = scroller?.scrollTop ?? 0;
      if (scroller) scroller.scrollTop = scroller.scrollHeight;
      const text = (e: Element) => (e.textContent ?? '').replace(/\s+/g, ' ').trim();
      const button = [...(col?.querySelectorAll('.decision-card .qopts__item') ?? [])].find(e => text(e).startsWith(label)) as HTMLElement | undefined;
      const rows = col?.querySelectorAll('.decision-card .decision-cells').length ?? 0;
      const marked = col?.querySelectorAll('.decision-card .decision-cells>[data-chosen]').length ?? 0;
      if (!button) return { inView: false, covered: false, rows, marked, scrollTop };
      const r = button.getBoundingClientRect(), s = (scroller ?? document.documentElement).getBoundingClientRect();
      const inView = r.height > 0 && r.top >= Math.max(s.top, 0) - 1 && r.bottom <= Math.min(s.bottom, innerHeight) + 1;
      const top = inView ? document.elementFromPoint(r.left + r.width / 2, r.top + Math.min(r.height / 2, 16)) : null;
      return { inView, covered: inView && !!top && !button.contains(top), rows, marked, scrollTop };
    }, [this.id, label] as [string, string]);
  }

  async restoreScroll(top: number) {
    await this.page.evaluate(([id, top]) => { const scroller = document.querySelector(`.inbox-document[data-question="${id}"] .inbox-document__question`) as HTMLElement | null; if (scroller) scroller.scrollTop = top; }, [this.id, top] as [string, number]);
    await this.page.waitForTimeout(150);
  }

  /** #595: the scene of a screen question without a page: its frame, where it sits, and whether it is drawn at real size. */
  async scene() {
    return this.page.evaluate(id => {
      const col = document.querySelector(`.inbox-document[data-question="${id}"]`);
      const frames = [...(col?.querySelectorAll<HTMLIFrameElement>('iframe.cscene__picture') ?? [])];
      const frame = frames.find(f => f.classList.contains('is-current')) ?? frames[0];
      if (!frame) return null;
      const r = frame.getBoundingClientRect(), doc = frame.contentDocument, win = doc?.defaultView;
      const leaves = doc && win ? [...doc.body.querySelectorAll('*')].filter(e => e.children.length === 0 && (e.textContent ?? '').trim()
        && e.getClientRects().length > 0 && win.getComputedStyle(e).visibility !== 'hidden') : [];
      const minFont = Math.min(...leaves.map(e => parseFloat(win!.getComputedStyle(e).fontSize)), Infinity);
      const scaled = doc ? [...doc.querySelectorAll('img, svg')].filter(e => !e.parentElement?.closest('svg')).map(e => {
        const b = e.getBoundingClientRect();
        const natural = e.tagName.toLowerCase() === 'img' ? (e as HTMLImageElement).naturalWidth
          : Number(e.getAttribute('width')) || (e as SVGSVGElement).viewBox?.baseVal?.width || b.width;
        return { tag: e.tagName.toLowerCase(), natural, drawn: b.width };
      }) : [];
      return { inPane: !!frame.closest('.inbox-page-pane'), top: r.top, left: r.left, width: r.width, height: r.height,
        minFont: Number.isFinite(minFont) ? minFont : null, scaled, documentWidth: doc ? doc.documentElement.scrollWidth : 0, frameWidth: frame.clientWidth };
    }, this.id);
  }

  /** #595: what the scene shows now, cut by the pane, as the owner sees it. */
  async captureScene(): Promise<{ shots: Array<Shot<Picture>>; fallback: boolean } | null> {
    const box = await this.page.evaluate(id => {
      const col = document.querySelector(`.inbox-document[data-question="${id}"]`);
      const frame = (col?.querySelector('iframe.cscene__picture.is-current') ?? col?.querySelector('iframe.cscene__picture')) as HTMLIFrameElement | null;
      if (!frame) return null;
      const r = frame.getBoundingClientRect(), p = (frame.closest('.inbox-page-pane__scroll') ?? document.documentElement).getBoundingClientRect();
      const left = Math.max(r.left, p.left, 0), top = Math.max(r.top, p.top, 0), right = Math.min(r.right, p.right, innerWidth), bottom = Math.min(r.bottom, p.bottom, innerHeight);
      return { left, top, width: right - left, height: bottom - top };
    }, this.id);
    if (!box) return null;
    const window = decodePng(await this.page.screenshot());
    const picture = box.width >= 8 && box.height >= 8 ? crop(window, Math.round(box.left), Math.round(box.top), Math.floor(box.width), Math.floor(box.height)) : null;
    return { shots: [{ key: 'scene', picture }], fallback: false };
  }

  /**
   * Clicks are real mouse clicks, as a user makes them. Never `locator.click()`, `scrollIntoViewIfNeeded` or `focus()`: Playwright
   * scrolls a partly hidden button into view before it clicks, and that scroll moves the card's column, which a real click on the
   * visible part of the button does not (72 real clicks traced on 19/11). So: read the button's box, keep the part of it that is
   * visible (its box cut by every ancestor that clips or scrolls, and by the window), move the mouse there and click. A button that
   * is not visible at all is reached as a user reaches it, by scrolling its column with the mouse wheel.
   */
  async reach(target: Locator): Promise<{ x: number; y: number }> {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const seen = await target.evaluate(el => {
        const r = el.getBoundingClientRect();
        let left = r.left, top = r.top, right = r.right, bottom = r.bottom;
        let scroller: { x: number; y: number; top: number; bottom: number } | null = null;
        for (let node = el.parentElement; node && node !== document.documentElement; node = node.parentElement) {
          const cs = getComputedStyle(node);
          if (cs.overflowX === 'visible' && cs.overflowY === 'visible') continue;
          const p = node.getBoundingClientRect();
          left = Math.max(left, p.left); top = Math.max(top, p.top); right = Math.min(right, p.right); bottom = Math.min(bottom, p.bottom);
          if (!scroller && /(auto|scroll)/.test(cs.overflowY) && node.scrollHeight > node.clientHeight + 1) scroller = { x: (p.left + p.right) / 2, y: (p.top + p.bottom) / 2, top: p.top, bottom: p.bottom };
        }
        left = Math.max(left, 0); top = Math.max(top, 0); right = Math.min(right, innerWidth); bottom = Math.min(bottom, innerHeight);
        return { left, top, right, bottom, boxTop: r.top, boxBottom: r.bottom, scroller };
      });
      if (seen.right - seen.left >= 4 && seen.bottom - seen.top >= 4) return { x: (seen.left + seen.right) / 2, y: (seen.top + seen.bottom) / 2 };
      if (!seen.scroller) throw Error('A button of the card is not visible and no column scrolls to reach it.');
      await this.page.mouse.move(seen.scroller.x, seen.scroller.y);
      await this.page.mouse.wheel(0, seen.boxBottom > seen.scroller.bottom ? seen.boxBottom - seen.scroller.bottom + 8 : seen.boxTop - seen.scroller.top - 8);
      await this.page.waitForTimeout(300);
    }
    throw Error('A button of the card stays out of view after scrolling its column.');
  }

  async clickAt(point: { x: number; y: number }) {
    await this.page.mouse.move(point.x, point.y);
    await this.page.mouse.click(point.x, point.y);
  }

  async press(target: Locator) { await this.clickAt(await this.reach(target)); }

  /** The real answer button of the card, by its label. */
  async option(label: string): Promise<Locator> {
    const items = this.page.locator(`.inbox-document[data-question="${this.id}"] .qopts__item`);
    const texts = await items.evaluateAll(nodes => nodes.map(n => (n.textContent ?? '').replace(/\s+/g, ' ').trim()));
    const at = texts.findIndex(t => t.startsWith(label));
    if (at < 0) throw Error(`No answer button "${label}" on the card (buttons: ${texts.join(' | ')}).`);
    return items.nth(at);
  }

  async reachOption(label: string) { return this.reach(await this.option(label)); }

  /**
   * What the region shows now: one picture per visible element tagged data-mb-fidelity (the Board requires the tag on every
   * picture of a decision region), cut from one screenshot of the window and limited to the pane, as the owner sees it. A region
   * with no such element is compared whole (`fallback`). Null when the region is not in the page.
   */
  async capture(step: string): Promise<{ shots: Array<Shot<Picture>>; fallback: boolean } | null> {
    if (!this.frame) return null;
    const inPage = await this.frame.evaluate(step => {
      const region = document.querySelector(`[data-mb-step="${step}"]`) as HTMLElement | null;
      if (!region) return null;
      const rr = region.getBoundingClientRect();
      const all = [...region.querySelectorAll<HTMLElement>('[data-mb-fidelity]')];
      const shown = all.map(e => { const r = e.getBoundingClientRect(); return e.getClientRects().length > 0 && r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== 'hidden' && r.right > rr.left && r.left < rr.right && r.bottom > rr.top && r.top < rr.bottom; });
      const tagged = all.flatMap((e, i) => {
        if (!shown[i]) return [];
        // The outermost tagged element stands for the ones inside it.
        const outer = e.parentElement?.closest('[data-mb-fidelity]');
        if (outer && region.contains(outer) && shown[all.indexOf(outer as HTMLElement)]) return [];
        const r = e.getBoundingClientRect();
        return [{ key: String(i), left: r.left, top: r.top, width: r.width, height: r.height }];
      });
      return { tagged, region: { key: 'region', left: rr.left, top: rr.top, width: rr.width, height: rr.height } };
    }, step);
    if (!inPage) return null;
    const outer = await this.page.evaluate(() => {
      const f = document.querySelector('.inbox-page-pane iframe') as HTMLIFrameElement | null;
      const scroller = document.querySelector('.inbox-page-pane__scroll') as HTMLElement | null;
      if (!f || !scroller) return null;
      const r = f.getBoundingClientRect(), p = scroller.getBoundingClientRect();
      return { x: r.left + f.clientLeft, y: r.top + f.clientTop, pane: { left: Math.max(p.left, 0), top: Math.max(p.top, 0), right: Math.min(p.right, innerWidth), bottom: Math.min(p.bottom, innerHeight) } };
    });
    if (!outer) return null;
    const fallback = inPage.tagged.length === 0;
    const boxes = fallback ? [inPage.region] : inPage.tagged;
    const window = decodePng(await this.page.screenshot());
    const shots = boxes.map(box => {
      const x = Math.max(box.left + outer.x, outer.pane.left), y = Math.max(box.top + outer.y, outer.pane.top);
      const w = Math.min(box.left + outer.x + box.width, outer.pane.right) - x, h = Math.min(box.top + outer.y + box.height, outer.pane.bottom) - y;
      return { key: box.key, picture: w >= 8 && h >= 8 ? crop(window, Math.round(x), Math.round(y), Math.floor(w), Math.floor(h)) : null };
    });
    return { shots, fallback };
  }

  /** What the region (or the scene) shows once it stops changing. */
  async settle(shoot: () => ReturnType<Measure['capture']>) {
    await this.page.waitForTimeout(400);
    let previous: Awaited<ReturnType<Measure['capture']>> = null, current = previous;
    for (let i = 0; i < 8; i += 1) {
      current = await shoot();
      if (current && previous && current.shots.length === previous.shots.length && current.shots.every((s, j) => s.key === previous!.shots[j].key && (s.picture === null ? previous!.shots[j].picture === null : previous!.shots[j].picture !== null && Buffer.from(s.picture.data).equals(Buffer.from(previous!.shots[j].picture!.data))))) break;
      previous = current;
      await this.page.waitForTimeout(150);
    }
    return current;
  }
}

async function main() {
  try {
    if (pageFile) {
      if (!pageId) { console.log('FAIL --page is given, but the card links no Board page. Put the page link (/artifacts/<id>) in the card (`page`).'); process.exitCode = 1; throw new Error('stop'); }
      bench.service.pages.publish({ id: pageId, title: 'Card check page', project: 'master-board', purpose: 'decide', origin: 'work', html: readFileSync(pageFile, 'utf8') } as never,
        { provider: 'claude', sessionId: worker.nativeId, path: null });
    } else if (pageId) console.log(`WARN the card links /artifacts/${pageId}, but no --page is given: the bench has no such page.`);

    // The Board's own refusals, before anything is posted.
    const refusal = boardRefusal({ document }, {
      exists: id => { try { bench.service.pages.get(id); return true; } catch { return false; } },
      served: (id, version) => { try { return bench.service.pages.served(id, version ?? bench.service.pages.get(id).latest.version); } catch { return null; } },
    });
    if (refusal) { console.log(`FAIL the Board refuses the card: ${refusal}`); process.exitCode = 1; throw new Error('stop'); }
    console.log(`card: "${document.title}" · kind ${kind} · ${(document.parts ?? [{}]).length} part(s)${pageId ? ` · page ${pageId}` : ''} · ${sizes.map(s => `${s.width}x${s.height}`).join(', ')} · ${theme}`);

    browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM, args: ['--use-mock-keychain', '--password-store=basic', '--no-first-run', '--no-default-browser-check'] });
    for (const size of sizes) for (const view of views) await checkConfig(browser, size, view);

    const result = summary(findings);
    console.log(`${result.line} · ${Math.round((Date.now() - started) / 100) / 10} s${outDir ? ` · captures in ${outDir}` : ''}`);
    for (const line of captureLog) console.log(`capture: ${line}`);
    if (result.failed) process.exitCode = 1;
  } catch (error) {
    if ((error as Error).message !== 'stop') { console.log(`FAIL card:check stopped: ${(error as Error).stack ?? error}`); process.exitCode = 1; }
  } finally {
    await browser?.close(); await content.close();
    await bench.stop();
  }
}
await main();
