import { strict as assert } from 'node:assert';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { AdaptiveQuestioning, buildConceptBrief, computeCalibrationGap } from '../server/adaptive-questioning';
import { ErrorBookStore } from '../server/error-book';
import { FsrsStore, fsrsNextInterval, fsrsRetrievability, fsrsStep } from '../server/fsrs';
import type { ConceptDegreeRead } from '../shared/concept-state';
import type { LibraryTreeView } from '../shared/library';

const DAY_MS = 86_400_000;

function makeTree(): LibraryTreeView {
  return {
    revision: 'rev-1',
    aliases: {},
    diagnostics: [],
    tree: {
      schema: 'board.library-tree/1',
      axes: [{ id: 'ml', label: { fr: 'ML', en: 'ML' }, competences: [] }],
      topics: [
        { id: 'kv-cache', kind: 'topic', title: 'KV Cache', axis: 'ml', parent: null, homeArtifactId: null, homeKind: 'savoir', aliases: [], questionIds: [], prerequisites: ['attention-math'], learning: null },
        { id: 'attention-math', kind: 'topic', title: 'Attention Math', axis: 'ml', parent: null, homeArtifactId: null, homeKind: 'savoir', aliases: [], questionIds: [], prerequisites: [], learning: null },
        { id: 'context-budget', kind: 'topic', title: 'Context Budget', axis: 'ml', parent: null, homeArtifactId: null, homeKind: 'savoir', aliases: [], questionIds: [], prerequisites: [], learning: null },
        { id: 'agent-loop', kind: 'topic', title: 'Agent Loop', axis: 'ml', parent: null, homeArtifactId: null, homeKind: 'savoir', aliases: [], questionIds: [], prerequisites: [], learning: null },
      ],
    },
  };
}

test('FSRS-5 power forgetting curve satisfies R(S, S) = 0.90 and interval inversion', () => {
  const s = 10;
  const rAtS = fsrsRetrievability(s, s);
  assert.ok(Math.abs(rAtS - 0.9) < 1e-6, `expected R(S,S)=0.90, got ${rAtS}`);
  const nextI = fsrsNextInterval(s, 0.9);
  assert.ok(Math.abs(nextI - s) < 1e-6, `expected optimal interval=${s}, got ${nextI}`);

  // Good reviews grow stability; lapse shrinks stability and increments lapses
  const t0 = Date.parse('2026-11-01T10:00:00Z');
  const s1 = fsrsStep(null, 3, t0);
  const s2 = fsrsStep(s1, 3, t0 + 4 * DAY_MS);
  assert.ok(s2.stability > s1.stability, 'Good recall after 4d must increase stability');
  const s3 = fsrsStep(s2, 1, t0 + 12 * DAY_MS);
  assert.ok(s3.stability < s2.stability, 'Again/lapse must shrink stability');
  assert.equal(s3.lapses, 1);
  assert.ok(s3.difficulty > s2.difficulty, 'Lapse must raise difficulty');
});

test('FsrsStore bootstraps idempotently from concept_evidence mocks and updates on new reviews', () => {
  const db = new DatabaseSync(':memory:');
  db.exec("\n    CREATE TABLE concept_evidence(\n      zephyr TEXT, question TEXT, concept TEXT, kind TEXT, at TEXT, at_ms INTEGER,\n      round TEXT, result TEXT, help TEXT, graders TEXT, agreed INTEGER, ref TEXT, recorded_at TEXT\n    );\n  ");
  const tMock = Date.parse('2026-11-19T16:00:00Z');
  db.prepare(`INSERT INTO concept_evidence VALUES ('R1','Q1','kv-cache','mock','2026-11-19T16:00:00Z',?,'mock','partial','none','["tutor"]',1,'/artifacts/r1','2026-11-19T17:00:00Z')`).run(tMock);
  db.prepare(`INSERT INTO concept_evidence VALUES ('R1','Q2','context-budget','mock','2026-11-19T16:00:00Z',?,'mock','fail','none','["tutor"]',1,'/artifacts/r1','2026-11-19T17:00:00Z')`).run(tMock);

  const nowMs = Date.parse('2026-11-30T14:00:00Z');
  const store = new FsrsStore({ db, libraryTree: makeTree, now: () => nowMs });

  const first = store.syncFromBoardEvidence();
  assert.equal(first.imported, 2);
  const second = store.syncFromBoardEvidence();
  assert.equal(second.imported, 0, 'sync must be idempotent');

  const due = store.dueQueue(10);
  assert.ok(due.some(c => c.conceptId === 'context-budget' && c.status === 'overdue'));
  assert.ok(due.some(c => c.conceptId === 'kv-cache' && (c.status === 'overdue' || c.status === 'due')));

  // Record a strong pass on context-budget today -> status flips to fresh
  const updated = store.recordReview({ conceptId: 'context-budget', rating: 3, source: 'tutor' });
  assert.equal(updated.reps, 2);
  assert.equal(updated.status, 'fresh');
  assert.ok(updated.retrievability > 0.99);
});

test('ErrorBookStore deduplicates patterns, increments occurrences, resolves, and re-activates on repeat', () => {
  const db = new DatabaseSync(':memory:');
  const eb = new ErrorBookStore(db, () => Date.parse('2026-11-30T14:00:00Z'));

  const e1 = eb.record({
    conceptId: 'kv-cache',
    pattern: 'Forgets factor of 2 for K and V tensors',
    wrongMentalModel: 'Counts only one hidden vector per layer per token.',
    correctMechanism: 'Must multiply by 2 because both Key and Value tensors are cached per layer.',
    triggerContext: 'Capacity estimation under time pressure',
  });
  assert.equal(e1.occurrences, 1);
  assert.equal(e1.status, 'active');

  // Same pattern with minor casing/punctuation differences increments occurrences
  const e2 = eb.record({
    conceptId: 'kv-cache',
    pattern: 'forgets factor of 2 for k and v tensors!',
    wrongMentalModel: 'Still forgets K+V factor of 2.',
    correctMechanism: '2 * layers * hidden_dim * bytes_per_elem * seq_len.',
  });
  assert.equal(e2.id, e1.id);
  assert.equal(e2.occurrences, 2);

  // Mark resolved
  const resolved = eb.update(e1.id, { status: 'resolved' });
  assert.equal(resolved?.status, 'resolved');
  assert.ok(resolved?.resolvedAt);
  assert.equal(eb.list({ conceptIds: ['kv-cache'], status: 'open' }).length, 0);

  // Repeat occurrence re-opens it!
  const reopened = eb.record({
    conceptId: 'kv-cache',
    pattern: 'Forgets factor of 2 for K and V tensors',
    wrongMentalModel: 'Slipped again on GQA calculation.',
    correctMechanism: 'Include factor 2 and n_kv_heads/n_heads ratio.',
  });
  assert.equal(reopened.status, 'active');
  assert.equal(reopened.occurrences, 3);
});

test('AdaptiveQuestioning selects the exact right questioning mode and calibration gap for all 5 performance profiles', () => {
  const baseDegree = (overrides: Partial<ConceptDegreeRead>): ConceptDegreeRead => ({
    id: 'kv-cache',
    name: 'KV Cache',
    known: true,
    degree: 1,
    degreeName: 'Seen',
    decidedBy: 'read',
    evidence: null,
    prerequisites: [],
    earlier: false,
    ownerClaim: null,
    ...overrides,
  });

  // 1. Prerequisite gap -> orient-and-scaffold
  const prereqBrief = buildConceptBrief({
    degreeRead: baseDegree({ degree: 1, prerequisites: [{ id: 'attention-math', name: 'Attention Math', degree: 0 }] }),
    fsrs: { conceptId: 'kv-cache', title: 'KV Cache', stabilityDays: 0, difficulty: 5, retrievability: 0, reps: 0, lapses: 0, lastReviewedAt: null, dueAt: null, elapsedDays: 0, scheduledDays: 0, status: 'new', urgency: 15, lastRating: null },
    activeErrors: [],
    prereqCards: new Map(),
    goalConcepts: new Set(['kv-cache']),
  });
  assert.equal(prereqBrief.recommendedMode, 'orient-and-scaffold');
  assert.equal(prereqBrief.scaffolding.showMechanismFirst, true);
  assert.equal(prereqBrief.goalAligned, true);

  // 2. Active Error Book entry -> targeted-misconception-probe
  const errorBrief = buildConceptBrief({
    degreeRead: baseDegree({ degree: 2, ownerClaim: { claim: 'knows', at: '2026-11-20T00:00:00Z' } }),
    fsrs: { conceptId: 'kv-cache', title: 'KV Cache', stabilityDays: 3, difficulty: 6, retrievability: 0.65, reps: 2, lapses: 1, lastReviewedAt: '2026-11-20T00:00:00Z', dueAt: '2026-11-23T00:00:00Z', elapsedDays: 10, scheduledDays: 3, status: 'overdue', urgency: 72, lastRating: 2 },
    activeErrors: [{ id: 'e1', conceptId: 'kv-cache', pattern: 'Missing K+V factor 2', wrongMentalModel: 'Only counts K', correctMechanism: 'Counts K and V', triggerContext: null, exampleRef: null, occurrences: 2, status: 'active', firstSeenAt: '2026-11-19T00:00:00Z', lastSeenAt: '2026-11-25T00:00:00Z', resolvedAt: null }],
    prereqCards: new Map(),
    goalConcepts: new Set(),
  });
  assert.equal(errorBrief.recommendedMode, 'targeted-misconception-probe');
  assert.equal(errorBrief.calibration, 'overconfident');
  assert.equal(errorBrief.scaffolding.suggestedFormat, 'contrast-misconception');

  // 3. Degree 3 overdue -> spaced-recall
  const recallBrief = buildConceptBrief({
    degreeRead: baseDegree({ degree: 3 }),
    fsrs: { conceptId: 'kv-cache', title: 'KV Cache', stabilityDays: 4, difficulty: 5, retrievability: 0.78, reps: 2, lapses: 0, lastReviewedAt: '2026-11-20T00:00:00Z', dueAt: '2026-11-24T00:00:00Z', elapsedDays: 10, scheduledDays: 4, status: 'overdue', urgency: 55, lastRating: 3 },
    activeErrors: [],
    prereqCards: new Map(),
    goalConcepts: new Set(),
  });
  assert.equal(recallBrief.recommendedMode, 'spaced-recall');
  assert.equal(recallBrief.scaffolding.showMechanismFirst, false);

  // 4. Degree 3 solid retention >24h -> unseen-variant-transfer
  const transferBrief = buildConceptBrief({
    degreeRead: baseDegree({ degree: 3 }),
    fsrs: { conceptId: 'kv-cache', title: 'KV Cache', stabilityDays: 12, difficulty: 4, retrievability: 0.92, reps: 3, lapses: 0, lastReviewedAt: '2026-11-27T00:00:00Z', dueAt: '2026-12-09T00:00:00Z', elapsedDays: 3, scheduledDays: 12, status: 'fading', urgency: 10, lastRating: 3 },
    activeErrors: [],
    prereqCards: new Map(),
    goalConcepts: new Set(),
  });
  assert.equal(transferBrief.recommendedMode, 'unseen-variant-transfer');
  assert.equal(transferBrief.scaffolding.maxHints, 0);

  // 5. Degree 4 fresh & error-free -> critique-or-skip
  const masteredBrief = buildConceptBrief({
    degreeRead: baseDegree({ degree: 4, ownerClaim: { claim: 'does-not-know', at: '2026-11-20T00:00:00Z' } }),
    fsrs: { conceptId: 'kv-cache', title: 'KV Cache', stabilityDays: 30, difficulty: 3, retrievability: 0.96, reps: 4, lapses: 0, lastReviewedAt: '2026-11-28T00:00:00Z', dueAt: '2026-12-28T00:00:00Z', elapsedDays: 2, scheduledDays: 30, status: 'fresh', urgency: 4, lastRating: 4 },
    activeErrors: [],
    prereqCards: new Map(),
    goalConcepts: new Set(),
  });
  assert.equal(masteredBrief.recommendedMode, 'critique-or-skip');
  assert.equal(masteredBrief.calibration, 'underconfident');
  assert.equal(computeCalibrationGap(4, masteredBrief.fsrs, 'does-not-know'), 'underconfident');
});

test('AdaptiveQuestioning.profile aggregates summary, due queue, and briefs end-to-end', () => {
  const db = new DatabaseSync(':memory:');
  const fsrs = new FsrsStore({ db, libraryTree: makeTree, now: () => Date.parse('2026-11-30T14:00:00Z') });
  const eb = new ErrorBookStore(db, () => Date.parse('2026-11-30T14:00:00Z'));

  fsrs.recordReview({ conceptId: 'agent-loop', rating: 1, source: 'mock', at: '2026-11-20T10:00:00Z' });
  eb.record({
    conceptId: 'agent-loop',
    pattern: 'Skips tool-error recovery invariant',
    wrongMentalModel: 'Assumes tool errors abort the loop immediately.',
    correctMechanism: 'Tool errors return as observations so the model can recover or retry boundedly.',
  });

  const engine = new AdaptiveQuestioning({
    degrees: ids => ids.map(id => ({ id, name: id, known: true, degree: 1, degreeName: 'Seen', decidedBy: 'mock', evidence: null, prerequisites: [], earlier: false, ownerClaim: null })),
    fsrs,
    errorBook: eb,
    activeGoals: () => [{ id: 'g1', title: 'Agent loop', concepts: ['agent-loop'], source: 'today' }],
    matchConcepts: () => ['agent-loop'],
  });

  const profile = engine.profile({ concepts: ['agent-loop'] });
  assert.equal(profile.summary.trackedConcepts, 1);
  assert.equal(profile.summary.activeErrors, 1);
  assert.equal(profile.briefs.length, 1);
  assert.equal(profile.briefs[0].recommendedMode, 'targeted-misconception-probe');
  assert.ok(profile.briefs[0].agentDirective.includes('Skips tool-error recovery invariant'));
});
