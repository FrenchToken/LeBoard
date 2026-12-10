import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import {
  applyCoursePatch, compactCourses, consolidationBaseline, consolidationPrompt, ConsolidationOutputSchema, materialBudget, materialReceipt,
  planConsolidation, prepareSummary, readerPrompts, selectDelta, selectSectionTexts, touchedSections, COURSE_CONTEXT_BUDGET, READER_CHUNK_LIMIT, SECTION_TEXT_BUDGET,
  type CourseReaderOutput, type MaterialDocument, type MaterialEvidence,
} from '../server/course-consolidation-input';
import { admitScheduledInput, PREPARED_SUMMARY_LIMIT } from '../server/scheduled-reader-policy';
import { EVENING_READERS_MIGRATION, RoutineStageSettings } from '../server/routine-stage-settings';
import { CourseSchema } from '../server/artifacts';
import type { CourseDocument, CourseView } from '../shared/artifacts';
import type { RoutineStageModel } from '../shared/workflow-details';

const opus: RoutineStageModel = { provider: 'claude', model: 'claude-opus-5-5', effort: 'high' };
const NOW = Date.parse('2026-11-15T19:00:00Z');
const at = (hoursAgo: number) => new Date(NOW - hoursAgo * 3_600_000).toISOString();
const words = (n: number, seed: string) => Array.from({ length: n }, (_, i) => `${seed}${i % 7}`).join(' ');

function course(id: string, concepts = 8, sections = 5): CourseView {
  const doc: CourseDocument = {
    schema: 'master-board.course/1', id, title: `Course ${id}`, goal: words(40, 'goal'), summary: words(300, 'summary'),
    concepts: Array.from({ length: concepts }, (_, i) => ({ id: `${id}-c${i}`, title: `Concept ${i} of ${id}`, summary: words(80, 'concept'), parentId: null, relatedIds: [], prerequisiteIds: [], artifactIds: [] })),
    sections: Array.from({ length: sections }, (_, i) => ({ id: `${id}-s${i}`, title: `Section ${i} of ${id}`, summary: words(60, 'section'), conceptIds: [], artifactIds: [] })),
    artifactIds: [], consolidation: null,
  };
  return { ...doc, revision: 'r-' + id, source: '/unused/' + id + '.json', warnings: [], artifacts: [],
    attempts: Array.from({ length: 6 }, (_, i) => ({ id: `${id}-a${i}`, createdAt: at(30 + i), text: words(150, 'answer') })) as unknown as CourseView['attempts'],
    next: [{ artifactId: `${id}-doc`, questionId: 'q1', reason: 'unanswered' }, { artifactId: `${id}-doc`, questionId: 'q2', reason: 'review-pending' }] };
}
const documents = (n: number, hoursAgo = 2): MaterialDocument[] => Array.from({ length: n }, (_, i) => ({
  ref: `artifact:doc-${i}`, id: `doc-${i}`, title: `Document ${i}: ${words(10, 'title')}`, page: i % 5 === 0, origin: i % 2 ? 'work' : 'external',
  courseId: i % 3 ? null : 'c0', conceptIds: i % 4 ? [] : ['c0-c1'], summary: words(300, 'body'), changedAt: at(hoursAgo + i / 100), href: `/bibliotheque/doc-${i}` }));
const evidence = (n: number, hoursAgo = 2): MaterialEvidence[] => Array.from({ length: n }, (_, i) => ({
  ref: `evidence:ev-${i}`, id: `ev-${i}`, at: at(hoursAgo + i / 100), title: `Evidence ${i}: ${words(8, 'proof')}`, skillIds: ['core:evals', 'core:agent-loop'], result: 'pass', assistance: 'none' }));
/** A reader that returns every reference with a note, as Haiku is asked to. */
const fullReader = (courses: string[], refs: string[]): CourseReaderOutput => ({
  courses: courses.map((id, k) => ({ courseId: id, digest: words(60, 'digest'), refs: refs.filter((_, i) => i % courses.length === k).map(ref => ({ ref, conceptIds: [id + '-c0'], sectionIds: [id + '-s0'], note: words(25, 'note') })) })),
  unrelated: [],
});

test('delta: the last successful receipt sets the start, its deferred references come back, and seven days without one', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mb-course-delta-'));
  try {
    assert.deepEqual({ ...consolidationBaseline(dir, NOW), since: undefined }, { since: undefined, basis: 'seven-days', receipt: null, deferred: [], deferredSections: [] });
    assert.equal(consolidationBaseline(dir, NOW).since, new Date(NOW - 7 * 86_400_000).toISOString());
    writeFileSync(join(dir, '2026-11-13.json'), JSON.stringify({ kind: 'course-consolidation', status: 'complete', startedAt: at(48), material: { deferred: ['artifact:old-deferred'] } }));
    writeFileSync(join(dir, '2026-11-14.json'), JSON.stringify({ kind: 'course-consolidation', status: 'failed', startedAt: at(24) }));
    writeFileSync(join(dir, '2026-11-15.json'), '{broken');
    const baseline = consolidationBaseline(dir, NOW);
    assert.equal(baseline.basis, 'last-success'); assert.equal(baseline.since, at(48), 'a failed run is not a baseline');
    assert.deepEqual(baseline.deferred, ['artifact:old-deferred']);
    const docs = [...documents(3, 1), { ...documents(1, 100)[0], ref: 'artifact:old', id: 'old' }, { ...documents(1, 100)[0], ref: 'artifact:old-deferred', id: 'old-deferred' }];
    const delta = selectDelta(docs, [...evidence(2, 1), ...evidence(1, 72).map(e => ({ ...e, ref: 'evidence:stale' }))], baseline);
    assert.deepEqual(delta.documents.map(d => d.id).sort(), ['doc-0', 'doc-1', 'doc-2', 'old-deferred']);
    assert.deepEqual(delta.evidence.map(e => e.ref), ['evidence:ev-0', 'evidence:ev-1'], 'newest first, unchanged evidence left out');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('course context stays under its budget and counts what it hides', () => {
  const courses = compactCourses([course('big', 100, 60), course('c1'), course('c2'), course('c3')]);
  assert.ok(JSON.stringify(courses).length <= COURSE_CONTEXT_BUDGET + 200);
  assert.ok((courses[0].hidden?.concepts ?? 0) > 0);
  assert.equal(courses[0].concepts.length + courses[0].hidden!.concepts, 100);
  assert.ok(!JSON.stringify(courses).includes('summary'), 'no course or concept summaries reach the strong model');
});

test('the 15/11 fixture (4 courses, 93 documents, 30 evidence) fits one bounded pass after the small reader', () => {
  const courses = compactCourses(['c0', 'c1', 'c2', 'c3'].map(id => course(id)));
  const docs = documents(93), ev = evidence(30), refs = [...docs.map(d => d.ref), ...ev.map(e => e.ref)];
  assert.equal(planConsolidation(courses, docs, ev).mode, 'reader');
  const budget = materialBudget(courses), prepared = prepareSummary([fullReader(['c0', 'c1', 'c2', 'c3'], refs)], courses, refs, budget);
  const prompt = consolidationPrompt(courses, prepared.material);
  assert.ok(prompt.length < PREPARED_SUMMARY_LIMIT, String(prompt.length));
  assert.doesNotThrow(() => admitScheduledInput(opus, 'prepared-summary', prompt));
  assert.equal(prepared.summarized.length + prepared.omitted.length, refs.length, 'every reference is summarized or listed as omitted');
});

test('normal growth cannot reach the admission refusal: 200 documents and 100 evidence items', () => {
  const courses = compactCourses(['c0', 'c1', 'c2', 'c3'].map(id => course(id)));
  const docs = documents(200), ev = evidence(100), refs = [...docs.map(d => d.ref), ...ev.map(e => e.ref)];
  assert.equal(planConsolidation(courses, docs, ev).mode, 'reader');
  const budget = materialBudget(courses), inputs = readerPrompts(courses, docs, ev, budget);
  assert.ok(inputs.length > 1 && inputs.every(p => p.length <= READER_CHUNK_LIMIT), 'bulk material is split for the small reader');
  // Two chunks answer separately; one invents a reference, one puts material under an unknown course.
  const half = Math.ceil(refs.length / 2);
  const first = fullReader(['c0', 'c1'], refs.slice(0, half)), second = fullReader(['c2', 'c3'], refs.slice(half, -10));
  first.courses[0].refs.push({ ref: 'artifact:invented', conceptIds: [], sectionIds: [], note: 'x' });
  second.courses.push({ courseId: 'unknown', digest: 'x', refs: refs.slice(-10, -5).map(ref => ({ ref, conceptIds: [], sectionIds: [], note: 'x' })) });
  second.unrelated.push(...refs.slice(-5));
  const prepared = prepareSummary([first, second], courses, refs, budget);
  const prompt = consolidationPrompt(courses, prepared.material);
  assert.ok(prompt.length < PREPARED_SUMMARY_LIMIT, String(prompt.length));
  assert.doesNotThrow(() => admitScheduledInput(opus, 'prepared-summary', prompt));
  assert.equal(prepared.invalidRefs, 1);
  const reasons = (r: string) => prepared.omitted.filter(o => o.reason === r).length;
  assert.equal(reasons('unknown-course'), 5); assert.equal(reasons('unrelated'), 5);
  assert.ok(reasons('over-budget') > 0, 'the rest does not fit and is deferred, not dropped');
  assert.equal(prepared.summarized.length + prepared.omitted.length, refs.length);
  const receipt = materialReceipt({ baseline: { since: at(24), basis: 'last-success', receipt: 'x', deferred: [], deferredSections: [] }, mode: 'reader', registered: { documents: 250, evidence: 120 }, documents: docs, evidence: ev, prepared, promptChars: prompt.length });
  assert.equal(receipt.documents.changed, 200); assert.equal(receipt.evidence.changed, 100); assert.equal(receipt.documents.sent, 0);
  assert.equal(receipt.documents.summarized + receipt.evidence.summarized, prepared.summarized.length);
  assert.equal(receipt.deferred.length, prepared.omitted.length - reasons('unrelated'), 'unrelated material is not retried; the rest is');
  assert.equal(receipt.promptChars, prompt.length); assert.equal(receipt.summaryChars, prepared.chars);
});

test('a small delta goes direct, with no reader', () => {
  const courses = compactCourses(['c0', 'c1', 'c2', 'c3'].map(id => course(id)));
  const plan = planConsolidation(courses, documents(6), evidence(5));
  assert.equal(plan.mode, 'direct');
  if (plan.mode === 'direct') { assert.ok(plan.prompt.length < PREPARED_SUMMARY_LIMIT); assert.match(plan.prompt, /"mode":"direct"/); }
});

test('patches add links and concepts to the stored course and never rewrite what Opus did not see', () => {
  const { revision: _r, source: _s, warnings: _w, artifacts: _a, attempts: _t, next: _n, ...raw } = course('c0');
  const stored = CourseSchema.parse(raw) as CourseDocument;
  const known = { artifacts: new Set(['doc-1', 'doc-2']), sources: new Set(['evidence:ev-1']) }, when = { at: at(0), note: 'Linked doc-1.' };
  const patch = ConsolidationOutputSchema.parse({ updates: [{ courseId: 'c0', links: [{ artifactId: 'doc-1', conceptIds: ['c0-c1'], sectionIds: ['c0-s0'] }, { artifactId: 'doc-2', conceptIds: [], sectionIds: [] }],
    newConcepts: [{ id: 'c0-new', title: 'A new concept', summary: 'Grounded in doc-1.', parentId: 'c0-c1', relatedIds: [], prerequisiteIds: [], artifactIds: ['doc-1'], sectionIds: ['c0-s1'] }], evidence: ['evidence:ev-1'] }],
    reminder: { courseId: 'c0', artifactId: null, questionId: null, text: 'Reprendre.' }, notes: [] }).updates[0];
  const doc = applyCoursePatch(stored, patch, known, when)!;
  CourseSchema.parse(doc);
  assert.deepEqual(doc.concepts.find(c => c.id === 'c0-c1')!.artifactIds, ['doc-1']);
  assert.deepEqual(doc.sections[0].artifactIds, ['doc-1']); assert.deepEqual(doc.sections[1].conceptIds, ['c0-new']);
  assert.deepEqual(doc.artifactIds, ['doc-2'], 'an unplaced link joins the course');
  assert.equal(doc.summary, stored.summary); assert.equal(doc.goal, stored.goal);
  assert.deepEqual(doc.concepts.slice(0, 8).map(c => c.summary), stored.concepts.map(c => c.summary), 'existing summaries are unchanged');
  assert.deepEqual(doc.consolidation?.sources, ['artifact:doc-1', 'artifact:doc-2', 'evidence:ev-1']);
  assert.equal(applyCoursePatch(doc, { courseId: 'c0', links: [{ artifactId: 'doc-1', conceptIds: ['c0-c1'], sectionIds: [] }], newConcepts: [], evidence: [], replaceSummary: [] }, known, when), null, 'a repeated link changes nothing');
  assert.throws(() => applyCoursePatch(stored, { ...patch, links: [{ artifactId: 'unknown', conceptIds: [], sectionIds: [] }] }, known, when), /COURSE_UNKNOWN_SOURCE/);
  assert.throws(() => applyCoursePatch(stored, { ...patch, links: [{ artifactId: 'doc-1', conceptIds: ['nope'], sectionIds: [] }] }, known, when), /COURSE_UNKNOWN_NODE/);
  assert.throws(() => applyCoursePatch(stored, { ...patch, evidence: ['evidence:invented'] }, known, when), /COURSE_UNKNOWN_EVIDENCE/);
  assert.throws(() => applyCoursePatch(stored, { ...patch, newConcepts: [{ ...patch.newConcepts[0], id: 'c0-c2' }] }, known, when), /COURSE_STRUCTURE_CHANGE_REFUSED/);
});

test('the evening course gets a small reader stage once; consolidation and later choices are kept', () => {
  const fresh = new DatabaseSync(':memory:');
  assert.deepEqual(new RoutineStageSettings(fresh).get('evening-course').stages.readers, { provider: 'claude', model: 'claude-haiku-5-5', effort: 'medium' });
  assert.equal(new RoutineStageSettings(fresh).get('evening-course').version, 1);
  fresh.close();
  const db = new DatabaseSync(':memory:');
  new RoutineStageSettings(db);
  db.prepare("UPDATE routine_stage_settings SET payload=json_set(payload,'$.after',json(?)) WHERE routine_id='evening-course' AND version=1").run(JSON.stringify({ consolidation: { provider: 'claude', model: 'claude-sonnet-5-5', effort: 'low' } }));
  db.prepare('DELETE FROM workflow_settings_migrations WHERE id=?').run(EVENING_READERS_MIGRATION);
  const settings = new RoutineStageSettings(db), entry = settings.get('evening-course');
  assert.equal(entry.version, 2);
  assert.deepEqual(entry.stages, { readers: { provider: 'claude', model: 'claude-haiku-5-5', effort: 'medium' }, consolidation: { provider: 'claude', model: 'claude-sonnet-5-5', effort: 'low' } });
  assert.equal(new RoutineStageSettings(db).get('evening-course').version, 2, 'idempotent');
  assert.throws(() => settings.mutate('evening-course', { requestId: randomUUID(), expectedVersion: 2, reason: 'Synthetic.', stages: { ...entry.stages, readers: opus } }), /ROUTINE_BULK_MODEL_REFUSED/);
  db.close();
});

const storedCourse = (id: string): CourseDocument => { const { revision: _r, source: _s, warnings: _w, artifacts: _a, attempts: _t, next: _n, ...raw } = course(id); return CourseSchema.parse(raw) as CourseDocument; };

test('touched sections send their whole summary, oldest touch first; the rest is deferred and comes back next run', () => {
  const c0 = storedCourse('c0'), c1 = storedCourse('c1');
  c0.sections[0].artifactIds = ['doc-1']; // in the section
  c0.sections[1].conceptIds = ['c0-c3']; c0.concepts[3].artifactIds = ['doc-2']; // through a concept
  c1.sections[2].conceptIds = ['c1-c0']; // the document declares the concept
  c0.sections[3].summary = 'x'.repeat(SECTION_TEXT_BUDGET); // too long to fit after the others
  c0.sections[3].artifactIds = ['doc-3'];
  const docs = documents(4).map((d, i) => ({ ...d, conceptIds: i === 0 ? ['c1-c0'] : [], changedAt: at(10 - i) }));
  const touched = touchedSections([c0, c1], docs, [{ courseId: 'c1', sectionId: 'c1-s4', at: '' }, { courseId: 'c1', sectionId: 'nope', at: '' }]);
  assert.deepEqual(touched.map(t => t.courseId + '/' + t.sectionId), ['c1/c1-s4', 'c1/c1-s2', 'c0/c0-s0', 'c0/c0-s1', 'c0/c0-s3'], 'deferred first, then oldest material; an unknown section is ignored');
  const picked = selectSectionTexts([c0, c1], touched);
  assert.deepEqual(picked.texts.map(t => t.sectionId), ['c1-s4', 'c1-s2', 'c0-s0', 'c0-s1']);
  assert.equal(picked.texts[2].summary, c0.sections[0].summary, 'the whole stored text, not a clip');
  assert.deepEqual(picked.deferred, ['c0/c0-s3']); assert.ok(picked.chars <= SECTION_TEXT_BUDGET);
  // The deferred section returns with the next run's baseline.
  const dir = mkdtempSync(join(tmpdir(), 'mb-course-sections-'));
  try {
    writeFileSync(join(dir, '2026-11-15.json'), JSON.stringify({ kind: 'course-consolidation', status: 'complete', startedAt: at(1), material: { deferred: [], sectionTexts: { deferred: picked.deferred } } }));
    assert.deepEqual(consolidationBaseline(dir, NOW).deferredSections, ['c0/c0-s3']);
  } finally { rmSync(dir, { recursive: true, force: true }); }
  // Section texts count in the same budget: the 200/100 case still fits and is admitted.
  const courses = compactCourses(['c0', 'c1', 'c2', 'c3'].map(id => course(id)));
  const many = documents(200), ev = evidence(100), refs = [...many.map(d => d.ref), ...ev.map(e => e.ref)];
  const texts = selectSectionTexts(['c0', 'c1', 'c2', 'c3'].map(storedCourse), ['c0', 'c1', 'c2', 'c3'].flatMap(id => [0, 1, 2, 3, 4].map(k => ({ courseId: id, sectionId: `${id}-s${k}`, at: at(k) })))).texts;
  assert.ok(texts.length > 0);
  const budget = materialBudget(courses, texts);
  assert.ok(budget < materialBudget(courses), 'section texts reduce the material budget');
  const prompt = consolidationPrompt(courses, prepareSummary([fullReader(['c0', 'c1', 'c2', 'c3'], refs)], courses, refs, budget).material, texts);
  assert.ok(prompt.length < PREPARED_SUMMARY_LIMIT, String(prompt.length));
  assert.doesNotThrow(() => admitScheduledInput(opus, 'prepared-summary', prompt));
});

test('replaceSummary rewrites only a section whose text was sent', () => {
  const stored = storedCourse('c0'), known = { artifacts: new Set<string>(), sources: new Set<string>(), sentSections: new Set(['c0/c0-s1']) }, when = { at: at(0), note: 'Rewrote one section.' };
  const patch = (sectionId: string) => ({ courseId: 'c0', links: [], newConcepts: [], evidence: [], replaceSummary: [{ sectionId, summary: 'A rewritten summary.' }] });
  const doc = applyCoursePatch(stored, patch('c0-s1'), known, when)!;
  assert.equal(doc.sections[1].summary, 'A rewritten summary.');
  assert.deepEqual(doc.sections.filter((_, i) => i !== 1).map(s => s.summary), stored.sections.filter((_, i) => i !== 1).map(s => s.summary));
  assert.throws(() => applyCoursePatch(stored, patch('c0-s2'), known, when), /COURSE_SUMMARY_NOT_SENT/);
  assert.throws(() => applyCoursePatch(stored, patch('c0-s1'), { ...known, sentSections: undefined }, when), /COURSE_SUMMARY_NOT_SENT/);
  assert.equal(applyCoursePatch(doc, patch('c0-s1'), known, when), null, 'the same text again changes nothing');
  assert.deepEqual(ConsolidationOutputSchema.parse({ updates: [{ courseId: 'c0', links: [], newConcepts: [], evidence: [] }], reminder: { courseId: 'c0', artifactId: null, questionId: null, text: 'x' }, notes: [] }).updates[0].replaceSummary, [], 'optional in the answer');
});
