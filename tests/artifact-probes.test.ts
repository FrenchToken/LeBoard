import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  computeInt8SketchMetrics,
  epistemicBadgeCopy,
  formatProbeUri,
  parseProbeUri,
} from '../shared/artifact-probes';
import { buildBoardCanvasDoc, sandboxForMode } from '../shared/board-canvas';
import { ArtifactStore } from '../server/artifacts';
import { NativeDocumentError, NativeDocumentTool } from '../server/native-document-tool';
import { ArtifactProbeStore } from '../server/artifact-probes';
import { RewriteTraceStore, rewriteReviewId } from '../server/rewrite-traces';
import { boundPayload, feedbackReviewRewriteItem } from '../server/feedback-review';
import { WritingSession } from '../src/lib/ownerWriting';
import { DocumentFollowController } from '../src/lib/documentFollow';
import type { DocumentBlock } from '../shared/native-documents';

function makeEnv() {
  const dir = mkdtempSync(join(tmpdir(), 'mb-probes-'));
  const db = new DatabaseSync(join(dir, 'board.sqlite'));
  const runtime = {
    dataDir: dir,
    port: 47831,
    home: dir,
    demo: true,
    config: { projects: {} },
  } as unknown as ConstructorParameters<typeof ArtifactStore>[1];
  const artifacts = new ArtifactStore(db, runtime);
  const nativeDocuments = new NativeDocumentTool(artifacts);
  const events: Array<{ event: string; payload: unknown }> = [];
  const probes = new ArtifactProbeStore(db, artifacts, nativeDocuments, (event, payload) => {
    events.push({ event, payload });
  });
  const rewriteTraces = new RewriteTraceStore(db, artifacts, nativeDocuments, (event, payload) => {
    events.push({ event, payload });
  });
  return {
    dir,
    db,
    artifacts,
    nativeDocuments,
    probes,
    rewriteTraces,
    events,
    cleanup() {
      probes.dispose();
      db.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

const TINY_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

describe('100x Artifact Interaction (#697): Probes, Semantic Lasso & Atomic Recompose', () => {
  it('formats/parses shared artifact:// probe URIs and epistemic badge copy', () => {
    const uri = formatProbeUri('meridian-doc', 'prb_123abc');
    assert.equal(uri, 'artifact://meridian-doc/probe/prb_123abc');
    assert.deepEqual(parseProbeUri(uri), { artifactId: 'meridian-doc', probeId: 'prb_123abc' });
    assert.equal(parseProbeUri('https://example.com/nope'), null);

    assert.equal(epistemicBadgeCopy('sketch', null, 'fr').primary, 'Croquis conceptuel');
    assert.equal(epistemicBadgeCopy('sketch', null, 'fr').secondary, 'Exemple illustratif');
    assert.equal(epistemicBadgeCopy('measured', 'ltdv2_samples.json', 'fr').primary, 'Mesuré · ltdv2_samples.json');
    assert.equal(epistemicBadgeCopy('verify', null, 'fr').primary, 'À vérifier');
    assert.equal(epistemicBadgeCopy('contradicts', null, 'fr').primary, 'Contredit');

    const m = computeInt8SketchMetrics(0.073);
    assert.equal(m.quantized, 0.08);
    assert.equal(m.error, 0.007);
    assert.equal(m.lost, true);
  });

  it('injects 0 ms semantic lasso bridge in BoardCanvas live mode without weakening sandbox', () => {
    assert.equal(sandboxForMode('live'), 'allow-scripts');
    const doc = buildBoardCanvasDoc({
      html: '<div data-obs-id="20210202601131515" data-obs-label="Février">Feb</div>',
      mode: 'live',
      theme: 'light',
      slotId: 'slot-1',
    });
    assert.ok(doc.includes("type:'obs-select'"));
    assert.ok(doc.includes('mb-obs-selected'));
    assert.ok(doc.includes('data-obs-id'));
  });

  it('runs full 60s flow: instant sketch, async compare (no fake curves), coupled recompose with expectedRevision, rerun on v2, and 1-click revert', async () => {
    const env = makeEnv();
    try {
      const published = env.nativeDocuments.publish(
        {
          action: 'publish',
          id: 'meridian-test',
          title: 'Fiche Meridian Test',
          purpose: 'explain',
          origin: 'work',
          assets: [{ path: 'media/ltdv2.png', base64: TINY_PNG_BASE64 }],
          document: {
            schema: 'master-board.document/1',
            lang: 'fr',
            blocks: [
              { type: 'heading', id: 'sec-1', level: 2, text: '1. Quantization INT8' },
              { type: 'text', id: 'txt-int8', markdown: 'En INT8, chaque poids est forcé sur 256 paliers.' },
              { type: 'heading', id: 'sec-2', level: 2, text: '2. Dérive saisonnière LTDv2' },
              {
                type: 'image',
                id: 'img-ltdv2',
                src: 'media/ltdv2.png',
                width: 384,
                height: 288,
                alt: 'Quatre images LTDv2',
                caption: 'en février les 8 cibles ressortent nettement (σ = 60,8) ; le 1er avril, le contraste tombe de moitié (σ = 28,4), faisant chuter tous les détecteurs.',
                dataVersion: 'ltdv2_samples.json@v1',
                observations: [
                  {
                    obsId: '20210202601131515',
                    key: 'feb',
                    label: 'Février',
                    series: 'ltdv2-thermal',
                    rect: { x: 0.5, y: 0, w: 0.5, h: 0.5 },
                    metrics: { sigma: 60.8, date: '2021-02-26 · 13:15', sun: '412 W/m²', targets: 8 },
                  },
                  {
                    obsId: '20210400301012402',
                    key: 'apr',
                    label: '1er Avril',
                    series: 'ltdv2-thermal',
                    rect: { x: 0, y: 0.5, w: 0.5, h: 0.5 },
                    metrics: { sigma: 28.4, date: '2021-04-01 · 01:24', sun: '0 W/m²', targets: 5 },
                  },
                ],
              },
              { type: 'heading', id: 'sec-3', level: 2, text: '3. Pitch 45 s demain 14 h' },
              { type: 'text', id: 'txt-pitch', markdown: 'Mon pitch demain : la chute d’avril fait chuter tous les détecteurs.' },
            ],
          },
        },
        { provider: 'cli', sessionId: null },
      );

      const v1Rev = published.revision;

      // 1. Instant sketch (< 1 s)
      const sketch = env.probes.create('meridian-test', {
        intent: 'explain',
        anchor: { blockId: 'txt-int8', sectionTitle: '1. Quantization INT8', quote: 'INT8' },
      });
      assert.equal(sketch.status, 'ready');
      assert.equal(sketch.epistemic, 'sketch');
      assert.equal(sketch.frozenResult?.sketchKind, 'int8-quantization');

      // 2. Async compare (no fake placeholder curve while running)
      const running = env.probes.create('meridian-test', {
        intent: 'compare',
        dataVersion: 'ltdv2_samples.json@v1',
        anchor: { blockId: 'img-ltdv2', sectionTitle: '2. Dérive saisonnière LTDv2', quote: 'contraste tombe de moitié' },
        selectedIds: ['20210202601131515', '20210400301012402'],
        observations: [
          { obsId: '20210202601131515', label: 'Février', metrics: { sigma: 60.8, date: '2021-02-26 · 13:15', sun: '412 W/m²' } },
          { obsId: '20210400301012402', label: '1er Avril', metrics: { sigma: 28.4, date: '2021-04-01 · 01:24', sun: '0 W/m²' } },
        ],
        asyncDelayMs: 40,
      });
      assert.equal(running.status, 'running');
      assert.equal(running.frozenResult, null);

      await new Promise((r) => setTimeout(r, 90));
      const ready = env.probes.get(running.uri);
      assert.equal(ready.status, 'ready');
      assert.equal(ready.epistemic, 'measured');
      assert.deepEqual(ready.selectedIds, ['20210202601131515', '20210400301012402']);
      assert.equal(ready.frozenResult?.recompose?.blocks.length, 2);

      // Persist UI state (showContext + showBoxes)
      const withUi = env.probes.updateUiState(ready.id, { uiState: { showContext: true, showBoxes: false } });
      assert.equal(withUi.uiState.showContext, true);
      assert.equal(withUi.uiState.showBoxes, false);

      // 3. Atomic coupled recompose (v1 -> v2) with optimistic concurrency check
      assert.throws(
        () =>
          env.probes.recompose(
            'meridian-test',
            {
              expectedRevision: '0'.repeat(64),
              patches: ready.frozenResult!.recompose!.blocks.map((b) => ({
                blockId: b.blockId,
                field: b.field,
                afterText: b.afterText,
              })),
            },
            { provider: 'cli', sessionId: null },
          ),
        (err: unknown) => err instanceof NativeDocumentError && err.status === 409 && err.code === 'DOCUMENT_STALE',
      );

      const v2 = env.probes.recompose(
        'meridian-test',
        {
          expectedRevision: v1Rev,
          probeId: ready.id,
          patches: ready.frozenResult!.recompose!.blocks.map((b) => ({
            blockId: b.blockId,
            field: b.field,
            afterText: b.afterText,
          })),
        },
        { provider: 'cli', sessionId: null },
      );
      assert.notEqual(v2.revision, v1Rev);
      assert.deepEqual(v2.changedBlockIds.sort(), ['img-ltdv2', 'txt-pitch']);

      // 4. Rerun probe on v2 — frozen snapshot on v1 stays intact, distinct rerun appended!
      const reran = env.probes.rerun(ready.id);
      assert.equal(reran.baseRevision, v1Rev);
      assert.equal(reran.reruns.length, 1);
      assert.equal(reran.reruns[0]!.revision, v2.revision);
      assert.deepEqual(reran.reruns[0]!.selectedIds, ['20210202601131515', '20210400301012402']);

      // 5. 1-click Revert -> v1 restores original blocks while keeping all probes untouched!
      const reverted = env.probes.revert(
        'meridian-test',
        { expectedRevision: v2.revision, targetRevision: v1Rev },
        { provider: 'cli', sessionId: null },
      );
      const restoredDoc = env.nativeDocuments.documentAt('meridian-test', reverted.revision)!;
      const pitchAfterRevert = restoredDoc.blocks.find((b) => b.id === 'txt-pitch');
      assert.ok(pitchAfterRevert && pitchAfterRevert.type === 'text');
      assert.equal(pitchAfterRevert.markdown, 'Mon pitch demain : la chute d’avril fait chuter tous les détecteurs.');
      assert.equal(env.probes.list('meridian-test').length, 2);

      // 6. RewriteTrace: apply inline strikethrough rewrite + accept keeps (before, feedback, after) permanently + revert restores
      const rw = env.rewriteTraces.applyRewrite(
        'meridian-test',
        {
          expectedRevision: reverted.revision,
          blockId: 'txt-pitch',
          field: 'markdown',
          afterText: 'Mon pitch demain : 438 images stratifiées suffisent pour certifier INT8.',
          feedback: 'Sois plus direct et mets le chiffre 438 devant.',
        },
        { provider: 'cli', sessionId: null },
      );
      assert.equal(rw.trace.status, 'pending_review');
      assert.equal(rw.trace.beforeText, 'Mon pitch demain : la chute d’avril fait chuter tous les détecteurs.');
      assert.equal(rw.trace.feedback, 'Sois plus direct et mets le chiffre 438 devant.');

      const accepted = env.rewriteTraces.resolve(rw.trace.id, { action: 'accept' }, { provider: 'cli', sessionId: null });
      assert.equal(accepted.trace.status, 'accepted');
      // Permanent learning log keeps (beforeText, feedback, afterText) for future LLM instruction improvement!
      const forReview = env.rewriteTraces.listRecentForReview(10);
      assert.equal(forReview.length, 1);
      assert.equal(forReview[0]!.beforeText, 'Mon pitch demain : la chute d’avril fait chuter tous les détecteurs.');
      assert.equal(forReview[0]!.feedback, 'Sois plus direct et mets le chiffre 438 devant.');
      assert.equal(forReview[0]!.afterText, 'Mon pitch demain : 438 images stratifiées suffisent pour certifier INT8.');
      // Evening review payload includes the rewrite trace with deterministic UUID noteId.
      const reviewItem = feedbackReviewRewriteItem({
        noteId: rewriteReviewId(accepted.trace),
        traceId: accepted.trace.id,
        artifactId: accepted.trace.artifactId,
        blockId: accepted.trace.blockId,
        status: accepted.trace.status,
        beforeText: accepted.trace.beforeText,
        afterText: accepted.trace.afterText,
        feedback: accepted.trace.feedback,
        title: 'Meridian — deux projets',
        url: 'http://127.0.0.1:47831/bibliotheque/meridian',
        at: accepted.trace.resolvedAt ?? accepted.trace.createdAt,
      });
      const payload = boundPayload('2026-12-02', [reviewItem]);
      assert.equal(payload.counts.rewrites, 1);
      assert.match(payload.instruction, /rewrite trace/);
      assert.match(reviewItem.noteId, /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    } finally {
      env.cleanup();
    }
  });

  it('refuses stale rewrite revert after a newer edit (A -> B -> C) and refuses grouped patch with missing block', () => {
    const env = makeEnv();
    try {
      const created = env.nativeDocuments.publish(
        {
          action: 'publish',
          id: 'conflict-doc',
          title: 'Conflict Test',
          purpose: 'explain',
          origin: 'work',
          document: {
            schema: 'master-board.document/1',
            lang: 'fr',
            blocks: [{ id: 'txt-pitch', type: 'text', markdown: 'Version A' }],
          },
        },
        { provider: 'cli', sessionId: null },
      );
      const rw1 = env.rewriteTraces.applyRewrite(
        'conflict-doc',
        {
          expectedRevision: created.revision,
          blockId: 'txt-pitch',
          field: 'markdown',
          afterText: 'Version B',
          feedback: 'Premier edit',
        },
        { provider: 'cli', sessionId: null },
      );
      // Newer edit B -> C lands
      env.nativeDocuments.recomposeBlocks(
        'conflict-doc',
        {
          expectedRevision: rw1.revision,
          patches: [{ blockId: 'txt-pitch', field: 'markdown', afterText: 'Version C' }],
          summary: 'Edit manuel C',
        },
        { provider: 'cli', sessionId: null },
      );
      // Reverting rw1 (A -> B) must fail with 409 REWRITE_TRACE_STALE_CONFLICT and protect Version C!
      assert.throws(
        () => env.rewriteTraces.resolve(rw1.trace.id, { action: 'revert' }, { provider: 'cli', sessionId: null }),
        (err: { code?: string; status?: number }) => err.code === 'REWRITE_TRACE_STALE_CONFLICT' && err.status === 409,
      );
      const afterConflict = env.nativeDocuments.get('conflict-doc');
      const pitchBlock = afterConflict.document.blocks.find((b) => b.id === 'txt-pitch');
      assert.equal(pitchBlock?.type === 'text' ? pitchBlock.markdown : '', 'Version C');

      // Grouped patch where one block exists and another is missing must reject atomically (404)
      assert.throws(
        () =>
          env.nativeDocuments.recomposeBlocks(
            'conflict-doc',
            {
              expectedRevision: afterConflict.revision,
              patches: [
                { blockId: 'txt-pitch', field: 'markdown', afterText: 'Version D' },
                { blockId: 'does-not-exist', field: 'markdown', afterText: 'Ghost' },
              ],
            },
            { provider: 'cli', sessionId: null },
          ),
        (err: { code?: string; status?: number }) => err.code === 'DOCUMENT_BLOCK_NOT_FOUND' && err.status === 404,
      );
      const stillC = env.nativeDocuments.get('conflict-doc').document.blocks.find((b) => b.id === 'txt-pitch');
      assert.equal(stillC?.type === 'text' ? stillC.markdown : '', 'Version C');
    } finally {
      env.cleanup();
    }
  });

  it('tracks passNumber per block (1 -> 2 -> 3), ignores reverted traces, and migrates legacy tables', () => {
    const env = makeEnv();
    try {
      const created = env.nativeDocuments.publish(
        {
          action: 'publish',
          id: 'passes-doc',
          title: 'Multi-pass Test',
          purpose: 'explain',
          origin: 'work',
          document: {
            schema: 'master-board.document/1',
            lang: 'fr',
            blocks: [
              { id: 'txt-a', type: 'text', markdown: 'Alpha v0' },
              { id: 'txt-b', type: 'text', markdown: 'Beta v0' },
            ],
          },
        },
        { provider: 'cli', sessionId: null },
      );

      // Pass 1 on txt-a -> accepted
      const p1 = env.rewriteTraces.applyRewrite(
        'passes-doc',
        { expectedRevision: created.revision, blockId: 'txt-a', field: 'markdown', afterText: 'Alpha v1', feedback: 'Passe 1' },
        { provider: 'cli', sessionId: null },
      );
      assert.equal(p1.trace.passNumber, 1);
      env.rewriteTraces.resolve(p1.trace.id, { action: 'accept' }, { provider: 'cli', sessionId: null });

      // Pass 2 on txt-a -> reverted (should NOT count towards next pass!)
      const p2Reverted = env.rewriteTraces.applyRewrite(
        'passes-doc',
        { expectedRevision: p1.revision, blockId: 'txt-a', field: 'markdown', afterText: 'Alpha v2-bad', feedback: 'Mauvaise passe 2' },
        { provider: 'cli', sessionId: null },
      );
      assert.equal(p2Reverted.trace.passNumber, 2);
      const rev2 = env.rewriteTraces.resolve(p2Reverted.trace.id, { action: 'revert' }, { provider: 'cli', sessionId: null });

      // Next rewrite on txt-a is still Pass 2 because the previous Pass 2 was reverted
      const p2Good = env.rewriteTraces.applyRewrite(
        'passes-doc',
        { expectedRevision: rev2.revision!, blockId: 'txt-a', field: 'markdown', afterText: 'Alpha v2-good', feedback: 'Bonne passe 2' },
        { provider: 'cli', sessionId: null },
      );
      assert.equal(p2Good.trace.passNumber, 2);
      env.rewriteTraces.resolve(p2Good.trace.id, { action: 'accept' }, { provider: 'cli', sessionId: null });

      // Third non-reverted rewrite on txt-a is Pass 3
      const p3 = env.rewriteTraces.applyRewrite(
        'passes-doc',
        { expectedRevision: p2Good.revision, blockId: 'txt-a', field: 'markdown', afterText: 'Alpha v3', feedback: 'Passe 3' },
        { provider: 'cli', sessionId: null },
      );
      assert.equal(p3.trace.passNumber, 3);

      // Independent block txt-b starts at Pass 1
      const b1 = env.rewriteTraces.applyRewrite(
        'passes-doc',
        { expectedRevision: p3.revision, blockId: 'txt-b', field: 'markdown', afterText: 'Beta v1', feedback: 'Premier jet B' },
        { provider: 'cli', sessionId: null },
      );
      assert.equal(b1.trace.passNumber, 1);
    } finally {
      env.cleanup();
    }
  });

  it('backfills pass_number on a real legacy SQLite table without pass_number column', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mb-legacy-rwt-'));
    const db = new DatabaseSync(join(dir, 'board.sqlite'));
    try {
      // Simulate a genuine pre-PR-705 table with NO pass_number column and 3 accepted + 1 reverted legacy rows.
      db.exec(`
        CREATE TABLE document_rewrite_traces (
          id TEXT PRIMARY KEY,
          artifact_id TEXT NOT NULL,
          block_id TEXT NOT NULL,
          field TEXT NOT NULL,
          before_text TEXT NOT NULL,
          after_text TEXT NOT NULL,
          feedback TEXT NOT NULL,
          from_revision TEXT NOT NULL,
          to_revision TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'pending_review',
          created_at TEXT NOT NULL,
          resolved_at TEXT
        );
      `);
      const ins = db.prepare(`
        INSERT INTO document_rewrite_traces
          (id, artifact_id, block_id, field, before_text, after_text, feedback, from_revision, to_revision, status, created_at, resolved_at)
        VALUES (?, 'doc-1', 'blk-a', 'markdown', ?, ?, 'fb', 'r0', 'r1', ?, ?, NULL)
      `);
      ins.run('rwt_1', 'v0', 'v1', 'accepted', '2026-12-01T10:00:00.000Z');
      ins.run('rwt_rev', 'v1', 'v2-bad', 'reverted', '2026-12-01T10:01:00.000Z');
      ins.run('rwt_2', 'v1', 'v2', 'accepted', '2026-12-01T10:02:00.000Z');
      ins.run('rwt_3', 'v2', 'v3', 'accepted', '2026-12-01T10:03:00.000Z');

      const runtime = { dataDir: dir, port: 47831, home: dir, demo: true, config: { projects: {} } } as unknown as ConstructorParameters<typeof ArtifactStore>[1];
      const artifacts = new ArtifactStore(db, runtime);
      const nativeDocuments = new NativeDocumentTool(artifacts);
      const store = new RewriteTraceStore(db, artifacts, nativeDocuments);

      assert.equal(store.get('rwt_1').passNumber, 1);
      assert.equal(store.get('rwt_rev').passNumber, 2);
      assert.equal(store.get('rwt_2').passNumber, 2);
      assert.equal(store.get('rwt_3').passNumber, 3);

      const next = store.record({
        artifactId: 'doc-1',
        blockId: 'blk-a',
        field: 'markdown',
        beforeText: 'v3',
        afterText: 'v4',
        feedback: '4e passe',
        fromRevision: 'r3',
        toRevision: 'r4',
      });
      assert.equal(next.passNumber, 4);
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('rebases unsaved local typing in block B when a remote voice rewrite lands on block A (zero data loss)', () => {
    const baseBlocks: DocumentBlock[] = [
      { id: 'blk-a', type: 'text', markdown: 'Original A' },
      { id: 'blk-b', type: 'text', markdown: 'Original B' },
    ];
    let changedCount = 0;
    const timers = new Map<number, () => void>();
    let nextTimerId = 1;
    const session = new WritingSession(
      {
        save: async () => ({ base: 'rev-saved', draftVersion: null }),
        follow: () => {},
        changed: () => { changedCount += 1; },
        setTimer: (fn) => { const id = nextTimerId++; timers.set(id, fn); return id; },
        clearTimer: (id) => { timers.delete(id as number); },
      },
      baseBlocks,
      'rev-1',
      'rev-1',
      null,
    );

    const segKey = session.frozen.segments[0]!.key;
    // Simulate Owner typing into block B BEFORE the 2 s save timer fires.
    session.register(segKey, {
      blocks: () => [
        { id: 'blk-a', type: 'text', markdown: 'Original A' },
        { id: 'blk-b', type: 'text', markdown: 'Original B — mes notes Meridian en cours' },
      ],
    });
    session.change();
    assert.equal(session.pending, true);

    // Incoming voice/agent rewrite arrives on block A before Owner's 2 s save fires!
    const remoteBlocks: DocumentBlock[] = [
      { id: 'blk-a', type: 'text', markdown: 'Rewritten A by Clicky' },
      { id: 'blk-b', type: 'text', markdown: 'Original B' },
    ];
    session.observe(remoteBlocks, 'rev-2', 'rev-2', null);

    // Block A reflects the agent rewrite AND block B preserves Owner's unsaved typing + reschedules save!
    const shownBlocks = session.frozen.segments.flatMap((s) => (s.kind === 'island' ? [s.block] : s.blocks));
    const shownA = shownBlocks.find((b) => b.id === 'blk-a');
    const shownB = shownBlocks.find((b) => b.id === 'blk-b');
    assert.equal(shownA?.type === 'text' ? shownA.markdown : '', 'Rewritten A by Clicky');
    assert.equal(shownB?.type === 'text' ? shownB.markdown : '', 'Original B — mes notes Meridian en cours');
    assert.equal(session.pending, true);
    assert.equal(session.offers.length, 0);
    assert.ok(changedCount > 0);

    // Now test same-block conflict: Owner edits A locally while agent ALSO rewrites A remotely -> recovery offer created!
    const segKey2 = session.frozen.segments[0]!.key;
    session.register(segKey2, {
      blocks: () => [
        { id: 'blk-a', type: 'text', markdown: 'Ma version manuelle de A' },
        { id: 'blk-b', type: 'text', markdown: 'Original B — mes notes Meridian en cours' },
      ],
    });
    session.change();
    session.observe(
      [
        { id: 'blk-a', type: 'text', markdown: 'Autre réécriture agent de A' },
        { id: 'blk-b', type: 'text', markdown: 'Original B' },
      ],
      'rev-3',
      'rev-3',
      null,
    );
    assert.ok(session.offers.length >= 1, 'same-block conflict must produce a recovery offer');
  });

  it('ignores late R1 save rejection or resolution after observe(R2) so the current R2 editor never locks', async () => {
    const baseBlocks: DocumentBlock[] = [
      { id: 'blk-a', type: 'text', markdown: 'Alpha R1' },
      { id: 'blk-b', type: 'text', markdown: 'Beta R1' },
    ];
    let rejectR1!: (err: unknown) => void;
    let resolveR1Late!: (v: { base: string; draftVersion: string | null }) => void;
    let saveCall = 0;
    const timers = new Map<number, () => void>();
    let nextTimerId = 1;
    const session = new WritingSession(
      {
        save: () => {
          saveCall += 1;
          if (saveCall === 1) {
            return new Promise<{ base: string; draftVersion: string | null }>((_res, rej) => {
              rejectR1 = rej;
            });
          }
          return new Promise<{ base: string; draftVersion: string | null }>((res) => {
            resolveR1Late = res;
          });
        },
        follow: () => {},
        changed: () => {},
        setTimer: (fn) => { const id = nextTimerId++; timers.set(id, fn); return id; },
        clearTimer: (id) => { timers.delete(id as number); },
      },
      baseBlocks,
      'rev-1',
      'rev-1',
      null,
    );

    const segKey = session.frozen.segments[0]!.key;
    session.register(segKey, {
      blocks: () => [
        { id: 'blk-a', type: 'text', markdown: 'Alpha R1' },
        { id: 'blk-b', type: 'text', markdown: 'Beta edited locally' },
      ],
    });
    // Start an in-flight save on R1
    const p1 = session.save();
    // Before R1 settles, remote rewrite R2 lands on block A -> rebases Beta onto R2 and schedules R2 timer
    session.observe(
      [
        { id: 'blk-a', type: 'text', markdown: 'Alpha R2 voice' },
        { id: 'blk-b', type: 'text', markdown: 'Beta R1' },
      ],
      'rev-2',
      'rev-2',
      null,
    );
    assert.equal(session.pending, true);
    assert.equal(session.locked, false);

    // Late R1 DOCUMENT_STALE rejection settles AFTER observe(R2) — MUST NOT cancel R2 timer or lock R2!
    rejectR1({ code: 'DOCUMENT_STALE', status: 409 });
    await p1;
    assert.equal(session.locked, false, 'late R1 stale error must not lock already-current R2 editor');
    assert.equal(session.pending, true, 'R2 timer must stay scheduled');

    // Now start save #2 on R2, let R3 arrive before #2 resolves, then resolve #2 late -> must not clobber R3!
    const segKey2 = session.frozen.segments[0]!.key;
    session.register(segKey2, {
      blocks: () => [
        { id: 'blk-a', type: 'text', markdown: 'Alpha R2 voice' },
        { id: 'blk-b', type: 'text', markdown: 'Beta edited locally v2' },
      ],
    });
    const p2 = session.save();
    session.observe(
      [
        { id: 'blk-a', type: 'text', markdown: 'Alpha R3 voice' },
        { id: 'blk-b', type: 'text', markdown: 'Beta R1' },
      ],
      'rev-3',
      'rev-3',
      null,
    );
    assert.equal(session.pending, true);
    resolveR1Late({ base: 'rev-2', draftVersion: 'stale-draft' });
    await p2;
    assert.equal(session.frozen.revision, 'rev-3');
    assert.equal(session.pending, true, 'late R2 success must not cancel or clobber R3 state');
  });

  it('reconciles caption-only agent revisions (island changes), preserves dirty flows, ignores late R1 save, and saves over R2', async () => {
    const r1Blocks: DocumentBlock[] = [
      { id: 'img-1', type: 'image', src: 'fig.png', alt: 'Figure', width: 800, height: 600, caption: 'Old caption' },
      { id: 'blk-b', type: 'text', markdown: 'Paragraph B' },
    ];
    let rejectR1!: (err: unknown) => void;
    const savedCalls: Array<{ base: string; blocks: DocumentBlock[] }> = [];
    const timers = new Map<number, () => void>();
    let nextTimerId = 1;
    let callNum = 0;
    const session = new WritingSession(
      {
        save: (blocks, base) => {
          callNum += 1;
          savedCalls.push({ base, blocks });
          if (callNum === 1) {
            return new Promise((_res, rej) => { rejectR1 = rej; });
          }
          return Promise.resolve({ base, draftVersion: 'draft-r2' });
        },
        follow: () => {},
        changed: () => {},
        setTimer: (fn) => { const id = nextTimerId++; timers.set(id, fn); return id; },
        clearTimer: (id) => { timers.delete(id as number); },
      },
      r1Blocks,
      'rev-1',
      'rev-1',
      null,
    );

    const flowSeg = session.frozen.segments.find((s) => s.kind === 'flow')!;
    // Owner types in Paragraph B and kicks off an in-flight save on rev-1
    session.register(flowSeg.key, {
      blocks: () => [{ id: 'blk-b', type: 'text', markdown: 'Paragraph B edited locally' }],
    });
    const inFlightR1 = session.save();

    // Agent rewrites ONLY the image caption (rev-1 -> rev-2): textSignature is unchanged!
    const r2Blocks: DocumentBlock[] = [
      { id: 'img-1', type: 'image', src: 'fig.png', alt: 'Figure', width: 800, height: 600, caption: 'New caption by agent' },
      { id: 'blk-b', type: 'text', markdown: 'Paragraph B' },
    ];
    session.observe(r2Blocks, 'rev-2', 'rev-2', null);

    // 1. New caption renders immediately AND Paragraph B keeps Owner's unsaved typing
    const shown = session.frozen.segments.flatMap((s) => (s.kind === 'island' ? [s.block] : s.blocks));
    const shownImg = shown.find((b) => b.id === 'img-1');
    const shownB = shown.find((b) => b.id === 'blk-b');
    assert.equal(shownImg?.type === 'image' ? shownImg.caption : '', 'New caption by agent');
    assert.equal(shownB?.type === 'text' ? shownB.markdown : '', 'Paragraph B edited locally');
    assert.equal(session.pending, true);

    // 2. Late R1 DOCUMENT_STALE rejection settles -> must NOT lock editor or cancel R2 timer
    rejectR1({ code: 'DOCUMENT_STALE', status: 409 });
    await inFlightR1;
    assert.equal(session.locked, false);
    assert.equal(session.pending, true);

    // 3. Fire the rescheduled save -> saves cleanly over rev-2 with BOTH new caption and dirty paragraph!
    for (const [id, fn] of [...timers]) { timers.delete(id); fn(); }
    await new Promise((r) => setImmediate(r));
    assert.equal(savedCalls.length, 2);
    assert.equal(savedCalls[1]!.base, 'rev-2');
    const savedImg = savedCalls[1]!.blocks.find((b) => b.id === 'img-1');
    const savedB = savedCalls[1]!.blocks.find((b) => b.id === 'blk-b');
    assert.equal(savedImg?.type === 'image' ? savedImg.caption : '', 'New caption by agent');
    assert.equal(savedB?.type === 'text' ? savedB.markdown : '', 'Paragraph B edited locally');
  });

  it('never rewinds editor on unchanged R1 prop replay after promoted R2 save, and preserves epoch when echoing own added text block', async () => {
    const env = makeEnv();
    try {
      const r1Blocks: DocumentBlock[] = [
        { id: 'blk-1', type: 'text', markdown: 'original' },
      ];
      const pub = env.nativeDocuments.publish(
        {
          action: 'publish',
          id: 'replay-doc',
          title: 'Replay Test',
          purpose: 'explain',
          origin: 'work',
          document: { schema: 'master-board.document/1', lang: 'fr', blocks: r1Blocks },
        },
        { provider: 'cli', sessionId: null },
      );

      // Use the real NativeDocumentTool.ownerText + flushOwner server path!
      let redraws = 0;
      let currentFlowBlocks: DocumentBlock[] = [...r1Blocks];
      const session = new WritingSession(
        {
          save: async (blocks, base, draftVersion) => {
            const res = env.nativeDocuments.ownerText('replay-doc', {
              blocks,
              expectedRevision: base,
              draftVersion: draftVersion ?? undefined,
            });
            return { base: res.base, draftVersion: res.draftVersion };
          },
          follow: () => {},
          changed: () => {
            redraws += 1;
            // Simulate React redraw replaying still-displayed R1 props before reader refreshes!
            session.observe(r1Blocks, pub.revision, pub.revision, null);
          },
        },
        r1Blocks,
        pub.revision,
        pub.revision,
        null,
      );

      const segKey = session.frozen.segments[0]!.key;
      session.register(segKey, { blocks: () => currentFlowBlocks as never });

      // 1. Save "first draft" on R1
      currentFlowBlocks = [{ id: 'blk-1', type: 'text', markdown: 'first draft' }];
      await session.save();
      assert.equal(session.frozen.epoch, 0);

      // 2. Server promotes "first draft" to R2 while reader props still hold R1
      env.nativeDocuments.ownerPauseMs = 0;
      const r2 = env.nativeDocuments.flushOwner('replay-doc');
      assert.ok(r2 && r2 !== pub.revision);
      env.nativeDocuments.ownerPauseMs = 30_000;

      // 3. Save "second draft" BEFORE reader refreshes -> server accepts on R2, save status triggers redraw with R1 props!
      currentFlowBlocks = [{ id: 'blk-1', type: 'text', markdown: 'second draft' }];
      await session.save();
      assert.ok(redraws > 0);
      assert.equal(session.frozen.epoch, 0, 'replaying unchanged R1 props after R2 save must NOT rewind or remount the editor');
      const firstBlock = env.nativeDocuments.ownerDraft('replay-doc')?.blocks[0];
      assert.equal(firstBlock?.type === 'text' ? firstBlock.markdown : '', 'second draft');

      // 4. Add a new text block, save it, then echo those exact acknowledged blocks & draftVersion back to observe() -> epoch must stay 0!
      const withAdded: DocumentBlock[] = [
        { id: 'blk-1', type: 'text', markdown: 'second draft' },
        { id: 'blk-2', type: 'text', markdown: 'brand new paragraph' },
      ];
      currentFlowBlocks = withAdded;
      await session.save();
      const draft = env.nativeDocuments.ownerDraft('replay-doc')!;
      session.observe(draft.blocks, r2, draft.base, draft.version);
      assert.equal(session.frozen.epoch, 0, 'echoing own acknowledged text block addition must keep epoch=0 and preserve undo history');
      session.dispose();
    } finally {
      env.nativeDocuments.ownerPauseMs = 0;
      try { env.nativeDocuments.flushOwner('replay-doc'); } catch { /* ignore */ }
      env.cleanup();
    }
  });

  it('retires superseded R1 base when save advances to R2 so intermediate R1 detail polls cannot rewind the editor', async () => {
    const env = makeEnv();
    try {
      const r1Blocks: DocumentBlock[] = [{ id: 'blk-1', type: 'text', markdown: 'original' }];
      const pub = env.nativeDocuments.publish(
        {
          action: 'publish',
          id: 'poll-doc',
          title: 'Poll Test',
          purpose: 'explain',
          origin: 'work',
          document: { schema: 'master-board.document/1', lang: 'fr', blocks: r1Blocks },
        },
        { provider: 'cli', sessionId: null },
      );

      let follows = 0;
      let currentFlowBlocks: DocumentBlock[] = [...r1Blocks];
      const session = new WritingSession(
        {
          save: async (blocks, base, draftVersion) => {
            const res = env.nativeDocuments.ownerText('poll-doc', {
              blocks,
              expectedRevision: base,
              draftVersion: draftVersion ?? undefined,
            });
            return { base: res.base, draftVersion: res.draftVersion };
          },
          follow: () => { follows += 1; },
          changed: () => {},
        },
        r1Blocks,
        pub.revision,
        pub.revision,
        null,
      );
      const segKey = session.frozen.segments[0]!.key;
      session.register(segKey, { blocks: () => currentFlowBlocks as never });

      // 1. Save draft 1 on R1, then simulate reader polling detail('poll-doc', R1) which returns draft 1!
      currentFlowBlocks = [{ id: 'blk-1', type: 'text', markdown: 'first draft' }];
      await session.save();
      const draft1 = env.nativeDocuments.ownerDraft('poll-doc')!;
      session.observe(draft1.blocks, pub.revision, draft1.base, draft1.version);
      assert.equal(session.frozen.epoch, 0);

      // 2. Server promotes draft 1 to R2, then user saves draft 2 before reader switches off R1!
      env.nativeDocuments.ownerPauseMs = 0;
      const r2 = env.nativeDocuments.flushOwner('poll-doc')!;
      assert.ok(r2 && r2 !== pub.revision);
      env.nativeDocuments.ownerPauseMs = 30_000;

      currentFlowBlocks = [{ id: 'blk-1', type: 'text', markdown: 'second draft' }];
      await session.save();
      assert.ok(follows >= 1, 'advancing base from R1 to R2 must ask reader to follow onto R2');

      // 3. Intermediate stale poll of R1 arrives: server omits R2 draft, so R1 poll has original text & draftVersion=null!
      const staleR1Detail = env.artifacts.detail('poll-doc', pub.revision);
      session.observe(staleR1Detail.document!.blocks, pub.revision, pub.revision, null);
      assert.equal(session.frozen.epoch, 0, 'retired R1 poll must NEVER rewind or remount the editor onto original');

      // 4. Reader catches up to R2 draft (clears temporary R1 catch-up guard), then server promotes to R3 and reader observes R3.
      const draft2 = env.nativeDocuments.ownerDraft('poll-doc')!;
      session.observe(draft2.blocks, r2, draft2.base, draft2.version);
      assert.equal(session.frozen.epoch, 0);

      env.nativeDocuments.ownerPauseMs = 0;
      const r3 = env.nativeDocuments.flushOwner('poll-doc')!;
      assert.ok(r3 && r3 !== r2);
      env.nativeDocuments.ownerPauseMs = 30_000;
      const r3Detail = env.artifacts.detail('poll-doc', r3);
      session.observe(r3Detail.document!.blocks, r3, r3, null);

      // 5. Genuine content-addressed Undo (R3 -> R1): R1 hash becomes current again and MUST update the editor!
      const undoRes = env.nativeDocuments.revertRevision(
        'poll-doc',
        { expectedRevision: r3, targetRevision: pub.revision },
        { provider: 'cli', sessionId: null },
      );
      assert.equal(undoRes.revision, pub.revision);
      const afterUndo = env.artifacts.detail('poll-doc');
      session.observe(afterUndo.document!.blocks, afterUndo.artifact.revision, afterUndo.artifact.revision, null);
      assert.equal(session.frozen.epoch, 1, 'genuine Undo back to R1 must reconcile and display original');
      const shownAfterUndo = session.frozen.segments.flatMap((s) => (s.kind === 'island' ? [s.block] : s.blocks));
      assert.equal(shownAfterUndo[0]?.type === 'text' ? shownAfterUndo[0].markdown : '', 'original');

      // 6. Next edit after Undo saves cleanly over R1!
      const newSegKey = session.frozen.segments[0]!.key;
      currentFlowBlocks = [{ id: 'blk-1', type: 'text', markdown: 'fresh edit after undo' }];
      session.register(newSegKey, { blocks: () => currentFlowBlocks as never });
      await session.save();
      const latestDraft = env.nativeDocuments.ownerDraft('poll-doc')!;
      assert.equal(latestDraft.base, pub.revision);
      const latestBlock = latestDraft.blocks[0];
      assert.equal(latestBlock?.type === 'text' ? latestBlock.markdown : '', 'fresh edit after undo');
      session.dispose();
    } finally {
      env.nativeDocuments.ownerPauseMs = 0;
      try { env.nativeDocuments.flushOwner('poll-doc'); } catch { /* ignore */ }
      env.cleanup();
    }
  });

  it('invalidates held R1 poll on follow(null) and accepts authoritative latest R2 OR collaborator-restored R1 during catch-up', async () => {
    const env = makeEnv();
    try {
      const r1Blocks: DocumentBlock[] = [{ id: 'blk-1', type: 'text', markdown: 'original' }];
      const pub = env.nativeDocuments.publish(
        {
          action: 'publish',
          id: 'follow-doc',
          title: 'Follow Order Test',
          purpose: 'explain',
          origin: 'work',
          document: { schema: 'master-board.document/1', lang: 'fr', blocks: r1Blocks },
        },
        { provider: 'cli', sessionId: null },
      );

      // 1. Initial latest load pins controller to R1.
      const ctrl = new DocumentFollowController(null);
      const ctx1 = ctrl.beginFetch(null);
      assert.equal(ctx1.revisionParam, null);
      assert.equal(ctx1.authoritative, true);
      assert.equal(ctrl.commitResponse(ctx1, pub.revision), true);
      assert.equal(ctrl.shown, pub.revision);

      // 2. Start a background R1 poll (held open while promotion + follow happen!).
      const heldPoll = ctrl.beginFetch(null);
      assert.equal(heldPoll.revisionParam, pub.revision);
      assert.equal(heldPoll.authoritative, false);

      let currentFlowBlocks: DocumentBlock[] = [...r1Blocks];
      let followCalled = 0;
      const session = new WritingSession(
        {
          save: async (blocks, base, draftVersion) => {
            const res = env.nativeDocuments.ownerText('follow-doc', {
              blocks,
              expectedRevision: base,
              draftVersion: draftVersion ?? undefined,
            });
            return { base: res.base, draftVersion: res.draftVersion };
          },
          follow: () => {
            followCalled += 1;
            ctrl.requestFollow(null, null);
          },
          changed: () => {},
        },
        r1Blocks,
        pub.revision,
        pub.revision,
        null,
      );
      const segKey = session.frozen.segments[0]!.key;
      session.register(segKey, { blocks: () => currentFlowBlocks as never });

      // Save draft 1 -> promote to R2 -> save draft 2 (triggers follow(null) while heldPoll is STILL in flight!)
      currentFlowBlocks = [{ id: 'blk-1', type: 'text', markdown: 'first draft' }];
      await session.save();
      env.nativeDocuments.ownerPauseMs = 0;
      const r2 = env.nativeDocuments.flushOwner('follow-doc')!;
      env.nativeDocuments.ownerPauseMs = 30_000;
      currentFlowBlocks = [{ id: 'blk-1', type: 'text', markdown: 'second draft' }];
      await session.save();
      assert.equal(followCalled, 1);

      // Held R1 poll now completes LATE: controller MUST reject it and NEVER re-pin shown to R1!
      assert.equal(ctrl.commitResponse(heldPoll, pub.revision), false, 'held pre-follow R1 poll must be discarded');
      assert.equal(ctrl.shown, null, 'shown must stay cleared for the fresh latest fetch');

      // 3a. Case A: fresh authoritative latest fetch returns R2 -> pins to R2 cleanly!
      const freshR2Ctx = ctrl.beginFetch(null);
      assert.equal(freshR2Ctx.revisionParam, null);
      assert.equal(freshR2Ctx.authoritative, true);
      assert.equal(ctrl.commitResponse(freshR2Ctx, r2), true);
      assert.equal(ctrl.shown, r2);
      const r2Draft = env.nativeDocuments.ownerDraft('follow-doc')!;
      session.observe(r2Draft.blocks, r2, r2Draft.base, r2Draft.version, ctrl.lastCommitted);
      assert.equal(session.frozen.epoch, 0);

      // 3b. Case B: save again after promotion to R3, then BEFORE catch-up lands a collaborator restores R1 via Undo!
      env.nativeDocuments.ownerPauseMs = 0;
      const r3 = env.nativeDocuments.flushOwner('follow-doc')!;
      env.nativeDocuments.ownerPauseMs = 30_000;
      currentFlowBlocks = [{ id: 'blk-1', type: 'text', markdown: 'third draft' }];
      await session.save();
      // Now session is awaiting catch-up off R2 -> R3, and follow(null) cleared ctrl.shown.
      // Collaborator commits pending draft and restores R1 before our reader's catch-up arrives!
      env.nativeDocuments.ownerPauseMs = 0;
      const collabHead = env.nativeDocuments.flushOwner('follow-doc') ?? r3;
      env.nativeDocuments.ownerPauseMs = 30_000;
      const collabUndo = env.nativeDocuments.revertRevision(
        'follow-doc',
        { expectedRevision: collabHead, targetRevision: pub.revision },
        { provider: 'cli', sessionId: null },
      );
      assert.equal(collabUndo.revision, pub.revision);
      const latestAfterCollabUndo = env.artifacts.detail('follow-doc');
      const freshUndoCtx = ctrl.beginFetch(null);
      assert.equal(freshUndoCtx.authoritative, true);
      assert.equal(ctrl.commitResponse(freshUndoCtx, latestAfterCollabUndo.artifact.revision), true);
      // Authoritative latest fetch returning restored R1 MUST be accepted even during catch-up!
      session.observe(
        latestAfterCollabUndo.document!.blocks,
        latestAfterCollabUndo.artifact.revision,
        latestAfterCollabUndo.artifact.revision,
        null,
        ctrl.lastCommitted,
      );
      assert.equal(session.locked, false);
      assert.equal(session.frozen.epoch, 1, 'authoritative latest fetch returning restored R1 must reconcile editor');
      const shownBlocks = session.frozen.segments.flatMap((s) => (s.kind === 'island' ? [s.block] : s.blocks));
      assert.equal(shownBlocks[0]?.type === 'text' ? shownBlocks[0].markdown : '', 'original');

      // Next save succeeds cleanly over restored R1 without DOCUMENT_STALE lock!
      const nextSegKey = session.frozen.segments[0]!.key;
      currentFlowBlocks = [{ id: 'blk-1', type: 'text', markdown: 'edit after collaborator undo' }];
      session.register(nextSegKey, { blocks: () => currentFlowBlocks as never });
      await session.save();
      assert.equal(session.locked, false);
      const finalDraft = env.nativeDocuments.ownerDraft('follow-doc')!;
      assert.equal(finalDraft.base, pub.revision);
      const finalFirst = finalDraft.blocks[0];
      assert.equal(finalFirst?.type === 'text' ? finalFirst.markdown : '', 'edit after collaborator undo');
      session.dispose();
    } finally {
      env.nativeDocuments.ownerPauseMs = 0;
      try { env.nativeDocuments.flushOwner('follow-doc'); } catch { /* ignore */ }
      env.cleanup();
    }
  });

  it('seeds DocumentFollowController on warm-cache remount so ordinary polls stay pinned to R1 while follow(null) requests latest', () => {
    const ctrl = new DocumentFollowController(null);
    // Warm-cache hit: useResource renders cached R1 immediately without invoking the loader.
    ctrl.seedDisplayed('R1');
    assert.equal(ctrl.shown, 'R1');

    // First ordinary background poll MUST request pinned R1 (never latest)!
    const poll = ctrl.beginFetch(null);
    assert.equal(poll.revisionParam, 'R1');
    assert.equal(poll.authoritative, false);

    // Explicit follow(null) clears shown and invalidates the in-flight R1 poll.
    ctrl.requestFollow(null, null);
    assert.equal(ctrl.shown, null);

    // Re-render while old cached R1 detail is still displayed MUST NOT re-seed shown back to R1!
    ctrl.seedDisplayed('R1');
    assert.equal(ctrl.shown, null);

    // Next fetch requests latest (authoritative), while the late old R1 poll is discarded.
    const latestCtx = ctrl.beginFetch(null);
    assert.equal(latestCtx.revisionParam, null);
    assert.equal(latestCtx.authoritative, true);
    assert.equal(ctrl.commitResponse(poll, 'R1'), false, 'late pre-follow R1 poll must stay ignored');
    assert.equal(ctrl.shown, null);
    assert.equal(ctrl.commitResponse(latestCtx, 'R2'), true);
    assert.equal(ctrl.shown, 'R2');
  });
});
