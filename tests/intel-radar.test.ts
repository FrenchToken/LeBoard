import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import {
  BUILTIN_INTEL_SOURCES,
  INTEL_CATEGORIES,
  type IntelCategory,
} from '../shared/intel-radar';
import {
  INTEL_RADAR_GET_ROUTES,
  IntelRadarError,
  IntelRadarService,
  canonicalItemUrl,
  isPrivateIpAddress,
  loadIntelItemsForMorningBrief,
  registerIntelRadarRoutes,
  scoreIntelItem,
  synthesizeDeterministicInsight,
  validateSafePublicUrl,
  type IntelFetcher,
} from '../server/intel-radar';
import { BoardStore } from '../server/store';
import { BoardService } from '../server/service';

const NOW_ISO = '2026-12-07T16:00:00.000Z';
const NOW_MS = Date.parse(NOW_ISO);

type FakeAnswer = { status?: number; body: string; headers?: Record<string, string> } | 'hang';

function makeFakeFetch(table: Record<string, FakeAnswer | (() => FakeAnswer)>): IntelFetcher {
  return async (url, init) => {
    const key = Object.keys(table).find(k => url === k || url.startsWith(k));
    const entry = key ? table[key] : undefined;
    const answer = typeof entry === 'function' ? entry() : entry;
    if (!answer) return new Response('not found', { status: 404 });
    if (answer === 'hang') {
      return new Promise((_resolve, reject) => {
        init.signal.addEventListener('abort', () => reject(new Error('aborted')));
      });
    }
    return new Response(answer.body, {
      status: answer.status ?? 200,
      headers: answer.headers,
    });
  };
}

test('curated built-in catalog covers all four pillars with zero X login-walled sources', () => {
  const byCategory = new Map<IntelCategory, number>();
  for (const s of BUILTIN_INTEL_SOURCES) {
    byCategory.set(s.category, (byCategory.get(s.category) ?? 0) + 1);
    assert.doesNotMatch(s.url, /https?:\/\/(x|twitter)\.com/i, `no X login wall: ${s.id}`);
  }
  for (const cat of INTEL_CATEGORIES) {
    assert.ok((byCategory.get(cat) ?? 0) >= 5, `category ${cat} has rich coverage`);
  }
  const ids = new Set(BUILTIN_INTEL_SOURCES.map(s => s.id));
  for (const required of [
    'intel-hf-daily-papers',
    'intel-arxiv-cs-ai',
    'intel-arxiv-cs-cl',
    'intel-anthropic-news',
    'intel-openai-news',
    'intel-deepmind-blog',
    'intel-simon-willison',
    'intel-lilian-weng',
    'intel-interconnects',
    'intel-latent-space',
    'intel-ahead-of-ai',
    'intel-hn-frontpage',
    'intel-hn-show',
    'intel-reddit-localllama',
    'intel-reddit-ml',
    'intel-reddit-claudeai',
    'intel-reddit-sideproject',
    'intel-reddit-startups',
    'intel-reddit-saas',
    'intel-lobsters',
    'intel-github-ai-trending',
    'intel-product-hunt',
    'intel-yc-blog',
    'intel-indie-hackers',
    'intel-techcrunch-ai',
    'intel-techcrunch-startups',
    'intel-launch-hn',
    'intel-first-round-review',
    'intel-lennys-newsletter',
    'intel-every-to',
    'intel-paul-graham',
    'intel-bens-bites',
    'intel-tldr-ai',
  ]) {
    assert.ok(ids.has(required), `missing required built-in source ${required}`);
  }
});

test('SSRF and URL security validation blocks private, loopback, non-HTTPS, credential, and token URLs', () => {
  const blocked = [
    'http://example.com/feed.xml',
    'https://localhost/feed.xml',
    'https://127.0.0.1/feed.xml',
    'https://10.0.0.5/feed.xml',
    'https://169.254.169.254/latest/meta-data',
    'https://192.168.1.10/rss',
    'https://[::1]/feed.xml',
    'https://internal.local/rss',
    'https://box.lan/feed',
    'https://user:pass@example.com/feed.xml',
    'https://example.com:8443/feed.xml',
    'https://example.com/feed.xml?api_key=supersecret',
    'https://example.com/feed.xml?token=abc123',
  ];
  for (const url of blocked) {
    assert.throws(() => validateSafePublicUrl(url), IntelRadarError, `should block ${url}`);
  }

  assert.equal(validateSafePublicUrl('https://blog.example.org/rss.xml#top'), 'https://blog.example.org/rss.xml');

  for (const priv of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '192.168.0.1', '169.254.169.254', '100.64.0.1', '::1', 'fc00::1', 'fe80::1', '::ffff:127.0.0.1']) {
    assert.equal(isPrivateIpAddress(priv), true, `should classify ${priv} as private`);
  }
  assert.equal(isPrivateIpAddress('93.184.216.34'), false);
  assert.equal(isPrivateIpAddress('2606:2800:220:1:248:1893:25c8:1946'), false);

  // arXiv normalization merges abs/pdf and strips version suffixes
  assert.equal(
    canonicalItemUrl('https://arxiv.org/pdf/2612.01234v2.pdf?utm_source=twitter'),
    'https://arxiv.org/abs/2612.01234',
  );
});

test('multi-protocol fault-tolerant scan isolates failing/hanging feeds, deduplicates, scores breaking signals, and synthesizes insights', async () => {
  const db = new DatabaseSync(':memory:');
  try {
    const fakeFetch = makeFakeFetch({
      'https://huggingface.co/api/daily_papers': {
        body: JSON.stringify([
          {
            paper: {
              id: '2612.05555',
              title: 'Agentic RLVR for Multi-File Code Evaluation',
              summary: 'We evaluate coding agents with verifiable rewards and achieve SOTA on SWE benchmarks.',
              upvotes: 112,
              submittedOnDailyAt: '2026-12-07T12:00:00.000Z',
            },
            numComments: 22,
          },
        ]),
      },
      'https://rss.arxiv.org/rss/cs.AI': {
        body: `<?xml version="1.0"?><rss version="2.0"><channel><title>arXiv cs.AI</title>
          <item>
            <title>Agentic RLVR for Multi-File Code Evaluation</title>
            <link>https://arxiv.org/abs/2612.05555v1</link>
            <pubDate>Mon, 07 Dec 2026 11:00:00 GMT</pubDate>
            <description>Duplicate arXiv feed copy with lower signal.</description>
          </item>
        </channel></rss>`,
      },
      'https://hn.algolia.com/api/v1/search?tags=front_page': {
        body: JSON.stringify({
          hits: [
            {
              objectID: '9001',
              title: 'Introducing Open-Weight Reasoning Model v3',
              url: 'https://openmodel.example.org/v3',
              points: 420,
              num_comments: 185,
              created_at: '2026-12-07T14:00:00.000Z',
            },
          ],
        }),
      },
      'https://hn.algolia.com/api/v1/search?tags=show_hn': {
        body: JSON.stringify({
          hits: [
            {
              objectID: '9002',
              title: 'Launch HN: Instant Pricing & Onboarding Analytics for AI Apps',
              url: 'https://launchapp.example.org/',
              points: 175,
              num_comments: 72,
              created_at: '2026-12-07T13:30:00.000Z',
            },
          ],
        }),
      },
      'https://www.reddit.com/r/LocalLLaMA/hot.json': { status: 403, body: 'blocked' },
      'https://www.reddit.com/r/LocalLLaMA/top/.rss': {
        body: `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><title>LocalLLaMA</title>
          <entry>
            <title>Local 8B quantization benchmark on Apple Silicon</title>
            <link rel="alternate" href="https://www.reddit.com/r/LocalLLaMA/comments/abc123/local_8b/"/>
            <updated>2026-12-07T14:30:00Z</updated>
            <content type="html">&lt;p&gt;Tested Q4 vs Q8 inference latency.&lt;/p&gt;</content>
          </entry>
        </feed>`,
      },
      'https://lobste.rs/hottest.json': {
        body: JSON.stringify([
          {
            title: 'Zero-downtime SQLite WAL migrations in production',
            url: 'https://sqlite-ops.example.org/wal',
            score: 48,
            comment_count: 19,
            tags: ['databases', 'sqlite'],
            created_at: '2026-12-07T10:00:00.000Z',
          },
        ]),
      },
      'https://api.github.com/search/repositories': {
        body: JSON.stringify({
          items: [
            {
              full_name: 'builder-org/mcp-eval-kit',
              description: 'Fast open-source evaluation harness for MCP agents',
              html_url: 'https://github.com/builder-org/mcp-eval-kit',
              stargazers_count: 1450,
              open_issues_count: 24,
              topics: ['ai', 'agent', 'mcp'],
              pushed_at: '2026-12-07T13:00:00.000Z',
            },
          ],
        }),
      },
      'https://www.producthunt.com/feed': {
        body: `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><title>Product Hunt</title>
          <entry>
            <title>ShipFast Changelog — Turn PRs into Launch Pages</title>
            <link rel="alternate" href="https://www.producthunt.com/posts/shipfast-changelog"/>
            <published>2026-12-07T09:00:00Z</published>
            <summary>Automated launch pages and founder distribution checklists.</summary>
          </entry>
        </feed>`,
      },
      'https://review.firstround.com/feed.xml': {
        body: `<?xml version="1.0"?><rss version="2.0"><channel><title>First Round Review</title>
          <item>
            <title>How Technical Founders Nail First-100 Customer Distribution</title>
            <link>https://review.firstround.com/first-100-distribution</link>
            <pubDate>Mon, 07 Dec 2026 08:00:00 GMT</pubDate>
            <description>Concrete onboarding, positioning, and pricing playbooks for developer products.</description>
          </item>
        </channel></rss>`,
      },
      'https://openai.com/news/rss.xml': 'hang',
      'https://deepmind.google/blog/rss.xml': { status: 500, body: 'server error' },
    });

    let enrichCalls = 0;
    const radar = new IntelRadarService(db, {
      fetch: fakeFetch,
      now: () => NOW_MS,
      timeoutMs: 120,
      concurrency: 4,
      enricher: async input => {
        enrichCalls += 1;
        if (enrichCalls === 1) throw new Error('simulated model timeout');
        return {
          whyItMatters: `Model insight for ${input.title}`,
          launchPlaybookTakeaway: 'Lead with a 30-second live benchmark clip on launch day.',
          concreteAction: 'Run a side-by-side eval on 5 real tasks today.',
        };
      },
    });

    const receipt = await radar.scan({
      sourceIds: [
        'intel-hf-daily-papers',
        'intel-arxiv-cs-ai',
        'intel-hn-frontpage',
        'intel-launch-hn',
        'intel-reddit-localllama',
        'intel-lobsters',
        'intel-github-ai-trending',
        'intel-product-hunt',
        'intel-first-round-review',
        'intel-openai-news',
        'intel-deepmind-blog',
      ],
    });

    assert.equal(receipt.accepted, true);
    assert.equal(receipt.summary.sourcesScanned, 11);
    assert.equal(receipt.summary.sourcesOk, 9);
    assert.equal(receipt.summary.sourcesFailed, 2, 'timeout + 500 isolated cleanly');

    // Health statuses persisted accurately
    const openai = radar.getSource('intel-openai-news')!;
    assert.equal(openai.lastStatus, 'error');
    assert.equal(openai.lastError, 'TIMEOUT');
    assert.equal(openai.consecutiveErrors, 1);

    const deepmind = radar.getSource('intel-deepmind-blog')!;
    assert.equal(deepmind.lastStatus, 'error');
    assert.equal(deepmind.lastError, 'HTTP_500');
    assert.equal(deepmind.lastHttpStatus, 500);

    const reddit = radar.getSource('intel-reddit-localllama')!;
    assert.equal(reddit.lastStatus, 'ok', 'Reddit gracefully fell back from 403 JSON to RSS');
    assert.equal(reddit.lastItemCount, 1);

    const snap = radar.snapshot();
    // 9 feeds returned 1 item each, minus 1 duplicate (HF Daily Papers + arXiv cs.AI share arxiv 2612.05555) = 8 unique items
    assert.equal(snap.counts.total, 8, 'canonical arXiv deduplication merged HF + arXiv');
    assert.ok(snap.breaking.length >= 3, 'high-signal items surfaced in breaking strip');

    // Every item carries an actionable insight
    for (const item of snap.items) {
      assert.ok(item.insight.whyItMatters.length > 10);
      assert.ok(item.insight.launchPlaybookTakeaway.length > 10);
      assert.ok(item.insight.concreteAction.length > 10);
    }

    // At least one item received optional model enrichment while the failing enricher fell back silently
    assert.ok(snap.items.some(i => i.insight.synthesizedBy === 'model'));
    assert.ok(snap.items.some(i => i.insight.synthesizedBy === 'heuristic'));

    // Morning Brief bridge pulls breaking/high items
    const briefPool = loadIntelItemsForMorningBrief(db, '2026-12-06T00:00:00.000Z', 10, 'local');
    assert.ok(briefPool.length >= 3);
    assert.match(briefPool[0].text, /Launch playbook:/);

    // Mark read feeds evening learning block log
    const first = snap.items[0];
    const readItem = radar.markRead(first.id, true);
    assert.ok(readItem.readAt);
    const eveningItems = radar.listReadItemsForDay('2026-12-07');
    assert.deepEqual(eveningItems.map(i => i.id), [first.id]);
  } finally {
    db.close();
  }
});

test('custom source CRUD and strict per-tenant isolation in oauth mode', () => {
  const db = new DatabaseSync(':memory:');
  try {
    const tenantA = new IntelRadarService(db, { tenantId: 'tenant-alpha', now: () => NOW_MS });
    const tenantB = new IntelRadarService(db, { tenantId: 'tenant-beta', now: () => NOW_MS });

    // Add custom RSS & subreddit shorthand in tenant A
    const customBlog = tenantA.addCustomSource({
      name: 'Systems Engineering Blog',
      url: 'https://systems.example.org/feed.xml',
      category: 'tech-builders',
    });
    assert.equal(customBlog.builtIn, false);
    assert.equal(customBlog.kind, 'rss');

    const customSub = tenantA.addCustomSource({
      url: 'r/indiehackers',
      category: 'launches-startups',
    });
    assert.equal(customSub.kind, 'reddit');
    assert.equal(customSub.target, 'indiehackers');
    assert.equal(customSub.name, 'Reddit: r/indiehackers');

    // Duplicate refused in tenant A, allowed in tenant B (strict isolation)
    assert.throws(
      () => tenantA.addCustomSource({ url: 'https://systems.example.org/feed.xml', category: 'tech-builders' }),
      err => err instanceof IntelRadarError && err.code === 'INTEL_SOURCE_DUPLICATE',
    );
    assert.equal(tenantB.getSource(customBlog.id), null, 'tenant B cannot see tenant A custom source');
    assert.ok(tenantB.addCustomSource({ url: 'https://systems.example.org/feed.xml', category: 'tech-builders' }));

    // Toggle built-in source off in tenant A does not affect tenant B
    tenantA.updateSource('intel-product-hunt', { enabled: false });
    assert.equal(tenantA.getSource('intel-product-hunt')?.enabled, false);
    assert.equal(tenantB.getSource('intel-product-hunt')?.enabled, true);

    // Pause config isolated per tenant
    tenantA.updateConfig({ paused: true, intervalMinutes: 30 });
    assert.equal(tenantA.status().paused, true);
    assert.equal(tenantA.status().intervalMinutes, 30);
    assert.equal(tenantB.status().paused, false);
    assert.equal(tenantB.status().intervalMinutes, 45);

    // Built-in sources cannot be deleted; custom sources can
    assert.throws(
      () => tenantA.removeSource('intel-product-hunt'),
      err => err instanceof IntelRadarError && err.code === 'CANNOT_DELETE_BUILTIN',
    );
    assert.equal(tenantA.removeSource(customBlog.id).removed, true);
    assert.equal(tenantA.getSource(customBlog.id), null);
  } finally {
    db.close();
  }
});

test('Hono route registration: observer read-only enforcement, scan, CRUD, read, and Save to Library', async () => {
  const home = mkdtempSync(join(tmpdir(), 'intel-radar-api-'));
  const dataDir = join(home, 'data');
  mkdirSync(dataDir);
  const store = new BoardStore(':memory:');
  const service = new BoardService({ config: { sessionRoots: [] }, dataDir, home, demo: true, port: 47921 }, store);
  const app = new Hono();

  try {
    registerIntelRadarRoutes(app, service, {
      disableBackgroundLoop: true,
      now: () => NOW_MS,
      fetch: makeFakeFetch({}),
    });

    // Verify INTEL_RADAR_GET_ROUTES exports all GET endpoints
    assert.deepEqual(Object.keys(INTEL_RADAR_GET_ROUTES).sort(), [
      '/api/intel/items/:id',
      '/api/intel/radar',
      '/api/intel/sources',
      '/api/intel/status',
    ]);

    // Owner GET radar returns seeded demo items
    const radarRes = await app.request('/api/intel/radar');
    assert.equal(radarRes.status, 200);
    const radarData = await radarRes.json();
    assert.ok(radarData.items.length >= 4);
    assert.ok(radarData.sources.length >= 30);

    // Observer GET works
    const obsRadarRes = await app.request('/api/intel/radar?observer=1');
    assert.equal(obsRadarRes.status, 200);
    const obsSourcesRes = await app.request('/api/intel/sources', {
      headers: { Cookie: 'mb_observer=1' },
    });
    assert.equal(obsSourcesRes.status, 200);

    const sampleId = radarData.items[0].id as string;

    // Observer is strictly blocked from EVERY write route
    const observerWrites: Array<[string, string, unknown]> = [
      ['POST', '/api/intel/scan?observer=1', {}],
      ['PATCH', '/api/intel/config?observer=1', { paused: true }],
      ['POST', '/api/intel/sources?observer=1', { url: 'https://news.example.org/rss', category: 'ai-papers' }],
      ['PATCH', '/api/intel/sources/intel-product-hunt?observer=1', { enabled: false }],
      ['DELETE', '/api/intel/sources/custom-x?observer=1', undefined],
      ['POST', `/api/intel/items/${encodeURIComponent(sampleId)}/read?observer=1`, { read: true }],
      ['POST', `/api/intel/items/${encodeURIComponent(sampleId)}/save-library?observer=1`, {}],
      ['POST', `/api/intel/items/${encodeURIComponent(sampleId)}/dismiss?observer=1`, { dismissed: true }],
    ];
    for (const [method, path, body] of observerWrites) {
      const res = await app.request(path, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
      assert.equal(res.status, 403, `observer must be blocked from ${method} ${path}`);
    }

    // Owner add custom source with SSRF URL is rejected (400)
    const ssrfRes = await app.request('/api/intel/sources', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: 'https://127.0.0.1/secret', category: 'tech-builders' }),
    });
    assert.equal(ssrfRes.status, 400);

    // Owner add valid custom source succeeds (201)
    const addRes = await app.request('/api/intel/sources', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: 'https://founders.example.org/rss.xml', name: 'Founders Dispatch', category: 'founder-gtm' }),
    });
    assert.equal(addRes.status, 201);
    const added = await addRes.json();
    assert.equal(added.source.name, 'Founders Dispatch');

    // Owner mark read succeeds and signals night block feed
    const readRes = await app.request(`/api/intel/items/${encodeURIComponent(sampleId)}/read`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ read: true, feedNightBlock: true }),
    });
    assert.equal(readRes.status, 200);
    const readJson = await readRes.json();
    assert.equal(readJson.fedToNightBlock, true);
    assert.ok(readJson.item.readAt);

    // Owner save to Library creates a native document and is idempotent on retry
    const saveRes = await app.request(`/api/intel/items/${encodeURIComponent(sampleId)}/save-library`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(saveRes.status, 201);
    const saved = await saveRes.json();
    assert.ok(saved.libraryPageId);
    assert.equal(saved.alreadySaved, false);

    const saveAgain = await app.request(`/api/intel/items/${encodeURIComponent(sampleId)}/save-library`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(saveAgain.status, 200);
    assert.equal((await saveAgain.json()).alreadySaved, true);
  } finally {
    store.close();
    rmSync(home, { recursive: true, force: true });
  }
});

test('scoring and deterministic insights handle all four categories gracefully', () => {
  for (const cat of INTEL_CATEGORIES) {
    const scored = scoreIntelItem({
      title: 'Introducing new open-source launch playbook & pricing benchmark',
      summary: 'Detailed teardown of onboarding, activation, and agent evals.',
      category: cat,
      sourceId: 'intel-hn-show',
      signalScore: 280,
      commentCount: 90,
      publishedAt: NOW_ISO,
      nowMs: NOW_MS,
    });
    assert.ok(scored.relevanceScore >= 70);
    assert.equal(scored.importance, 'breaking');
    const insight = synthesizeDeterministicInsight({
      title: 'Introducing new open-source launch playbook & pricing benchmark',
      summary: 'Detailed teardown of onboarding, activation, and agent evals.',
      category: cat,
      sourceName: 'Show HN',
      signalScore: 280,
      tags: scored.tags,
    });
    assert.equal(insight.synthesizedBy, 'heuristic');
    assert.ok(insight.whyItMatters.length > 15);
    assert.ok(insight.launchPlaybookTakeaway.length > 15);
    assert.ok(insight.concreteAction.length > 15);
  }
});

test('multi-tenant oauth apps do not leak background scan timers', () => {
  const home = mkdtempSync(join(tmpdir(), 'intel-radar-tenant-'));
  const dataDir = join(home, 'data');
  mkdirSync(dataDir);
  const store = new BoardStore(':memory:');
  const tenantService = new BoardService(
    { config: { sessionRoots: [] }, dataDir, home, demo: false, port: 47922, tenant: true },
    store,
  );
  const app = new Hono();
  try {
    const radar = registerIntelRadarRoutes(app, tenantService, { fetch: makeFakeFetch({}) });
    assert.equal(radar.isBackgroundLoopActive(), false, 'tenant sub-app never starts leaked interval');
    assert.notEqual(radar.tenantId, 'local', 'tenant mode derives non-local tenant partition');
  } finally {
    store.close();
    rmSync(home, { recursive: true, force: true });
  }
});
