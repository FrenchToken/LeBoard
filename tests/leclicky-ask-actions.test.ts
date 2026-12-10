import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseClickyActionOutput, resolveTargetNativeBlock } from '../server/leclicky-api';
import { matchesVoiceQuote } from '../shared/leclicky';

describe('100x Unified Ask Action Router (answer, rewrite, add_reference, delegate_comment)', () => {
  it('resolves exact native block by blockId or folded markdown passage match', () => {
    const blocks = [
      { id: 'h1', type: 'heading', level: 2, text: '1. Capteurs' },
      {
        id: 'txt-eo-ir',
        type: 'text',
        markdown: 'Un micro-drone comme le **Sonora** d’Meridian AI ([Meridian AI](https://meridian.example/)) pèse environ 2 kg.',
      },
      {
        id: 'img-1',
        type: 'image',
        caption: 'Vraies images thermiques WACV 2026 LTDv2.',
      },
    ];

    const byId = resolveTargetNativeBlock(blocks, 'txt-eo-ir', null);
    assert.equal(byId?.blockId, 'txt-eo-ir');
    assert.equal(byId?.field, 'markdown');

    const byPassage = resolveTargetNativeBlock(blocks, null, 'Sonora d’Meridian AI (Meridian AI) pèse environ 2 kg');
    assert.equal(byPassage?.blockId, 'txt-eo-ir');

    const byCaption = resolveTargetNativeBlock(blocks, null, 'images thermiques WACV 2026 LTDv2');
    assert.equal(byCaption?.blockId, 'img-1');
    assert.equal(byCaption?.field, 'caption');

    // Stale circled blockId ('txt-eo-ir') MUST NOT beat an explicit quote from another block ('img-1')!
    const quoteBeatsStaleId = resolveTargetNativeBlock(blocks, 'txt-eo-ir', 'Vraies images thermiques WACV 2026 LTDv2');
    assert.equal(quoteBeatsStaleId?.blockId, 'img-1');
    assert.equal(quoteBeatsStaleId?.field, 'caption');

    // Astra regression: near-identical blocks ("blue valve" vs "red valve") — unique exact match in B MUST beat cached A's high token overlap!
    const valveBlocks = [
      { id: 'blk-a', type: 'text', markdown: 'Keep the blue valve closed during testing.' },
      { id: 'blk-b', type: 'text', markdown: 'Keep the red valve closed during testing.' },
    ];
    const exactBeatsCachedFuzzy = resolveTargetNativeBlock(
      valveBlocks,
      'blk-a',
      'Keep the red valve closed during testing',
    );
    assert.equal(exactBeatsCachedFuzzy?.blockId, 'blk-b');

    // Ambiguous duplicate exact match refuses write when no disambiguating blockId is provided, and disambiguates when named.
    const dupBlocks = [
      { id: 'blk-1', type: 'text', markdown: 'Verify calibration before launch in room A.' },
      { id: 'blk-2', type: 'text', markdown: 'Verify calibration before launch in room B.' },
    ];
    assert.equal(resolveTargetNativeBlock(dupBlocks, null, 'Verify calibration before launch'), null);
    assert.equal(resolveTargetNativeBlock(dupBlocks, 'blk-2', 'Verify calibration before launch')?.blockId, 'blk-2');

    // Astra regression: short nonempty quote ("PDF", < 6 chars) must exact-match block B instead of blindly trusting cached block A!
    const shortQuoteBlocks = [
      { id: 'blk-a', type: 'text', markdown: 'Export the image as a PNG.' },
      { id: 'blk-b', type: 'text', markdown: 'Print the PDF at full size.' },
    ];
    assert.equal(resolveTargetNativeBlock(shortQuoteBlocks, 'blk-a', 'PDF')?.blockId, 'blk-b');
    assert.equal(resolveTargetNativeBlock(shortQuoteBlocks, 'blk-a', 'XYZ'), null);
    assert.equal(resolveTargetNativeBlock(shortQuoteBlocks, 'blk-a', null)?.blockId, 'blk-a');

    // Client-side voice quote validation must reject unrelated cached block A for short quote "PDF".
    assert.equal(matchesVoiceQuote('Export the image as a PNG.', 'PDF'), false);
    assert.equal(matchesVoiceQuote('Print the PDF at full size.', 'PDF'), true);
    assert.equal(matchesVoiceQuote('Export the image as a PNG.', undefined), true);

    // Astra regression: literal technical punctuation ("C#" vs "C") must never conflate!
    const cOnlyBlocks = [
      { id: 'blk-c', type: 'text', markdown: 'Install the C compiler.' },
    ];
    assert.equal(resolveTargetNativeBlock(cOnlyBlocks, null, 'C#'), null);

    const cAndCSharpBlocks = [
      { id: 'blk-c', type: 'text', markdown: 'Install the C compiler.' },
      { id: 'blk-cs', type: 'text', markdown: 'Build the **C#** service.' },
    ];
    assert.equal(resolveTargetNativeBlock(cAndCSharpBlocks, null, 'C#')?.blockId, 'blk-cs');
    assert.equal(resolveTargetNativeBlock(cAndCSharpBlocks, null, 'C')?.blockId, 'blk-c');
    assert.equal(resolveTargetNativeBlock(cAndCSharpBlocks, 'blk-c', 'C#')?.blockId, 'blk-cs');
    assert.equal(matchesVoiceQuote('Install the C compiler.', 'C#'), false);
    assert.equal(matchesVoiceQuote('Build the C# service.', 'C#'), true);
    assert.equal(matchesVoiceQuote('Build the C# service.', 'C'), false);

    // Astra regression: inline Markdown code spans (`model.__init__()`) must stay verbatim — never stripped by __ emphasis!
    const dunderOnlyBlocks = [
      { id: 'blk-dunder', type: 'text', markdown: 'Call `model.__init__()` before training.' },
    ];
    assert.equal(resolveTargetNativeBlock(dunderOnlyBlocks, null, 'model.__init__()')?.blockId, 'blk-dunder');
    assert.equal(resolveTargetNativeBlock(dunderOnlyBlocks, null, '__init__')?.blockId, 'blk-dunder');
    assert.equal(resolveTargetNativeBlock(dunderOnlyBlocks, null, 'model.init()'), null);
    assert.equal(resolveTargetNativeBlock(dunderOnlyBlocks, null, 'init'), null);

    const bothMethodBlocks = [
      { id: 'blk-dunder', type: 'text', markdown: 'Call `model.__init__()` before training.' },
      { id: 'blk-plain', type: 'text', markdown: 'Call `model.init()` to reset metrics.' },
    ];
    assert.equal(resolveTargetNativeBlock(bothMethodBlocks, null, 'model.__init__()')?.blockId, 'blk-dunder');
    assert.equal(resolveTargetNativeBlock(bothMethodBlocks, null, 'model.init()')?.blockId, 'blk-plain');
    assert.equal(resolveTargetNativeBlock(bothMethodBlocks, null, 'init')?.blockId, 'blk-plain');
  });

  it('parses direct inline rewrite action and strips clicky-action fence from visible answer', () => {
    const raw = [
      'Paragraphe raccourci en deux phrases directes.',
      '```clicky-action',
      JSON.stringify({
        action: 'rewrite',
        afterText: 'Le micro-drone **Sonora** (2 kg) combine une caméra couleur EO et une caméra thermique IR.',
        summary: 'Intro Sonora condensée en une phrase.',
      }),
      '```',
    ].join('\n');

    const res = parseClickyActionOutput(raw);
    assert.equal(res.answer, 'Paragraphe raccourci en deux phrases directes.');
    assert.equal(res.action.action, 'rewrite');
    assert.equal(res.action.afterText, 'Le micro-drone **Sonora** (2 kg) combine une caméra couleur EO et une caméra thermique IR.');
    assert.equal(res.action.summary, 'Intro Sonora condensée en une phrase.');
  });

  it('parses add_reference action with verified clickable URL', () => {
    const raw = [
      'Lien officiel ajouté sur WACV 2026 LTDv2.',
      '```clicky-action',
      JSON.stringify({
        action: 'add_reference',
        afterText: 'Test sur [WACV 2026 LTDv2](https://huggingface.co/datasets/vapaau/LTDv2) (43 850 images).',
        reference: { title: 'WACV 2026 LTDv2', url: 'https://huggingface.co/datasets/vapaau/LTDv2' },
        summary: 'Référence WACV 2026 LTDv2 ajoutée.',
      }),
      '```',
    ].join('\n');

    const res = parseClickyActionOutput(raw);
    assert.equal(res.action.action, 'add_reference');
    assert.deepEqual(res.action.reference, {
      title: 'WACV 2026 LTDv2',
      url: 'https://huggingface.co/datasets/vapaau/LTDv2',
    });
    assert.ok(res.action.afterText?.includes('https://huggingface.co/datasets/vapaau/LTDv2'));
  });

  it('parses answer with 1-click suggestedInsert AND delegate_comment for heavy tasks', () => {
    const answerWithInsert = [
      'LWIR désigne l’infrarouge thermique lointain (8–14 µm), qui mesure la chaleur plutôt que la lumière.',
      '```clicky-action',
      JSON.stringify({
        action: 'answer',
        suggestedInsert: {
          afterText: 'Caméra **IR** (LWIR, 8–14 µm : capte la chaleur dans le noir complet).',
          summary: 'Ajouter la définition courte de LWIR (8–14 µm)',
        },
      }),
      '```',
    ].join('\n');

    const r1 = parseClickyActionOutput(answerWithInsert);
    assert.equal(r1.action.action, 'answer');
    assert.ok(r1.action.suggestedInsert?.afterText.includes('8–14 µm'));

    const delegated = [
      'Je passe ça en commentaire de marge pour l’agent de fond.',
      '```clicky-action',
      JSON.stringify({
        action: 'delegate_comment',
        commentText: 'Relancer le benchmark GPU DroneVehicle et réécrire toute la section 3 avec les nouveaux chiffres.',
        reason: 'Demande un calcul GPU et une refonte multi-blocs.',
      }),
      '```',
    ].join('\n');

    const r2 = parseClickyActionOutput(delegated);
    assert.equal(r2.action.action, 'delegate_comment');
    assert.match(r2.action.delegateComment?.text ?? '', /DroneVehicle/);
  });
});
