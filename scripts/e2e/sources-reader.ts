// Raw sources (#157): a concept page's citation opens the reader with the passage centred and highlighted, Back
// returns to the page; highlights and comments persist; imported annotations show as his notes; the Library files
// sources under topics; ⌘K adds a source by its link. 1440 and 390 px, light and dark. Synthetic sources only.
// node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/sources-reader.ts --no-write
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, type Page } from 'playwright-core';
import { sourcePath } from '../../shared/sources';
import type { MainAgentEntry } from '../../shared/main-agents';

const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Run under scripts/chat-bench/run.ts.');
const shots = resolve('.local/e2e/sources-reader');
mkdirSync(shots, { recursive: true });
const { Bench } = await import('../chat-bench/server');
const bench = new Bench();
await bench.start(process.env.CHAT_BENCH_DIST!);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
const step = (text: string) => console.error(`step: ${text}`);

// The Tutor receives an asked comment; delivery itself is stubbed.
const tutor = `claude:${randomUUID()}`;
const entries = [{ id: 'tutor', label: 'Tutor', sessionId: tutor, backing: { kind: 'role', role: 'tutor' }, provider: 'claude', order: 0, removable: false }] as unknown as MainAgentEntry[];
bench.service.mainAgents.snapshot = () => ({ version: 1, entries });
const sent: { target: string; text: string }[] = [];
(bench.service as any).sendQuestionAnswer = async (target: string, text: string) => { sent.push({ target, text }); return { state: 'queued', code: null }; };

/* ───────────── Synthetic raw layer, at the bench's own learning root ───────────── */
const learning = join(home, 'Regie', 'learning'), sources = join(learning, 'knowledge', 'sources');
const sha = (text: string) => createHash('sha256').update(text).digest('hex');
function source(id: string, versions: string[], meta: Record<string, unknown>, files: Record<string, unknown> = {}) {
  const dir = join(sources, id);
  mkdirSync(join(dir, 'versions'), { recursive: true });
  const rows = versions.map((text, index) => { writeFileSync(join(dir, 'versions', `${sha(text)}.md`), text); return { sha256: sha(text), file: `versions/${sha(text)}.md`, added: `2026-11-0${index + 5}T10:00:00+01:00`, supersedes: index ? sha(versions[index - 1]) : null }; });
  writeFileSync(join(dir, 'meta.json'), JSON.stringify({ id, key: `url:synthetic.invalid/${id}`, url: `https://synthetic.invalid/${id}`, added: '2026-11-07', use: 'study', current: rows.at(-1)!.sha256, versions: rows, page_artifact: null, ...meta }));
  for (const [name, value] of Object.entries(files)) writeFileSync(join(dir, name), JSON.stringify(value));
  return rows.map(row => row.sha256);
}
const filler = (n: number) => `Layer note ${n}: the synthetic agent writes a short note after each session, and a later pass reads the raw transcript again to keep the note honest.`;
const body = (changed: boolean) => ['# Synthetic memory in layers', '', 'Raw transcripts sit at the bottom layer and are never edited.', '',
  ...Array.from({ length: 12 }, (_, i) => [filler(i + 1), '']).flat(),
  '## Dreaming over the raw layer', '',
  changed ? 'An offline pass rereads every transcript and corrects notes that went stale.' : 'An offline pass rereads every transcript and fixes notes that went stale.', '',
  ...Array.from({ length: 10 }, (_, i) => [filler(i + 13), '']).flat(),
  '## Keeping the top layer small', '',
  'The always-loaded index must stay small, because every session pays for it and a wrong line spreads everywhere.', '',
  '- Notes point back to the passage they came from.', '- Wiki pages link one subject together.', '',
  ...Array.from({ length: 12 }, (_, i) => [filler(i + 23), '']).flat(),
].join('\n');
const article = 'synthetic-memory-in-layers', talk = 'synthetic-coordination-talk', unfiled = 'synthetic-unfiled-post';
const shas = source(article, [body(false), body(true)], { kind: 'post', title: 'Synthetic memory in layers', author: 'Synthetic Lab', authority: 'primary', published: '2026-11-06', date: '2026-11-06' }, {
  'claims.json': { claims: [
    { claimId: 'c1', sourceId: article, sha256: sha(body(true)), quote: 'Raw transcripts sit at the bottom layer and are never edited.', locator: { kind: 'section', value: 'Intro' }, kind: 'observed', speaker: 'Synthetic Lab', statedAt: '2026-11-06' },
    { claimId: 'c2', sourceId: article, sha256: sha(body(true)), quote: 'An offline pass rereads every transcript and corrects notes that went stale.', locator: { kind: 'section', value: 'Dreaming over the raw layer' }, kind: 'observed', speaker: 'Synthetic Lab', statedAt: '2026-11-06' },
    { claimId: 'c3', sourceId: article, sha256: sha(body(true)), quote: 'The always-loaded index must stay small', locator: { kind: 'section', value: 'Keeping the top layer small' }, kind: 'opinion', speaker: 'Synthetic Lab', statedAt: '2026-11-06' },
  ], notes: [] },
  'annotations.json': { schema: 'learning.annotations/1', sourceId: article, annotations: [
    { id: 'h1', type: 'highlight', author: 'owner', enteredBy: 'tutor', enteredAt: '2026-11-07', via: 'synthetic chat', target: { sourceId: article, sha256: sha(body(true)), selector: { type: 'TextQuoteSelector', exact: 'Notes point back to the passage they came from.', prefix: 'everywhere.\n\n- ' } } },
    { id: 'h2', type: 'highlight', author: 'owner', enteredBy: 'tutor', enteredAt: '2026-11-07', via: 'synthetic chat', target: { sourceId: article, sha256: sha(body(true)), selector: { type: 'TextQuoteSelector', exact: 'every session pays for it', prefix: 'small, because ' } },
      comment: { text: 'Same budget problem as the coordination talk: what is loaded every time must be tiny.', original: 'synthetic words, as he said them in chat', links: [{ sourceId: talk, why: 'the same budget problem for coordination' }] } },
    { id: 'h3', type: 'highlight', author: 'owner', enteredBy: 'tutor', enteredAt: '2026-11-07', target: { sourceId: article, sha256: sha(body(false)), selector: { type: 'TextQuoteSelector', exact: 'fixes notes that went stale' } } },
  ] },
});
source(talk, ['A synthetic talk on coordination between many agents.\n\nMinimal structure lets agents coordinate; the speaker gives no measure of it.\n'], { kind: 'video', title: 'Synthetic coordination talk', author: 'Synthetic Speaker', authority: 'primary', published: '2026-09-17' }, {
  'claims.json': { claims: [], notes: [{ noteId: 'trend-synthetic', kind: 'trend', text: 'Both sources move memory and coordination into the model, with little structure around it.', claimIds: [], sourceIds: [article, talk], links: [], author: 'tutor', at: '2026-11-07', status: 'open' }] },
});
source(unfiled, ['A synthetic post nobody filed yet.\n\nIt waits for the Tutor to file it under a topic.\n'], { kind: 'post', title: 'Synthetic post to file', author: 'Synthetic Blogger', authority: 'blog', published: '2026-11-01' });

// A concept page (the Tutor's wiki layer) cites two passages of the article.
const bundle = join(home, 'concept-bundle');
mkdirSync(bundle);
writeFileSync(join(bundle, 'document.json'), JSON.stringify({ schema: 'master-board.document/1', lang: 'en', blocks: [
  { type: 'text', id: 'intro', markdown: 'An agent keeps memory in layers. The raw layer is never edited, and every claim points to its passage.' },
  { type: 'heading', id: 'seen', level: 2, text: 'Seen in' },
  { type: 'text', id: 'cite-dream', markdown: `A later pass corrects stale notes ([open the passage](${sourcePath(article, { q: 'An offline pass rereads every transcript', p: 'Dreaming over the raw layer ' })})).` },
  { type: 'text', id: 'cite-small', markdown: `The always-loaded layer stays small ([claim c3](${sourcePath(article, { claim: 'c3' })})).` },
] }));
const concept = 'savoir-synthetic-agent-memory';
bench.service.artifacts.register({ schema: 'master-board.artifact/1', id: concept, title: 'How a synthetic agent keeps memory', kind: 'explanation', summary: 'Synthetic concept page.',
  document: 'document.json', project: 'learning', purpose: 'teach', links: [], questions: [], conceptIds: ['alwayson'], creator: null } as never, bundle);
// A Board note on the passage the new version changed: it shows as "passage changed".
const orphan = bench.service.pageNotes.create(article, { requestId: randomUUID(), pageVersion: 1, kind: 'comment', text: 'Synthetic note on the old wording.', anchor: { selector: { exact: 'fixes notes that went stale' } } }, { kind: 'owner' }, { store: 'source', revision: shas[0] });

/* ───────────── Browser ───────────── */
const errors: string[] = [];
async function until(check: () => boolean | Promise<boolean>, name: string) {
  const end = Date.now() + 10_000;
  while (!(await check())) { if (Date.now() >= end) throw Error(`Timed out: ${name}`); await new Promise(done => setTimeout(done, 50)); }
}
/** The cited passage's centre against the reader's scroll box, and whether it is painted. */
const passage = (page: Page) => page.evaluate(() => {
  const highlight = CSS.highlights.get('mb-source-target');
  const range = highlight ? highlight.values().next().value as Range | undefined : undefined;
  const scroller = document.querySelector('.srcr__scroll');
  if (!range || !scroller) return null;
  const box = scroller.getBoundingClientRect();
  const rect = range.getBoundingClientRect();
  return { offset: Math.round(rect.top + rect.height / 2 - (box.top + box.height / 2)), text: range.toString() };
});
/** Select a passage of the source text, as a mouse would. */
const select = (page: Page, text: string) => page.evaluate(wanted => {
  const root = document.querySelector('.srcr__article')!;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const at = node.textContent!.indexOf(wanted);
    if (at < 0) continue;
    (node.parentElement as HTMLElement).scrollIntoView({ block: 'center' });
    const range = document.createRange(); range.setStart(node, at); range.setEnd(node, at + wanted.length);
    const selection = getSelection()!; selection.removeAllRanges(); selection.addRange(range);
    root.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    return true;
  }
  return false;
}, text);
/** Select, then wait for the bar over the selection; a second try when a closing thread took the first one. */
async function selectWithBar(page: Page, text: string) {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    assert.ok(await select(page, text), `the passage "${text}" is in the reader`);
    try { await page.locator('.note-bar').waitFor({ timeout: 1000 }); await page.waitForTimeout(150); return; } catch { await page.waitForTimeout(200); }
  }
  throw Error(`No selection bar over "${text}"`);
}
async function checkLayout(page: Page, label: string) {
  const result = await page.evaluate(() => {
    let smallest = Infinity, small = '';
    const walker = document.createTreeWalker(document.querySelector('.srcr') ?? document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const parent = node.parentElement;
      if (!parent || !node.textContent?.trim() || !parent.getClientRects().length || parent.closest('[aria-hidden="true"],.sr-only')) continue;
      const style = getComputedStyle(parent);
      if (style.visibility === 'hidden' || style.display === 'none') continue;
      const size = Number.parseFloat(style.fontSize);
      if (size < smallest) { smallest = size; small = `${parent.tagName.toLowerCase()}.${parent.className} "${node.textContent.trim().slice(0, 30)}"`; }
    }
    return { smallest, small, overflow: document.documentElement.scrollWidth > innerWidth + 1 };
  });
  assert.ok(result.smallest >= 14, `${label}: no text under 14 px (found ${result.smallest} on ${result.small})`);
  assert.equal(result.overflow, false, `${label}: no horizontal page overflow`);
}

let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
try {
  browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM, args: ['--use-mock-keychain', '--password-store=basic', '--no-first-run', '--no-default-browser-check'] });

  /* The full journey once, wide and light: concept page → passage centred → Back; notes persist; imported notes. */
  {
    step('concept page → cited passage');
    const context = await browser.newContext({ viewport: { width: 1440, height: 950 }, colorScheme: 'light' });
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(`${bench.base}/bibliotheque/${concept}?read=1`);
    await page.getByRole('link', { name: 'open the passage' }).waitFor();
    await page.screenshot({ path: join(shots, 'concept-page-light-1440.png') });
    await page.getByRole('link', { name: 'open the passage' }).click();
    await page.locator('.srcr__article').waitFor();
    await until(async () => (await passage(page)) !== null, 'the cited passage is painted');
    await page.waitForTimeout(300);
    const centred = (await passage(page))!;
    assert.equal(centred.text, 'An offline pass rereads every transcript');
    assert.ok(Math.abs(centred.offset) <= 40, `the passage is centred (off by ${centred.offset} px)`);
    assert.match(page.url(), new RegExp(`/sources/${article}#q=`));
    assert.equal(await page.locator('.srcr__head h1').innerText(), 'Synthetic memory in layers');
    assert.match(await page.locator('.srcr__meta').innerText(), /Synthetic Lab · published 6 Nov 2026 · captured 7 Nov 2026 · Primary research · Original/);
    await page.screenshot({ path: join(shots, 'reader-passage-light-1440.png') });
    step('Back to the concept page');
    await page.locator('.srcr__back').getByText('Back to How a synthetic agent keeps memory').waitFor();
    await page.locator('.srcr__back').click();
    await until(() => page.url().includes(`/bibliotheque/${concept}`), 'Back returns to the concept page');
    await page.getByRole('link', { name: 'claim c3' }).click();
    await until(async () => (await passage(page))?.text === 'The always-loaded index must stay small', 'a claim link opens its passage');
    assert.equal(await page.locator('.srcr__claim-mark.is-on').innerText(), 'c3');

    step('his imported notes, connections and the Tutor notes');
    await until(async () => await page.locator('[data-thread-card]').count() >= 4, 'imported notes and the Board note in the margin');
    const margin = await page.locator('.notes-margin').innerText();
    assert.ok(margin.includes('Same budget problem as the coordination talk'), 'his imported comment');
    assert.ok(margin.includes('Connects to Synthetic coordination talk'), 'the source his comment connects');
    assert.ok(margin.includes('Passage changed'), 'a note whose passage the new version changed');
    const rels = await page.locator('.srcr__rels').innerText();
    assert.ok(rels.includes('Cited by') && rels.includes('How a synthetic agent keeps memory') && rels.includes('2 passages'));
    assert.ok(rels.includes('Connected by you') && rels.includes('the same budget problem for coordination'));
    assert.ok(rels.includes('The Tutor’s notes') && rels.includes('Trend'));
    assert.equal(bench.service.pageNotes.list(article, 'source').filter(note => note.author.kind === 'owner').length, 4, 'three imported, one Board note');
    await page.locator('.srcr__scroll').evaluate(node => { node.scrollTop = node.scrollHeight; });
    await page.locator('[data-thread-card]').filter({ hasText: 'Same budget problem' }).scrollIntoViewIfNeeded();
    await page.waitForTimeout(200);
    await page.screenshot({ path: join(shots, 'reader-imported-notes-light-1440.png') });
    await page.locator('[data-thread-card]').filter({ hasText: 'Same budget problem' }).click();
    await page.locator('.thread-panel').getByText('Your words, as you said them').click();
    assert.ok((await page.locator('.thread-panel').innerText()).includes('synthetic words, as he said them in chat'));
    await page.screenshot({ path: join(shots, 'reader-thread-light-1440.png') });
    await page.keyboard.press('Escape');

    step('highlight, comment and ask the Tutor; they persist');
    const before = bench.service.pageNotes.list(article, 'source').length;
    await selectWithBar(page, 'Layer note 3: the synthetic agent writes');
    await page.locator('.note-bar').getByRole('button', { name: 'Highlight' }).click();
    await until(() => bench.service.pageNotes.list(article, 'source').length === before + 1, 'the highlight is saved');
    // Saving opens the thread beside the passage; he closes it to go on reading.
    await page.keyboard.press('Escape');
    await page.waitForTimeout(300);
    await selectWithBar(page, 'keep the note honest');
    await page.locator('.note-bar').getByRole('button', { name: 'Comment' }).click();
    await page.locator('.note-card--draft').getByRole('textbox', { name: 'Your comment' }).fill('Synthetic comment kept to myself.');
    assert.equal(await page.locator('.note-card--draft').getByRole('checkbox', { name: 'Send to the Tutor' }).isChecked(), false, 'a comment stays his');
    await page.locator('.note-card--draft .note-composer__send').click();
    await until(() => bench.service.pageNotes.list(article, 'source').length === before + 2, 'the comment is saved');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(300);
    await selectWithBar(page, 'Raw transcripts sit at the bottom layer');
    await page.locator('.note-bar').getByRole('button', { name: 'Ask the Tutor' }).click();
    await page.locator('.note-card--draft').getByRole('textbox', { name: 'Your question to the Tutor' }).fill('Is the raw layer ever compacted?');
    assert.equal(await page.locator('.note-card--draft').getByRole('checkbox', { name: 'Send to the Tutor' }).isChecked(), true);
    await page.locator('.note-card--draft .note-composer__send').click();
    await until(() => sent.length === 1, 'the question reaches the Tutor');
    assert.equal(sent[0].target, tutor);
    assert.ok(sent[0].text.includes('Passage: "Raw transcripts sit at the bottom layer"'));
    await page.reload();
    await page.locator('.srcr__article').waitFor();
    await until(async () => (await page.evaluate(() => CSS.highlights.get('mb-note')?.size ?? 0)) >= 5, 'his highlights are painted again after a reload');
    const reloaded = await page.locator('.notes-margin').innerText();
    assert.ok(reloaded.includes('Synthetic comment kept to myself.') && reloaded.includes('Is the raw layer ever compacted?'), 'comments persist');
    const mine = bench.service.pageNotes.list(article, 'source').filter(note => note.createdAt > orphan.createdAt);
    assert.ok(mine.every(note => note.revision === shas[1] && note.pageVersion === 2), 'new notes are on the current version');
    await context.close();
  }

  /* Every width and theme: the cited passage, centred; the Library's sources; the link box. */
  for (const theme of ['light', 'dark'] as const) for (const width of [1440, 390]) {
    step(`${theme} ${width}`);
    const context = await browser.newContext({ viewport: { width, height: width === 390 ? 844 : 950 }, colorScheme: theme, isMobile: width === 390, hasTouch: width === 390 });
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(`${bench.base}${sourcePath(article, { q: 'every session pays for it', p: 'small, because ' })}`);
    await page.locator('.srcr__article').waitFor();
    await until(async () => (await passage(page))?.text === 'every session pays for it', 'the passage is painted');
    await page.waitForTimeout(300);
    const offset = (await passage(page))!.offset;
    assert.ok(Math.abs(offset) <= 40, `${theme} ${width}: the passage is centred (off by ${offset} px)`);
    await checkLayout(page, `reader ${theme} ${width}`);
    await page.screenshot({ path: join(shots, `reader-passage-${theme}-${width}.png`) });
    await page.locator('.srcr__scroll').evaluate(node => { node.scrollTop = 0; });
    await page.waitForTimeout(150);
    await page.screenshot({ path: join(shots, `reader-top-${theme}-${width}.png`) });
    await page.goto(`${bench.base}/bibliotheque`);
    await page.locator('.alib-sources').waitFor();
    const shelf = await page.locator('.alib-sources').innerText();
    assert.ok(shelf.includes('2 to file'), 'the folded sources line counts the unfiled sources');
    if (await page.locator('.alib-sources__fold').getAttribute('aria-expanded') === 'false') await page.locator('.alib-sources__fold').click();
    assert.ok((await page.locator('.alib-sources').innerText()).includes('Synthetic post to file'), 'unfiled sources wait in To file');
    await page.screenshot({ path: join(shots, `library-to-file-${theme}-${width}.png`) });
    await page.locator('[data-source-topic="alwayson"]').click();
    await page.locator('.alib-sources').getByText('Sources in this topic').waitFor();
    assert.ok((await page.locator('.alib-sources').innerText()).includes('Synthetic memory in layers'), 'the cited source sits under its topic');
    await page.screenshot({ path: join(shots, `library-sources-${theme}-${width}.png`) });
    await page.evaluate(() => localStorage.clear());
    if (width === 1440) {
      await page.keyboard.press('Meta+k');
      await page.getByRole('combobox').fill('https://synthetic.invalid/new-post');
      await page.getByRole('option', { name: /Add source: synthetic\.invalid/ }).waitFor();
      await page.keyboard.press('Enter');
      await page.getByRole('textbox', { name: 'Link to the source' }).waitFor();
      assert.equal(await page.getByRole('textbox', { name: 'Link to the source' }).inputValue(), 'https://synthetic.invalid/new-post');
      await page.waitForTimeout(500);
      await page.screenshot({ path: join(shots, `add-source-${theme}-1440.png`) });
      await page.keyboard.press('Escape');
    }
    await context.close();
  }
  assert.deepEqual(errors, []);
  console.error(`pass: sources reader, screenshots in ${shots}`);
} finally { await browser?.close(); await bench.stop(); }
