import type {
  GraphContextEdge,
  KnowledgeEdgeKind,
  KnowledgeGraphView,
  KnowledgeLayer,
  RecallOptions,
  RecallResponse,
} from '../shared/knowledge-os';
import { isCareerText } from '../shared/private-text';
import type { KnowledgeIndex } from './knowledge-index';
import { HybridRetrievalEngine } from './knowledge-retrieval';

/*
 * KnowledgeRecall facade over La Régie's 50x HybridRetrievalEngine.
 *
 * Delegates recall() and recallAsync() to HybridRetrievalEngine (SQLite BM25F/FTS5 +
 * Bilingual FR/EN Stemming & Synonym Expansion + Dense Vector Similarity + HippoRAG-2 PPR +
 * Reciprocal Rank Fusion + Verification-State Boost + Context-Budgeted Passage Packer)
 * and provides the privacy-hardened local neighborhood graph() view.
 */

const MAX_GRAPH_NODES = 650;

interface ItemRow {
  id: string;
  kind: KnowledgeLayer;
  title: string;
  seen_by_Owner: number;
  is_private: number;
  concepts_json: string;
}

interface EdgeRow {
  from_id: string;
  to_id: string;
  kind: KnowledgeEdgeKind;
  weight: number;
  detail: string | null;
}

function parseJsonArray(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}

export class KnowledgeRecall {
  private readonly engine: HybridRetrievalEngine;

  constructor(private readonly index: KnowledgeIndex, private readonly now: () => number = Date.now) {
    this.engine = new HybridRetrievalEngine(index, now);
  }

  recall(options: RecallOptions): RecallResponse {
    return this.engine.recall(options);
  }

  async recallAsync(options: RecallOptions): Promise<RecallResponse> {
    return this.engine.recallAsync(options);
  }

  /** Returns a local neighborhood subgraph around a node (or top hub concepts when center is omitted). */
  graph(centerId: string | null, limit = 40, includePrivate = true): KnowledgeGraphView {
    this.index.ensureFresh(false);
    const db = this.index.db;
    const cap = Math.max(5, Math.min(120, limit));

    let seeds: string[] = [];
    if (centerId) {
      if (!includePrivate) {
        const centerRow = db.prepare('SELECT is_private FROM knowledge_os_items WHERE id = ?').get(centerId) as
          | { is_private: number }
          | undefined;
        if (centerRow?.is_private === 1) return { center: null, nodes: [], edges: [] };
      }
      seeds = [centerId];
    } else {
      const topNodes = db
        .prepare(`
          SELECT id FROM knowledge_os_items
          WHERE kind IN ('concept', 'wiki', 'goal') ${includePrivate ? '' : 'AND is_private = 0'}
          LIMIT ?
        `)
        .all(Math.min(20, cap)) as { id: string }[];
      seeds = topNodes.map(r => r.id);
    }

    const edgeRows = this.loadNeighborhoodEdges(seeds, centerId ? 2 : 1, cap * 4, includePrivate);
    const nodeIds = new Set<string>(seeds);
    for (const e of edgeRows) {
      if (nodeIds.size < cap) nodeIds.add(e.from_id);
      if (nodeIds.size < cap) nodeIds.add(e.to_id);
    }

    const items = this.fetchItems([...nodeIds]);
    const degreeCount = new Map<string, number>();
    const visibleEdges: GraphContextEdge[] = [];
    for (const e of edgeRows) {
      const a = items.get(e.from_id);
      const b = items.get(e.to_id);
      if (!a || !b) continue;
      if (!includePrivate && (a.is_private === 1 || b.is_private === 1)) continue;
      visibleEdges.push({ from: e.from_id, to: e.to_id, kind: e.kind, weight: e.weight });
      degreeCount.set(e.from_id, (degreeCount.get(e.from_id) ?? 0) + 1);
      degreeCount.set(e.to_id, (degreeCount.get(e.to_id) ?? 0) + 1);
    }

    const nodes = [...items.values()]
      .filter(row => includePrivate || (row.is_private === 0 && !isCareerText(row.title)))
      .map(row => ({
        id: row.id,
        kind: row.kind,
        title: row.title,
        seenByOwner: row.seen_by_Owner === 1,
        concepts: parseJsonArray(row.concepts_json).filter(c => includePrivate || !isCareerText(c)),
        degree: degreeCount.get(row.id) ?? 0,
      }))
      .sort((a, b) => b.degree - a.degree || a.id.localeCompare(b.id));

    return { center: centerId, nodes, edges: visibleEdges };
  }

  private loadNeighborhoodEdges(seeds: string[], hops: number, maxEdges: number, includePrivate: boolean): EdgeRow[] {
    if (!seeds.length) return [];
    const db = this.index.db;
    const visited = new Set<string>(seeds);
    let frontier = [...seeds];
    const edgeMap = new Map<string, EdgeRow>();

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
    const stmt = this.index.db.prepare('SELECT id, kind, title, seen_by_Owner, is_private, concepts_json FROM knowledge_os_items WHERE id = ?');
    for (const id of ids) {
      const row = stmt.get(id) as ItemRow | undefined;
      if (row) out.set(id, row);
    }
    return out;
  }
}
