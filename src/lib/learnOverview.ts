import type { ArtifactAttempt, ArtifactSummary } from '../../shared/artifacts';
import type { LearningSnapshot } from '../../shared/personal';
import { isLearning, type LibraryTopic, type LibraryTree } from '../../shared/library';
import type { AxisView } from './learningAxes';
import { topicEvidence, topicQuestionIds, topicsByAxis, type TopicNode } from './libraryTree';
import { parisDay } from './personal';

/*
 * Learn's Overview (#264, landing A approved 15 Nov 2026): which areas to
 * improve next, and what the last seven days hold. Pure reads of what the
 * Board already serves: the skills radar's axis values, the Tutor's tree,
 * the Library's read marks, course answers and recorded attempts. Nothing
 * here scores, raises a level or guesses a missing value.
 */

/** An answer as the Overview needs it: the document, the question and when. */
export type OverviewAttempt = Pick<ArtifactAttempt, 'id' | 'artifactId' | 'questionId' | 'createdAt' | 'assistance' | 'reviews'>;
export type OverviewDocument = Pick<ArtifactSummary, 'id' | 'title' | 'readAt' | 'questionCount' | 'conceptIds' | 'courseIds'>;

/**
 * One concrete thing to do on an area: answer the questions of a page you
 * read, or read a page you have not opened. `sameAs` is the rank of an
 * earlier step on the same page, so one reading is not shown as two tasks.
 */
export type ImproveStep =
  | { kind: 'answer'; topic: LibraryTopic; document: OverviewDocument; questions: number; questionId: string | null; readAt: string; sameAs: number | null }
  | { kind: 'read'; topic: LibraryTopic; document: OverviewDocument; questions: number; sameAs: number | null };

export interface ImproveItem {
  /** 1, 2, 3: the order on the page and the number on the radar. */
  rank: number;
  axis: AxisView;
  /** Topics the Tutor's tree places on this area. */
  topics: number;
  /** Null when no topic on the area has a page left to read or answer. */
  step: ImproveStep | null;
}

/** Topics of one axis, depth first in the tree's own order; groups are not topics. */
function axisTopics(tree: LibraryTree, axisId: string): LibraryTopic[] {
  const out: LibraryTopic[] = [];
  const walk = (nodes: TopicNode[]) => nodes.forEach(node => {
    if (node.kind === 'topic') out.push(node.topic);
    walk(node.children);
  });
  walk(topicsByAxis(tree).find(entry => entry.axis?.id === axisId)?.nodes ?? []);
  // Topics you are learning first, then the rest; each keeps its tree order.
  return [...out.filter(isLearning), ...out.filter(topic => !isLearning(topic))];
}

/**
 * The areas to improve next: the `limit` axes with the lowest value. An axis
 * with no value (no skill with a known level) is never ranked. Equal values
 * keep the radar's order, the Tutor's order of the axes.
 *
 * Each area gets one step, from its topics (learning ones first, then tree
 * order):
 * 1. A topic whose page you read and whose questions have no answer yet:
 *    answer them. Only course pages count here, because their answers are
 *    the ones the Board reads; a page shared by several topics counts only
 *    when the tree maps its questions to the topic.
 * 2. Otherwise the first topic whose page you have not opened: read it.
 */
export function improveNext({ axes, tree, documents, attempts, limit = 3 }: {
  axes: AxisView[]; tree: LibraryTree | null; documents: OverviewDocument[]; attempts: OverviewAttempt[]; limit?: number;
}): ImproveItem[] {
  const ranked = axes
    .map((axis, index) => ({ axis, index }))
    .filter((entry): entry is { axis: AxisView & { value: number }; index: number } => entry.axis.value !== null)
    .sort((a, b) => a.axis.value - b.axis.value || a.index - b.index)
    .slice(0, limit);
  const byId = new Map(documents.map(document => [document.id, document]));
  const homes = new Map<string, number>();
  for (const topic of tree?.topics ?? []) if (topic.kind === 'topic' && topic.homeArtifactId) homes.set(topic.homeArtifactId, (homes.get(topic.homeArtifactId) ?? 0) + 1);
  const items: ImproveItem[] = [];
  for (const [index, { axis }] of ranked.entries()) {
    const topics = tree ? axisTopics(tree, axis.id) : [];
    let step: ImproveStep | null = null;
    for (const topic of topics) {
      const document = topic.homeArtifactId ? byId.get(topic.homeArtifactId) : undefined;
      if (!document?.readAt || !document.courseIds?.length || document.questionCount <= 0) continue;
      const evidence = topicEvidence(topic, attempts, (homes.get(document.id) ?? 0) > 1);
      if (evidence === null || evidence.length > 0) continue;
      const mapped = topicQuestionIds(topic);
      const onHome = mapped?.filter(id => id.startsWith(`${document.id}:`)).map(id => id.slice(document.id.length + 1)) ?? [];
      step = { kind: 'answer', topic, document, questions: mapped ? mapped.length : document.questionCount, questionId: onHome[0] ?? null, readAt: document.readAt, sameAs: null };
      break;
    }
    if (!step) {
      for (const topic of topics) {
        const document = topic.homeArtifactId ? byId.get(topic.homeArtifactId) : undefined;
        if (!document || document.readAt) continue;
        step = { kind: 'read', topic, document, questions: document.questionCount, sameAs: null };
        break;
      }
    }
    if (step) {
      const earlier = items.find(item => item.step?.document.id === step!.document.id);
      step.sameAs = earlier ? earlier.rank : null;
    }
    items.push({ rank: index + 1, axis, topics: topics.length, step });
  }
  return items;
}

/* ───────────── The last seven days ───────────── */

export interface DayActivity {
  /** `YYYY-MM-DD`, Paris time, like the rest of the learning pages. */
  day: string;
  /** Pages whose Library read mark falls on this day. */
  pages: { id: string; title: string }[];
  /** Course answers sent this day. */
  answers: number;
  /** Attempts recorded in the learning sessions this day. */
  attempts: number;
  /** Concepts named by the pages read or answered this day. */
  concepts: string[];
}

export interface WeekActivity {
  days: DayActivity[];
  totals: { pages: number; answers: number; attempts: number; concepts: number };
  /** Pages read in this window and the two before it, oldest first: the same 7-day width. */
  windows: { from: string; to: string; pages: number }[];
}

const DAY_MS = 86_400_000;
/** A `YYYY-MM-DD` moved by whole days, through noon UTC so no clock change shifts it. */
export const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T12:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);

/**
 * The seven days ending `today`, each with its pages read, answers, attempts
 * and concepts touched. A page read twice counts once, on the day of its last
 * read mark: the Library keeps only that one. `concept` maps an old concept ID
 * to the topic it now opens, so one idea is counted once.
 */
export function weekActivity({ today, documents, attempts, daily, concept = id => id }: {
  today: string; documents: OverviewDocument[]; attempts: Pick<OverviewAttempt, 'id' | 'artifactId' | 'createdAt'>[];
  daily: LearningSnapshot['daily']; concept?: (id: string) => string;
}): WeekActivity {
  const byId = new Map(documents.map(document => [document.id, document]));
  const readOn = new Map<string, OverviewDocument[]>();
  for (const document of documents) {
    const day = document.readAt ? parisDay(document.readAt) : null;
    if (day) readOn.set(day, [...(readOn.get(day) ?? []), document]);
  }
  const answeredOn = new Map<string, { id: string; artifactId: string }[]>();
  const seen = new Set<string>();
  for (const attempt of attempts) {
    if (seen.has(attempt.id)) continue;
    seen.add(attempt.id);
    const day = parisDay(attempt.createdAt);
    if (day) answeredOn.set(day, [...(answeredOn.get(day) ?? []), attempt]);
  }
  const recorded = new Map(daily.map(entry => [entry.date, entry.attempts]));
  const days: DayActivity[] = Array.from({ length: 7 }, (_, i) => {
    const day = addDays(today, i - 6);
    const read = (readOn.get(day) ?? []).sort((a, b) => (a.readAt ?? '').localeCompare(b.readAt ?? ''));
    const answered = answeredOn.get(day) ?? [];
    const touched = new Set<string>();
    for (const document of [...read, ...answered.map(attempt => byId.get(attempt.artifactId)).filter((item): item is OverviewDocument => !!item)]) {
      for (const id of document.conceptIds ?? []) touched.add(concept(id));
    }
    return { day, pages: read.map(document => ({ id: document.id, title: document.title })), answers: answered.length, attempts: recorded.get(day) ?? 0, concepts: [...touched] };
  });
  const pagesBetween = (from: string, to: string) => [...readOn].filter(([day]) => day >= from && day <= to).reduce((sum, [, list]) => sum + list.length, 0);
  const windows = [2, 1, 0].map(back => {
    const to = addDays(today, -7 * back);
    const from = addDays(to, -6);
    return { from, to, pages: pagesBetween(from, to) };
  });
  return {
    days,
    totals: {
      pages: days.reduce((sum, day) => sum + day.pages.length, 0),
      answers: days.reduce((sum, day) => sum + day.answers, 0),
      attempts: days.reduce((sum, day) => sum + day.attempts, 0),
      concepts: new Set(days.flatMap(day => day.concepts)).size,
    },
    windows,
  };
}

/** How the skill levels behind the radar stand: measured by a check, estimated, or with no known level. */
export function levelCounts(skills: LearningSnapshot['skills']): { measured: number; estimated: number; none: number } {
  let measured = 0, estimated = 0, none = 0;
  for (const skill of skills) {
    if (skill.assessment === 'unassessed' || typeof skill.level !== 'number') none++;
    else if (skill.assessment === 'assessed') measured++;
    else estimated++;
  }
  return { measured, estimated, none };
}

/** The newest of several timestamps, or null. */
export const newest = (values: (string | null | undefined)[]) => values.reduce<string | null>((best, value) => (value && (!best || value > best) ? value : best), null);

/** An axis name without its subtitle: "ML systems" for "ML systems: GPUs, parallelism and inference". */
export const shortAxisName = (name: string) => name.split(/:\s/)[0];
