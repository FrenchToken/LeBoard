import { strict as assert } from 'node:assert';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { KnowledgeIndex, chunkTextIntoPassages } from '../server/knowledge-index';
import { KnowledgeRecall } from '../server/knowledge-recall';
import type { LibraryTreeView } from '../shared/library';
import { emptyPrivateWords, setPrivateWords } from '../shared/private-text';

function makeFixture() {
  const dir = mkdtempSync(join(tmpdir(), 'mb-knowledge-os-'));
  const learningRoot = join(dir, 'learning');
  const wikiRoot = join(learningRoot, 'knowledge', 'wiki');
  const sourcesRoot = join(learningRoot, 'knowledge', 'sources');
  const coachDir = join(learningRoot, 'coach');
  const sessionsDir = join(learningRoot, 'sessions');
  const memoryRoot = join(dir, 'memory');
  const notesDir = join(memoryRoot, 'notes');
  const agoraDir = join(memoryRoot, 'agora');

  for (const d of [wikiRoot, sourcesRoot, coachDir, sessionsDir, notesDir, agoraDir]) {
    mkdirSync(d, { recursive: true });
  }

  // Wiki entry (met by Owner)
  writeFileSync(
    join(wikiRoot, 'kv-cache.md'),
    `---
id: kv-cache
title: KV Cache & Attention Memory Budget
topics: [kv-cache, training-memory]
met: read and practiced on 2026-11-19
summary: How key/value tensors scale with sequence length, batch size, and layer count.
---

# L'idée

Le KV cache stocke les projections K et V de chaque token précédent pour éviter de recalculer l'attention O(n^2) à chaque génération.

## Capacité mémoire

Pour un modèle de 32 couches en bf16, la mémoire croît linéairement avec la longueur de contexte. Voir aussi [[paged-attention]].
`,
  );

  // Wiki entry NOT yet met by Owner
  writeFileSync(
    join(wikiRoot, 'paged-attention.md'),
    `---
id: paged-attention
title: PagedAttention Block Tables
topics: [paged-attention]
met: not recorded
summary: Virtual memory paging for non-contiguous KV blocks in vLLM serving.
---

# L'idée

PagedAttention découpe le stockage d'inférence en blocs physiques non contigus indexés par une table de pages virtuelle, réduisant la fragmentation interne sous 4 %.
`,
  );

  // Source with verbatim passages + claims + contradiction remark
  const srcA = join(sourcesRoot, '2026-11-01-vllm-paper');
  const srcB = join(sourcesRoot, '2026-11-15-ring-attention-note');
  mkdirSync(srcA, { recursive: true });
  mkdirSync(srcB, { recursive: true });
  writeFileSync(
    join(srcA, 'meta.json'),
    JSON.stringify({ title: 'Efficient Memory Management with PagedAttention', author: 'Kwon et al.', date: '2023-09-12' }),
  );
  writeFileSync(
    join(srcA, 'current.md'),
    `# Introduction\n\nServing throughput is bottlenecked by fragmented reservation slots.\n\n## Exact Measurement\n\nBenchmark on A100 showed 2.2x to 4x higher throughput with near-zero fragmentation (under 3.7% wasted memory).`,
  );
  writeFileSync(
    join(srcA, 'claims.json'),
    JSON.stringify([
      {
        claimId: 'c1',
        quote: 'PagedAttention reduces internal KV memory waste below 4 percent and increases serving throughput by 2-4x.',
        speaker: 'Kwon et al.',
        statedAt: '2023-09-12',
        kind: 'observed',
        concepts: ['paged-attention', 'kv-cache'],
        keywords: ['throughput', 'fragmentation'],
      },
    ]),
  );
  writeFileSync(
    join(srcA, 'remarks.json'),
    JSON.stringify([
      {
        noteId: 'r1',
        kind: 'disagreement',
        text: 'Long-context prefill bottleneck differs from decode block fragmentation.',
        sourceIds: ['2026-11-15-ring-attention-note'],
      },
    ]),
  );
  writeFileSync(
    join(srcB, 'meta.json'),
    JSON.stringify({ title: 'Prefill vs Decode Bottlenecks', author: 'ML Systems Note', date: '2026-11-15' }),
  );
  writeFileSync(join(srcB, 'current.md'), '# Prefill\n\nCompute-bound prefill dominates latency at 128k context.');

  // Memory notes: one current, one superseded, one private zephyr note
  writeFileSync(
    join(notesDir, '2026-10-01-old-budget-rule.md'),
    `---
title: Old serving memory heuristic
status: superseded
superseded_by: 2026-11-20-new-budget-rule
---

Reserve fixed contiguous slabs for every request on kv-cache.
`,
  );
  writeFileSync(
    join(notesDir, '2026-11-20-new-budget-rule.md'),
    `---
title: Updated dynamic block reservation rule
---

Use dynamic block allocation for kv-cache serving instead of static slabs.
`,
  );
  writeFileSync(
    join(notesDir, "2026-11-22-zephyr-salary-private.md"),
    "---\ntitle: OpenAI zephyr zephyr negotiation on kv-cache\n---\n\nzephyr salary compensation discussion and kv-cache zephyr prep.\n",
  );

  // Active goal today
  writeFileSync(
    join(coachDir, 'today.json'),
    JSON.stringify({
      date: '2026-11-30',
      items: [{ id: 'g1', title: 'Master KV cache & serving capacity math', status: 'open', concepts: ['kv-cache'] }],
    }),
  );

  const tree: LibraryTreeView = {
    revision: 'rev-1',
    aliases: { 'kv': 'kv-cache' },
    diagnostics: [],
    tree: {
      schema: 'board.library-tree/1',
      axes: [{ id: 'ml-systems', label: { fr: 'Systèmes ML', en: 'ML Systems' }, competences: ['post-training:transformer'] }],
      topics: [
        {
          id: 'kv-cache',
          kind: 'topic',
          title: 'KV Cache',
          axis: 'ml-systems',
          parent: null,
          homeArtifactId: null,
          homeKind: 'savoir',
          aliases: ['kv'],
          questionIds: [],
          prerequisites: ['training-memory'],
          learning: { since: '2026-10-01', goals: ['Compute KV cache bytes per token'], prerequisites: [] },
        },
        {
          id: 'paged-attention',
          kind: 'topic',
          title: 'PagedAttention',
          axis: 'ml-systems',
          parent: 'kv-cache',
          homeArtifactId: null,
          homeKind: 'savoir',
          aliases: [],
          questionIds: [],
          prerequisites: ['kv-cache'],
          learning: null,
        },
        {
          id: 'training-memory',
          kind: 'topic',
          title: 'Training Memory Budget',
          axis: 'ml-systems',
          parent: null,
          homeArtifactId: null,
          homeKind: 'savoir',
          aliases: [],
          questionIds: [],
          prerequisites: [],
          learning: null,
        },
      ],
    },
  };

  const db = new DatabaseSync(':memory:');
  const index = new KnowledgeIndex({
    db,
    learningRoot: () => learningRoot,
    wikiRoot: () => wikiRoot,
    memoryRoot: () => memoryRoot,
    libraryTree: () => tree,
  });
  const recall = new KnowledgeRecall(index);

  return { dir, db, index, recall, wikiRoot };
}

test('chunkTextIntoPassages keeps heading breadcrumbs and verbatim passages', () => {
  const chunks = chunkTextIntoPassages('# Overview\n\nAlpha paragraph.\n\n## Exact Metric\n\nThroughput reached 3.7x on A100.', 'doc');
  assert.equal(chunks.length, 2);
  assert.equal(chunks[0].heading, 'Overview');
  assert.equal(chunks[1].heading, 'Exact Metric');
  assert.ok(chunks[1].text.includes('3.7x on A100'));
});

test('hybrid recall returns compiled wiki, verbatim source passages, two-layer flags, and multi-hop PPR hits', () => {
  const fx = makeFixture();
  try {
    const stats = fx.index.sync(true);
    assert.ok(stats.indexedItems >= 8);
    assert.ok(stats.indexedPassages >= 5);
    assert.ok(stats.graphEdges >= 6);

    // Query with French accent folding + exact numeric measurement in source passage
    const res = fx.recall.recall({ query: 'mémoire fragmentation 3.7% kv cache', limit: 10 });
    assert.ok(res.hits.length >= 3);

    const wikiKv = res.hits.find(h => h.id === 'wiki:kv-cache');
    assert.ok(wikiKv, 'should recall kv-cache wiki entry');
    assert.equal(wikiKv.seenByOwner, true, 'met wiki entry should be marked seenByOwner');

    const wikiPaged = res.hits.find(h => h.id === 'wiki:paged-attention');
    assert.ok(wikiPaged, 'should recall paged-attention wiki entry');
    assert.equal(wikiPaged.seenByOwner, false, 'not-recorded wiki entry must stay seenByOwner=false (two-layer rule)');

    const vllmSrc = res.hits.find(h => h.id === 'source:2026-11-01-vllm-paper');
    assert.ok(vllmSrc, 'should recall raw source');
    assert.ok(vllmSrc.passages.some(p => p.text.includes('3.7%')), 'must preserve verbatim passage quote');

    // Contradiction alert emitted from source remark
    assert.ok(res.alerts.some(a => a.kind === 'contradiction'), 'should surface contradiction alert');

    // Active goal surfaced
    assert.ok(res.activeGoals.some(g => g.concepts.includes('kv-cache')), 'should surface today active goal');
    assert.ok(wikiKv.goalBoost > 0, 'active goal should boost aligned kv-cache hit');
  } finally {
    rmSync(fx.dir, { recursive: true, force: true });
  }
});

test('HippoRAG-2 PPR discovers multi-hop graph neighbors without direct lexical overlap', () => {
  const fx = makeFixture();
  try {
    fx.index.sync(true);
    // Query only mentions "fragmentation" (present in paged-attention & vllm source, NOT in training-memory)
    // Graph path: paged-attention -> prerequisite-of -> kv-cache -> prerequisite-of -> training-memory
    const res = fx.recall.recall({ query: 'fragmentation non contigus', limit: 15 });
    const kvHit = res.hits.find(h => h.id === 'wiki:kv-cache' || h.id === 'concept:kv-cache');
    assert.ok(kvHit, 'PPR should traverse prerequisite/wikilink edge to kv-cache');
    assert.ok(kvHit.graphScore > 0, 'multi-hop hit must have positive PPR graphScore');
  } finally {
    rmSync(fx.dir, { recursive: true, force: true });
  }
});

test('bi-temporal validity demotes superseded notes and emits superseded alert', () => {
  const fx = makeFixture();
  try {
    fx.index.sync(true);
    const res = fx.recall.recall({ query: 'kv-cache reservation slabs', limit: 10 });
    const oldNote = res.hits.find(h => h.id === 'memory-note:2026-10-01-old-budget-rule');
    assert.ok(oldNote, 'superseded note should still be traceable');
    assert.equal(oldNote.temporal.status, 'superseded');
    assert.ok(
      res.alerts.some(a => a.kind === 'superseded' && a.itemId === 'memory-note:2026-10-01-old-budget-rule'),
      'should emit superseded alert pointing to newer entry',
    );
  } finally {
    rmSync(fx.dir, { recursive: true, force: true });
  }
});

test('observer privacy mode filters out private career notes from recall and graph', () => {
  setPrivateWords({ ...emptyPrivateWords(), words: ["zephyr", 'salary'] });
  const fx = makeFixture();
  try {
    fx.index.sync(true);
    const ownerRes = fx.recall.recall({ query: "zephyr salary negotiation kv-cache", includePrivate: true });
    assert.ok(ownerRes.hits.some(h => h.id === "memory-note:2026-11-22-zephyr-salary-private"));

    const observerRes = fx.recall.recall({ query: "zephyr salary negotiation kv-cache", includePrivate: false });
    assert.equal(observerRes.hits.some(h => h.private), false, 'observer must never see private hits');
    assert.equal(
      observerRes.hits.some(h => h.id === "memory-note:2026-11-22-zephyr-salary-private"),
      false,
    );

    const graph = fx.recall.graph('concept:kv-cache', 40, false);
    assert.equal(
      graph.nodes.some(n => n.id === "memory-note:2026-11-22-zephyr-salary-private"),
      false,
    );
  } finally {
    setPrivateWords(emptyPrivateWords());
    rmSync(fx.dir, { recursive: true, force: true });
  }
});

test('raw PDF/URL source and explainer Board artifact keep independent seenByOwner with linkedReading context', () => {
  const fx = makeFixture();
  try {
    const rawSourceDir = join(fx.dir, 'learning', 'knowledge', 'sources', '2026-11-28-flash-decoding-pdf');
    mkdirSync(rawSourceDir, { recursive: true });
    writeFileSync(
      join(rawSourceDir, 'meta.json'),
      JSON.stringify({
        title: 'Flash-Decoding for Long-Context Inference (PDF)',
        url: 'https://arxiv.org/abs/2311.00001',
        page_artifact: 'explainer-flash-decoding',
      }),
    );
    writeFileSync(
      join(rawSourceDir, 'current.md'),
      '# Flash-Decoding\n\nSplits KV sequence parallelization across SMs for long-context autoregressive decoding.',
    );

    fx.db.exec(`
      CREATE TABLE IF NOT EXISTS artifacts (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        summary TEXT,
        project TEXT,
        purpose TEXT,
        origin TEXT,
        registered_at TEXT,
        updated_at TEXT,
        replaced_by TEXT,
        manifest_json TEXT
      );
      CREATE TABLE IF NOT EXISTS artifact_deletions (id TEXT PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS native_document_sections (
        artifact_id TEXT NOT NULL,
        position INTEGER NOT NULL,
        heading TEXT,
        body TEXT
      );
      CREATE TABLE IF NOT EXISTS catalogue_opens (key TEXT PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS page_notes (page_id TEXT NOT NULL, author_kind TEXT NOT NULL, text TEXT);
    `);

    fx.db
      .prepare(
        `INSERT INTO artifacts (id, title, summary, project, purpose, origin, registered_at, updated_at, manifest_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        'explainer-flash-decoding',
        'Explication : Flash-Decoding pour longs contextes',
        'Guide clair sur la parallélisation KV-cache pendant le décodage.',
        'learning',
        'explainer',
        'external',
        '2026-11-28T10:00:00Z',
        '2026-11-28T10:00:00Z',
        JSON.stringify({
          origin: { kind: 'external', url: 'https://arxiv.org/abs/2311.00001' },
          teaches: ['kv-cache'],
        }),
      );
    fx.db
      .prepare('INSERT INTO native_document_sections (artifact_id, position, heading, body) VALUES (?, ?, ?, ?)')
      .run(
        'explainer-flash-decoding',
        0,
        'Pourquoi le décodage sature la bande passante',
        'Flash-Decoding parallélise le chargement du KV-cache sur les SMs pendant la génération token par token.',
      );

    // Owner reads ONLY the agent explainer artifact — NOT the raw PDF!
    fx.db.prepare('INSERT INTO catalogue_opens (key) VALUES (?)').run('artifact:explainer-flash-decoding');

    fx.index.sync(true);

    const fullRes = fx.recall.recall({ query: 'Flash-Decoding KV parallelization decoding', limit: 10 });
    const docHit = fullRes.hits.find(h => h.id === 'document:explainer-flash-decoding');
    const srcHit = fullRes.hits.find(h => h.id === 'source:2026-11-28-flash-decoding-pdf');
    assert.ok(docHit, 'explainer artifact must be recalled');
    assert.ok(srcHit, 'raw PDF source must be recalled');
    assert.equal(docHit.seenByOwner, true, 'explainer artifact opened by Owner must be seenByOwner=true');
    assert.equal(srcHit.seenByOwner, false, 'raw PDF source must stay seenByOwner=false when only its explainer was read');

    assert.ok(
      docHit.linkedReading?.some(
        lr => lr.id === 'source:2026-11-28-flash-decoding-pdf' && lr.relation === 'explains' && lr.seenByOwner === false,
      ),
      'explainer artifact should expose linkedReading pointing to the unread raw PDF',
    );
    assert.ok(
      srcHit.linkedReading?.some(
        lr => lr.id === 'document:explainer-flash-decoding' && lr.relation === 'explained-by' && lr.seenByOwner === true,
      ),
      'raw PDF should expose linkedReading showing Owner read its explainer artifact',
    );

    const seenRes = fx.recall.recall({ query: 'Flash-Decoding KV parallelization decoding', limit: 10, seenOnly: true });
    assert.ok(seenRes.hits.some(h => h.id === 'document:explainer-flash-decoding'), 'seenOnly includes read artifact');
    assert.equal(
      seenRes.hits.some(h => h.id === 'source:2026-11-28-flash-decoding-pdf'),
      false,
      'seenOnly excludes unread raw PDF',
    );
  } finally {
    rmSync(fx.dir, { recursive: true, force: true });
  }
});
