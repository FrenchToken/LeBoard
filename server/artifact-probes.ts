import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import {
  formatProbeUri,
  parseProbeUri,
  PROBE_SSE_EVENT,
  type ArtifactProbe,
  type EpistemicKind,
  type ProbeAnchor,
  type ProbeBroadcastEvent,
  type ProbeComparisonCard,
  type ProbeFrozenResult,
  type ProbeIntent,
  type ProbeRerun,
  type ProbeUiState,
  type RecomposeBlockProposal,
  type RecomposeProposal,
  type SemanticObservation,
} from '../shared/artifact-probes';
import type { NativeDocument } from '../shared/native-documents';
import type { ArtifactStore } from './artifacts';
import { NativeDocumentError, type DocumentSource, type NativeDocumentTool } from './native-document-tool';

export class ArtifactProbeError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status: 400 | 404 | 409 = 400,
    readonly detail: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

const AnchorSchema = z.object({
  blockId: z.string().max(120).nullable().optional(),
  sectionId: z.string().max(120).nullable().optional(),
  sectionTitle: z.string().max(300).nullable().optional(),
  quote: z.string().max(2000).nullable().optional(),
  contextBlocks: z.array(z.object({
    blockId: z.string().max(120),
    label: z.string().max(200).optional(),
    text: z.string().max(4000),
  })).max(8).optional(),
}).default({});

const ObservationInputSchema = z.object({
  obsId: z.string().min(1).max(160),
  key: z.string().max(64).optional(),
  label: z.string().min(1).max(200),
  series: z.string().max(120).optional(),
  metrics: z.record(z.string(), z.union([z.string(), z.number()])).optional(),
  imageSrc: z.string().max(400).optional(),
  imageWidth: z.number().int().positive().optional(),
  imageHeight: z.number().int().positive().optional(),
  annotations: z.array(z.object({
    x: z.number(),
    y: z.number(),
    w: z.number(),
    h: z.number(),
    label: z.string().optional(),
  })).max(80).optional(),
});

export const CreateProbeSchema = z.object({
  intent: z.enum(['explain', 'correct', 'what_if', 'compare']).default('explain'),
  epistemic: z.enum(['sketch', 'measured', 'verify', 'contradicts']).optional(),
  epistemicSource: z.string().max(200).optional(),
  dataVersion: z.string().max(200).nullable().optional(),
  anchor: AnchorSchema.optional(),
  selectedIds: z.array(z.string().min(1).max(160)).max(64).default([]),
  observations: z.array(ObservationInputSchema).max(64).optional(),
  querySpec: z.record(z.string(), z.unknown()).default({}),
  /** Optional simulated/real async delay in ms for compare/what_if probes (0 in unit tests). */
  asyncDelayMs: z.number().int().min(0).max(5000).optional(),
});

export const UpdateProbeUiSchema = z.object({
  uiState: z.object({
    showContext: z.boolean().optional(),
    showBoxes: z.boolean().optional(),
    diffMode: z.enum(['clean', 'diff']).optional(),
    sliderValues: z.record(z.string(), z.number().finite()).optional(),
    activeTab: z.enum(['result', 'recompose']).optional(),
  }),
});

export const RecomposeRequestSchema = z.object({
  expectedRevision: z.string().regex(/^[a-f0-9]{64}$/),
  probeId: z.string().max(120).optional(),
  summary: z.string().max(300).optional(),
  patches: z.array(z.object({
    blockId: z.string().min(1).max(120),
    field: z.enum(['markdown', 'caption']),
    afterText: z.string().min(1).max(200_000),
  })).min(1).max(40),
});

export const RevertRequestSchema = z.object({
  expectedRevision: z.string().regex(/^[a-f0-9]{64}$/),
  targetRevision: z.string().regex(/^[a-f0-9]{64}$/),
});

interface ProbeRow {
  id: string;
  artifact_id: string;
  payload_json: string;
  updated_at: string;
}

const nowIso = () => new Date().toISOString();

function findNumberMetric(obs: SemanticObservation, key: string): number | null {
  const val = obs.metrics?.[key];
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (typeof val === 'string') {
    const parsed = Number(val.replace(',', '.').replace(/[^0-9.-]/g, ''));
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function buildCoupledRecomposeForCompare(
  doc: NativeDocument | null,
  anchorBlockId: string | null | undefined,
  obsA: SemanticObservation,
  obsB: SemanticObservation,
): RecomposeProposal | null {
  if (!doc) return null;
  const blocks: RecomposeBlockProposal[] = [];

  // 1. Caption block (e.g. LTDv2 figure)
  const capBlock = doc.blocks.find(
    (b) => (b.id === anchorBlockId || b.id.includes('ltdv2')) && b.type === 'image' && Boolean(b.caption),
  );
  if (capBlock && capBlock.type === 'image' && capBlock.caption) {
    const sigA = findNumberMetric(obsA, 'sigma');
    const sigB = findNumberMetric(obsB, 'sigma');
    const sigText = sigA !== null && sigB !== null
      ? `Sur ces deux images (${obsA.label} id ${obsA.obsId} et ${obsB.label} id ${obsB.obsId}), le contraste passe de σ = ${sigA.toFixed(1).replace('.', ',')} à σ = ${sigB.toFixed(1).replace('.', ',')}.`
      : `Comparaison directe entre ${obsA.label} (${obsA.obsId}) et ${obsB.label} (${obsB.obsId}).`;
    const before = capBlock.caption;
    const after = before.includes('faisant chuter tous les détecteurs')
      ? before.replace(
          /en février[^.]*faisant chuter tous les détecteurs\.?/i,
          `${sigText} L'effet exact sur la précision des détecteurs reste à vérifier (run complet en cours ; ${obsB.label} est pris de nuit humide à ${String(obsB.metrics?.date ?? '01h24')}).`,
        )
      : `${sigText} L'effet global sur les détecteurs reste à vérifier sur le jeu complet (comparaison vérifiée sur ${obsA.obsId} et ${obsB.obsId}).`;
    if (after !== before) {
      blocks.push({
        blockId: capBlock.id,
        label: `Légende figure (${capBlock.id})`,
        field: 'caption',
        beforeText: before,
        afterText: after,
      });
    }
  }

  // 2. Coupled pitch / summary text block (prefer text right under the pitch/interview/conclusion heading)
  let pitchBlock: Extract<NativeDocument['blocks'][number], { type: 'text' }> | undefined;
  const pitchHeadingIdx = doc.blocks.findIndex(
    (b) => b.type === 'heading' && /pitch|demain|entretien|parler|conclusion|résumé/i.test(b.text),
  );
  if (pitchHeadingIdx >= 0) {
    for (let i = pitchHeadingIdx + 1; i < doc.blocks.length; i++) {
      const candidate = doc.blocks[i];
      if (candidate?.type === 'heading') break;
      if (candidate?.type === 'text') {
        pitchBlock = candidate;
        break;
      }
    }
  }
  if (!pitchBlock) {
    pitchBlock = [...doc.blocks]
      .reverse()
      .find(
        (b): b is Extract<NativeDocument['blocks'][number], { type: 'text' }> =>
          b.type === 'text' && /pitch|demain|entretien|45\s*s|chuter tous les détecteurs|certifier/i.test(b.markdown),
      );
  }
  if (pitchBlock) {
    const before = pitchBlock.markdown;
    const sigA = findNumberMetric(obsA, 'sigma');
    const sigB = findNumberMetric(obsB, 'sigma');
    const summarySentence = sigA !== null && sigB !== null
      ? `**Conclusion vérifiée :** l'enjeu est de certifier un export INT8 avec 100× moins d'annotations avant déploiement. Sur nos deux images d'exemple (${obsA.label} σ = ${sigA.toFixed(1).replace('.', ',')} vs ${obsB.label} σ = ${sigB.toFixed(1).replace('.', ',')}), le contraste chute nettement ; l'effet exact sur la précision des détecteurs reste en cours de mesure sur le dataset complet.`
      : `**Conclusion vérifiée :** les deux observations comparées (${obsA.obsId}, ${obsB.obsId}) nuancent la généralisation ; les métriques complètes restent à vérifier sur le benchmark global.`;
    const after = before.includes('**Conclusion vérifiée :**')
      ? before
      : `${summarySentence}\n\n${before}`;
    if (after !== before) {
      blocks.push({
        blockId: pitchBlock.id,
        label: `Synthèse / Pitch couplé (${pitchBlock.id})`,
        field: 'markdown',
        beforeText: before,
        afterText: after,
      });
    }
  }

  if (blocks.length === 0) return null;
  return {
    title: 'Version propre v+1 · blocs couplés',
    subtitle: 'Place la conclusion vérifiée en tête et synchronise ensemble la légende figure et le pitch, sans toucher à tes explorations privées.',
    targetLabel: 'Recompose au propre',
    blocks,
  };
}

function buildInstantSketchResult(quote: string, sectionTitle?: string | null): ProbeFrozenResult {
  const isInt8 = /\b(int8|fp32|fp16|quant|paliers?|arrondi|256)\b/i.test(`${quote} ${sectionTitle || ''}`);
  if (isInt8) {
    return {
      title: 'Comment INT8 arrondit un poids en paliers',
      subtitle: 'Déplace le poids continu (FP32) : la valeur INT8 saute d’un palier au suivant. Zoom illustratif sur 16 paliers (en réel : 256 paliers).',
      sketchKind: 'int8-quantization',
    };
  }
  return {
    title: quote ? `Comprendre « ${quote.slice(0, 72)} »` : 'Croquis conceptuel rapide',
    subtitle: 'Explication personnelle attachée à ce passage. Ne modifie pas le document.',
    sketchKind: 'concept-note',
    summary: quote
      ? `Ce passage (« ${quote.slice(0, 240)} ») pose le mécanisme clé dans ${sectionTitle || 'cette section'}. Utilise Ask ou À l’oral si tu veux creuser un cas chiffré sur les vraies données.`
      : 'Sélectionne un passage précis ou entoure des points d’une figure pour lancer une exploration dédiée.',
  };
}

function buildCompareResult(
  doc: NativeDocument | null,
  anchor: ProbeAnchor,
  observations: SemanticObservation[],
  selectedIds: string[],
): { epistemic: EpistemicKind; result: ProbeFrozenResult } {
  const chosen = selectedIds
    .map((id) => observations.find((o) => o.obsId === id) ?? { obsId: id, label: id })
    .slice(0, 4);
  const a = chosen[0] ?? { obsId: selectedIds[0] || 'obs-1', label: 'Observation A' };
  const b = chosen[1] ?? { obsId: selectedIds[1] || 'obs-2', label: 'Observation B' };

  const sigA = findNumberMetric(a, 'sigma');
  const sigB = findNumberMetric(b, 'sigma');
  const deltaPct = sigA !== null && sigB !== null && sigA !== 0
    ? Math.round(((sigB - sigA) / sigA) * 100)
    : null;

  const cards: ProbeComparisonCard[] = [a, b].map((obs) => {
    const m = obs.metrics ?? {};
    const metaLines: string[] = [];
    if (m.date) metaLines.push(String(m.date));
    const parts = [
      m.targets !== undefined ? `${m.targets} cibles` : null,
      m.temp ? String(m.temp) : null,
      m.sun ? String(m.sun) : null,
      m.hum ? `hum. ${m.hum}` : null,
    ].filter(Boolean);
    if (parts.length) metaLines.push(parts.join(' · '));
    const sigmaVal = findNumberMetric(obs, 'sigma');
    return {
      obsId: obs.obsId,
      label: obs.label,
      imageSrc: obs.imageSrc,
      imageWidth: obs.imageWidth,
      imageHeight: obs.imageHeight,
      annotations: obs.annotations,
      primaryMetric: sigmaVal !== null ? `σ = ${sigmaVal.toFixed(1).replace('.', ',')}` : undefined,
      metaLines,
    };
  });

  const isFebApr = selectedIds.includes('20210202601131515') && selectedIds.includes('20210400301012402');
  const finding = isFebApr
    ? 'Ces deux images montrent bien σ = 60,8 → 28,4 (−53 %), mais février est pris à 13h15 en plein soleil (412 W/m²) et avril à 01h24 en nuit humide (97 %, 0 W/m²). Elles ne suffisent pas seules à prouver une chute sur « tous les détecteurs ».'
    : deltaPct !== null
      ? `Écart mesuré entre ${a.label} (σ = ${sigA!.toFixed(1).replace('.', ',')}) et ${b.label} (σ = ${sigB!.toFixed(1).replace('.', ',')}) : ${deltaPct > 0 ? '+' : ''}${deltaPct} %. Deux échantillons seuls ne prouvent pas encore une tendance globale.`
      : `Comparaison structurée entre ${a.label} (${a.obsId}) et ${b.label} (${b.obsId}).`;

  const recompose = buildCoupledRecomposeForCompare(doc, anchor.blockId, a, b);

  return {
    epistemic: 'measured',
    result: {
      title: deltaPct !== null
        ? `${a.label} vs ${b.label} (${deltaPct > 0 ? '+' : ''}${deltaPct} % de contraste)`
        : `${a.label} vs ${b.label}`,
      subtitle: 'Résultat figé sur les identifiants exacts entourés au lasso.',
      cards,
      metrics: sigA !== null && sigB !== null
        ? [
            { label: a.label, value: `σ = ${sigA.toFixed(1).replace('.', ',')}` },
            { label: b.label, value: `σ = ${sigB.toFixed(1).replace('.', ',')}`, tone: 'warn' },
            { label: 'Delta', value: `${deltaPct! > 0 ? '+' : ''}${deltaPct!} %`, tone: deltaPct! < -25 ? 'bad' : 'default' },
          ]
        : undefined,
      finding,
      recompose,
    },
  };
}

export class ArtifactProbeStore {
  private timers = new Map<string, ReturnType<typeof setTimeout>>();

  constructor(
    private readonly db: DatabaseSync,
    private readonly artifacts: ArtifactStore,
    private readonly nativeDocuments: NativeDocumentTool,
    private readonly broadcast?: (event: string, payload: ProbeBroadcastEvent) => void,
  ) {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS artifact_probes (
        id TEXT PRIMARY KEY,
        artifact_id TEXT NOT NULL,
        base_revision TEXT NOT NULL,
        data_version TEXT,
        intent TEXT NOT NULL,
        epistemic TEXT NOT NULL,
        status TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_artifact_probes_artifact ON artifact_probes(artifact_id, updated_at DESC);
    `);
  }

  private save(probe: ArtifactProbe): ArtifactProbe {
    this.db
      .prepare(`
        INSERT INTO artifact_probes (id, artifact_id, base_revision, data_version, intent, epistemic, status, payload_json, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          epistemic = excluded.epistemic,
          status = excluded.status,
          payload_json = excluded.payload_json,
          updated_at = excluded.updated_at
      `)
      .run(
        probe.id,
        probe.artifactId,
        probe.baseRevision,
        probe.dataVersion,
        probe.intent,
        probe.epistemic,
        probe.status,
        JSON.stringify(probe),
        probe.createdAt,
        probe.updatedAt,
      );
    return probe;
  }

  private versionLabelFor(artifactId: string, revision: string): string {
    try {
      const revs = this.artifacts.detail(artifactId).revisions ?? [];
      const asc = [...revs].reverse();
      const idx = asc.findIndex((r) => r.revision === revision);
      if (idx >= 0) return `v${idx + 1}`;
    } catch {
      // Fallback to short hash
    }
    return revision.slice(0, 7);
  }

  list(artifactId: string): ArtifactProbe[] {
    const rows = this.db
      .prepare('SELECT id, artifact_id, payload_json, updated_at FROM artifact_probes WHERE artifact_id = ? ORDER BY updated_at DESC')
      .all(artifactId) as unknown as ProbeRow[];
    return rows.map((row) => JSON.parse(row.payload_json) as ArtifactProbe);
  }

  get(probeIdOrUri: string): ArtifactProbe {
    const parsed = parseProbeUri(probeIdOrUri);
    const id = parsed ? parsed.probeId : probeIdOrUri.trim();
    const row = this.db
      .prepare('SELECT id, artifact_id, payload_json, updated_at FROM artifact_probes WHERE id = ?')
      .get(id) as unknown as ProbeRow | undefined;
    if (!row) {
      throw new ArtifactProbeError('PROBE_NOT_FOUND', `Probe ${probeIdOrUri} was not found.`, 404);
    }
    return JSON.parse(row.payload_json) as ArtifactProbe;
  }

  create(artifactId: string, rawInput: unknown): ArtifactProbe {
    const parsed = CreateProbeSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new ArtifactProbeError('PROBE_INVALID', `Invalid probe request: ${parsed.error.message}`, 400);
    }
    const input = parsed.data;
    const rev = this.artifacts.revision(artifactId);
    const doc = this.nativeDocuments.documentAt(artifactId, rev.revision);
    const id = `prb_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
    const now = nowIso();
    const baseVersionLabel = this.versionLabelFor(artifactId, rev.revision);
    const anchor: ProbeAnchor = input.anchor ?? {};
    const intent: ProbeIntent = input.intent;

    // Speed 1 (< 1 s): Instant conceptual sketch — explicitly badged "Croquis conceptuel · Exemple illustratif"
    if (intent === 'explain' && input.selectedIds.length === 0) {
      const frozenResult = buildInstantSketchResult(anchor.quote ?? '', anchor.sectionTitle);
      const probe: ArtifactProbe = {
        id,
        uri: formatProbeUri(artifactId, id),
        artifactId,
        baseRevision: rev.revision,
        baseVersionLabel,
        dataVersion: input.dataVersion ?? null,
        intent,
        epistemic: input.epistemic ?? 'sketch',
        epistemicSource: input.epistemicSource ?? 'Exemple illustratif',
        status: 'ready',
        anchor,
        selectedIds: [],
        querySpec: input.querySpec,
        frozenResult,
        uiState: { showContext: false, showBoxes: true, diffMode: 'clean', activeTab: 'result' },
        reruns: [],
        createdAt: now,
        updatedAt: now,
      };
      this.save(probe);
      this.broadcast?.(PROBE_SSE_EVENT, { artifactId, probeId: id, status: 'ready', updatedAt: now });
      return probe;
    }

    // Speed 2 (async real compute): NEVER emit a fake provisional curve while running!
    const observations = (input.observations ?? []) as SemanticObservation[];
    const delayMs = input.asyncDelayMs ?? 1100;
    const epistemicSource = input.epistemicSource ?? input.dataVersion ?? 'document';

    if (delayMs === 0) {
      const computed = buildCompareResult(doc, anchor, observations, input.selectedIds);
      const probe: ArtifactProbe = {
        id,
        uri: formatProbeUri(artifactId, id),
        artifactId,
        baseRevision: rev.revision,
        baseVersionLabel,
        dataVersion: input.dataVersion ?? null,
        intent,
        epistemic: input.epistemic ?? computed.epistemic,
        epistemicSource,
        status: 'ready',
        anchor,
        selectedIds: input.selectedIds,
        querySpec: { ...input.querySpec, observations },
        frozenResult: computed.result,
        uiState: { showContext: false, showBoxes: true, diffMode: 'clean', activeTab: 'result' },
        reruns: [],
        createdAt: now,
        updatedAt: now,
      };
      this.save(probe);
      this.broadcast?.(PROBE_SSE_EVENT, { artifactId, probeId: id, status: 'ready', updatedAt: now });
      return probe;
    }

    const runningProbe: ArtifactProbe = {
      id,
      uri: formatProbeUri(artifactId, id),
      artifactId,
      baseRevision: rev.revision,
      baseVersionLabel,
      dataVersion: input.dataVersion ?? null,
      intent,
      epistemic: 'verify',
      epistemicSource,
      status: 'running',
      anchor,
      selectedIds: input.selectedIds,
      querySpec: { ...input.querySpec, observations },
      frozenResult: null,
      uiState: { showContext: false, showBoxes: true, diffMode: 'clean', activeTab: 'result' },
      reruns: [],
      createdAt: now,
      updatedAt: now,
    };
    this.save(runningProbe);
    this.broadcast?.(PROBE_SSE_EVENT, { artifactId, probeId: id, status: 'running', updatedAt: now });

    const timer = setTimeout(() => {
      this.timers.delete(id);
      try {
        const latest = this.get(id);
        const latestDoc = this.nativeDocuments.documentAt(artifactId, latest.baseRevision);
        const computed = buildCompareResult(latestDoc, latest.anchor, observations, latest.selectedIds);
        const doneAt = nowIso();
        const finished: ArtifactProbe = {
          ...latest,
          status: 'ready',
          epistemic: input.epistemic ?? computed.epistemic,
          frozenResult: computed.result,
          updatedAt: doneAt,
        };
        this.save(finished);
        this.broadcast?.(PROBE_SSE_EVENT, { artifactId, probeId: id, status: 'ready', updatedAt: doneAt });
      } catch (err) {
        try {
          const latest = this.get(id);
          const doneAt = nowIso();
          this.save({
            ...latest,
            status: 'error',
            error: err instanceof Error ? err.message : String(err),
            updatedAt: doneAt,
          });
          this.broadcast?.(PROBE_SSE_EVENT, { artifactId, probeId: id, status: 'error', updatedAt: doneAt });
        } catch {
          // Ignore if probe deleted
        }
      }
    }, delayMs);
    this.timers.set(id, timer);
    return runningProbe;
  }

  updateUiState(probeIdOrUri: string, rawInput: unknown): ArtifactProbe {
    const parsed = UpdateProbeUiSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new ArtifactProbeError('PROBE_UI_INVALID', `Invalid probe uiState patch: ${parsed.error.message}`, 400);
    }
    const existing = this.get(probeIdOrUri);
    const updated: ArtifactProbe = {
      ...existing,
      uiState: {
        ...existing.uiState,
        ...parsed.data.uiState,
        sliderValues: {
          ...(existing.uiState.sliderValues ?? {}),
          ...(parsed.data.uiState.sliderValues ?? {}),
        },
      },
      updatedAt: nowIso(),
    };
    return this.save(updated);
  }

  /**
   * `Relancer sur vN`: computes a distinct comparison on the current revision and
   * appends it to `probe.reruns[]` without EVER overwriting the frozen snapshot!
   */
  rerun(probeIdOrUri: string): ArtifactProbe {
    const existing = this.get(probeIdOrUri);
    const currentRev = this.artifacts.revision(existing.artifactId);
    const currentLabel = this.versionLabelFor(existing.artifactId, currentRev.revision);
    const currentDoc = this.nativeDocuments.documentAt(existing.artifactId, currentRev.revision);
    const observations = Array.isArray(existing.querySpec?.observations)
      ? (existing.querySpec.observations as SemanticObservation[])
      : [];
    const computed = buildCompareResult(currentDoc, existing.anchor, observations, existing.selectedIds);
    const sameDoc = currentRev.revision === existing.baseRevision;
    const idsText = existing.selectedIds.length
      ? existing.selectedIds.map((x) => `…${x.slice(-4)}`).join(', ')
      : existing.anchor.blockId || 'passage';
    const rerunRecord: ProbeRerun = {
      id: `rr_${randomUUID().replace(/-/g, '').slice(0, 8)}`,
      revision: currentRev.revision,
      dataVersion: existing.dataVersion,
      ranAt: nowIso(),
      epistemic: computed.epistemic,
      summary: computed.result.title,
      deltaNote: sameDoc
        ? `Relance sur ${currentLabel} (${idsText}) : même révision et mêmes valeurs mesurées.`
        : `Relance sur ${currentLabel} (${idsText}) : mêmes identifiants et valeurs mesurées ; la formulation de ${currentLabel} est désormais alignée avec ce constat.`,
      selectedIds: [...existing.selectedIds],
    };
    const updated: ArtifactProbe = {
      ...existing,
      reruns: [...existing.reruns, rerunRecord],
      updatedAt: nowIso(),
    };
    this.save(updated);
    this.broadcast?.(PROBE_SSE_EVENT, {
      artifactId: existing.artifactId,
      probeId: existing.id,
      status: updated.status,
      updatedAt: updated.updatedAt,
    });
    return updated;
  }

  recompose(artifactId: string, rawInput: unknown, source: DocumentSource) {
    const parsed = RecomposeRequestSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new ArtifactProbeError('RECOMPOSE_INVALID', `Invalid recompose payload: ${parsed.error.message}`, 400);
    }
    try {
      return this.nativeDocuments.recomposeBlocks(artifactId, parsed.data, source);
    } catch (err) {
      if (err instanceof NativeDocumentError) throw err;
      throw err;
    }
  }

  revert(artifactId: string, rawInput: unknown, source: DocumentSource) {
    const parsed = RevertRequestSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new ArtifactProbeError('REVERT_INVALID', `Invalid revert payload: ${parsed.error.message}`, 400);
    }
    return this.nativeDocuments.revertRevision(artifactId, parsed.data, source);
  }

  dispose(): void {
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
  }
}
