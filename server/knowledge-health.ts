import type {
  KnowledgeHealthRecommendation,
  KnowledgeHealthReport,
  KnowledgeLayer,
} from '../shared/knowledge-os';
import { isCareerText } from '../shared/private-text';
import type { KnowledgeIndex } from './knowledge-index';
import type { FsrsStore } from './fsrs';
import type { ErrorBookStore } from './error-book';

/*
 * Knowledge, LLM Wiki & Learning Health Lint Engine.
 *
 * Inspired by Karpathy's LLM Wiki health-check loop + Zep/Graphiti temporal hygiene + FSRS-5 decay triage:
 *   - Wiki coverage against Owner's Library Tree (missing topics prioritized by active goals)
 *   - Orphan wiki entries (no inbound links & no tree concept link)
 *   - Broken [[wikilinks]] pointing to non-existent wiki slugs
 *   - Uncompiled sources (missing summary or missing extracted claims)
 *   - Bi-temporal health (superseded items, open contradiction edges)
 *   - FSRS-5 retention summary & Error Book recurring misconception hotspots
 *   - Actionable prioritized recommendations for Owner & any connected agent
 */

export interface KnowledgeHealthDeps {
  index: KnowledgeIndex;
  fsrs: FsrsStore;
  errorBook: ErrorBookStore;
  now?: () => number;
}

interface ItemRow {
  id: string;
  kind: KnowledgeLayer;
  title: string;
  summary: string;
  is_private: number;
  concepts_json: string;
  temporal_status: string;
  superseded_by: string | null;
}

interface EdgeRow {
  from_id: string;
  to_id: string;
  kind: string;
}

export class KnowledgeHealth {
  private readonly nowMs: () => number;

  constructor(private readonly deps: KnowledgeHealthDeps) {
    this.nowMs = deps.now ?? (() => Date.now());
  }

  report(options: { includePrivate?: boolean; reindex?: boolean } = {}): KnowledgeHealthReport {
    const includePrivate = options.includePrivate ?? true;
    if (options.reindex) {
      this.deps.index.sync(true);
    } else {
      this.deps.index.ensureFresh();
    }

    const db = this.deps.index.rawDb();
    const indexStats = this.deps.index.stats();
    const activeGoals = this.deps.index.activeGoals();
    const goalConcepts = new Set(activeGoals.flatMap(g => g.concepts));

    const items = (
      includePrivate
        ? db.prepare('SELECT id, kind, title, summary, is_private, concepts_json, temporal_status, superseded_by FROM knowledge_os_items').all()
        : db
            .prepare(
              'SELECT id, kind, title, summary, is_private, concepts_json, temporal_status, superseded_by FROM knowledge_os_items WHERE is_private = 0',
            )
            .all()
    ) as unknown as ItemRow[];

    const itemById = new Map(items.map(i => [i.id, i]));
    const edges = db.prepare('SELECT from_id, to_id, kind FROM knowledge_os_edges').all() as unknown as EdgeRow[];

    // 1. Wiki coverage against Library Tree
    const tree = this.deps.index.libraryTree().tree;
    const topics = (tree?.topics ?? []).filter(t => t.kind === 'topic');
    const wikiItems = items.filter(i => i.kind === 'wiki');
    const coveredConceptIds = new Set<string>();
    const wikiSlugs = new Set<string>();

    for (const w of wikiItems) {
      if (w.id.startsWith('wiki:')) wikiSlugs.add(w.id.slice(5).toLowerCase());
      try {
        const concepts = JSON.parse(w.concepts_json) as string[];
        for (const c of concepts) coveredConceptIds.add(c);
      } catch {
        // ignore malformed json
      }
    }

    const missingTopics = topics
      .filter(t => !coveredConceptIds.has(t.id) && !wikiSlugs.has(t.id.toLowerCase()))
      .map(t => ({
        id: t.id,
        title: t.title,
        axis: t.axis ?? null,
        goalAligned: goalConcepts.has(t.id),
      }))
      .sort((a, b) => Number(b.goalAligned) - Number(a.goalAligned) || a.title.localeCompare(b.title));

    const treeTopicsTotal = topics.length;
    const treeTopicsCovered = treeTopicsTotal - missingTopics.length;
    const coveragePercent = treeTopicsTotal > 0 ? Math.round((treeTopicsCovered / treeTopicsTotal) * 100) : 0;

    // 2. Orphan wiki entries & broken [[wikilinks]]
    const inboundCount = new Map<string, number>();
    const brokenWikilinks: KnowledgeHealthReport['wiki']['brokenWikilinks'] = [];
    const seenBroken = new Set<string>();
    const topicIdsLower = new Set(topics.map(t => t.id.toLowerCase()));

    for (const edge of edges) {
      inboundCount.set(edge.to_id, (inboundCount.get(edge.to_id) ?? 0) + 1);
      if (edge.kind === 'links-to' && edge.to_id.startsWith('wiki:')) {
        const targetSlug = edge.to_id.slice(5);
        const fromItem = itemById.get(edge.from_id);
        if (!fromItem) continue;
        if (
          !itemById.has(edge.to_id) &&
          !wikiSlugs.has(targetSlug.toLowerCase()) &&
          !topicIdsLower.has(targetSlug.toLowerCase())
        ) {
          const key = `${edge.from_id}->${targetSlug}`;
          if (!seenBroken.has(key)) {
            seenBroken.add(key);
            brokenWikilinks.push({
              fromId: fromItem.id,
              fromTitle: fromItem.title,
              target: targetSlug,
            });
          }
        }
      }
    }

    const orphanEntries = wikiItems
      .filter(w => {
        const hasInbound = (inboundCount.get(w.id) ?? 0) > 0;
        let hasConcept = false;
        try {
          hasConcept = (JSON.parse(w.concepts_json) as string[]).length > 0;
        } catch {
          hasConcept = false;
        }
        return !hasInbound && !hasConcept;
      })
      .map(w => ({ id: w.id, title: w.title }))
      .slice(0, 20);

    // 3. Uncompiled sources (raw sources missing summary or extracted claims)
    const sourcesWithClaims = new Set<string>();
    for (const edge of edges) {
      if (edge.kind === 'cites-source' || edge.kind === 'derived-from') {
        sourcesWithClaims.add(edge.to_id);
      }
    }
    const sourceItems = items.filter(i => i.kind === 'source');
    const uncompiledSources = sourceItems
      .map(s => {
        const missingSummary = !s.summary || s.summary.trim().length < 24;
        const missingClaims = !sourcesWithClaims.has(s.id);
        return { id: s.id, title: s.title, missingSummary, missingClaims };
      })
      .filter(s => s.missingSummary || s.missingClaims)
      .slice(0, 25);

    // 4. Bi-temporal health
    const supersededRows = items.filter(i => i.temporal_status === 'superseded');
    const openContradictions = edges.filter(
      e => e.kind === 'contradicts' && itemById.has(e.from_id) && itemById.has(e.to_id),
    ).length;

    // 5. FSRS-5 & Error Book learning health
    const fsrsCards = this.deps.fsrs.list().filter(c => includePrivate || !isCareerText(`${c.conceptId} ${c.title}`));
    const activeErrors = this.deps.errorBook.list({ status: 'active', includePrivate });
    const errorsByConcept = new Map<string, number>();
    for (const err of activeErrors) {
      if (err.conceptId) {
        errorsByConcept.set(err.conceptId, (errorsByConcept.get(err.conceptId) ?? 0) + 1);
      }
    }

    const dueNow = fsrsCards.filter(c => c.status === 'due' || c.status === 'overdue' || c.status === 'fragile').length;
    const overdue = fsrsCards.filter(c => c.status === 'overdue').length;
    const fragile = fsrsCards.filter(c => c.retrievability < 0.75).length;
    const averageRetrievability = fsrsCards.length
      ? Number((fsrsCards.reduce((acc, c) => acc + c.retrievability, 0) / fsrsCards.length).toFixed(3))
      : null;

    const topDue = [...fsrsCards]
      .sort((a, b) => b.urgency - a.urgency || a.retrievability - b.retrievability)
      .slice(0, 10)
      .map(c => ({
        conceptId: c.conceptId,
        title: c.title,
        retrievability: c.retrievability,
        urgency: c.urgency,
        status: c.status,
        activeErrors: errorsByConcept.get(c.conceptId) ?? 0,
      }));

    // 6. Actionable prioritized recommendations
    const recommendations: KnowledgeHealthRecommendation[] = [];

    if (activeErrors.length > 0) {
      recommendations.push({
        priority: 'high',
        category: 'error-book',
        title: `${activeErrors.length} active misconception${activeErrors.length > 1 ? 's' : ''} in Error Book`,
        action: `Use targeted-misconception-probe questions on: ${activeErrors
          .slice(0, 3)
          .map(e => e.conceptId ?? e.pattern)
          .join(', ')}`,
        conceptIds: activeErrors.map(e => e.conceptId).filter((c): c is string => Boolean(c)).slice(0, 5),
      });
    }

    const urgentDue = topDue.filter(c => c.retrievability < 0.8 || c.urgency >= 50);
    if (urgentDue.length > 0) {
      recommendations.push({
        priority: 'high',
        category: 'fsrs',
        title: `${urgentDue.length} concept${urgentDue.length > 1 ? 's' : ''} decaying or due for FSRS recall`,
        action: `Schedule short cold-recall checks for: ${urgentDue
          .slice(0, 4)
          .map(c => `${c.title} (${Math.round(c.retrievability * 100)}%)`)
          .join(', ')}`,
        conceptIds: urgentDue.slice(0, 5).map(c => c.conceptId),
      });
    }

    if (openContradictions > 0) {
      recommendations.push({
        priority: 'high',
        category: 'temporal',
        title: `${openContradictions} unresolved bi-temporal contradiction${openContradictions > 1 ? 's' : ''}`,
        action: 'Inspect conflicting claims/notes and supersede the stale item via board_ingest(supersedesId).',
      });
    }

    const goalMissingWiki = missingTopics.filter(t => t.goalAligned);
    if (goalMissingWiki.length > 0) {
      recommendations.push({
        priority: 'medium',
        category: 'wiki',
        title: `${goalMissingWiki.length} goal-aligned topic${goalMissingWiki.length > 1 ? 's' : ''} missing a compiled wiki page`,
        action: `Compile canonical wiki entries for: ${goalMissingWiki
          .slice(0, 4)
          .map(t => t.title)
          .join(', ')}`,
        conceptIds: goalMissingWiki.slice(0, 5).map(t => t.id),
      });
    } else if (missingTopics.length > 0) {
      recommendations.push({
        priority: 'medium',
        category: 'wiki',
        title: `Wiki covers ${treeTopicsCovered}/${treeTopicsTotal} tree topics (${coveragePercent}%)`,
        action: `Top uncovered topics: ${missingTopics
          .slice(0, 4)
          .map(t => t.title)
          .join(', ')}`,
        conceptIds: missingTopics.slice(0, 5).map(t => t.id),
      });
    }

    if (uncompiledSources.length > 0) {
      recommendations.push({
        priority: 'medium',
        category: 'ingest',
        title: `${uncompiledSources.length} source${uncompiledSources.length > 1 ? 's' : ''} not yet compiled into claims/wiki`,
        action: `Extract atomic claims & link to wiki for: ${uncompiledSources
          .slice(0, 3)
          .map(s => s.title)
          .join(', ')}`,
      });
    }

    if (brokenWikilinks.length > 0) {
      recommendations.push({
        priority: 'low',
        category: 'wiki',
        title: `${brokenWikilinks.length} broken [[wikilink]] target${brokenWikilinks.length > 1 ? 's' : ''}`,
        action: `Create entries or fix links for: ${brokenWikilinks
          .slice(0, 4)
          .map(b => `[[${b.target}]]`)
          .join(', ')}`,
      });
    }

    return {
      checkedAt: new Date(this.nowMs()).toISOString(),
      index: indexStats,
      wiki: {
        totalEntries: wikiItems.length,
        treeTopicsTotal,
        treeTopicsCovered,
        coveragePercent,
        missingTopics: missingTopics.slice(0, 25),
        orphanEntries,
        brokenWikilinks: brokenWikilinks.slice(0, 25),
        uncompiledSources,
      },
      temporal: {
        supersededItems: supersededRows.length,
        openContradictions,
        recentSuperseded: supersededRows.slice(0, 10).map(r => ({
          id: r.id,
          title: r.title,
          supersededBy: r.superseded_by,
        })),
      },
      learning: {
        totalTracked: fsrsCards.length,
        dueNow,
        overdue,
        fragile,
        averageRetrievability,
        activeErrors: activeErrors.length,
        topDue,
        topErrors: activeErrors.slice(0, 8),
      },
      recommendations,
    };
  }
}
