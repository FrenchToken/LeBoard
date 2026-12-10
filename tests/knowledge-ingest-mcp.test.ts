import { strict as assert } from 'node:assert';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { KnowledgeIndex } from '../server/knowledge-index';
import { KnowledgeRecall } from '../server/knowledge-recall';
import { FsrsStore } from '../server/fsrs';
import { ErrorBookStore } from '../server/error-book';
import { AdaptiveQuestioning } from '../server/adaptive-questioning';
import { KnowledgeIngest, htmlToReadableText } from '../server/knowledge-ingest';
import { KnowledgeHealth } from '../server/knowledge-health';
import { boardTools, boardToolSchema } from '../scripts/board-tools.mjs';
// @ts-expect-error ESM helper without .d.mts
import { toolRoute } from '../scripts/tool-routes.mjs';
import { INPUT_TOOL_NAMES } from '../scripts/install-input-tools.mjs';
import { repairToolBody } from '../server/tool-input';
import type { LibraryTreeView } from '../shared/library';
import { emptyPrivateWords, setPrivateWords } from '../shared/private-text';

function makeEnv() {
  const dir = mkdtempSync(join(tmpdir(), 'mb-ingest-mcp-'));
  const learningRoot = join(dir, 'learning');
  const wikiRoot = join(learningRoot, 'knowledge', 'wiki');
  const sourcesRoot = join(learningRoot, 'knowledge', 'sources');
  const coachDir = join(learningRoot, 'coach');
  const memoryRoot = join(dir, 'memory');
  const notesDir = join(memoryRoot, 'notes');

  for (const d of [wikiRoot, sourcesRoot, coachDir, notesDir]) {
    mkdirSync(d, { recursive: true });
  }

  writeFileSync(
    join(wikiRoot, 'kv-cache.md'),
    `---
id: kv-cache
title: KV Cache & Attention Memory Budget
topics: [kv-cache]
summary: Linear memory scaling of K and V projections across sequence length and layers.
---

# L'idée

Le KV cache stocke K et V par couche. Voir aussi [[missing-broken-target]].
`,
  );
  writeFileSync(join(wikiRoot, 'log.md'), '# Wiki Log\n');

  writeFileSync(
    join(coachDir, 'goals.md'),
    "# Active Goals\n\n- Master kv-cache and flash-attention before inference zephyr\n",
  );

  // One uncompiled raw source (no claims)
  const rawSrc = join(sourcesRoot, '2026-11-20-paged-attention');
  mkdirSync(rawSrc, { recursive: true });
  writeFileSync(
    join(rawSrc, 'meta.json'),
    JSON.stringify({ id: '2026-11-20-paged-attention', title: 'vLLM PagedAttention Paper' }),
  );
  writeFileSync(
    join(rawSrc, 'source.md'),
    `PagedAttention manages KV cache blocks like virtual memory.\n`,
  );

  const tree: LibraryTreeView = {
    revision: 'rev1',
    aliases: {},
    diagnostics: [],
    tree: {
      schema: 'board.library-tree/1',
      builtAt: '2026-11-25T10:00:00Z',
      axes: [{ id: 'systems', label: { fr: 'Systèmes', en: 'Systems' }, competences: [] }],
      topics: [
        { id: 'kv-cache', title: 'KV Cache', kind: 'topic', axis: 'systems', parent: null, homeArtifactId: null, homeKind: null, aliases: ['kv-cache', 'key value cache'], learning: null },
        { id: 'flash-attention', title: 'FlashAttention', kind: 'topic', axis: 'systems', parent: null, homeArtifactId: null, homeKind: null, aliases: ['flash attention'], learning: null },
        { id: 'paged-attention', title: 'PagedAttention', kind: 'topic', axis: 'systems', parent: null, homeArtifactId: null, homeKind: null, aliases: ['vllm'], learning: null },
      ],
    },
  };

  const db = new DatabaseSync(':memory:');
  const now = () => Date.parse('2026-11-30T14:00:00Z');
  const index = new KnowledgeIndex({
    db,
    learningRoot: () => learningRoot,
    wikiRoot: () => wikiRoot,
    memoryRoot: () => memoryRoot,
    libraryTree: () => tree,
    now,
  });
  index.sync(true);

  const recall = new KnowledgeRecall(index, now);
  const fsrs = new FsrsStore({ db, libraryTree: () => tree, now });
  const errorBook = new ErrorBookStore(db, now);
  const adaptive = new AdaptiveQuestioning({
    degrees: ids =>
      ids.map(id => ({
        id,
        title: id,
        degree: 2 as const,
        degreeName: 'Practiced',
        name: id,
        known: true,
        decidedBy: 'board-answer' as const,
        evidence: null,
        earlier: false,
        ownerClaim: null,
        prerequisites: [],
      })),
    fsrs,
    errorBook,
    activeGoals: () => index.activeGoals(),
    matchConcepts: q => index.matchConcepts(q),
    now,
  });

  const mockFetch = (async (input: string | URL | Request) => {
    const u = String(input);
    if (u.includes('flash-attention')) {
      return new Response(
        `<html><head><title>FlashAttention-3 Deep Dive</title><style>.x{}</style></head>
        <body><nav>Home</nav><main><h1>FlashAttention-3</h1><h2>SRAM Tiling</h2>
        <p>FlashAttention avoids materializing the N x N attention matrix in HBM by tiling Q, K, V blocks inside on-chip SRAM.</p>
        <script>alert(1)</script></main></body></html>`,
        { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } },
      );
    }
    return new Response('Not found', { status: 404, statusText: 'Not Found' });
  }) as typeof fetch;

  const ingest = new KnowledgeIngest({ index, recall, fsrs, errorBook, fetchFn: mockFetch, now });
  const health = new KnowledgeHealth({ index, fsrs, errorBook, now });

  return {
    dir,
    learningRoot,
    wikiRoot,
    memoryRoot,
    db,
    index,
    recall,
    fsrs,
    errorBook,
    adaptive,
    ingest,
    health,
    cleanup: () => {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

test('htmlToReadableText strips scripts/styles/nav and preserves heading structure', () => {
  const res = htmlToReadableText(
    '<html><head><title>Test &amp; Co</title><style>body{}</style></head><body><nav>Skip</nav><h1>Main</h1><p>Alpha &lt;beta&gt;</p><script>bad()</script></body></html>',
  );
  assert.equal(res.title, 'Test & Co');
  assert.match(res.text, /# Main/);
  assert.match(res.text, /Alpha <beta>/);
  assert.doesNotMatch(res.text, /Skip|bad\(\)/);
});

test('URL ingest fetches, indexes immediately, matches concepts & goals, and is immediately recallable', async () => {
  const env = makeEnv();
  try {
    const res = await env.ingest.ingest({
      kind: 'url',
      url: 'https://example.org/flash-attention-3',
      sourceAgent: 'claude',
    });
    assert.equal(res.title, 'FlashAttention-3 Deep Dive');
    assert.ok(res.passagesIndexed >= 1);
    assert.ok(res.matchedConcepts.includes('flash-attention'));
    assert.ok(res.goalRelevance.length >= 1, 'should align with active goal mentioning flash-attention');

    const hit = env.recall.recall({ query: 'SRAM tiling HBM FlashAttention-3', limit: 5 });
    assert.ok(hit.hits.some(h => h.id === res.id), 'newly ingested URL should be recalled immediately');
  } finally {
    env.cleanup();
  }
});

test('file ingest triggers A-MEM update-vu-dans neighbor evolution on existing wiki entry', async () => {
  const env = makeEnv();
  try {
    const notePath = join(env.dir, 'gqa-kv-notes.md');
    writeFileSync(
      notePath,
      '# Grouped-Query Attention & KV Cache\n\nSharing key and value heads in GQA reduces KV cache memory footprint by 4x-8x during autoregressive decoding.\n',
    );
    const res = await env.ingest.ingest({
      kind: 'file',
      filePath: notePath,
      sourceAgent: 'gemini',
    });
    assert.equal(res.title, 'Grouped-Query Attention & KV Cache');
    assert.ok(res.matchedConcepts.includes('kv-cache'));
    assert.ok(
      res.neighborSuggestions.some(n => n.id === 'wiki:kv-cache' && n.relation === 'update-vu-dans'),
      'should suggest updating Vu dans on existing wiki:kv-cache entry',
    );
  } finally {
    env.cleanup();
  }
});

test('conversation ingest atomically logs Error Book + FSRS reviews and persists memory note', async () => {
  const env = makeEnv();
  try {
    const res = await env.ingest.ingest({
      kind: 'conversation',
      title: 'Inference Memory Debugging Session',
      decisions: ['Use GQA + FP8 KV cache for long context serving'],
      learnings: ['KV cache grows linearly with sequence length and batch size, not quadratically'],
      concepts: ['kv-cache'],
      persistTo: 'memory-note',
      sourceAgent: 'codex',
      errorPatterns: [
        {
          conceptId: 'kv-cache',
          pattern: 'Confusing attention FLOPs with KV cache memory',
          misconception: 'Assumed KV cache grows quadratically O(n^2) with sequence length',
          correctMechanism: 'Attention matrix is O(n^2) in FLOPs, whereas KV cache stores 2 * L * d_kv per token = O(n) memory',
        },
      ],
      fsrsReviews: [{ conceptId: 'kv-cache', rating: 2, note: 'Needed hint on O(n) vs O(n^2)' }],
    });

    assert.ok(res.persistedFile && existsSync(res.persistedFile), 'should write memory note to ~/memory/notes');
    assert.equal(res.loggedErrors.length, 1);
    assert.equal(res.loggedReviews.length, 1);
    assert.equal(res.loggedReviews[0].conceptId, 'kv-cache');

    // Adaptive questioning should immediately reflect the logged misconception!
    const profile = env.adaptive.profile({ concepts: ['kv-cache'] });
    assert.equal(profile.briefs[0].recommendedMode, 'targeted-misconception-probe');
    assert.equal(profile.briefs[0].activeErrors.length, 1);
  } finally {
    env.cleanup();
  }
});

test('bi-temporal contradiction detection & explicit superseding persist across full re-sync', async () => {
  const env = makeEnv();
  try {
    const oldNote = await env.ingest.ingest({
      kind: 'text',
      title: 'Old KV Cache Sizing Rule',
      content: 'Always keep KV cache in fp32 for numerical stability in kv-cache serving.',
      concepts: ['kv-cache'],
    });
    const newNote = await env.ingest.ingest({
      kind: 'text',
      title: 'Correction: FP8 & BF16 KV Cache',
      content: 'Actually, contrary to keeping KV cache in fp32, bf16 and fp8 KV cache are standard and cut memory by 2x-4x.',
      concepts: ['kv-cache'],
      supersedesId: oldNote.id,
    });
    assert.equal(newNote.supersededTarget, oldNote.id);
    assert.ok(newNote.contradictionAlerts.length >= 1, 'should detect contradiction cues against overlapping note/wiki');

    // Full re-sync must preserve ingested items, superseded status, demotion & alert
    env.index.sync(true);
    const defaultRecall = env.recall.recall({ query: 'fp32 bf16 KV cache', includeSuperseded: false });
    const oldHit = defaultRecall.hits.find(h => h.id === oldNote.id);
    const newHit = defaultRecall.hits.find(h => h.id === newNote.id);
    assert.ok(newHit, 'newer superseding note should be returned');
    assert.ok(oldHit && oldHit.temporal.status === 'superseded' && oldHit.temporal.supersededBy === newNote.id);
    assert.ok(newHit.score > oldHit.score, 'superseding note should outrank demoted superseded note');
    assert.ok(defaultRecall.alerts.some(a => a.kind === 'superseded' && a.itemId === oldNote.id));
  } finally {
    env.cleanup();
  }
});

test('wiki-synthesis persists proposal and appends to wiki/log.md without mutating Tutor wiki entries', async () => {
  const env = makeEnv();
  try {
    const origWiki = readFileSync(join(env.wikiRoot, 'kv-cache.md'), 'utf8');
    const res = await env.ingest.ingest({
      kind: 'wiki-synthesis',
      title: 'PagedAttention Synthesis',
      content: '## L’idée\n\nPagedAttention découpe le KV cache en blocs non-contigus.',
      concepts: ['paged-attention', 'kv-cache'],
      persistTo: 'wiki-proposal',
      sourceAgent: 'claude',
    });
    assert.ok(res.persistedFile && existsSync(res.persistedFile));
    assert.equal(readFileSync(join(env.wikiRoot, 'kv-cache.md'), 'utf8'), origWiki, 'Tutor wiki entry untouched');
    const log = readFileSync(join(env.wikiRoot, 'log.md'), 'utf8');
    assert.match(log, /PagedAttention Synthesis/);
  } finally {
    env.cleanup();
  }
});

test('KnowledgeHealth reports wiki coverage, broken wikilinks, uncompiled sources, FSRS/errors & privacy', async () => {
  const env = makeEnv();
  try {
    setPrivateWords({ ...emptyPrivateWords(), words: ['secretcorp'] });
    env.fsrs.recordReview({ conceptId: 'kv-cache', rating: 1, source: 'mock', note: 'Lapse' });
    env.errorBook.record({
      conceptId: 'kv-cache',
      pattern: "SecretCorp zephyr slip on KV cache",
      wrongMentalModel: 'Wrong model',
      correctMechanism: 'Right model',
    });

    const ownerReport = env.health.report({ includePrivate: true });
    assert.equal(ownerReport.wiki.treeTopicsTotal, 3);
    assert.equal(ownerReport.wiki.treeTopicsCovered, 1);
    assert.equal(ownerReport.wiki.coveragePercent, 33);
    assert.ok(ownerReport.wiki.brokenWikilinks.some(b => b.target === 'missing-broken-target'));
    assert.ok(ownerReport.wiki.uncompiledSources.length >= 1);
    assert.equal(ownerReport.learning.activeErrors, 1);
    assert.ok(ownerReport.recommendations.some(r => r.category === 'error-book' && r.priority === 'high'));

    // Observer mode hides private zephyr entries
    const observerReport = env.health.report({ includePrivate: false });
    assert.equal(observerReport.learning.activeErrors, 0);
  } finally {
    setPrivateWords(emptyPrivateWords());
    env.cleanup();
  }
});

test('All 4 universal Knowledge OS MCP tools are registered in boardTools, toolRoute, INPUT_TOOL_NAMES & repairToolBody', () => {
  const tools = boardTools({ managed: true });
  const names = new Set(tools.map((t: { name: string }) => t.name));
  for (const name of ['board_recall', 'board_ingest', 'board_learner_profile', 'board_knowledge_health']) {
    assert.ok(names.has(name), `${name} in boardTools`);
    assert.ok(boardToolSchema(name), `${name} schema in boardToolSchema`);
    assert.ok(INPUT_TOOL_NAMES.includes(name), `${name} in INPUT_TOOL_NAMES`);
    const route = toolRoute(name, {});
    assert.ok(route && route.plain === true && route.confirmed === false, `${name} route configured cleanly`);
  }

  // Verify stale-client argument repair on board_recall & board_learner_profile
  const repairedRecall = repairToolBody('/input-api/knowledge/recall', {
    identity: { provider: 'claude' },
    input: { query: 'kv cache', limit: '5', seenOnly: 'true', includeProfile: 'false' },
  }) as { input: Record<string, unknown> };
  assert.equal(repairedRecall.input.limit, 5);
  assert.equal(repairedRecall.input.seenOnly, true);
  assert.equal(repairedRecall.input.includeProfile, false);

  const repairedReview = repairToolBody('/input-api/knowledge/learner-profile', {
    identity: { provider: 'codex' },
    input: { action: 'review', conceptId: 'kv-cache', rating: '3' },
  }) as { input: Record<string, unknown> };
  assert.equal(repairedReview.input.rating, 3);
});

test('board_ingest defaults seenByOwner=false for dropped files/URLs, links explainsSourceId cleanly, and supports setItemSeen', async () => {
  const env = makeEnv();
  try {
    const rawPaperPath = join(env.dir, 'speculative-decoding-paper.md');
    writeFileSync(
      rawPaperPath,
      '# Fast Inference from Transformers via Speculative Decoding\n\nA draft model proposes K tokens verified in parallel by the target model.',
    );
    const rawRes = await env.ingest.ingest({
      kind: 'file',
      filePath: rawPaperPath,
      sourceAgent: 'claude',
    });
    assert.equal(rawRes.seenByOwner, false, 'dropped raw file/PDF must default to seenByOwner=false');

    const urlRes = await env.ingest.ingest({
      kind: 'url',
      url: 'https://example.org/speculative-decoding',
      title: 'Speculative Decoding Blog',
      content: 'Speculative decoding accelerates autoregressive decoding without changing output distribution.',
      sourceAgent: 'codex',
    });
    assert.equal(urlRes.seenByOwner, false, 'dropped raw URL must default to seenByOwner=false');

    const expRes = await env.ingest.ingest({
      kind: 'wiki-synthesis',
      title: 'Explication simple du Speculative Decoding',
      content: 'Un petit modèle brouillon propose K tokens, le grand modèle les vérifie en une seule passe parallèle.',
      explainsSourceId: rawRes.id,
      sourceAgent: 'gemini',
    });
    assert.equal(expRes.seenByOwner, true, 'synthesis/explanation defaults to seenByOwner=true');

    const recalled = env.recall.recall({ query: 'Speculative Decoding draft model parallel', limit: 10 });
    const rawHit = recalled.hits.find(h => h.id === rawRes.id);
    const expHit = recalled.hits.find(h => h.id === expRes.id);
    assert.ok(rawHit && expHit, 'both raw source and explanation are indexed and recalled');
    assert.equal(rawHit.seenByOwner, false, 'raw file remains unread');
    assert.equal(expHit.seenByOwner, true, 'explanation is marked read');
    assert.ok(
      expHit.linkedReading?.some(lr => lr.id === rawRes.id && lr.relation === 'explains' && lr.seenByOwner === false),
      'explanation surfaces unread raw source in linkedReading',
    );
    assert.ok(
      rawHit.linkedReading?.some(lr => lr.id === expRes.id && lr.relation === 'explained-by' && lr.seenByOwner === true),
      'raw source surfaces read explanation in linkedReading',
    );

    const seenOnlyRes = env.recall.recall({ query: 'Speculative Decoding draft model', limit: 10, seenOnly: true });
    assert.ok(seenOnlyRes.hits.some(h => h.id === expRes.id));
    assert.equal(seenOnlyRes.hits.some(h => h.id === rawRes.id), false);
    assert.equal(seenOnlyRes.hits.some(h => h.id === urlRes.id), false);

    assert.equal(env.index.setItemSeen(rawRes.id, true), true);
    const afterRead = env.recall.recall({ query: 'Speculative Decoding draft model', limit: 10, seenOnly: true });
    assert.ok(afterRead.hits.some(h => h.id === rawRes.id), 'marking raw file read makes it visible in seenOnly recall');
  } finally {
    env.cleanup();
  }
});
