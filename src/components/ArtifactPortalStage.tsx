import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Copy,
  Eye,
  EyeOff,
  History,
  Layers,
  RefreshCw,
  RotateCcw,
  Sparkles,
  X,
} from 'lucide-react';
import {
  computeInt8SketchMetrics,
  epistemicBadgeCopy,
  type ArtifactProbe,
  type EpistemicKind,
  type ProbeUiState,
} from '../../shared/artifact-probes';
import { BoardCanvas } from './BoardCanvas';
import '../styles/artifact-portal.css';

/* ── Zero-Scroll Reading Anchor Lock ── */

/** Finds the real scrolling ancestor that controls viewport scroll for `el`. */
export function findActualScrollParent(el: HTMLElement | null): HTMLElement | null {
  if (!el) return null;
  for (let node = el.parentElement; node && node !== document.documentElement; node = node.parentElement) {
    const oy = getComputedStyle(node).overflowY;
    if ((oy === 'auto' || oy === 'scroll') && node.scrollHeight > node.clientHeight + 4) {
      return node;
    }
  }
  return (document.scrollingElement as HTMLElement | null) ?? document.documentElement;
}

export interface LockedReadingAnchor {
  el: HTMLElement;
  scroller: HTMLElement;
  deltaY: number;
}

/**
 * Captures the most prominent leaf reading block currently visible inside the real
 * scrolling container together with its exact distance from the viewport top.
 */
export function captureVisibleReadingAnchor(
  articleEl: HTMLElement | null,
  scrollRoot: HTMLElement | null,
  preferredBlockId?: string | null,
): LockedReadingAnchor | null {
  if (!articleEl) return null;
  const scroller = findActualScrollParent(articleEl) ?? scrollRoot ?? document.documentElement;
  const isDocScroller = scroller === document.documentElement || scroller === document.body;
  const rootTop = isDocScroller ? 0 : scroller.getBoundingClientRect().top;
  const rootBottom = isDocScroller ? window.innerHeight : scroller.getBoundingClientRect().bottom;

  if (preferredBlockId) {
    const preferred = articleEl.querySelector<HTMLElement>(
      `[data-block-id="${CSS.escape(preferredBlockId)}"], #sec-${CSS.escape(preferredBlockId)}, #blk-${CSS.escape(preferredBlockId)}`,
    );
    if (preferred) {
      const r = preferred.getBoundingClientRect();
      if (r.bottom > rootTop + 12 && r.top < rootBottom - 12) {
        return { el: preferred, scroller, deltaY: r.top - rootTop };
      }
    }
  }

  const candidates = articleEl.querySelectorAll<HTMLElement>(
    'h2, h3, p, li, figcaption, .semfig, .nmedia',
  );
  let best: LockedReadingAnchor | null = null;
  let bestDist = Infinity;
  for (const el of candidates) {
    const r = el.getBoundingClientRect();
    if (r.height < 10 || r.width < 40) continue;
    // Prefer elements whose top is clearly visible below the sticky topbar
    if (r.top >= rootTop + 36 && r.top < rootBottom - 24) {
      const dist = Math.abs(r.top - (rootTop + 72));
      if (dist < bestDist) {
        bestDist = dist;
        best = { el, scroller, deltaY: r.top - rootTop };
      }
    }
  }
  if (!best) {
    for (const el of candidates) {
      const r = el.getBoundingClientRect();
      if (r.height < 10) continue;
      if (r.bottom > rootTop + 20 && r.top < rootBottom - 20) {
        best = { el, scroller, deltaY: r.top - rootTop };
        break;
      }
    }
  }
  return best;
}

/**
 * Compensates scroll immediately after a split-layout reflow so the captured
 * reading anchor stays at 0 px vertical offset.
 */
export function restoreReadingAnchorAfterReflow(
  anchor: LockedReadingAnchor | null,
  scrollRoot: HTMLElement | null,
): void {
  if (!anchor || !anchor.el.isConnected) return;
  const target = anchor.scroller.isConnected
    ? anchor.scroller
    : (findActualScrollParent(anchor.el) ?? scrollRoot ?? (document.scrollingElement as HTMLElement | null));
  if (!target) return;
  void target.offsetHeight;
  const isDocScroller = target === document.documentElement || target === document.body;
  const rootTop = isDocScroller ? 0 : target.getBoundingClientRect().top;
  const nextDelta = anchor.el.getBoundingClientRect().top - rootTop;
  const diff = nextDelta - anchor.deltaY;
  if (Math.abs(diff) > 0.5) {
    target.scrollTop += diff;
  }
}

function cleanContextExcerpt(raw: string): string {
  return raw
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/^>\s*/gm, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/* ── Fixed-Height Reader Portal Status Bar (Zero Layout Shift) ── */

export function PortalStatusStrip({
  versionLabel,
  isUpdated,
  canUndo,
  undoLabel,
  onUndo,
  probes,
  runningProbe,
  readyProbe,
  onOpenProbe,
  onOpenProbesList,
  locale = 'fr',
}: {
  versionLabel: string;
  isUpdated?: boolean;
  canUndo?: boolean;
  undoLabel?: string;
  onUndo?: () => void;
  probes: ArtifactProbe[];
  runningProbe: ArtifactProbe | null;
  readyProbe: ArtifactProbe | null;
  onOpenProbe: (probeId: string) => void;
  onOpenProbesList: () => void;
  locale?: 'fr' | 'en';
}) {
  const fr = locale === 'fr';
  if (probes.length === 0 && !runningProbe && !readyProbe && !canUndo) return null;
  return (
    <div className="aportal-topbar" data-portal-topbar="1">
      <div className="aportal-topbar__left">
        <span className={`aportal-ver-badge${isUpdated ? ' is-updated' : ''}`} data-portal-version-badge>
          {versionLabel}
        </span>
        {canUndo && onUndo && (
          <button
            type="button"
            className="btn btn--ghost btn--sm"
            data-portal-undo
            onClick={onUndo}
          >
            <RotateCcw size={12} aria-hidden="true" />
            {undoLabel || (fr ? 'Annuler → v1' : 'Undo → v1')}
          </button>
        )}
        {probes.length > 0 && (
          <button
            type="button"
            className="btn btn--ghost btn--sm"
            data-portal-probes-btn
            onClick={onOpenProbesList}
          >
            <Layers size={12} aria-hidden="true" />
            {fr ? `Explorations (${probes.length})` : `Probes (${probes.length})`}
          </button>
        )}
      </div>
      <div className="aportal-topbar__right">
        <div className="aportal-async-slot" data-portal-async-slot>
          {runningProbe ? (
            <span className="aportal-async-pill is-running" role="status" data-portal-async-state="running">
              <span className="aportal-dot-spin" aria-hidden="true" />
              {fr ? 'Calcul réel en cours… (lecture libre)' : 'Real compute running… (keep reading)'}
            </span>
          ) : readyProbe ? (
            <button
              type="button"
              className="aportal-async-pill is-ready"
              data-portal-async-state="ready"
              onClick={() => onOpenProbe(readyProbe.id)}
            >
              <span
                className={readyProbe.epistemic === 'measured' ? 'aportal-dot-ok' : 'aportal-dot-warn'}
                aria-hidden="true"
              />
              {fr
                ? (readyProbe.intent === 'compare' ? 'Comparaison prête' : 'Résultat prêt')
                : (readyProbe.intent === 'compare' ? 'Comparison ready' : 'Result ready')}
              {readyProbe.epistemic === 'verify' ? (fr ? ' · À vérifier' : ' · Verify') : ''}
            </button>
          ) : (
            <span className="aportal-async-hint">
              {fr ? 'Position stable · Échap ferme' : 'Stable reading · Esc closes'}
            </span>
          )}
        </div>
      </div>
    </div>
  );
}

/* ── Hairline SVG Gutter Tether (ONLY shown when origin is visible inside viewport) ── */

export function PortalTetherSvg({
  articleRef,
  stageRef,
  scrollRootRef,
  originBlockId,
  active,
}: {
  articleRef: React.RefObject<HTMLElement | null>;
  stageRef: React.RefObject<HTMLElement | null>;
  scrollRootRef: React.RefObject<HTMLElement | null>;
  originBlockId?: string | null;
  active: boolean;
}) {
  const [line, setLine] = useState<{ x1: number; y1: number; x2: number; y2: number } | null>(null);

  useEffect(() => {
    if (!active || !originBlockId) {
      setLine(null);
      return;
    }
    let raf = 0;
    const measure = () => {
      const article = articleRef.current;
      const stage = stageRef.current;
      if (!article || !stage) {
        setLine(null);
        return;
      }
      const origin = article.querySelector<HTMLElement>(
        `[data-block-id="${CSS.escape(originBlockId)}"], #sec-${CSS.escape(originBlockId)}, #blk-${CSS.escape(originBlockId)}`,
      );
      if (!origin) {
        setLine(null);
        return;
      }
      const root = scrollRootRef.current;
      const rootRect = root && root !== document.documentElement
        ? root.getBoundingClientRect()
        : { top: 0, bottom: window.innerHeight };
      const oRect = origin.getBoundingClientRect();
      const sRect = stage.getBoundingClientRect();
      const aRect = article.getBoundingClientRect();

      // Only draw when origin is actually visible inside the reading viewport AND split is side-by-side
      const visible = oRect.bottom > rootRect.top + 10 && oRect.top < rootRect.bottom - 10;
      const sideBySide = sRect.left > aRect.right - 8 && sRect.width > 0;
      if (!visible || !sideBySide) {
        setLine(null);
        return;
      }
      const y = Math.max(
        sRect.top + 20,
        Math.min(sRect.bottom - 20, oRect.top + Math.min(oRect.height / 2, 48)),
      );
      setLine({
        x1: aRect.right,
        y1: y,
        x2: sRect.left,
        y2: y,
      });
    };

    const schedule = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(measure);
    };
    measure();
    const root = scrollRootRef.current;
    root?.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule, { passive: true });
    return () => {
      cancelAnimationFrame(raf);
      root?.removeEventListener('scroll', schedule);
      window.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
    };
  }, [active, originBlockId, articleRef, stageRef, scrollRootRef]);

  if (!line) return null;
  return (
    <svg className="aportal-tether" data-portal-tether="visible" aria-hidden="true">
      <line
        x1={line.x1}
        y1={line.y1}
        x2={line.x2}
        y2={line.y2}
        stroke="var(--accent)"
        strokeWidth="2"
        strokeDasharray="3 3"
        opacity="0.72"
      />
      <circle cx={line.x1} cy={line.y1} r="3.5" fill="var(--accent)" />
      <circle cx={line.x2} cy={line.y2} r="3.5" fill="var(--accent)" />
    </svg>
  );
}

/* ── Epistemic Badge Component ── */

function EpistemicBadge({
  kind,
  source,
  locale = 'fr',
}: {
  kind: EpistemicKind;
  source?: string | null;
  locale?: 'fr' | 'en';
}) {
  const copy = epistemicBadgeCopy(kind, source, locale);
  return (
    <>
      <span className={`aportal-epistemic aportal-epistemic--${kind}`} data-epistemic-badge={kind}>
        {copy.primary}
      </span>
      {copy.secondary && <span className="aportal-epistemic__sub">{copy.secondary}</span>}
    </>
  );
}

/* ── Instant Conceptual Chalkboard: FP32 -> INT8 Quantization (< 1 s, illustrative) ── */

function Int8QuantizationChalkboard({
  initialWeight,
  onWeightChange,
  locale = 'fr',
}: {
  initialWeight: number;
  onWeightChange: (weight: number) => void;
  locale?: 'fr' | 'en';
}) {
  const fr = locale === 'fr';
  const [weight, setWeight] = useState(initialWeight);
  const svgRef = useRef<SVGSVGElement>(null);
  const draggingRef = useRef(false);

  const m = useMemo(() => computeInt8SketchMetrics(weight), [weight]);
  const mapX = (v: number) => 20 + ((v + 0.16) / 0.32) * 248;
  const wx = mapX(m.weight);
  const qx = mapX(m.quantized);

  const stairPath = useMemo(() => {
    let d = '';
    for (let i = -8; i < 8; i++) {
      const x1 = mapX(i * m.step);
      const x2 = mapX((i + 1) * m.step);
      const y = 78 - ((i + 8) / 16) * 44;
      d += `${i === -8 ? 'M' : 'L'} ${x1.toFixed(1)} ${y.toFixed(1)} L ${x2.toFixed(1)} ${y.toFixed(1)} `;
    }
    return d;
  }, [m.step]);

  const ticks = useMemo(() => {
    const out: { x: number; zero: boolean }[] = [];
    for (let i = -8; i <= 8; i++) out.push({ x: mapX(i * m.step), zero: i === 0 });
    return out;
  }, [m.step]);

  const updateWeight = (next: number) => {
    const rounded = Math.max(-0.15, Math.min(0.15, Math.round(next * 1000) / 1000));
    setWeight(rounded);
    onWeightChange(rounded);
  };

  const setFromClientX = (clientX: number) => {
    const svg = svgRef.current;
    if (!svg) return;
    const rect = svg.getBoundingClientRect();
    const xSvg = ((clientX - rect.left) / Math.max(1, rect.width)) * 288;
    const clamped = Math.max(20, Math.min(268, xSvg));
    updateWeight(((clamped - 20) / 248) * 0.32 - 0.16);
  };

  const fmt = (n: number, digits = 3, signed = false) => {
    const raw = `${signed && n >= 0 ? '+' : ''}${n.toFixed(digits)}`;
    return fr ? raw.replace('.', ',') : raw;
  };

  return (
    <>
      <div className="aportal-chalk" data-sketch="int8-quantization">
        <svg
          ref={svgRef}
          viewBox="0 0 288 106"
          width="100%"
          height="106"
          style={{ cursor: 'ew-resize', touchAction: 'none', display: 'block' }}
          aria-label={fr ? 'Droite d’arrondi FP32 vers INT8' : 'FP32 to INT8 quantization line'}
          onPointerDown={(e) => {
            draggingRef.current = true;
            e.currentTarget.setPointerCapture(e.pointerId);
            setFromClientX(e.clientX);
          }}
          onPointerMove={(e) => {
            if (draggingRef.current) setFromClientX(e.clientX);
          }}
          onPointerUp={() => {
            draggingRef.current = false;
          }}
        >
          <path d={stairPath} fill="none" stroke="var(--ink-3)" strokeWidth="1.2" opacity="0.45" />
          <line x1="20" y1="40" x2="268" y2="40" stroke="var(--ink)" strokeWidth="1.4" opacity="0.45" />
          {ticks.map((t, i) => (
            <line
              key={i}
              x1={t.x}
              y1={t.zero ? 18 : 26}
              x2={t.x}
              y2={t.zero ? 62 : 52}
              stroke="var(--line-2)"
              strokeWidth={t.zero ? 1.5 : 1}
            />
          ))}
          <line x1={wx} y1="40" x2={qx} y2="40" stroke="var(--danger)" strokeWidth="3.5" />
          <rect x={qx - 5} y="35" width="10" height="10" rx="2" fill="var(--caution)" stroke="var(--surface)" strokeWidth="1.5" />
          <circle cx={wx} cy="40" r="6" fill="var(--accent)" stroke="var(--surface)" strokeWidth="1.8" />
          <text x="20" y="96" fontSize="9.5" fill="var(--ink-3)" fontFamily="monospace">−0,16</text>
          <text x="139" y="96" fontSize="9.5" fill="var(--ink-3)" fontFamily="monospace">0</text>
          <text x="242" y="96" fontSize="9.5" fill="var(--ink-3)" fontFamily="monospace">+0,16</text>
          <text x={Math.min(220, Math.max(18, wx - 16))} y="15" fontSize="10" fill="var(--accent)" fontWeight="700" fontFamily="monospace">FP32</text>
          <text x={Math.min(226, Math.max(18, qx - 14))} y="74" fontSize="10" fill="var(--caution)" fontWeight="700" fontFamily="monospace">INT8</text>
        </svg>

        <div className="aportal-chalk__slider">
          <div className="aportal-chalk__slider-row">
            <label htmlFor="aportal-int8-weight">{fr ? 'Poids continu (FP32)' : 'Continuous weight (FP32)'}</label>
            <span style={{ fontFamily: 'var(--mono)' }}>{fmt(m.weight, 3, true)}</span>
          </div>
          <input
            id="aportal-int8-weight"
            type="range"
            min="-0.15"
            max="0.15"
            step="0.001"
            value={m.weight.toFixed(3)}
            onChange={(e) => updateWeight(parseFloat(e.target.value))}
          />
        </div>
      </div>

      <div className="aportal-kv-grid">
        <div className="aportal-kv">
          <div className="aportal-kv__k">{fr ? 'FP32 exact' : 'Exact FP32'}</div>
          <div className="aportal-kv__v">{fmt(m.weight, 3, true)}</div>
        </div>
        <div className="aportal-kv">
          <div className="aportal-kv__k">{fr ? 'Palier INT8' : 'INT8 step'}</div>
          <div className="aportal-kv__v">{fmt(m.quantized, 3, true)}</div>
        </div>
        <div className="aportal-kv">
          <div className="aportal-kv__k">{fr ? 'Écart |w − q|' : 'Error |w − q|'}</div>
          <div className={`aportal-kv__v ${m.error > 0.005 ? 'is-bad' : 'is-good'}`}>{fmt(m.error, 3, false)}</div>
        </div>
      </div>

      <div className="aportal-recomp-block">
        <div className="aportal-recomp-label">
          {fr ? 'Effet illustré après 117 couches (seuil 0,35)' : 'Illustrative effect across 117 layers (threshold 0.35)'}
        </div>
        <div className="aportal-origin__row">
          <span>
            {fr ? 'Confiance cible :' : 'Target confidence:'}{' '}
            <strong style={{ fontFamily: 'var(--mono)' }}>{fmt(m.confidence, 2, false)}</strong>
          </span>
          <span className={`aportal-epistemic ${m.lost ? 'aportal-epistemic--verify' : 'aportal-epistemic--measured'}`}>
            {m.lost
              ? (fr ? 'Perdue (< 0,35)' : 'Dropped (< 0.35)')
              : (fr ? 'Détectée (≥ 0,35)' : 'Detected (≥ 0.35)')}
          </span>
        </div>
      </div>
    </>
  );
}

/* ── Main Scale-1 Contextual Portal Stage ── */

export function ArtifactPortalStage({
  stageRef,
  probe,
  probes,
  listOpen,
  currentRevision,
  currentVersionLabel,
  recomposeBusy,
  recomposeError,
  rerunBusy,
  onClose,
  onSelectProbe,
  onUpdateUiState,
  onRerunProbe,
  onApplyRecompose,
  locale = 'fr',
}: {
  stageRef: React.RefObject<HTMLElement | null>;
  probe: ArtifactProbe | null;
  probes: ArtifactProbe[];
  listOpen: boolean;
  currentRevision: string;
  currentVersionLabel: string;
  recomposeBusy?: boolean;
  recomposeError?: string | null;
  rerunBusy?: boolean;
  onClose: () => void;
  onSelectProbe: (probeId: string) => void;
  onUpdateUiState: (probeId: string, patch: Partial<ProbeUiState>) => void;
  onRerunProbe: (probeId: string) => void;
  onApplyRecompose: (probe: ArtifactProbe) => void;
  locale?: 'fr' | 'en';
}) {
  const fr = locale === 'fr';
  const [copied, setCopied] = useState(false);

  // Escape always closes the stage cleanly
  useEffect(() => {
    if (!probe && !listOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [probe, listOpen, onClose]);

  if (!probe && !listOpen) return null;

  if (listOpen && !probe) {
    return (
      <aside ref={stageRef} className="aportal-stage" data-portal-stage="list" aria-label={fr ? 'Explorations enregistrées' : 'Saved probes'}>
        <div className="aportal-stage__head">
          <div className="aportal-stage__badges">
            <span className="aportal-epistemic aportal-epistemic--measured">
              {fr ? `Explorations (${probes.length})` : `Probes (${probes.length})`}
            </span>
          </div>
          <button type="button" className="btn btn--ghost btn--sm" data-portal-close onClick={onClose}>
            <X size={13} aria-hidden="true" />
            {fr ? 'Fermer (Échap)' : 'Close (Esc)'}
          </button>
        </div>
        <div className="aportal-probes-list">
          {probes.map((p) => (
            <button
              key={p.id}
              type="button"
              className="aportal-probe-row"
              data-portal-probe-item={p.id}
              onClick={() => onSelectProbe(p.id)}
            >
              <div style={{ minWidth: 0 }}>
                <div style={{ fontWeight: 600, fontSize: 13 }}>{p.frozenResult?.title || p.anchor.quote || p.id}</div>
                <div className="aportal-cmp-mono">
                  {p.baseVersionLabel || p.baseRevision.slice(0, 7)}
                  {p.selectedIds.length ? ` · ${p.selectedIds.length} obsId` : ''}
                  {p.reruns.length ? ` · ${p.reruns.length} relance(s)` : ''}
                </div>
              </div>
              <EpistemicBadge kind={p.epistemic} locale={locale} />
            </button>
          ))}
        </div>
      </aside>
    );
  }

  if (!probe) return null;

  const ui = probe.uiState ?? {};
  const result = probe.frozenResult;
  const isRecomposeTab = ui.activeTab === 'recompose' && Boolean(result?.recompose);
  const diffMode = ui.diffMode ?? 'clean';
  const showContext = Boolean(ui.showContext);
  const showBoxes = ui.showBoxes !== false;
  const staleVersion = probe.baseRevision !== currentRevision;
  const latestRerun = probe.reruns.length > 0 ? probe.reruns[probe.reruns.length - 1] : null;
  const alreadyReranCurrent = latestRerun?.revision === currentRevision;

  const copyUri = async () => {
    try {
      await navigator.clipboard.writeText(probe.uri);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      // Clipboard unavailable in headless/non-focused contexts
    }
  };

  return (
    <aside
      ref={stageRef}
      className="aportal-stage"
      data-portal-stage={isRecomposeTab ? 'recompose' : probe.intent}
      data-portal-probe-id={probe.id}
      aria-label={fr ? 'Panneau latéral contextuel' : 'Contextual side stage'}
    >
      {/* Header + Epistemic Badges */}
      <div className="aportal-stage__head">
        <div className="aportal-stage__badges">
          {isRecomposeTab ? (
            <span className="aportal-epistemic aportal-epistemic--measured" data-epistemic-badge="recompose">
              {fr
                ? `Réédition · ${result?.recompose?.blocks.length ?? 0} blocs couplés`
                : `Re-edition · ${result?.recompose?.blocks.length ?? 0} coupled blocks`}
            </span>
          ) : (
            <>
              <EpistemicBadge
                kind={probe.epistemic}
                source={probe.epistemicSource}
                locale={locale}
              />
              {probe.epistemic === 'measured' && result?.finding && (
                <EpistemicBadge kind="verify" locale={locale} />
              )}
            </>
          )}
        </div>
        <div className="aportal-stage__head-actions">
          <button
            type="button"
            className="btn btn--ghost btn--sm"
            data-portal-copy-uri
            title={probe.uri}
            onClick={() => void copyUri()}
          >
            {copied ? <Check size={12} aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}
            {copied ? (fr ? 'Lien T3 copié' : 'Copied') : 'T3'}
          </button>
          <button
            type="button"
            className="btn btn--ghost btn--sm"
            data-portal-close
            onClick={onClose}
          >
            <X size={13} aria-hidden="true" />
            {fr ? 'Fermer (Échap)' : 'Close (Esc)'}
          </button>
        </div>
      </div>

      {/* Frozen Snapshot Banner when document moved from baseRevision -> currentRevision */}
      {staleVersion && !isRecomposeTab && (
        <div className="aportal-origin aportal-origin--version" data-portal-snapshot-banner>
          <div className="aportal-origin__row">
            <span>
              <strong>{fr ? 'Snapshot conservé :' : 'Frozen snapshot:'}</strong>{' '}
              {fr
                ? `calculé sur ${probe.baseVersionLabel || probe.baseRevision.slice(0, 7)} (doc actuel : ${currentVersionLabel})`
                : `computed on ${probe.baseVersionLabel || probe.baseRevision.slice(0, 7)} (current: ${currentVersionLabel})`}
            </span>
            <button
              type="button"
              className="btn btn--ghost btn--sm"
              data-portal-rerun
              disabled={rerunBusy}
              onClick={() => onRerunProbe(probe.id)}
            >
              <RefreshCw size={12} className={rerunBusy ? 'spin' : undefined} aria-hidden="true" />
              {alreadyReranCurrent
                ? (fr ? `Comparé sur ${currentVersionLabel} ✓` : `Compared on ${currentVersionLabel} ✓`)
                : (fr ? `Relancer sur ${currentVersionLabel}` : `Rerun on ${currentVersionLabel}`)}
            </button>
          </div>
          {latestRerun && (
            <div style={{ color: 'var(--ink-2)', fontSize: 11.5 }} data-portal-rerun-note>
              {latestRerun.deltaNote}
            </div>
          )}
        </div>
      )}

      {/* Origin quote + "Voir en contexte" (reveals surrounding paragraphs inside portal without scrolling page) */}
      {(probe.anchor.quote || probe.anchor.sectionTitle) && !isRecomposeTab && (
        <div className="aportal-origin" data-portal-origin>
          <div className="aportal-origin__row">
            <span>
              <strong>{fr ? 'Origine :' : 'Origin:'}</strong>{' '}
              {probe.anchor.sectionTitle || probe.anchor.blockId || (fr ? 'Passage sélectionné' : 'Selected passage')}
            </span>
            {(probe.anchor.contextBlocks?.length ?? 0) > 0 && (
              <button
                type="button"
                className="btn btn--ghost btn--sm"
                data-portal-toggle-context
                onClick={() => onUpdateUiState(probe.id, { showContext: !showContext })}
              >
                {showContext ? <EyeOff size={12} aria-hidden="true" /> : <Eye size={12} aria-hidden="true" />}
                {showContext
                  ? (fr ? 'Masquer le contexte' : 'Hide context')
                  : (fr ? 'Voir en contexte' : 'View in context')}
              </button>
            )}
          </div>
          {probe.anchor.quote && (
            <div className="aportal-origin__quote">« {probe.anchor.quote} »</div>
          )}
          {showContext && (probe.anchor.contextBlocks?.length ?? 0) > 0 && (
            <div className="aportal-origin__context" data-portal-context-body>
              {probe.anchor.contextBlocks!.map((ctx) => (
                <div key={ctx.blockId} className="aportal-origin__ctx-item">
                  {ctx.label && <div className="aportal-recomp-label">{ctx.label}</div>}
                  <div>{cleanContextExcerpt(ctx.text)}</div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Main Stage Content */}
      {isRecomposeTab && result?.recompose ? (
        <>
          <div>
            <h3 className="aportal-stage__title">{result.recompose.title}</h3>
            <p className="aportal-stage__sub">{result.recompose.subtitle}</p>
          </div>

          <div className="aportal-tabs" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={diffMode === 'clean'}
              className={`aportal-tab${diffMode === 'clean' ? ' is-active' : ''}`}
              data-portal-recomp-tab="clean"
              onClick={() => onUpdateUiState(probe.id, { diffMode: 'clean' })}
            >
              {fr ? 'Aperçu propre' : 'Clean preview'}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={diffMode === 'diff'}
              className={`aportal-tab${diffMode === 'diff' ? ' is-active' : ''}`}
              data-portal-recomp-tab="diff"
              onClick={() => onUpdateUiState(probe.id, { diffMode: 'diff' })}
            >
              {fr ? 'Comparer (v1 → v2)' : 'Compare (v1 → v2)'}
            </button>
          </div>

          {result.recompose.blocks.map((blk, i) => (
            <div key={blk.blockId} className="aportal-recomp-block" data-recomp-block={blk.blockId}>
              <div className="aportal-recomp-label">
                {fr ? `Bloc ${i + 1} · ` : `Block ${i + 1} · `}{blk.label}
              </div>
              {diffMode === 'diff' ? (
                <div>
                  <span className="aportal-diff-del">{blk.beforeText}</span>{' '}
                  <span className="aportal-diff-add">{blk.afterText}</span>
                </div>
              ) : (
                <div>{blk.afterText}</div>
              )}
            </div>
          ))}

          {recomposeError && (
            <div className="anote anote--warn" role="alert">{recomposeError}</div>
          )}

          <div className="aportal-actions">
            <button
              type="button"
              className="btn btn--primary btn--sm"
              data-portal-apply-recompose
              disabled={recomposeBusy}
              onClick={() => onApplyRecompose(probe)}
            >
              <Sparkles size={13} aria-hidden="true" />
              {recomposeBusy
                ? (fr ? 'Application…' : 'Applying…')
                : (fr ? 'Appliquer (créer nouvelle version)' : 'Apply (create new version)')}
            </button>
            <button
              type="button"
              className="btn btn--ghost btn--sm"
              onClick={() => onUpdateUiState(probe.id, { activeTab: 'result' })}
            >
              {fr ? 'Garder comme exploration' : 'Keep as probe'}
            </button>
          </div>

          <div className="aportal-foot">
            <span>{fr ? '1 seul geste · expectedRevision vérifiée' : '1 gesture · expectedRevision verified'}</span>
            <span>{fr ? 'Explorations privées intactes' : 'Private probes preserved'}</span>
          </div>
        </>
      ) : (
        <>
          <div>
            <h3 className="aportal-stage__title">{result?.title || (fr ? 'Exploration' : 'Probe')}</h3>
            {result?.subtitle && <p className="aportal-stage__sub">{result.subtitle}</p>}
          </div>

          {/* Sketch mode */}
          {result?.sketchKind === 'int8-quantization' && (
            <Int8QuantizationChalkboard
              initialWeight={ui.sliderValues?.weight ?? 0.073}
              onWeightChange={(w) => onUpdateUiState(probe.id, { sliderValues: { ...(ui.sliderValues ?? {}), weight: w } })}
              locale={locale}
            />
          )}

          {result?.sketchKind === 'board-canvas' && result.canvasHtml && (
            <BoardCanvas
              mode="live"
              html={result.canvasHtml}
              title={result.title}
              initialHeight={260}
              maxHeight={520}
            />
          )}

          {result?.summary && !result.cards?.length && result.sketchKind !== 'int8-quantization' && (
            <div className="aportal-recomp-block">{result.summary}</div>
          )}

          {/* Metrics grid */}
          {(result?.metrics?.length ?? 0) > 0 && (
            <div className="aportal-kv-grid">
              {result!.metrics!.map((cell, idx) => (
                <div key={idx} className="aportal-kv">
                  <div className="aportal-kv__k">{cell.label}</div>
                  <div className={`aportal-kv__v${cell.tone && cell.tone !== 'default' ? ` is-${cell.tone}` : ''}`}>
                    {cell.value}
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* Measured Comparison Cards */}
          {(result?.cards?.length ?? 0) > 0 && (
            <>
              {result!.cards!.some((c) => (c.annotations?.length ?? 0) > 0) && (
                <div className="aportal-cmp-head">
                  <span style={{ fontSize: 12, color: 'var(--ink-2)' }}>
                    {fr ? `${result!.cards!.length} observations sélectionnées` : `${result!.cards!.length} selected observations`}
                  </span>
                  <button
                    type="button"
                    className="btn btn--ghost btn--sm"
                    data-portal-toggle-boxes
                    onClick={() => onUpdateUiState(probe.id, { showBoxes: !showBoxes })}
                  >
                    {showBoxes
                      ? (fr ? 'Masquer boîtes GT' : 'Hide GT boxes')
                      : (fr ? 'Afficher boîtes GT' : 'Show GT boxes')}
                  </button>
                </div>
              )}

              <div className="aportal-cmp-grid" data-portal-cmp-grid>
                {result!.cards!.map((card) => (
                  <div key={card.obsId} className="aportal-cmp-card" data-portal-obs-card={card.obsId}>
                    {card.imageSrc && (
                      <div className="aportal-cmp-img">
                        <img src={card.imageSrc} alt={card.label} />
                        {showBoxes && card.annotations?.map((box, idx) => {
                          const w = card.imageWidth || 384;
                          const h = card.imageHeight || 288;
                          return (
                            <div
                              key={idx}
                              className="aportal-cmp-bbox"
                              style={{
                                left: `${(box.x / w) * 100}%`,
                                top: `${(box.y / h) * 100}%`,
                                width: `${(box.w / w) * 100}%`,
                                height: `${(box.h / h) * 100}%`,
                              }}
                            />
                          );
                        })}
                      </div>
                    )}
                    <div className="aportal-cmp-meta">
                      <strong>
                        {card.label}
                        {card.primaryMetric ? ` · ${card.primaryMetric}` : ''}
                      </strong>
                      {card.metaLines.map((line, i) => (
                        <div key={i} className="aportal-cmp-mono">{line}</div>
                      ))}
                      <div className="aportal-cmp-mono">id {card.obsId}</div>
                    </div>
                  </div>
                ))}
              </div>
            </>
          )}

          {/* Epistemic Finding Box */}
          {result?.finding && (
            <div className="aportal-finding" data-portal-finding>{result.finding}</div>
          )}

          {/* Coupled Recompose CTA */}
          {result?.recompose && (
            <div className="aportal-actions">
              <button
                type="button"
                className="btn btn--primary btn--sm"
                data-portal-open-recompose
                onClick={() => onUpdateUiState(probe.id, { activeTab: 'recompose' })}
              >
                <History size={13} aria-hidden="true" />
                {result.recompose.targetLabel || (fr ? 'Recompose au propre' : 'Recompose cleanly')}
              </button>
            </div>
          )}

          <div className="aportal-foot">
            <span>{probe.uri}</span>
            <span>
              {probe.intent === 'explain'
                ? (fr ? 'Réponse personnelle · Ne modifie pas la fiche' : 'Personal answer · Document untouched')
                : (fr ? 'Position lecture conservée' : 'Reading position preserved')}
            </span>
          </div>
        </>
      )}
    </aside>
  );
}
