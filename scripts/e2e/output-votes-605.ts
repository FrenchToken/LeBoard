import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium, type Locator, type Page } from 'playwright-core';
import { startArtifactContent } from '../../server/artifact-content';
import { FeedbackReviewRoutine } from '../../server/feedback-review';
import type { FeedbackReviewItem, FeedbackReviewPayload } from '../../shared/feedback-review';
import { newsDate } from '../../server/news-pipeline';
import { hashId } from '../../server/news-validation';
import { seedDemoWorkBrief } from '../../server/work-brief-demo';
import type { NewsEdition, NewsItem, NewsStory, NewsText } from '../../shared/news';
import { Bench } from '../chat-bench/server';

const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Run under scripts/chat-bench/run.ts.');
const baseline = process.argv.includes('--baseline');
const baselineFollowups = process.argv.includes('--baseline-followups');
const repo = resolve(import.meta.dirname, '../..');
const shotsIdx = process.argv.indexOf('--shots');
const shots = shotsIdx >= 0 && process.argv[shotsIdx + 1] ? resolve(repo, process.argv[shotsIdx + 1]) : join(home, 'shots');
mkdirSync(shots, { recursive: true });

const learning = join(homedir(), 'Regie', 'learning');
mkdirSync(join(learning, 'editor'), { recursive: true });
writeFileSync(join(learning, 'editor', '.session-id'), `${randomUUID()}\n`);

const bench = new Bench();
await bench.start(process.env.CHAT_BENCH_DIST!);
const worker = bench.chat('votes-605-worker', 'Synthetic output maker', 2);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
const content = await startArtifactContent(bench.service.artifacts, bench.service.pages);
const source = { provider: 'claude' as const, sessionId: worker.nativeId, path: null };

// 1. Inbox card
const card = bench.service.attention.ask(
  { sessionId: `claude:${worker.nativeId}`, parent: worker.nativeId, toolUseId: 'toolu_605', attribution: 'confirmed-transcript' },
  { requestId: randomUUID(), document: { schema: 'board.question/1', format: 'choose', purpose: 'decision', subject: 'other',
    title: 'Synthetic cache size', ask: 'Keep the synthetic cache at 256 MB?',
    why: 'Smaller memory footprint on the bench. This paragraph also gives the mobile card realistic height before the vote control so tapping vote tests clearance above the fixed answer bar.',
    accepts: { text: true },
    options: [
      { id: 'keep', label: 'Keep 256 MB' },
      { id: 'grow', label: 'Raise to 512 MB' },
    ] } },
);

// 2. HTML page
const html = (body: string) => `<!doctype html><html><head><title>Synthetic decision page</title></head><body><article><h1>Synthetic decision page</h1><p>${body}</p></article></body></html>`;
const pageReceipt = bench.service.pages.publish({ id: 'synthetic-vote-page', title: 'Synthetic decision page',
  html: html('Version one keeps the cache bound tight.'), project: 'master-board', purpose: 'decide', origin: 'work' }, source);

// 3. Native documents (course + video, tall enough so the vote starts near the bottom on 390x844)
const fillerBlocks = (prefix: string) => Array.from({ length: 10 }, (_, i) => ({
  type: 'text',
  id: `${prefix}-p${i + 1}`,
  markdown: `Paragraph ${i + 1}: Synthetic walkthrough explaining cache lookup bounds, eviction order, and how versioned snapshots stay pinned to the exact revision rated.`,
}));

const courseBundle = join(home, 'vote-605-doc');
mkdirSync(courseBundle, { recursive: true });
writeFileSync(join(courseBundle, 'document.json'), JSON.stringify({ schema: 'master-board.document/1', lang: 'en', blocks: [
  { type: 'heading', id: 'h1', level: 2, text: 'Synthetic course step' },
  ...fillerBlocks('course'),
] }));
bench.service.artifacts.register({
  schema: 'master-board.artifact/1', id: 'synthetic-vote-doc', title: 'Synthetic course step', kind: 'course',
  summary: 'Synthetic.', document: 'document.json', creator: { provider: 'claude', nativeId: worker.nativeId }, links: [], conceptIds: [], questions: [],
}, courseBundle);

const videoBundle = join(home, 'vote-605-video');
mkdirSync(videoBundle, { recursive: true });
writeFileSync(join(videoBundle, 'document.json'), JSON.stringify({ schema: 'master-board.document/1', lang: 'en', outputKind: 'video', blocks: [
  { type: 'heading', id: 'vh1', level: 2, text: 'Synthetic video recap' },
  ...fillerBlocks('video'),
] }));
bench.service.artifacts.register({
  schema: 'master-board.artifact/1', id: 'synthetic-vote-video', title: 'Synthetic video recap', kind: 'explanation',
  summary: 'Synthetic video.', document: 'document.json', creator: { provider: 'claude', nativeId: worker.nativeId }, links: [], conceptIds: [], questions: [],
}, videoBundle);

// 4. Morning brief (/matin)
const tr = (en: string, fr: string = en): NewsText => ({ en, fr });
const date = newsDate(), at = new Date().toISOString();
const item: NewsItem = { id: hashId('https://example.invalid/news-605'), url: 'https://example.invalid/news-605', title: 'Synthetic release note',
  sourceId: 'anthropic-news', publishedAt: at, observedAt: at, kind: 'primary', scope: 'full', topics: ['agents'],
  note: 'Synthetic item.', claims: [], caveats: [], section: 'models', importance: 5 };
const story: NewsStory = { id: 'entry-0', section: 'models', headline: tr('Synthetic model update', 'Mise à jour synthétique'),
  whatChanged: tr('Faster synthetic decode.', 'Décodage synthétique plus rapide.'),
  whyItMatters: tr('Useful for bench runs.', 'Utile pour les passes de banc.'), nextStep: tr(''),
  itemIds: [item.id], depth: 'read', topics: ['agents'], readingMinutes: 2, priority: 'know',
  takeaway: tr('Faster synthetic decode.', 'Décodage synthétique plus rapide.') };
const newsEdition: NewsEdition = { id: `news:${date}`, date, status: 'complete', scheduledAt: `${date}T07:30:00Z`, startedAt: at, finishedAt: at,
  trigger: 'schedule', attempt: 1, runs: [], items: [item], error: null, sourcesVersion: bench.service.news.sources.current().version,
  coverage: [], brief: { lede: tr('One synthetic update this morning.', 'Une mise à jour synthétique ce matin.'), stories: [story], alsoNoted: [],
    coverageNote: tr('All synthetic sources read.', 'Toutes les sources synthétiques lues.'), headlines: ['entry-0'] } };
bench.service.news.saveEdition(newsEdition);

// 5. Work brief (/reprise and /work)
seedDemoWorkBrief(bench.service.workBrief);

interface Rect { left: number; top: number; right: number; bottom: number; width: number; height: number }
function rectsOverlap(a: Rect, b: Rect): boolean {
  return a.left < b.right - 1 && a.right > b.left + 1 && a.top < b.bottom - 1 && a.bottom > b.top + 1;
}

async function settleFrames(page: Page) {
  await page.evaluate(() => new Promise<void>(r => requestAnimationFrame(() => requestAnimationFrame(() => r()))));
}

async function assertFormClear(page: Page, root: Locator, label: string) {
  const form = root.locator('.ovote__form');
  const input = root.locator('.ovote__input');
  const save = root.locator('.ovote__save');
  await form.waitFor();
  await input.waitFor();
  await save.waitFor();
  await settleFrames(page);
  const check = await page.evaluate(() => {
    const f = document.querySelector('.ovote__form')!;
    const inp = f.querySelector('.ovote__input')!;
    const sv = f.querySelector('.ovote__save')!;
    const blockers: { sel: string; rect: { left: number; top: number; right: number; bottom: number; width: number; height: number } }[] = [];
    for (const sel of ['.inbox-workspace > .inbox-actions', '.reader-side-slot[data-mode="deck"] > .reader-side-slot__side']) {
      for (const el of document.querySelectorAll(sel)) {
        const s = getComputedStyle(el);
        const br = el.getBoundingClientRect();
        const r = { left: br.left, top: br.top, right: br.right, bottom: br.bottom, width: br.width, height: br.height };
        if (s.display !== 'none' && s.visibility !== 'hidden' && r.width > 0 && r.height > 0 && r.bottom >= window.innerHeight - 4) {
          blockers.push({ sel, rect: r });
        }
      }
    }
    const bubbleEl = document.querySelector('.cbubble');
    let bubble: { left: number; top: number; right: number; bottom: number; width: number; height: number } | null = null;
    if (bubbleEl) {
      const s = getComputedStyle(bubbleEl);
      const br = bubbleEl.getBoundingClientRect();
      if (s.display !== 'none' && s.visibility !== 'hidden' && br.width > 0 && br.height > 0) {
        bubble = { left: br.left, top: br.top, right: br.right, bottom: br.bottom, width: br.width, height: br.height };
      }
    }
    const fr = f.getBoundingClientRect();
    const ir = inp.getBoundingClientRect();
    const sr = sv.getBoundingClientRect();
    return {
      vw: window.innerWidth, vh: window.innerHeight,
      form: { left: fr.left, top: fr.top, right: fr.right, bottom: fr.bottom, width: fr.width, height: fr.height },
      input: { left: ir.left, top: ir.top, right: ir.right, bottom: ir.bottom, width: ir.width, height: ir.height },
      save: { left: sr.left, top: sr.top, right: sr.right, bottom: sr.bottom, width: sr.width, height: sr.height },
      blockers, bubble,
    };
  });

  assert.ok(check.input.top >= 0 && check.input.bottom <= check.vh + 1, `${label}: input outside viewport y=[${check.input.top}, ${check.input.bottom}] vh=${check.vh}`);
  assert.ok(check.save.top >= 0 && check.save.bottom <= check.vh + 1, `${label}: save outside viewport y=[${check.save.top}, ${check.save.bottom}] vh=${check.vh}`);
  assert.ok(check.input.left >= 0 && check.input.right <= check.vw + 1, `${label}: input outside viewport x=[${check.input.left}, ${check.input.right}] vw=${check.vw}`);
  assert.ok(check.save.left >= 0 && check.save.right <= check.vw + 1, `${label}: save outside viewport x=[${check.save.left}, ${check.save.right}] vw=${check.vw}`);
  for (const b of check.blockers) {
    assert.ok(!rectsOverlap(check.input, b.rect), `${label}: input overlaps ${b.sel} input=${JSON.stringify(check.input)} bar=${JSON.stringify(b.rect)}`);
    assert.ok(!rectsOverlap(check.save, b.rect), `${label}: save overlaps ${b.sel} save=${JSON.stringify(check.save)} bar=${JSON.stringify(b.rect)}`);
  }
  if (check.bubble) {
    assert.ok(!rectsOverlap(check.input, check.bubble), `${label}: input overlaps .cbubble input=${JSON.stringify(check.input)} bubble=${JSON.stringify(check.bubble)}`);
    assert.ok(!rectsOverlap(check.save, check.bubble), `${label}: save overlaps .cbubble save=${JSON.stringify(check.save)} bubble=${JSON.stringify(check.bubble)}`);
  }
}

async function scrollVoteNearBottom(page: Page, root: Locator) {
  await root.waitFor();
  await page.evaluate(() => {
    const el = document.querySelector('.ovote button[data-vote="up"]');
    if (!el) return;
    const rect = el.getBoundingClientRect();
    // Place 👍 near the bottom of the 844 px viewport (y ~ 760) to reproduce tapping near the bottom.
    const desiredTop = window.innerHeight - 84;
    const delta = rect.top - desiredTop;
    let node = el.parentElement;
    while (node && node !== document.body && node !== document.documentElement) {
      const s = getComputedStyle(node);
      if ((s.overflowY === 'auto' || s.overflowY === 'scroll') && node.scrollHeight > node.clientHeight + 1) {
        node.scrollTop += delta;
        return;
      }
      node = node.parentElement;
    }
    window.scrollBy(0, delta);
  });
  await settleFrames(page);
}

async function voteAndReload(page: Page, url: string, thumb: 'up' | 'down', word: string, expectMobile = false) {
  await page.goto(url);
  const root = page.locator('.ovote').first();
  await root.waitFor();
  await root.scrollIntoViewIfNeeded();

  // Check horizontal fit
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  assert.ok(overflow <= 1, `${url}: horizontal overflow ${overflow}px`);

  const btn = root.locator(`button[data-vote="${thumb}"]`);
  if (expectMobile) {
    const box = await btn.boundingBox();
    assert.ok(box && box.height >= 44, `${url}: mobile vote button height ${box?.height} < 44`);
  }
  await btn.click();
  const input = root.locator('.ovote__input');
  await input.waitFor();
  if (expectMobile) {
    const fontSize = await input.evaluate(el => parseFloat(getComputedStyle(el).fontSize));
    assert.ok(fontSize >= 16, `${url}: mobile input fontSize ${fontSize} < 16`);
    await assertFormClear(page, root, `${url} (mobile)`);
  }
  await input.fill(word);
  await input.press('Enter');
  await input.waitFor({ state: 'detached' });

  const glyph = thumb === 'up' ? '👍' : '👎';
  const expected = `${glyph} ${word}`;
  await assert.doesNotReject(() => btn.filter({ hasText: expected }).waitFor({ timeout: 3000 }), `${url}: expected "${expected}" after save`);

  // Reload and assert persistence
  await page.reload();
  const reloaded = page.locator('.ovote').first();
  await reloaded.waitFor();
  await reloaded.scrollIntoViewIfNeeded();
  const reloadedBtn = reloaded.locator(`button[data-vote="${thumb}"]`);
  await reloadedBtn.filter({ hasText: expected }).waitFor({ timeout: 5000 });
  assert.equal(await reloadedBtn.getAttribute('aria-pressed'), 'true', `${url}: active state kept after reload`);
}

let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
try {
  browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM });
  if (baseline) {
    bench.resetDisplay({ 'master-board.theme': 'light' });
    const ctx = await browser.newContext({ viewport: { width: 1291, height: 900 }, colorScheme: 'light' });
    await ctx.addInitScript(() => { try { localStorage.setItem('master-board.locale', 'en'); localStorage.setItem('master-board.theme', 'light'); } catch {} });
    const page = await ctx.newPage();

    await page.goto(`${bench.base}/inbox/${encodeURIComponent(card.id)}`);
    await page.getByRole('button', { name: /^Feedback on the form/ }).waitFor();
    await page.locator('.inbox-talk').scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(shots, 'before-card-1291-light.png') });

    await page.goto(`${bench.base}/artifacts/${encodeURIComponent(pageReceipt.id)}`);
    await page.locator('.pend').waitFor();
    await page.locator('.pend').scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(shots, 'before-page-end-1291-light.png') });

    await page.goto(`${bench.base}/bibliotheque/synthetic-vote-doc`);
    await page.locator('.pend').waitFor();
    await page.locator('.pend').scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(shots, 'before-doc-end-1291-light.png') });

    await page.goto(`${bench.base}/matin`);
    await page.locator('.edition').waitFor();
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await page.screenshot({ path: join(shots, 'before-matin-1291-light.png') });

    await page.goto(`${bench.base}/reprise`);
    await page.locator('.recall').waitFor();
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await page.screenshot({ path: join(shots, 'before-work-1291-light.png') });

    await ctx.close();
    console.error('baseline captures written');
  } else if (baselineFollowups) {
    // Capture clean bench "before" screenshots for the 5 followup fixes.
    bench.resetDisplay({ 'master-board.theme': 'light' });
    const dCtx = await browser.newContext({ viewport: { width: 1291, height: 900 }, colorScheme: 'light' });
    await dCtx.addInitScript(() => { try { localStorage.setItem('master-board.locale', 'en'); localStorage.setItem('master-board.theme', 'light'); } catch {} });
    const dPage = await dCtx.newPage();

    await dPage.goto(`${bench.base}/work`);
    await dPage.locator('.work-page').waitFor();
    await settleFrames(dPage);
    await dPage.screenshot({ path: join(shots, 'before-work-1291-light.png') });

    await dPage.goto(`${bench.base}/artifacts/${encodeURIComponent(pageReceipt.id)}`);
    await dPage.locator('.ovote button[data-vote="up"]').click();
    await dPage.locator('.ovote__input').waitFor();
    await settleFrames(dPage);
    await dPage.screenshot({ path: join(shots, 'before-page-placeholder-1291-light.png') });
    await dCtx.close();

    const mCtx = await browser.newContext({ viewport: { width: 390, height: 844 }, colorScheme: 'light' });
    await mCtx.addInitScript(() => { try { localStorage.setItem('master-board.locale', 'en'); localStorage.setItem('master-board.theme', 'light'); } catch {} });
    const mPage = await mCtx.newPage();

    await mPage.goto(`${bench.base}/inbox/${encodeURIComponent(card.id)}`);
    await mPage.locator('.ovote').first().waitFor();
    await mPage.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await settleFrames(mPage);
    await mPage.locator('.ovote button[data-vote="up"]').click();
    await mPage.locator('.ovote__input').waitFor();
    await settleFrames(mPage);
    await mPage.screenshot({ path: join(shots, 'before-inbox-390-light.png') });

    await mPage.goto(`${bench.base}/bibliotheque/synthetic-vote-doc`);
    await scrollVoteNearBottom(mPage, mPage.locator('.ovote').first());
    await mPage.locator('.ovote button[data-vote="up"]').click();
    await mPage.locator('.ovote__input').waitFor();
    await settleFrames(mPage);
    await mPage.screenshot({ path: join(shots, 'before-library-390-light.png') });
    await mCtx.close();

    bench.resetDisplay({ 'master-board.theme': 'dark' });
    const mdCtx = await browser.newContext({ viewport: { width: 390, height: 844 }, colorScheme: 'dark' });
    await mdCtx.addInitScript(() => { try { localStorage.setItem('master-board.locale', 'fr'); localStorage.setItem('master-board.theme', 'dark'); } catch {} });
    const mdPage = await mdCtx.newPage();
    await mdPage.goto(`${bench.base}/matin`);
    await mdPage.locator('.ovote').first().waitFor();
    await mdPage.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await settleFrames(mdPage);
    await mdPage.locator('.ovote button[data-vote="up"]').click();
    await mdPage.locator('.ovote__input').waitFor();
    await settleFrames(mdPage);
    await mdPage.screenshot({ path: join(shots, 'before-matin-390-dark.png') });
    await mdCtx.close();
    console.error('followup baseline captures written');
  } else {
    // ── Desktop 1291 px, light theme ──
    bench.resetDisplay({ 'master-board.theme': 'light' });
    const ctx = await browser.newContext({ viewport: { width: 1291, height: 900 }, colorScheme: 'light' });
    await ctx.addInitScript(() => { try { localStorage.setItem('master-board.locale', 'en'); localStorage.setItem('master-board.theme', 'light'); } catch {} });
    const page = await ctx.newPage();

    // 1. Inbox card: verify Feedback on the form is gone, vote + reload, capture
    const cardUrl = `${bench.base}/inbox/${encodeURIComponent(card.id)}`;
    await page.goto(cardUrl);
    await page.locator('.inbox-talk').waitFor();
    assert.equal(await page.getByRole('button', { name: /^Feedback on the form/ }).count(), 0, 'Feedback on the form removed');
    await voteAndReload(page, cardUrl, 'up', 'clair');
    await page.screenshot({ path: join(shots, 'after-card-1291-light.png') });

    // 2. HTML page: verify old buttons gone, placeholder EN, Tab inside vote first, Enter/Escape keep focus on vote
    const pageUrl = `${bench.base}/artifacts/${encodeURIComponent(pageReceipt.id)}`;
    await page.goto(pageUrl);
    await page.locator('.pend').waitFor();
    assert.equal(await page.getByRole('button', { name: 'Understood well', exact: true }).count(), 0, 'Understood well removed');
    assert.equal(await page.getByRole('button', { name: 'Not understood well', exact: true }).count(), 0, 'Not understood well removed');
    const pageVote = page.locator('.ovote').first();
    await pageVote.scrollIntoViewIfNeeded();
    await pageVote.locator('button[data-vote="up"]').click();
    const pageInput = pageVote.locator('.ovote__input');
    await pageInput.waitFor();
    assert.ok((await pageInput.getAttribute('placeholder') ?? '').includes('Why?'), 'EN placeholder invites tailored explanation');
    await page.screenshot({ path: join(shots, 'after-page-placeholder-1291-light.png') });

    // Tab while editing stays inside .ovote first (input -> Save -> Clear)
    await page.keyboard.press('Tab');
    const onSave = await page.evaluate(() => ({ cls: document.activeElement?.className ?? '', inside: !!document.activeElement?.closest('.ovote') }));
    assert.ok(onSave.inside && onSave.cls.includes('ovote__save'), `Tab from input goes to Save inside .ovote, got ${JSON.stringify(onSave)}`);
    await page.keyboard.press('Tab');
    const onClear = await page.evaluate(() => ({ cls: document.activeElement?.className ?? '', inside: !!document.activeElement?.closest('.ovote') }));
    assert.ok(onClear.inside && onClear.cls.includes('ovote__clear'), `Tab from Save goes to Clear inside .ovote, got ${JSON.stringify(onClear)}`);
    await pageInput.focus();
    await pageInput.fill('concret');
    await pageInput.press('Enter');
    await pageInput.waitFor({ state: 'detached' });
    await settleFrames(page);
    const afterEnter = await page.evaluate(() => ({
      tag: document.activeElement?.tagName ?? '',
      vote: document.activeElement?.getAttribute('data-vote'),
      inside: !!document.activeElement?.closest('.ovote'),
    }));
    assert.ok(afterEnter.inside && afterEnter.tag === 'BUTTON' && afterEnter.vote === 'up', `Enter keeps focus on vote button, got ${JSON.stringify(afterEnter)}`);
    await page.keyboard.press('Tab');
    const tabAfterEnter = await page.evaluate(() => ({
      tag: document.activeElement?.tagName ?? '',
      vote: document.activeElement?.getAttribute('data-vote'),
      inside: !!document.activeElement?.closest('.ovote'),
    }));
    assert.ok(tabAfterEnter.inside && tabAfterEnter.vote === 'down', `Tab after Enter stays inside .ovote first (not textarea), got ${JSON.stringify(tabAfterEnter)}`);

    // Reopen and press Escape -> keeps focus on vote button, next Tab stays inside .ovote
    await pageVote.locator('button[data-vote="up"]').click();
    await pageInput.waitFor();
    await pageInput.press('Escape');
    await pageInput.waitFor({ state: 'detached' });
    await settleFrames(page);
    const afterEsc = await page.evaluate(() => ({
      tag: document.activeElement?.tagName ?? '',
      vote: document.activeElement?.getAttribute('data-vote'),
      inside: !!document.activeElement?.closest('.ovote'),
    }));
    assert.ok(afterEsc.inside && afterEsc.tag === 'BUTTON' && afterEsc.vote === 'up', `Escape keeps focus on vote button, got ${JSON.stringify(afterEsc)}`);
    await page.keyboard.press('Tab');
    const tabAfterEsc = await page.evaluate(() => ({
      tag: document.activeElement?.tagName ?? '',
      vote: document.activeElement?.getAttribute('data-vote'),
      inside: !!document.activeElement?.closest('.ovote'),
    }));
    assert.ok(tabAfterEsc.inside && tabAfterEsc.vote === 'down', `Tab after Escape stays inside .ovote first (not textarea), got ${JSON.stringify(tabAfterEsc)}`);

    await voteAndReload(page, pageUrl, 'up', 'concret');
    await page.screenshot({ path: join(shots, 'after-page-end-1291-light.png') });

    // 3. Native documents (course & video reader): verify old rating gone, vote + reload, capture
    const docUrl = `${bench.base}/bibliotheque/synthetic-vote-doc`;
    const videoUrl = `${bench.base}/bibliotheque/synthetic-vote-video`;
    await page.goto(docUrl);
    await page.locator('.pend').waitFor();
    assert.equal(await page.getByRole('button', { name: 'Understood well', exact: true }).count(), 0, 'Doc Understood well removed');
    await voteAndReload(page, docUrl, 'up', 'utile');
    await page.screenshot({ path: join(shots, 'after-doc-end-1291-light.png') });

    // 4. /matin: vote + reload, capture
    const matinUrl = `${bench.base}/matin`;
    await voteAndReload(page, matinUrl, 'up', 'net');
    await page.screenshot({ path: join(shots, 'after-matin-1291-light.png') });

    // 5. /work (Work brief screen he opens at /work): has vote control, persists and matches /reprise
    const workRouteUrl = `${bench.base}/work`;
    const repriseUrl = `${bench.base}/reprise`;
    await voteAndReload(page, workRouteUrl, 'down', 'verbeux');
    assert.equal(await page.locator('.ovote').first().getAttribute('data-ovote-kind'), 'work-brief', '/work vote kind is work-brief');
    await page.screenshot({ path: join(shots, 'after-work-1291-light.png') });
    await page.goto(repriseUrl);
    await page.locator('.ovote button[data-vote="down"]').filter({ hasText: '👎 verbeux' }).waitFor({ timeout: 5000 });
    await page.screenshot({ path: join(shots, 'after-reprise-1291-light.png') });
    await ctx.close();

    // ── Dark mode 1291 px + FR placeholder check ──
    bench.resetDisplay({ 'master-board.theme': 'dark' });
    const darkCtx = await browser.newContext({ viewport: { width: 1291, height: 900 }, colorScheme: 'dark' });
    await darkCtx.addInitScript(() => { try { localStorage.setItem('master-board.locale', 'fr'); localStorage.setItem('master-board.theme', 'dark'); } catch {} });
    const darkPage = await darkCtx.newPage();
    await darkPage.goto(cardUrl);
    await darkPage.locator('.ovote button[data-vote="up"]').filter({ hasText: '👍 clair' }).waitFor();
    await darkPage.locator('.inbox-talk').scrollIntoViewIfNeeded();
    await darkPage.screenshot({ path: join(shots, 'after-card-1291-dark.png') });
    await darkPage.goto(pageUrl);
    await darkPage.locator('.ovote button[data-vote="up"]').click();
    const frInput = darkPage.locator('.ovote__input');
    await frInput.waitFor();
    assert.ok((await frInput.getAttribute('placeholder') ?? '').includes('Pourquoi ?'), 'FR placeholder invites tailored explanation');
    await frInput.press('Escape');
    await frInput.waitFor({ state: 'detached' });
    await settleFrames(darkPage);
    assert.ok(await darkPage.evaluate(() => !!document.activeElement?.closest('.ovote')), 'FR Escape keeps focus on vote');
    await darkCtx.close();

    // ── Mobile 390 px light: Inbox sticky bar clearance, Library course & video near-bottom clearance, /work ──
    bench.resetDisplay({ 'master-board.theme': 'light' });
    const mobCtx = await browser.newContext({ viewport: { width: 390, height: 844 }, colorScheme: 'light' });
    await mobCtx.addInitScript(() => { try { localStorage.setItem('master-board.locale', 'en'); localStorage.setItem('master-board.theme', 'light'); } catch {} });
    const mob = await mobCtx.newPage();

    // 390 px Inbox: open vote near bottom -> input & Save strictly above .inbox-actions and inside viewport
    await mob.goto(cardUrl);
    const mobInboxVote = mob.locator('.ovote').first();
    await mobInboxVote.waitFor();
    await mob.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await settleFrames(mob);
    await mobInboxVote.locator('button[data-vote="down"]').click();
    await assertFormClear(mob, mobInboxVote, '390-light inbox');
    await mob.screenshot({ path: join(shots, 'after-inbox-390-light.png') });
    await mobInboxVote.locator('.ovote__input').fill('long');
    await mobInboxVote.locator('.ovote__input').press('Enter');
    await mobInboxVote.locator('.ovote__input').waitFor({ state: 'detached' });
    await mobInboxVote.locator('button[data-vote="down"]').filter({ hasText: '👎 long' }).waitFor();

    // 390 px Library (course): tap vote near bottom -> field & Save scroll into view
    await mob.goto(docUrl);
    const mobCourseVote = mob.locator('.ovote').first();
    await scrollVoteNearBottom(mob, mobCourseVote);
    await mobCourseVote.locator('button[data-vote="down"]').click();
    await assertFormClear(mob, mobCourseVote, '390-light library course');
    await mob.screenshot({ path: join(shots, 'after-library-390-light.png') });
    await mobCourseVote.locator('.ovote__input').fill('abstrait');
    await mobCourseVote.locator('.ovote__input').press('Enter');
    await mobCourseVote.locator('.ovote__input').waitFor({ state: 'detached' });

    // 390 px Library (video): tap vote near bottom -> field & Save scroll into view
    await mob.goto(videoUrl);
    const mobVideoVote = mob.locator('.ovote').first();
    await scrollVoteNearBottom(mob, mobVideoVote);
    await mobVideoVote.locator('button[data-vote="up"]').click();
    await assertFormClear(mob, mobVideoVote, '390-light library video');
    await mob.screenshot({ path: join(shots, 'after-library-video-390-light.png') });
    await mobVideoVote.locator('.ovote__input').fill('rythme');
    await mobVideoVote.locator('.ovote__input').press('Enter');
    await mobVideoVote.locator('.ovote__input').waitFor({ state: 'detached' });

    // 390 px Page, /matin, /work
    await voteAndReload(mob, pageUrl, 'down', 'dense', true);
    await voteAndReload(mob, pageUrl, 'up', 'concret', true);
    await mob.screenshot({ path: join(shots, 'after-page-end-390-light.png') });
    await voteAndReload(mob, matinUrl, 'down', 'bref', true);
    await voteAndReload(mob, workRouteUrl, 'up', 'precis', true);
    await mobCtx.close();

    // ── Mobile 390 px dark (FR): /matin Save clears .cbubble ──
    bench.resetDisplay({ 'master-board.theme': 'dark' });
    const mobDarkCtx = await browser.newContext({ viewport: { width: 390, height: 844 }, colorScheme: 'dark' });
    await mobDarkCtx.addInitScript(() => { try { localStorage.setItem('master-board.locale', 'fr'); localStorage.setItem('master-board.theme', 'dark'); } catch {} });
    const mobDark = await mobDarkCtx.newPage();
    await mobDark.goto(matinUrl);
    const mobMatinVote = mobDark.locator('.ovote').first();
    await mobMatinVote.waitFor();
    await mobDark.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await settleFrames(mobDark);
    await mobMatinVote.locator('button[data-vote="up"]').click();
    assert.ok((await mobMatinVote.locator('.ovote__input').getAttribute('placeholder') ?? '').includes('Pourquoi ?'));
    await assertFormClear(mobDark, mobMatinVote, '390-dark matin FR');
    await mobDark.screenshot({ path: join(shots, 'after-matin-390-dark.png') });
    await mobDarkCtx.close();

    // ── Republish HTML page to v2 -> v1 vote stays pinned to v1 snapshot! ──
    bench.resetDisplay({ 'master-board.theme': 'light' });
    bench.service.pages.publish({ id: 'synthetic-vote-page', title: 'Synthetic decision page',
      html: html('Version two completely rewrites the cache policy.'), project: 'master-board', purpose: 'decide', origin: 'work' }, source);
    const examples = await bench.service.examples({ kind: 'decision-page' });
    assert.equal(examples.examples.length, 1);
    assert.equal(examples.examples[0].version, '1');
    assert.equal(examples.examples[0].vote, 'up');
    assert.equal(examples.examples[0].word, 'concret');
    assert.match(examples.examples[0].snapshot ?? '', /Version one keeps the cache bound tight/);
    assert.doesNotMatch(examples.examples[0].snapshot ?? '', /Version two completely rewrites/);

    // Verify v2 opens unvoted while v1 keeps 👍 concret
    const v2Ctx = await browser.newContext({ viewport: { width: 1291, height: 900 }, colorScheme: 'light' });
    await v2Ctx.addInitScript(() => { try { localStorage.setItem('master-board.locale', 'en'); localStorage.setItem('master-board.theme', 'light'); } catch {} });
    const v2Page = await v2Ctx.newPage();
    await v2Page.goto(pageUrl);
    const v2Vote = v2Page.locator('.ovote').first();
    await v2Vote.waitFor();
    assert.equal(await v2Vote.getAttribute('data-ovote-version'), '2');
    assert.equal(await v2Vote.locator('button[data-vote="up"]').getAttribute('aria-pressed'), 'false');
    await v2Ctx.close();

    // ── Observer sees counts only, no word, no vote buttons (page & /work) ──
    const obsCtx = await browser.newContext({ viewport: { width: 1291, height: 900 }, colorScheme: 'light' });
    await obsCtx.addInitScript(() => { try { localStorage.setItem('master-board.locale', 'en'); localStorage.setItem('master-board.theme', 'light'); } catch {} });
    const obsPage = await obsCtx.newPage();
    await obsPage.goto(`${pageUrl}?v=1&observer=1`);
    const obsVote = obsPage.locator('.ovote--observer').first();
    await obsVote.waitFor();
    await obsVote.scrollIntoViewIfNeeded();
    await obsVote.locator('[data-vote-count="up"]').filter({ hasText: '👍 1' }).waitFor();
    await obsVote.locator('[data-vote-count="down"]').filter({ hasText: '👎 0' }).waitFor();
    assert.equal(await obsVote.locator('button').count(), 0, 'observer has no vote buttons');
    const obsText = (await obsVote.textContent()) ?? '';
    assert.ok(!obsText.includes('concret'), 'observer never sees the word');
    await obsPage.screenshot({ path: join(shots, 'after-observer-1291-light.png') });

    await obsPage.goto(`${workRouteUrl}?observer=1`);
    const obsWorkVote = obsPage.locator('.ovote--observer').first();
    await obsWorkVote.waitFor();
    assert.equal(await obsWorkVote.locator('button').count(), 0, '/work observer has no vote buttons');
    assert.ok(!((await obsWorkVote.textContent()) ?? '').includes('precis'), '/work observer never sees the word');
    await obsCtx.close();

    // ── Evening review (#607): votes appear in next feedback-review event as kind: rating ──
    const nightAt = Date.parse(`${date}T22:31:00Z`);
    bench.service.feedbackReviews.setClock(() => nightAt);
    const items = (include: string[]) => (bench.service as unknown as { feedbackReviewItems(include: string[]): Promise<FeedbackReviewItem[]> }).feedbackReviewItems(include);
    const routine = new FeedbackReviewRoutine(bench.service.feedbackReviews, { enabled: () => true, editorReady: () => true, items, now: () => nightAt });
    const run = await routine.tick();
    assert.equal(run?.outcome, 'running');
    const evRow = bench.store.db.prepare("SELECT payload FROM personal_agent_events WHERE role='editor' AND type='feedback-review' ORDER BY rowid DESC LIMIT 1").get() as { payload: string } | undefined;
    assert.ok(evRow, 'feedback-review event emitted');
    const payload = JSON.parse(evRow.payload).payload as FeedbackReviewPayload;
    assert.equal(payload.counts.ratings, 6, 'all 6 rated outputs (card, page, course, video, matin, work-brief) join the evening review');
    const pageRating = payload.items.find(it => it.kind === 'rating' && it.outputKind === 'decision-page');
    assert.ok(pageRating && pageRating.kind === 'rating', 'decision-page vote present in evening review');
    assert.equal(pageRating.vote, 'up');
    assert.equal(pageRating.word, 'concret');
    assert.equal(pageRating.version, '1');

    console.error('output-votes-605 e2e passed (1291px, 390px, dark, /work, Inbox/Library/matin clearance, focus/Tab/placeholder, republish pin, observer counts, evening review)');
  }
} finally {
  await browser?.close();
  await content.close();
  await bench.stop();
}
