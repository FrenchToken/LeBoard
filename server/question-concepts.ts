import { isPracticeDocument } from '../shared/practice';
import type { CardConceptTopics } from '../shared/attention';
import type { LibraryTreeView } from '../shared/library';

/*
 * #409 (F2), part A: a card names the concepts it needs. A concept is a Library tree topic of kind `topic`; an alias
 * resolves to its topic, so two names of one topic on one card are one concept named twice. Checked when an agent
 * posts or revises a card; a stored card keeps loading and can be answered.
 * - QUESTION_CONCEPT_UNKNOWN: a new id in `concepts`, `practice.assesses` or `practice.recalls[i].concept` is not a topic
 *   of the tree (unknown, or a group). On a revision, an id the stored card already held is kept as it was.
 * - QUESTION_CONCEPT_DUPLICATE: two ids of `concepts` name the same topic (an id and its alias).
 * - QUESTION_ASSESSES_INVALID: `assesses` on a card that is not practice (a decision, a Design request), or not listed
 *   in `concepts`.
 * Each refusal names the wrong field by its path and shows a corrected value for that field, built from the tree.
 * The submitted ids stay as the agent sent them (the caller proof compares them). The topic each id names is resolved
 * once, from one tree snapshot, when the card is checked; the route pins that resolution to the pending request, and
 * the card stores exactly it when the proof arrives (`conceptTopics`). A later import never changes what it named.
 * `concepts` is optional in this part: H makes it required when learning is high or low.
 */
export const CONCEPT_UNKNOWN = 'QUESTION_CONCEPT_UNKNOWN';
export const CONCEPT_DUPLICATE = 'QUESTION_CONCEPT_DUPLICATE';
export const ASSESSES_INVALID = 'QUESTION_ASSESSES_INVALID';
export const MAX_CONCEPTS = 6;

/** A tree entry as the resolver returns it: the topic an id or an alias names, or null when none does. */
export interface ConceptTopic { id: string; kind: 'topic' | 'group' }
export type ConceptResolver = (id: string) => ConceptTopic | null;
export interface ConceptRefusal { code: string; error: string }
/** One tree snapshot: what the check and the stored resolution both read. */
export interface ConceptTree { revision: string | null; loaded: boolean; resolve: ConceptResolver; topics: string[] }
export interface ConceptContext extends ConceptTree {
  /** The stored card on a revision: the ids it already held stay valid as they were. */
  previous?: { document?: unknown; conceptTopics?: CardConceptTopics | null } | null;
}

/** A resolver and the topic list of one tree read, so that the check and the stored resolution use the same revision. */
export function conceptTree(view: LibraryTreeView): ConceptTree {
  const topics = new Map((view.tree?.topics ?? []).map(topic => [topic.id, topic]));
  return { revision: view.revision, loaded: view.tree !== null,
    resolve: id => { const topic = topics.get(id) ?? topics.get(view.aliases[id] ?? ''); return topic ? { id: topic.id, kind: topic.kind } : null; },
    topics: [...topics.values()].filter(topic => topic.kind === 'topic').map(topic => topic.id) };
}

interface Doc { purpose?: string; action?: string; learning?: string; ticket?: { mode?: string; stakes?: string } | null; concepts?: unknown;
  practice?: { assesses?: unknown; recalls?: { concept?: unknown }[] } | null }

/** Every concept id a card names, with its field path. */
export function cardConceptIds(document: unknown): { concepts: string[]; assesses: string | null; recalls: { index: number; id: string }[] } {
  const doc = document as Doc | null | undefined;
  if (!doc || typeof doc !== 'object') return { concepts: [], assesses: null, recalls: [] };
  return { concepts: Array.isArray(doc.concepts) ? doc.concepts.map(String) : [],
    assesses: typeof doc.practice?.assesses === 'string' ? doc.practice.assesses : null,
    recalls: (Array.isArray(doc.practice?.recalls) ? doc.practice!.recalls! : []).flatMap((recall, index) => typeof recall?.concept === 'string' ? [{ index, id: recall.concept }] : []) };
}
const allIds = (ids: ReturnType<typeof cardConceptIds>) => [...new Set([...ids.concepts, ...(ids.assesses === null ? [] : [ids.assesses]), ...ids.recalls.map(r => r.id)])];

const READ = 'board_library({action: "read", target: "tree"})';
const json = (value: unknown) => JSON.stringify(value).replaceAll('","', '", "');

/** The refusal for a card's concept fields, or null. A card with none of them: null. */
export function conceptProblem(card: { document?: unknown } | null | undefined, ctx: ConceptContext): ConceptRefusal | null {
  const doc = card?.document as Doc | null | undefined;
  const ids = cardConceptIds(doc);
  if (!ids.concepts.length && ids.assesses === null && !ids.recalls.length) return null;
  // On a revision, an id the stored card already held keeps the topic it named then, even if the tree changed since.
  const kept = new Set(allIds(cardConceptIds(ctx.previous?.document)));
  const topicOf = (id: string) => kept.has(id) ? ctx.previous?.conceptTopics?.[id]?.topic ?? ctx.resolve(id)?.id ?? id : ctx.resolve(id)!.id;
  const why = (id: string) => {
    if (kept.has(id)) return null;
    const topic = ctx.resolve(id);
    return !topic ? `"${id}" is not in the Library tree` : topic.kind === 'group' ? `"${id}" is a group, not a concept` : null;
  };

  // One line per wrong field, by its path.
  const wrong = [
    ...ids.concepts.flatMap((id, i) => { const w = why(id); return w ? [{ path: `concepts[${i}]`, field: 'concepts' as const, w }] : []; }),
    ...(ids.assesses !== null && why(ids.assesses) ? [{ path: 'practice.assesses', field: 'assesses' as const, w: why(ids.assesses)! }] : []),
    ...ids.recalls.flatMap(r => { const w = why(r.id); return w ? [{ path: `practice.recalls[${r.index}].concept`, field: `practice.recalls[${r.index}].concept`, w }] : []; }),
  ];
  if (wrong.length) {
    const head = `${CONCEPT_UNKNOWN}: ${wrong.map(item => `${item.path} ${item.w}`).join('; ')}.`;
    if (!ctx.loaded) return { code: CONCEPT_UNKNOWN, error: [head,
      'Fix: the Board has no Library tree yet (the Tutor imports it). Until then, post the card without concepts, practice.assesses and practice.recalls[].concept.'].join('\n') };
    // A corrected card, built from the tree: a wrong concept becomes the assessed topic when that one is valid and not
    // listed yet, else a topic the card does not name yet. The fields it changes are shown only if the whole corrected
    // card passes this check; otherwise the rule alone is given.
    const assessed = ids.assesses !== null && !why(ids.assesses) ? topicOf(ids.assesses) : null;
    const used = new Set(ids.concepts.filter(id => !why(id)).map(topicOf));
    const pool = [...(assessed && !used.has(assessed) ? [assessed] : []), ...ctx.topics.filter(topic => !used.has(topic) && topic !== assessed)];
    let concepts = ids.concepts.map(id => why(id) ? pool.shift() ?? null : id).filter((id): id is string => id !== null);
    const assesses = ids.assesses === null ? null : assessed ? ids.assesses : concepts[0] ?? ctx.topics[0] ?? null;
    if (assesses !== null && !concepts.some(id => topicOf(id) === (ctx.resolve(assesses)?.id ?? assesses)) && concepts.length < MAX_CONCEPTS) concepts = [...concepts, assesses];
    const recalls = new Map(ids.recalls.map(r => [r.index, why(r.id) ? ctx.topics[0] ?? null : r.id]));
    const practice = doc?.practice ? { ...doc.practice, ...(assesses !== null ? { assesses } : {}),
      ...(Array.isArray(doc.practice.recalls) ? { recalls: doc.practice.recalls.map((recall, i) => recalls.has(i) ? { ...recall, concept: recalls.get(i) } : recall) } : {}) } : undefined;
    const corrected = { ...doc, ...(ids.concepts.length || concepts.length ? { concepts } : {}), ...(practice ? { practice } : {}) };
    const lines: string[] = [];
    if (JSON.stringify(concepts) !== JSON.stringify(ids.concepts)) lines.push(`Example: concepts: ${json(concepts)}`);
    if (assesses !== ids.assesses) lines.push(`Example: practice.assesses: ${json(assesses)}`);
    for (const r of ids.recalls) if (recalls.get(r.index) !== r.id) lines.push(`Example: practice.recalls[${r.index}].concept: ${json(recalls.get(r.index))}`);
    const shown = [...recalls.values()].every(id => id !== null) && (ids.assesses === null || assesses !== null) && passes(corrected, ctx) ? lines : [];
    return { code: CONCEPT_UNKNOWN, error: [head,
      `Fix: give ${wrong.length > 1 ? 'each of these fields' : wrong[0].path} a topic id (or an alias) of the Library tree; read them with ${READ}. Keep practice.assesses one of concepts.`,
      ...shown].join('\n') };
  }

  const seen = new Map<string, string>(), twice: string[] = [];
  for (const id of ids.concepts) {
    const topic = topicOf(id);
    if (seen.has(topic)) twice.push(`"${seen.get(topic)}" and "${id}" both name "${topic}"`);
    else seen.set(topic, id);
  }
  if (twice.length) {
    const once = [...seen.values()];
    return { code: CONCEPT_DUPLICATE, error: [`${CONCEPT_DUPLICATE}: concepts: ${twice.join('; ')}.`,
      'Fix: name each concept once in concepts; an alias resolves to its topic.', ...(passes({ ...doc, concepts: once }, ctx) ? [`Example: concepts: ${json(once)}`] : [])].join('\n') };
  }

  if (ids.assesses !== null) {
    const design = doc?.ticket?.mode === 'design';
    if (design || !isPracticeDocument(doc)) return { code: ASSESSES_INVALID, error: [
      `${ASSESSES_INVALID}: practice.assesses: only a practice question assesses a concept; ${design ? 'a Design request informs the work' : 'a decision card names concepts as context'}, and its answer changes no result.`,
      design ? 'Fix: remove practice.assesses; keep concepts as context.' : 'Fix: remove the practice block; keep concepts as context.'].join('\n') };
    if (!seen.has(topicOf(ids.assesses))) return { code: ASSESSES_INVALID, error: [
      `${ASSESSES_INVALID}: practice.assesses "${ids.assesses}" is not in concepts.`,
      'Fix: add the assessed concept to concepts.', ...((listed => passes({ ...doc, concepts: listed }, ctx) ? [`Example: concepts: ${json(listed)}`] : [])([...ids.concepts.slice(0, MAX_CONCEPTS - 1), ids.assesses]))].join('\n') };
  }
  return null;
}

/** Whether a corrected card passes this same check: a proposed correction must leave the whole card valid. */
const passes = (document: unknown, ctx: ConceptContext) => conceptProblem({ document }, ctx) === null;

/**
 * The topic each concept id of a card names, stored beside the submitted ids. An id the previous revision held keeps
 * its earlier entry; a new id gets the snapshot's topic (null when the tree has none).
 */
export function conceptTopicsOf(document: unknown, tree: Pick<ConceptTree, 'resolve' | 'revision'>, previous?: CardConceptTopics | null): CardConceptTopics | null {
  const ids = allIds(cardConceptIds(document));
  if (!ids.length) return null;
  return Object.fromEntries(ids.map(id => [id, previous?.[id] ?? { topic: tree.resolve(id)?.id ?? null, tree: tree.revision }]));
}
