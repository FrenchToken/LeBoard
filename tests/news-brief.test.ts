import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NewsStore } from '../server/news-store';
import { coordinatorPrompt } from '../server/news-pipeline';
import { validateEditorial, publicSources, hashId } from '../server/news-validation';
import { dropRepeats, isRepeat, itemSection, learnLinksFor, loadLearnCatalog, shownHistory, titleSimilarity, briefLinkView } from '../server/news-brief';
import { PREPARED_SUMMARY_LIMIT } from '../server/scheduled-reader-policy';
import { NEWS_SECTION_CAPS, type NewsEdition, type NewsItem, type NewsSection } from '../shared/news';
import './fixtures/private-routines';

const at = '2026-11-15T07:00:00.000Z';
const t = (en: string) => ({ en, fr: en });
const item = (url: string, title: string, extra: Partial<NewsItem> = {}): NewsItem => ({ id: hashId(url), url, title, sourceId: 'anthropic-news', publishedAt: at, observedAt: at,
  kind: 'primary', scope: 'full', topics: ['agents'], note: 'A reading note.', claims: [], caveats: [], ...extra });
function published(date: string, items: NewsItem[], shown = items): NewsEdition {
  return { id: `news:${date}`, date, status: 'partial', scheduledAt: date + 'T07:30:00Z', startedAt: date + 'T07:00:00Z', finishedAt: date + 'T07:20:00Z', trigger: 'schedule', attempt: 1,
    runs: [], coverage: [], items, error: null,
    brief: { lede: t('News.'), alsoNoted: [], stories: shown.map((i, n) => ({ id: `s-${date}-${n}`, section: 'uses', headline: t(i.title), whatChanged: t('What changed.'), whyItMatters: t('Why.'), nextStep: t(''),
      itemIds: [i.id], depth: 'skim', topics: ['agents'], readingMinutes: 3 })) } };
}

test('no repeats within 7 days: same link, an arXiv version, or a similar title; a changelog listing repeats only by its entry', () => {
  const db = new DatabaseSync(':memory:'), store = new NewsStore(db);
  const old = item('https://arxiv.org/abs/2611.00001v1', 'Graders that disagree less on agent tasks');
  const listing = item('https://github.com/anthropics/claude-code/releases', 'Claude Code 2.1.330', { sourceId: 'claude-code-releases' });
  const stale = item('https://example.com/stale', 'A stale story from nine days ago');
  store.saveEdition(published('2026-11-06', [stale]));
  store.saveEdition(published('2026-11-12', [old, listing]));
  const history = shownHistory(db, '2026-11-15');
  assert.deepEqual(history.map(h => h.url).sort(), [listing.url, old.url].sort(), 'only the last 7 days count');
  assert.ok(isRepeat(item('https://arxiv.org/pdf/2611.00001v2', 'Another title entirely'), history), 'abs/pdf and versions are one paper');
  assert.ok(isRepeat(item('https://blog.example.com/graders', 'Graders that disagree less on agent tasks, explained'), history), 'a similar title is a repeat');
  assert.ok(!isRepeat(item('https://example.com/stale', 'A stale story from nine days ago'), history), 'older than 7 days may come back');
  assert.ok(titleSimilarity('Claude Code 2.1.330', 'Claude Code 2.1.331') < 0.6);
  const listings = new Set(['github.com/anthropics/claude-code/releases']);
  const next = item(listing.url, 'Claude Code 2.1.331', { sourceId: 'claude-code-releases' });
  assert.equal(dropRepeats([next], history, listings).kept.length, 1, 'a new changelog entry on the same listing is new');
  assert.equal(dropRepeats([{ ...next, title: 'Claude Code 2.1.330' }], history, listings).kept.length, 0, 'the same entry is a repeat');
  const twins = dropRepeats([item('https://a.example/x', 'One new agent sandbox for coding tasks'), item('https://b.example/y', 'One new agent sandbox for coding tasks today')], []);
  assert.equal(twins.kept.length, 1, 'two cards on one development keep the better-ranked one');
});

test('the coordinator prompt stays under the prepared-summary limit on a 60-item fixture', () => {
  const sources = publicSources(), sections: NewsSection[] = ['models', 'uses', 'papers', 'clinical'];
  const long = (n: number) => `Item ${n} ` + 'with a deliberately long reading note that repeats its words to fill the allowed space '.repeat(8);
    const vocabulary = 'alpha bravo charlie delta echo foxtrot golf hotel india juliet kilo lima mike november oscar papa quebec romeo sierra tango uniform victor whiskey xray yankee zulu'.split(' ');
  const title = (n: number) => Array.from({ length: 9 }, (_, k) => vocabulary[(n * 7 + k * 11) % vocabulary.length] + (n * 9 + k)).join(' ');
  const items = Array.from({ length: 60 }, (_, n) => item(`https://example.com/${sections[n % 4]}/${n}`, `${title(n)} ${'about a development '.repeat(4)}`,
    { section: sections[n % 4] as NewsItem['section'], note: long(n).slice(0, 700), sourceId: sources[n % sources.length].id, publishedAt: `2026-11-1${n % 5}T08:00:00Z` }));
  const edition = { ...published('2026-11-15', items, []), brief: null,
    coverage: sources.map(s => ({ sourceId: s.id, state: s.group === 'community' ? 'failed' as const : 'read' as const, checkedAt: at, items: 0, note: 'A long diagnostic note that the coordinator must never receive. '.repeat(5) })) };
  const preferences = new NewsStore(new DatabaseSync(':memory:')).preferences();
  const prompt = coordinatorPrompt(edition, preferences, sources, [], 'Learning goals: agents and evals.');
  console.log(`coordinator prompt on the 60-item fixture: ${prompt.text.length} characters, ${prompt.cards} cards, ${prompt.dropped} trimmed`);
  assert.ok(prompt.text.length < PREPARED_SUMMARY_LIMIT, `${prompt.text.length} must be under ${PREPARED_SUMMARY_LIMIT}`);
  assert.ok(prompt.cards >= 16, 'the trim keeps a useful choice');
  for (const section of sections) assert.match(prompt.text, new RegExp(`## ${section}\\n- `), `${section} keeps candidates`);
  assert.doesNotMatch(prompt.text, /A long diagnostic note/, 'coverage diagnostics stay out');
  assert.match(prompt.text, /Not read: Reddit/, 'failed sources are named');
  assert.doesNotMatch(prompt.text, /job|zephyr search|application/i);
});

test('section caps: 12 entries at most, 3 papers, 1 try; a bad entry is dropped, not fatal', () => {
  const items = Array.from({ length: 20 }, (_, n) => item(`https://example.com/${n}`, `Item ${n}`));
  const entry = (section: NewsSection, n: number) => ({ section, itemIds: [items[n].id], headline: t(`H${n}`), whatChanged: t('Changed.'), whyItMatters: t('Matters.'), priority: 'know' as const,
    ...(section === 'try' ? { nextStep: t('Run one command.') } : {}), ...(section === 'papers' ? { tradeoff: t('Works when X; breaks when Y; costs Z.') } : {}) });
  const stories = [
    ...[0, 1, 2, 3, 4].map(n => entry('models', n)), ...[5, 6, 7, 8, 9].map(n => entry('uses', n)), ...[10, 11, 12, 13].map(n => entry('papers', n)),
    entry('clinical', 14), entry('try', 15), entry('try', 16), entry('uses', 0), { ...entry('models', 17), itemIds: ['made-up'] },
  ];
  const brief = validateEditorial({ lede: t('The news.'), coverageNote: t('All read.'), stories, alsoNoted: [items[18].id, items[0].id] }, items);
  const count = (s: NewsSection) => brief.stories.filter(x => x.section === s).length;
  assert.ok(brief.stories.length <= 12);
  for (const s of ['models', 'uses', 'papers', 'clinical', 'try'] as NewsSection[]) assert.ok(count(s) <= NEWS_SECTION_CAPS[s], `${s}: ${count(s)}`);
  assert.equal(brief.stories.length, 12);assert.equal(count('try'), 1, 'try keeps its place');assert.equal(count('clinical'), 1, 'health AI keeps its place');assert.ok(count('papers') >= 2);
  assert.deepEqual(brief.stories.map(s => s.section), [...brief.stories.map(s => s.section)].sort((a, b) => ['models', 'uses', 'papers', 'clinical', 'try'].indexOf(a!) - ['models', 'uses', 'papers', 'clinical', 'try'].indexOf(b!)), 'page order');
  assert.ok(brief.stories.every(s => s.section !== 'papers' || s.tradeoff), 'papers keep works when · breaks when · costs');
  assert.deepEqual(brief.alsoNoted, [items[18].id], 'also-noted excludes entries');
  assert.equal(itemSection(item('https://arxiv.org/abs/1', 'A paper'), 'releases'), 'papers');
  assert.equal(itemSection(item('https://openai.com/x', 'HealthBench results for a clinical model'), 'releases'), 'clinical');
  assert.equal(itemSection(item('https://example.com/x', 'Claude Code adds hooks'), 'releases'), 'uses');
});

test('learnLinks: a Library topic and a skill matched from the accepted tree and competences.md', () => {
  const root = mkdtempSync(join(tmpdir(), 'learn-links-')), db = new DatabaseSync(':memory:');
  try {
    db.exec('CREATE TABLE knowledge_entities(kind TEXT NOT NULL,id TEXT NOT NULL,revision TEXT NOT NULL,payload TEXT NOT NULL,PRIMARY KEY(kind,id))');
    const put = (kind: string, id: string, value: unknown) => db.prepare('INSERT INTO knowledge_entities VALUES(?,?,?,?)').run(kind, id, 'r', JSON.stringify({ state: 'active', value }));
    put('theme-tree', 'library', { topicIds: ['kv-cache', 'econ'] });
    put('tree-topic', 'kv-cache', { id: 'kv-cache', kind: 'topic', title: 'The KV cache: what decoding keeps in memory', aliases: ['kv-cache-heads'] });
    put('tree-topic', 'econ', { id: 'econ', kind: 'group', title: 'Where the money is in AI', aliases: [] });
    writeFileSync(join(root, 'competences.md'), '# Goals\n| Id | Compétence | Niveau |\n|---|---|---|\n| `systems:inference` | Inférence : batching, KV cache | 1 |\n| `core:evals` | Évals comme instrument | 1 |\n');
    const catalog = loadLearnCatalog(db, root);
    assert.deepEqual(catalog.topics.map(x => x.id), ['kv-cache'], 'groups are not link targets');
    assert.deepEqual(catalog.skills.map(x => x.id), ['systems:inference', 'core:evals']);
    const links = learnLinksFor({ title: 'Halving the KV cache at decode time', note: 'A serving method compresses the KV cache for long-context inference.' }, catalog);
    assert.deepEqual(links.map(l => `${l.kind}:${l.id}:${l.label}`), ['topic:kv-cache:The KV cache', 'skill:systems:inference:Inférence']);
    assert.deepEqual(learnLinksFor({ title: 'A new benchmark leaderboard', note: 'Scores on SWE-bench.' }, catalog).map(l => l.id), ['core:evals']);
    assert.deepEqual(learnLinksFor({ title: 'A chip export rule', note: 'Policy news.' }, catalog), [], 'no weak match');
    assert.deepEqual(loadLearnCatalog(new DatabaseSync(':memory:'), null), { topics: [], skills: [] }, 'no Library and no registry: no links, no failure');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('the Tutor links an entry: stored on the edition, "none" is an answer, unknown entries are refused, linked items are not sent again', () => {
  const db = new DatabaseSync(':memory:'), store = new NewsStore(db);
  const a = item('https://example.com/a', 'Entry A'), b = item('https://example.com/b', 'Entry B');
  store.saveEdition(published('2026-11-14', [a, b]));
  const edition = store.setTutorLinks('2026-11-14', [{ itemId: 's-2026-11-14-0', link: { kind: 'course', id: 'cs329h', label: 'CS329H, graders' } }, { itemId: 's-2026-11-14-1', link: 'none' }], at);
  assert.equal((edition.tutorLinks!['s-2026-11-14-0'] as { label: string }).label, 'CS329H, graders');
  assert.equal(edition.tutorLinks!['s-2026-11-14-1'].kind, 'none');
  assert.equal(store.edition('2026-11-14')!.status, 'partial', 'the brief and its status do not change');
  assert.throws(() => store.setTutorLinks('2026-11-14', [{ itemId: 'made-up', link: 'none' }], at), /NEWS_BRIEF_ITEM_UNKNOWN/);
  assert.throws(() => store.setTutorLinks('2026-11-13', [{ itemId: 'x', link: 'none' }], at), /NEWS_BRIEF_NOT_PUBLISHED/);
  assert.deepEqual(store.linkedUrls('2026-11-15').sort(), ['example.com/a|Entry A', 'example.com/b|Entry B']);
  const view = briefLinkView(store.edition('2026-11-14')!);
  assert.deepEqual(view.entries.map(e => [e.itemId, e.url, e.tutorLink?.kind]), [['s-2026-11-14-0', a.url, 'course'], ['s-2026-11-14-1', b.url, 'none']]);
});

test('an existing source registry gets the v2 release and clinical sources once, as one versioned system change', async () => {
  const { NewsSourceRegistry, SOURCES_V2_REQUEST } = await import('../server/news-source-registry');
  const { randomUUID } = await import('node:crypto');
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE news_source_changes(version INTEGER PRIMARY KEY,id TEXT UNIQUE NOT NULL,request_id TEXT UNIQUE NOT NULL,input_hash TEXT NOT NULL,payload TEXT NOT NULL)');
  // The registry as it was before #266: lab news and release feeds in "engineering", no release notes, no clinical source.
  const { V3_NEW_SOURCE_IDS } = await import('../server/news-sources');
  const old = publicSources().filter(s => !['claude-platform-release-notes', 'claude-apps-release-notes', 'chatgpt-codex-changelog', 'cursor-changelog', 'stat-ai', ...V3_NEW_SOURCE_IDS].includes(s.id))
    .map(s => s.group === 'releases' ? { ...s, group: 'engineering' as const, ...(s.id === 'openai-codex-releases' ? { feedUrl: null } : {}) } : s);
  db.prepare('INSERT INTO news_source_changes VALUES(?,?,?,?,?)').run(1, randomUUID(), randomUUID(), 'seed', JSON.stringify({ version: 1, after: old, before: [], action: 'seed', actor: 'system' }));
  const registry = new NewsSourceRegistry(db), current = { version: registry.current().version, items: registry.at(2) };
  // Version 2 is the v2 change; version 3 is the v3 change of #276; version 4 is the #523 change that suspends the Reddit sources.
  assert.equal(current.version, 4);
  assert.equal(current.items.find(s => s.id === 'claude-code-releases')?.group, 'releases');
  assert.equal(current.items.find(s => s.id === 'anthropic-news')?.group, 'releases');
  assert.equal(current.items.find(s => s.id === 'openai-codex-releases')?.feedUrl, 'https://github.com/openai/codex/releases.atom');
  assert.equal(registry.current().items.find(s => s.id === 'openai-codex-releases')?.collect?.kind, 'github-releases');
  for (const id of ['claude-platform-release-notes', 'chatgpt-codex-changelog', 'stat-ai']) assert.ok(current.items.some(s => s.id === id), id);
  assert.equal(current.items.find(s => s.id === 'stat-ai')?.group, 'clinical');
  registry.mutate('remove', { requestId: randomUUID(), expectedVersion: 4, sourceId: 'cursor-changelog', reason: 'Not needed' });
  const again = new NewsSourceRegistry(db).current();
  assert.equal(again.version, 5, 'each change runs once');assert.ok(!again.items.some(s => s.id === 'cursor-changelog'), 'a removed source stays removed');
  assert.ok(db.prepare('SELECT 1 FROM news_source_changes WHERE request_id=?').get(SOURCES_V2_REQUEST));
  assert.equal(new NewsSourceRegistry(new DatabaseSync(':memory:')).current().version, 1, 'a fresh install starts at version 1');
});

test('the v3 change (#276) gives each source its collector, adds the new sources once, and keeps his own choices', async () => {
  const { NewsSourceRegistry, SOURCES_V2_REQUEST, SOURCES_V3_REQUEST } = await import('../server/news-source-registry');
  const { randomUUID } = await import('node:crypto');
  const { V3_NEW_SOURCE_IDS } = await import('../server/news-sources');
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE news_source_changes(version INTEGER PRIMARY KEY,id TEXT UNIQUE NOT NULL,request_id TEXT UNIQUE NOT NULL,input_hash TEXT NOT NULL,payload TEXT NOT NULL)');
  // His v2 registry: the v2 sources without collector specs, the old Reddit feed, one source he added, one he removed.
  // Sources are found by the filter, not by name: the public export rewrites filtered words in test literals.
  const { PRIVATE_ROUTINE } = await import('../server/workflow-safe');
  const filtered = (s: object) => PRIVATE_ROUTINE.test(JSON.stringify(s));
  const v3Only = new Set(publicSources().filter(s => V3_NEW_SOURCE_IDS.includes(s.id) && !s.id.startsWith('youtube-')).map(s => s.id));
  const hidden = publicSources().filter(filtered).map(s => s.id);
  const old = publicSources().filter(s => !v3Only.has(s.id) && !s.id.startsWith('youtube-') && s.id !== 'hacker-news')
    .map(({ collect: _collect, ...s }) => s.id === 'reddit-localllama' ? { ...s, feedUrl: 'https://www.reddit.com/r/LocalLLaMA/.rss' } : s);
  const mine = { id: 'custom-1', name: 'My lab blog', group: 'papers' as const, url: 'https://lab.example.org/blog', feedUrl: null, kind: 'primary' as const, access: 'public' as const, note: 'Added by him.' };
  db.prepare('INSERT INTO news_source_changes VALUES(?,?,?,?,?)').run(1, randomUUID(), SOURCES_V2_REQUEST, 'seed', JSON.stringify({ version: 1, after: [...old, mine], before: [], action: 'seed', actor: 'system' }));
  const registry = new NewsSourceRegistry(db), current = registry.current();
  assert.equal(current.version, 3, 'one versioned change');
  const byId = new Map(current.items.map(s => [s.id, s]));
  assert.equal(byId.get('claude-code-releases')?.collect?.kind, 'github-releases');
  assert.equal(byId.get('reddit-localllama')?.feedUrl, 'https://www.reddit.com/r/LocalLLaMA/top/.rss?t=day', 'a stopped feed address is replaced');
  for (const id of v3Only) assert.equal(byId.has(id), !hidden.includes(id), id);
  assert.ok(current.items.filter(s => s.id.startsWith('youtube-') && s.access === 'public').length >= 8);
  assert.ok(!byId.has('hacker-news'), 'a source he removed before v3 is not added back');
  assert.deepEqual(byId.get('custom-1'), mine, 'his own source keeps its addresses');
  // His later removal sticks: the change is recorded once.
  registry.mutate('remove', { requestId: randomUUID(), expectedVersion: 3, sourceId: 'verge-ai', reason: 'Not needed' });
  const again = new NewsSourceRegistry(db).current();
  assert.equal(again.version, 4); assert.ok(!again.items.some(s => s.id === 'verge-ai'));
  assert.ok(db.prepare('SELECT 1 FROM news_source_changes WHERE request_id=?').get(SOURCES_V3_REQUEST));
  // A source he adds with a filtered word is refused, and he cannot set a collect spec.
  assert.throws(() => registry.mutate('add', { requestId: randomUUID(), expectedVersion: 4, reason: 'Add a journal', source: { name: 'Plixmo journal', url: 'https://journal.example.org/', group: 'clinical', kind: 'primary' } }), /NEWS_SOURCE_INPUT_INVALID|NEWS_SOURCE_PRIVATE/);
  assert.throws(() => registry.mutate('add', { requestId: randomUUID(), expectedVersion: 4, reason: 'Add a journal', source: { name: 'A journal', url: 'https://journal.example.org/', group: 'clinical', kind: 'primary', collect: { kind: 'feed', aiOnly: true } } as never }), /NEWS_SOURCE_INPUT_INVALID/);
  const fresh = new NewsSourceRegistry(new DatabaseSync(':memory:')).current();
  assert.equal(fresh.version, 1, 'a fresh install starts at version 1, with the v3 sources');
  assert.ok(fresh.items.some(s => s.id === 'youtube-karpathy') && !fresh.items.some(s => hidden.includes(s.id)));
});

test('the private-word check applies to every built-in source, even one that keeps only AI articles', async () => {
  const { NewsSourceRegistry, SOURCES_V2_REQUEST, privateSourceText } = await import('../server/news-source-registry');
  const { NEWS_SOURCES, V3_NEW_SOURCE_IDS } = await import('../server/news-sources');
  const { randomUUID } = await import('node:crypto');
  // An invented private word, added to the filter for this test only.
  const isPrivate = (text: string) => privateSourceText(text) || /\bzorblax\b/i.test(text);
  const target = NEWS_SOURCES.find(s => s.collect?.aiOnly && V3_NEW_SOURCE_IDS.includes(s.id) && !isPrivate(JSON.stringify(s)))!;
  assert.ok(target, 'a new built-in source that keeps only AI articles');
  const saved = { name: target.name, note: target.note, url: target.url };
  const absent = (db: DatabaseSync, registry: InstanceType<typeof NewsSourceRegistry>) => {
    assert.ok(!registry.current().items.some(s => s.id === target.id), 'absent from the registry');
    const brief = new NewsStore(db).snapshot(registry.current().items, '2026-03-03T08:00:00.000Z');
    assert.doesNotMatch(JSON.stringify(brief), /zorblax/i, 'absent from the brief answer');
  };
  try {
    for (const field of ['name', 'note', 'url'] as const) {
      Object.assign(target, saved, { [field]: field === 'url' ? 'https://zorblax.example.org/feed' : `${saved[field]} zorblax` });
      // Fresh install.
      const fresh = new DatabaseSync(':memory:');
      absent(fresh, new NewsSourceRegistry(fresh, isPrivate));
      // Migration v3 from a v2 registry without the new sources.
      const db = new DatabaseSync(':memory:');
      db.exec('CREATE TABLE news_source_changes(version INTEGER PRIMARY KEY,id TEXT UNIQUE NOT NULL,request_id TEXT UNIQUE NOT NULL,input_hash TEXT NOT NULL,payload TEXT NOT NULL)');
      const v2 = publicSources().filter(s => !V3_NEW_SOURCE_IDS.includes(s.id) && !isPrivate(JSON.stringify(s))).map(({ collect: _collect, ...s }) => s);
      db.prepare('INSERT INTO news_source_changes VALUES(?,?,?,?,?)').run(1, randomUUID(), SOURCES_V2_REQUEST, 'seed', JSON.stringify({ version: 1, after: v2, before: [], action: 'seed', actor: 'system' }));
      absent(db, new NewsSourceRegistry(db, isPrivate));
      // An older change that stored it: it is not listed, and later changes still work.
      const stored = new DatabaseSync(':memory:');
      stored.exec('CREATE TABLE news_source_changes(version INTEGER PRIMARY KEY,id TEXT UNIQUE NOT NULL,request_id TEXT UNIQUE NOT NULL,input_hash TEXT NOT NULL,payload TEXT NOT NULL)');
      stored.prepare('INSERT INTO news_source_changes VALUES(?,?,?,?,?)').run(1, randomUUID(), '276b7e2a-0d6c-4c55-9a26-000000000276', 'seed', JSON.stringify({ version: 1, after: [...v2, { ...target, group: 'clinical' }], before: [], action: 'seed', actor: 'system' }));
      const registry = new NewsSourceRegistry(stored, isPrivate);
      absent(stored, registry);
      registry.mutate('remove', { requestId: randomUUID(), expectedVersion: 2, sourceId: v2[0].id, reason: 'Not needed' });
    }
  } finally { Object.assign(target, saved); }
});

test('a local allow-list keeps a listed built-in source despite the private-word check; the rest stay filtered', async () => {
  const { NewsSourceRegistry, privateSourceText, readNewsSourceAllow, SOURCES_V2_REQUEST } = await import('../server/news-source-registry');
  const { NEWS_SOURCES } = await import('../server/news-sources');
  const { randomUUID } = await import('node:crypto');
  const isPrivate = (text: string) => privateSourceText(text) || /\bzorblax\b/i.test(text);
  // An invented built-in source whose name uses the invented private word.
  const invented = { id: 'zorblax-journal', name: 'Zorblax journal', beat: 'clinical' as const, url: 'https://zorblax.example.org/', feedUrl: 'https://zorblax.example.org/feed',
    kind: 'primary' as const, access: 'public' as const, note: 'Invented source; only articles about AI are kept.', collect: { kind: 'feed' as const, max: 3, aiOnly: true } };
  const dir = mkdtempSync(join(tmpdir(), 'news-allow-'));
  NEWS_SOURCES.push(invented);
  try {
    assert.equal(readNewsSourceAllow(dir).size, 0, 'no file allows nothing');
    writeFileSync(join(dir, 'news-source-allow.json'), '{ not json');
    assert.equal(readNewsSourceAllow(dir).size, 0, 'an invalid file allows nothing');
    writeFileSync(join(dir, 'news-source-allow.json'), JSON.stringify([invented.id]));
    const allow = readNewsSourceAllow(dir);
    assert.deepEqual([...allow], [invented.id]);
    const v2 = publicSources().filter(s => s.id !== invented.id && !isPrivate(JSON.stringify(s))).map(({ collect: _collect, ...s }) => s);
    const installs = () => {
      const fresh = new DatabaseSync(':memory:');
      const migrated = new DatabaseSync(':memory:');
      migrated.exec('CREATE TABLE news_source_changes(version INTEGER PRIMARY KEY,id TEXT UNIQUE NOT NULL,request_id TEXT UNIQUE NOT NULL,input_hash TEXT NOT NULL,payload TEXT NOT NULL)');
      migrated.prepare('INSERT INTO news_source_changes VALUES(?,?,?,?,?)').run(1, randomUUID(), SOURCES_V2_REQUEST, 'seed', JSON.stringify({ version: 1, after: v2, before: [], action: 'seed', actor: 'system' }));
      return [fresh, migrated];
    };
    // V3 adds only listed new ids; the invented source joins through the fresh seed, and through a stored change for the migrated install.
    for (const [allowed, expected] of [[allow, true], [new Set<string>(), false]] as const) {
      const [fresh, migrated] = installs();
      const stored = { version: 2, after: [...v2, { ...invented, group: 'clinical' }], before: v2, action: 'add', actor: 'system' };
      migrated.prepare('INSERT INTO news_source_changes VALUES(?,?,?,?,?)').run(2, randomUUID(), '276b7e2a-0d6c-4c55-9a26-000000000276', 'seed', JSON.stringify(stored));
      for (const db of [fresh, migrated]) {
        const registry = new NewsSourceRegistry(db, isPrivate, allowed);
        assert.equal(registry.current().items.some(s => s.id === invented.id), expected, `registry, allowed=${expected}`);
        const brief = JSON.stringify(new NewsStore(db).snapshot(registry.current().items, '2026-03-03T08:00:00.000Z'));
        assert.equal(brief.includes('Zorblax journal'), expected, `brief, allowed=${expected}`);
      }
    }
    // Filtered while the list was missing, then the list comes back: the next start restores the source, once.
    const later = new DatabaseSync(':memory:');
    const before = new NewsSourceRegistry(later, isPrivate);
    assert.ok(!before.current().items.some(s => s.id === invented.id));
    const restored = new NewsSourceRegistry(later, isPrivate, allow), version = restored.current().version;
    assert.ok(restored.current().items.some(s => s.id === invented.id), 'restored on the next start');
    assert.equal(new NewsSourceRegistry(later, isPrivate, allow).current().version, version, 'one change, not one per start');
    assert.match(JSON.stringify(new NewsStore(later).snapshot(restored.current().items, '2026-03-03T08:00:00.000Z')), /Zorblax journal/);
    // A source he adds never uses the allow-list, even with a listed id shape.
    const db = new DatabaseSync(':memory:'), registry = new NewsSourceRegistry(db, isPrivate, new Set(['custom-zorblax']));
    assert.throws(() => registry.mutate('add', { requestId: randomUUID(), expectedVersion: 1, reason: 'Add a journal', source: { name: 'Zorblax notes', url: 'https://notes.example.org/', group: 'papers', kind: 'primary' } }), /NEWS_SOURCE_PRIVATE|NEWS_SOURCE_INPUT_INVALID/);
  } finally { NEWS_SOURCES.splice(NEWS_SOURCES.indexOf(invented), 1); rmSync(dir, { recursive: true, force: true }); }
});

/* #523: suspended sources in the versioned source settings. */
test('the four Reddit sources start suspended; an existing store gets it once, a resumed source is never suspended again, history is kept', async () => {
  const { NewsSourceRegistry, SOURCES_V3_REQUEST, SOURCES_V4_REQUEST } = await import('../server/news-source-registry');
  const { REDDIT_SOURCE_IDS } = await import('../server/news-sources');
  const { randomUUID } = await import('node:crypto');
  const reddit = (registry: InstanceType<typeof NewsSourceRegistry>) => registry.current().items.filter(s => REDDIT_SOURCE_IDS.includes(s.id));
  // A fresh install: suspended from version 1, with the reason and the Board as author.
  const fresh = new NewsSourceRegistry(new DatabaseSync(':memory:'));
  assert.equal(fresh.current().version, 1);
  assert.deepEqual(reddit(fresh).map(s => [s.suspended?.reason, s.suspended?.by]), REDDIT_SOURCE_IDS.map(() => ['Reddit ended RSS on 13/11/2026', 'board']));
  assert.equal(fresh.current().items.filter(s => s.suspended).length, 5, 'the four Reddit sources and npj Digital Medicine');
  assert.deepEqual([fresh.current().items.find(s => s.id === 'npj-digital-medicine')?.suspended?.by, fresh.current().items.find(s => s.id === 'npj-digital-medicine')?.suspended?.reason], ['agent', 'nature.com sends automated readers to a sign-in page (seen 18 and 19/11/2026)']);
  // An existing v3 store: Reddit active, one Reddit source removed by him.
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE news_source_changes(version INTEGER PRIMARY KEY,id TEXT UNIQUE NOT NULL,request_id TEXT UNIQUE NOT NULL,input_hash TEXT NOT NULL,payload TEXT NOT NULL)');
  const stored = publicSources().filter(s => s.id !== 'reddit-openai').map(({ suspended: _s, ...s }) => s);
  db.prepare('INSERT INTO news_source_changes VALUES(?,?,?,?,?)').run(1, randomUUID(), SOURCES_V3_REQUEST, 'seed', JSON.stringify({ version: 1, after: stored, before: [], action: 'seed', actor: 'system' }));
  const registry = new NewsSourceRegistry(db);
  assert.equal(registry.current().version, 2, 'one new version');
  assert.deepEqual(reddit(registry).map(s => s.id).sort(), ['reddit-claudeai', 'reddit-localllama', 'reddit-machinelearning'], 'a removed source is not added back');
  assert.ok(reddit(registry).every(s => s.suspended?.by === 'board'));
  assert.equal(registry.current().items.find(s => s.id === 'npj-digital-medicine')?.suspended?.by, 'agent', 'the one-time change also suspends npj');
  assert.equal(registry.at(1).find(s => s.id === 'reddit-localllama')?.suspended, undefined, 'history is not rewritten');
  assert.ok(db.prepare('SELECT 1 FROM news_source_changes WHERE request_id=?').get(SOURCES_V4_REQUEST));
  assert.equal(new NewsSourceRegistry(db).current().version, 2, 'idempotent: a restart adds no version');
  // He resumes one: it stays resumed after a restart.
  const resumed = registry.mutate('resume', { requestId: randomUUID(), expectedVersion: 2, sourceId: 'reddit-localllama', reason: 'A feed exists again' });
  assert.equal(resumed.items.find(s => s.id === 'reddit-localllama')?.suspended, undefined); assert.equal(resumed.change.action, 'resume');
  const again = new NewsSourceRegistry(db);
  assert.equal(again.current().version, 3); assert.equal(again.current().items.find(s => s.id === 'reddit-localllama')?.suspended, undefined, 'a restart never suspends it again');
  // Suspend through the same route: an owner or an agent, with a reason; a personal feed cannot be suspended.
  const agent = again.mutate('suspend', { requestId: randomUUID(), expectedVersion: 3, sourceId: 'hacker-news', reason: 'Its API is down', by: 'agent' });
  assert.deepEqual([agent.items.find(s => s.id === 'hacker-news')?.suspended?.by, agent.items.find(s => s.id === 'hacker-news')?.suspended?.reason, agent.change.actor], ['agent', 'Its API is down', 'agent']);
  assert.throws(() => again.mutate('suspend', { requestId: randomUUID(), expectedVersion: 4, sourceId: 'x-following', reason: 'No' }), /NEWS_SOURCE_INPUT_INVALID/);
  assert.throws(() => again.mutate('resume', { requestId: randomUUID(), expectedVersion: 4, sourceId: 'nope', reason: 'No' }), /NEWS_SOURCE_NOT_FOUND/);
});

test('the Board suspends a source by itself in one system change; an active source is untouched, a second call changes nothing', async () => {
  const { NewsSourceRegistry } = await import('../server/news-source-registry');
  const registry = new NewsSourceRegistry(new DatabaseSync(':memory:'));
  const done = registry.suspendByBoard([{ id: 'google-research', reason: 'Fetch failed with a permanent answer (HTTP_404) in the last 3 editions.' }, { id: 'x-following', reason: 'No' }])!;
  assert.equal(done.change.actor, 'system'); assert.equal(done.change.action, 'suspend');
  assert.deepEqual(done.items.filter(s => s.suspended && !s.id.startsWith('reddit') && s.id !== 'npj-digital-medicine').map(s => [s.id, s.suspended!.by]), [['google-research', 'board']], 'a personal feed is never suspended');
  assert.equal(registry.suspendByBoard([{ id: 'google-research', reason: 'Again' }]), null);
  assert.equal(registry.current().version, 2);
});
