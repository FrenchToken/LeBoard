import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium } from 'playwright-core';
import type { NewsEdition, NewsItem, NewsSection, NewsStory, NewsText } from '../../shared/news';

/* Morning brief v2 (#266): the five fixed sections in order, each entry with its date, its link, what changed, why it
 * matters and its course or skill; a partial edition names its failed sources quietly. Synthetic data only.
 * node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/morning-brief-v2.ts --no-write -- --out <dir>
 */
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_DATA_DIR !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') {
  throw Error('Run morning-brief-v2.ts through scripts/chat-bench/run.ts with its temporary home.');
}
const outAt = process.argv.indexOf('--out');
const out = resolve(outAt >= 0 ? process.argv[outAt + 1] : '.local/e2e/morning-brief-v2');
mkdirSync(out, { recursive: true });
const { Bench } = await import('../chat-bench/server');
const { newsDate } = await import('../../server/news-pipeline');
const { hashId } = await import('../../server/news-validation');
const bench = new Bench();
await bench.start(process.env.CHAT_BENCH_DIST!);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));

const tr = (en: string, fr: string): NewsText => ({ en, fr });
const date = newsDate(), at = new Date().toISOString(), day = (n: number) => new Date(Date.now() - n * 86400_000).toISOString();
type Row = [NewsSection, string, string, string, string, string, string?];
// section, sourceId, url, title, what changed, why it matters, papers trade-off or try first step
const rows: Row[] = [
  ['models', 'anthropic-news', 'https://www.anthropic.com/news/synthetic-model', 'A synthetic frontier model with a longer context', 'A synthetic model scores 71% on a coding benchmark, up from 64%.', 'Your harness can try the larger context on long agent runs.'],
  ['models', 'openai-news', 'https://openai.com/index/synthetic-open-weights', 'Synthetic open-weight model release', 'Open weights of a 20B synthetic model, Apache-2.0.', 'A local model you can serve beside your own evals.'],
  ['models', 'huggingface-blog', 'https://huggingface.co/blog/synthetic-leaderboard', 'A synthetic agent leaderboard update', 'A synthetic leaderboard adds 200 long-horizon tasks.', 'A public check for the agent loop you study.'],
  ['uses', 'claude-code-releases', 'https://github.com/anthropics/claude-code/releases/tag/v9.9.9', 'Claude Code 9.9.9 (synthetic)', 'Synthetic: subagents can now share one scratch file.', 'Fewer hand-offs in your multi-agent runs.'],
  ['uses', 'chatgpt-codex-changelog', 'https://learn.chatgpt.com/docs/changelog', 'Codex: cloud tasks in the CLI (synthetic)', 'Synthetic: Codex starts cloud tasks from the terminal.', 'A second agent to compare on the same ticket.'],
  ['uses', 'claude-apps-release-notes', 'https://support.claude.com/en/articles/12138966-release-notes', 'Claude now makes short videos (synthetic)', 'Synthetic: Claude renders a narrated video from a page.', 'Your explainer pages could ship with a video.'],
  ['uses', 'cursor-changelog', 'https://cursor.com/changelog', 'Cursor background agents (synthetic)', 'Synthetic: background agents open their own pull requests.', 'Another agent design to compare with yours.'],
  ['papers', 'arxiv-ai', 'https://arxiv.org/abs/2611.00001', 'Synthetic: graders that disagree less', 'A synthetic paper cuts grader disagreement by a third.', 'Graders are the weak point of your evals.', 'Works when tasks have a rubric; breaks on open-ended answers; costs 3 grader calls per sample.'],
  ['papers', 'huggingface-papers', 'https://arxiv.org/abs/2611.00002', 'Synthetic: KV cache compression at decode time', 'A synthetic method halves KV cache memory at decode.', 'Ties to the decode step you studied.', 'Works on long contexts; breaks below 4k tokens; costs 2% accuracy.'],
  ['clinical', 'stat-ai', 'https://www.statnews.com/2026/11/14/synthetic-clinical-benchmark', 'A synthetic clinical benchmark for patient questions', 'A synthetic benchmark of 5,000 patient questions, with physician grades.', 'A ready test set for a local clinical model.'],
  ['clinical', 'arxiv-ai', 'https://arxiv.org/abs/2611.00003', 'Synthetic: an open clinical model on a laptop', 'A synthetic 8B clinical model runs on a laptop GPU.', 'A candidate for a local, private assistant.'],
  ['try', 'claude-code-releases', 'https://github.com/anthropics/claude-code/releases/tag/v9.9.8', 'Claude Code 9.9.8 (synthetic)', 'Synthetic: a new /review command reads a diff with subagents.', 'A 15-minute check of review quality on your own diff.', 'Run `claude /review` on your last pull request and count the true findings.'],
];
const items: NewsItem[] = rows.map(([section, sourceId, url, title, , , extra], i) => ({
  id: hashId(url + i), url, title, sourceId, publishedAt: day(i % 3), observedAt: at, kind: 'primary', scope: section === 'papers' ? 'abstract' : 'full',
  topics: ['agents'], note: `Synthetic reading note for ${title}.${extra ? ' ' + extra : ''}`, claims: [], caveats: [], section: section === 'try' ? 'uses' : section,
}));
const stories: NewsStory[] = rows.map(([section, , , title, changed, why, extra], i) => ({
  id: `entry-${i}`, section, headline: tr(title, title), whatChanged: tr(changed, changed), whyItMatters: tr(why, why),
  nextStep: section === 'try' && extra ? tr(extra, extra) : tr('', ''), ...(section === 'papers' && extra ? { tradeoff: tr(extra, extra) } : {}),
  itemIds: [items[i].id], depth: 'read', topics: ['agents'], readingMinutes: 4, priority: i === 0 ? 'act' : 'know', takeaway: tr(changed, changed),
  learnLinks: i === 8 ? [{ kind: 'topic', id: 'kv-cache', label: 'The KV cache' }, { kind: 'skill', id: 'systems:inference', label: 'Inference' }]
    : i === 2 ? [{ kind: 'skill', id: 'core:evals', label: 'Évals comme instrument principal' }] : [],
}));
const sources = bench.service.news.sources.current().items;
const edition: NewsEdition = {
  id: `news:${date}`, date, status: 'partial', scheduledAt: date + 'T07:30:00Z', startedAt: at, finishedAt: at, trigger: 'schedule', attempt: 1,
  runs: [], items, error: null, sourcesVersion: bench.service.news.sources.current().version,
  coverage: sources.map(s => ({ sourceId: s.id, state: s.access === 'personal' ? 'not-qualified' : ['openai-codex-releases', 'github-changelog'].includes(s.id) ? 'failed' : 'read', checkedAt: at, items: 0, note: null })),
  brief: { lede: tr('A synthetic frontier model and a new Claude Code review command lead this synthetic morning.', 'Un modèle synthétique et une nouvelle commande de revue mènent ce matin synthétique.'), stories, alsoNoted: [], coverageNote: tr('Two release feeds were not read.', 'Deux flux de versions non lus.') },
  tutorLinks: { 'entry-7': { kind: 'course', id: 'cs329h', label: 'CS329H, graders', at }, 'entry-3': { kind: 'none', at } },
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
    await page.locator('[data-brief-section]').first().waitFor();
    const order = await page.locator('[data-brief-section]').evaluateAll(nodes => nodes.map(n => n.getAttribute('data-brief-section')));
    check(JSON.stringify(order) === JSON.stringify(['models', 'uses', 'papers', 'clinical', 'try']), `${tag}: five sections in order (${order})`);
    const titles = await page.locator('.brief__section-title').allInnerTexts();
    check(titles.map(t => t.toLowerCase()).join('|') === 'models and benchmarks|new uses|papers|health ai|try today', `${tag}: section titles (${titles})`);
    check(await page.locator('article.entry').count() === 12, `${tag}: 12 entries`);
    const entries = await page.locator('article.entry').evaluateAll(nodes => nodes.map(n => ({
      link: !!n.querySelector('a.src__title[href^="https://"]'), date: !!n.querySelector('.src__meta time[datetime]'),
      labels: [...n.querySelectorAll('.entry__body .story__label')].map(l => l.textContent?.trim().toLowerCase()),
    })));
    check(entries.every(e => e.link && e.date), `${tag}: every entry has its source link and date`);
    check(entries.every(e => e.labels.includes('what changed') && e.labels.includes('why it matters')), `${tag}: every entry says what changed and why it matters`);
    check(await page.locator('[data-entry="papers"] .story__label', { hasText: 'Works when' }).count() === 2, `${tag}: papers carry works when · breaks when · costs`);
    check(await page.locator('[data-entry="try"] .story__label', { hasText: 'First step' }).count() === 1, `${tag}: try today has its first step`);
    const tutor = await page.locator('#story-entry-7 [data-learn="tutor"]').innerText();
    check(tutor.includes('CS329H, graders'), `${tag}: the Tutor's link shows under its entry (${tutor})`);
    check(await page.locator('#story-entry-7 [data-learn="guess"]').count() === 0, `${tag}: the Board's guess hides when the Tutor answered`);
    check(await page.locator('#story-entry-3 .entry__learn').count() === 0, `${tag}: "none" from the Tutor shows nothing`);
    check((await page.locator('#story-entry-8 [data-learn="guess"]').innerText()).includes('The KV cache'), `${tag}: the Board's match shows when the Tutor has not answered`);
    const notRead = await page.locator('[data-brief-notread]').innerText();
    check(/OpenAI Codex CLI Releases/.test(notRead) && /GitHub Changelog/.test(notRead), `${tag}: a partial edition names its failed sources (${notRead})`);
    check(await page.locator('.keynews').count() === 0, `${tag}: no duplicate key-news list above the sections`);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    check(overflow <= 0, `${tag}: no sideways scroll (${overflow})`);
    const small = await page.locator('.entry__body p, .entry__learn').evaluateAll(nodes => nodes.filter(n => parseFloat(getComputedStyle(n).fontSize) < 14).length);
    check(small === 0, `${tag}: entry text is at least 14 px`);
    check(errors.length === 0, `${tag}: no page errors (${errors.join('; ')})`);
    await page.screenshot({ path: `${out}/matin-${tag}-top.png` });
    await page.locator('[data-brief-section="uses"]').scrollIntoViewIfNeeded();
    await page.locator('[data-brief-section="uses"]').evaluate(n => n.scrollIntoView({ block: 'start' }));
    await page.screenshot({ path: `${out}/matin-${tag}-uses.png` });
    await page.locator('[data-brief-section="papers"]').evaluate(n => n.scrollIntoView({ block: 'start' }));
    await page.screenshot({ path: `${out}/matin-${tag}-papers.png` });
    await page.locator('[data-brief-section="try"]').evaluate(n => n.scrollIntoView({ block: 'start' }));
    await page.screenshot({ path: `${out}/matin-${tag}-try.png` });
    await context.close();
  }
  console.error(`${checks} checks passed. Captures in ${out}`);
} finally {
  await browser.close();
  await bench.stop();
}
