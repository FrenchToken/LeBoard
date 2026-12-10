/*
 * The evening course's input, bounded by construction (15/11). A strong model reads only a prepared summary under
 * PREPARED_SUMMARY_LIMIT, instructions included. Bulk material goes to the small reader first. Nothing is dropped in
 * silence: every changed document or evidence record is sent, summarized, omitted with a reason, or deferred to the
 * next run, and the receipt counts each group.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import type { CourseDocument, CourseView } from '../shared/artifacts';
import { renderPipelinePrompt } from './routine-prompts';
import { allowedSkillChars, PREPARED_SUMMARY_LIMIT } from './scheduled-reader-policy';
import { skillPromptValues, type LoadedSkill } from './skill-stage';

/** The whole consolidation prompt stays under this, a margin below the admission limit. */
export const CONSOLIDATION_PROMPT_TARGET = PREPARED_SUMMARY_LIMIT - 1_000;
/** All course context together. Long concept lists are cut and the cut is counted. */
export const COURSE_CONTEXT_BUDGET = 3_600;
/** One small-model reader call. Larger material is split into several calls. */
export const READER_CHUNK_LIMIT = 60_000;
export const DELTA_FALLBACK_DAYS = 7;
/** Current summaries of the sections the new material touches, so Opus may rewrite them. Counted in the prompt budget. */
export const SECTION_TEXT_BUDGET = 3_500;
/** A receipt keeps at most this many omitted references by name; the counts stay complete. */
const LISTED_OMISSIONS = 300;

export interface MaterialDocument {
  ref: string; id: string; title: string; page: boolean; origin: string | null; courseId: string | null;
  conceptIds: string[]; summary: string; changedAt: string; href: string;
}
export interface MaterialEvidence { ref: string; id: string; at: string; title: string; skillIds: string[]; result: string | null; assistance: string | null }
export interface CompactCourse {
  id: string; title: string; goal: string; concepts: [string, string][]; sections: [string, string][];
  next: [string, string, string][]; attempts: number; lastAttemptAt: string | null; hidden?: { concepts: number; sections: number };
}
export type OmitReason = 'unrelated' | 'not-returned' | 'unknown-course' | 'over-budget';
export interface Baseline { since: string; basis: 'last-success' | 'seven-days'; receipt: string | null; deferred: string[]; deferredSections: string[] }
/** One section whose stored summary is sent whole. Only these may receive `replaceSummary`. */
export interface SectionText { courseId: string; sectionId: string; summary: string }
export interface TouchedSection { courseId: string; sectionId: string; at: string }
export const sectionKey = (courseId: string, sectionId: string) => courseId + '/' + sectionId;

const clip = (value: unknown, max: number) => { const text = String(value ?? '').replace(/\s+/g, ' ').trim(); return text.length <= max ? text : max <= 1 ? '' : text.slice(0, max - 1) + '…'; };

/** The start of the last complete or partial run, and what it deferred. Without one: the last seven days. */
export function consolidationBaseline(dir: string, now = Date.now()): Baseline {
  let best: { startedAt: string; file: string; deferred: string[]; deferredSections: string[] } | null = null;
  const strings = (value: unknown) => Array.isArray(value) ? value.filter((r): r is string => typeof r === 'string') : [];
  let files: string[] = [];
  try { files = readdirSync(dir).filter(name => /^\d{4}-\d{2}-\d{2}\.json$/.test(name)); } catch { /* No receipt yet. */ }
  for (const file of files) {
    try {
      const receipt = JSON.parse(readFileSync(join(dir, file), 'utf8'));
      if (receipt?.kind !== 'course-consolidation' || !['complete', 'partial'].includes(receipt.status) || typeof receipt.startedAt !== 'string' || !Number.isFinite(Date.parse(receipt.startedAt))) continue;
      if (!best || receipt.startedAt > best.startedAt) best = { startedAt: receipt.startedAt, file, deferred: strings(receipt.material?.deferred), deferredSections: strings(receipt.material?.sectionTexts?.deferred) };
    } catch { /* A malformed receipt is not a success. */ }
  }
  if (best) return { since: best.startedAt, basis: 'last-success', receipt: best.file, deferred: best.deferred, deferredSections: best.deferredSections };
  return { since: new Date(now - DELTA_FALLBACK_DAYS * 86_400_000).toISOString(), basis: 'seven-days', receipt: null, deferred: [], deferredSections: [] };
}

/** New or changed since the baseline, plus what the last success deferred. Newest first. */
export function selectDelta(documents: MaterialDocument[], evidence: MaterialEvidence[], baseline: Baseline) {
  const deferred = new Set(baseline.deferred), since = Date.parse(baseline.since);
  const fresh = (at: string, ref: string) => deferred.has(ref) || !(Date.parse(at) <= since);
  return {
    documents: documents.filter(d => fresh(d.changedAt, d.ref)).sort((a, b) => b.changedAt.localeCompare(a.changedAt)),
    evidence: evidence.filter(e => fresh(e.at, e.ref)).sort((a, b) => b.at.localeCompare(a.at)),
  };
}

/** Per course: identities and titles, the next questions and attempt counts. No summaries, no answer texts. */
export function compactCourses(courses: CourseView[], budget = COURSE_CONTEXT_BUDGET): CompactCourse[] {
  const each = Math.floor(budget / Math.max(1, courses.length));
  return courses.map(c => {
    const course: CompactCourse = {
      id: c.id, title: clip(c.title, 120), goal: clip(c.goal, 240),
      concepts: c.concepts.map(k => [k.id, clip(k.title, 60)]), sections: c.sections.map(s => [s.id, clip(s.title, 60)]),
      next: c.next.slice(0, 5).map(n => [n.artifactId, n.questionId, n.reason]),
      attempts: c.attempts.length, lastAttemptAt: c.attempts.at(-1)?.createdAt ?? null,
    };
    const hidden = { concepts: 0, sections: 0 };
    while (JSON.stringify(course).length > each && course.concepts.length) { course.concepts.pop(); hidden.concepts++; course.hidden = hidden; }
    while (JSON.stringify(course).length > each && course.sections.length) { course.sections.pop(); hidden.sections++; course.hidden = hidden; }
    while (JSON.stringify(course).length > each && course.next.length > 1) course.next.pop();
    return course;
  });
}

/**
 * Sections the new material touches: a changed document is in the section, or shares a concept with it. `extra` adds
 * sections the reader proposed and sections the last success deferred. Each keeps the time of its oldest touch.
 */
export function touchedSections(stored: CourseDocument[], documents: MaterialDocument[], extra: TouchedSection[] = []): TouchedSection[] {
  const touched = new Map<string, TouchedSection>();
  const touch = (t: TouchedSection) => { const key = sectionKey(t.courseId, t.sectionId), prior = touched.get(key); if (!prior || t.at < prior.at) touched.set(key, t); };
  for (const course of stored) for (const section of course.sections) for (const doc of documents) {
    const viaConcept = section.conceptIds.some(id => doc.conceptIds.includes(id) || course.concepts.find(c => c.id === id)?.artifactIds.includes(doc.id));
    if (section.artifactIds.includes(doc.id) || viaConcept) touch({ courseId: course.id, sectionId: section.id, at: doc.changedAt });
  }
  for (const t of extra) if (stored.some(c => c.id === t.courseId && c.sections.some(s => s.id === t.sectionId))) touch(t);
  return [...touched.values()].sort((a, b) => a.at.localeCompare(b.at) || sectionKey(a.courseId, a.sectionId).localeCompare(sectionKey(b.courseId, b.sectionId)));
}
/** Whole stored summaries, oldest touch first, until the budget is full. The rest is deferred to the next run. */
export function selectSectionTexts(stored: CourseDocument[], touched: TouchedSection[], budget = SECTION_TEXT_BUDGET) {
  const texts: SectionText[] = [], deferred: string[] = [];
  let chars = 2;
  for (const t of touched) {
    const summary = stored.find(c => c.id === t.courseId)?.sections.find(s => s.id === t.sectionId)?.summary;
    if (summary === undefined) continue;
    const entry = { courseId: t.courseId, sectionId: t.sectionId, summary }, size = JSON.stringify(entry).length + 1;
    if (deferred.length || chars + size > budget) { deferred.push(sectionKey(t.courseId, t.sectionId)); continue; }
    texts.push(entry); chars += size;
  }
  return { texts, deferred, touched: touched.length, chars: texts.length ? chars : 0 };
}

const directDocument = (d: MaterialDocument) => ({ ref: d.ref, title: clip(d.title, 120), origin: d.origin, courseId: d.courseId, conceptIds: d.conceptIds.slice(0, 6), summary: clip(d.summary, 280), at: d.changedAt });
const directEvidence = (e: MaterialEvidence) => ({ ref: e.ref, at: e.at, title: clip(e.title, 120), skillIds: e.skillIds.slice(0, 4), result: e.result, assistance: e.assistance });

export type PreparedMaterial =
  | { mode: 'direct'; documents: ReturnType<typeof directDocument>[]; evidence: ReturnType<typeof directEvidence>[] }
  | { mode: 'reader'; courses: PreparedCourse[] };
export interface PreparedCourse { courseId: string; digest: string; refs: [string, string[], string[], string][] }

export class ConsolidationInputError extends Error { constructor(readonly code: 'COURSE_MATERIAL_TOO_LARGE') { super(code); } }

/** The one consolidation prompt. It refuses itself before admission does, with a code the Board can explain. */
export function consolidationPrompt(courses: CompactCourse[], material: PreparedMaterial, sectionTexts: SectionText[] = [], skill?: LoadedSkill): string {
  const prompt = renderPipelinePrompt('course-consolidation', { ...skillPromptValues(skill), context: JSON.stringify({ courses, sectionTexts, material }) });
  const extra = allowedSkillChars(skill?.loaded ? skill.chars : 0);
  if (prompt.length - extra >= PREPARED_SUMMARY_LIMIT) throw new ConsolidationInputError('COURSE_MATERIAL_TOO_LARGE');
  return prompt;
}
/** Characters left for prepared material once instructions and course context are counted. */
export function materialBudget(courses: CompactCourse[], sectionTexts: SectionText[] = [], skill?: LoadedSkill): number {
  const extra = allowedSkillChars(skill?.loaded ? skill.chars : 0);
  return CONSOLIDATION_PROMPT_TARGET + extra - renderPipelinePrompt('course-consolidation', { ...skillPromptValues(skill), context: JSON.stringify({ courses, sectionTexts, material: { mode: 'reader', courses: [] } }) }).length;
}

/** Direct when the compact material fits; otherwise the small reader prepares it first. */
export function planConsolidation(courses: CompactCourse[], documents: MaterialDocument[], evidence: MaterialEvidence[], sectionTexts: SectionText[] = [], skill?: LoadedSkill): { mode: 'direct'; prompt: string } | { mode: 'reader' } {
  const material: PreparedMaterial = { mode: 'direct', documents: documents.map(directDocument), evidence: evidence.map(directEvidence) };
  const prompt = renderPipelinePrompt('course-consolidation', { ...skillPromptValues(skill), context: JSON.stringify({ courses, sectionTexts, material }) });
  const extra = allowedSkillChars(skill?.loaded ? skill.chars : 0);
  return prompt.length < CONSOLIDATION_PROMPT_TARGET + extra ? { mode: 'direct', prompt } : { mode: 'reader' };
}

/* ───────────── Small reader ───────────── */

const ref = z.string().min(1).max(300), nodeId = z.string().min(1).max(200);
/** What the reader is asked for (JSON schema). Its answer is parsed with the loose twin below and clipped in code. */
export const CourseReaderSchema = z.object({
  courses: z.array(z.object({ courseId: nodeId, digest: z.string().max(500), refs: z.array(z.object({ ref, conceptIds: z.array(nodeId).max(8), sectionIds: z.array(nodeId).max(8), note: z.string().max(200) }).strict()).max(80) }).strict()).max(8),
  unrelated: z.array(ref).max(500),
}).strict();
const CourseReaderLoose = z.object({
  courses: z.array(z.object({ courseId: z.string(), digest: z.string(), refs: z.array(z.object({ ref: z.string(), conceptIds: z.array(z.string()), sectionIds: z.array(z.string()), note: z.string() })) })),
  unrelated: z.array(z.string()),
});
export type CourseReaderOutput = z.infer<typeof CourseReaderLoose>;
export const parseReaderOutput = (value: unknown): CourseReaderOutput => CourseReaderLoose.parse(value);

const readerDocument = (d: MaterialDocument) => ({ ref: d.ref, title: clip(d.title, 180), origin: d.origin, courseId: d.courseId, conceptIds: d.conceptIds.slice(0, 12), summary: clip(d.summary, 1_500), at: d.changedAt });

/** Reader prompts: courses first, then the changed material in chunks under READER_CHUNK_LIMIT. */
export function readerPrompts(courses: CompactCourse[], documents: MaterialDocument[], evidence: MaterialEvidence[], budget: number): string[] {
  const items = [...documents.map(readerDocument), ...evidence.map(directEvidence)];
  const head = (chunk: number, chunks: number) => renderPipelinePrompt('course-readers', { budget: String(budget), chunk: String(chunk), chunks: String(chunks) }) + JSON.stringify({ courses }) + '\n';
  const room = READER_CHUNK_LIMIT - head(99, 99).length;
  const groups: unknown[][] = [[]];
  let size = 0;
  for (const item of items) {
    const n = JSON.stringify(item).length + 1;
    if (size + n > room && groups.at(-1)!.length) { groups.push([]); size = 0; }
    groups.at(-1)!.push(item); size += n;
  }
  return groups.map((group, i) => head(i + 1, groups.length) + JSON.stringify({ material: group }));
}

export interface PreparedSummary {
  material: Extract<PreparedMaterial, { mode: 'reader' }>;
  summarized: string[]; omitted: { ref: string; reason: OmitReason }[]; invalidRefs: number; chars: number;
}
/**
 * Merges the reader answers and packs them into `budget` characters. A reference the reader invented is counted, never
 * sent. Material the reader did not return, put under an unknown course, or that does not fit, is deferred.
 */
export function prepareSummary(outputs: CourseReaderOutput[], courses: CompactCourse[], refs: string[], budget: number): PreparedSummary {
  const known = new Set(refs), byCourse = new Map(courses.map(c => [c.id, { courseId: c.id, digest: '', refs: [] as PreparedCourse['refs'] }]));
  const pending = new Map<string, PreparedCourse['refs'][number][]>(courses.map(c => [c.id, []]));
  const reasons = new Map<string, OmitReason>(), placed = new Set<string>();
  let invalidRefs = 0;
  for (const output of outputs) {
    for (const course of output.courses) {
      const target = byCourse.get(course.courseId);
      for (const item of course.refs) {
        if (!known.has(item.ref)) { invalidRefs++; continue; }
        if (!target) { if (!placed.has(item.ref)) reasons.set(item.ref, 'unknown-course'); continue; }
        if (pending.get(target.courseId)!.some(r => r[0] === item.ref)) continue;
        pending.get(target.courseId)!.push([item.ref, item.conceptIds.slice(0, 8), item.sectionIds.slice(0, 8), clip(item.note, 160)]);
        placed.add(item.ref); reasons.delete(item.ref);
      }
      if (target && course.digest.trim()) target.digest = clip([target.digest, course.digest].filter(Boolean).join(' '), 600);
    }
    for (const item of output.unrelated) {
      if (!known.has(item)) { invalidRefs++; continue; }
      if (!placed.has(item) && !reasons.has(item)) reasons.set(item, 'unrelated');
    }
  }
  const material: PreparedSummary['material'] = { mode: 'reader', courses: [...byCourse.values()].filter(c => c.digest || pending.get(c.courseId)!.length) };
  const size = () => JSON.stringify(material).length;
  // Digests first, then one reference per course in turn, so no course takes the whole budget.
  while (size() > budget && material.courses.some(c => c.digest)) { const longest = material.courses.reduce((a, b) => b.digest.length > a.digest.length ? b : a); longest.digest = clip(longest.digest, Math.max(0, Math.floor(longest.digest.length / 2))); }
  const queues = material.courses.map(c => ({ course: c, items: [...pending.get(c.courseId)!] }));
  const summarized: string[] = [];
  let full = false;
  while (!full && queues.some(q => q.items.length)) {
    for (const q of queues) {
      const item = q.items.shift(); if (!item) continue;
      q.course.refs.push(item);
      if (size() > budget) { q.course.refs.pop(); q.items.unshift(item); full = true; break; }
      summarized.push(item[0]);
    }
  }
  for (const q of queues) for (const item of q.items) if (!summarized.includes(item[0])) reasons.set(item[0], 'over-budget');
  material.courses = material.courses.filter(c => c.digest || c.refs.length);
  for (const r of refs) if (!summarized.includes(r) && !reasons.has(r)) reasons.set(r, 'not-returned');
  return { material, summarized, omitted: [...reasons].map(([ref, reason]) => ({ ref, reason })), invalidRefs, chars: size() };
}

/** Receipt lines: what was sent, summarized, omitted and deferred, per kind. Deferred references return next run. */
export function materialReceipt(input: {
  baseline: Baseline; mode: 'direct' | 'reader'; registered: { documents: number; evidence: number };
  documents: MaterialDocument[]; evidence: MaterialEvidence[]; prepared: PreparedSummary | null; promptChars: number;
  sections?: { texts: SectionText[]; deferred: string[]; touched: number; chars: number } | null; replaced?: string[];
}) {
  const omitted = input.prepared?.omitted ?? [], summarized = new Set(input.prepared?.summarized ?? []);
  const deferred = omitted.filter(o => o.reason !== 'unrelated').map(o => o.ref);
  const count = (items: { ref: string }[], total: number) => ({
    registered: total, changed: items.length,
    sent: input.mode === 'direct' ? items.length : 0,
    summarized: items.filter(i => summarized.has(i.ref)).length,
    omitted: items.filter(i => omitted.some(o => o.ref === i.ref)).length,
    deferred: items.filter(i => deferred.includes(i.ref)).length,
  });
  return {
    since: input.baseline.since, basis: input.baseline.basis, mode: input.mode,
    documents: count(input.documents, input.registered.documents), evidence: count(input.evidence, input.registered.evidence),
    omitted: omitted.slice(0, LISTED_OMISSIONS), omittedListed: Math.min(omitted.length, LISTED_OMISSIONS), deferred,
    promptChars: input.promptChars, summaryChars: input.prepared?.chars ?? null, invalidRefs: input.prepared?.invalidRefs ?? 0,
    sectionTexts: input.sections ? { touched: input.sections.touched, sent: input.sections.texts.map(t => sectionKey(t.courseId, t.sectionId)), deferred: input.sections.deferred, chars: input.sections.chars, replaced: input.replaced ?? [] } : null,
  };
}

/* ───────────── Bounded output ───────────── */

/** Opus proposes additions only; the program applies them to the stored course, so nothing it did not see is rewritten. */
export const ConsolidationOutputSchema = z.object({
  updates: z.array(z.object({
    courseId: nodeId,
    links: z.array(z.object({ artifactId: nodeId, conceptIds: z.array(nodeId).max(10), sectionIds: z.array(nodeId).max(10) }).strict()).max(40),
    newConcepts: z.array(z.object({ id: nodeId, title: z.string().min(1).max(180), summary: z.string().min(1).max(3000), parentId: nodeId.nullable(),
      relatedIds: z.array(nodeId).max(30), prerequisiteIds: z.array(nodeId).max(30), artifactIds: z.array(nodeId).min(1).max(20), sectionIds: z.array(nodeId).max(10) }).strict()).max(3),
    evidence: z.array(ref).max(20),
    replaceSummary: z.array(z.object({ sectionId: nodeId, summary: z.string().min(1).max(6000) }).strict()).max(10).default([]),
  }).strict()).max(8),
  reminder: z.object({ courseId: z.string(), artifactId: z.string().nullable(), questionId: z.string().nullable(), text: z.string().min(1).max(500) }).strict(),
  notes: z.array(z.string().max(1000)).max(12),
}).strict();
export type CoursePatch = z.infer<typeof ConsolidationOutputSchema>['updates'][number];

/** Applies one patch to the stored document. Null when it changes nothing. Throws the same codes as before. */
export function applyCoursePatch(stored: CourseDocument, patch: CoursePatch, known: { artifacts: Set<string>; sources: Set<string>; sentSections?: Set<string> }, consolidation: { at: string; note: string }): CourseDocument | null {
  const doc: CourseDocument = structuredClone(stored);
  const add = (list: string[], id: string) => { if (list.includes(id)) return false; list.push(id); return true; };
  let changed = false;
  const sources: string[] = [];
  for (const concept of patch.newConcepts) {
    if (doc.concepts.some(c => c.id === concept.id || c.title.trim().toLocaleLowerCase() === concept.title.trim().toLocaleLowerCase())) throw new Error('COURSE_STRUCTURE_CHANGE_REFUSED');
    if (concept.artifactIds.some(id => !known.artifacts.has(id))) throw new Error('COURSE_UNKNOWN_SOURCE');
    doc.concepts.push({ id: concept.id, title: concept.title, summary: concept.summary, parentId: concept.parentId, relatedIds: concept.relatedIds, prerequisiteIds: concept.prerequisiteIds, artifactIds: [...new Set(concept.artifactIds)] });
    for (const sectionId of concept.sectionIds) { const section = doc.sections.find(s => s.id === sectionId); if (!section) throw new Error('COURSE_UNKNOWN_NODE'); add(section.conceptIds, concept.id); }
    sources.push(...concept.artifactIds.map(id => 'artifact:' + id)); changed = true;
  }
  for (const link of patch.links) {
    if (!known.artifacts.has(link.artifactId)) throw new Error('COURSE_UNKNOWN_SOURCE');
    let placed = false;
    for (const id of link.conceptIds) { const concept = doc.concepts.find(c => c.id === id); if (!concept) throw new Error('COURSE_UNKNOWN_NODE'); changed = add(concept.artifactIds, link.artifactId) || changed; placed = true; }
    for (const id of link.sectionIds) { const section = doc.sections.find(s => s.id === id); if (!section) throw new Error('COURSE_UNKNOWN_NODE'); changed = add(section.artifactIds, link.artifactId) || changed; placed = true; }
    const member = placed || doc.concepts.some(c => c.artifactIds.includes(link.artifactId)) || doc.sections.some(s => s.artifactIds.includes(link.artifactId));
    if (!member) changed = add(doc.artifactIds, link.artifactId) || changed;
    sources.push('artifact:' + link.artifactId);
  }
  for (const item of patch.evidence) { if (!known.sources.has(item)) throw new Error('COURSE_UNKNOWN_EVIDENCE'); sources.push(item); }
  // A rewrite only for a section whose whole stored summary was sent this run; any other is refused.
  for (const edit of patch.replaceSummary ?? []) {
    if (!known.sentSections?.has(sectionKey(stored.id, edit.sectionId))) throw new Error('COURSE_SUMMARY_NOT_SENT');
    const section = doc.sections.find(s => s.id === edit.sectionId);
    if (!section) throw new Error('COURSE_UNKNOWN_NODE');
    if (section.summary !== edit.summary) { section.summary = edit.summary; changed = true; }
  }
  if (!changed && !patch.evidence.some(item => !stored.consolidation?.sources.includes(item))) return null;
  doc.consolidation = { at: consolidation.at, note: consolidation.note.slice(0, 3000) || 'Reviewed existing course connections.', sources: [...new Set([...(stored.consolidation?.sources ?? []), ...sources])].slice(-80) };
  return doc;
}

/** Readable reasons for a failed run, shown on the Board instead of a generic line. */
export const COURSE_FAILURE_REASONS: Record<string, string> = {
  COURSE_MATERIAL_TOO_LARGE: 'Too much material for one pass — split it.',
  ROUTINE_PREPARED_SUMMARY_TOO_LARGE: 'Too much material for one pass — split it.',
  COURSE_READER_FAILED: 'The small reader could not summarize the new material.',
  COURSE_READER_TIMEOUT: 'The small reader took too long.',
  COURSE_READER_INVALID_OUTPUT: 'The small reader returned an unreadable summary.',
  CLAUDE_PLAN_LIMIT_REACHED: 'The Claude plan limit was reached.',
  COURSE_MODEL_FAILED: 'The model failed while consolidating the courses.',
  COURSE_MODEL_TIMEOUT: 'The model took too long.',
  COURSE_INVALID_OUTPUT: 'The model returned an unreadable proposal.',
  COURSE_RUN_BUSY: 'Another evening course run was still in progress.',
  COURSE_REVISION_CONFLICT: 'A course changed during the run; nothing was overwritten.',
  COURSE_SUMMARY_NOT_SENT: 'The model tried to rewrite a section summary it was not given; nothing was written.',
};
export const courseFailureReason = (code: string) => COURSE_FAILURE_REASONS[code] ?? 'The evening course stopped with an error.';
