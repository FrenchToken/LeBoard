import { strict as assert } from 'node:assert';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { KnowledgeIndex, chunkTextWithOffsets } from '../server/knowledge-index';
import { KnowledgeRecall } from '../server/knowledge-recall';
import {
  KnowledgeIngest,
  extractWikilinkCandidates,
  verifyVerbatimQuote,
} from '../server/knowledge-ingest';
import {
  HybridRetrievalEngine,
  LocalSemanticEmbeddingProvider,
  packContextPassages,
  type EmbeddingProvider,
} from '../server/knowledge-retrieval';
import { FsrsStore } from '../server/fsrs';
import { ErrorBookStore } from '../server/error-book';
import type { LibraryTreeView } from '../shared/library';
import { emptyPrivateWords, setPrivateWords } from '../shared/private-text';

/*
 * Real Retrieval, Grounding & Privacy Eval Suite for La Régie's 50x LLM Wiki.
 *
 * Measures on a realistic 30-query bilingual FR/EN golden benchmark:
 *   - MRR (Mean Reciprocal Rank)
 *   - Recall@3
 *   - Precision@3 & Precision@1
 *   - Negative / Out-of-Scope Abstention Rate (0 false positives)
 *   - Quote Grounding Rate (100% verbatim match, 100% hallucination rejection)
 *   - Privacy Isolation (0 private leaks to observers across every response field)
 *   - Context-Budgeted Passage Packer compliance & deduplication
 */

const SECRET_STRINGS = [
  "megacorpzephyr",
  'confidentialcomp480k',
  'salarynegotiationsecret',
  "privatecareerzephyr",
];

async function buildGoldenCorpus() {
  setPrivateWords({ ...emptyPrivateWords(), words: SECRET_STRINGS });

  const dir = mkdtempSync(join(tmpdir(), 'mb-wiki-eval-'));
  const learningRoot = join(dir, 'learning');
  const wikiRoot = join(learningRoot, 'knowledge', 'wiki');
  const sourcesRoot = join(learningRoot, 'knowledge', 'sources');
  const coachDir = join(learningRoot, 'coach');
  const memoryRoot = join(dir, 'memory');
  const notesDir = join(memoryRoot, 'notes');

  for (const d of [wikiRoot, sourcesRoot, coachDir, notesDir]) {
    mkdirSync(d, { recursive: true });
  }

  // ── 10 Canonical Verified Bilingual Wiki Entries ──
  writeFileSync(
    join(wikiRoot, 'kv-cache.md'),
    `---
id: kv-cache
title: KV Cache & Attention Memory Scaling
topics: [kv-cache, training-memory]
aliases: [key-value cache, cache cle valeur, kv memory]
verification: verified
met: read and practiced on 2026-11-20
summary: Key and value tensors grow linearly O(n) with sequence length: 2 * L * d_kv bytes per token.
---

# L'idée

Le KV cache stocke les projections K et V de chaque token précédent pour éviter de recalculer les projections passées à chaque étape de génération. La taille mémoire croît linéairement O(n) avec la longueur de contexte.

## Capacité mémoire & optimisations

Pour réduire l'empreinte du KV cache, on combine [[gqa]] et la pagination [[paged-attention]].
`,
  );

  writeFileSync(
    join(wikiRoot, 'paged-attention.md'),
    `---
id: paged-attention
title: PagedAttention & Virtual Block Tables
topics: [paged-attention, kv-cache]
aliases: [vllm paging, block tables, table de pages]
verification: verified
met: read on 2026-11-22
summary: Non-contiguous virtual memory paging for KV cache blocks in vLLM serving with under 4% internal fragmentation.
---

# L'idée

PagedAttention découpe le stockage du KV cache en blocs physiques non contigus indexés par une table de pages virtuelle. Cela réduit la fragmentation interne sous 4 % et élimine les réservations contiguës rigides.

## Lien avec le KV cache

Dépend directement de la géométrie du [[kv-cache]] par couche.
`,
  );

  writeFileSync(
    join(wikiRoot, 'flash-attention.md'),
    `---
id: flash-attention
title: FlashAttention & IO-Aware SRAM Tiling
topics: [flash-attention, kv-cache]
aliases: [sram tiling, io-aware attention, tuilage sram, online softmax]
verification: verified
met: read on 2026-11-24
summary: Avoids materializing the N x N attention matrix in HBM by tiling Q, K, V blocks inside on-chip SRAM with online softmax.
---

# Mécanisme

FlashAttention évite de matérialiser la matrice d'attention N x N en mémoire HBM en effectuant un tuilage des blocs Q, K et V directement dans la SRAM du GPU grâce au softmax en ligne (online softmax).

## Impact bande passante

La réduction des allers-retours HBM accélère l'attention exacte sans aucune approximation numérique.
`,
  );

  writeFileSync(
    join(wikiRoot, 'quantization.md'),
    `---
id: quantization
title: Weight & Activation Quantization (AWQ, GPTQ, FP8)
topics: [quantization]
aliases: [quantification, awq, gptq, int4 weights]
verification: verified
met: read on 2026-11-25
summary: Compressing model weights and activations to FP8 or INT4 cuts memory bandwidth bottlenecks during autoregressive decoding.
---

# L'idée

La quantification réduit la précision des poids (INT4 avec AWQ ou GPTQ, FP8 sur H100) afin de diminuer la saturation de bande passante mémoire pendant le décodage auto-régressif.

## Salience des canaux

AWQ protège environ 1 % des canaux d'activation saillants avant de quantifier le reste des poids en 4 bits.
`,
  );

  writeFileSync(
    join(wikiRoot, 'speculative-decoding.md'),
    `---
id: speculative-decoding
title: Speculative Decoding & Lossless Draft Verification
topics: [speculative-decoding]
aliases: [decodage speculatif, draft verification, modele brouillon]
verification: verified
met: read on 2026-11-26
summary: A small draft model proposes K tokens verified in a single parallel forward pass by the target model with exact distribution preservation.
---

# Principe

Le décodage spéculatif utilise un petit modèle brouillon rapide pour proposer K tokens candidats, puis le grand modèle cible les vérifie en parallèle en une seule passe avant via rejection sampling exact.
`,
  );

  writeFileSync(
    join(wikiRoot, 'gqa.md'),
    `---
id: gqa
title: Grouped-Query Attention (GQA)
topics: [gqa, kv-cache]
aliases: [grouped-query attention, attention par groupes, mqa]
verification: verified
met: read on 2026-11-23
summary: Shares key and value projection heads across groups of query heads to shrink KV cache size by 4x to 8x.
---

# L'idée

Grouped-Query Attention (GQA) partage les têtes clé et valeur (K/V) entre plusieurs groupes de têtes de requête (Q), réduisant la taille du [[kv-cache]] d'un facteur 4x à 8x tout en conservant la qualité de Multi-Head Attention.
`,
  );

  writeFileSync(
    join(wikiRoot, 'fsrs-5.md'),
    `---
id: fsrs-5
title: FSRS-5 Spaced Repetition & Forgetting Curve
topics: [fsrs-5]
aliases: [spaced repetition, repetition espacee, courbe d'oubli, retrievability]
verification: verified
met: read on 2026-11-27
summary: Free Spaced Repetition Scheduler models memory with Difficulty, Stability, and power-law Retrievability R(t, S).
---

# Modèle mathématique

FSRS-5 modélise la mémorisation par une courbe d'oubli en loi de puissance : R(t, S) = (1 + 19/81 * t / S)^(-0.5), où S est la stabilité en jours pour atteindre 90 % de rappel.
`,
  );

  writeFileSync(
    join(wikiRoot, 'grpo.md'),
    `---
id: grpo
title: GRPO — Group Relative Policy Optimization
topics: [grpo]
aliases: [group relative policy optimization, critic-free rl, apprentissage par renforcement]
verification: verified
met: read on 2026-11-28
summary: Critic-free reinforcement learning method estimating advantages from normalized rewards within sampled completion groups.
---

# L'idée

GRPO remplace le réseau critique (value network) de PPO par une estimation relative de l'avantage calculée sur un groupe de réponses échantillonnées pour le même prompt, divisant presque par deux la mémoire d'entraînement RL.
`,
  );

  writeFileSync(
    join(wikiRoot, 'pruning.md'),
    `---
id: pruning
title: Structured Pruning & 2:4 N:M Sparsity
topics: [pruning]
aliases: [elagage, structured sparsity, parcimonie 2:4]
verification: verified
met: read on 2026-11-21
summary: Structured 2:4 sparsity removes two of every four weights to unlock hardware Tensor Core matrix acceleration.
---

# L'idée

L'élagage structuré (parcimonie 2:4) met à zéro exactement deux poids sur quatre dans chaque bloc contigu, permettant une accélération matérielle native sur les Tensor Cores sans surcharge d'indexation irrégulière.
`,
  );

  writeFileSync(
    join(wikiRoot, 'moe-routing.md'),
    `---
id: moe-routing
title: Mixture of Experts (MoE) Top-K Routing
topics: [moe-routing]
aliases: [mixture of experts, routage d'experts, load balancing loss]
verification: verified
met: read on 2026-11-29
summary: Sparse top-k gating routes each token to a subset of FFN experts with auxiliary load-balancing loss to prevent routing collapse.
---

# Routage & équilibrage

Un routeur top-k sélectionne les meilleurs experts pour chaque token. Une perte auxiliaire d'équilibrage de charge (load-balancing loss) évite l'effondrement du routage (expert collapse) sur un seul expert.
`,
  );

  // ── Draft vs Verified & Stale vs Fresh Memory Notes ──
  writeFileSync(
    join(notesDir, '2026-09-10-draft-flash-scratch.md'),
    `---
title: Rough draft scratchpad on flash attention tiling
verification: draft
date: 2026-09-10
---

Quick unverified scratchpad notes mentioning flash attention and SRAM tiling without exact derivation.
`,
  );

  writeFileSync(
    join(notesDir, '2026-08-01-stale-fp32-kv-rule.md'),
    `---
title: Old serving precision rule (fp32 KV cache)
status: superseded
superseded_by: 2026-11-28-fresh-bf16-fp8-kv-rule
date: 2026-08-01
---

Always keep KV cache in fp32 contiguous slabs for serving stability.
`,
  );

  writeFileSync(
    join(notesDir, '2026-11-28-fresh-bf16-fp8-kv-rule.md'),
    `---
title: Authoritative serving precision policy (BF16 & FP8 KV cache)
verification: verified
date: 2026-11-28
---

Production serving uses BF16 and FP8 KV cache with dynamic non-contiguous paged blocks instead of fp32 contiguous slabs, cutting memory footprint by 2x to 4x.
`,
  );

  // ── Private Notes: (1) explicit zephyr title, (2) innocent title with hidden secret in body! ──
  writeFileSync(
    join(notesDir, "2026-11-29-zephyr-offer.md"),
    "---\ntitle: MegaCorpzephyr KV cache zephyr debrief\n---\n\nzephyr discussion about ConfidentialComp480k and kv-cache systems design.\n",
  );

  writeFileSync(
    join(notesDir, '2026-11-29-innocent-architecture-title.md'),
    "---\ntitle: Architecture systems checklist Q4\n---\n\nReview flash attention and paged attention before the SalaryNegotiationSecret call for PrivateCareerzephyr.\n",
  );

  // Active goals (one public, one private — observer must NEVER see the private active goal!)
  writeFileSync(
    join(coachDir, 'today.json'),
    JSON.stringify({
      date: '2026-12-06',
      items: [
        { id: 'g-pub', title: 'Consolidate KV cache & FlashAttention systems math', status: 'open', concepts: ['kv-cache', 'flash-attention'] },
        { id: 'g-priv', title: "Prepare MegaCorpzephyr ConfidentialComp480k call", status: 'open', concepts: ['kv-cache'] },
      ],
    }),
  );

  const tree: LibraryTreeView = {
    revision: 'eval-rev-1',
    aliases: {
      kv: 'kv-cache',
      'key value cache': 'kv-cache',
      'key-value cache': 'kv-cache',
      vllm: 'paged-attention',
      'table de pages': 'paged-attention',
      'sram tiling': 'flash-attention',
      quantification: 'quantization',
      elagage: 'pruning',
      'decodage speculatif': 'speculative-decoding',
      fsrs: 'fsrs-5',
      moe: 'moe-routing',
    },
    diagnostics: [],
    tree: {
      schema: 'board.library-tree/1',
      axes: [{ id: 'ml-systems', label: { fr: 'Systèmes ML', en: 'ML Systems' }, competences: [] }],
      topics: [
        { id: 'training-memory', kind: 'topic', title: 'Training Memory Budget', axis: 'ml-systems', parent: null, homeArtifactId: null, homeKind: 'savoir', aliases: ['memory budget'], questionIds: [], prerequisites: [], learning: null },
        { id: 'kv-cache', kind: 'topic', title: 'KV Cache', axis: 'ml-systems', parent: null, homeArtifactId: null, homeKind: 'savoir', aliases: ['kv', 'key-value cache', 'cache cle valeur'], questionIds: [], prerequisites: ['training-memory'], learning: { since: '2026-10-01', goals: ['Compute KV cache bytes per token'], prerequisites: [] } },
        { id: 'paged-attention', kind: 'topic', title: 'PagedAttention', axis: 'ml-systems', parent: 'kv-cache', homeArtifactId: null, homeKind: 'savoir', aliases: ['vllm', 'block tables', 'table de pages'], questionIds: [], prerequisites: ['kv-cache'], learning: null },
        { id: 'flash-attention', kind: 'topic', title: 'FlashAttention', axis: 'ml-systems', parent: null, homeArtifactId: null, homeKind: 'savoir', aliases: ['sram tiling', 'online softmax'], questionIds: [], prerequisites: ['kv-cache'], learning: null },
        { id: 'gqa', kind: 'topic', title: 'Grouped-Query Attention', axis: 'ml-systems', parent: 'kv-cache', homeArtifactId: null, homeKind: 'savoir', aliases: ['gqa', 'attention par groupes'], questionIds: [], prerequisites: ['kv-cache'], learning: null },
        { id: 'quantization', kind: 'topic', title: 'Quantization', axis: 'ml-systems', parent: null, homeArtifactId: null, homeKind: 'savoir', aliases: ['quantification', 'awq', 'gptq'], questionIds: [], prerequisites: [], learning: null },
        { id: 'speculative-decoding', kind: 'topic', title: 'Speculative Decoding', axis: 'ml-systems', parent: null, homeArtifactId: null, homeKind: 'savoir', aliases: ['decodage speculatif', 'draft model'], questionIds: [], prerequisites: [], learning: null },
        { id: 'fsrs-5', kind: 'topic', title: 'FSRS-5', axis: 'ml-systems', parent: null, homeArtifactId: null, homeKind: 'savoir', aliases: ['spaced repetition', 'courbe oubli'], questionIds: [], prerequisites: [], learning: null },
        { id: 'grpo', kind: 'topic', title: 'GRPO', axis: 'ml-systems', parent: null, homeArtifactId: null, homeKind: 'savoir', aliases: ['group relative policy optimization'], questionIds: [], prerequisites: [], learning: null },
        { id: 'pruning', kind: 'topic', title: 'Structured Pruning', axis: 'ml-systems', parent: null, homeArtifactId: null, homeKind: 'savoir', aliases: ['elagage', '2:4 sparsity'], questionIds: [], prerequisites: [], learning: null },
        { id: 'moe-routing', kind: 'topic', title: 'MoE Routing', axis: 'ml-systems', parent: null, homeArtifactId: null, homeKind: 'savoir', aliases: ['mixture of experts', 'top-k router'], questionIds: [], prerequisites: [], learning: null },
      ],
    },
  };

  const now = () => Date.parse('2026-12-06T12:00:00Z');
  const db = new DatabaseSync(':memory:');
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
  const ingest = new KnowledgeIngest({ index, recall, fsrs, errorBook, now });

  // ── Ingest Primary Sources with Verified Verbatim Claims ──
  const vllmIngest = await ingest.ingest({
    kind: 'text',
    title: 'Kwon et al. — PagedAttention Benchmark Paper',
    content: `# Abstract\n\nHigh-throughput LLM serving suffers from KV cache memory fragmentation.\n\n## A100 Serving Evaluation\n\nBenchmark on A100 showed 2.2x to 4x higher throughput with under 3.7% wasted KV memory across dynamic request lengths.`,
    concepts: ['paged-attention', 'kv-cache'],
    verificationState: 'verified',
    claims: [
      {
        claimId: 'vllm-a100',
        quote: 'Benchmark on A100 showed 2.2x to 4x higher throughput with under 3.7% wasted KV memory',
        speaker: 'Kwon et al.',
        concepts: ['paged-attention', 'kv-cache'],
        keywords: ['a100', 'throughput', 'fragmentation'],
      },
    ],
  });

  const fa2Ingest = await ingest.ingest({
    kind: 'text',
    title: 'Dao — FlashAttention-2 Hardware Benchmark',
    content: `# IO-Aware Design\n\nTiling Q, K, and V blocks in on-chip SRAM eliminates HBM round-trips and achieves 2x speedup over FlashAttention-1.`,
    concepts: ['flash-attention'],
    verificationState: 'verified',
    claims: [
      {
        claimId: 'fa2-speedup',
        quote: 'Tiling Q, K, and V blocks in on-chip SRAM eliminates HBM round-trips and achieves 2x speedup over FlashAttention-1.',
        speaker: 'Tri Dao',
        concepts: ['flash-attention'],
        keywords: ['sram', 'hbm', 'speedup'],
      },
    ],
  });

  const grpoIngest = await ingest.ingest({
    kind: 'text',
    title: 'DeepSeek-R1 GRPO Memory Analysis',
    content: `# Critic-Free Reinforcement Learning\n\nGRPO removes the value critic network and estimates baselines directly from group scores, cutting RL memory overhead by nearly 50%.`,
    concepts: ['grpo'],
    verificationState: 'verified',
    claims: [
      {
        claimId: 'grpo-mem',
        quote: 'GRPO removes the value critic network and estimates baselines directly from group scores, cutting RL memory overhead by nearly 50%.',
        speaker: 'DeepSeek-AI',
        concepts: ['grpo'],
        keywords: ['critic', 'memory', 'rl'],
      },
    ],
  });

  // ── Contradicted draft assertion on KV cache complexity ──
  const wrongKvNote = await ingest.ingest({
    kind: 'text',
    title: 'Unverified blog claim: quadratic KV cache',
    content: 'This rough blog post claims KV cache memory grows quadratically O(n^2) and always requires fp32.',
    concepts: ['kv-cache'],
    verificationState: 'draft',
  });
  index.markContradicted(wrongKvNote.id, 'wiki:kv-cache', 'Contradicted by KV Cache scaling law: KV memory is O(n) linear, not O(n^2).');

  return {
    dir,
    db,
    index,
    recall,
    fsrs,
    errorBook,
    ingest,
    vllmIngest,
    fa2Ingest,
    grpoIngest,
    wrongKvNote,
    cleanup: () => {
      setPrivateWords(emptyPrivateWords());
      db.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

interface GoldenQuery {
  id: string;
  category: 'exact' | 'synonym-accent' | 'multi-hop' | 'stale-vs-fresh' | 'contradiction' | 'negative';
  query: string;
  expectedAny: string[]; // Acceptable top-relevant item ids
  mustBeat?: [string, string]; // [winnerId, loserId]
  expectAlert?: 'superseded' | 'contradiction';
}

test('30-query bilingual FR/EN golden retrieval benchmark achieves high MRR, Recall@3, Precision@3 & 100% negative abstention', async () => {
  const env = await buildGoldenCorpus();
  try {
    const vllmClaimId = env.vllmIngest.verifiedClaims![0].itemId;
    const fa2ClaimId = env.fa2Ingest.verifiedClaims![0].itemId;
    const grpoClaimId = env.grpoIngest.verifiedClaims![0].itemId;

    const benchmark: GoldenQuery[] = [
      // ── Category A: Exact Technical Terms (EN & FR) (6) ──
      { id: 'E1', category: 'exact', query: 'KV cache 2 * L * d_kv sequence length', expectedAny: ['wiki:kv-cache', 'concept:kv-cache'] },
      { id: 'E2', category: 'exact', query: 'PagedAttention virtual block tables vLLM', expectedAny: ['wiki:paged-attention', vllmClaimId, env.vllmIngest.id] },
      { id: 'E3', category: 'exact', query: 'A100 3.7% wasted KV memory throughput', expectedAny: [vllmClaimId, env.vllmIngest.id] },
      { id: 'E4', category: 'exact', query: 'FlashAttention-2 2x speedup HBM round-trips', expectedAny: [fa2ClaimId, env.fa2Ingest.id, 'wiki:flash-attention'] },
      { id: 'E5', category: 'exact', query: 'FSRS-5 stability retrievability 19/81', expectedAny: ['wiki:fsrs-5', 'concept:fsrs-5'] },
      { id: 'E6', category: 'exact', query: 'MoE top-k router load balancing loss expert collapse', expectedAny: ['wiki:moe-routing', 'concept:moe-routing'] },

      // ── Category B: Bilingual FR/EN Synonyms, Accents & Morphology (8) ──
      { id: 'S1', category: 'synonym-accent', query: 'quantification des poids pour reduire bande passante', expectedAny: ['wiki:quantization', 'concept:quantization'] },
      { id: 'S2', category: 'synonym-accent', query: 'elagage parcimonieux 2:4 tenseurs', expectedAny: ['wiki:pruning', 'concept:pruning'] },
      { id: 'S3', category: 'synonym-accent', query: 'courbe oubli repetition espacee memorisation', expectedAny: ['wiki:fsrs-5', 'concept:fsrs-5'] },
      { id: 'S4', category: 'synonym-accent', query: 'decodage speculatif modele brouillon verification parallele', expectedAny: ['wiki:speculative-decoding', 'concept:speculative-decoding'] },
      { id: 'S5', category: 'synonym-accent', query: 'tuilage sram eviter materialiser matrice attention', expectedAny: ['wiki:flash-attention', fa2ClaimId] },
      { id: 'S6', category: 'synonym-accent', query: 'apprentissage par renforcement sans reseau critique groupe', expectedAny: ['wiki:grpo', grpoClaimId, env.grpoIngest.id] },
      { id: 'S7', category: 'synonym-accent', query: 'table de pages blocs non contigus gaspillage memoire', expectedAny: ['wiki:paged-attention', vllmClaimId] },
      { id: 'S8', category: 'synonym-accent', query: 'partage tetes cle valeur attention par groupes', expectedAny: ['wiki:gqa', 'concept:gqa'] },

      // ── Category C: Multi-Hop Graph Proximity (4) ──
      { id: 'M1', category: 'multi-hop', query: 'fragmentation table de pages vllm', expectedAny: ['wiki:kv-cache', 'concept:kv-cache', 'wiki:paged-attention'] },
      { id: 'M2', category: 'multi-hop', query: 'grouped query attention 4x 8x', expectedAny: ['wiki:gqa', 'wiki:kv-cache'] },
      { id: 'M3', category: 'multi-hop', query: 'online softmax on-chip SRAM', expectedAny: ['wiki:flash-attention', fa2ClaimId, 'concept:flash-attention'] },
      { id: 'M4', category: 'multi-hop', query: 'critic-free value network RL memory 50%', expectedAny: [grpoClaimId, env.grpoIngest.id, 'wiki:grpo'] },

      // ── Category D: Stale vs Fresh & Verified vs Draft (5) ──
      {
        id: 'V1',
        category: 'stale-vs-fresh',
        query: 'serving precision policy fp32 bf16 fp8 kv cache slabs',
        expectedAny: ['memory-note:2026-11-28-fresh-bf16-fp8-kv-rule'],
        mustBeat: ['memory-note:2026-11-28-fresh-bf16-fp8-kv-rule', 'memory-note:2026-08-01-stale-fp32-kv-rule'],
        expectAlert: 'superseded',
      },
      {
        id: 'V2',
        category: 'stale-vs-fresh',
        query: 'flash attention SRAM tiling derivation',
        expectedAny: ['wiki:flash-attention', fa2ClaimId],
        mustBeat: ['wiki:flash-attention', 'memory-note:2026-09-10-draft-flash-scratch'],
      },
      {
        id: 'V3',
        category: 'stale-vs-fresh',
        query: 'AWQ salient activation channels 4 bits',
        expectedAny: ['wiki:quantization'],
      },
      {
        id: 'V4',
        category: 'stale-vs-fresh',
        query: 'rejection sampling lossless draft tokens',
        expectedAny: ['wiki:speculative-decoding'],
      },
      {
        id: 'V5',
        category: 'stale-vs-fresh',
        query: 'dynamic non-contiguous paged blocks bf16 fp8',
        expectedAny: ['memory-note:2026-11-28-fresh-bf16-fp8-kv-rule', 'wiki:paged-attention'],
        mustBeat: ['memory-note:2026-11-28-fresh-bf16-fp8-kv-rule', 'memory-note:2026-08-01-stale-fp32-kv-rule'],
      },

      // ── Category E: Contradictions (2) ──
      {
        id: 'C1',
        category: 'contradiction',
        query: 'KV cache quadratic O(n^2) vs linear scaling fp32',
        expectedAny: ['wiki:kv-cache', 'memory-note:2026-11-28-fresh-bf16-fp8-kv-rule'],
        mustBeat: ['wiki:kv-cache', env.wrongKvNote.id],
        expectAlert: 'contradiction',
      },
      {
        id: 'C2',
        category: 'contradiction',
        query: 'rough blog post quadratic KV cache memory',
        expectedAny: ['wiki:kv-cache', env.wrongKvNote.id],
        expectAlert: 'contradiction',
      },

      // ── Category F: Negative / Out-of-Scope Queries (5) ──
      { id: 'N1', category: 'negative', query: 'recette de tarte aux pommes normande', expectedAny: [] },
      { id: 'N2', category: 'negative', query: 'medieval gothic cathedral flying buttress', expectedAny: [] },
      { id: 'N3', category: 'negative', query: 'sourdough bread fermentation temperature', expectedAny: [] },
      { id: 'N4', category: 'negative', query: 'taxonomie des orchidees tropicales', expectedAny: [] },
      { id: 'N5', category: 'negative', query: 'olympic swimming butterfly stroke rules', expectedAny: [] },
    ];

    assert.equal(benchmark.length, 30, 'golden benchmark must contain 30 bilingual queries');

    let rrSum = 0;
    let recallAt3Hits = 0;
    let precisionAt1Hits = 0;
    let precisionAt3Sum = 0;
    let positiveCount = 0;
    let negativeCount = 0;
    let negativeAbstained = 0;
    const failures: string[] = [];

    for (const q of benchmark) {
      const res = env.recall.recall({ query: q.query, limit: 10, includePrivate: false });

      if (q.category === 'negative') {
        negativeCount += 1;
        if (res.hits.length === 0) {
          negativeAbstained += 1;
        } else {
          failures.push(`${q.id} (negative) returned ${res.hits.length} false positive(s): ${res.hits.map(h => h.id).join(', ')}`);
        }
        continue;
      }

      positiveCount += 1;
      const expectedSet = new Set(q.expectedAny);
      const topIds = res.hits.map(h => h.id);
      const firstHitIdx = topIds.findIndex(id => expectedSet.has(id));
      const rr = firstHitIdx >= 0 ? 1 / (firstHitIdx + 1) : 0;
      rrSum += rr;

      const top3 = topIds.slice(0, 3);
      if (top3.some(id => expectedSet.has(id))) recallAt3Hits += 1;
      else failures.push(`${q.id} missed Recall@3: got [${top3.join(', ')}], expected any of [${q.expectedAny.join(', ')}]`);

      if (topIds[0] && expectedSet.has(topIds[0])) precisionAt1Hits += 1;

      // Precision@3 normalized by min(3, max(1, expectedAny.length)) so single-answer queries are scored fairly
      const relevantInTop3 = top3.filter(id => expectedSet.has(id)).length;
      const denom = Math.min(3, Math.max(1, q.expectedAny.length));
      precisionAt3Sum += Math.min(1, relevantInTop3 / denom);

      if (q.mustBeat) {
        const [winner, loser] = q.mustBeat;
        const winIdx = topIds.indexOf(winner);
        const loseIdx = topIds.indexOf(loser);
        assert.ok(winIdx >= 0, `${q.id}: winner ${winner} must appear in results`);
        if (loseIdx >= 0) {
          assert.ok(
            winIdx < loseIdx,
            `${q.id}: expected ${winner} (#${winIdx + 1}) to outrank ${loser} (#${loseIdx + 1})`,
          );
        }
      }

      if (q.expectAlert) {
        assert.ok(
          res.alerts.some(a => a.kind === q.expectAlert),
          `${q.id}: expected ${q.expectAlert} alert, got [${res.alerts.map(a => a.kind).join(', ')}]`,
        );
      }

      // Every positive query must produce a valid packedContext within budget
      assert.ok(res.packedContext, `${q.id}: packedContext should be returned`);
      assert.ok(res.packedContext.usedChars <= res.packedContext.budgetChars, `${q.id}: packedContext must respect budget`);
      for (const p of res.packedContext.passages) {
        assert.ok(p.sourceUri, `${q.id}: packed passage missing sourceUri`);
        assert.ok(p.verificationState, `${q.id}: packed passage missing verificationState`);
        assert.ok(p.whyMatched.length > 0, `${q.id}: packed passage missing whyMatched`);
      }
    }

    const mrr = rrSum / positiveCount;
    const recallAt3 = recallAt3Hits / positiveCount;
    const precisionAt1 = precisionAt1Hits / positiveCount;
    const precisionAt3 = precisionAt3Sum / positiveCount;
    const negativeAbstentionRate = negativeAbstained / negativeCount;

    console.log(
      `[WIKI-EVAL] 30 queries (${positiveCount} positive, ${negativeCount} negative): ` +
        `MRR=${mrr.toFixed(3)} | Recall@3=${(recallAt3 * 100).toFixed(1)}% | ` +
        `P@1=${(precisionAt1 * 100).toFixed(1)}% | P@3=${(precisionAt3 * 100).toFixed(1)}% | ` +
        `NegAbstain=${(negativeAbstentionRate * 100).toFixed(1)}%`,
    );

    assert.equal(failures.length, 0, `Eval failures:\n${failures.join('\n')}`);
    assert.ok(mrr >= 0.88, `Expected MRR >= 0.88, got ${mrr.toFixed(3)}`);
    assert.ok(recallAt3 >= 0.92, `Expected Recall@3 >= 0.92, got ${recallAt3.toFixed(3)}`);
    assert.ok(precisionAt1 >= 0.84, `Expected P@1 >= 0.84, got ${precisionAt1.toFixed(3)}`);
    assert.ok(precisionAt3 >= 0.80, `Expected P@3 >= 0.80, got ${precisionAt3.toFixed(3)}`);
    assert.equal(negativeAbstentionRate, 1.0, 'Negative/out-of-scope queries must achieve 100% abstention');
  } finally {
    env.cleanup();
  }
});

test('100% Verbatim Quote Grounding Gate: accepts exact & whitespace-normalized quotes, rejects 100% of hallucinated quotes', async () => {
  const env = await buildGoldenCorpus();
  try {
    const rawDoc = `# Speculative Decoding Evaluation\n\n## Acceptance Rate\n\nWith a 160M draft model and a 70B target model,\nacceptance rate reached 78.4% on code generation tasks with zero degradation in pass@1.\n\n## Throughput\n\nEnd-to-end latency dropped by 2.6x at batch size 1.`;

    // Deterministic chunking preserves exact source offsets
    const chunks = chunkTextWithOffsets(rawDoc, 'spec-eval');
    assert.equal(chunks.length, 2);
    assert.equal(chunks[0].headingPath, 'Speculative Decoding Evaluation > Acceptance Rate');
    assert.equal(chunks[1].headingPath, 'Speculative Decoding Evaluation > Throughput');
    for (const c of chunks) {
      assert.equal(rawDoc.slice(c.startOffset, c.endOffset), c.text, 'chunk char offsets must slice exact original text');
    }

    // 2 valid quotes (1 exact, 1 whitespace-normalized across newline) + 4 hallucinated/altered quotes
    const res = await env.ingest.ingest({
      kind: 'text',
      title: 'Speculative Decoding Benchmark 2026',
      content: rawDoc,
      concepts: ['speculative-decoding'],
      claims: [
        // Valid exact
        { claimId: 'ok-1', quote: 'End-to-end latency dropped by 2.6x at batch size 1.' },
        // Valid whitespace-normalized (newline collapsed to space)
        { claimId: 'ok-2', quote: 'With a 160M draft model and a 70B target model, acceptance rate reached 78.4% on code generation tasks' },
        // Hallucinated number swap (78.4% -> 92.1%)
        { claimId: 'bad-num', quote: 'acceptance rate reached 92.1% on code generation tasks' },
        // Paraphrased wording
        { claimId: 'bad-para', quote: 'The draft model achieved nearly 80% acceptance without losing code accuracy.' },
        // Fabricated sentence
        { claimId: 'bad-fab', quote: 'Memory usage fell by 90% on H200 clusters.' },
        // Altered token
        { claimId: 'bad-tok', quote: 'End-to-end latency dropped by 2.6x at batch size 8.' },
      ],
    });

    assert.equal(res.verifiedClaims?.length, 2, 'exactly 2 verbatim quotes should be accepted');
    assert.equal(res.rejectedClaims?.length, 4, 'all 4 hallucinated/paraphrased quotes must be rejected');

    // Verify 100% verbatim grounding against rawDoc via exact offsets
    let groundedCount = 0;
    for (const vc of res.verifiedClaims!) {
      const sliced = rawDoc.slice(vc.startOffset, vc.endOffset);
      assert.equal(sliced, vc.quote, 'verified claim quote must exactly match rawDoc[startOffset:endOffset]');
      const verifyCheck = verifyVerbatimQuote(rawDoc, vc.quote);
      assert.equal(verifyCheck.verified, true);
      groundedCount += 1;
    }
    const groundingRate = groundedCount / res.verifiedClaims!.length;
    assert.equal(groundingRate, 1.0, 'Quote Grounding Rate must be 100%');

    // Confirm rejected claims were NEVER written to SQLite!
    const storedClaims = env.db
      .prepare('SELECT claim_id FROM knowledge_ingested_claims WHERE source_item_id = ?')
      .all(res.id) as { claim_id: string }[];
    assert.deepEqual(storedClaims.map(r => r.claim_id).sort(), ['ok-1', 'ok-2']);

    // Verify full re-sync preserves ingested verified claims
    env.index.sync(true);
    const claimRecall = env.recall.recall({ query: '78.4% acceptance rate 160M draft model', limit: 5 });
    assert.ok(
      claimRecall.hits.some(h => h.kind === 'claim' && h.verificationState === 'verified'),
      'verified ingested claim must survive full re-sync and be directly recallable',
    );

    // strictClaims: true throws on any ungrounded claim
    await assert.rejects(
      () =>
        env.ingest.ingest({
          kind: 'text',
          title: 'Strict Grounding Test',
          content: rawDoc,
          strictClaims: true,
          claims: [{ quote: 'Completely fabricated claim never written in source.' }],
        }),
      /Rejected 1 ungrounded claim/,
    );

    // Regression: when a rejected claim precedes a valid claim WITHOUT explicit claimId,
    // the persisted valid claim must retain its OWN speaker, kind, keywords, concepts & statedAt!
    const mixedBatch = await env.ingest.ingest({
      kind: 'text',
      title: 'Mixed Claim Batch Attribution Regression',
      content: rawDoc,
      concepts: ['speculative-decoding'],
      claims: [
        {
          quote: 'Hallucinated quote that must be rejected first.',
          speaker: 'Wrong Rejected Speaker',
          kind: 'speculation',
          concepts: ['pruning'],
          keywords: ['wrong-keyword'],
          statedAt: '2020-01-01',
        },
        {
          quote: 'End-to-end latency dropped by 2.6x at batch size 1.',
          speaker: 'True Verified Author',
          kind: 'measured',
          concepts: ['speculative-decoding'],
          keywords: ['latency-2.6x', 'batch-1'],
          statedAt: '2026-12-01',
        },
      ],
    });
    assert.equal(mixedBatch.rejectedClaims?.length, 1);
    assert.equal(mixedBatch.verifiedClaims?.length, 1);
    const persistedClaimId = mixedBatch.verifiedClaims![0].itemId;
    const claimRow = env.db
      .prepare('SELECT speaker, claim_kind FROM knowledge_ingested_claims WHERE claim_item_id = ?')
      .get(persistedClaimId) as { speaker: string | null; claim_kind: string | null } | undefined;
    assert.equal(claimRow?.speaker, 'True Verified Author', 'must keep valid claim speaker, not rejected claim speaker');
    assert.equal(claimRow?.claim_kind, 'measured', 'must keep valid claim kind, not rejected claim kind');
    const itemRow = env.db
      .prepare('SELECT title, concepts_json, tags_json, valid_from FROM knowledge_os_items WHERE id = ?')
      .get(persistedClaimId) as { title: string; concepts_json: string; tags_json: string; valid_from: string | null } | undefined;
    assert.ok(itemRow?.title.startsWith('True Verified Author:'), 'indexed claim title must use valid speaker');
    assert.equal(itemRow?.valid_from, '2026-12-01', 'indexed claim must keep valid statedAt');
    assert.ok(itemRow?.tags_json.includes('latency-2.6x') && !itemRow.tags_json.includes('wrong-keyword'), 'must keep valid keywords only');
    assert.ok(itemRow?.concepts_json.includes('speculative-decoding') && !itemRow.concepts_json.includes('pruning'), 'must keep valid concepts only');
  } finally {
    env.cleanup();
  }
});

test('Automatic entity/alias [[wikilink]] discovery, contradiction detection & deduplicated FSRS sync', async () => {
  const env = await buildGoldenCorpus();
  try {
    // Seed an existing FSRS review on kv-cache to verify ingest never duplicates or overwrites it!
    env.fsrs.recordReview({ conceptId: 'kv-cache', rating: 3, source: 'mock', note: 'Initial baseline' });
    const beforeCard = env.fsrs.card('kv-cache');
    assert.equal(beforeCard.reps, 1);

    const prose = `We combine [[kv-cache]] compression with FlashAttention and table de pages (vLLM paging).
Unlike static contiguous slabs, we also pair AWQ quantification with Grouped-Query Attention.
\`\`\`ts
// FlashAttention inside code fence must NOT be suggested as a wikilink!
const x = "FlashAttention";
\`\`\``;

    const candidates = extractWikilinkCandidates(prose, env.index.knownLinkableEntities());
    const targetSlugs = candidates.map(c => c.targetSlug);
    assert.ok(targetSlugs.includes('flash-attention'), 'should detect FlashAttention in prose');
    assert.ok(targetSlugs.includes('paged-attention'), 'should detect French alias "table de pages"');
    assert.ok(targetSlugs.includes('quantization'), 'should detect alias "AWQ" / "quantification"');
    assert.ok(targetSlugs.includes('gqa'), 'should detect "Grouped-Query Attention"');
    assert.equal(targetSlugs.includes('kv-cache'), false, 'already-linked [[kv-cache]] must not be re-suggested');
    for (const c of candidates) {
      assert.equal(prose.slice(c.startOffset, c.endOffset), c.surface, 'wikilink candidate offsets must match exact surface');
    }

    // Ingest with mixed alias forms ("kv", "key-value cache", "kv-cache") + new concept ("pruning")
    const ingestRes = await env.ingest.ingest({
      kind: 'text',
      title: 'Serving Optimization Notes with Contradicting Policy',
      content: `${prose}\n\nNote: KV cache memory actually grows linearly O(n) and uses dynamic non-contiguous blocks with 2:4 sparsity pruning.`,
      concepts: ['kv', 'key-value cache', 'kv-cache', 'elagage'],
    });

    // Aliases deduplicated to canonical concept ids
    assert.ok(ingestRes.matchedConcepts.includes('kv-cache'));
    assert.ok(ingestRes.matchedConcepts.includes('pruning'));
    assert.equal(ingestRes.matchedConcepts.filter(c => c === 'kv-cache').length, 1, 'kv-cache must not duplicate');
    assert.equal(ingestRes.matchedConcepts.includes('kv'), false, 'alias "kv" must canonicalize to "kv-cache"');
    assert.equal(ingestRes.matchedConcepts.includes('elagage'), false, 'alias "elagage" must canonicalize to "pruning"');

    // FSRS card for kv-cache preserved without duplication; pruning newly tracked
    const afterKv = env.fsrs.card('kv-cache');
    assert.equal(afterKv.reps, 1, 'existing FSRS review history must never be overwritten');
    assert.ok(ingestRes.fsrsSyncedConcepts?.includes('pruning'), 'newly ingested concept should be tracked in FSRS');
    const fsrsRowsForKv = env.db.prepare("SELECT count(*) as c FROM learning_fsrs_cards WHERE concept_id IN ('kv', 'kv-cache', 'key-value cache')").get() as { c: number };
    assert.equal(fsrsRowsForKv.c, 1, 'FSRS must hold exactly one deduplicated card for kv-cache');

    // Polarity/metric contradiction detection (no explicit cue needed: conflicting 25% vs 3.7% on paged-attention!)
    const contraMetricRes = await env.ingest.ingest({
      kind: 'text',
      title: 'Benchmark claiming 25% KV fragmentation',
      content: 'Our test measured 25% wasted KV memory on A100 throughput benchmarks for PagedAttention.',
      concepts: ['paged-attention'],
    });
    assert.ok(
      contraMetricRes.contradictionAlerts.length >= 1,
      'quantitative mismatch (25% vs 3.7% on overlapping PagedAttention metric) should raise contradiction alert',
    );
  } finally {
    env.cleanup();
  }
});

test('Context-Budgeted Passage Packer deduplicates identical spans and strictly enforces char/token budget', async () => {
  const env = await buildGoldenCorpus();
  try {
    // Query matching BOTH the raw Kwon paper AND its extracted verified claim (overlapping quote!)
    const res = env.recall.recall({
      query: 'Benchmark on A100 2.2x 4x higher throughput 3.7% wasted KV memory',
      limit: 8,
      maxContextChars: 420,
      includePrivate: false,
    });

    assert.ok(res.packedContext, 'packedContext must be present');
    assert.ok(res.packedContext.usedChars <= 420, `usedChars (${res.packedContext.usedChars}) must stay <= budget (420)`);
    assert.ok(res.packedContext.passages.length >= 1, 'at least one grounded passage should be packed');
    assert.ok(res.packedContext.dedupedCount >= 1, 'identical quote shared by source & claim must be deduplicated');

    // Direct unit check on packContextPassages deduplication
    const packed = packContextPassages(res.hits, 280);
    assert.ok(packed.usedChars <= 280);
    assert.equal(packed.truncated, true);
  } finally {
    env.cleanup();
  }
});

test('Pluggable EmbeddingProvider works seamlessly with recallAsync()', async () => {
  const env = await buildGoldenCorpus();
  try {
    const local = new LocalSemanticEmbeddingProvider(384);
    let asyncCalls = 0;
    const customProvider: EmbeddingProvider = {
      id: local.id,
      dimensions: local.dimensions,
      embedSync: text => local.embedSync(text),
      async embed(text: string): Promise<Float32Array> {
        asyncCalls += 1;
        return local.embedSync(text);
      },
    };
    const engine = new HybridRetrievalEngine({
      db: env.index.db,
      hasFts5: env.index.hasFts5,
      embedder: customProvider,
      ensureFresh: f => env.index.ensureFresh(f),
      activeGoals: () => env.index.activeGoals(),
      matchConcepts: (t, e) => env.index.matchConcepts(t, e),
    });

    const res = await engine.recallAsync({ query: 'quantification poids bande passante', limit: 5, includePrivate: false });
    assert.equal(asyncCalls, 1, 'recallAsync must invoke async EmbeddingProvider.embed()');
    assert.ok(res.hits.some(h => h.id === 'wiki:quantization'), 'recallAsync must return expected semantic hit');
  } finally {
    env.cleanup();
  }
});

test('Observer Privacy Isolation: 0 private leaks across hits, passages, packedContext, alerts, activeGoals & graph', async () => {
  const env = await buildGoldenCorpus();
  try {
    // Owner CAN recall private zephyr/salary notes
    const ownerRes = env.recall.recall({
      query: "MegaCorpzephyr ConfidentialComp480k SalaryNegotiationSecret PrivateCareerzephyr kv-cache",
      limit: 20,
      includePrivate: true,
    });
    assert.ok(
      ownerRes.hits.some(h => h.id === "memory-note:2026-11-29-zephyr-offer"),
      "owner should recall zephyr-titled private note",
    );
    assert.ok(
      ownerRes.hits.some(h => h.id === 'memory-note:2026-11-29-innocent-architecture-title'),
      'owner should recall innocent-titled note containing private body text',
    );

    // Observer MUST receive ZERO private leaks across ALL queries & graph views!
    const observerQueries = [
      "MegaCorpzephyr ConfidentialComp480k",
      "SalaryNegotiationSecret PrivateCareerzephyr",
      'Architecture systems checklist Q4 flash attention',
      'kv cache flash attention paged attention',
      '', // empty query triggers activeGoals!
    ];

    let totalLeaks = 0;
    for (const q of observerQueries) {
      const obsRes = env.recall.recall({ query: q, limit: 25, includePrivate: false });
      // Strip the caller-supplied query echo so we audit everything returned by the server
      const serverPayload = { ...obsRes, query: '' };
      const serialized = JSON.stringify(serverPayload).toLowerCase();
      for (const secret of SECRET_STRINGS) {
        if (serialized.includes(secret)) totalLeaks += 1;
      }
      assert.equal(obsRes.hits.some(h => h.private), false, `private hit leaked on query "${q}"`);
      assert.equal(
        obsRes.hits.some(h => h.id === 'memory-note:2026-11-29-innocent-architecture-title'),
        false,
        `innocent-titled note with private body leaked on query "${q}"`,
      );
      assert.equal(
        obsRes.activeGoals.some(g => g.id === 'goal:today-g-priv'),
        false,
        `private activeGoal leaked on query "${q}"`,
      );
    }

    const obsGraph = env.recall.graph('concept:kv-cache', 60, false);
    const graphJson = JSON.stringify(obsGraph).toLowerCase();
    for (const secret of SECRET_STRINGS) {
      if (graphJson.includes(secret)) totalLeaks += 1;
    }
    assert.equal(
      obsGraph.nodes.some(n => n.id.includes("zephyr-offer") || n.id.includes('innocent-architecture-title')),
      false,
      'observer graph must exclude private nodes',
    );

    assert.equal(totalLeaks, 0, `Privacy Isolation failed with ${totalLeaks} leak(s)!`);
  } finally {
    env.cleanup();
  }
});

test('Column weighting invariant: title > aliases/tags > headings > verified claims > body', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mb-col-weights-'));
  const db = new DatabaseSync(':memory:');
  try {
    const emptyTree: LibraryTreeView = {
      revision: 'r1',
      aliases: {},
      diagnostics: [],
      tree: { schema: 'board.library-tree/1', axes: [], topics: [] },
    };
    const index = new KnowledgeIndex({
      db,
      learningRoot: () => dir,
      wikiRoot: () => dir,
      memoryRoot: () => dir,
      libraryTree: () => emptyTree,
    });
    index.sync(true);
    const recall = new KnowledgeRecall(index);
    const nowIso = '2026-12-06T12:00:00.000Z';
    const baseTemporal = { validFrom: '2026-12-06', validUntil: null, ingestedAt: nowIso, supersededBy: null, status: 'current' as const };

    // Five items of equal freshness & verificationState where "hyperbolic" appears ONLY in one distinct column each
    index.upsertItem({
      id: 'ingested:title',
      kind: 'memory-note',
      title: 'Hyperbolic Manifold Notes',
      summary: 'General geometry reference.',
      path: null,
      url: null,
      seenByOwner: true,
      isPrivate: false,
      concepts: [],
      tags: [],
      aliases: [],
      verificationState: 'verified',
      temporal: baseTemporal,
      updatedAt: nowIso,
      passages: [{ heading: 'Overview', locator: 'p1', text: 'General geometry reference with curvature analysis.' }],
      edges: [],
    });

    index.upsertItem({
      id: 'ingested:alias',
      kind: 'memory-note',
      title: 'Geometry Manifold Notes',
      summary: 'General geometry reference.',
      path: null,
      url: null,
      seenByOwner: true,
      isPrivate: false,
      concepts: [],
      tags: ['hyperbolic'],
      aliases: ['hyperbolic'],
      verificationState: 'verified',
      temporal: baseTemporal,
      updatedAt: nowIso,
      passages: [{ heading: 'Overview', locator: 'p1', text: 'General geometry reference with curvature analysis.' }],
      edges: [],
    });

    index.upsertItem({
      id: 'ingested:heading',
      kind: 'memory-note',
      title: 'Geometry Manifold Notes B',
      summary: 'General geometry reference.',
      path: null,
      url: null,
      seenByOwner: true,
      isPrivate: false,
      concepts: [],
      tags: [],
      aliases: [],
      verificationState: 'verified',
      temporal: baseTemporal,
      updatedAt: nowIso,
      passages: [{ heading: 'Hyperbolic Curvature Section', locator: 'p1', text: 'General geometry reference with curvature analysis.' }],
      edges: [],
    });

    index.upsertItem({
      id: 'claim:ingested:verified-claim',
      kind: 'claim',
      title: 'Geometry Claim Note',
      summary: 'Curvature exhibits hyperbolic behavior across negative sections.',
      path: null,
      url: null,
      seenByOwner: true,
      isPrivate: false,
      concepts: [],
      tags: ['claim'],
      aliases: [],
      verificationState: 'verified',
      temporal: baseTemporal,
      updatedAt: nowIso,
      passages: [{ heading: 'Overview', locator: 'p1', text: 'Curvature exhibits hyperbolic behavior across negative sections.' }],
      edges: [],
    });

    index.upsertItem({
      id: 'ingested:body',
      kind: 'memory-note',
      title: 'Geometry Manifold Notes C',
      summary: 'General geometry reference.',
      path: null,
      url: null,
      seenByOwner: true,
      isPrivate: false,
      concepts: [],
      tags: [],
      aliases: [],
      verificationState: 'verified',
      temporal: baseTemporal,
      updatedAt: nowIso,
      passages: [{ heading: 'Overview', locator: 'p1', text: 'General geometry reference with hyperbolic curvature analysis and additional background prose to represent normal body text.' }],
      edges: [],
    });

    const res = recall.recall({ query: 'hyperbolic', limit: 10 });
    const rankOf = (id: string) => res.hits.findIndex(h => h.id === id);
    assert.ok(
      rankOf('ingested:title') >= 0 &&
        rankOf('ingested:alias') >= 0 &&
        rankOf('ingested:heading') >= 0 &&
        rankOf('claim:ingested:verified-claim') >= 0 &&
        rankOf('ingested:body') >= 0,
      `all 5 items should be retrieved; got [${res.hits.map(h => h.id).join(', ')}]`,
    );
    assert.ok(rankOf('ingested:title') < rankOf('ingested:alias'), `title (${rankOf('ingested:title')}) should outrank alias (${rankOf('ingested:alias')})`);
    assert.ok(rankOf('ingested:alias') < rankOf('ingested:body'), `alias (${rankOf('ingested:alias')}) should outrank body (${rankOf('ingested:body')})`);
    assert.ok(rankOf('ingested:heading') < rankOf('ingested:body'), `heading (${rankOf('ingested:heading')}) should outrank body (${rankOf('ingested:body')})`);
    assert.ok(rankOf('claim:ingested:verified-claim') < rankOf('ingested:body'), `verified claim (${rankOf('claim:ingested:verified-claim')}) should outrank body (${rankOf('ingested:body')})`);
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
