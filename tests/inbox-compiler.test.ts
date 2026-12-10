import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { QuestionSchema } from '../server/attention';
import {
  compileInboxIntent,
  recordInboxLearningSignal,
  validateInboxCardQuality,
  verifyLockedFacts,
} from '../server/inbox-compiler';
import type { InboxIntent } from '../shared/inbox-compiler';

/** Exact counter-example card from card_8c6a3e10_unmasked.png (wall-of-text Study card). */
const RAW_BAD_CARD_8C6A3E10 = {
  schema: 'board.question/1',
  format: 'choose',
  purpose: 'decision',
  importance: 'important',
  learning: 'high',
  subject: 'other',
  concepts: ['evals'],
  title: 'LTDv2 : 100× tué sur ±0,010 — quel angle défendre ?',
  ask: 'Quel cadrage veux-tu retenir pour la fiche LeBoard et ton pitch Meridian demain 14 h ?',
  comesFrom: "Tu prépares ton zephyr Meridian AI demain 14 h sur nos deux projets (GateEOIR sur DroneVehicle + Gatekeeper sur WACV 2026 LTDv2).",
  standsNow:
    'Sur LTDv2 (43 850 images, 1 000 tirages), 438 labels (1 %) déclenchent le KILL sur ±0,010 mais réduisent la RMSE de 40 % vs clips stratifiés et attrapent l’INT8 saboté ; 5 % (20×) atteint p95 = 0,0116.',
  options: [
    { id: 'honest_20x', label: 'Assumer le KILL 100× et défendre le gain mesuré (20× + −40 % RMSE)' },
    { id: 'binary_1pct', label: 'Recadrer le 100× en alerte binaire SHIP / BLOCK à 438 labels (1 %)' },
    { id: 'gateeoir_lead', label: 'Mettre GateEOIR (2,81 Mo INT8) en tête et LTDv2 en annexe' },
  ],
  decision: {
    scenario:
      'Résultat réel WACV 2026 LTDv2 (43 850 images, 8 mois, 1 000 tirages, 02/12/2026) : perte INT8 standard = −2,95 pts, INT8 saboté = −6,61 pts. À 438 labels (1 %), notre méthode bat toutes les baselines (RMSE 0,0128 vs 0,0215 clips stratifiés) mais dépasse ±0,010 dans 38,7 % des tirages (KILL). À 2 192 labels (5 % = 20×), RMSE = 0,0060 et p95 = 0,0116.',
    lenses: [
      {
        id: 'pitch',
        title: 'Ce que tu défends demain',
        kind: 'other',
        cells: [
          { optionId: 'honest_20x', summary: '20× + −40 % RMSE', blocks: [{ type: 'text', text: 'On garde 20× (5 % = 2 192 img, p95 = 0,0116) et −40 % RMSE vs clips stratifiés.' }] },
          { optionId: 'binary_1pct', summary: 'Alerte binaire', blocks: [{ type: 'text', text: 'On recalcule post-hoc la probabilité de bloquer int8_bad (−6,6 pts) avec 438 labels.' }] },
          { optionId: 'gateeoir_lead', summary: 'GateEOIR d’abord', blocks: [{ type: 'text', text: 'GateEOIR 2,81 Mo INT8 en tête ; LTDv2 en encadré.' }] },
        ],
      },
    ],
    agentView: {
      pick: 'honest_20x',
      reason: 'Honnête et mesuré.',
      options: [
        { optionId: 'honest_20x', text: 'Gain 20× prouvé.' },
        { optionId: 'binary_1pct', text: 'Recadrage post-hoc.' },
        { optionId: 'gateeoir_lead', text: 'Moins complet sur LTDv2.' },
      ],
    },
  },
  accepts: { text: true },
};

const MERIDIAN_INTENT: InboxIntent = {
  kind: 'decision',
  lang: 'fr',
  subject: 'other',
  importance: 'important',
  learning: 'high',
  concepts: ['evals'],
  title: 'Quel résultat mettre en avant demain à 14 h ?',
  ask: "Quelle histoire veux-tu défendre dans ta fiche LeBoard et demain en zephyr Meridian ?",
  rawContext:
    'Notre test sur 43 850 images thermiques (8 mois) vient de finir sur le GPU. À 1 % (438 images), notre méthode réduit la RMSE de 40 % vs clips stratifiés mais dépasse ±1 point (KILL sur ±0,010) ; à 5 % (2 192 images, soit 20× moins que 100 % = 43 850), p95 atteint ±1,16 point et on bloque toujours int8_bad.',
  lockedFacts: [
    { id: 'total_images', label: 'Images totales (100 %)', value: '43 850', source: 'WACV 2026 LTDv2' },
    { id: 'budget_1pct', label: 'Budget 1 %', value: '438', unit: 'images', source: 'run GPU LTDv2' },
    { id: 'budget_5pct', label: 'Budget 5 % (20×)', value: '2 192', unit: 'images', source: 'run GPU LTDv2' },
    { id: 'p95_5pct', label: 'Erreur max (950/1000)', value: '±1,16', unit: 'pt', source: 'run GPU LTDv2' },
    { id: 'rmse_gain', label: 'Gain erreur vs classique', value: '40 %', source: 'run GPU LTDv2' },
  ],
  visual: {
    kicker: 'Mesuré · 43 850 images thermiques (8 mois)',
    heading: 'Budget d’images annotées vs erreur maximale dans 950 tirages sur 1 000',
    maxValue: 4.5,
    targetValue: 1.0,
    targetLabel: 'objectif ≤ ±1 pt',
    rows: [
      { label: '1 % · Tirage classique (438 img)', valueLabel: '±4,3 pts', value: 4.3, tone: 'danger' },
      { label: '1 % · Notre méthode (438 img)', valueLabel: '±2,6 pts', value: 2.6, tone: 'warning' },
      { label: '5 % · Notre méthode (2 192 img · 20× moins)', valueLabel: '±1,16 pt', value: 1.16, tone: 'success' },
      { label: '100 % · Tout annoter (43 850 img)', valueLabel: '0,0 pt (référence)', value: 0.18, tone: 'neutral' },
    ],
    concreteExample:
      'La compression perd vraiment 3,0 pts. Avec 5 % d’images (2 192 sur 43 850), on mesure entre 1,8 et 4,2 pts dans 950 cas sur 1 000 — 40 % d’erreur en moins qu’un tirage classique.',
  },
  options: [
    {
      id: 'honest_20x_kill',
      label: 'Assumer l’échec du « 100× » et montrer le vrai gain : 20× moins d’images',
      consequence: 'On met ta fiche à jour tout de suite : 20× moins d’annotations (2 192 vs 43 850) et 40 % d’erreur en moins.',
      impactPoints: [
        'Règle d’arrêt à ±1 pt respectée honnêtement à 438 images (1 %).',
        'Vrai gain prouvé : 20× moins d’images (2 192) pour ±1,16 pt et −40 % d’erreur.',
        'Prêt immédiatement, 0 min de GPU en plus.',
      ],
      recommendedReason: "Respecter une règle fixée à l’avance tout en montrant 40 % d’erreur en moins crédibilise tout l’zephyr.",
    },
    {
      id: 'binary_1pct',
      label: 'Tester si 1 % (438 images) suffit pour une alerte binaire « Livrer / Bloquer »',
      consequence: '5 minutes de calcul vérifient si 438 images bloquent toujours une version compressée cassée.',
      impactPoints: [
        'Vérifie le taux de blocage d’une version compressée cassée avec 438 images.',
        'N’exige pas un score exact, seulement une alerte feu vert / feu rouge.',
      ],
    },
    {
      id: 'gateeoir_lead',
      label: 'Mettre ton modèle drone (2,81 Mo) en n°1 et ce test LTDv2 en annexe',
      consequence: 'Ouvre sur GateEOIR (DroneVehicle) dès la fin du run GPU.',
      impactPoints: [
        'Met le détecteur drone 2,81 Mo en tête du pitch.',
        'Garde LTDv2 comme audit honnête en annexe.',
      ],
    },
  ],
  realArtifacts: [{ ref: '/bibliotheque/meridian-deux-projets-benchmarks-vraies-images', label: 'Fiche Meridian AI' }],
};

describe('Closed-Loop Inbox Compiler & Mechanical Quality Guard', () => {
  it('REJECTS the raw counter-example card input:8c6a3e10 (0 visuals, duplicate prose, undefined jargon)', () => {
    const guard = validateInboxCardQuality(RAW_BAD_CARD_8C6A3E10, {
      masteredConcepts: new Set(),
      wikiEntries: new Map(),
    });
    assert.equal(guard.ok, false);
    const codes = new Set(guard.issues.map((i) => i.code));
    assert.ok(codes.has('CARD_STUDY_NO_VISUAL'), 'Must refuse text-only Study decision card');
    assert.ok(codes.has('CARD_DUPLICATE_PROSE'), 'Must refuse duplicate standsNow vs decision.scenario');
    assert.ok(codes.has('CARD_UNDEFINED_JARGON'), 'Must refuse undefined jargon for unmastered concepts');
    const jargonIssue = guard.issues.find((i) => i.code === 'CARD_UNDEFINED_JARGON')!;
    assert.ok(jargonIssue.terms!.includes('RMSE'));
    assert.ok(jargonIssue.terms!.includes('p95'));
    assert.ok(jargonIssue.terms!.includes('int8_bad'));
    assert.ok(jargonIssue.terms!.includes('clips stratifiés'));
  });

  it('COMPILES raw Meridian LTDv2 intent into a valid, visual, fact-locked, jargon-free card for degree 0–1', () => {
    const tmpWiki = mkdtempSync(join(tmpdir(), 'mb-wiki-test-'));
    try {
      const compiled = compileInboxIntent(MERIDIAN_INTENT, {
        wikiRoot: tmpWiki,
        learnerProfile: () => ({
          generatedAt: new Date().toISOString(),
          summary: { trackedConcepts: 0, dueNow: 0, overdue: 0, fragile: 0, activeErrors: 0, avgRetrievability: 0 },
          dueQueue: [],
          briefs: [],
          topErrors: [],
        }),
        recentAnswered: () => [],
      });

      assert.equal(compiled.deduplicated, false);
      assert.equal(compiled.compilerMode, 'visual-scaffold');
      assert.equal(compiled.calibration[0]?.action, 'visual-scaffold');

      // 1. Strictly passes board.question/1 schema
      const parsed = QuestionSchema.parse(compiled.document);
      const todayHtml = parsed.preview?.today?.html ?? '';
      assert.ok(todayHtml.includes('438'));
      assert.ok(todayHtml.includes('2 192'));
      assert.ok(todayHtml.includes('43 850'));
      assert.ok(todayHtml.includes('±1 pt'));

      // 2. Passes locked-fact verification (zero altered or dropped numbers)
      assert.equal(compiled.factVerification.ok, true);
      assert.equal(compiled.factVerification.checkedCount, 5);

      // 3. Passes mechanical guard (0 issues) and strips raw jargon
      assert.equal(compiled.guard.ok, true, `Unexpected guard issues: ${JSON.stringify(compiled.guard.issues)}`);
      const renderedProse = `${parsed.title} ${parsed.ask} ${parsed.comesFrom} ${parsed.standsNow}`;
      assert.doesNotMatch(renderedProse, /\b(RMSE|p95|post-hoc|int8_bad|clips stratifiés)\b/i);
    } finally {
      rmSync(tmpWiki, { recursive: true, force: true });
    }
  });

  it('detects tampered locked facts deterministically', () => {
    const check = verifyLockedFacts(
      [{ id: 'b5', label: 'Budget 5%', value: '2 192', source: 'LTDv2' }],
      'Avec 2 500 images, on réduit l’erreur.',
    );
    assert.equal(check.ok, false);
    assert.deepEqual(check.missingFacts, [{ id: 'b5', value: '2 192' }]);
  });

  it('compresses to a short card when every concept is mastered (degree 3–4 + in Wiki)', () => {
    const tmpWiki = mkdtempSync(join(tmpdir(), 'mb-wiki-mastered-'));
    try {
      writeFileSync(
        join(tmpWiki, 'evals.md'),
        '---\nid: evals\ntitle: Evals\ntopics: [evals]\nlang: fr\nsummary: Evaluation methods.\n---\n\n# Evals\n',
        'utf8',
      );
      const compiled = compileInboxIntent(MERIDIAN_INTENT, {
        wikiRoot: tmpWiki,
        learnerProfile: () => ({
          generatedAt: new Date().toISOString(),
          summary: { trackedConcepts: 1, dueNow: 0, overdue: 0, fragile: 0, activeErrors: 0, avgRetrievability: 0.95 },
          dueQueue: [],
          briefs: [
            {
              conceptId: 'evals',
              title: 'Evals',
              degree: 4,
              degreeName: 'Mastered',
              ownerClaim: null,
              calibration: 'calibrated',
              fsrs: {
                conceptId: 'evals',
                title: 'Evals',
                stabilityDays: 30,
                difficulty: 3,
                elapsedDays: 2,
                scheduledDays: 30,
                retrievability: 0.95,
                reps: 4,
                lapses: 0,
                lastRating: 4,
                lastReviewedAt: null,
                dueAt: null,
                status: 'fresh',
                urgency: 0.1,
              },
              activeErrors: [],
              prerequisiteGaps: [],
              goalAligned: false,
              recommendedMode: 'critique-or-skip',
              scaffolding: {
                showMechanismFirst: false,
                maxHints: 0,
                targetDifficulty: 'frontier',
                suggestedFormat: 'design-tradeoff-critique',
              },
              agentDirective: '',
            },
          ],
          topErrors: [],
        }),
      });
      assert.equal(compiled.compilerMode, 'compressed-mastered');
      assert.equal(compiled.document.preview, undefined);
      assert.equal(compiled.guard.ok, true);
    } finally {
      rmSync(tmpWiki, { recursive: true, force: true });
    }
  });

  it('deduplicates against a recently answered decision card', () => {
    const compiled = compileInboxIntent(MERIDIAN_INTENT, {
      wikiRoot: null,
      recentAnswered: () => [
        {
          id: 'input:already-answered-1',
          title: MERIDIAN_INTENT.title,
          ask: MERIDIAN_INTENT.ask,
          answeredAt: new Date().toISOString(),
          answerSummary: 'Assumer le 20×',
        },
      ],
    });
    assert.equal(compiled.deduplicated, true);
    assert.equal(compiled.existingRequestId, 'input:already-answered-1');
  });

  it('closes the loop on 👎 / confusion: logs Error Book and writes dated Wiki adaptation entry', () => {
    const tmpWiki = mkdtempSync(join(tmpdir(), 'mb-wiki-loop-'));
    try {
      const recordedErrors: Array<{ conceptId: string; pattern: string }> = [];
      const fsrsCalls: Array<{ conceptId: string; rating: number }> = [];
      const receipts = recordInboxLearningSignal(
        {
          cardId: 'input:8c6a3e10-9f44-4d32-9b18-2e7f4a0c1001',
          concepts: ['evals'],
          signalKind: 'downvote',
          userWords: 'ca cest super moche, je comprends rien aux formules RMSE et p95',
          cardTitle: 'LTDv2 : 100× tué sur ±0,010',
          nowIso: '2026-12-02T20:45:00.000Z',
        },
        {
          wikiRoot: tmpWiki,
          recordErrorBook: (e) => {
            recordedErrors.push({ conceptId: e.conceptId, pattern: e.pattern });
            return { id: 'err_test_1' };
          },
          recordFsrs: (r) => {
            fsrsCalls.push({ conceptId: r.conceptId, rating: r.rating });
          },
        },
      );
      assert.equal(receipts.length, 1);
      assert.equal(receipts[0]?.errorBookId, 'err_test_1');
      assert.equal(recordedErrors.length, 1);
      assert.equal(fsrsCalls[0]?.rating, 1);
      assert.ok(receipts[0]?.wikiPath);
      const written = readFileSync(receipts[0]!.wikiPath!, 'utf8');
      assert.match(written, /### Signal Inbox · 2026-12-02 · `evals`/);
      assert.match(written, /RMSE et p95/);
      assert.match(written, /1 visuel comparatif obligatoire/);
    } finally {
      rmSync(tmpWiki, { recursive: true, force: true });
    }
  });
});
