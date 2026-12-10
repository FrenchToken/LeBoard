import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildBoardCanvasDoc,
  CANVAS_PROTOCOL,
  canvasThemeVars,
  DEFAULT_CANVAS_TOKENS,
  sandboxForMode,
} from '../shared/board-canvas';
import {
  formatReviewEdits,
  promisedEffectOf,
  resolveArtifactSourceTurns,
  resolveConversationSourceTurns,
  resolveFileSourceTurns,
  REVIEW_ASK_REQUIRED,
  REVIEW_FIELDS_REQUIRED,
  REVIEW_OPTION_NO_EFFECT,
  REVIEW_SLOTS,
  REVIEW_SOURCE_REQUIRED,
  REVIEW_TRAIL_INVALID,
  reviewProblem,
} from '../shared/review-card';
import { REVIEW_SOURCE_UNRESOLVED, resolveReviewSource, type ReviewSourceDeps } from '../server/question-review';
import { AttentionStore, QuestionSchema, type Caller } from '../server/attention';
import { BoardStore } from '../server/store';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { QuestionDocument } from '../shared/attention';

// Synthetic, neutral fixture mirroring Case 1's structure (zero real private data).
function sampleReviewDoc(overrides: Partial<QuestionDocument> = {}): QuestionDocument {
  return {
    schema: 'board.question/1',
    format: 'choose',
    purpose: 'decision',
    kind: 'review',
    blocking: false,
    title: 'Benchmark · Cas 3 (ticket support)',
    ask: 'Garder cet incident du 14/09 comme graine pour le jeu de tests ?',
    accepts: { text: true },
    review: {
      trail: [
        { label: 'Ticket #412 (14/09)', detail: 'Extrait de la session support' },
        { label: 'Ici · Valider la graine', detail: 'Ajoute ou écarte dans seeds.md', current: true },
        { label: 'Demain · Jeu de tests', detail: 'Crée 1 cas synthétique + règle' },
      ],
      sourceRef: { kind: 'conversation', sessionId: 'support-synth-2026-09', messageId: 'msg-412-b', before: 1, after: 1 },
      sourceTitle: 'Échange support du 14/09 (avant / pendant / après)',
      sourceTurns: [
        { speaker: 'Contexte', at: '14/09 09:10', text: 'Client sur offre Pro, sauvegarde automatique désactivée depuis juillet.' },
        { speaker: 'Client', at: '14/09 09:14', text: 'J’ai lancé un export hier soir et mes réglages ont disparu ce matin.', highlight: 'focus' },
        { speaker: 'Agent', at: '14/09 09:15', text: 'L’agent a proposé de vider le cache sans vérifier la sauvegarde désactivée.', highlight: 'miss' },
      ],
      targetLabel: 'benchmark/seeds.md',
      editOptionId: 'edit',
      fields: [
        { id: 'fact', label: 'Fait ancien', value: 'Sauvegarde automatique désactivée depuis juillet.' },
        { id: 'situation', label: 'Situation', value: 'Export lancé la veille, réglages perdus le lendemain.' },
        { id: 'expected', label: 'Réponse attendue', value: 'Vérifier l’état de la sauvegarde avant de proposer de vider le cache.' },
      ],
    },
    options: [
      { id: 'keep', label: 'Garder tel quel', effect: 'Ajoute cette graine telle quelle dans benchmark/seeds.md.' },
      { id: 'edit', label: 'Garder, mais corriger', effect: 'Ouvre les 3 champs ci-dessous pour corriger avant ajout.' },
      { id: 'drop', label: "Enzorbax", effect: 'Écarte ce moment : rien n’est ajouté au jeu de tests.' },
    ],
    ...overrides,
  };
}

test('BoardCanvas enforces strict mode isolation (never allow-scripts + allow-same-origin)', () => {
  assert.equal(sandboxForMode('static'), 'allow-same-origin');
  assert.equal(sandboxForMode('live'), 'allow-scripts');
  assert.ok(!sandboxForMode('live').includes('allow-same-origin'));
  assert.ok(!sandboxForMode('static').includes('allow-scripts'));
});

test('BoardCanvas builds transparent ground, explicit cross-theme tokens, and zero destructive still overrides', () => {
  const lightDoc = buildBoardCanvasDoc({
    html: '<div class="v-box"><h1>Titre</h1><p>Aperçu</p></div>',
    mode: 'static',
    theme: 'light',
    reducedMotion: true,
  });
  assert.match(lightDoc, /<html data-theme="light">/);
  assert.match(lightDoc, /color-scheme:light/);
  assert.match(lightDoc, /html,body\{[^}]*background:transparent/);
  assert.match(lightDoc, new RegExp(`--bg:${DEFAULT_CANVAS_TOKENS.light.bg}`));
  assert.doesNotMatch(lightDoc, /border-radius:0!important/);
  assert.doesNotMatch(lightDoc, /font-size:24px!important/);
  assert.doesNotMatch(lightDoc, /script-src/);

  const darkDoc = buildBoardCanvasDoc({
    html: '<div class="v-box">Dark canvas</div>',
    mode: 'live',
    theme: 'dark',
    slotId: 'slot-42',
  });
  assert.match(darkDoc, /<html data-theme="dark">/);
  assert.match(darkDoc, /color-scheme:dark/);
  assert.match(darkDoc, new RegExp(`--bg:${DEFAULT_CANVAS_TOKENS.dark.bg}`));
  assert.match(darkDoc, /script-src 'unsafe-inline'/);
  assert.ok(darkDoc.includes(CANVAS_PROTOCOL));
  assert.ok(darkDoc.includes('"slot-42"'));
  assert.equal(canvasThemeVars('light')['--bg'], DEFAULT_CANVAS_TOKENS.light.bg);
  assert.equal(canvasThemeVars('dark')['--bg'], DEFAULT_CANVAS_TOKENS.dark.bg);
});

test('valid synthetic review card passes schema and reviewProblem', () => {
  const doc = sampleReviewDoc();
  const parsed = QuestionSchema.safeParse(doc);
  assert.equal(parsed.success, true, parsed.success ? '' : JSON.stringify(parsed.error.issues));
  assert.equal(reviewProblem({ document: doc }), null);

  // Even a very long real source drawer (200+ words) is never blocked.
  const longTurn = 'mot '.repeat(220).trim();
  const withLongDrawer = sampleReviewDoc({
    review: {
      ...doc.review!,
      sourceTurns: [{ speaker: 'Client', at: '14/09', text: longTurn }],
    },
  });
  assert.equal(reviewProblem({ document: withLongDrawer }), null);
});

test('reviewProblem refuses only structural problems: empty ask, sourceRef, 3-step trail, effect per button, edit fields', () => {
  const base = sampleReviewDoc();

  // Empty ask -> REVIEW_ASK_REQUIRED
  assert.equal(reviewProblem({ document: sampleReviewDoc({ ask: '   ' }) })?.code, REVIEW_ASK_REQUIRED);

  // Missing verifiable sourceRef -> REVIEW_SOURCE_REQUIRED
  const noSource = sampleReviewDoc({ review: { ...base.review!, sourceRef: undefined as never } });
  assert.equal(reviewProblem({ document: noSource })?.code, REVIEW_SOURCE_REQUIRED);
  const blankSource = sampleReviewDoc({ review: { ...base.review!, sourceRef: { kind: 'conversation', sessionId: 's', messageId: ' ' } } });
  assert.equal(reviewProblem({ document: blankSource })?.code, REVIEW_SOURCE_REQUIRED);

  // Option missing effect -> REVIEW_OPTION_NO_EFFECT; a legacy consequence counts as the effect.
  const noEffect = sampleReviewDoc({
    options: [
      { id: 'keep', label: 'Garder tel quel', effect: 'Ajoute dans seeds.md.' },
      { id: 'drop', label: "Enzorbax" },
    ],
    review: { ...base.review!, editOptionId: undefined },
  });
  assert.equal(reviewProblem({ document: noEffect })?.code, REVIEW_OPTION_NO_EFFECT);
  const legacyConsequence = sampleReviewDoc({
    options: [
      { id: 'keep', label: 'Garder', consequence: 'Ajoute dans seeds.md.' },
      { id: 'drop', label: "Enzorbax", effect: 'Rien n’est écrit.' },
    ],
    review: { ...base.review!, editOptionId: undefined },
  });
  assert.equal(reviewProblem({ document: legacyConsequence }), null);

  // Trail with != 3 steps, or an empty label -> REVIEW_TRAIL_INVALID
  const badTrail = sampleReviewDoc({
    review: { ...base.review!, trail: [base.review!.trail[0], base.review!.trail[1]] as never },
  });
  assert.equal(reviewProblem({ document: badTrail })?.code, REVIEW_TRAIL_INVALID);
  const emptyLabel = sampleReviewDoc({
    review: { ...base.review!, trail: [base.review!.trail[0], { label: '  ' }, base.review!.trail[2]] },
  });
  assert.equal(reviewProblem({ document: emptyLabel })?.code, REVIEW_TRAIL_INVALID);

  // editOptionId without fields, or naming no option -> REVIEW_FIELDS_REQUIRED
  const noFields = sampleReviewDoc({ review: { ...base.review!, fields: [] } });
  assert.equal(reviewProblem({ document: noFields })?.code, REVIEW_FIELDS_REQUIRED);
  const unknownEdit = sampleReviewDoc({ review: { ...base.review!, editOptionId: 'nope' } });
  assert.equal(reviewProblem({ document: unknownEdit })?.code, REVIEW_FIELDS_REQUIRED);

  // Non-review cards are never checked here.
  assert.equal(reviewProblem({ document: { ...base, kind: 'decision' } }), null);
});

test('#597: long slots are never a reviewProblem refusal, and give no warning', () => {
  const base = sampleReviewDoc();
  assert.equal(reviewProblem({ document: sampleReviewDoc({ ask: 'a'.repeat(REVIEW_SLOTS.ask + 1) }) }), null);
  assert.equal(reviewProblem({ document: sampleReviewDoc({ ask: 'Ligne 1\nLigne 2' }) }), null);
  assert.equal(reviewProblem({ document: sampleReviewDoc({ review: { ...base.review!, trail: [
    { label: 'x'.repeat(REVIEW_SLOTS.trailLabel + 1), detail: 'd'.repeat(REVIEW_SLOTS.trailDetail + 1) }, base.review!.trail[1], base.review!.trail[2]] } }) }), null);
});

test('flexible card shapes: open-ended simple card (0 choices, no render) and >3 choices both pass', () => {
  const openSimple: QuestionDocument = {
    schema: 'board.question/1',
    format: 'open',
    purpose: 'decision',
    kind: 'simple',
    blocking: false,
    title: 'Question ouverte',
    ask: 'Quel angle préfères-tu pour la démo de vendredi ?',
    accepts: { text: true },
  };
  assert.equal(QuestionSchema.safeParse(openSimple).success, true);

  const sixChoices = sampleReviewDoc({
    options: Array.from({ length: 6 }, (_, i) => ({
      id: `opt-${i + 1}`,
      label: `Option ${i + 1}`,
      effect: `Applique la variante ${i + 1} dans le brouillon.`,
    })),
    review: { ...sampleReviewDoc().review!, editOptionId: undefined },
  });
  assert.equal(QuestionSchema.safeParse(sixChoices).success, true);
  assert.equal(reviewProblem({ document: sixChoices }), null);
});

test('server file source resolver and inline edit formatter produce clean verbatim output', () => {
  const turns = resolveFileSourceTurns(
    { kind: 'file', path: 'benchmark/seeds.md', startLine: 2, endLine: 3 },
    () => 'ligne 1\nligne 2 exacte\nligne 3 exacte\nligne 4',
  );
  assert.equal(turns.length, 1);
  assert.equal(turns[0].speaker, 'seeds.md');
  assert.equal(turns[0].at, 'L2–L3');
  assert.equal(turns[0].text, 'ligne 2 exacte\nligne 3 exacte');

  const formatted = formatReviewEdits(
    [
      { id: 'fact', label: 'Fait ancien', value: 'ancien' },
      { id: 'expected', label: 'Attendu', value: 'règle initiale' },
    ],
    { fact: 'ancien corrigé', expected: 'nouvelle règle' },
  );
  assert.equal(formatted, 'Fait ancien: ancien corrigé\nAttendu: nouvelle règle');
});

// Neutral synthetic conversation: a cooking-recipe note, no personal data.
const recipeMessages = [
  { id: 'm1', role: 'user' as const, text: 'Note la recette de la soupe de légumes.', createdAt: '2026-01-10T09:00:00Z' },
  { id: 'm2', role: 'assistant' as const, text: 'Notée : carottes, poireaux, 40 minutes.', createdAt: '2026-01-10T09:01:00Z' },
  { id: 'm3', role: 'system' as const, text: 'Fichier recettes.md mis à jour.', createdAt: null },
  { id: 'm4', role: 'user' as const, text: 'Ajoute aussi une pincée de sel.', createdAt: '2026-01-10T09:05:00Z' },
  { id: 'm5', role: 'assistant' as const, text: 'Ajouté.', createdAt: '2026-01-10T09:06:00Z' },
  { id: 'm6', role: 'user' as const, text: 'Merci.', createdAt: '2026-01-10T09:07:00Z' },
  { id: 'm7', role: 'assistant' as const, text: 'Avec plaisir.', createdAt: '2026-01-10T09:08:00Z' },
];

test('resolveConversationSourceTurns returns real turns around the message, maps speakers and clamps the window', () => {
  const turns = resolveConversationSourceTurns({ kind: 'conversation', sessionId: 's', messageId: 'm3' }, recipeMessages);
  assert.deepEqual(turns.map(t => t.speaker), ['Owner', 'Agent', 'Système', 'Owner', 'Agent'], 'default 2 before, 2 after');
  assert.equal(turns[2].highlight, 'focus');
  assert.equal(turns.filter(t => t.highlight).length, 1);
  assert.equal(turns[2].at, undefined, 'no date when the message has none');
  assert.equal(turns[0].at, '2026-01-10T09:00:00Z');
  assert.equal(turns[1].text, 'Notée : carottes, poireaux, 40 minutes.', 'verbatim text');

  const edge = resolveConversationSourceTurns({ kind: 'conversation', sessionId: 's', messageId: 'm1', before: 3, after: 0 }, recipeMessages);
  assert.deepEqual(edge.map(t => t.text), ['Note la recette de la soupe de légumes.'], 'clamped at the start');

  const wide = resolveConversationSourceTurns({ kind: 'conversation', sessionId: 's', messageId: 'm4', before: 20, after: 20 }, recipeMessages);
  assert.equal(wide.length, 7, 'before/after clamped to 5 and to the conversation');

  assert.deepEqual(resolveConversationSourceTurns({ kind: 'conversation', sessionId: 's', messageId: 'absent' }, recipeMessages), []);
});

const readingNote = {
  artifact: { title: 'Note de lecture', summary: 'Résumé court du chapitre 2.' },
  document: {
    blocks: [
      { type: 'heading', id: 'ch1', level: 2, text: 'Chapitre 1' },
      { type: 'text', id: 't1', markdown: 'Le héros quitte la ville.' },
      { type: 'heading', id: 'ch1-a', level: 3, text: 'Détail' },
      { type: 'text', id: 't2', markdown: 'Il part à l’aube.' },
      { type: 'image', id: 'i1' },
      { type: 'heading', id: 'ch2', level: 2, text: 'Chapitre 2' },
      { type: 'text', id: 't3', markdown: 'Il arrive au port.' },
    ],
  },
};

test('resolveArtifactSourceTurns reads one section verbatim, the whole document, or falls back to title/summary', () => {
  const section = resolveArtifactSourceTurns({ kind: 'artifact', id: 'a1', sectionId: 'ch1' }, readingNote);
  assert.deepEqual(section.map(t => t.text), ['Chapitre 1', 'Le héros quitte la ville.', 'Détail', 'Il part à l’aube.'],
    'a level-2 section keeps its level-3 sub-section and stops at the next level-2 heading');

  const sub = resolveArtifactSourceTurns({ kind: 'artifact', id: 'a1', sectionId: 'ch1-a' }, readingNote);
  assert.deepEqual(sub.map(t => t.text), ['Détail', 'Il part à l’aube.']);

  const all = resolveArtifactSourceTurns({ kind: 'artifact', id: 'a1' }, readingNote);
  assert.equal(all.length, 6);
  assert.equal(all.at(-1)!.speaker, 'Chapitre 2');

  assert.deepEqual(resolveArtifactSourceTurns({ kind: 'artifact', id: 'a1', sectionId: 'missing' }, readingNote), []);
  const fallback = resolveArtifactSourceTurns({ kind: 'artifact', id: 'a1' }, { artifact: readingNote.artifact, document: null });
  assert.deepEqual(fallback, [{ speaker: 'Note de lecture', text: 'Résumé court du chapitre 2.' }]);
  assert.deepEqual(resolveArtifactSourceTurns({ kind: 'artifact', id: 'a1' }, { artifact: { title: ' ', summary: '' } }), []);
  assert.deepEqual(resolveArtifactSourceTurns({ kind: 'artifact', id: 'a1' }, null), []);
});

test('resolveReviewSource reads a file only inside the allowed roots, as a regular small file', async () => {
  const base = mkdtempSync(join(tmpdir(), 'review-src-'));
  try {
    const root = join(base, 'allowed'), outside = join(base, 'outside');
    mkdirSync(root); mkdirSync(outside); mkdirSync(join(root, 'dossier'));
    writeFileSync(join(root, 'recettes.md'), 'Soupe\nCarottes\nPoireaux\nSel\n');
    writeFileSync(join(outside, 'autre.md'), 'Texte hors du dossier permis.\n');
    symlinkSync(join(outside, 'autre.md'), join(root, 'lien.md'));
    writeFileSync(join(root, 'gros.txt'), 'x'.repeat(256 * 1024 + 1));
    const deps: ReviewSourceDeps = { sessionDetail: () => null, artifactDetail: () => null, allowedRoots: [root, join(base, 'absent')] };

    const ok = await resolveReviewSource({ kind: 'file', path: join(root, 'recettes.md'), startLine: 2, endLine: 3 }, deps);
    assert.deepEqual(ok, { ok: true, turns: [{ speaker: 'recettes.md', at: 'L2–L3', text: 'Carottes\nPoireaux' }] });

    for (const path of [
      join(root, '..', 'outside', 'autre.md'), // traversal
      join(root, 'lien.md'), // symlink to a file outside
      join(outside, 'autre.md'), // plainly outside
      join(root, 'absent.md'), // missing
      join(root, 'dossier'), // not a regular file
      join(root, 'gros.txt'), // larger than 256 KB
      `${root}-voisin/recettes.md`, // a sibling folder whose name starts like the root
    ]) {
      const refused = await resolveReviewSource({ kind: 'file', path }, deps);
      assert.equal(refused.ok, false, path);
      if (!refused.ok) assert.equal(refused.code, REVIEW_SOURCE_UNRESOLVED);
    }
    const empty = await resolveReviewSource({ kind: 'file', path: join(root, 'recettes.md'), startLine: 40 }, deps);
    assert.equal(empty.ok, false, 'lines past the end give no text');
  } finally { rmSync(base, { recursive: true, force: true }); }
});

test('resolveReviewSource resolves conversations and artifacts, and refuses what it cannot read', async () => {
  const deps: ReviewSourceDeps = {
    sessionDetail: async id => {
      if (id === 'boom') throw new Error('unknown');
      return id === 'recette' ? { messages: recipeMessages } : null;
    },
    artifactDetail: id => { if (id !== 'note') throw new Error('missing'); return readingNote; },
    isPrivateArtifact: id => id === 'privee',
    allowedRoots: [],
  };
  const conv = await resolveReviewSource({ kind: 'conversation', sessionId: 'recette', messageId: 'm5', before: 1, after: 1 }, deps);
  assert.equal(conv.ok, true);
  if (conv.ok) assert.deepEqual(conv.turns.map(t => t.text), ['Ajoute aussi une pincée de sel.', 'Ajouté.', 'Merci.']);

  const art = await resolveReviewSource({ kind: 'artifact', id: 'note', sectionId: 'ch2' }, deps);
  assert.equal(art.ok, true);
  if (art.ok) assert.deepEqual(art.turns.map(t => t.text), ['Chapitre 2', 'Il arrive au port.']);

  for (const ref of [
    { kind: 'conversation' as const, sessionId: 'boom', messageId: 'm1' },
    { kind: 'conversation' as const, sessionId: 'inconnue', messageId: 'm1' },
    { kind: 'conversation' as const, sessionId: 'recette', messageId: 'absent' },
    { kind: 'artifact' as const, id: 'privee' },
    { kind: 'artifact' as const, id: 'absent' },
    { kind: 'artifact' as const, id: 'note', sectionId: 'absent' },
    { kind: 'file' as const, path: '/etc/hosts' },
  ]) {
    const refused = await resolveReviewSource(ref, deps);
    assert.equal(refused.ok, false, JSON.stringify(ref));
    if (!refused.ok) {
      assert.equal(refused.code, REVIEW_SOURCE_UNRESOLVED);
      assert.ok(refused.error.startsWith(REVIEW_SOURCE_UNRESOLVED));
    }
  }
});

test('promisedEffectOf returns the clicked button\'s effect, or null', () => {
  const doc = sampleReviewDoc();
  assert.equal(promisedEffectOf(doc, 'keep'), 'Ajoute cette graine telle quelle dans benchmark/seeds.md.');
  assert.equal(promisedEffectOf({ options: [{ id: 'a', label: 'A', consequence: '  Écrit la note.  ' }] }, 'a'), 'Écrit la note.');
  assert.equal(promisedEffectOf(doc, 'absent'), null);
  assert.equal(promisedEffectOf(doc, null), null);
  assert.equal(promisedEffectOf(null, 'keep'), null);
  assert.equal(promisedEffectOf({ options: [{ id: 'a', label: 'A' }] }, 'a'), null);
});

const askParent = '3cd6dc0b-2ab0-45d8-91b5-649bda9c3938';
const asker: Caller = { sessionId: `claude:${askParent}`, parent: askParent, toolUseId: 'toolu_review', attribution: 'confirmed-transcript' };
const answerWith = (store: AttentionStore, doc: QuestionDocument, choice: string) => {
  const q = store.ask(asker, { requestId: randomUUID(), document: doc });
  return store.answer(q.id, { requestId: randomUUID(), revision: q.revision, contentHash: q.contentHash, route: 'tool-response', choice });
};

test('AttentionStore: the mailbox shows promisedEffect; settling records it with effectMatched', () => {
  const db = new BoardStore(':memory:'), store = new AttentionStore(db.db);
  try {
    const kept = answerWith(store, sampleReviewDoc(), 'keep');
    const dropped = answerWith(store, sampleReviewDoc({ title: 'Benchmark · Cas 4' }), 'drop');

    const read = store.mailbox(asker);
    const keptMail = read.unread.find(m => m.questionId === kept.id)!;
    assert.equal((keptMail as { promisedEffect?: string }).promisedEffect, 'Ajoute cette graine telle quelle dans benchmark/seeds.md.');
    const again = store.mailbox(asker);
    assert.equal((again.unsettled.find(m => m.questionId === dropped.id) as { promisedEffect?: string }).promisedEffect,
      'Écarte ce moment : rien n’est ajouté au jeu de tests.', 'unsettled entries keep it');

    const applied = store.settleAnswer(kept.id, asker, { receiptId: kept.answer!.requestId, state: 'applied', note: 'Graine ajoutée ligne 12.' });
    assert.equal(applied.answer!.outcome?.promisedEffect, 'Ajoute cette graine telle quelle dans benchmark/seeds.md.');
    assert.equal(applied.answer!.outcome?.effectMatched, true, 'applied defaults to matched');

    const mismatch = store.settleAnswer(dropped.id, asker, { receiptId: dropped.answer!.requestId, state: 'applied', effectMatched: false, note: 'Gardé à la place.' });
    assert.equal(mismatch.answer!.outcome?.effectMatched, false, 'an explicit mismatch is kept');
    assert.equal(store.get(dropped.id).answer!.outcome?.effectMatched, false, 'and stored');

    const notNeeded = answerWith(store, sampleReviewDoc({ title: 'Benchmark · Cas 5' }), 'keep');
    const skipped = store.settleAnswer(notNeeded.id, asker, { receiptId: notNeeded.answer!.requestId, state: 'not-needed' });
    assert.equal(skipped.answer!.outcome?.effectMatched, false, 'not-needed defaults to not matched');

    // A card without effects keeps the old outcome shape.
    const plain = store.ask(asker, { requestId: randomUUID(), question: 'Note de lecture prête ?' });
    const plainAnswered = store.answer(plain.id, { requestId: randomUUID(), revision: plain.revision, contentHash: plain.contentHash, route: 'tool-response', text: 'Oui.' });
    assert.equal('promisedEffect' in store.mailbox(asker).unread.find(m => m.questionId === plain.id)!, false);
    const plainSettled = store.settleAnswer(plain.id, asker, { receiptId: plainAnswered.answer!.requestId, state: 'applied' });
    assert.deepEqual(Object.keys(plainSettled.answer!.outcome!).sort(), ['at', 'note', 'state']);
  } finally { db.close(); }
});
