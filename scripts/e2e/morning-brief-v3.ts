import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium } from 'playwright-core';
import type { NewsEdition, NewsItem, NewsSection, NewsStory, NewsText } from '../../shared/news';

/* Morning brief v3 (#276): the day's headlines lead (as many as truly matter, here 5); a click opens the long
 * explanation in place, with its source link and the Coach's and the Tutor's notes. Nothing above the opened row moves
 * and the window does not scroll. The other entries stay in the five sections. Synthetic data only.
 * node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/morning-brief-v3.ts --no-write -- --out <dir>
 */
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_DATA_DIR !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') {
  throw Error('Run morning-brief-v3.ts through scripts/chat-bench/run.ts with its temporary home.');
}
const outAt = process.argv.indexOf('--out');
const out = resolve(outAt >= 0 ? process.argv[outAt + 1] : '.local/e2e/morning-brief-v3');
mkdirSync(out, { recursive: true });
const { Bench } = await import('../chat-bench/server');
const { newsDate } = await import('../../server/news-pipeline');
const { hashId } = await import('../../server/news-validation');
const bench = new Bench();
await bench.start(process.env.CHAT_BENCH_DIST!);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));

const tr = (en: string, fr: string = en): NewsText => ({ en, fr });
const date = newsDate(), at = new Date().toISOString(), day = (n: number) => new Date(Date.now() - n * 86400_000).toISOString();
const explain = (topic: string) => tr([
  `What it is. ${topic} (synthetic). The release adds one concrete capability, with a measured gain of 12 points on a public benchmark, according to the vendor.`,
  `How it works. The text describes the mechanism in two steps: the agent writes a plan, then a second pass checks each step against the tests before it runs. The cost is one extra model call per step.`,
  `Why it matters to you. Your local model project needs an evaluation you trust: this gives a second, independent check you can compare with your own grader. It also touches core:evals, your weakest skill today.`,
  `How to try it. Open the release notes, enable the option in a scratch repository, and run it on three tasks you already graded by hand. Count the true findings.`,
].join('\n\n'));
type Row = [NewsSection, string, string, string, string, string, number?];
// section, sourceId, url, title, what changed, why it matters, headline rank
const rows: Row[] = [
  ['uses', 'claude-code-releases', 'https://github.com/anthropics/claude-code/releases/tag/v9.9.9', 'Claude Code 9.9.9 (synthetic)', 'Synthetic: subagents can now share one scratch file.', 'Fewer hand-offs in your multi-agent runs.', 1],
  ['models', 'anthropic-news', 'https://www.anthropic.com/news/synthetic-model', 'A synthetic frontier model with a longer context', 'A synthetic model scores 71% on a coding benchmark, up from 64%.', 'Your harness can try the larger context on long agent runs.', 2],
  ['uses', 'chatgpt-codex-changelog', 'https://learn.chatgpt.com/docs/changelog', 'Codex: cloud tasks in the CLI (synthetic)', 'Synthetic: Codex starts cloud tasks from the terminal.', 'A second agent to compare on the same ticket.', 3],
  ['clinical', 'stat-ai', 'https://www.statnews.com/2026/11/14/synthetic-clinical-benchmark', 'A synthetic clinical benchmark for patient questions', 'A synthetic benchmark of 5,000 patient questions, with physician grades.', 'A ready test set for a local model.', 4],
  ['papers', 'arxiv-ai', 'https://arxiv.org/abs/2611.00001', 'Synthetic: graders that disagree less', 'A synthetic paper cuts grader disagreement by a third.', 'Graders are the weak point of your evals.', 5],
  ['models', 'qwen-models', 'https://huggingface.co/Qwen/Synthetic-8B', 'New model: Qwen/Synthetic-8B', 'Open weights of a synthetic 8B model, Apache-2.0.', 'A local model you can serve beside your own evals.'],
  ['uses', 'cursor-changelog', 'https://cursor.com/changelog', 'Cursor background agents (synthetic)', 'Synthetic: background agents open their own pull requests.', 'Another agent design to compare with yours.'],
  ['papers', 'huggingface-papers', 'https://arxiv.org/abs/2611.00002', 'Synthetic: KV cache compression at decode time', 'A synthetic method halves KV cache memory at decode.', 'Ties to the decode step you studied.'],
  ['try', 'claude-code-releases', 'https://github.com/anthropics/claude-code/releases/tag/v9.9.8', 'Claude Code 9.9.8 (synthetic)', 'Synthetic: a new /review command reads a diff with subagents.', 'A 15-minute check of review quality on your own diff.'],
];
const items: NewsItem[] = rows.map(([section, sourceId, url, title], i) => ({
  id: hashId(url + i), url, title, sourceId, publishedAt: day(i % 2), observedAt: at, kind: 'primary', scope: section === 'papers' ? 'abstract' : 'full',
  topics: ['agents'], note: `Synthetic item card for ${title}.`, claims: [], caveats: [], section: section === 'try' ? 'uses' : section, importance: i < 5 ? 5 : 3,
}));
const stories: NewsStory[] = rows.map(([section, , , title, changed, why, rank], i) => ({
  id: `entry-${i}`, section, headline: tr(title), whatChanged: tr(changed), whyItMatters: tr(why),
  nextStep: section === 'try' ? tr('Run `claude /review` on your last pull request and count the true findings.') : tr(''),
  ...(section === 'papers' ? { tradeoff: tr('Works when tasks have a rubric; breaks on open-ended answers; costs not stated.') } : {}),
  itemIds: [items[i].id], depth: 'read', topics: ['agents'], readingMinutes: 4, priority: i === 0 ? 'act' : 'know', takeaway: tr(changed),
  ...(rank && rank !== 3 ? { explanation: explain(title) } : {}),
  learnLinks: i === 4 ? [{ kind: 'skill', id: 'core:evals', label: 'Évals comme instrument principal' }] : [],
}));
const sources = bench.service.news.sources.current().items;
const edition: NewsEdition = {
  id: `news:${date}`, date, status: 'complete', scheduledAt: date + 'T07:30:00Z', startedAt: at, finishedAt: at, trigger: 'schedule', attempt: 1,
  runs: [], items, error: null, sourcesVersion: bench.service.news.sources.current().version,
  coverage: sources.map(s => ({ sourceId: s.id, state: s.access === 'personal' ? 'not-qualified' : 'read', checkedAt: at, items: 0, note: null })),
  brief: { lede: tr('Claude Code subagents now share a scratch file, and a synthetic frontier model leads this synthetic morning.'), stories, alsoNoted: [],
    coverageNote: tr('Every source was fetched.'), headlines: ['entry-0', 'entry-1', 'entry-2', 'entry-3', 'entry-4'] },
  roleNotes: {
    'entry-0': { coach: { importance: 'high', integrate: 'Use it in the harness of the synthetic main project this week.', at }, tutor: { importance: 'medium', integrate: 'A concrete case for core:agent-loop: predict what the shared file changes.', at } },
    'entry-3': { coach: { importance: 'high', integrate: 'A ready test set for the synthetic benchmark comparison.', at } },
  },
  collection: { since: day(1), at, sources: 49, read: 20, empty: 29, failed: 0, raw: 60, cards: 60, cardFallbacks: 0, explainChars: [9000, 8800, 9100, 8700] },
};
bench.service.news.saveEdition(edition);

const browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM, args: ['--use-mock-keychain', '--password-store=basic'] });
let checks = 0;
const check = (ok: unknown, name: string) => { assert.ok(ok, name); checks++; console.error(`pass ${name}`); };
try {
  for (const [width, theme] of [[1440, 'light'], [1440, 'dark'], [390, 'light']] as const) {
    bench.resetDisplay({ 'master-board.theme': theme });
    const context = await browser.newContext({ viewport: { width, height: 1000 }, colorScheme: theme });
    await context.addInitScript(t => { try { localStorage.setItem('master-board.locale', 'en'); localStorage.setItem('master-board.theme', t); } catch { /* sandboxed frame */ } }, theme);
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    const tag = `${width}-${theme}`;
    await page.goto(`${bench.base}/matin`);
    await page.locator('[data-brief-headlines]').waitFor();
    const heads = await page.locator('.headline__title').allInnerTexts();
    check(heads.length === 5 && heads[0].startsWith('Claude Code 9.9.9'), `${tag}: the five ranked headlines lead, in rank order (${heads.length})`);
    check(await page.locator('[data-headline-panel]').count() === 0, `${tag}: headlines start closed`);
    const inSections = await page.locator('article.entry').count();
    check(inSections === 4, `${tag}: the sections hold the other 4 entries, without repeating a headline (${inSections})`);
    await page.screenshot({ path: `${out}/matin-${tag}-headlines.png` });

    // Open the first headline: in place, no navigation, no window scroll, nothing above it moves.
    const row = page.locator('[data-headline="entry-0"] .headline__row');
    const url = page.url(), scroll = await page.evaluate(() => window.scrollY), top = await row.evaluate(n => n.getBoundingClientRect().top);
    const lede = await page.locator('.edition__lede').evaluate(n => n.getBoundingClientRect().top);
    await row.click();
    const panel = page.locator('[data-headline="entry-0"] [data-headline-panel]');
    await panel.waitFor();
    check(page.url() === url, `${tag}: opening stays on the page`);
    check(await page.evaluate(() => window.scrollY) === scroll, `${tag}: the window does not scroll`);
    check(Math.abs(await row.evaluate(n => n.getBoundingClientRect().top) - top) < 1, `${tag}: the clicked row does not move`);
    check(Math.abs(await page.locator('.edition__lede').evaluate(n => n.getBoundingClientRect().top) - lede) < 1, `${tag}: nothing above it moves`);
    check(await row.getAttribute('aria-expanded') === 'true', `${tag}: the row says it is open`);
    const paragraphs = await panel.locator('[data-explanation] p').count();
    check(paragraphs === 4, `${tag}: the long explanation shows its four parts (${paragraphs})`);
    check(await panel.locator('a.src__title[href^="https://github.com/anthropics/claude-code"]').count() === 1, `${tag}: the source link is in the opened row`);
    const notes = await panel.locator('[data-role-note]').evaluateAll(nodes => nodes.map(n => n.getAttribute('data-role-note')));
    check(JSON.stringify(notes) === '["coach","tutor"]', `${tag}: the Coach's and the Tutor's notes show under it (${notes})`);
    check((await panel.locator('[data-role-note="coach"]').innerText()).includes('synthetic main project'), `${tag}: the Coach's note reads in full`);
    const small = await page.locator('.headline__title, .headline__take, .headline__explanation p, .rolenote, .headlines__note').evaluateAll(nodes => nodes.filter(n => parseFloat(getComputedStyle(n).fontSize) < 14).length);
    check(small === 0, `${tag}: headline text is at least 14 px`);
    await page.screenshot({ path: `${out}/matin-${tag}-open.png` });
    await panel.evaluate(n => n.scrollIntoView({ block: 'center' }));
    await page.screenshot({ path: `${out}/matin-${tag}-open-explanation.png` });

    // A headline without a long explanation shows its short entry, said plainly.
    await page.locator('[data-headline="entry-2"] .headline__row').click();
    const missing = page.locator('[data-headline="entry-2"] [data-headline-panel]');
    check((await missing.innerText()).includes('No long explanation'), `${tag}: a missing explanation is said, with the short entry`);
    // Close again: the row returns to one line.
    await row.click();
    check(await page.locator('[data-headline="entry-0"] [data-headline-panel]').count() === 0, `${tag}: a second click closes it`);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    check(overflow <= 0, `${tag}: no sideways scroll (${overflow})`);
    const target = await page.locator('[data-headline="entry-0"] .headline__row').boundingBox();
    check(target !== null && target.height >= 44, `${tag}: a headline row is at least 44 px tall`);
    check(errors.length === 0, `${tag}: no page errors (${errors.join('; ')})`);
    await page.locator('[data-brief-section="uses"]').evaluate(n => n.scrollIntoView({ block: 'start' }));
    await page.screenshot({ path: `${out}/matin-${tag}-sections.png` });
    await context.close();
  }
  console.error(`${checks} checks passed. Captures in ${out}`);
} finally {
  await browser.close();
  await bench.stop();
}
