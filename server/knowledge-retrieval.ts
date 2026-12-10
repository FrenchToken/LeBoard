import type { DatabaseSync } from 'node:sqlite';
import type {
  ActiveGoalRef,
  GraphContextEdge,
  KnowledgeEdgeKind,
  KnowledgeLayer,
  LinkedReadingContext,
  MatchedConceptSummary,
  PackedContextPassage,
  RecallHit,
  RecallMatchReason,
  RecallOptions,
  RecallPackedContext,
  RecallPassage,
  RecallResponse,
  TemporalAlert,
  TemporalStatus,
  VerificationState,
} from '../shared/knowledge-os';
import { isCareerText } from '../shared/private-text';

/*
 * 50x Hybrid Retrieval Engine & Context-Budgeted Passage Packer for La Régie's LLM Wiki.
 *
 * Architecture:
 * 1. Bilingual FR+EN normalization, accent folding, camelCase splitting, light stemming, and
 *    precision-controlled FR<->EN technical synonym expansion.
 * 2. Column-weighted SQLite BM25F (title > aliases/tags > headings > verified claims > body)
 *    + automatic SQLite FTS5 virtual table acceleration when compiled into the runtime SQLite.
 * 3. Pluggable local/API dense vector similarity (`EmbeddingProvider` + deterministic 192-dim
 *    bilingual semantic + character n-gram local fallback persisted in SQLite `knowledge_os_vectors`).
 * 4. HippoRAG-2 Personalized PageRank (PPR) multi-hop graph-link proximity over typed edges
 *    with strict observer privacy isolation (never traverses private nodes for observers).
 * 5. Weighted Reciprocal Rank Fusion (RRF) + verification-state (`verified` > `draft` > `contradicted` > `stale`)
 *    + recency boost + negative/out-of-scope query abstention gate.
 * 6. Context-Budgeted Passage Packer for LLMs: deduplicated, exact-span grounded snippets with
 *    sourceUri, sectionHeading, offsets, confidence, verificationState, and `whyMatched`.
 */

export const FIELD_WEIGHTS = {
  title: 5.0,
  aliases: 3.8,
  headings: 2.8,
  claims: 2.5,
  body: 1.0,
} as const;

export type IndexedField = keyof typeof FIELD_WEIGHTS;

const FIELD_B: Record<IndexedField, number> = {
  title: 0.75,
  aliases: 0.55,
  headings: 0.65,
  claims: 0.65,
  body: 0.75,
};

export const VERIFICATION_MULTIPLIER: Record<VerificationState, number> = {
  verified: 1.24,
  draft: 0.94,
  contradicted: 0.58,
  stale: 0.36,
};

const LAYER_WEIGHT: Record<KnowledgeLayer, number> = {
  wiki: 1.18,
  claim: 1.16,
  concept: 1.12,
  goal: 1.1,
  source: 1.08,
  document: 1.04,
  session: 1.0,
  'memory-note': 0.98,
  agora: 0.95,
};

const EDGE_WEIGHT: Record<KnowledgeEdgeKind, number> = {
  'mentions-concept': 1.12,
  'prerequisite-of': 1.28,
  'links-to': 1.08,
  'cites-source': 1.18,
  supports: 1.05,
  contradicts: 1.2,
  supersedes: 1.15,
  'part-of-goal': 1.25,
  'derived-from': 0.95,
  explains: 1.15,
};

const DEFAULT_LIMIT = 12;
const MAX_LIMIT = 40;
const DEFAULT_PASSAGES_PER_HIT = 2;
const DEFAULT_CONTEXT_CHARS = 6000;
const RRF_K = 30;
const BM25F_K1 = 1.2;
const PPR_ALPHA = 0.45;
const PPR_ITERATIONS = 12;
const MAX_GRAPH_NODES = 650;
const VECTOR_MIN_COSINE = 0.24;
const VECTOR_SOLO_GATE = 0.42;

/* ───────────── Bilingual FR+EN Normalization, Stemming & Synonym Expansion ───────────── */

const STOP_WORDS = new Set([
  // English
  'a', 'about', 'all', 'also', 'an', 'and', 'any', 'are', 'as', 'at', 'be', 'been', 'both', 'but', 'by',
  'can', 'could', 'did', 'do', 'does', 'each', 'for', 'from', 'had', 'has', 'have', 'here', 'how', 'i',
  'if', 'in', 'into', 'is', 'it', 'its', 'just', 'may', 'me', 'might', 'more', 'most', 'must', 'my',
  'no', 'not', 'of', 'on', 'or', 'our', 'should', 'so', 'some', 'such', 'than', 'that', 'the', 'their',
  'them', 'then', 'there', 'these', 'they', 'this', 'those', 'to', 'too', 'very', 'was', 'we', 'were',
  'what', 'when', 'where', 'which', 'who', 'whom', 'whose', 'why', 'will', 'with', 'would', 'you', 'your',
  // French
  'au', 'aux', 'avec', 'ce', 'ces', 'cet', 'cette', 'comment', 'dans', 'de', 'des', 'donc', 'du', 'elle',
  'elles', 'en', 'est', 'et', 'il', 'ils', 'je', 'la', 'le', 'les', 'leur', 'leurs', 'mais', 'me', 'ne',
  'nous', 'on', 'ou', 'par', 'pas', 'plus', 'pour', 'pourquoi', 'quand', 'que', 'quel', 'quelle', 'quelles',
  'quels', 'qui', 'quoi', 'sa', 'sans', 'se', 'ses', 'son', 'sont', 'sur', 'te', 'tu', 'un', 'une', 'vous',
  'ete', 'etre', 'tres', 'tout', 'tous', 'toute', 'toutes', 'doit', 'faut', 'fait', 'faire', 'entre',
  'vers', 'chez', 'comme', 'ainsi', 'aussi', 'alors', 'depuis', 'apres', 'avant', 'sous', 'peut', 'peuvent',
]);

const PROTECTED_SHORT = new Set([
  'kv', 'ai', 'ml', 'rl', 'fp8', 'fp4', 'fp16', 'bf16', 'fp32', 'int8', 'int4', 'sram', 'hbm', 'vllm',
  'llm', 'llms', 'gqa', 'mqa', 'mha', 'mla', 'moe', 'lora', 'dpo', 'ppo', 'grpo', 'rlhf', 'fsrs', 'rrf',
  'ppr', 'rag', 'bm25', 'fts5', 'gpu', 'tpu', 'cpu', 'sm', 'sms', 'a100', 'h100', 'b200', 'cuda', 'triton',
  'rope', 'alibi', 'swiglu', 'rmsnorm', 'layernorm', 'adam', 'adamw', 'sgd', 'mcp', 'sql', 'api', 'uri',
  'pdf', 'url', 'eval', 'mrr', 'ndcg', 'o', 'k', 'v', 'q', 'n',
]);

/**
 * High-precision bilingual FR<->EN technical synonym clusters.
 * Each array lists canonical equivalents that map to the same semantic cluster id
 * and can expand lexical recall at a dampened weight (0.55x).
 */
const BILINGUAL_SYNONYM_CLUSTERS: readonly (readonly string[])[] = [
  ['memoire', 'memory', 'vram'],
  ['quantification', 'quantization', 'quantif', 'quantiz', 'quantize'],
  ['elagage', 'pruning', 'prune', 'elagu'],
  ['decodage', 'decoding', 'decode', 'decod'],
  ['preremplissage', 'prefill', 'prefilling'],
  ['entrainement', 'training', 'train', 'entrain'],
  ['apprentissage', 'learning', 'learn'],
  ['inference', 'serving', 'service'],
  ['debit', 'throughput'],
  ['latence', 'latency'],
  ['bande', 'bandwidth', 'passante'],
  ['couche', 'layer'],
  ['poids', 'weight'],
  ['fragmentation', 'waste', 'gaspillage'],
  ['pagination', 'paging', 'paged', 'page'],
  ['bloc', 'block', 'slab'],
  ['brouillon', 'draft', 'speculatif', 'speculative'],
  ['verifie', 'verified', 'confirme', 'confirmed', 'valide'],
  ['obsolete', 'stale', 'perime', 'depasse', 'superseded', 'remplace'],
  ['contradiction', 'conflit', 'conflict', 'desaccord', 'disagreement'],
  ['citation', 'quote', 'verbatim', 'extrait'],
  ['recherche', 'retrieval', 'recall', 'rappel'],
  ['plongement', 'embedding', 'vecteur', 'vector'],
  ['graphe', 'graph', 'liens', 'links'],
  ['espacement', 'spaced', 'repetition', 'fsrs', 'retention', 'memorisation'],
  ['oubli', 'forgetting', 'decay', 'declin'],
  ['stabilite', 'stability'],
  ['parallele', 'parallel', 'parallelisme', 'parallelism', 'sharding'],
  ['tenseur', 'tensor'],
  ['contexte', 'context', 'fenetre', 'window'],
  ['sequence', 'longueur', 'length'],
  ['distillation', 'distill', 'distil'],
  ['affinage', 'finetuning', 'finetune', 'sft'],
  ['alignement', 'alignment'],
  ['renforcement', 'reinforcement', 'rlhf', 'grpo', 'dpo'],
  ['parcimonie', 'sparsity', 'sparse'],
  ['routage', 'routing', 'router', 'routeur'],
  ['tuilage', 'tiling', 'tile', 'tuile'],
  ['calcul', 'compute', 'flops'],
  ['cle', 'key'],
  ['valeur', 'value'],
  ['tete', 'head'],
  ['groupe', 'grouped', 'gqa'],
  ['memoire', 'ram', 'hbm', 'sram'],
  ['evaluation', 'benchmark', 'eval', 'mesure', 'metric'],
  ['erreur', 'misconception', 'faux', 'error', 'piege'],
  ['confidentialite', 'privacy', 'prive', 'private'],
];

const SYNONYM_MAP = new Map<string, Set<string>>();
const SYNONYM_CLUSTER_ID = new Map<string, number>();

for (let ci = 0; ci < BILINGUAL_SYNONYM_CLUSTERS.length; ci++) {
  const cluster = BILINGUAL_SYNONYM_CLUSTERS[ci];
  const stemmedCluster = cluster.map(w => stemFrEn(foldBasic(w)));
  for (let i = 0; i < cluster.length; i++) {
    const raw = foldBasic(cluster[i]);
    const st = stemmedCluster[i];
    if (!SYNONYM_CLUSTER_ID.has(raw)) SYNONYM_CLUSTER_ID.set(raw, ci);
    if (!SYNONYM_CLUSTER_ID.has(st)) SYNONYM_CLUSTER_ID.set(st, ci);
    for (const key of [raw, st]) {
      let set = SYNONYM_MAP.get(key);
      if (!set) {
        set = new Set<string>();
        SYNONYM_MAP.set(key, set);
      }
      for (const other of cluster) {
        const oRaw = foldBasic(other);
        const oSt = stemFrEn(oRaw);
        if (oRaw !== key) set.add(oRaw);
        if (oSt !== key) set.add(oSt);
      }
    }
  }
}

/** Basic accent/ligature folding without stemming. */
export function foldBasic(text: string): string {
  return text
    .replace(/œ/gi, 'oe')
    .replace(/æ/gi, 'ae')
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase();
}

/** Light, deterministic French + English morphological stemmer preserving technical identifiers. */
export function stemFrEn(word: string): string {
  const w = foldBasic(word).trim();
  if (w.length <= 3 || PROTECTED_SHORT.has(w) || /\d/.test(w)) return w;

  // Ordered longest-first FR + EN suffixes with minimum remaining root length >= 4
  const suffixes = [
    'issements', 'issement', 'isations', 'isation', 'izations', 'ization',
    'ations', 'ation', 'ements', 'ement', 'ities', 'ments', 'ment',
    'ences', 'ence', 'ances', 'ance', 'euses', 'euse', 'ibles', 'ible',
    'ables', 'able', 'ing', 'ied', 'ies', 'ised', 'ized', 'ises', 'izes',
    'iser', 'izer', 'eurs', 'eur', 'eaux', 'aux', 'ers', 'ed', 'es', 'er',
    'ee', 'es', 'al', 's',
  ];

  for (const suf of suffixes) {
    if (w.endsWith(suf)) {
      if (suf === 's' && w.endsWith('ss')) continue;
      if (suf === 'er' && w.length < 6) continue;
      if (suf === 'ed' && w.length < 5) continue;
      if (suf === 'al' && w.length < 6) continue;
      if (suf === 'ee' && w.length < 6) continue;
      const root = w.slice(0, -suf.length);
      if (root.length >= 4) {
        // Normalize trailing double consonant after -ing/-ed (e.g. "caching" -> "cach", "mapping" -> "mapp" -> "map")
        if ((suf === 'ing' || suf === 'ed') && root.length >= 4 && root[root.length - 1] === root[root.length - 2]) {
          return root.slice(0, -1);
        }
        return root;
      }
    }
  }
  return w;
}

/**
 * Splits camelCase, kebab-case, snake_case, French elisions (`l'attention` -> `attention`),
 * and punctuation into clean folded tokens while keeping compound tokens too.
 */
export function tokenizeBilingual(text: string): string[] {
  if (!text) return [];
  // Normalize ligatures and split apostrophes/hyphens carefully
  const rawWords = text.match(/[\p{L}\p{N}]+(?:[.-][\p{L}\p{N}]+)*/gu) ?? [];
  const tokens: string[] = [];

  for (const raw of rawWords) {
    // Handle numeric decimals like 3.7 or 2.2x
    if (/^\d+\.\d+[a-z]*$/i.test(raw)) {
      tokens.push(foldBasic(raw));
      const baseNum = raw.replace(/[a-z]+$/i, '');
      if (baseNum !== raw) tokens.push(baseNum);
      continue;
    }

    // Split by hyphens/dots into subparts
    const parts = raw.split(/[.-]+/).filter(Boolean);
    if (parts.length > 1) {
      const joined = foldBasic(parts.join(''));
      if (joined.length >= 2) tokens.push(joined);
    }

    for (const part of parts) {
      const folded = foldBasic(part);
      if (folded.length >= 1) tokens.push(folded);

      // Split camelCase / PascalCase (e.g. FlashAttention -> flash, attention; PagedAttention -> paged, attention)
      const camelParts = part
        .replace(/([a-z\p{Ll}])([A-Z\p{Lu}])/gu, '$1 $2')
        .replace(/([A-Z\p{Lu}]+)([A-Z\p{Lu}][a-z\p{Ll}])/gu, '$1 $2')
        .split(' ');
      if (camelParts.length > 1) {
        for (const cp of camelParts) {
          const cf = foldBasic(cp);
          if (cf.length >= 2 && cf !== folded) tokens.push(cf);
        }
      }
    }
  }

  return tokens;
}

export interface AnalyzedQuery {
  raw: string;
  normalized: string;
  /** Meaningful folded tokens (exact surface after accent folding). */
  exactTerms: string[];
  /** Meaningful stemmed FR+EN tokens. */
  stemmedTerms: string[];
  /** Controlled bilingual FR<->EN synonym expansions (distinct from exact/stemmed). */
  expandedTerms: string[];
  /** Ordered meaningful 2-grams for phrase proximity matching. */
  phrases: string[];
}

export function analyzeQuery(query: string): AnalyzedQuery {
  const raw = (query ?? '').trim();
  const rawTokens = tokenizeBilingual(raw);
  const meaningful = rawTokens.filter(t => (t.length >= 2 || PROTECTED_SHORT.has(t)) && !STOP_WORDS.has(t));
  const active = meaningful.length > 0 ? meaningful : rawTokens.filter(t => t.length >= 1);

  const exactTerms = [...new Set(active)];
  const stemmedSet = new Set<string>();
  const expandedSet = new Set<string>();

  for (const t of exactTerms) {
    const st = stemFrEn(t);
    stemmedSet.add(st);
    const syns = SYNONYM_MAP.get(t) ?? SYNONYM_MAP.get(st);
    if (syns) {
      for (const s of syns) {
        if (!exactTerms.includes(s) && !stemmedSet.has(s)) {
          expandedSet.add(s);
        }
      }
    }
  }

  // Build ordered bigrams from the filtered meaningful sequence (preserving order, removing immediate dupes)
  const ordered: string[] = [];
  for (const t of active) {
    if (ordered[ordered.length - 1] !== t) ordered.push(t);
  }
  const phrases: string[] = [];
  for (let i = 0; i < ordered.length - 1 && phrases.length < 6; i++) {
    phrases.push(`${ordered[i]} ${ordered[i + 1]}`);
  }

  return {
    raw,
    normalized: foldBasic(raw).replace(/[^a-z0-9.%]+/g, ' ').trim(),
    exactTerms,
    stemmedTerms: [...stemmedSet],
    expandedTerms: [...expandedSet].slice(0, 16),
    phrases,
  };
}

/** Extracts weighted token frequencies (exact + stemmed) for field indexing. */
export function extractFieldTermFrequencies(text: string): { terms: Map<string, number>; tokenCount: number } {
  const tokens = tokenizeBilingual(text);
  const terms = new Map<string, number>();
  let count = 0;
  for (const t of tokens) {
    if ((t.length < 2 && !PROTECTED_SHORT.has(t)) || STOP_WORDS.has(t)) continue;
    count += 1;
    terms.set(t, (terms.get(t) ?? 0) + 1.0);
    const st = stemFrEn(t);
    if (st !== t) {
      terms.set(st, (terms.get(st) ?? 0) + 0.85);
    }
  }
  return { terms, tokenCount: Math.max(count, tokens.length) };
}

/* ───────────── Pluggable Local & API Dense Vector Embeddings ───────────── */

export interface EmbeddingProvider {
  readonly id: string;
  readonly dimensions: number;
  embedSync?(text: string): Float32Array;
  embed?(text: string): Promise<Float32Array>;
}

function fnv1a32(str: string, seed = 2166136261): number {
  let h = seed >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  // Murmur3 fmix32 avalanche so both bucket index and sign bit are uniformly distributed
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b) >>> 0;
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35) >>> 0;
  h ^= h >>> 16;
  return h >>> 0;
}

/**
 * Deterministic zero-dependency bilingual semantic embedding provider (384 dims).
 * Projects stemmed tokens, bilingual FR<->EN synonym cluster anchors, word bigrams,
 * and distinctive character 4-grams into an L2-normalized dense vector via signed feature hashing.
 */
export class LocalSemanticEmbeddingProvider implements EmbeddingProvider {
  readonly id = 'local-bilingual-hash-v2';
  readonly dimensions: number;

  constructor(dimensions = 384) {
    this.dimensions = dimensions;
  }

  embedSync(text: string): Float32Array {
    const vec = new Float32Array(this.dimensions);
    if (!text || !text.trim()) return vec;

    const addFeature = (feature: string, weight: number) => {
      const h1 = fnv1a32(feature, 2166136261);
      const h2 = fnv1a32(feature, 374761393);
      const idx = h1 % this.dimensions;
      const sign = (h2 & 1) === 0 ? 1 : -1;
      vec[idx] += sign * weight;
    };

    const rawTokens = tokenizeBilingual(text);
    const meaningful = rawTokens.filter(t => (t.length >= 2 || PROTECTED_SHORT.has(t)) && !STOP_WORDS.has(t));
    const seenFreq = new Map<string, number>();

    for (const tok of meaningful) {
      const c = (seenFreq.get(tok) ?? 0) + 1;
      seenFreq.set(tok, c);
      // Sublinear TF dampening
      const tfMul = c === 1 ? 1.0 : 1 / Math.sqrt(c);
      const lenBoost = tok.length >= 5 ? 1.15 : 1.0;

      addFeature(`tok:${tok}`, 1.15 * tfMul * lenBoost);

      const stem = stemFrEn(tok);
      addFeature(`stem:${stem}`, 1.45 * tfMul * lenBoost);

      const clusterId = SYNONYM_CLUSTER_ID.get(tok) ?? SYNONYM_CLUSTER_ID.get(stem);
      if (clusterId !== undefined) {
        addFeature(`syn:${clusterId}`, 2.1 * tfMul);
      }

      // Distinctive character 4-grams on stemmed roots (no trailing $ suffix spam) for typo/accent resilience
      if (c <= 2 && stem.length >= 5 && stem.length <= 24) {
        for (let i = 0; i <= stem.length - 4; i++) {
          addFeature(`c4:${stem.slice(i, i + 4)}`, 0.14);
        }
      }
    }

    // Word bigrams for compositional phrase similarity
    for (let i = 0; i < meaningful.length - 1 && i < 160; i++) {
      const a = stemFrEn(meaningful[i]);
      const b = stemFrEn(meaningful[i + 1]);
      if (a !== b) addFeature(`bi:${a}_${b}`, 1.1);
    }

    // L2 normalize
    let normSq = 0;
    for (let i = 0; i < vec.length; i++) normSq += vec[i] * vec[i];
    if (normSq > 1e-12) {
      const inv = 1 / Math.sqrt(normSq);
      for (let i = 0; i < vec.length; i++) vec[i] *= inv;
    }
    return vec;
  }

  async embed(text: string): Promise<Float32Array> {
    return this.embedSync(text);
  }
}

/**
 * Factory for OpenAI / Ollama / vLLM / compatible HTTP embedding providers.
 * Plug into `HybridRetrievalEngine` or `KnowledgeIndex` when remote/local model embeddings are desired.
 */
export function createOpenAICompatibleEmbeddingProvider(opts: {
  baseUrl: string;
  model: string;
  apiKey?: string;
  dimensions?: number;
  fetchFn?: typeof fetch;
}): EmbeddingProvider {
  const fetchFn = opts.fetchFn ?? fetch;
  const endpoint = `${opts.baseUrl.replace(/\/+$/, '')}/embeddings`;
  const dims = opts.dimensions ?? 1536;
  return {
    id: `openai-compat:${opts.model}`,
    dimensions: dims,
    async embed(text: string): Promise<Float32Array> {
      const res = await fetchFn(endpoint, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(opts.apiKey ? { authorization: `Bearer ${opts.apiKey}` } : {}),
        },
        body: JSON.stringify({ model: opts.model, input: text.slice(0, 8000) }),
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) throw new Error(`Embedding API error (${res.status} ${res.statusText})`);
      const data = (await res.json()) as { data?: Array<{ embedding?: number[] }> };
      const arr = data?.data?.[0]?.embedding;
      if (!Array.isArray(arr) || !arr.length) throw new Error('Embedding API returned empty vector');
      const vec = new Float32Array(arr);
      let normSq = 0;
      for (let i = 0; i < vec.length; i++) normSq += vec[i] * vec[i];
      if (normSq > 1e-12) {
        const inv = 1 / Math.sqrt(normSq);
        for (let i = 0; i < vec.length; i++) vec[i] *= inv;
      }
      return vec;
    },
  };
}

export function serializeVector(vec: Float32Array): Uint8Array {
  return new Uint8Array(vec.buffer, vec.byteOffset, vec.byteLength);
}

export function deserializeVector(raw: Uint8Array | Buffer): Float32Array {
  const bytes = raw instanceof Uint8Array ? raw : new Uint8Array(raw);
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return new Float32Array(copy.buffer);
}

export function cosineSimilarity(a: Float32Array, b: Float32Array): number {
  const n = Math.min(a.length, b.length);
  if (n === 0) return 0;
  let dot = 0;
  for (let i = 0; i < n; i++) dot += a[i] * b[i];
  return dot;
}

/* ───────────── SQLite FTS5 Feature Detection & Field/Vector Storage ───────────── */

export function detectFts5Support(db: DatabaseSync): boolean {
  try {
    db.exec(`CREATE VIRTUAL TABLE IF NOT EXISTS _fts5_probe_check USING fts5(x); DROP TABLE IF EXISTS _fts5_probe_check;`);
    return true;
  } catch {
    return false;
  }
}

export function ensureRetrievalSchema(db: DatabaseSync): { hasFts5: boolean } {
  db.exec(`
    CREATE TABLE IF NOT EXISTS knowledge_os_field_terms (
      term TEXT NOT NULL,
      field TEXT NOT NULL,
      item_id TEXT NOT NULL,
      tf REAL NOT NULL,
      PRIMARY KEY(term, field, item_id)
    ) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS idx_kos_field_terms_item ON knowledge_os_field_terms(item_id);

    CREATE TABLE IF NOT EXISTS knowledge_os_field_stats (
      item_id TEXT PRIMARY KEY,
      title_len INTEGER NOT NULL DEFAULT 0,
      aliases_len INTEGER NOT NULL DEFAULT 0,
      headings_len INTEGER NOT NULL DEFAULT 0,
      claims_len INTEGER NOT NULL DEFAULT 0,
      body_len INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS knowledge_os_vectors (
      item_id TEXT PRIMARY KEY,
      provider_id TEXT NOT NULL,
      dims INTEGER NOT NULL,
      vector BLOB NOT NULL
    );
  `);

  const hasFts5 = detectFts5Support(db);
  if (hasFts5) {
    try {
      db.exec(`
        CREATE VIRTUAL TABLE IF NOT EXISTS knowledge_os_fts USING fts5(
          item_id UNINDEXED,
          title,
          aliases_tags,
          headings,
          verified_claims,
          body,
          tokenize='unicode61 remove_diacritics 2'
        );
      `);
    } catch {
      return { hasFts5: false };
    }
  }
  return { hasFts5 };
}

export interface RetrievalIndexItemFields {
  itemId: string;
  kind: KnowledgeLayer;
  verificationState: VerificationState;
  title: string;
  aliasesAndTags: string;
  headings: string;
  claimsText: string;
  bodyText: string;
}

export function upsertRetrievalIndexItem(
  db: DatabaseSync,
  item: RetrievalIndexItemFields,
  hasFts5: boolean,
  embedder: EmbeddingProvider,
): void {
  db.prepare('DELETE FROM knowledge_os_field_terms WHERE item_id = ?').run(item.itemId);
  db.prepare('DELETE FROM knowledge_os_field_stats WHERE item_id = ?').run(item.itemId);
  db.prepare('DELETE FROM knowledge_os_vectors WHERE item_id = ?').run(item.itemId);
  if (hasFts5) {
    try {
      db.prepare('DELETE FROM knowledge_os_fts WHERE item_id = ?').run(item.itemId);
    } catch { /* ignore */ }
  }

  const fieldTexts: Record<IndexedField, string> = {
    title: item.title,
    aliases: item.aliasesAndTags,
    headings: item.headings,
    claims: item.claimsText,
    body: item.bodyText,
  };

  const lengths: Record<IndexedField, number> = {
    title: 0,
    aliases: 0,
    headings: 0,
    claims: 0,
    body: 0,
  };

  const insertFieldTerm = db.prepare(
    'INSERT OR REPLACE INTO knowledge_os_field_terms(term, field, item_id, tf) VALUES (?, ?, ?, ?)',
  );

  for (const field of Object.keys(FIELD_WEIGHTS) as IndexedField[]) {
    const raw = fieldTexts[field];
    if (!raw || !raw.trim()) continue;
    const { terms, tokenCount } = extractFieldTermFrequencies(raw);
    lengths[field] = tokenCount;
    const cap = field === 'body' ? 280 : 120;
    const entries = terms.size <= cap ? [...terms.entries()] : [...terms.entries()].sort((a, b) => b[1] - a[1]).slice(0, cap);
    for (const [term, tf] of entries) {
      insertFieldTerm.run(term, field, item.itemId, tf);
    }
  }

  db.prepare(
    `INSERT OR REPLACE INTO knowledge_os_field_stats(item_id, title_len, aliases_len, headings_len, claims_len, body_len)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(item.itemId, lengths.title, lengths.aliases, lengths.headings, lengths.claims, lengths.body);

  if (hasFts5) {
    try {
      db.prepare(
        `INSERT INTO knowledge_os_fts(item_id, title, aliases_tags, headings, verified_claims, body)
         VALUES (?, ?, ?, ?, ?, ?)`,
      ).run(
        item.itemId,
        item.title,
        item.aliasesAndTags,
        item.headings,
        item.claimsText,
        item.bodyText.slice(0, 16_000),
      );
    } catch { /* ignore FTS5 write failure */ }
  }

  if (embedder.embedSync) {
    // Repeat title/aliases slightly so vector emphasizes core identity + claims + body
    const embedText = [
      item.title,
      item.title,
      item.aliasesAndTags,
      item.headings,
      item.claimsText,
      item.bodyText.slice(0, 4000),
    ]
      .filter(Boolean)
      .join('\n');
    const vec = embedder.embedSync(embedText);
    db.prepare(
      'INSERT OR REPLACE INTO knowledge_os_vectors(item_id, provider_id, dims, vector) VALUES (?, ?, ?, ?)',
    ).run(item.itemId, embedder.id, vec.length, serializeVector(vec));
  }
}

export function deleteRetrievalIndexItem(db: DatabaseSync, itemId: string, hasFts5: boolean): void {
  db.prepare('DELETE FROM knowledge_os_field_terms WHERE item_id = ?').run(itemId);
  db.prepare('DELETE FROM knowledge_os_field_stats WHERE item_id = ?').run(itemId);
  db.prepare('DELETE FROM knowledge_os_vectors WHERE item_id = ?').run(itemId);
  if (hasFts5) {
    try {
      db.prepare('DELETE FROM knowledge_os_fts WHERE item_id = ?').run(itemId);
    } catch { /* ignore */ }
  }
}

/* ───────────── Context-Budgeted Passage Packer for LLMs ───────────── */

function textShingles(text: string): Set<string> {
  const toks = tokenizeBilingual(text).filter(t => t.length >= 2);
  const out = new Set<string>();
  if (toks.length < 4) {
    out.add(toks.join(' '));
    return out;
  }
  for (let i = 0; i <= toks.length - 4; i++) {
    out.add(`${toks[i]} ${toks[i + 1]} ${toks[i + 2]} ${toks[i + 3]}`);
  }
  return out;
}

function shingleJaccard(a: Set<string>, b: Set<string>): number {
  if (!a.size || !b.size) return 0;
  let inter = 0;
  for (const x of a) if (b.has(x)) inter += 1;
  const union = a.size + b.size - inter;
  return union > 0 ? inter / union : 0;
}

function normalizeForDedup(text: string): string {
  return foldBasic(text).replace(/[^a-z0-9]+/g, ' ').trim();
}

function trimToBoundary(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const slice = text.slice(0, Math.max(40, maxChars - 1));
  const lastSentence = Math.max(slice.lastIndexOf('. '), slice.lastIndexOf('! '), slice.lastIndexOf('? '));
  if (lastSentence >= maxChars * 0.55) return slice.slice(0, lastSentence + 1).trim();
  const lastSpace = slice.lastIndexOf(' ');
  return (lastSpace >= maxChars * 0.5 ? slice.slice(0, lastSpace) : slice).trim() + '…';
}

export function packContextPassages(
  hits: RecallHit[],
  budgetCharsInput?: number,
): RecallPackedContext {
  const budgetChars = Math.max(200, Math.min(40_000, budgetCharsInput ?? DEFAULT_CONTEXT_CHARS));
  const candidates: Array<{
    passage: PackedContextPassage;
    rankScore: number;
    norm: string;
    shingles: Set<string>;
  }> = [];

  for (const hit of hits) {
    const verificationState: VerificationState = hit.verificationState ?? (hit.temporal.status === 'superseded' ? 'stale' : 'draft');
    const sourceUri = hit.url ?? (hit.path ? `file://${hit.path}` : `board://${hit.id}`);
    const confidence = hit.confidence ?? Math.min(0.99, Math.max(0.05, hit.score));
    const whyMatched = hit.whyMatched?.length ? hit.whyMatched : hit.matchReason;

    const sourcePassages: RecallPassage[] =
      hit.passages.length > 0
        ? hit.passages
        : hit.summary
          ? [{ passageId: `${hit.id}::summary`, heading: hit.title, locator: 'summary', text: hit.summary, score: hit.lexicalScore, startOffset: null, endOffset: null, sourceUri }]
          : [];

    for (let idx = 0; idx < sourcePassages.length; idx++) {
      const p = sourcePassages[idx];
      const text = p.text.trim();
      if (!text) continue;
      const verBonus = verificationState === 'verified' ? 0.14 : verificationState === 'stale' ? -0.25 : verificationState === 'contradicted' ? -0.15 : 0;
      const rankScore = hit.score * 0.72 + Math.min(1, p.score / 8) * 0.28 + verBonus - idx * 0.04;
      candidates.push({
        rankScore,
        norm: normalizeForDedup(text),
        shingles: textShingles(text),
        passage: {
          passageId: p.passageId,
          itemId: hit.id,
          itemKind: hit.kind,
          title: hit.title,
          sourceUri: p.sourceUri ?? sourceUri,
          sectionHeading: p.heading,
          locator: p.locator,
          startOffset: p.startOffset ?? null,
          endOffset: p.endOffset ?? null,
          text,
          confidence: Number(Math.min(1, Math.max(0, confidence)).toFixed(3)),
          verificationState,
          seenByOwner: hit.seenByOwner,
          whyMatched,
          estimatedTokens: Math.max(1, Math.ceil(text.length / 4)),
        },
      });
    }
  }

  candidates.sort((a, b) => b.rankScore - a.rankScore || a.passage.passageId.localeCompare(b.passage.passageId));

  const kept: PackedContextPassage[] = [];
  const keptMeta: Array<{ norm: string; shingles: Set<string> }> = [];
  let usedChars = 0;
  let dedupedCount = 0;
  let truncated = false;

  for (const cand of candidates) {
    // Deduplicate exact matches, near-identical spans, or strict substrings
    let duplicate = false;
    for (const prev of keptMeta) {
      if (
        cand.norm === prev.norm ||
        (cand.norm.length >= 24 && prev.norm.includes(cand.norm)) ||
        (prev.norm.length >= 24 && cand.norm.includes(prev.norm) && cand.norm.length <= prev.norm.length * 1.15) ||
        shingleJaccard(cand.shingles, prev.shingles) >= 0.65
      ) {
        duplicate = true;
        break;
      }
    }
    if (duplicate) {
      dedupedCount += 1;
      continue;
    }

    const remaining = budgetChars - usedChars;
    if (remaining <= 0) {
      truncated = true;
      break;
    }

    let text = cand.passage.text;
    let endOffset = cand.passage.endOffset;
    if (text.length > remaining) {
      if (remaining < 140 && kept.length > 0) {
        truncated = true;
        continue;
      }
      text = trimToBoundary(text, remaining);
      if (cand.passage.startOffset !== null && endOffset !== null) {
        endOffset = Math.min(endOffset, cand.passage.startOffset + text.length);
      }
      truncated = true;
    }

    kept.push({
      ...cand.passage,
      text,
      endOffset,
      estimatedTokens: Math.max(1, Math.ceil(text.length / 4)),
    });
    keptMeta.push({ norm: cand.norm, shingles: cand.shingles });
    usedChars += text.length;
  }

  return {
    budgetChars,
    usedChars,
    estimatedTokens: Math.ceil(usedChars / 4),
    dedupedCount,
    truncated,
    passages: kept,
  };
}

/* ───────────── Hybrid Retrieval Engine (BM25F/FTS5 + Vector + PPR + RRF) ───────────── */

export interface HybridRetrievalIndexView {
  db: DatabaseSync;
  hasFts5: boolean;
  embedder: EmbeddingProvider;
  ensureFresh(force?: boolean): {
    indexedItems: number;
    indexedPassages: number;
    graphNodes: number;
    graphEdges: number;
    byKind: Partial<Record<KnowledgeLayer, number>>;
    lastSyncedAt: string | null;
  };
  activeGoals(): ActiveGoalRef[];
  matchConcepts(text: string, explicit?: string[]): string[];
}

interface ItemRow {
  id: string;
  kind: KnowledgeLayer;
  title: string;
  summary: string;
  path: string | null;
  url: string | null;
  seen_by_Owner: number;
  is_private: number;
  concepts_json: string;
  tags_json: string;
  aliases_json?: string | null;
  verification_state?: VerificationState | null;
  valid_from: string | null;
  valid_until: string | null;
  superseded_by: string | null;
  temporal_status: TemporalStatus;
  updated_at: string | null;
  indexed_at: string;
  token_count: number;
}

interface PassageRow {
  passage_id: string;
  item_id: string;
  ordinal: number;
  heading: string | null;
  locator: string | null;
  text: string;
  token_count: number;
  start_offset?: number | null;
  end_offset?: number | null;
}

interface EdgeRow {
  from_id: string;
  to_id: string;
  kind: KnowledgeEdgeKind;
  weight: number;
  detail: string | null;
}

interface FieldStatsRow {
  item_id: string;
  title_len: number;
  aliases_len: number;
  headings_len: number;
  claims_len: number;
  body_len: number;
}

function nextPrefix(prefix: string): string {
  const last = prefix.charCodeAt(prefix.length - 1);
  return prefix.slice(0, -1) + String.fromCharCode(last + 1);
}

function parseJsonArray(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}

function recencyFactor(dateIso: string | null, nowMs: number): number {
  if (!dateIso) return 0;
  const t = Date.parse(dateIso);
  if (!Number.isFinite(t)) return 0;
  const ageDays = Math.max(0, (nowMs - t) / 86_400_000);
  // Gentle 60-day half-life: +0.07 max so newer verified facts break ties without hiding classic papers
  return 0.07 * Math.exp(-ageDays / 60);
}

function effectiveVerificationState(row: ItemRow, nowMs: number): VerificationState {
  if (row.temporal_status === 'superseded' || row.verification_state === 'stale') return 'stale';
  if (row.temporal_status === 'disputed' || row.verification_state === 'contradicted') return 'contradicted';
  if (row.valid_until) {
    const until = Date.parse(row.valid_until);
    if (Number.isFinite(until) && until < nowMs) return 'stale';
  }
  if (row.verification_state === 'verified' || row.verification_state === 'draft') {
    return row.verification_state;
  }
  if (row.kind === 'wiki' || row.kind === 'claim' || row.kind === 'concept' || row.kind === 'source') {
    return 'verified';
  }
  return 'draft';
}

function buildFts5Query(analyzed: AnalyzedQuery): string | null {
  const parts = [...new Set([...analyzed.exactTerms, ...analyzed.expandedTerms.slice(0, 6)])]
    .map(t => t.replace(/[^a-z0-9]/g, ''))
    .filter(t => t.length >= 2)
    .slice(0, 14);
  if (!parts.length) return null;
  return parts.map(p => (p.length >= 4 ? `"${p}"*` : `"${p}"`)).join(' OR ');
}

export class HybridRetrievalEngine {
  constructor(
    private readonly index: HybridRetrievalIndexView,
    private readonly now: () => number = Date.now,
  ) {}

  recall(options: RecallOptions, precomputedQueryVector?: Float32Array | null): RecallResponse {
    const startMs = Date.now();
    const indexStats = this.index.ensureFresh(false);
    const db = this.index.db;
    const nowMs = this.now();

    const seenOnly = options.seenOnly === true;
    const includePrivate = options.includePrivate !== false;
    const includeSuperseded = options.includeSuperseded === true;
    const limit = Math.max(1, Math.min(MAX_LIMIT, options.limit ?? DEFAULT_LIMIT));
    const passagesPerHit = Math.max(0, Math.min(5, options.passagesPerHit ?? DEFAULT_PASSAGES_PER_HIT));
    const layerFilter = options.layers?.length ? new Set<KnowledgeLayer>(options.layers) : null;
    const verificationFilter = options.verificationStates?.length ? new Set<VerificationState>(options.verificationStates) : null;
    const projectFilter = options.project ? foldBasic(options.project) : null;
    const wantPack = options.packContext !== false;
    const budgetChars = options.maxContextChars ?? (options.maxContextTokens ? options.maxContextTokens * 4 : DEFAULT_CONTEXT_CHARS);

    const query = (options.query ?? '').trim();
    const analyzed = analyzeQuery(query);
    const explicitConcepts = (options.concepts ?? []).map(c => c.replace(/^concept:/, '').trim()).filter(Boolean);

    // Filter active goals strictly for privacy BEFORE exposing or boosting
    const allActiveGoals = this.index.activeGoals();
    const activeGoals = includePrivate
      ? allActiveGoals
      : allActiveGoals.filter(g => !isCareerText(g.title) && !g.concepts.some(c => isCareerText(c)));
    const activeGoalConcepts = new Set(activeGoals.flatMap(g => g.concepts));

    const totalItems = Math.max(1, indexStats.indexedItems);

    // Load field average lengths for BM25F normalization
    const avgRow = db
      .prepare(
        `SELECT
           COALESCE(AVG(NULLIF(title_len, 0)), 4) as t,
           COALESCE(AVG(NULLIF(aliases_len, 0)), 4) as a,
           COALESCE(AVG(NULLIF(headings_len, 0)), 6) as h,
           COALESCE(AVG(NULLIF(claims_len, 0)), 14) as c,
           COALESCE(AVG(NULLIF(body_len, 0)), 60) as b
         FROM knowledge_os_field_stats`,
      )
      .get() as { t: number; a: number; h: number; c: number; b: number } | undefined;

    const avgFieldLen: Record<IndexedField, number> = {
      title: Math.max(2, avgRow?.t ?? 4),
      aliases: Math.max(2, avgRow?.a ?? 4),
      headings: Math.max(3, avgRow?.h ?? 6),
      claims: Math.max(6, avgRow?.c ?? 14),
      body: Math.max(15, avgRow?.b ?? 60),
    };

    const fieldStatsCache = new Map<string, FieldStatsRow>();
    const fieldStatsStmt = db.prepare(
      'SELECT item_id, title_len, aliases_len, headings_len, claims_len, body_len FROM knowledge_os_field_stats WHERE item_id = ?',
    );
    const getFieldLen = (itemId: string, field: IndexedField): number => {
      let row = fieldStatsCache.get(itemId);
      if (!row) {
        row = fieldStatsStmt.get(itemId) as FieldStatsRow | undefined;
        if (!row) {
          row = {
            item_id: itemId,
            title_len: avgFieldLen.title,
            aliases_len: avgFieldLen.aliases,
            headings_len: avgFieldLen.headings,
            claims_len: avgFieldLen.claims,
            body_len: avgFieldLen.body,
          };
        }
        fieldStatsCache.set(itemId, row);
      }
      switch (field) {
        case 'title': return Math.max(1, row.title_len || avgFieldLen.title);
        case 'aliases': return Math.max(1, row.aliases_len || avgFieldLen.aliases);
        case 'headings': return Math.max(1, row.headings_len || avgFieldLen.headings);
        case 'claims': return Math.max(1, row.claims_len || avgFieldLen.claims);
        case 'body': return Math.max(1, row.body_len || avgFieldLen.body);
      }
    };

    /* ── Stage 1: Column-Weighted BM25F (+ FTS5 when supported) ── */
    const itemBm25f = new Map<string, number>();
    const itemMatchedDirectTerms = new Map<string, Set<string>>();
    const itemMatchedAnyTerms = new Map<string, Set<string>>();
    const itemMatchedFields = new Map<string, Set<IndexedField>>();
    const itemAliasMatched = new Set<string>();

    const exactFieldStmt = db.prepare('SELECT field, item_id, tf FROM knowledge_os_field_terms WHERE term = ?');
    const prefixFieldStmt = db.prepare(
      'SELECT term, field, item_id, tf FROM knowledge_os_field_terms WHERE term >= ? AND term < ? LIMIT 500',
    );

    const scoreQueryUnit = (
      queryTermsToScan: Array<{ term: string; mul: number; directKey: string; isDirect: boolean }>,
    ) => {
      // Group postings per logical query unit so IDF is computed once per concept/term
      const grouped = new Map<string, Array<{ term: string; mul: number; isDirect: boolean }>>();
      for (const u of queryTermsToScan) {
        const list = grouped.get(u.directKey) ?? [];
        list.push({ term: u.term, mul: u.mul, isDirect: u.isDirect });
        grouped.set(u.directKey, list);
      }

      for (const [directKey, variants] of grouped) {
        // Accumulate weighted field pseudo-TF per item for Robertson BM25F
        const pseudoTfByItem = new Map<string, number>();
        const directItemHit = new Set<string>();

        for (const v of variants) {
          const exactRows = exactFieldStmt.all(v.term) as { field: IndexedField; item_id: string; tf: number }[];
          const allRows: { field: IndexedField; item_id: string; tf: number; mul: number }[] = exactRows.map(r => ({
            ...r,
            mul: v.mul,
          }));

          // Prefix match only on direct exact/stem terms of length >= 4
          if (v.isDirect && v.term.length >= 4) {
            const pRows = prefixFieldStmt.all(v.term, nextPrefix(v.term)) as {
              term: string;
              field: IndexedField;
              item_id: string;
              tf: number;
            }[];
            for (const pr of pRows) {
              if (pr.term === v.term) continue;
              // Guard against wildly longer unrelated prefix hits (e.g. "card" -> "cardiovascular")
              if (pr.term.length > v.term.length + 6) continue;
              allRows.push({ field: pr.field, item_id: pr.item_id, tf: pr.tf, mul: v.mul * 0.48 });
            }
          }

          for (const r of allRows) {
            const fw = FIELD_WEIGHTS[r.field] ?? 1.0;
            const fb = FIELD_B[r.field] ?? 0.75;
            const dl = getFieldLen(r.item_id, r.field);
            const avgDl = avgFieldLen[r.field] ?? 10;
            const normTf = (r.tf * fw * r.mul) / (1 - fb + fb * (dl / avgDl));
            pseudoTfByItem.set(r.item_id, Math.max(pseudoTfByItem.get(r.item_id) ?? 0, normTf));

            if (v.isDirect) directItemHit.add(r.item_id);
            let fset = itemMatchedFields.get(r.item_id);
            if (!fset) {
              fset = new Set<IndexedField>();
              itemMatchedFields.set(r.item_id, fset);
            }
            fset.add(r.field);
            if (r.field === 'aliases') itemAliasMatched.add(r.item_id);
          }
        }

        if (pseudoTfByItem.size === 0) continue;
        const df = pseudoTfByItem.size;
        const idf = Math.log(1 + (totalItems - df + 0.5) / (df + 0.5));

        for (const [itemId, ptf] of pseudoTfByItem) {
          const bm25f = idf * ((ptf * (BM25F_K1 + 1)) / (ptf + BM25F_K1));
          itemBm25f.set(itemId, (itemBm25f.get(itemId) ?? 0) + bm25f);

          let anySet = itemMatchedAnyTerms.get(itemId);
          if (!anySet) {
            anySet = new Set<string>();
            itemMatchedAnyTerms.set(itemId, anySet);
          }
          anySet.add(directKey);

          if (directItemHit.has(itemId)) {
            let dSet = itemMatchedDirectTerms.get(itemId);
            if (!dSet) {
              dSet = new Set<string>();
              itemMatchedDirectTerms.set(itemId, dSet);
            }
            dSet.add(directKey);
          }
        }
      }
    };

    const queryScanUnits: Array<{ term: string; mul: number; directKey: string; isDirect: boolean }> = [];
    for (const exact of analyzed.exactTerms) {
      const stem = stemFrEn(exact);
      queryScanUnits.push({ term: exact, mul: 1.0, directKey: exact, isDirect: true });
      if (stem !== exact) {
        queryScanUnits.push({ term: stem, mul: 0.88, directKey: exact, isDirect: true });
      }
      const syns = SYNONYM_MAP.get(exact) ?? SYNONYM_MAP.get(stem);
      if (syns) {
        for (const s of syns) {
          queryScanUnits.push({ term: s, mul: 0.58, directKey: exact, isDirect: false });
        }
      }
    }
    if (queryScanUnits.length > 0) scoreQueryUnit(queryScanUnits);

    // Optional native SQLite FTS5 boost when compiled into runtime SQLite
    let usedFts5 = false;
    if (this.index.hasFts5 && analyzed.exactTerms.length > 0) {
      const ftsQuery = buildFts5Query(analyzed);
      if (ftsQuery) {
        try {
          const ftsRows = db
            .prepare(
              `SELECT item_id, -bm25(knowledge_os_fts, 0.0, 5.0, 3.8, 2.8, 2.5, 1.0) as fts_score
               FROM knowledge_os_fts
               WHERE knowledge_os_fts MATCH ?
               ORDER BY bm25(knowledge_os_fts, 0.0, 5.0, 3.8, 2.8, 2.5, 1.0)
               LIMIT 80`,
            )
            .all(ftsQuery) as { item_id: string; fts_score: number }[];
          usedFts5 = true;
          for (const fr of ftsRows) {
            if (fr.fts_score > 0) {
              itemBm25f.set(fr.item_id, (itemBm25f.get(fr.item_id) ?? 0) + fr.fts_score * 0.45);
            }
          }
        } catch {
          usedFts5 = false;
        }
      }
    }

    /* ── Stage 2: Passage-Level BM25 & Exact Phrase Proximity ── */
    const passageScores = new Map<string, { itemId: string; score: number }>();
    const avgPassageLen = Math.max(
      12,
      (db.prepare('SELECT avg(token_count) as a FROM knowledge_os_passages').get() as { a: number | null })?.a ?? 55,
    );
    const exactPassageTermStmt = db.prepare(
      "SELECT target_id, item_id, weight FROM knowledge_os_terms WHERE term = ? AND target_kind = 'passage'",
    );
    const passageLenStmt = db.prepare('SELECT token_count FROM knowledge_os_passages WHERE passage_id = ?');
    const passageLenCache = new Map<string, number>();
    const getPassageLen = (pid: string): number => {
      const c = passageLenCache.get(pid);
      if (c !== undefined) return c;
      const r = passageLenStmt.get(pid) as { token_count: number } | undefined;
      const v = Math.max(8, r?.token_count ?? avgPassageLen);
      passageLenCache.set(pid, v);
      return v;
    };

    const passageTermsToScan = [
      ...analyzed.exactTerms.map(t => ({ term: t, mul: 1.0 })),
      ...analyzed.stemmedTerms.filter(s => !analyzed.exactTerms.includes(s)).map(t => ({ term: t, mul: 0.82 })),
      ...analyzed.expandedTerms.slice(0, 8).map(t => ({ term: t, mul: 0.52 })),
    ];

    for (const pt of passageTermsToScan) {
      const rows = exactPassageTermStmt.all(pt.term) as { target_id: string; item_id: string; weight: number }[];
      if (!rows.length) continue;
      const docItems = new Set(rows.map(r => r.item_id));
      const idf = Math.log(1 + (totalItems - docItems.size + 0.5) / (docItems.size + 0.5));
      for (const r of rows) {
        const dl = getPassageLen(r.target_id);
        const w = r.weight * pt.mul;
        const bm25 = idf * ((w * (BM25F_K1 + 1)) / (w + BM25F_K1 * (1 - 0.75 + 0.75 * (dl / avgPassageLen))));
        const prev = passageScores.get(r.target_id);
        passageScores.set(r.target_id, { itemId: r.item_id, score: (prev?.score ?? 0) + bm25 });
      }
    }

    const itemPassageBest = new Map<string, number>();
    const passagesByItem = new Map<string, { passageId: string; score: number }[]>();
    for (const [passageId, info] of passageScores) {
      const prev = itemPassageBest.get(info.itemId) ?? 0;
      if (info.score > prev) itemPassageBest.set(info.itemId, info.score);
      const list = passagesByItem.get(info.itemId) ?? [];
      list.push({ passageId, score: info.score });
      passagesByItem.set(info.itemId, list);
    }

    // Apply query term-coverage weighting and reject single-term weak accidental hits on long out-of-scope queries
    const lexicalCombined = new Map<string, number>();
    const termCount = Math.max(1, analyzed.exactTerms.length);
    for (const itemId of new Set([...itemBm25f.keys(), ...itemPassageBest.keys()])) {
      const matchedAnyCount = itemMatchedAnyTerms.get(itemId)?.size ?? 0;
      const directCov = (itemMatchedDirectTerms.get(itemId)?.size ?? 0) / termCount;
      const anyCov = matchedAnyCount / termCount;
      const bm25fVal = itemBm25f.get(itemId) ?? 0;
      const passageVal = itemPassageBest.get(itemId) ?? 0;
      // Avoid double-counting body passage hits on top of BM25F (which already weights title > aliases > headings > claims > body)
      const base = bm25fVal > 0 ? bm25fVal + passageVal * 0.08 : passageVal * 0.55;
      // On a 4+ word query, a single isolated word with no passage support and weak BM25F is almost always out-of-scope noise (e.g. "swimming ... rules" matching "precision rule")
      if (termCount >= 4 && matchedAnyCount <= 1 && !itemPassageBest.has(itemId) && base < 5.5) {
        continue;
      }
      const coverageMul = 0.52 + 0.28 * anyCov + 0.20 * directCov;
      if (base > 0) lexicalCombined.set(itemId, base * coverageMul);
    }

    /* ── Stage 3: Dense Vector Cosine Similarity ── */
    const vectorScores = new Map<string, number>();
    let queryVec: Float32Array | null = precomputedQueryVector ?? null;
    if (!queryVec && query && this.index.embedder.embedSync) {
      queryVec = this.index.embedder.embedSync(query);
    }
    if (queryVec && queryVec.length > 0) {
      const vecRows = (
        includePrivate
          ? db.prepare('SELECT v.item_id, v.vector FROM knowledge_os_vectors v WHERE v.provider_id = ?').all(this.index.embedder.id)
          : db
              .prepare(
                `SELECT v.item_id, v.vector
                 FROM knowledge_os_vectors v
                 JOIN knowledge_os_items i ON i.id = v.item_id
                 WHERE v.provider_id = ? AND i.is_private = 0`,
              )
              .all(this.index.embedder.id)
      ) as { item_id: string; vector: Uint8Array }[];

      for (const vr of vecRows) {
        const vec = deserializeVector(vr.vector);
        const sim = cosineSimilarity(queryVec, vec);
        if (sim >= VECTOR_MIN_COSINE) {
          vectorScores.set(vr.item_id, sim);
        }
      }
    }

    /* ── Concept Matching & Seed Preparation ── */
    const autoMatchedConceptsRaw = this.index.matchConcepts(query, explicitConcepts);
    const autoMatchedConcepts = includePrivate
      ? autoMatchedConceptsRaw
      : autoMatchedConceptsRaw.filter(cid => !isCareerText(cid));

    // Fetch preliminary item rows to verify privacy before seeding PPR
    const preSeedIds = new Set<string>([
      ...lexicalCombined.keys(),
      ...vectorScores.keys(),
      ...autoMatchedConcepts.map(c => `concept:${c}`),
    ]);
    const preItems = this.fetchItems([...preSeedIds]);

    const seedWeights = new Map<string, number>();
    const sortedLexSeeds = [...lexicalCombined.entries()]
      .filter(([id]) => {
        const row = preItems.get(id);
        return !row || includePrivate || row.is_private === 0;
      })
      .sort((a, b) => b[1] - a[1])
      .slice(0, 30);

    const maxLexSeed = sortedLexSeeds[0]?.[1] ?? 1;
    for (const [id, sc] of sortedLexSeeds) {
      seedWeights.set(id, sc / maxLexSeed);
    }

    // Add strong vector-only seeds when they cross high similarity threshold
    const sortedVecSeeds = [...vectorScores.entries()]
      .filter(([id, sim]) => sim >= VECTOR_SOLO_GATE && (!preItems.get(id) || includePrivate || preItems.get(id)!.is_private === 0))
      .sort((a, b) => b[1] - a[1])
      .slice(0, 12);
    for (const [id, sim] of sortedVecSeeds) {
      seedWeights.set(id, Math.max(seedWeights.get(id) ?? 0, sim * 0.85));
    }

    for (const cid of autoMatchedConcepts) {
      const nodeId = `concept:${cid}`;
      const row = preItems.get(nodeId);
      if (row && !includePrivate && row.is_private === 1) continue;
      seedWeights.set(nodeId, Math.max(seedWeights.get(nodeId) ?? 0, 1.0));
    }

    // Empty query + no explicit concepts => seed from active goals
    const isEmptyQuery = !query && explicitConcepts.length === 0;
    if (isEmptyQuery && seedWeights.size === 0 && activeGoals.length > 0) {
      for (const g of activeGoals) {
        seedWeights.set(g.id, 1.0);
        for (const c of g.concepts) seedWeights.set(`concept:${c}`, 0.8);
      }
    }

    // Out-of-scope / negative query abstention gate:
    // If the user asked a real non-empty query and ZERO lexical/concept/strong-vector seeds matched, return empty cleanly!
    if (!isEmptyQuery && seedWeights.size === 0) {
      return {
        query,
        reindexedAt: indexStats.lastSyncedAt,
        retrievalEngine: usedFts5 ? 'fts5+rrf' : 'bm25f+rrf',
        stats: { ...indexStats, elapsedMs: Date.now() - startMs },
        activeGoals,
        matchedConcepts: [],
        hits: [],
        ...(wantPack
          ? {
              packedContext: {
                budgetChars,
                usedChars: 0,
                estimatedTokens: 0,
                dedupedCount: 0,
                truncated: false,
                passages: [],
              },
            }
          : {}),
        alerts: [],
        graphContext: [],
      };
    }

    /* ── Stage 4: HippoRAG-2 Personalized PageRank (Privacy-Isolated!) ── */
    const { pprScores, hopDistance, viaConcepts, graphEdges } = this.runPersonalizedPageRank(seedWeights, includePrivate);

    /* ── Stage 5: Reciprocal Rank Fusion (RRF) + Verification/Recency + Phrase Boost ── */
    const candidateIds = new Set<string>([
      ...lexicalCombined.keys(),
      ...pprScores.keys(),
      ...[...vectorScores.entries()].filter(([, s]) => s >= VECTOR_SOLO_GATE).map(([id]) => id),
    ]);

    const itemsById = this.fetchItems([...candidateIds]);

    // Build privacy-clean ranked lists for RRF
    const isVisible = (id: string): boolean => {
      const row = itemsById.get(id);
      if (!row) return false;
      if (!includePrivate && row.is_private === 1) return false;
      return true;
    };

    const bm25fRank = new Map<string, number>();
    [...itemBm25f.entries()]
      .filter(([id]) => isVisible(id))
      .sort((a, b) => b[1] - a[1])
      .forEach(([id], i) => bm25fRank.set(id, i + 1));

    const passageRank = new Map<string, number>();
    [...itemPassageBest.entries()]
      .filter(([id]) => isVisible(id))
      .sort((a, b) => b[1] - a[1])
      .forEach(([id], i) => passageRank.set(id, i + 1));

    const vectorRank = new Map<string, number>();
    [...vectorScores.entries()]
      .filter(([id]) => isVisible(id))
      .sort((a, b) => b[1] - a[1])
      .forEach(([id], i) => vectorRank.set(id, i + 1));

    const pprRank = new Map<string, number>();
    [...pprScores.entries()]
      .filter(([id]) => isVisible(id))
      .sort((a, b) => b[1] - a[1])
      .forEach(([id], i) => pprRank.set(id, i + 1));

    const maxLex = Math.max(1e-6, ...[...lexicalCombined.values(), 1e-6]);
    const maxPpr = Math.max(1e-6, ...[...pprScores.values(), 1e-6]);
    const maxRrfTheoretical = 1.8 / (RRF_K + 1) + 0.35 / (RRF_K + 1) + 0.7 / (RRF_K + 1) + 0.85 / (RRF_K + 1);

    // Preload open contradiction edges pointing to/from candidates so verification state reflects graph contradictions too
    const contradictedItemIds = new Set<string>();
    for (const e of graphEdges) {
      if (e.kind === 'contradicts') {
        const a = itemsById.get(e.from_id);
        const b = itemsById.get(e.to_id);
        if (!includePrivate && (a?.is_private === 1 || b?.is_private === 1)) continue;
        contradictedItemIds.add(e.to_id);
      }
    }

    const hits: RecallHit[] = [];
    const alerts: TemporalAlert[] = [];
    const alertSeen = new Set<string>();

    for (const itemId of candidateIds) {
      const row = itemsById.get(itemId);
      if (!row) continue;
      if (!includePrivate && row.is_private === 1) continue;
      if (seenOnly && row.seen_by_Owner !== 1) continue;
      if (layerFilter && !layerFilter.has(row.kind)) continue;

      let verState = effectiveVerificationState(row, nowMs);
      if (verState !== 'stale' && contradictedItemIds.has(row.id) && row.verification_state === 'contradicted') {
        verState = 'contradicted';
      }
      if (verificationFilter && !verificationFilter.has(verState)) continue;

      const concepts = parseJsonArray(row.concepts_json).filter(c => includePrivate || !isCareerText(c));
      const tags = parseJsonArray(row.tags_json).filter(t => includePrivate || !isCareerText(t));
      const aliases = parseJsonArray(row.aliases_json).filter(a => includePrivate || !isCareerText(a));

      const rawLex = lexicalCombined.get(itemId) ?? 0;
      const rawPpr = pprScores.get(itemId) ?? 0;
      const normLex = rawLex > 0 ? rawLex / maxLex : 0;
      const normPpr = rawPpr > 0 ? rawPpr / maxPpr : 0;
      const vecSim = vectorScores.get(itemId) ?? 0;
      const hasPassageHit = (itemPassageBest.get(itemId) ?? 0) > 0;
      const hops = hopDistance.get(itemId) ?? (rawLex > 0 || vecSim >= VECTOR_SOLO_GATE ? 0 : 2);

      // Weighted RRF score (BM25F column-weighted ranker is primary; passage density refines body matches)
      let rrfRaw = 0;
      const rBm = bm25fRank.get(itemId);
      const rPa = passageRank.get(itemId);
      const rVe = vectorRank.get(itemId);
      const rPp = pprRank.get(itemId);
      if (rBm !== undefined) rrfRaw += 1.8 / (RRF_K + rBm);
      if (rPa !== undefined) rrfRaw += 0.35 / (RRF_K + rPa);
      if (rVe !== undefined) rrfRaw += 0.7 / (RRF_K + rVe);
      if (rPp !== undefined) rrfRaw += 0.85 / (RRF_K + rPp);
      const normRrf = rrfRaw / maxRrfTheoretical;

      // Explicit column-hierarchy bonus (title > aliases/tags > headings > verified claims > body)
      const fMatched = itemMatchedFields.get(itemId);
      const fieldHierarchyBonus = fMatched?.has('title')
        ? 0.14
        : fMatched?.has('aliases')
          ? 0.09
          : fMatched?.has('headings')
            ? 0.05
            : fMatched?.has('claims')
              ? 0.025
              : 0;

      // Exact phrase / ordered bigram proximity check in title + aliases + summary
      let phraseBonus = 0;
      if (analyzed.phrases.length > 0) {
        const hayTitle = foldBasic(`${row.title} ${aliases.join(' ')}`);
        const haySummary = foldBasic(row.summary);
        let phraseHits = 0;
        for (const ph of analyzed.phrases) {
          if (hayTitle.includes(ph)) phraseHits += 1.5;
          else if (haySummary.includes(ph)) phraseHits += 0.7;
        }
        phraseBonus = Math.min(0.2, phraseHits * 0.08);
      }

      // Exact concept match bonus
      const conceptOverlap = concepts.filter(c => autoMatchedConcepts.includes(c));
      const conceptBonus = conceptOverlap.length > 0 ? Math.min(0.18, 0.09 * conceptOverlap.length) : 0;

      // Active goal & project alignment boost (applied only to genuinely relevant candidates!)
      let goalBoost = 0;
      if (concepts.some(c => activeGoalConcepts.has(c))) goalBoost += 0.1;
      if (row.kind === 'goal') goalBoost += 0.08;
      if (projectFilter && (tags.some(t => foldBasic(t) === projectFilter) || foldBasic(row.title).includes(projectFilter))) {
        goalBoost += 0.14;
      }

      // Out-of-scope relevance floor per item when query is non-empty
      if (!isEmptyQuery) {
        const hasLex = rawLex > 0;
        const hasConcept = conceptOverlap.length > 0;
        const hasStrongVec = vecSim >= VECTOR_SOLO_GATE;
        const hasStrongHop = hops <= 2 && normPpr >= 0.09;
        if (!hasLex && !hasConcept && !hasStrongVec && !hasStrongHop) continue;
      }

      // Hybrid score combining RRF + calibrated lexical/vector/graph magnitudes + boosts
      const layerMul = LAYER_WEIGHT[row.kind] ?? 1.0;
      const verMul =
        verState === 'stale' && includeSuperseded
          ? 0.72
          : VERIFICATION_MULTIPLIER[verState];

      const recency = recencyFactor(row.updated_at ?? row.valid_from, nowMs);
      const rawCombined =
        normRrf * 0.42 +
        normLex * 0.32 +
        vecSim * 0.12 +
        normPpr * 0.16 +
        fieldHierarchyBonus +
        phraseBonus +
        conceptBonus +
        goalBoost +
        recency;

      const score = rawCombined * layerMul * verMul;
      if (score < 0.05) continue;

      // Emit stale/superseded temporal alerts
      if (row.temporal_status === 'superseded' || verState === 'stale') {
        const supItem = row.superseded_by
          ? itemsById.get(row.superseded_by) ?? this.fetchItems([row.superseded_by]).get(row.superseded_by)
          : null;
        const supSafe = supItem && (includePrivate || supItem.is_private === 0) ? supItem : null;
        const alertKey = `sup:${row.id}`;
        if (!alertSeen.has(alertKey) && (normLex > 0.14 || normPpr > 0.2 || vecSim >= VECTOR_SOLO_GATE)) {
          alertSeen.add(alertKey);
          alerts.push({
            kind: 'superseded',
            itemId: row.id,
            title: row.title,
            relatedId: supSafe?.id ?? (includePrivate ? row.superseded_by : null),
            relatedTitle: supSafe?.title ?? null,
            detail: supSafe
              ? `Superseded by "${supSafe.title}". Prefer the newer entry.`
              : 'Marked as stale or superseded.',
            at: row.valid_until ?? row.updated_at,
          });
        }
      }

      // Build structured matchReason & LLM-friendly whyMatched explanations
      const matchReason: RecallMatchReason[] = [];
      const whyMatched: string[] = [];
      const matchedFields = itemMatchedFields.get(itemId);
      const matchedTermsList = [...(itemMatchedAnyTerms.get(itemId) ?? [])].slice(0, 4);

      if (itemBm25f.has(itemId)) {
        matchReason.push('lexical');
        const fieldsLabel = matchedFields ? [...matchedFields].join('/') : 'text';
        whyMatched.push(`${usedFts5 ? 'FTS5+BM25F' : 'BM25F'} ${fieldsLabel} match [${matchedTermsList.join(', ')}]`);
      }
      if (itemAliasMatched.has(itemId)) {
        matchReason.push('alias');
        whyMatched.push('alias/tag match');
      }
      if (phraseBonus > 0) {
        matchReason.push('phrase');
        whyMatched.push('exact phrase proximity');
      }
      if (hasPassageHit) {
        matchReason.push('passage');
        whyMatched.push('verbatim passage match');
      }
      if (vecSim >= VECTOR_MIN_COSINE) {
        matchReason.push('vector');
        whyMatched.push(`semantic vector similarity ${vecSim.toFixed(2)}`);
      }
      if (hops > 0 && normPpr > 0.05) {
        matchReason.push('graph-hop');
        const via = viaConcepts.get(itemId) ?? [];
        whyMatched.push(via.length ? `${hops}-hop graph via ${via.join(', ')}` : `${hops}-hop graph link`);
      }
      if (conceptOverlap.length > 0) {
        matchReason.push('concept-match');
        whyMatched.push(`concept [${conceptOverlap.slice(0, 3).join(', ')}]`);
      }
      if (verState === 'verified' && row.kind === 'claim') {
        matchReason.push('verified-claim');
        whyMatched.push('verified verbatim claim');
      } else if (verState === 'verified') {
        whyMatched.push('verified entry boost');
      } else if (verState === 'stale') {
        whyMatched.push('penalized: stale/superseded');
      } else if (verState === 'contradicted') {
        whyMatched.push('penalized: contradicted');
      }
      if (goalBoost > 0) {
        matchReason.push('goal-aligned');
        whyMatched.push('aligned with active goal');
      }

      const confidence = Math.min(0.99, Math.max(0.05, score / 1.15));

      hits.push({
        id: row.id,
        kind: row.kind,
        title: row.title,
        summary: row.summary,
        path: row.path,
        url: row.url,
        seenByOwner: row.seen_by_Owner === 1,
        private: row.is_private === 1,
        concepts,
        tags,
        aliases,
        verificationState: verState,
        confidence: Number(confidence.toFixed(3)),
        score: Number(score.toFixed(4)),
        lexicalScore: Number(normLex.toFixed(4)),
        vectorScore: Number(vecSim.toFixed(4)),
        rrfScore: Number(normRrf.toFixed(4)),
        graphScore: Number(normPpr.toFixed(4)),
        goalBoost: Number(goalBoost.toFixed(4)),
        matchReason,
        whyMatched,
        hopsFromSeed: hops,
        viaConcepts: (viaConcepts.get(itemId) ?? []).filter(c => includePrivate || !isCareerText(c)),
        temporal: {
          validFrom: row.valid_from,
          validUntil: row.valid_until,
          ingestedAt: row.indexed_at,
          supersededBy: row.superseded_by && (includePrivate || itemsById.get(row.superseded_by)?.is_private !== 1)
            ? row.superseded_by
            : null,
          status: row.temporal_status,
        },
        passages: [],
        updatedAt: row.updated_at,
      });
    }

    hits.sort((a, b) => b.score - a.score || a.hopsFromSeed - b.hopsFromSeed || a.id.localeCompare(b.id));
    const topHits = hits.slice(0, limit);

    // Hydrate top hits with verbatim grounded passages (including exact offsets & sourceUri)
    if (passagesPerHit > 0 && topHits.length > 0) {
      const passageByIdStmt = db.prepare(
        'SELECT passage_id, item_id, ordinal, heading, locator, text, token_count, start_offset, end_offset FROM knowledge_os_passages WHERE passage_id = ?',
      );
      const leadPassageStmt = db.prepare(
        'SELECT passage_id, item_id, ordinal, heading, locator, text, token_count, start_offset, end_offset FROM knowledge_os_passages WHERE item_id = ? ORDER BY ordinal LIMIT ?',
      );
      for (const hit of topHits) {
        const sourceUri = hit.url ?? (hit.path ? `file://${hit.path}` : `board://${hit.id}`);
        const matched = (passagesByItem.get(hit.id) ?? []).sort((a, b) => b.score - a.score).slice(0, passagesPerHit);
        const out: RecallPassage[] = [];
        for (const m of matched) {
          const p = passageByIdStmt.get(m.passageId) as PassageRow | undefined;
          if (p) {
            out.push({
              passageId: p.passage_id,
              heading: p.heading,
              locator: p.locator,
              text: p.text,
              score: Number(m.score.toFixed(3)),
              startOffset: p.start_offset ?? null,
              endOffset: p.end_offset ?? null,
              sourceUri,
            });
          }
        }
        if (out.length === 0) {
          const lead = leadPassageStmt.all(hit.id, Math.min(1, passagesPerHit)) as unknown as PassageRow[];
          for (const p of lead) {
            out.push({
              passageId: p.passage_id,
              heading: p.heading,
              locator: p.locator,
              text: p.text,
              score: 0,
              startOffset: p.start_offset ?? null,
              endOffset: p.end_offset ?? null,
              sourceUri,
            });
          }
        }
        hit.passages = out;
      }
    }

    // Hydrate independent reading context between raw sources and explainer artifacts
    if (topHits.length > 0) {
      const outExplainStmt = db.prepare(
        `SELECT i.id, i.kind, i.title, i.seen_by_Owner, i.is_private
         FROM knowledge_os_edges e
         JOIN knowledge_os_items i ON i.id = e.to_id
         WHERE e.from_id = ? AND e.kind IN ('explains', 'derived-from')`,
      );
      const inExplainStmt = db.prepare(
        `SELECT i.id, i.kind, i.title, i.seen_by_Owner, i.is_private
         FROM knowledge_os_edges e
         JOIN knowledge_os_items i ON i.id = e.from_id
         WHERE e.to_id = ? AND e.kind IN ('explains', 'derived-from')`,
      );
      for (const hit of topHits) {
        const linked: LinkedReadingContext[] = [];
        const seenLink = new Set<string>();
        const outRows = outExplainStmt.all(hit.id) as unknown as {
          id: string; kind: KnowledgeLayer; title: string; seen_by_Owner: number; is_private: number;
        }[];
        for (const r of outRows) {
          if (!includePrivate && r.is_private === 1) continue;
          const key = `explains:${r.id}`;
          if (seenLink.has(key)) continue;
          seenLink.add(key);
          linked.push({ id: r.id, kind: r.kind, title: r.title, relation: 'explains', seenByOwner: r.seen_by_Owner === 1 });
        }
        const inRows = inExplainStmt.all(hit.id) as unknown as {
          id: string; kind: KnowledgeLayer; title: string; seen_by_Owner: number; is_private: number;
        }[];
        for (const r of inRows) {
          if (!includePrivate && r.is_private === 1) continue;
          const key = `explained-by:${r.id}`;
          if (seenLink.has(key)) continue;
          seenLink.add(key);
          linked.push({ id: r.id, kind: r.kind, title: r.title, relation: 'explained-by', seenByOwner: r.seen_by_Owner === 1 });
        }
        if (linked.length > 0) hit.linkedReading = linked;
      }
    }

    // Surface contradiction alerts connected to top hits (strictly privacy-guarded)
    const topIds = new Set(topHits.map(h => h.id));
    for (const edge of graphEdges) {
      if (edge.kind !== 'contradicts') continue;
      if (!topIds.has(edge.from_id) && !topIds.has(edge.to_id)) continue;
      const fromItem = itemsById.get(edge.from_id) ?? this.fetchItems([edge.from_id]).get(edge.from_id);
      const toItem = itemsById.get(edge.to_id) ?? this.fetchItems([edge.to_id]).get(edge.to_id);
      if (!includePrivate && (fromItem?.is_private === 1 || toItem?.is_private === 1)) continue;
      if (!includePrivate && edge.detail && isCareerText(edge.detail)) continue;
      const alertKey = `contra:${[edge.from_id, edge.to_id].sort().join('|')}`;
      if (alertSeen.has(alertKey)) continue;
      alertSeen.add(alertKey);
      alerts.push({
        kind: 'contradiction',
        itemId: edge.from_id,
        title: fromItem?.title ?? edge.from_id,
        relatedId: edge.to_id,
        relatedTitle: toItem?.title ?? edge.to_id,
        detail: edge.detail || 'Recorded disagreement/contradiction between sources.',
        at: fromItem?.updated_at ?? null,
      });
    }

    // Build matchedConcepts summary (privacy-safe)
    const matchedConcepts = this.buildMatchedConcepts(topHits, autoMatchedConcepts, itemsById, pprScores, includePrivate);

    // Filter graphContext to visible non-private nodes only
    const visibleNodeIds = new Set<string>([...topIds, ...matchedConcepts.map(c => `concept:${c.id}`)]);
    const graphContext: GraphContextEdge[] = [];
    for (const e of graphEdges) {
      if (!visibleNodeIds.has(e.from_id) || !visibleNodeIds.has(e.to_id)) continue;
      if (!includePrivate) {
        const a = itemsById.get(e.from_id);
        const b = itemsById.get(e.to_id);
        if (a?.is_private === 1 || b?.is_private === 1) continue;
      }
      graphContext.push({ from: e.from_id, to: e.to_id, kind: e.kind, weight: e.weight });
      if (graphContext.length >= 40) break;
    }

    const packedContext = wantPack ? packContextPassages(topHits, budgetChars) : undefined;

    return {
      query,
      reindexedAt: indexStats.lastSyncedAt,
      retrievalEngine: usedFts5 ? 'fts5+rrf' : 'bm25f+rrf',
      stats: { ...indexStats, elapsedMs: Date.now() - startMs },
      activeGoals,
      matchedConcepts,
      hits: topHits,
      ...(packedContext ? { packedContext } : {}),
      alerts,
      graphContext,
    };
  }

  /** Async recall variant that supports remote/API EmbeddingProviders (OpenAI, Ollama, etc.). */
  async recallAsync(options: RecallOptions): Promise<RecallResponse> {
    const q = (options.query ?? '').trim();
    let vec: Float32Array | null = null;
    if (q && this.index.embedder.embed) {
      try {
        vec = await this.index.embedder.embed(q);
      } catch {
        vec = this.index.embedder.embedSync ? this.index.embedder.embedSync(q) : null;
      }
    }
    return this.recall(options, vec);
  }

  private runPersonalizedPageRank(
    seedWeights: Map<string, number>,
    includePrivate: boolean,
  ): {
    pprScores: Map<string, number>;
    hopDistance: Map<string, number>;
    viaConcepts: Map<string, string[]>;
    graphEdges: EdgeRow[];
  } {
    const pprScores = new Map<string, number>();
    const hopDistance = new Map<string, number>();
    const viaConcepts = new Map<string, string[]>();
    if (seedWeights.size === 0) return { pprScores, hopDistance, viaConcepts, graphEdges: [] };

    const seedIds = [...seedWeights.keys()];
    for (const s of seedIds) hopDistance.set(s, 0);

    const edges = this.loadNeighborhoodEdges(seedIds, 2, MAX_GRAPH_NODES * 4, includePrivate);
    const adj = new Map<string, { to: string; weight: number; kind: KnowledgeEdgeKind }[]>();
    const nodes = new Set<string>(seedIds);

    const pushAdj = (u: string, v: string, weight: number, kind: KnowledgeEdgeKind) => {
      if (nodes.size >= MAX_GRAPH_NODES && (!nodes.has(u) || !nodes.has(v))) return;
      nodes.add(u);
      nodes.add(v);
      const list = adj.get(u) ?? [];
      list.push({ to: v, weight, kind });
      adj.set(u, list);
    };

    for (const e of edges) {
      const w = (EDGE_WEIGHT[e.kind] ?? 1.0) * Math.max(0.1, e.weight);
      pushAdj(e.from_id, e.to_id, w, e.kind);
      pushAdj(e.to_id, e.from_id, w * 0.85, e.kind);
    }

    const queue = [...seedIds];
    for (let qi = 0; qi < queue.length; qi++) {
      const u = queue[qi];
      const d = hopDistance.get(u) ?? 0;
      if (d >= 2) continue;
      for (const nb of adj.get(u) ?? []) {
        if (!hopDistance.has(nb.to)) {
          hopDistance.set(nb.to, d + 1);
          queue.push(nb.to);
        }
        if (u.startsWith('concept:') && nb.to !== u) {
          const conceptId = u.slice('concept:'.length);
          const via = viaConcepts.get(nb.to) ?? [];
          if (!via.includes(conceptId) && via.length < 4) {
            via.push(conceptId);
            viaConcepts.set(nb.to, via);
          }
        }
      }
    }

    let seedSum = 0;
    for (const w of seedWeights.values()) seedSum += w;
    if (seedSum <= 0) return { pprScores, hopDistance, viaConcepts, graphEdges: edges };

    const p = new Map<string, number>();
    for (const [id, w] of seedWeights) p.set(id, w / seedSum);

    const outSum = new Map<string, number>();
    for (const [u, list] of adj) {
      let s = 0;
      for (const nb of list) s += nb.weight;
      outSum.set(u, s);
    }

    let rank = new Map<string, number>(p);
    for (let iter = 0; iter < PPR_ITERATIONS; iter++) {
      const next = new Map<string, number>();
      for (const [id, pv] of p) next.set(id, PPR_ALPHA * pv);
      for (const [u, score] of rank) {
        if (score < 1e-7) continue;
        const list = adj.get(u);
        const totalW = outSum.get(u) ?? 0;
        if (!list || totalW <= 0) {
          for (const [id, pv] of p) next.set(id, (next.get(id) ?? 0) + (1 - PPR_ALPHA) * score * pv);
          continue;
        }
        const share = ((1 - PPR_ALPHA) * score) / totalW;
        for (const nb of list) {
          next.set(nb.to, (next.get(nb.to) ?? 0) + share * nb.weight);
        }
      }
      rank = next;
    }

    for (const [id, score] of rank) {
      if (score > 1e-4) pprScores.set(id, score);
    }

    return { pprScores, hopDistance, viaConcepts, graphEdges: edges };
  }

  private loadNeighborhoodEdges(seeds: string[], hops: number, maxEdges: number, includePrivate: boolean): EdgeRow[] {
    if (!seeds.length) return [];
    const db = this.index.db;
    const visited = new Set<string>(seeds);
    let frontier = [...seeds];
    const edgeMap = new Map<string, EdgeRow>();

    // When includePrivate is false, NEVER traverse edges touching a private node!
    const outStmt = includePrivate
      ? db.prepare('SELECT from_id, to_id, kind, weight, detail FROM knowledge_os_edges WHERE from_id = ? LIMIT 80')
      : db.prepare(
          `SELECT e.from_id, e.to_id, e.kind, e.weight, e.detail
           FROM knowledge_os_edges e
           LEFT JOIN knowledge_os_items fi ON fi.id = e.from_id
           LEFT JOIN knowledge_os_items ti ON ti.id = e.to_id
           WHERE e.from_id = ? AND COALESCE(fi.is_private, 0) = 0 AND COALESCE(ti.is_private, 0) = 0
           LIMIT 80`,
        );

    const inStmt = includePrivate
      ? db.prepare('SELECT from_id, to_id, kind, weight, detail FROM knowledge_os_edges WHERE to_id = ? LIMIT 80')
      : db.prepare(
          `SELECT e.from_id, e.to_id, e.kind, e.weight, e.detail
           FROM knowledge_os_edges e
           LEFT JOIN knowledge_os_items fi ON fi.id = e.from_id
           LEFT JOIN knowledge_os_items ti ON ti.id = e.to_id
           WHERE e.to_id = ? AND COALESCE(fi.is_private, 0) = 0 AND COALESCE(ti.is_private, 0) = 0
           LIMIT 80`,
        );

    for (let h = 0; h < hops && frontier.length > 0 && edgeMap.size < maxEdges; h++) {
      const nextFrontier: string[] = [];
      for (const node of frontier) {
        if (edgeMap.size >= maxEdges) break;
        const outRows = outStmt.all(node) as unknown as EdgeRow[];
        const inRows = inStmt.all(node) as unknown as EdgeRow[];
        for (const e of [...outRows, ...inRows]) {
          const key = `${e.from_id}|${e.to_id}|${e.kind}`;
          if (!edgeMap.has(key)) edgeMap.set(key, e);
          const other = e.from_id === node ? e.to_id : e.from_id;
          if (!visited.has(other) && visited.size < MAX_GRAPH_NODES) {
            visited.add(other);
            nextFrontier.push(other);
          }
        }
      }
      frontier = nextFrontier.slice(0, 120);
    }

    return [...edgeMap.values()];
  }

  private fetchItems(ids: string[]): Map<string, ItemRow> {
    const out = new Map<string, ItemRow>();
    if (!ids.length) return out;
    const stmt = this.index.db.prepare('SELECT * FROM knowledge_os_items WHERE id = ?');
    for (const id of ids) {
      const row = stmt.get(id) as ItemRow | undefined;
      if (row) out.set(id, row);
    }
    return out;
  }

  private buildMatchedConcepts(
    topHits: RecallHit[],
    explicit: string[],
    itemsById: Map<string, ItemRow>,
    pprScores: Map<string, number>,
    includePrivate: boolean,
  ): MatchedConceptSummary[] {
    const conceptScores = new Map<string, number>();
    for (const c of explicit) {
      if (includePrivate || !isCareerText(c)) conceptScores.set(c, (conceptScores.get(c) ?? 0) + 1.0);
    }
    for (const hit of topHits) {
      if (hit.kind === 'concept') {
        const cid = hit.id.replace(/^concept:/, '');
        if (includePrivate || !isCareerText(cid)) conceptScores.set(cid, (conceptScores.get(cid) ?? 0) + hit.score);
      }
      for (const c of hit.concepts) {
        if (includePrivate || !isCareerText(c)) conceptScores.set(c, (conceptScores.get(c) ?? 0) + hit.score * 0.45);
      }
    }
    for (const [id, score] of pprScores) {
      if (id.startsWith('concept:')) {
        const cid = id.slice('concept:'.length);
        if (includePrivate || !isCareerText(cid)) conceptScores.set(cid, (conceptScores.get(cid) ?? 0) + score);
      }
    }

    const db = this.index.db;
    const wikiLookup = (
      includePrivate
        ? db.prepare("SELECT id, concepts_json FROM knowledge_os_items WHERE kind = 'wiki'").all()
        : db.prepare("SELECT id, concepts_json FROM knowledge_os_items WHERE kind = 'wiki' AND is_private = 0").all()
    ) as { id: string; concepts_json: string }[];

    const wikiByConcept = new Map<string, string>();
    for (const w of wikiLookup) {
      const slug = w.id.replace(/^wiki:/, '');
      wikiByConcept.set(slug, w.id);
      for (const c of parseJsonArray(w.concepts_json)) {
        if (!wikiByConcept.has(c)) wikiByConcept.set(c, w.id);
      }
    }

    const results: MatchedConceptSummary[] = [];
    for (const [cid, score] of [...conceptScores.entries()].sort((a, b) => b[1] - a[1])) {
      const conceptRow = itemsById.get(`concept:${cid}`) ?? this.fetchItems([`concept:${cid}`]).get(`concept:${cid}`);
      if (!includePrivate && conceptRow?.is_private === 1) continue;
      if (!includePrivate && conceptRow && isCareerText(conceptRow.title)) continue;
      const wikiId = wikiByConcept.get(cid) ?? null;
      results.push({
        id: cid,
        title: conceptRow?.title ?? cid,
        score: Number(score.toFixed(3)),
        hasWikiEntry: wikiId !== null,
        wikiId,
      });
      if (results.length >= 8) break;
    }
    return results;
  }
}
