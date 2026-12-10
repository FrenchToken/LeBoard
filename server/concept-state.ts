import type { ArtifactAttempt, ArtifactReview, LearningAssistance } from '../shared/artifacts';
import type { NightAttempt } from '../shared/night-block';
import type { AnswerWhere, ConceptDegreeRead, OwnerClaim, ConceptRead, ConceptResult, ConceptState, ResultLabel } from '../shared/concept-state';
import { decidedByOf } from '../shared/concept-state';
import { degreeName, degreeOf, mockDecides, type DegreeInput } from '../shared/concept-degree';
import type { MockEvidence } from './concept-evidence';
import { topicNamer, topicPrerequisites, type LibraryTopic, type LibraryTreeView } from '../shared/library';
import type { ReadState } from './concept-views';

/*
 * #409 (F2), part D: the read model. One answer per concept id, recomputed from the stores on every read, never copied:
 * - `read`: seen (the last view event that credits the concept, part C), else unmeasured (the last region the Board had
 *   in view but could not measure, with its page and region), else never.
 * - `earlier`: « lecture antérieure ». An old record on something that named the concept when he read it: the Board's own
 *   read marks (a page's read version, a document's Read mark with its revision) and the page records (open, read, with
 *   their version). Each counts for the version it was on (a page version's teaches, the page topics that had joined by
 *   that version, a document revision's concept ids) or for the topic's home document: a republish that adds a concept
 *   never makes an old reading name it. seen.json is not read (a time without a version).
 *   A flag only: no date, never a recall date, and it never unblocks anything.
 * - `result`: from his answers. A document's attempts count for a topic through the tree's question map (`questionIds`),
 *   else on its home when no other topic shares that home (the rule the Library applied in src/lib/libraryTree.ts);
 *   a shared home with no map gives no document evidence. An Inbox practice card counts for the topic its
 *   `practice.assesses` named at post time, even on a shared home; it records no help (`unknown`). With no evidence
 *   source at all (a shared home with no map, no Inbox answer), the result is `unknown`. The last answer decides the label. No answer
 *   records its kind yet, so `passed-alone` never appears here (E records it).
 * - #467: a night-block answer is an attempt on the topic its item named at write (kind « night », its result, its night
 *   and block). A right answer is `recalled` (recall, not mastery: a pass is the Tutor's variant without choices, at least
 *   24 h later), so it never gives `passed`, « seul » or a level; incorrect or skipped: tried; a short answer the Tutor
 *   grades: pending. It counts even on a shared home with no question map: the item named its topic itself.
 * - `keyRead`: `unknown` when a question of the evidence had its key opened (an aid at stage `solution`): the Board
 *   does not know when (E dates it). Null otherwise.
 * - `prerequisites`: the tree's (`topicPrerequisites`) when the concept is a topic that stores its own `prerequisites`
 *   field, even `[]` (« none, from the tree »); else the union of the course concepts' `prerequisiteIds` for that id;
 *   else the topic's learning layer when it lists some; else none. `source` says which.
 * - `evidence` (attempt and review ids, Inbox card ids) only when the caller may see it (`states(ids, {evidence})`).
 * A concept id the tree does not know (no topic, no alias): `topic` null, `read` never, `result` unknown; its course
 * prerequisites are still read.
 */
export { MAX_STATE_IDS } from '../shared/concept-state';

/** One answer as the read model sees it, from a document question or an Inbox practice card. */
interface Answer { at: string; where: AnswerWhere; help: LearningAssistance; kind: string | null; reviews: Pick<ArtifactReview, 'id' | 'status' | 'result'>[]; evidence: string[]; key: boolean; night?: NightAttempt['result'] }

export interface StateSources {
  tree: () => LibraryTreeView;
  readState: (topic: string) => ReadState;
  /** The page or document title, and the visible heading of the region (its latest version), for a read state. */
  region: (store: 'page' | 'document', id: string, step: string | null) => { title: string | null; heading: string | null };
  /** Registered documents: their Read mark (with its revision when stored), and each revision with its time and concept ids. */
  documents: () => { id: string; read: { at: string; revision: string | null } | null; revisions: { revision: string; at: string; conceptIds: string[] }[] }[];
  /** A document's answers, read only (a received verdict included; nothing written). */
  attempts: (artifactId: string) => Pick<ArtifactAttempt, 'id' | 'questionId' | 'assistance' | 'createdAt' | 'reviews'>[];
  /** The aid stages ever stored for one question (any revision of it). */
  aidStages: (artifactId: string, questionId: string) => string[];
  /** Board pages: each version's teaches ids, how each topic joined (server/page-store.ts topicsSinceFile), and the read version. */
  pages: () => { id: string; topics: { id: string; version: number; withVersion: boolean; at: string }[]; versions: { version: number; teaches: string[] }[]; readVersion: number | null }[];
  /** The page records (open, read) under this key (`page:<id>` or `artifact:<id>`), with the version each was on. */
  records: (key: string) => { version: string; at: string }[];
  /** Course concepts: id → the union of their `prerequisiteIds` (an entry exists when a course lists the concept). */
  coursePrerequisites: () => Map<string, string[]>;
  /** Answered Inbox practice cards: the topic their `practice.assesses` named at post time. */
  practiceAnswers: () => { id: string; topic: string | null; kind: string; at: string }[];
  /** #467: night-block answers on a concept (server/night-block.ts, `night_block_attempts`). */
  nightAnswers?: () => NightAttempt[];
  /** #497 phase 2: the latest mock-interview record per concept id (server/concept-evidence.ts). */
  mockEvidence?: () => Map<string, MockEvidence>;
  /** #497 phase 3: what he said himself about each concept (server/concept-claims.ts). */
  claims?: () => Map<string, OwnerClaim>;
}

export class ConceptStates {
  constructor(private readonly sources: StateSources) {}

  states(ids: readonly string[], options: { evidence: boolean }): Record<string, ConceptState> {
    const view = this.sources.tree(), topics = new Map((view.tree?.topics ?? []).filter(topic => topic.kind === 'topic').map(topic => [topic.id, topic]));
    const resolve = (id: string): LibraryTopic | null => topics.get(id) ?? topics.get(view.aliases[id] ?? '')
      ?? [...topics.values()].find(topic => topic.aliases.includes(id)) ?? null;
    // Homes that hold more than one topic: their answers need a question map to count.
    const homes = new Map<string, number>();
    for (const topic of topics.values()) if (topic.homeArtifactId) homes.set(topic.homeArtifactId, (homes.get(topic.homeArtifactId) ?? 0) + 1);
    let documents: ReturnType<StateSources['documents']> | null = null, pages: ReturnType<StateSources['pages']> | null = null, courses: Map<string, string[]> | null = null;
    let practice: ReturnType<StateSources['practiceAnswers']> | null = null, night: NightAttempt[] | null = null;
    const out: Record<string, ConceptState> = {};
    for (const id of [...new Set(ids)]) {
      const topic = resolve(id), names = topic ? new Set([topic.id, ...topic.aliases]) : new Set([id]);
      const named = topicNamer(view, topic, id);
      courses ??= this.sources.coursePrerequisites();
      const prerequisites = this.prerequisites(topic, [...names], courses);
      if (!topic) { out[id] = { id, topic: null, read: { state: 'never', at: null }, earlier: false, result: unknown(), keyRead: null, prerequisites }; continue; }
      documents ??= this.sources.documents(); pages ??= this.sources.pages(); practice ??= this.sources.practiceAnswers(); night ??= this.sources.nightAnswers?.() ?? [];
      const state = this.sources.readState(topic.id);
      const read: ConceptRead = state.state === 'never' ? { state: 'never', at: null }
        : { state: state.state, at: state.at, store: state.store, page: state.id, step: state.step, ...this.sources.region(state.store, state.id, state.step) };
      const earlierDoc = documents.find(doc => this.documentEarlier(doc, doc.id === topic.homeArtifactId, named));
      const earlierPage = earlierDoc ? undefined : pages.find(page => this.pageEarlier(page, named));
      const earlier = earlierDoc !== undefined || earlierPage !== undefined;
      const earlierLink = earlierDoc ? `/bibliotheque/${encodeURIComponent(earlierDoc.id)}` : earlierPage ? `/artifacts/${encodeURIComponent(earlierPage.id)}` : null;
      const answers = this.answers(topic, (homes.get(topic.homeArtifactId ?? '') ?? 0) > 1, practice, night);
      out[id] = { id, topic: topic.id, read, earlier, ...(earlierLink ? { earlierLink } : {}), result: answers ? result(answers, options.evidence) : unknown(), keyRead: answers?.some(answer => answer.key) ? 'unknown' : null, prerequisites };
    }
    return out;
  }

  /**
   * #497: the agent read. Per asked id or name: its degree (shared/concept-degree.ts), the last evidence (kind, date, Board link;
   * never page text) and each prerequisite with its own degree. Lookup: exact id, then title and aliases without case; no match
   * gives `known: false`, degree 0 and up to three near topics (token overlap, no model). Read only, never an error.
   */
  degrees(concepts: readonly string[]): ConceptDegreeRead[] {
    const view = this.sources.tree(), topics = (view.tree?.topics ?? []).filter(topic => topic.kind === 'topic');
    const lower = (text: string) => text.trim().toLowerCase();
    const find = (ask: string): LibraryTopic | null => {
      const key = lower(ask);
      return topics.find(topic => topic.id === ask.trim()) ?? topics.find(topic => topic.id === view.aliases[ask.trim()])
        ?? topics.find(topic => lower(topic.id) === key || lower(topic.title) === key || topic.aliases.some(alias => lower(alias) === key)) ?? null;
    };
    const near = (ask: string) => {
      const tokens = new Set(tokensOf(ask));
      return topics.map(topic => ({ topic, score: new Set([...tokensOf(topic.id), ...tokensOf(topic.title), ...topic.aliases.flatMap(tokensOf)].filter(token => tokens.has(token))).size }))
        .filter(item => item.score > 0).sort((a, b) => b.score - a.score || a.topic.id.localeCompare(b.topic.id)).slice(0, 3).map(item => ({ id: item.topic.id, name: item.topic.title }));
    };
    // Collect every asked and prerequisite id first, then read the states once.
    const courses = this.sources.coursePrerequisites();
    const asks = [...new Set(concepts.map(ask => ask.trim()).filter(Boolean))].map(ask => { const topic = find(ask); return { ask, topic, id: topic?.id ?? ask }; });
    const preIds = new Map(asks.map(item => [item.id, item.topic ? this.prerequisites(item.topic, [item.topic.id, ...item.topic.aliases], courses).ids : this.prerequisites(null, [item.id], courses).ids]));
    const all = this.states([...new Set([...asks.map(item => item.id), ...[...preIds.values()].flat()])], { evidence: false });
    const mocks = this.sources.mockEvidence?.() ?? new Map<string, MockEvidence>();
    const claims = this.sources.claims?.() ?? new Map<string, OwnerClaim>();
    const inputOf = (id: string): DegreeInput => {
      const state = all[id], where = state.result.where, mock = state.topic ? mocks.get(state.topic) : undefined;
      const night = where?.store === 'night' ? (where.result === 'correct' ? 'right' : where.result === 'recorded' ? 'pending' : 'miss') : null;
      return { known: state.topic !== null, read: state.read.state, label: state.result.label, help: state.result.help, keyRead: state.keyRead,
        answerAt: state.result.at, passAt: state.result.keptAt ?? state.result.at, night, mock: mock ? { result: mock.result, at: mock.at } : null };
    };
    const degreeIn = (id: string) => degreeOf(inputOf(id));
    const reads: ConceptDegreeRead[] = asks.map(({ ask, topic, id }) => {
      const state = all[id], known = topic !== null, degree = degreeIn(id);
      // An unknown concept has no prerequisites; a `near` entry carries no degree.
      const evidence = mockEvidenceOf(inputOf(id), mocks.get(id)) ?? evidenceOf(state), decidedBy = decidedByOf(evidence);
      return { id, name: topic?.title ?? ask, known, degree, degreeName: degreeName(degree), decidedBy, ...(decidedBy === 'board-answer' ? { boardLabel: state.result.label } : {}), evidence,
        prerequisites: known ? preIds.get(id)!.map(pre => ({ id: pre, name: find(pre)?.title ?? pre, degree: degreeIn(pre) })) : [],
        earlier: state.earlier, ...(state.earlierLink ? { earlierLink: state.earlierLink } : {}), ownerClaim: known ? claims.get(id) ?? null : null,
        ...(known ? {} : { near: near(ask) }) };
    });
    return reads.filter((read, index) => read.known ? reads.findIndex(other => other.id === read.id) === index : true);
  }

  /** A document read mark or page record that was on a revision naming the concept (any revision of its home). */
  private documentEarlier(doc: ReturnType<StateSources['documents']>[number], home: boolean, named: (list: readonly string[]) => boolean): boolean {
    const names = (revision: { conceptIds: string[] } | undefined) => home || (revision !== undefined && named(revision.conceptIds));
    // A mark with its revision names that revision; an older mark (no revision kept) the revision current at its time.
    if (doc.read && names(doc.read.revision ? doc.revisions.find(revision => revision.revision === doc.read!.revision) : liveAt(doc.revisions, doc.read.at))) return true;
    return this.sources.records(`artifact:${doc.id}`).some(record => names(doc.revisions.find(revision => revision.revision === record.version)));
  }

  /**
   * A page read mark or record that was on a version naming the concept: its teaches, or a topic that had joined the
   * page by that version. Versions decide, never a time alone (page-store.ts topicsSinceFile): a later version, that
   * version when its publish added the topic, or a record of that version opened strictly after a metadata-only join.
   */
  private pageEarlier(page: ReturnType<StateSources['pages']>[number], named: (list: readonly string[]) => boolean): boolean {
    const names = (number: number, at: string | null) => {
      const version = page.versions.find(item => item.version === number);
      return version !== undefined && (named(version.teaches)
        || named(page.topics.filter(topic => number > topic.version || (number === topic.version && (topic.withVersion || (at !== null && at > topic.at)))).map(topic => topic.id)));
    };
    if (page.readVersion !== null && names(page.readVersion, null)) return true;
    return this.sources.records(`page:${page.id}`).some(record => /^\d+$/.test(record.version) && names(Number(record.version), record.at));
  }

  /**
   * The topic's answers, oldest first; null when no source can tell (a shared home with no question map and no Inbox
   * answer). A shared home with no map gives no document answer, but the Inbox answers still count.
   */
  private answers(topic: LibraryTopic, sharedHome: boolean, practice: ReturnType<StateSources['practiceAnswers']>, night: NightAttempt[] = []): Answer[] | null {
    const mapped = topic.questionIds ?? null;
    const inbox: Answer[] = [...practice.filter(card => card.topic === topic.id).map(card => ({ at: card.at, where: { store: 'inbox' as const }, help: 'unknown' as const, kind: card.kind, reviews: [], evidence: [card.id], key: false })),
      ...night.filter(attempt => attempt.topic === topic.id).map(attempt => ({ at: attempt.at, where: { store: 'night' as const, blockId: attempt.blockId, itemId: attempt.itemId, day: attempt.day, result: attempt.result },
        help: 'unknown' as const, kind: 'night', reviews: [], evidence: [`night:${attempt.blockId}:${attempt.itemId}`], key: false, night: attempt.result }))];
    if (!mapped && sharedHome) return inbox.length ? inbox.sort((a, b) => a.at.localeCompare(b.at)) : null;
    const refs = mapped ? mapped.flatMap(qualified => { const cut = qualified.lastIndexOf(':'); return cut > 0 ? [{ artifact: qualified.slice(0, cut), question: qualified.slice(cut + 1) }] : []; }) : null;
    const artifacts = refs ? [...new Set(refs.map(ref => ref.artifact))] : topic.homeArtifactId ? [topic.homeArtifactId] : [];
    const answers: Answer[] = [];
    for (const artifact of artifacts) for (const attempt of this.sources.attempts(artifact)) {
      if (refs && !refs.some(ref => ref.artifact === artifact && ref.question === attempt.questionId)) continue;
      answers.push({ at: attempt.createdAt, where: { store: 'document', artifactId: artifact, questionId: attempt.questionId }, help: attempt.assistance, kind: null, reviews: attempt.reviews, evidence: [attempt.id, ...attempt.reviews.map(review => review.id)],
        key: this.sources.aidStages(artifact, attempt.questionId).includes('solution') });
    }
    answers.push(...inbox);
    return answers.sort((a, b) => a.at.localeCompare(b.at));
  }

  private prerequisites(topic: LibraryTopic | null, names: string[], courses: Map<string, string[]>): ConceptState['prerequisites'] {
    if (topic && topic.prerequisites !== undefined) return { ids: topicPrerequisites(topic), source: 'tree' };
    const listed = names.filter(name => courses.has(name));
    if (listed.length) return { ids: [...new Set(listed.flatMap(name => courses.get(name)!))], source: 'course' };
    if (topic && topicPrerequisites(topic).length) return { ids: topicPrerequisites(topic), source: 'tree' };
    return { ids: [], source: 'none' };
  }
}

/** The version or revision current at a time: the last one published at or before it. */
function liveAt<T extends { at: string }>(list: readonly T[], at: string): T | undefined {
  return [...list].sort((a, b) => a.at.localeCompare(b.at)).filter(item => item.at <= at).at(-1);
}

const tokensOf = (text: string): string[] => text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(token => token.length > 2);

/** The mock record as the deciding evidence: kind `mock`, its date and the Board path of its debrief. Null when a later Board answer decides. */
function mockEvidenceOf(input: DegreeInput, mock: MockEvidence | undefined): ConceptDegreeRead['evidence'] {
  return mock && input.known && mockDecides(input.mock, input.answerAt) ? { kind: 'mock', at: mock.at, link: mock.ref } : null;
}

/** The last evidence, without text: the kind of answer (or a plain read), its date and a Board link. */
function evidenceOf(state: ConceptState): ConceptDegreeRead['evidence'] {
  const { result, read } = state;
  if (result.at && result.where) {
    const where = result.where;
    return { kind: result.kind ?? (where.store === 'document' ? 'document' : where.store), at: result.at,
      link: where.store === 'document' ? `/artifacts/${where.artifactId}` : where.store === 'inbox' ? '/inbox' : null };
  }
  if (read.state === 'seen') return { kind: 'read', at: read.at, link: read.page ? `/artifacts/${read.page}` : null };
  return null;
}

const unknown = (): ConceptResult => ({ label: 'unknown', verdict: null, help: null, kind: null, at: null, where: null });

/** The last answer decides the label; its last completed review gives the verdict. */
function result(answers: Answer[], evidence: boolean): ConceptResult {
  const last = answers.at(-1);
  if (!last) return { label: 'never-tried', verdict: null, help: null, kind: null, at: null, where: null, ...(evidence ? { evidence: [] } : {}) };
  if (last.night) {
    // #467: graded by the Board against the Tutor's key (choice, number), or waiting for the Tutor (a short answer).
    const label: ResultLabel = last.night === 'correct' ? 'recalled' : last.night === 'recorded' ? 'pending' : 'tried';
    // The label after a non-night pass stays « réussi » (with its help) while the last-answer line names the night and its result.
    // The degree read lowers it by one for a missed night choice (shared/concept-degree.ts, #497 phase 2); time alone never lowers.
    const earlier = answers.filter(answer => !answer.night);
    const kept = earlier.length ? result(earlier, false) : null;
    if (kept && (kept.label === 'passed' || kept.label === 'passed-alone'))
      return { label: kept.label, verdict: kept.verdict, help: kept.help, kind: 'night', at: last.at, keptAt: kept.at, where: last.where, ...(evidence ? { evidence: last.evidence } : {}) };
    // No review verdict: the Board graded a recall against a key; nobody reviewed a pass.
    return { label, verdict: null, help: 'unknown', kind: 'night', at: last.at, where: last.where, ...(evidence ? { evidence: last.evidence } : {}) };
  }
  const verdict = [...last.reviews].reverse().find(review => review.status === 'completed')?.result ?? null;
  const label: ResultLabel = verdict === null ? 'pending' : verdict === 'ungraded' ? 'not-graded' : verdict === 'pass' ? 'passed' : 'tried';
  return { label, verdict, help: last.help, kind: last.kind, at: last.at, where: last.where, ...(evidence ? { evidence: last.evidence } : {}) };
}
