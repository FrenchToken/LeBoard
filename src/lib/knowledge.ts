import type { ArtifactAttempt, ArtifactDetail, ArtifactSummary, CourseView } from '../../shared/artifacts';
import type { NativeDocument } from '../../shared/native-documents';
import { SYNTHESIS_PREFIX, isSynthesisDocument } from '../../shared/catalogue';

import { learningAxes, type AxisConfig, type AxisLabel } from './learningAxes';
import { gatesOf, lessonOrder, nativeDocumentOf, replyOf, shortTitle, type CardReply } from './nativeDocument';

/*
 * Apprendre, as pure data (agora 2026-10-25, tours 10–12, D19–D25).
 *
 * - Sources: the external material Owner chose, as each document declares it
 *   (`origin`). A registered course is shown as an ordered collection of its
 *   external documents (never called a « cours » here); every other external
 *   document is an isolated resource. Work and unspecified documents stay in
 *   Documents, linked from Savoir as evidence.
 * - Savoir: his course by concept, built only from those sources. A concept
 *   is a course file's concept; its home domain is one of the eight radar
 *   axes, from a provisional display file. Its page lists where it is seen,
 *   the questions on it and his answers, all read from the API.
 *
 * Nothing here scores, ranks or invents: an unknown stays unknown, an
 * unplaced concept is listed « à classer », a missing document is said so.
 */

/* ───────────── Which documents belong to Apprendre ───────────── */

/** A consolidated concept page, written by the Tutor from the sources: shown in Savoir, never in Sources. */
export { SYNTHESIS_PREFIX };

export const isSynthesis = (artifact: Pick<ArtifactSummary, 'id'>) => isSynthesisDocument(artifact);

export type OriginKind = 'external' | 'work' | 'unspecified';

/**
 * What a document is about, as its author declared it (`origin`, projected by
 * the server). Never inferred from its creator, its answer context, a course
 * that lists it, its concepts, its title or a link it cites: a summary without
 * a declared kind (an older cached one) is unspecified.
 */
export function originOf(artifact: Pick<ArtifactSummary, 'origin'>): OriginKind {
  const kind = artifact.origin?.kind;
  return kind === 'external' || kind === 'work' ? kind : 'unspecified';
}

/** A source of Learn: declared external material Owner chose to understand, never a consolidated page. */
export const isExternalSource = (artifact: Pick<ArtifactSummary, 'id' | 'origin'>) => !isSynthesis(artifact) && originOf(artifact) === 'external';

/**
 * Whether a registered document is read in Apprendre: a declared external
 * source (Sources) or a consolidated concept page (Savoir). Work and
 * unspecified documents stay in Documents, even when a course lists them or
 * they name concepts; Savoir links to them as evidence.
 */
export const belongsToLearn = (artifact: Pick<ArtifactSummary, 'id' | 'origin'>) => isSynthesis(artifact) || isExternalSource(artifact);

/** A document (not a consolidated page) whose author declared no origin: said so in Documents, never shown as a source. */
export const originUnspecified = (artifact: Pick<ArtifactSummary, 'id' | 'origin'>) => !isSynthesis(artifact) && originOf(artifact) === 'unspecified';

/** The reader's own place kept by a redirect (`question`, `revision`, `view`, `at`); every other parameter dropped. */
export function readingParams(query: string): { question: string | null; revision: string | null; view: 'original' | null; at: string | null } {
  const params = new URLSearchParams(query);
  return { question: params.get('question'), revision: params.get('revision'), view: params.get('view') === 'original' ? 'original' : null, at: params.get('at') };
}

/* ───────────── Sources: collections and isolated resources ───────────── */

export interface CollectionDoc { id: string; artifact: ArtifactSummary | null; title: string }

export interface SourceCollection {
  id: string;
  /** The course's full title. */
  title: string;
  /** Its short name in the tree: the code before « · » (« CS336 »), else the title. */
  label: string;
  /** The word the documents' own titles use for one part (« cours », « séances »), plural; null when they share none. */
  unit: string | null;
  docs: CollectionDoc[];
  course: CourseView;
}

/** A code-like name: one word with a digit (« CS336 », « MS&E435 ») or in capitals. */
const isCode = (word: string) => /^[^\s·:–—]+$/.test(word) && (/\d/.test(word) || /^[A-Z&]{2,}$/.test(word));

export function collectionLabel(title: string): string {
  const head = title.split(' · ')[0]?.trim() ?? '';
  return head && head !== title.trim() && isCode(head) ? head : title;
}

/** French plural of a counted word read from the titles: « séance » → « séances », « cours » stays « cours ». */
const plural = (word: string) => (/[sxz]$/i.test(word) ? word : `${word}s`);

/**
 * The word the documents of a collection use for one part, when every short
 * title starts with the same word followed by a number (« Cours 2 · … »,
 * « Séance 0 · … »). Read from the titles; never guessed.
 */
export function collectionUnit(titles: string[]): string | null {
  if (titles.length < 2) return null;
  let word: string | null = null;
  for (const title of titles) {
    const match = /^(\p{L}+)\s+\d+\b/u.exec(title.trim());
    if (!match) return null;
    const next = match[1].toLocaleLowerCase('fr');
    if (word !== null && word !== next) return null;
    word = next;
  }
  return word ? plural(word) : null;
}

/**
 * Every registered course as an ordered collection of its declared external
 * documents (sections first, then the course's list). Consolidated pages,
 * work and unspecified documents are left out, without changing the course;
 * an entry the registry does not return stays listed as missing (its role is
 * unknown, never guessed). A course with no external document is no collection.
 * `fresh`: the library's own summaries, read more often than the courses: they
 * override a course's copy (its origin first), so a document reclassified in
 * either direction leaves or joins its collection at the next library read.
 */
export function sourceCollections(courses: CourseView[], fresh: ReadonlyMap<string, ArtifactSummary> = new Map()): SourceCollection[] {
  return courses.flatMap(course => {
    const byId = new Map(course.artifacts.map(artifact => [artifact.id, fresh.get(artifact.id) ?? artifact]));
    for (const id of lessonOrder(course)) { const known = fresh.get(id); if (known && !byId.has(id)) byId.set(id, known); }
    const ids = lessonOrder(course).filter(id => {
      const artifact = byId.get(id);
      return artifact ? isExternalSource(artifact) : !id.startsWith(SYNTHESIS_PREFIX);
    });
    if (!ids.some(id => byId.has(id))) return [];
    const docs = ids.map(id => {
      const artifact = byId.get(id) ?? null;
      return { id, artifact, title: artifact ? shortTitle(artifact.title, course.title) : id };
    });
    return [{ id: course.id, title: course.title, label: collectionLabel(course.title), unit: collectionUnit(docs.map(doc => doc.title)), docs, course }];
  });
}

/** Declared external documents no collection lists, newest first. */
export function isolatedResources(artifacts: ArtifactSummary[], collections: SourceCollection[]): ArtifactSummary[] {
  const listed = new Set(collections.flatMap(collection => collection.docs.map(doc => doc.id)));
  return artifacts
    .filter(artifact => isExternalSource(artifact) && !listed.has(artifact.id))
    .sort((a, b) => (Date.parse(b.registeredAt) || 0) - (Date.parse(a.registeredAt) || 0));
}

/** The first collection that lists a document, else null (an isolated resource). */
export function collectionOf(collections: SourceCollection[], artifactId: string): SourceCollection | null {
  return collections.find(collection => collection.docs.some(doc => doc.id === artifactId)) ?? null;
}

/* ───────────── What kind of source, and its original ───────────── */

export type SourceType = 'video' | 'paper' | 'podcast' | 'article' | 'link';

export interface SourceOrigin { type: SourceType; url: string | null }

export function classifyUrl(url: string): SourceType {
  let host = '';
  let path = '';
  try { const parsed = new URL(url); host = parsed.hostname.replace(/^www\./, ''); path = parsed.pathname.toLowerCase(); } catch { return 'link'; }
  if (/(^|\.)(youtube\.com|youtu\.be|vimeo\.com)$/.test(host)) return 'video';
  if (/(^|\.)(arxiv\.org|doi\.org|openreview\.net|aclanthology\.org)$/.test(host) || path.endsWith('.pdf')) return 'paper';
  if (/(^|\.)(podcasts\.apple\.com|open\.spotify\.com|overcast\.fm|pca\.st)$/.test(host)) return 'podcast';
  if (/(^|\.)(substack\.com|medium\.com)$/.test(host) || /(^|\.)blog\./.test(host) || path.includes('/blog/')) return 'article';
  return 'link';
}

/** A YouTube link without its start time: the original is the whole video, not a moment of it. */
function originalHref(url: string): string {
  try {
    const parsed = new URL(url);
    if (classifyUrl(url) === 'video') { parsed.searchParams.delete('t'); parsed.searchParams.delete('start'); }
    return parsed.toString();
  } catch { return url; }
}

/**
 * The resource a source page explains: only the address its author declared
 * (`origin.url` of an external document). A link it cites, a video it embeds
 * or its own registration address is never taken for its original. Null when
 * none is declared: the page is then a plain « Source », never a guessed kind.
 */
export function sourceOrigin(artifact: Pick<ArtifactSummary, 'origin'>): SourceOrigin | null {
  const url = artifact.origin?.kind === 'external' ? artifact.origin.url : null;
  return url && /^https?:/i.test(url) ? { type: classifyUrl(url), url: originalHref(url) } : null;
}

/* ───────────── Savoir: concepts and their domains ───────────── */

export interface KnowledgeConcept {
  id: string;
  title: string;
  summary: string;
  /** Courses that define it, in the API's order. */
  courseIds: string[];
  /** Documents the course files name for it: the concept's own list and the sections that list it. */
  artifactIds: string[];
  parentId: string | null;
  prerequisiteIds: string[];
  relatedIds: string[];
}

/**
 * Every concept of the registered courses, once per ID. The same ID in two
 * courses is the same concept: one page, with both courses' documents. The
 * first course gives its title and summary.
 */
export function knowledgeConcepts(courses: CourseView[]): KnowledgeConcept[] {
  const out = new Map<string, KnowledgeConcept>();
  for (const course of courses) {
    for (const concept of course.concepts) {
      const fromSections = course.sections.filter(section => section.conceptIds.includes(concept.id)).flatMap(section => section.artifactIds);
      const known = out.get(concept.id);
      if (!known) {
        out.set(concept.id, {
          id: concept.id, title: concept.title, summary: concept.summary, courseIds: [course.id],
          artifactIds: [...new Set([...concept.artifactIds, ...fromSections])],
          parentId: concept.parentId, prerequisiteIds: [...concept.prerequisiteIds], relatedIds: [...concept.relatedIds],
        });
        continue;
      }
      if (!known.courseIds.includes(course.id)) known.courseIds.push(course.id);
      known.artifactIds = [...new Set([...known.artifactIds, ...concept.artifactIds, ...fromSections])];
      known.prerequisiteIds = [...new Set([...known.prerequisiteIds, ...concept.prerequisiteIds])];
      known.relatedIds = [...new Set([...known.relatedIds, ...concept.relatedIds])];
      if (!known.summary && concept.summary) known.summary = concept.summary;
    }
  }
  return [...out.values()];
}

/**
 * Concepts that only a consolidated page defines (no course file lists them,
 * for example a mechanism learned during work sessions). The page's first
 * concept ID becomes a concept, titled and summarised by the page itself.
 */
export function synthesisConcepts(syntheses: Pick<ArtifactSummary, 'id' | 'title' | 'summary' | 'conceptIds'>[], known: ReadonlySet<string>): KnowledgeConcept[] {
  const out = new Map<string, KnowledgeConcept>();
  for (const page of syntheses) {
    const id = page.conceptIds[0];
    if (!id || known.has(id) || out.has(id)) continue;
    out.set(id, { id, title: page.title, summary: page.summary, courseIds: [], artifactIds: [], parentId: null, prerequisiteIds: [], relatedIds: [] });
  }
  return [...out.values()];
}

export interface DomainPlace { home: string; linked: string[] }
export interface KnowledgeDomains { version: number; concepts: Record<string, { home: string; linked?: string[] }> }

export const knowledgeDomains: KnowledgeDomains = { version: 1, concepts: {} };

export interface DomainGroup {
  id: string;
  label: AxisLabel;
  /** 1-based, the radar's order. */
  number: number;
  concepts: KnowledgeConcept[];
}

export interface ConceptsByDomain {
  domains: DomainGroup[];
  /** Concepts with no home domain in the display file, or one that is not an axis: listed « à classer », never dropped. */
  unsorted: KnowledgeConcept[];
  placeOf: Map<string, DomainPlace>;
}

/**
 * The concepts grouped by their home domain, in the radar's axis order; each
 * domain keeps the courses' order. Linked domains are kept for the concept's
 * page; they do not repeat the concept in the tree.
 */
export function conceptsByDomain(concepts: KnowledgeConcept[], axes: AxisConfig = learningAxes, domains: KnowledgeDomains = knowledgeDomains): ConceptsByDomain {
  const ids = new Set(axes.axes.map(axis => axis.id));
  const groups = axes.axes.map((axis, index): DomainGroup => ({ id: axis.id, label: axis.label, number: index + 1, concepts: [] }));
  const byId = new Map(groups.map(group => [group.id, group]));
  const unsorted: KnowledgeConcept[] = [];
  const placeOf = new Map<string, DomainPlace>();
  for (const concept of concepts) {
    const entry = domains.concepts[concept.id];
    if (!entry || !ids.has(entry.home)) { unsorted.push(concept); continue; }
    const linked = [...new Set((entry.linked ?? []).filter(id => ids.has(id) && id !== entry.home))];
    placeOf.set(concept.id, { home: entry.home, linked });
    byId.get(entry.home)?.concepts.push(concept);
  }
  return { domains: groups, unsorted, placeOf };
}

/* ───────────── Questions on a concept ───────────── */

/**
 * The concept a question checks, from its capability ID:
 * `concept:<course>.<concept>` (as the course pages write it) or a bare concept ID.
 * Any other capability (a skill, a task) names no concept.
 */
export function capabilityConcept(capabilityId: string | null | undefined): { courseId: string | null; conceptId: string } | null {
  const value = capabilityId?.trim() ?? '';
  if (!value) return null;
  if (value.startsWith('concept:')) {
    const rest = value.slice('concept:'.length);
    const dot = rest.indexOf('.');
    const conceptId = dot < 0 ? rest : rest.slice(dot + 1);
    return conceptId ? { courseId: dot < 0 ? null : rest.slice(0, dot), conceptId } : null;
  }
  return value.includes(':') ? null : { courseId: null, conceptId: value };
}

export const checksConcept = (capabilityId: string | null | undefined, conceptId: string) => capabilityConcept(capabilityId)?.conceptId === conceptId;

type DetailQuestion = ArtifactDetail['questions'][number];

/**
 * Whether a question counts for learning in Savoir. On a source or a
 * consolidated page, every question, as before. On work or unspecified
 * material, only a practice question whose answer route the server marks
 * learning-eligible: a design decision never becomes practice.
 */
export function learningQuestion(artifact: Pick<ArtifactSummary, 'id' | 'origin'>, question: Pick<DetailQuestion, 'purpose' | 'responseRoute'>): boolean {
  if (belongsToLearn(artifact)) return true;
  return question.purpose === 'practice' && question.responseRoute?.learningEligible === true;
}

export interface ConceptQuestion { artifactId: string; questionId: string; title: string }

/** The registered questions on a concept that count for learning, document by document, in each document's order. */
export function conceptQuestions(conceptId: string, details: ArtifactDetail[]): ConceptQuestion[] {
  return details.flatMap(detail => detail.questions
    .filter(question => checksConcept(question.capabilityId, conceptId) && learningQuestion(detail.artifact, question))
    .map(question => ({ artifactId: detail.artifact.id, questionId: question.id, title: question.title })));
}

export interface ConceptAttempt {
  attempt: ArtifactAttempt;
  artifactId: string;
  questionId: string;
  questionTitle: string;
  reply: CardReply;
}

/** His answers to those questions, newest first, each with the reply it has (a completed review, one running, or none). */
export function conceptAttempts(questions: ConceptQuestion[], details: ArtifactDetail[]): ConceptAttempt[] {
  const titles = new Map(questions.map(question => [`${question.artifactId}\n${question.questionId}`, question.title]));
  return details
    .flatMap(detail => detail.attempts.filter(attempt => titles.has(`${detail.artifact.id}\n${attempt.questionId}`)).map(attempt => ({
      attempt, artifactId: detail.artifact.id, questionId: attempt.questionId,
      questionTitle: titles.get(`${detail.artifact.id}\n${attempt.questionId}`) ?? attempt.questionId, reply: replyOf(attempt),
    })))
    .sort((a, b) => b.attempt.createdAt.localeCompare(a.attempt.createdAt));
}

/* ───────────── Where a concept is seen ───────────── */

/** Text compared without case, accents, punctuation or a leading « 3 · ». */
export function plainText(text: string): string {
  return text.normalize('NFD').replace(/[̀-ͯ]/g, '').toLocaleLowerCase('fr')
    .replace(/^\s*\d+\s*[·.:)–—-]\s*/, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

/**
 * The visible heading of a document that names a concept: its title written
 * in the heading (« 3 · Calcul ou mémoire : intensité arithmétique et
 * roofline » names « Intensité arithmétique »), else the part of a title
 * before « : » when it has at least two words (« Rappels CS336 : FLOPs,
 * octets, C/W » is named by « Palier 0 · Rappels CS336 »). Whole words only.
 * Worked material still locked is never read, so its headings never leak.
 * Null when no heading names it.
 */
export function namingHeading(title: string, document: NativeDocument, hidden: ReadonlySet<string> = new Set()): { blockId: string; text: string } | null {
  const full = plainText(title);
  const head = title.includes(' : ') ? plainText(title.split(' : ')[0]) : '';
  const names = [full, ...(head.split(' ').length >= 2 && head.length >= 8 ? [head] : [])].filter(name => name.length >= 4);
  for (const name of names) {
    for (const block of document.blocks) {
      if (block?.type !== 'heading' || hidden.has(block.id)) continue;
      if (` ${plainText(block.text)} `.includes(` ${name} `)) return { blockId: block.id, text: block.text };
    }
  }
  return null;
}

export type SeenPlace =
  | { kind: 'heading'; blockId: string; text: string }
  | { kind: 'question'; questionId: string; text: string }
  | null;

export interface SeenDoc { artifactId: string; title: string; place: SeenPlace }
/** `area`: a source (a collection, or single resources), or evidence read in Documents (work, or origin not declared). */
export interface SeenGroup { collection: SourceCollection | null; area: 'source' | 'work' | 'unspecified'; docs: SeenDoc[] }

/**
 * Every document that sees a concept: the sources grouped by collection,
 * single resources after them, then the work evidence and the documents whose
 * origin is not declared, both read in Documents. A document sees a concept
 * when its own concepts name it, the course files name it for it, or it asks a
 * question on it that counts for learning. Each goes to its exact place: the
 * heading that names the concept, else its first such question, else the
 * document's top. `details`: documents read so far; one not read yet is still
 * listed from the course files, without a place.
 */
export function seenIn(concept: Pick<KnowledgeConcept, 'id' | 'title' | 'artifactIds'>, collections: SourceCollection[], isolated: ArtifactSummary[],
  details: ReadonlyMap<string, ArtifactDetail>, evidence: ArtifactSummary[] = []): SeenGroup[] {
  const asks = (detail: ArtifactDetail) => detail.questions.find(item => checksConcept(item.capabilityId, concept.id) && learningQuestion(detail.artifact, item)) ?? null;
  const sees = (id: string, artifact: ArtifactSummary | null) => {
    if (artifact?.conceptIds.includes(concept.id) || concept.artifactIds.includes(id)) return true;
    const detail = details.get(id);
    return detail ? asks(detail) !== null : false;
  };
  const place = (id: string): SeenPlace => {
    const detail = details.get(id);
    const document = detail ? nativeDocumentOf(detail) : null;
    if (!detail || !document) return null;
    const hidden = gatesOf(document, detail.questions, detail.attempts, detail.artifact.revision).locked;
    const heading = namingHeading(concept.title, document, hidden);
    if (heading) return { kind: 'heading', ...heading };
    const question = asks(detail);
    return question ? { kind: 'question', questionId: question.id, text: question.title } : null;
  };
  const single = (artifact: ArtifactSummary): SeenDoc => ({ artifactId: artifact.id, title: artifact.title, place: place(artifact.id) });
  const groups: SeenGroup[] = [];
  for (const collection of collections) {
    const docs = collection.docs.filter(doc => sees(doc.id, doc.artifact)).map(doc => ({ artifactId: doc.id, title: doc.title, place: place(doc.id) }));
    if (docs.length) groups.push({ collection, area: 'source', docs });
  }
  const alone = isolated.filter(artifact => sees(artifact.id, artifact)).map(single);
  if (alone.length) groups.push({ collection: null, area: 'source', docs: alone });
  for (const area of ['work', 'unspecified'] as const) {
    const docs = evidence.filter(artifact => originOf(artifact) === area && sees(artifact.id, artifact)).map(single);
    if (docs.length) groups.push({ collection: null, area, docs });
  }
  return groups;
}

/** The consolidated page of a concept: a registered `savoir-…` document that names it, the newest first. */
export function synthesisOf(conceptId: string, artifacts: ArtifactSummary[]): ArtifactSummary | null {
  return artifacts
    .filter(artifact => isSynthesis(artifact) && artifact.conceptIds.includes(conceptId))
    .sort((a, b) => (Date.parse(b.registeredAt) || 0) - (Date.parse(a.registeredAt) || 0))[0] ?? null;
}

/**
 * The concept whose Savoir page reads this consolidated page: its first
 * concept (always a concept of the space, from a course file or from the page
 * itself), when this page is the one that concept shows (its newest). Null for
 * a page with no concept, or one a newer page replaces there: it is then read
 * in Documents, never shown as a source and never sent to another page.
 */
export function synthesisHome(page: Pick<ArtifactSummary, 'id' | 'conceptIds'>, artifacts: ArtifactSummary[]): string | null {
  const conceptId = isSynthesis(page) ? page.conceptIds[0] : undefined;
  return conceptId && synthesisOf(conceptId, artifacts)?.id === page.id ? conceptId : null;
}

/** The concepts a source nourishes: its own list, then those the course files tie to it, each once. */
export function conceptsOfSource(artifact: Pick<ArtifactSummary, 'id' | 'conceptIds'>, concepts: KnowledgeConcept[]): KnowledgeConcept[] {
  const byId = new Map(concepts.map(concept => [concept.id, concept]));
  const ids = [...artifact.conceptIds, ...concepts.filter(concept => concept.artifactIds.includes(artifact.id)).map(concept => concept.id)];
  return [...new Set(ids)].map(id => byId.get(id)).filter((concept): concept is KnowledgeConcept => concept !== undefined);
}

/* ───────────── The whole space, from the two reads ───────────── */

export interface ApprendreModel {
  collections: SourceCollection[];
  isolated: ArtifactSummary[];
  /** Consolidated concept pages (`savoir-…`). */
  syntheses: ArtifactSummary[];
  /**
   * Work and unspecified documents that a concept names: their own concepts,
   * or a course file's concept or section lists them. Read in Documents, shown
   * in Savoir as evidence; never a source, never a concept by themselves.
   */
  evidence: ArtifactSummary[];
  /** Every document the space reads: collections' documents, isolated resources, syntheses and evidence, once each. */
  documents: ArtifactSummary[];
  /** Every registered document by ID, whatever its origin: where an address is resolved. */
  registry: Map<string, ArtifactSummary>;
  concepts: KnowledgeConcept[];
  conceptById: Map<string, KnowledgeConcept>;
  domains: ConceptsByDomain;
}

/** Work and unspecified documents a concept names, the newest first. */
export function evidenceDocuments(artifacts: Iterable<ArtifactSummary>, concepts: KnowledgeConcept[]): ArtifactSummary[] {
  const named = new Set(concepts.flatMap(concept => concept.artifactIds));
  const known = new Set(concepts.map(concept => concept.id));
  return [...artifacts]
    .filter(artifact => !belongsToLearn(artifact) && (named.has(artifact.id) || artifact.conceptIds.some(id => known.has(id))))
    .sort((a, b) => (Date.parse(b.registeredAt) || 0) - (Date.parse(a.registeredAt) || 0));
}

/** The space from the courses and the library as the API returns them; either may still be missing (null). */
export function apprendreModel(courses: CourseView[] | null, artifacts: ArtifactSummary[] | null): ApprendreModel {
  const library = artifacts ?? [];
  // The library's own summary first (read every minute, courses every five); a course's copy only for a document the library did not return.
  const fresh = new Map(library.map(artifact => [artifact.id, artifact]));
  const registry = new Map<string, ArtifactSummary>();
  for (const course of courses ?? []) for (const artifact of course.artifacts) registry.set(artifact.id, artifact);
  for (const artifact of library) registry.set(artifact.id, artifact);
  const collections = sourceCollections(courses ?? [], fresh);
  const isolated = isolatedResources(library, collections);
  const syntheses = library.filter(artifact => isSynthesis(artifact));
  const fromCourses = knowledgeConcepts(courses ?? []);
  const concepts = [...fromCourses, ...synthesisConcepts(syntheses, new Set(fromCourses.map(concept => concept.id)))];
  const evidence = evidenceDocuments(registry.values(), concepts);
  const documents = new Map<string, ArtifactSummary>();
  for (const collection of collections) for (const doc of collection.docs) if (doc.artifact) documents.set(doc.id, doc.artifact);
  for (const artifact of [...isolated, ...syntheses, ...evidence]) documents.set(artifact.id, artifact);
  return {
    collections, isolated, syntheses, evidence, documents: [...documents.values()], registry, concepts,
    conceptById: new Map(concepts.map(concept => [concept.id, concept])), domains: conceptsByDomain(concepts),
  };
}
