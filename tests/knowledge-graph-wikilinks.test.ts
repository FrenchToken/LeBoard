import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  formatWikilinkInsert,
  fuzzyScore,
  parseBoardUrlLinks,
  parseWikilinks,
  stripHtmlForText,
} from '../shared/wikilinks';
import { WikilinkIndex } from '../server/wikilinks';
import { BoardStore } from '../server/store';
import { BoardService } from '../server/service';
import { createApi } from '../server/app';
import { OBSERVER_GET_ROUTES } from '../server/observer-filter';
import {
  localWikilinkSuggestions,
  resolveWikilink,
  setReferencePages,
  setReferenceTickets,
} from '../src/lib/references';
import './private-patterns';

/* ───────────── 1. Pure parser & fuzzy scorer unit tests ───────────── */

test('parseWikilinks parses [[target]], [[target|alias]], [[target#heading|alias]] and skips code blocks', () => {
  const md = [
    'See [[transformer-attention]] and [[kv-cache|KV Cache Optimization]].',
    'Jump to [[rag-pipeline#Retrieval|the retrieval stage]].',
    'Inline code `[[not-a-link]]` must be ignored.',
    '```ts',
    'const x = "[[also-ignored|nope]]";',
    '```',
    'Final ref [[#42|Fix parser]]!',
  ].join('\n');

  const links = parseWikilinks(md);
  assert.equal(links.length, 4);
  assert.equal(links[0].target, 'transformer-attention');
  assert.equal(links[0].alias, null);
  assert.equal(links[0].heading, null);
  assert.equal(links[1].target, 'kv-cache');
  assert.equal(links[1].alias, 'KV Cache Optimization');
  assert.equal(links[2].target, 'rag-pipeline');
  assert.equal(links[2].heading, 'Retrieval');
  assert.equal(links[2].alias, 'the retrieval stage');
  assert.equal(links[3].target, '#42');
  assert.equal(links[3].alias, 'Fix parser');
  assert.ok(links[0].snippet.includes('transformer-attention'));
});

test('parseBoardUrlLinks & stripHtmlForText extract internal links cleanly while stripping script/style tags', () => {
  const html = `
    <html>
      <head><style>.a { color: red; }</style><script>const s = "[[script-link]]";</script></head>
      <body>
        <p>Read <a href="/artifacts/eval-report">Eval</a> and <a href="http://127.0.0.1:47831/sources/paper-2026">Paper</a>.</p>
        <p>Also mentions [[Attention Mechanism|Attention]].</p>
      </body>
    </html>
  `;
  const urls = parseBoardUrlLinks(html, 47831);
  assert.deepEqual(
    urls.map(u => `${u.kind}:${u.id}`),
    ['page:eval-report', 'source:paper-2026'],
  );
  const prose = stripHtmlForText(html);
  assert.ok(!prose.includes('script-link'));
  const wl = parseWikilinks(prose);
  assert.equal(wl.length, 1);
  assert.equal(wl[0].target, 'Attention Mechanism');
  assert.equal(wl[0].alias, 'Attention');
});

test('fuzzyScore ranks exact > prefix > word boundary > subsequence and formatWikilinkInsert formats canonically', () => {
  const exact = fuzzyScore('rag', 'RAG');
  const prefix = fuzzyScore('rag', 'RAG Pipeline');
  const boundary = fuzzyScore('rag', 'Hybrid RAG Retrieval');
  const subseq = fuzzyScore('rag', 'Routing And Generation');
  const miss = fuzzyScore('zzz', 'RAG Pipeline');

  assert.ok(exact > prefix && prefix > boundary && boundary > subseq && subseq > 0);
  assert.equal(miss, 0);

  assert.equal(formatWikilinkInsert({ kind: 'document', rawId: 'kv-cache', title: 'KV Cache' }), '[[kv-cache|KV Cache]]');
  assert.equal(formatWikilinkInsert({ kind: 'ticket', rawId: 't1', title: 'Add graph', ticketNumber: 123 }), '[[#123|#123 Add graph]]');
  assert.equal(formatWikilinkInsert({ kind: 'source', rawId: 'vaswani-2017', title: 'Attention Is All You Need' }), '[[source:vaswani-2017|Attention Is All You Need]]');
});

/* ───────────── 2. SQLite page_links index, resolution, unlinked mentions & local hops ───────────── */

test('WikilinkIndex persists page_links in SQLite, resolves id/slug/title/#ticket, tracks broken links and unlinked mentions', async () => {
  const db = new DatabaseSync(':memory:');
  try {
    const index = new WikilinkIndex({
      db,
      documents: () => [
        {
          id: 'attention-notes',
          title: 'Attention Mechanism',
          revision: 'rev-1',
          url: '/bibliotheque/attention-notes?read=1',
          isWiki: true,
          project: 'learning',
          tags: ['transformers'],
          readText: () =>
            [
              'Built on [[source:vaswani-2017|Vaswani 2017]] and linked to [[KV Cache Guide|KV Cache]].',
              'Also references [[#77]] and a missing concept [[FlashDecoding v3]].',
              'Unlinked mention: we evaluated this inside Synthetic Benchmark Suite yesterday.',
            ].join('\n'),
        },
        {
          id: 'kv-cache-guide',
          title: 'KV Cache Guide',
          revision: 'rev-2',
          url: '/bibliotheque/kv-cache-guide?read=1',
          isWiki: false,
          project: 'learning',
          readText: () => 'See [[attention-notes]] and [[project:beacon-engine]].',
        },
        {
          id: 'orphan-doc',
          title: 'Orphan Standalone Doc',
          revision: 'rev-3',
          url: '/bibliotheque/orphan-doc?read=1',
          readText: () => 'Completely isolated document with no links.',
        },
      ],
      pages: () => [
        {
          id: 'synthetic-bench',
          title: 'Synthetic Benchmark Suite',
          sha256: 'sha-bench-1',
          url: '/artifacts/synthetic-bench',
          project: 'learning',
          readHtml: () =>
            '<h1>Synthetic Benchmark Suite</h1><p>Benchmarks [[KV Cache Guide]] and mentions Attention Mechanism without brackets.</p>',
        },
      ],
      sources: () => [
        {
          id: 'vaswani-2017',
          title: 'Attention Is All You Need',
          url: '/sources/vaswani-2017',
          author: 'Vaswani et al.',
        },
      ],
      projects: () => [
        {
          id: 'board:11111111-1111-4111-8111-111111111111',
          slug: 'beacon-engine',
          title: 'Beacon Engine',
          url: '/projects/beacon-engine',
          linkedKeys: ['page:synthetic-bench'],
        },
      ],
      notes: () => [
        {
          id: 'note-1',
          title: 'Quick Scratchpad',
          revision: 1,
          text: 'Quick Scratchpad\nRemember to link [[attention-notes|Attention]] in the weekly recap.',
          url: '/notes/note-1',
        },
      ],
      tickets: () => [
        {
          id: 'gh-77',
          number: 77,
          repository: 'acme/board',
          title: 'Optimize KV cache eviction',
          body: 'Related to [[kv-cache-guide]].',
          status: 'In Progress',
          url: '/work/item/gh-77',
        },
      ],
    });

    const firstSync = await index.sync(true);
    assert.ok(firstSync.sourcesIndexed >= 7);
    assert.ok(firstSync.totalLinks > 0);

    // Incremental sync skips unchanged sources
    const secondSync = await index.sync(false);
    assert.equal(secondSync.sourcesIndexed, 0);

    // Verify rows persisted directly in SQLite `page_links`
    const persistedCount = Number(
      (db.prepare('SELECT COUNT(*) AS n FROM page_links').get() as { n: number | bigint }).n,
    );
    assert.ok(persistedCount >= 7);

    // Check node backlinks for `artifact:attention-notes`
    const attn = await index.nodeBacklinks('artifact:attention-notes', { hops: 1, includePrivate: true });
    assert.ok(attn.node);
    assert.equal(attn.node.kind, 'wiki');

    // Outgoing explicit resolved links: source:vaswani-2017, artifact:kv-cache-guide, ticket:gh-77
    const outTargets = attn.outgoing.map(l => l.targetKey).sort();
    assert.deepEqual(outTargets, ['artifact:kv-cache-guide', 'source:vaswani-2017', 'ticket:gh-77']);

    // Broken outgoing wikilink: [[FlashDecoding v3]]
    assert.equal(attn.brokenOutgoing.length, 1);
    assert.equal(attn.brokenOutgoing[0].rawTarget, 'FlashDecoding v3');
    assert.equal(attn.brokenOutgoing[0].resolved, false);

    // Incoming backlinks: artifact:kv-cache-guide & note:note-1
    const inSources = attn.incoming.map(l => l.sourceKey).sort();
    assert.deepEqual(inSources, ['artifact:kv-cache-guide', 'note:note-1']);

    // Unlinked mentions of "Attention Mechanism": found in page:synthetic-bench!
    assert.equal(attn.unlinkedMentions.length, 1);
    assert.equal(attn.unlinkedMentions[0].sourceKey, 'page:synthetic-bench');
    assert.equal(attn.unlinkedMentions[0].linkKind, 'unlinked_mention');

    // Unlinked mention of "Synthetic Benchmark Suite" from artifact:attention-notes
    const bench = await index.nodeBacklinks('page:synthetic-bench', { hops: 1, includePrivate: true });
    assert.ok(bench.unlinkedMentions.some(m => m.sourceKey === 'artifact:attention-notes'));

    // Global graph filtering: orphan toggle
    const withOrphans = await index.graph({ includeOrphans: true, includePrivate: true });
    const withoutOrphans = await index.graph({ includeOrphans: false, includePrivate: true });
    assert.ok(withOrphans.nodes.some(n => n.id === 'artifact:orphan-doc'));
    assert.ok(!withoutOrphans.nodes.some(n => n.id === 'artifact:orphan-doc'));

    // Local 1-hop vs 2-hop neighborhood around `note:note-1`
    const hop1 = await index.graph({ center: 'note:note-1', hops: 1, includePrivate: true });
    const hop2 = await index.graph({ center: 'note:note-1', hops: 2, includePrivate: true });
    const hop1Ids = new Set(hop1.nodes.map(n => n.id));
    const hop2Ids = new Set(hop2.nodes.map(n => n.id));
    assert.ok(hop1Ids.has('note:note-1') && hop1Ids.has('artifact:attention-notes'));
    assert.ok(!hop1Ids.has('source:vaswani-2017'), '1-hop does not include 2-hop neighbor');
    assert.ok(hop2Ids.has('source:vaswani-2017') && hop2Ids.has('artifact:kv-cache-guide'), '2-hop reaches neighbors of attention-notes');

    // Type filter
    const wikiOnly = await index.graph({ types: ['wiki'], includePrivate: true });
    assert.deepEqual(wikiOnly.nodes.map(n => n.id), ['artifact:attention-notes']);

    // Fuzzy suggestions
    const suggestions = await index.suggest('kv cache', { includePrivate: true });
    assert.equal(suggestions[0]?.key, 'artifact:kv-cache-guide');
    assert.equal(suggestions[0]?.insertText, '[[kv-cache-guide|KV Cache Guide]]');
  } finally {
    db.close();
  }
});

/* ───────────── 3. HTTP API & strict observer privacy masking tests ───────────── */

test('Knowledge Graph & Wikilinks API routes are declared in OBSERVER_GET_ROUTES and strictly mask private/career items for observers', async () => {
  assert.equal(OBSERVER_GET_ROUTES['/api/graph/knowledge'], 'filtered');
  assert.equal(OBSERVER_GET_ROUTES['/api/wikilinks/node'], 'filtered');
  assert.equal(OBSERVER_GET_ROUTES['/api/wikilinks/suggest'], 'filtered');

  const home = mkdtempSync(join(tmpdir(), 'kg-observer-'));
  const store = new BoardStore(':memory:');
  const service = new BoardService(
    { home, dataDir: home, port: 47898, demo: false, config: { sessionRoots: [], personal: { agentsEnabled: false } } } as never,
    store,
  );
  service.inputDelivery.stop();
  service.workDelivery.stop();
  service.native.reference = async () => null;

  try {
    const PRIVATE_PROJ = 'Secret Atlas Negotiation';
    const OWN_WORD = 'Zirconium';
    const PRIVATE_DOC = "Quillon zephyr Dossier";
    const PUBLIC_DOC_A = 'Transformer Attention Primer';
    const PUBLIC_DOC_B = 'KV Cache Mechanics';

    service.privateWords.write({ words: [OWN_WORD], phrases: [], allow: [] });
    const privProj = store.workProjects.create(PRIVATE_PROJ, 'Private goal');
    store.workProjects.edit(privProj.id, { private: true }, privProj.revision);
    store.workProjects.create(`${OWN_WORD} Workspace`, 'Custom private word project');
    store.workProjects.create('Open Learning Lab', 'Public project');

    const actor = { provider: 'claude' as const, sessionId: 'aaaaaaaa-1111-4111-8111-111111111111' };
    service.nativeDocuments.handle(
      {
        action: 'publish',
        id: 'pub-attention',
        title: PUBLIC_DOC_A,
        project: 'learning',
        document: {
          schema: 'master-board.document/1',
          lang: 'en',
          blocks: [
            {
              type: 'text',
              id: 'b1',
              markdown: 'Links to [[pub-kv-cache|KV Cache]], [[Future Unwritten Topic]], and mentions [[priv-dossier]].',
            },
          ],
        },
      },
      actor,
    );
    service.nativeDocuments.handle(
      {
        action: 'publish',
        id: 'pub-kv-cache',
        title: PUBLIC_DOC_B,
        project: 'learning',
        document: {
          schema: 'master-board.document/1',
          lang: 'en',
          blocks: [{ type: 'text', id: 'b1', markdown: 'Builds on Transformer Attention Primer.' }],
        },
      },
      actor,
    );
    service.nativeDocuments.handle(
      {
        action: 'publish',
        id: 'priv-dossier',
        title: PRIVATE_DOC,
        project: 'career',
        document: {
          schema: 'master-board.document/1',
          lang: 'en',
          blocks: [{ type: 'text', id: 'b1', markdown: `Private link to [[pub-attention]] and ${OWN_WORD}.` }],
        },
      },
      actor,
    );

    const app = createApi(service);
    const secrets = [PRIVATE_PROJ, OWN_WORD, PRIVATE_DOC, 'priv-dossier'];

    // Owner with private=1 sees everything
    const ownerRes = await app.request('/api/graph/knowledge?private=1', { headers: { host: '127.0.0.1' } });
    assert.equal(ownerRes.status, 200);
    const ownerGraph = (await ownerRes.json()) as { nodes: { id: string; title: string }[]; edges: { source: string; target: string }[] };
    assert.ok(ownerGraph.nodes.some(n => n.id === 'artifact:pub-attention'));
    assert.ok(ownerGraph.nodes.some(n => n.id === 'artifact:priv-dossier'));

    // Observer (?observer=1 AND cookie mb_observer=1) even if passing ?private=1 NEVER sees private/zephyr items!
    const observerForms: [string, Record<string, string>][] = [
      ['&observer=1', {}],
      ['', { cookie: 'mb_observer=1' }],
    ];
    for (const [qs, hdrs] of observerForms) {
      const graphRes = await app.request(`/api/graph/knowledge?private=1${qs}`, {
        headers: { host: '127.0.0.1', ...hdrs },
      });
      assert.equal(graphRes.status, 200);
      const graphText = await graphRes.text();
      assert.ok(graphText.includes(PUBLIC_DOC_A) && graphText.includes(PUBLIC_DOC_B));
      for (const secret of secrets) {
        assert.ok(!graphText.includes(secret), `graph leaked "${secret}" (${qs || 'cookie'})`);
      }

      const nodeRes = await app.request(`/api/wikilinks/node?key=${encodeURIComponent('artifact:pub-attention')}&private=1${qs}`, {
        headers: { host: '127.0.0.1', ...hdrs },
      });
      assert.equal(nodeRes.status, 200);
      const nodeText = await nodeRes.text();
      for (const secret of secrets) {
        assert.ok(!nodeText.includes(secret), `node backlinks leaked "${secret}" (${qs || 'cookie'})`);
      }

      const suggestRes = await app.request(`/api/wikilinks/suggest?q=${encodeURIComponent(PRIVATE_DOC)}&private=1${qs}`, {
        headers: { host: '127.0.0.1', ...hdrs },
      });
      assert.equal(suggestRes.status, 200);
      const suggestText = await suggestRes.text();
      for (const secret of secrets) {
        assert.ok(!suggestText.includes(secret), `suggest leaked "${secret}" (${qs || 'cookie'})`);
      }

      // Observer cannot POST /api/wikilinks/reindex
      const reindexObs = await app.request(`/api/wikilinks/reindex${qs ? '?observer=1' : ''}`, {
        method: 'POST',
        body: '{}',
        headers: {
          host: '127.0.0.1',
          origin: 'http://127.0.0.1:47898',
          'x-master-board-action': 'local',
          'content-type': 'application/json',
          ...hdrs,
        },
      });
      assert.equal(reindexObs.status, 403);
    }

    // Owner CAN POST /api/wikilinks/reindex
    const reindexOwner = await app.request('/api/wikilinks/reindex', {
      method: 'POST',
      body: '{}',
      headers: {
        host: '127.0.0.1',
        origin: 'http://127.0.0.1:47898',
        'x-master-board-action': 'local',
        'content-type': 'application/json',
      },
    });
    assert.equal(reindexOwner.status, 200);
    const reindexBody = (await reindexOwner.json()) as { nodes: number; totalLinks: number };
    assert.ok(reindexBody.nodes >= 3 && reindexBody.totalLinks >= 2);
  } finally {
    service.github?.stop?.();
    service.channel?.stop?.();
    rmSync(home, { recursive: true, force: true });
  }
});

/* ───────────── 4. Client wikilink reference resolver tests ───────────── */

test('client resolveWikilink & localWikilinkSuggestions resolve public pages/tickets and skip private entries', () => {
  setReferencePages([
    {
      key: 'artifact:rag-basics',
      store: 'artifact',
      id: 'rag-basics',
      title: 'RAG Basics',
      url: '/bibliotheque/rag-basics?read=1',
      private: false,
      space: 'work',
    } as never,
    {
      key: 'page:secret-plan',
      store: 'page',
      id: 'secret-plan',
      title: 'Private Plan',
      url: '/artifacts/secret-plan',
      private: true,
      space: 'private',
    } as never,
  ]);
  setReferenceTickets([
    {
      id: 'gh-99',
      number: 99,
      repository: 'acme/board',
      title: 'Ship Knowledge Graph',
      source: 'github',
      issueState: 'open',
      private: false,
    } as never,
  ]);

  assert.equal(resolveWikilink('rag-basics')?.href, '/bibliotheque/rag-basics?read=1');
  assert.equal(resolveWikilink('RAG Basics')?.href, '/bibliotheque/rag-basics?read=1');
  assert.equal(resolveWikilink('#99')?.href, '/work/item/gh-99');
  assert.equal(resolveWikilink('source:paper-1')?.href, '/sources/paper-1');
  assert.equal(resolveWikilink('secret-plan'), null, 'private page never resolves in client reference cache');
  assert.equal(resolveWikilink('Nonexistent Topic'), null, 'unknown target returns null for broken/create-new styling');

  const sugg = localWikilinkSuggestions('rag');
  assert.equal(sugg.length, 1);
  assert.equal(sugg[0].insertText, '[[rag-basics|RAG Basics]]');
});
