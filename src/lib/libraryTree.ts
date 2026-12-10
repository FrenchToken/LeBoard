import type { ArtifactAttempt, ArtifactSummary } from '../../shared/artifacts';
import type { ConceptState } from '../../shared/concept-state';
import { isArtifactRef, topicNamer } from '../../shared/library';
import type { PageSummary } from '../../shared/pages';
import type { LibraryAxis, LibraryDone, LibraryPath, LibraryStep, LibraryTopic, LibraryTree, LibraryTreeView } from '../../shared/library';

/*
 * Learn by theme (contract 29/10, C1, C4, C9): pure reads of the Tutor's
 * served tree and paths. Nothing here writes, scores or guesses: a topic is
 * found by its ID or an old concept alias, a path position comes from the
 * path's own order, and a status comes only from reads and attempts the
 * board already records.
 */

/** One row of the Topics list: a topic, or a group heading with its children. A group is never a page. */
export type TopicNode =
  | { kind: 'topic'; topic: LibraryTopic; children: TopicNode[] }
  | { kind: 'group'; group: LibraryTopic; children: TopicNode[] };

export interface AxisTopics {
  /** Null for topics whose axis the tree does not list: shown "to sort", never dropped. */
  axis: LibraryAxis | null;
  nodes: TopicNode[];
  /** Topics (not groups) under this axis, at any depth. */
  topicCount: number;
}

/** The tree's topics by axis, in the tree's own order; groups hold their children. */
export function topicsByAxis(tree: LibraryTree): AxisTopics[] {
  const known = new Set(tree.topics.map(topic => topic.id));
  const children = new Map<string, LibraryTopic[]>();
  for (const topic of tree.topics) {
    if (topic.parent && known.has(topic.parent)) children.set(topic.parent, [...(children.get(topic.parent) ?? []), topic]);
  }
  const seen = new Set<string>();
  const build = (topic: LibraryTopic): TopicNode => {
    seen.add(topic.id);
    // A topic can hold sub-topics too (Astra audit 29/10: 5 were hidden): both kinds keep their children.
    const kids = (children.get(topic.id) ?? []).filter(child => !seen.has(child.id)).map(build);
    if (topic.kind === 'group') return { kind: 'group', group: topic, children: kids };
    return { kind: 'topic', topic, children: kids };
  };
  const roots = tree.topics.filter(topic => !topic.parent || !known.has(topic.parent));
  const axisIds = new Set(tree.axes.map(axis => axis.id));
  const count = (nodes: TopicNode[]): number => nodes.reduce((sum, node) => sum + (node.kind === 'topic' ? 1 : 0) + count(node.children), 0);
  const result: AxisTopics[] = tree.axes.map(axis => {
    const nodes = roots.filter(topic => topic.axis === axis.id).map(build);
    return { axis, nodes, topicCount: count(nodes) };
  });
  const stray = roots.filter(topic => !axisIds.has(topic.axis)).map(build);
  if (stray.length) result.push({ axis: null, nodes: stray, topicCount: count(stray) });
  return result;
}

/** A topic ID or an old concept ID (alias) to the topic ID it now opens; null when neither is known. */
export function resolveTopicId(view: Pick<LibraryTreeView, 'tree' | 'aliases'>, id: string): string | null {
  const topics = view.tree?.topics ?? [];
  if (topics.some(topic => topic.id === id)) return id;
  const target = view.aliases[id];
  if (target && topics.some(topic => topic.id === target)) return target;
  // An alias listed on the topic itself, when the alias map is missing it.
  return topics.find(topic => topic.aliases.includes(id))?.id ?? null;
}

/** The axis, then each parent from the top, of a topic: the breadcrumb. */
export function topicTrail(tree: LibraryTree, topic: LibraryTopic): { axis: LibraryAxis | null; parents: LibraryTopic[] } {
  const byId = new Map(tree.topics.map(item => [item.id, item]));
  const parents: LibraryTopic[] = [];
  const visited = new Set<string>([topic.id]);
  let parent = topic.parent ? byId.get(topic.parent) : undefined;
  while (parent && !visited.has(parent.id)) {
    visited.add(parent.id);
    parents.unshift(parent);
    parent = parent.parent ? byId.get(parent.parent) : undefined;
  }
  return { axis: tree.axes.find(axis => axis.id === topic.axis) ?? null, parents };
}

export interface StepPosition { index: number; total: number; previous: LibraryStep | null; next: LibraryStep | null }

/** Where a step sits in its path: 0-based index, total, and its neighbours. Null when the path does not list it. */
export function stepPosition(path: Pick<LibraryPath, 'steps'>, stepId: string): StepPosition | null {
  const index = path.steps.findIndex(step => step.id === stepId);
  if (index < 0) return null;
  return { index, total: path.steps.length, previous: path.steps[index - 1] ?? null, next: path.steps[index + 1] ?? null };
}

export interface TopicStep extends StepPosition { pathId: string; pathTitle: string; step: LibraryStep; done: boolean }

/** What a step's reference can be checked against: registered documents and Board pages, as the screens already read them. */
export interface StepUseSources { artifacts: Pick<ArtifactSummary, 'id' | 'conceptIds'>[]; pages: Pick<PageSummary, 'id' | 'topics' | 'latest'>[] }

/** The ids a page declares it teaches (whole page and each region) and the topics joined to it. */
const pageNames = (page: StepUseSources['pages'][number]): string[] => [
  ...(page.latest.teaches?.page ?? []), ...Object.values(page.latest.teaches?.steps ?? {}).flat(), ...page.topics,
];

/**
 * #526: the steps of each path that use this topic, in path order. A step uses it when it references the topic's home, or any
 * document or page that names the topic by the Board's own rule (`topicNamer`, shared with server/concept-state.ts).
 */
export function topicSteps(
  topic: LibraryTopic, view: Pick<LibraryTreeView, 'tree' | 'aliases'>, paths: { path: LibraryPath; done: LibraryDone[] }[],
  sources: StepUseSources = { artifacts: [], pages: [] },
): TopicStep[] {
  const named = topicNamer(view, topic);
  const docs = new Map(sources.artifacts.map(item => [item.id, item]));
  const pages = new Map(sources.pages.map(item => [item.id, item]));
  const uses = (ref: LibraryStep['refs'][number]): boolean => {
    if (isArtifactRef(ref)) return ref.artifactId === topic.homeArtifactId || named(docs.get(ref.artifactId)?.conceptIds ?? []);
    const page = pages.get(ref.pageId);
    return ref.pageId === topic.homeArtifactId || (page !== undefined && named(pageNames(page)));
  };
  return paths.flatMap(({ path, done }) => path.steps
    .filter(step => step.refs.some(uses))
    .map(step => ({
      pathId: path.id, pathTitle: path.title, step,
      done: done.some(entry => entry.stepId === step.id && entry.done),
      ...(stepPosition(path, step.id) as StepPosition),
    })));
}

/** Other registered documents that name this topic, or one of its old concept IDs, without being its home. */
export function topicSources<T extends Pick<ArtifactSummary, 'id' | 'conceptIds'>>(topic: Pick<LibraryTopic, 'id' | 'aliases' | 'homeArtifactId'>, artifacts: T[]): T[] {
  const names = new Set([topic.id, ...topic.aliases]);
  return artifacts.filter(artifact => artifact.id !== topic.homeArtifactId && artifact.conceptIds.some(id => names.has(id)));
}


/**
 * The attempts that are evidence for one topic (Astra audit 29/10, P1). A home
 * document shared by several topics carries questions for each of them: an
 * answer counts for a topic only when the tree maps its question to that topic
 * (`questionIds`). A shared home with no map gives no evidence: status unknown.
 */
export function topicEvidence<T extends { questionId: string; artifactId: string }>(topic: LibraryTopic, attempts: T[], sharedHome: boolean): T[] | null {
  const mapped = topicQuestionIds(topic);
  if (mapped) return attempts.filter(attempt => mapped.includes(`${attempt.artifactId}:${attempt.questionId}`));
  return sharedHome ? null : attempts.filter(attempt => attempt.artifactId === topic.homeArtifactId);
}

/** A topic's question map: qualified ids, `<artifactId>:<questionId>`, on any document (agreed with the Tutor, 29/10). */
export const topicQuestionIds = (topic: LibraryTopic): string[] | null => (topic as LibraryTopic & { questionIds?: string[] }).questionIds ?? null;

/** The documents a topic's evidence lives on: its home, and every document its question map names. */
export function evidenceDocuments(topic: LibraryTopic): string[] {
  const ids = new Set<string>(topic.homeArtifactId ? [topic.homeArtifactId] : []);
  for (const qualified of topicQuestionIds(topic) ?? []) {
    const cut = qualified.lastIndexOf(':');
    if (cut > 0) ids.add(qualified.slice(0, cut));
  }
  return [...ids];
}

/**
 * #409 D: a topic's chip from the server's read model (GET /api/concepts/state): an answer decides first (its last
 * label), else what he read (seen, a reading the Board could not measure, an earlier reading with no date), else never.
 * « lecture non mesurée » is never shown as « jamais vu ». A pass without help keeps its « seul ».
 */
export type ConceptChip = 'passed-alone' | 'passed' | 'recalled' | 'tried' | 'pending' | 'not-graded' | 'seen' | 'unmeasured' | 'earlier' | 'never' | 'unknown';
export function conceptChip(state: Pick<ConceptState, 'read' | 'earlier' | 'result'> | null | undefined): ConceptChip {
  if (!state) return 'unknown';
  const label = state.result.label;
  // « seul » stays visible: a pass on an answer given without help (`help: 'none'`) is « réussi seul ».
  if (label === 'passed-alone' || (label === 'passed' && state.result.help === 'none')) return 'passed-alone';
  if (label === 'passed') return 'passed';
  if (label === 'recalled' || label === 'tried' || label === 'pending' || label === 'not-graded') return label;
  if (label === 'unknown' && state.read.state === 'never' && !state.earlier) return 'unknown';
  if (state.read.state === 'seen') return 'seen';
  if (state.read.state === 'unmeasured') return 'unmeasured';
  return state.earlier ? 'earlier' : 'never';
}


/**
 * The radar's axes from the accepted tree (C1: radar axes = tree axes), in the
 * shape the radar projection reads. An axis with no competence has no value:
 * the radar shows it "not evaluated", with no point.
 */
export function treeAxisConfig(tree: Pick<LibraryTree, 'axes'>): { version: number; axes: { id: string; label: { fr: string; en: string }; skills: string[] }[]; pendingSplit: string[] } {
  return { version: 1, axes: tree.axes.map(axis => ({ id: axis.id, label: axis.label, skills: [...axis.competences] })), pendingSplit: [] };
}

/** The newest attempt, for the "last evidence" link: its date and question only, never its text or its review. */
export function lastAttempt<T extends Pick<ArtifactAttempt, 'createdAt'>>(attempts: T[]): T | null {
  return attempts.reduce<T | null>((best, attempt) => (!best || attempt.createdAt > best.createdAt ? attempt : best), null);
}
