/**
 * Shared contract for 100x Agentic Artifact Interaction:
 * - Strict epistemology badges (never approximate curves during async compute)
 * - Deterministic semantic lasso observations (`pixel -> obsId[]` in 0 ms)
 * - Addressable shared Probe objects (`artifact://<artifactId>/probe/<probeId>`) across La Régie & T3 Code
 * - Atomic coupled Recompose proposals (`v1 <-> v2` with optimistic `expectedRevision` concurrency)
 */

export type EpistemicKind = 'sketch' | 'measured' | 'verify' | 'contradicts';

export type ProbeIntent = 'explain' | 'correct' | 'what_if' | 'compare';

export type ProbeStatus = 'running' | 'ready' | 'error';

export const PROBE_SSE_EVENT = 'artifact:probe-updated';
export const REWRITE_TRACE_SSE_EVENT = 'artifact:rewrite-trace';

export type RewriteTraceStatus = 'pending_review' | 'accepted' | 'reverted';

/**
 * Permanent learning record of an LLM rewrite on a document block:
 * keeps `beforeText`, Owner's exact `feedback`, and `afterText` even after the
 * inline strikethrough suggestion is accepted so future LLM instructions improve.
 */
export interface RewriteTrace {
  id: string;
  artifactId: string;
  blockId: string;
  field: 'markdown' | 'caption';
  beforeText: string;
  afterText: string;
  feedback: string;
  fromRevision: string;
  toRevision: string;
  /** 1-based pass count on this block (1 = emerald, 2 = blue, 3+ = amber) for visual lineage. */
  passNumber: number;
  status: RewriteTraceStatus;
  createdAt: string;
  resolvedAt: string | null;
}

export interface NormalizedBox {
  /** Normalized coordinates in [0, 1] relative to the figure stage. */
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface ObservationAnnotationBox {
  x: number;
  y: number;
  w: number;
  h: number;
  label?: string;
}

export interface SemanticObservation {
  obsId: string;
  key?: string;
  label: string;
  series?: string;
  /** Optional normalized region on an image/figure so static multi-panel figures also support 0 ms lasso. */
  rect?: NormalizedBox;
  /** Optional key/value measured fields (e.g. sigma, mean, date, temp, sun). */
  metrics?: Record<string, string | number>;
  /** Optional thumbnail URL (relative bundle asset path or data URL). */
  imageSrc?: string;
  /** Optional ground-truth boxes in native image pixel coordinates. */
  imageWidth?: number;
  imageHeight?: number;
  annotations?: ObservationAnnotationBox[];
}

export interface SemanticSelectionPayload {
  obsIds: string[];
  items: SemanticObservation[];
  dataVersion?: string | null;
  series?: string | null;
  figureId?: string | null;
  blockId?: string | null;
  source?: 'lasso' | 'click' | 'quick';
}

export interface ProbeAnchor {
  blockId?: string | null;
  sectionId?: string | null;
  sectionTitle?: string | null;
  quote?: string | null;
  /** Neighboring paragraphs revealed inside the portal via "Voir en contexte" without scrolling the main column. */
  contextBlocks?: Array<{ blockId: string; label?: string; text: string }>;
}

export interface ProbeMetricCell {
  label: string;
  value: string;
  tone?: 'default' | 'good' | 'warn' | 'bad';
}

export interface ProbeComparisonCard {
  obsId: string;
  label: string;
  subtitle?: string;
  imageSrc?: string;
  imageWidth?: number;
  imageHeight?: number;
  annotations?: ObservationAnnotationBox[];
  metaLines: string[];
  primaryMetric?: string;
}

export interface RecomposeBlockProposal {
  blockId: string;
  label: string;
  field: 'markdown' | 'caption';
  beforeText: string;
  afterText: string;
}

export interface RecomposeProposal {
  title: string;
  subtitle: string;
  targetLabel?: string;
  blocks: RecomposeBlockProposal[];
}

export interface ProbeFrozenResult {
  title: string;
  subtitle?: string;
  summary?: string;
  finding?: string;
  sketchKind?: 'int8-quantization' | 'concept-note' | 'board-canvas';
  canvasHtml?: string;
  metrics?: ProbeMetricCell[];
  cards?: ProbeComparisonCard[];
  recompose?: RecomposeProposal | null;
}

export interface ProbeUiState {
  showContext?: boolean;
  showBoxes?: boolean;
  diffMode?: 'clean' | 'diff';
  sliderValues?: Record<string, number>;
  activeTab?: 'result' | 'recompose';
}

export interface ProbeRerun {
  id: string;
  revision: string;
  dataVersion?: string | null;
  ranAt: string;
  epistemic: EpistemicKind;
  summary: string;
  deltaNote: string;
  selectedIds: string[];
}

export interface ArtifactProbe {
  id: string;
  /** Canonical shared URI: `artifact://<artifactId>/probe/<id>` */
  uri: string;
  artifactId: string;
  baseRevision: string;
  baseVersionLabel?: string | null;
  dataVersion: string | null;
  intent: ProbeIntent;
  epistemic: EpistemicKind;
  epistemicSource: string;
  status: ProbeStatus;
  anchor: ProbeAnchor;
  selectedIds: string[];
  querySpec: Record<string, unknown>;
  frozenResult: ProbeFrozenResult | null;
  uiState: ProbeUiState;
  reruns: ProbeRerun[];
  error?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ProbeBroadcastEvent {
  artifactId: string;
  probeId: string;
  status: ProbeStatus;
  updatedAt: string;
}

export function formatProbeUri(artifactId: string, probeId: string): string {
  return `artifact://${encodeURIComponent(artifactId)}/probe/${encodeURIComponent(probeId)}`;
}

export function parseProbeUri(raw: string): { artifactId: string; probeId: string } | null {
  const match = /^artifact:\/\/([^/\s?#]+)\/probe\/([^/\s?#]+)$/i.exec(raw.trim());
  if (!match) return null;
  try {
    return {
      artifactId: decodeURIComponent(match[1]),
      probeId: decodeURIComponent(match[2]),
    };
  } catch {
    return null;
  }
}

export function epistemicBadgeCopy(
  kind: EpistemicKind,
  source?: string | null,
  locale: 'fr' | 'en' = 'fr',
): { primary: string; secondary?: string } {
  const src = source?.trim();
  if (kind === 'sketch') {
    return locale === 'fr'
      ? { primary: 'Croquis conceptuel', secondary: src || 'Exemple illustratif' }
      : { primary: 'Conceptual sketch', secondary: src || 'Illustrative example' };
  }
  if (kind === 'measured') {
    return locale === 'fr'
      ? { primary: src ? `Mesuré · ${src}` : 'Mesuré' }
      : { primary: src ? `Measured · ${src}` : 'Measured' };
  }
  if (kind === 'contradicts') {
    return locale === 'fr'
      ? { primary: 'Contredit', secondary: src || 'Même périmètre' }
      : { primary: 'Contradicts', secondary: src || 'Same scope' };
  }
  return locale === 'fr'
    ? { primary: 'À vérifier', secondary: src || undefined }
    : { primary: 'Needs check', secondary: src || undefined };
}

/** Deterministic quantization step computation for the instant INT8 conceptual sketch. */
export function computeInt8SketchMetrics(weight: number, step = 0.02, threshold = 0.35) {
  const clamped = Math.max(-0.15, Math.min(0.15, Number.isFinite(weight) ? weight : 0.073));
  const quantized = Math.round(clamped / step) * step;
  const error = Math.abs(clamped - quantized);
  const confidence = Math.max(0.24, Math.min(0.41, 0.382 - error * 7.8));
  const lost = confidence < threshold;
  return {
    weight: Math.round(clamped * 1000) / 1000,
    quantized: Math.round(quantized * 1000) / 1000,
    error: Math.round(error * 1000) / 1000,
    confidence: Math.round(confidence * 100) / 100,
    lost,
    threshold,
    step,
  };
}
