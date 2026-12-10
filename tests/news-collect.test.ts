import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { NewsSourceView, NewsStory } from '../shared/news';
import { CollectError, RAW_TEXT_MAX, RETRY_WAIT_MS, collectSource, collectSources, collectSpec, datedSections, dateLine, isFeedDocument, isPassingError, isPermanentError, mergeRaw, parseFeed, type CollectOptions, type Fetcher, type RawNewsItem } from '../server/news-collect';
import { CARD_BATCH, cardPrompt, cardsToItems, cardSelection, explainPrompt, readerProfile, shortlist, validExplanation } from '../server/news-cards';
import { EditorialSchema, validateEditorial, publicSources } from '../server/news-validation';
import { PREPARED_SUMMARY_LIMIT } from '../server/scheduled-reader-policy';

/*
 * Morning brief v3 (#276): the code collector, per source type, on recorded-shape fixtures. No live network: every
 * request goes to a fake fetch that answers from the table below.
 */
const NOW = '2026-11-16T07:00:00.000Z', SINCE = '2026-11-14T19:00:00.000Z';
const fresh = 'Sun, 15 Nov 2026 10:00:00 GMT', old = 'Mon, 02 Nov 2026 10:00:00 GMT';
const source = (id: string, extra: Partial<NewsSourceView>): NewsSourceView => ({ id, name: id, group: 'releases', url: 'https://example.org/', feedUrl: null, kind: 'primary', access: 'public', note: '', ...extra });

const RSS = `<?xml version="1.0"?><rss version="2.0"><channel><title>Lab</title>
<item><title>New model &amp; benchmark</title><link>https://lab.example.org/news/new-model</link><pubDate>${fresh}</pubDate><description><![CDATA[<p>A <b>new</b> model scores 71% on a coding benchmark.</p>]]></description></item>
<item><title>Old post</title><link>https://lab.example.org/news/old</link><pubDate>${old}</pubDate><description>Old.</description></item>
<item><title>A recipe for bread</title><link>https://lab.example.org/news/bread</link><pubDate>${fresh}</pubDate><description>Flour and water.</description></item>
</channel></rss>`;
const ATOM_YT = `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom" xmlns:media="http://search.yahoo.com/mrss/"><title>Channel</title>
<entry><title>Explaining a new agent benchmark</title><link rel="alternate" href="https://www.youtube.com/watch?v=abc123"/><published>2026-11-15T12:00:00+00:00</published><media:group><media:description>We look at the new benchmark.</media:description></media:group></entry>
</feed>`;
const RELEASES = JSON.stringify([
  { html_url: 'https://github.com/anthropics/claude-code/releases/tag/v9.9.9', tag_name: 'v9.9.9', name: 'v9.9.9', draft: false, prerelease: false, published_at: '2026-11-15T20:40:01Z', body: "## What's changed\n- Subagents share one scratch file" },
  { html_url: 'https://github.com/anthropics/claude-code/releases/tag/v9.9.10-alpha', tag_name: 'v9.9.10-alpha', name: '', draft: false, prerelease: true, published_at: '2026-11-15T21:00:00Z', body: 'alpha' },
  { html_url: 'https://github.com/anthropics/claude-code/releases/tag/v9.9.1', tag_name: 'v9.9.1', name: 'v9.9.1', draft: false, prerelease: false, published_at: '2026-11-01T10:00:00Z', body: 'old' },
]);
const HF_MODELS = JSON.stringify([
  { id: 'deepseek-ai/DeepSeek-V9', createdAt: '2026-11-15T04:50:01.000Z', likes: 1200, tags: ['transformers', 'text-generation', 'region:us'], pipeline_tag: 'text-generation' },
  { id: 'deepseek-ai/DeepSeek-V9-GGUF', createdAt: '2026-11-15T05:00:00.000Z', likes: 10, tags: [] },
  { id: 'deepseek-ai/DeepSeek-V8', createdAt: '2026-10-01T04:50:01.000Z', likes: 9000, tags: [] },
]);
const HN = JSON.stringify({ hits: [
  { objectID: '1', title: 'Show HN: An open-source coding agent', url: 'https://agent.example.org/', points: 420, num_comments: 120, created_at: '2026-11-15T09:00:00Z' },
  { objectID: '2', title: 'A history of typewriters', url: 'https://type.example.org/', points: 900, num_comments: 300, created_at: '2026-11-15T09:00:00Z' },
  { objectID: '3', title: 'LLM inference on a laptop', url: 'http://plain.example.org/post', points: 200, num_comments: 40, created_at: '2026-11-15T09:00:00Z' },
] });
const REDDIT = `<?xml version="1.0" encoding="UTF-8"?><feed xmlns="http://www.w3.org/2005/Atom"><title>top scoring links : LocalLLaMA</title>
<entry><title>[Weekly] Megathread</title><link href="https://www.reddit.com/r/LocalLLaMA/comments/w/weekly/"/><updated>2026-11-15T08:00:00+00:00</updated><content type="html">&lt;p&gt;Weekly&lt;/p&gt;</content></entry>
<entry><title>New 8B model beats the 70B on my evals</title><link href="https://www.reddit.com/r/LocalLLaMA/comments/x/new_8b/"/><updated>2026-11-15T08:00:00+00:00</updated><content type="html">&lt;p&gt;I ran 200 tasks.&lt;/p&gt; submitted by /u/someone [link] [comments]</content></entry>
</feed>`;
const ARXIV = `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom">
<entry><id>http://arxiv.org/abs/2611.00001v2</id><title>Reward hacking in coding agents</title><published>2026-11-14T18:00:00Z</published><summary>We study how agents exploit reinforcement learning rewards on code benchmarks.</summary><link href="https://arxiv.org/abs/2611.00001v2" rel="alternate" type="text/html"/></entry>
<entry><id>http://arxiv.org/abs/2611.00002v1</id><title>Maritime data fusion</title><published>2026-11-14T18:00:00Z</published><summary>Ships and radio frequencies.</summary><link href="https://arxiv.org/abs/2611.00002v1" rel="alternate" type="text/html"/></entry>
</feed>`;
const HF_PAPERS = JSON.stringify([
  { paper: { id: '2611.00001', title: 'Reward hacking in coding agents', summary: 'Agents exploit rewards.', upvotes: 40, submittedOnDailyAt: '2026-11-15T00:00:00.000Z' } },
  { paper: { id: '2611.00009', title: 'Old paper', summary: 'Old.', upvotes: 99, submittedOnDailyAt: '2026-11-01T00:00:00.000Z' } },
]);
const CHANGELOG = `<html><body><nav>Menu</nav><main><h1>Release notes</h1>
<article><time>November 15, 2026</time><h3>Claude makes short videos</h3><p>Claude renders a narrated video from a page.</p></article>
<article><time>Nov 3, 2026</time><p>Older entry.</p></article></main></body></html>`;
const LISTING = `<html><body><a href="/news/">News</a><a href="/news/fresh-launch">Fresh launch</a><a href="/news/older">Older</a><a href="/news/page/2">Next</a><a href="https://elsewhere.example.org/news/x">X</a></body></html>`;
const ARTICLE = (title: string, date: string) => `<html><head><meta property="og:title" content="${title}"><meta property="article:published_time" content="${date}"></head><body><header>Site</header><article><h1>${title}</h1><p>The article body with the facts.</p></article><footer>Legal</footer></body></html>`;

type Answer = { status?: number; body: string; headers?: Record<string, string> } | 'hang';
function fakeFetch(table: Record<string, Answer | ((headers: Record<string, string>) => Answer)>, log: { url: string; headers: Record<string, string> }[] = []): Fetcher {
  return async (url, init) => {
    log.push({ url, headers: init.headers });
    const entry = table[url], answer = typeof entry === 'function' ? entry(init.headers) : entry;
    if (!answer) return new Response('missing', { status: 404 });
    if (answer === 'hang') return new Promise((_resolve, reject) => init.signal.addEventListener('abort', () => reject(new Error('aborted'))));
    return new Response(answer.status === 304 ? null : answer.body, { status: answer.status ?? 200, headers: answer.headers });
  };
}
const options = (fetch: Fetcher, extra: Partial<CollectOptions> = {}): CollectOptions => ({ since: SINCE, now: NOW, fetch, cacheDir: null, hostGapMs: () => 0, timeoutMs: 200, retryScale: 0.001, ...extra });

test('feeds: RSS and YouTube Atom entries inside the window, with the AI filter on general feeds', async () => {
  const fetch = fakeFetch({ 'https://lab.example.org/rss': { body: RSS }, 'https://www.youtube.com/feeds/videos.xml?channel_id=UC1': { body: ATOM_YT },
    'https://lab.example.org/news/new-model': { body: ARTICLE('New model', '2026-11-15T10:00:00Z') } });
  const lab = await collectSource(source('lab', { feedUrl: 'https://lab.example.org/rss', collect: { kind: 'feed', aiOnly: true } }), options(fetch));
  assert.equal(lab.state, 'read'); assert.deepEqual(lab.items.map(i => i.title), ['New model & benchmark']);
  assert.match(lab.items[0].text, /scores 71% on a coding benchmark/); assert.doesNotMatch(lab.items[0].text, /<b>/);
  const video = await collectSource(source('yt', { feedUrl: 'https://www.youtube.com/feeds/videos.xml?channel_id=UC1' }), options(fetch));
  assert.deepEqual(video.items.map(i => [i.url, i.text]), [['https://www.youtube.com/watch?v=abc123', 'We look at the new benchmark.']]);
  assert.equal(parseFeed(RSS).length, 3);
});

test('APIs: GitHub releases (no prerelease), Hugging Face models (no quantized copy), Hacker News (AI and points), arXiv (interest), daily papers', async () => {
  const fetch = fakeFetch({
    'https://api.github.com/repos/anthropics/claude-code/releases?per_page=20': { body: RELEASES },
    'https://huggingface.co/api/models?author=deepseek-ai&sort=createdAt&direction=-1&limit=30': { body: HF_MODELS },
    'https://huggingface.co/deepseek-ai/DeepSeek-V9/raw/main/README.md': { body: '---\nlicense: mit\n---\n# DeepSeek V9\nA mixture-of-experts model.' },
    [`https://hn.algolia.com/api/v1/search?tags=story&numericFilters=${encodeURIComponent(`created_at_i>${Math.floor(Date.parse(NOW) / 1000) - 36 * 3600},points>=150`)}&hitsPerPage=100`]: { body: HN },
    'https://export.arxiv.org/api/query?search_query=cat:cs.AI+OR+cat:cs.CL+OR+cat:cs.LG&sortBy=submittedDate&sortOrder=descending&max_results=200': { body: ARXIV },
    'https://huggingface.co/api/daily_papers?limit=100': { body: HF_PAPERS },
    'https://agent.example.org': { body: ARTICLE('An open-source coding agent', '2026-11-15T09:00:00Z') },
  });
  const releases = await collectSource(source('cc', { collect: { kind: 'github-releases', target: 'anthropics/claude-code' } }), options(fetch));
  assert.deepEqual(releases.items.map(i => i.title), ['claude-code v9.9.9']); assert.match(releases.items[0].text, /scratch file/);
  const models = await collectSource(source('ds', { collect: { kind: 'hf-models', target: 'deepseek-ai' } }), options(fetch));
  assert.deepEqual(models.items.map(i => i.url), ['https://huggingface.co/deepseek-ai/DeepSeek-V9']); assert.match(models.items[0].text, /mixture-of-experts/); assert.doesNotMatch(models.items[0].text, /license: mit/);
  const hn = await collectSource(source('hn', { collect: { kind: 'hn', minScore: 150, aiOnly: true } }), options(fetch));
  assert.deepEqual(hn.items.map(i => i.url), ['https://agent.example.org', 'https://plain.example.org/post'], 'AI titles only, by points; http is read as https');
  assert.match(hn.items[0].text, /420 points/);
  const arxiv = await collectSource(source('arxiv', { collect: { kind: 'arxiv', windowHours: 72 } }), options(fetch));
  assert.deepEqual(arxiv.items.map(i => i.url), ['https://arxiv.org/abs/2611.00001'], 'version dropped; an off-topic paper left out');
  const papers = await collectSource(source('hfp', { collect: { kind: 'hf-papers', windowHours: 48 } }), options(fetch));
  assert.deepEqual(papers.items.map(i => [i.url, i.signal]), [['https://arxiv.org/abs/2611.00001', 40]]);
  const merged = mergeRaw([arxiv, papers]);
  assert.equal(merged.length, 1, 'one paper from two sources is one item'); assert.equal(merged[0].sourceId, 'hfp', 'the copy with upvotes stays');
});

test('pages: Reddit top-of-day feed, a changelog split on its dates, a listing followed to new dated articles', async () => {
  const fetch = fakeFetch({
    'https://www.reddit.com/r/LocalLLaMA/top/.rss?t=day': { body: REDDIT },
    'https://docs.example.org/release-notes': { body: CHANGELOG },
    'https://lab.example.org/news': { body: LISTING },
    'https://lab.example.org/news/fresh-launch': { body: ARTICLE('Fresh launch', '2026-11-15T09:00:00Z') },
    'https://lab.example.org/news/older': { body: ARTICLE('Older', '2026-10-01T09:00:00Z') },
  });
  const reddit = await collectSource(source('r', { collect: { kind: 'reddit', target: 'LocalLLaMA' } }), options(fetch));
  assert.deepEqual(reddit.items.map(i => i.title), ['New 8B model beats the 70B on my evals'], 'the weekly thread is left out');
  assert.doesNotMatch(reddit.items[0].text, /submitted by/);
  const notes = await collectSource(source('notes', { name: 'Claude Apps Release Notes', url: 'https://docs.example.org/release-notes' }), options(fetch));
  assert.equal(collectSpec(source('x', { url: 'https://docs.example.org/release-notes' })).kind, 'html-dated');
  assert.equal(notes.items.length, 1); assert.match(notes.items[0].title, /2026-11-15: Claude makes short videos/); assert.doesNotMatch(notes.items[0].text, /Older entry/);
  const dir = mkdtempSync(join(tmpdir(), 'news-collect-'));
  try {
    const lab = source('lab', { url: 'https://lab.example.org/news', collect: { kind: 'html-links', match: '/news/' } });
    const first = await collectSource(lab, options(fetch, { cacheDir: dir }));
    assert.deepEqual(first.items.map(i => [i.title, i.text.includes('article body') && !i.text.includes('Legal')]), [['Fresh launch', true]], 'only the dated article in the window; no page 2, no other host');
    const again = await collectSource(lab, options(fetch, { cacheDir: dir }));
    assert.equal(again.state, 'empty', 'a link seen at the last collection is not new'); assert.equal(again.requests, 1);
  } finally { rmSync(dir, { recursive: true, force: true }); }
  assert.equal(dateLine('Nov 6, 2026'), '2026-11-06'); assert.equal(dateLine('2026-11-13'), '2026-11-13'); assert.equal(dateLine('14 November 2026'), '2026-11-14'); assert.equal(dateLine('In November 2026 we'), null);
  assert.deepEqual(datedSections('November 12, 2026\nA\nNovember 12, 2026\nB\nNovember 9, 2026\nC').map(s => [s.date, s.text]), [['2026-11-12', 'A\nB'], ['2026-11-09', 'C']]);
});

test('timeouts, errors and a 429: one source failing never stops the others; each failure keeps its reason', async () => {
  let calls = 0;
  const fetch = fakeFetch({ 'https://slow.example.org/rss': 'hang', 'https://down.example.org/rss': { status: 500, body: 'x' }, 'https://lab.example.org/rss': { body: RSS },
    'https://busy.example.org/rss': () => (++calls === 1 ? { status: 429, body: '', headers: { 'retry-after': '12' } } : { body: RSS }) });
  const results = await collectSources([
    source('slow', { feedUrl: 'https://slow.example.org/rss' }), source('down', { feedUrl: 'https://down.example.org/rss' }),
    source('lab', { feedUrl: 'https://lab.example.org/rss', collect: { kind: 'feed', max: 1 } }), source('busy', { feedUrl: 'https://busy.example.org/rss', collect: { kind: 'feed', max: 1 } }),
    source('x', { access: 'personal' }),
  ], options(fetch));
  assert.deepEqual(results.map(r => [r.sourceId, r.state, r.error, r.httpStatus]), [['slow', 'failed', 'TIMEOUT', null], ['down', 'failed', 'HTTP_500', 500], ['lab', 'read', null, 200], ['busy', 'read', null, 200]]);
  assert.equal(calls, 2, 'one polite retry after a 429'); assert.equal(results.length, 4, 'a personal feed is never fetched');
  assert.equal(results[2].items.length, 1, 'the per-source cap'); assert.equal(results[2].inWindow, 2);
});

test('ETag and Last-Modified: the next request is conditional and a 304 reuses the cached body', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'news-cache-')), log: { url: string; headers: Record<string, string> }[] = [];
  try {
    const fetch = fakeFetch({ 'https://lab.example.org/rss': headers => headers['If-None-Match'] === '"v1"' ? { status: 304, body: '' } : { body: RSS, headers: { etag: '"v1"', 'last-modified': fresh } } }, log);
    const lab = source('lab', { feedUrl: 'https://lab.example.org/rss' });
    const first = await collectSource(lab, options(fetch, { cacheDir: dir })), second = await collectSource(lab, options(fetch, { cacheDir: dir }));
    const feed = log.filter(l => l.url === 'https://lab.example.org/rss');
    assert.equal(feed.length, 2); assert.equal(feed[1].headers['If-None-Match'], '"v1"'); assert.equal(feed[1].headers['If-Modified-Since'], fresh);
    assert.deepEqual(second.items.map(i => i.url), first.items.map(i => i.url));
    assert.match(log[0].headers['User-Agent'], /^MasterBoard-NewsCollector/); assert.doesNotMatch(log[0].headers['User-Agent'], /@|owner/i, 'no personal detail');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('every default public source has a collector, and no source is read by a browsing model', () => {
  const sources = publicSources().filter(s => s.access !== 'personal');
  assert.ok(sources.length >= 45, `${sources.length} public sources`);
  for (const s of sources) assert.ok(collectSpec(s).kind, s.id);
  for (const id of ['anthropic-news', 'claude-platform-release-notes', 'claude-apps-release-notes', 'claude-code-releases', 'openai-news', 'chatgpt-codex-changelog', 'openai-codex-releases',
    'deepmind-blog', 'google-ai-blog', 'meta-ai', 'mistral-news', 'cohere-blog', 'deepseek-models', 'qwen-models', 'huggingface-blog', 'huggingface-papers', 'arxiv-ai', 'hacker-news',
    'reddit-machinelearning', 'reddit-localllama', 'reddit-claudeai', 'reddit-openai', 'verge-ai', 'techcrunch-ai', 'ars-technica-ai', 'stat-ai',
    'youtube-ai-explained', 'youtube-two-minute-papers', 'youtube-dwarkesh', 'youtube-latent-space', 'youtube-yannic-kilcher', 'youtube-karpathy', 'youtube-anthropic', 'youtube-openai'])
    assert.ok(sources.some(s => s.id === id), id);
});

/* ───────────── Model steps on fetched text ───────────── */

const raw = (n: number, text = 'x'.repeat(RAW_TEXT_MAX)): RawNewsItem => ({ id: `id${n}`, sourceId: 'claude-code-releases', url: `https://github.com/anthropics/claude-code/releases/tag/v${n}`, title: `Claude Code ${n}`, publishedAt: NOW, text, signal: null, scope: 'full' });
test('item cards: bounded batches, ids mapped back, a skipped item gets a plain card; low effort at most', () => {
  const sources = publicSources(), batch = Array.from({ length: CARD_BATCH }, (_, n) => raw(n));
  const prompt = cardPrompt(batch, sources, '2026-11-16', 'Weakest skills: core:evals.');
  assert.ok(prompt.length < PREPARED_SUMMARY_LIMIT, `card prompt ${prompt.length}`); assert.doesNotMatch(prompt, /https:\/\//, 'no URL reaches the model');
  const cards = cardsToItems(batch, { cards: [{ id: 'r1', what: 'Claude Code release', summary: 'Subagents share a file.', section: 'uses', importance: 5, topics: ['agents'] }] }, sources, NOW);
  assert.equal(cards.items.length, CARD_BATCH); assert.equal(cards.fallbacks, CARD_BATCH - 1);
  assert.deepEqual([cards.items[0].importance, cards.items[0].section, cards.items[0].what, cards.items[0].url], [5, 'uses', 'Claude Code release', batch[0].url]);
  assert.equal(cards.items[1].importance, 2); assert.equal(cards.items[1].kind, 'primary');
  assert.deepEqual(cardSelection({ provider: 'claude', model: 'claude-haiku-5-5', effort: 'max' }).effort, 'low');
  assert.equal(shortlist(Array.from({ length: 200 }, (_, n) => raw(n, 'y')), sources).length, 120);
});

test('long explanations: each request stays under 16,000 characters by trimming the source text; a URL in the answer is refused', () => {
  const story = { id: 's', headline: { en: 'Subagents share a scratch file', fr: '' }, whatChanged: { en: 'One file.', fr: '' } } as NewsStory;
  const item = { id: 'i', title: 'Claude Code 9.9.9', publishedAt: NOW } as never;
  const prompt = explainPrompt({ story, item, text: 'word '.repeat(10_000) + 'https://evil.example.org/x', source: 'Claude Code Releases', profile: 'p'.repeat(1300) });
  assert.ok(prompt.length < 15_000, `explain prompt ${prompt.length}`); assert.doesNotMatch(prompt, /evil\.example/);
  const long = 'A long explanation. '.repeat(30);
  assert.ok(validExplanation({ explanation: { en: long, fr: long } }));
  assert.equal(validExplanation({ explanation: { en: long + ' https://x.example.org', fr: long } }), null);
  assert.equal(validExplanation({ explanation: { en: 'Too short.', fr: long } }), null);
});

test('headlines: ranked entries only, in rank order, outside the section caps; no minimum and at most 8', () => {
  const items = Array.from({ length: 14 }, (_, n) => ({ id: `i${n}`, url: `https://example.org/${n}`, title: `T${n}`, sourceId: 's', publishedAt: NOW, observedAt: NOW, kind: 'primary' as const, scope: 'full' as const, topics: ['agents' as const], note: 'n', claims: [], caveats: [] }));
  const t = (v: string) => ({ en: v, fr: v });
  const entry = (n: number, rank?: number) => ({ section: 'uses' as const, itemIds: [`i${n}`], headline: t(`H${n}`), whatChanged: t('w'), whyItMatters: t('y'), priority: 'know' as const, ...(rank ? { rank } : {}) });
  const none = validateEditorial(EditorialSchema.parse({ lede: t('News.'), coverageNote: t('c'), alsoNoted: [], stories: [entry(0), entry(1)] }), items);
  assert.equal(none.headlines, undefined, 'a day with no ranked entry has no headline list');
  const ranked = validateEditorial({ lede: t('News.'), coverageNote: t('c'), alsoNoted: [], stories: [...Array.from({ length: 10 }, (_, n) => entry(n, (n % 8) + 1)), entry(10), entry(11), entry(12)] }, items);
  // Ranks 1..8, then a ninth ranked entry (H8, rank 1) past the limit: it competes as an ordinary entry.
  assert.equal(ranked.headlines!.length, 8); assert.deepEqual(ranked.headlines!.map(id => ranked.stories.find(s => s.id === id)!.headline.en), ['H0', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'H7']);
  assert.equal(ranked.stories.filter(s => !ranked.headlines!.includes(s.id)).length, 4, 'the uses cap (4) applies to the other entries only');
});

test('the reader profile names his main project and weakest skills, bounded', () => {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE work_projects(id TEXT PRIMARY KEY,title TEXT NOT NULL,created_at TEXT NOT NULL,slug TEXT,description TEXT,body TEXT,private INTEGER,revision INTEGER,updated_at TEXT)');
  db.prepare('INSERT INTO work_projects VALUES(?,?,?,?,?,?,?,?,?)').run('a', 'Synthetic local model project', '2026-11-01', 'local-model', '', '# Goal\nA local model and its harness.', 0, 1, '2026-11-15');
  db.prepare('INSERT INTO work_projects VALUES(?,?,?,?,?,?,?,?,?)').run('b', 'Another project', '2026-11-01', 'another', '', 'x'.repeat(5000), 0, 1, '2026-11-16');
  assert.match(readerProfile(db, null), /Main project: Another project/, 'unset: the project updated last');
  const chosen = readerProfile(db, null, 'local-model');
  assert.match(chosen, /Main project: Synthetic local model project — Goal A local model and its harness\./);
  assert.ok(readerProfile(db, null, 'another').length <= 1300);
});

/* #523: RSS 1.0 (RDF), the one retry, and the answers that can never pass. Synthetic content, shaped like a journal's RSS 1.0 feed. */
const RDF = `<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns:prism="http://prismstandard.org/namespaces/basic/2.0/" xmlns:dc="http://purl.org/dc/elements/1.1/"
         xmlns:content="http://purl.org/rss/1.0/modules/content/" xmlns="http://purl.org/rss/1.0/" xmlns:admin="http://webns.net/mvcb/">
  <channel rdf:about="http://feeds.example.org/journal/rss/current"><title>Journal of Synthetic Medicine</title><link>https://journal.example.org/</link>
    <items><rdf:Seq><rdf:li rdf:resource="https://journal.example.org/articles/s1"/><rdf:li rdf:resource="https://journal.example.org/articles/s2"/></rdf:Seq></items></channel>
  <item rdf:about="https://journal.example.org/articles/s1"><title>A language model triages synthetic referrals</title><link>https://journal.example.org/articles/s1</link>
    <description>&lt;p&gt;An &lt;b&gt;AI&lt;/b&gt; model sorted 200 synthetic referrals.&lt;/p&gt;</description><dc:date>2026-11-15</dc:date><prism:publicationDate>2026-11-15</prism:publicationDate></item>
  <item rdf:about="https://journal.example.org/articles/s2"><title>An older synthetic study of AI triage</title><link>https://journal.example.org/articles/s2</link>
    <description>Old.</description><prism:publicationDate>2026-10-01</prism:publicationDate></item>
</rdf:RDF>`;
test('RSS 1.0 / RDF: the root rdf:RDF is a feed, root-level items parse, prism and dc dates both count', async () => {
  assert.ok(isFeedDocument(RDF)); assert.ok(isFeedDocument('<?xml version="1.0"?>\n' + RDF)); assert.ok(!isFeedDocument('<!DOCTYPE html><html></html>'));
  const entries = parseFeed(RDF);
  assert.deepEqual(entries.map(e => [e.title, e.url, e.publishedAt]), [['A language model triages synthetic referrals', 'https://journal.example.org/articles/s1', '2026-11-15T00:00:00.000Z'], ['An older synthetic study of AI triage', 'https://journal.example.org/articles/s2', '2026-10-01T00:00:00.000Z']]);
  assert.match(entries[0].text, /sorted 200 synthetic referrals/);
  const fetch = fakeFetch({ 'https://journal.example.org/rss': { body: RDF, headers: { 'content-type': 'application/rss+xml' } } });
  const result = await collectSource(source('journal', { feedUrl: 'https://journal.example.org/rss', collect: { kind: 'feed', aiOnly: true } }), options(fetch));
  assert.equal(result.state, 'read'); assert.deepEqual(result.items.map(i => i.url), ['https://journal.example.org/articles/s1']);
});

test('a feed address that ends on an HTML page of another host is not a dead address (REDIRECTED_AWAY); the same host is NOT_A_FEED', async () => {
  const html = (finalUrl: string): Fetcher => async () => { const r = new Response('<!DOCTYPE html><html><body>Sign in</body></html>', { status: 200 }); Object.defineProperty(r, 'url', { value: finalUrl }); return r; };
  const away = await collectSource(source('a', { feedUrl: 'https://journal.example.org/rss' }), options(html('https://idp.example.org/transit?x=1')));
  assert.equal(away.error, 'REDIRECTED_AWAY'); assert.ok(isPermanentError(away.error), 'three in a row suspend the source'); assert.ok(!isPassingError(new CollectError(away.error!)), 'no retry');
  const same = await collectSource(source('b', { feedUrl: 'https://journal.example.org/rss' }), options(html('https://journal.example.org/rss')));
  assert.equal(same.error, 'NOT_A_FEED'); assert.ok(isPermanentError(same.error));
});

test('one retry (#523): a timeout, a 5xx or a 429 is tried once more after a short wait; a 404 never is; only the first request of a source', async () => {
  const waits: number[] = [], sleep = async (ms: number) => { waits.push(ms); };
  let timeouts = 0, serverErrors = 0, busy = 0, gone = 0, always = 0;
  const fetch = fakeFetch({
    'https://t.example.org/rss': () => (++timeouts === 1 ? 'hang' : { body: RSS }),
    'https://s.example.org/rss': () => (++serverErrors === 1 ? { status: 503, body: '' } : { body: RSS }),
    'https://b.example.org/rss': () => (++busy === 1 ? { status: 429, body: '', headers: { 'retry-after': '100' } } : { body: RSS }),
    'https://g.example.org/rss': () => (++gone, { status: 404, body: '' }),
    'https://d.example.org/rss': () => (++always, { status: 500, body: '' }),
  });
  const read = (id: string) => collectSource(source(id, { feedUrl: `https://${id}.example.org/rss`, collect: { kind: 'feed', max: 1 } }), options(fetch, { retryScale: 1, sleep }));
  const results = { t: await read('t'), s: await read('s'), b: await read('b'), g: await read('g'), d: await read('d') };
  assert.deepEqual(Object.values(results).map(r => [r.state, r.error]), [['read', null], ['read', null], ['read', null], ['failed', 'HTTP_404'], ['failed', 'HTTP_500']]);
  assert.deepEqual([timeouts, serverErrors, busy, gone, always], [2, 2, 2, 1, 2], 'a 404 is asked once; a failing 5xx is asked twice and no more');
  assert.deepEqual(waits, [RETRY_WAIT_MS, RETRY_WAIT_MS, 30_000, RETRY_WAIT_MS], 'a short wait; Retry-After of 100 seconds is capped at 30');
  assert.ok(isPassingError(new CollectError('TIMEOUT')) && isPassingError(new CollectError('HTTP_429', 429)) && isPassingError(new CollectError('HTTP_502', 502)));
  assert.ok(!isPassingError(new CollectError('HTTP_404', 404)) && !isPassingError(new CollectError('NOT_A_FEED')));
  // A page that fails after the listing (an article behind a link) is not tried again: the retry adds at most one wait per source.
  let articles = 0;
  const links = fakeFetch({ 'https://example.org/news': { body: LISTING }, 'https://example.org/news/fresh-launch': () => (++articles, { status: 503, body: '' }) });
  await collectSource(source('l', { url: 'https://example.org/news', collect: { kind: 'html-links', match: '/news/' } }), options(links, { sleep }));
  assert.equal(articles, 1, 'no retry after the first request');
});
