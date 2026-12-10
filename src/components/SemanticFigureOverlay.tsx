import { useMemo, useRef, useState } from 'react';
import { Lasso, Sparkles, X } from 'lucide-react';
import {
  resolveSemanticBoxHits,
  type LassoPoint,
  type SemanticObsTarget,
} from '@leclicky/web';
import type {
  SemanticObservation,
  SemanticSelectionPayload,
} from '../../shared/artifact-probes';
import type { ImageBlock } from '../../shared/native-documents';

/**
 * Built-in verified semantic metadata for known multi-panel figures when an existing
 * published revision hasn't embedded `observations[]` yet (e.g. Meridian LTDv2 2x2).
 */
export function resolveImageObservations(
  artifactId: string | undefined,
  block: ImageBlock,
): { dataVersion: string; observations: SemanticObservation[] } | null {
  if (block.observations && block.observations.length > 0) {
    return {
      dataVersion: block.dataVersion || `${block.id}@doc`,
      observations: block.observations,
    };
  }
  const haystack = `${artifactId || ''} ${block.id} ${block.src} ${block.caption || ''}`.toLowerCase();
  if (haystack.includes('ltdv2')) {
    return {
      dataVersion: 'ltdv2_samples.json@v1',
      observations: [
        {
          obsId: '20210102509111902',
          key: 'jan',
          label: 'Janvier',
          series: 'ltdv2-thermal',
          rect: { x: 0.02, y: 0.07, w: 0.46, h: 0.41 },
          imageWidth: 384,
          imageHeight: 288,
          metrics: {
            sigma: 46.4,
            mean: 105.4,
            date: '2021-01-09 · 11:19',
            temp: '1,0 °C',
            hum: '97 %',
            sun: '68 W/m²',
            targets: 6,
          },
          annotations: [
            { x: 112, y: 120, w: 34, h: 24, label: 'vehicle' },
            { x: 204, y: 142, w: 28, h: 20, label: 'vehicle' },
          ],
        },
        {
          obsId: '20210202601131515',
          key: 'feb',
          label: 'Février',
          series: 'ltdv2-thermal',
          rect: { x: 0.51, y: 0.07, w: 0.46, h: 0.41 },
          imageWidth: 384,
          imageHeight: 288,
          metrics: {
            sigma: 60.8,
            mean: 128.9,
            date: '2021-02-26 · 13:15',
            temp: '6,3 °C',
            hum: '62 %',
            sun: '412 W/m²',
            targets: 8,
          },
          annotations: [
            { x: 68, y: 116, w: 36, h: 26, label: 'vehicle' },
            { x: 146, y: 132, w: 32, h: 22, label: 'vehicle' },
            { x: 242, y: 126, w: 38, h: 25, label: 'vehicle' },
            { x: 298, y: 148, w: 30, h: 22, label: 'vehicle' },
          ],
        },
        {
          obsId: '20210400301012402',
          key: 'apr',
          label: '1er Avril',
          series: 'ltdv2-thermal',
          rect: { x: 0.02, y: 0.53, w: 0.46, h: 0.41 },
          imageWidth: 384,
          imageHeight: 288,
          metrics: {
            sigma: 28.4,
            mean: 96.1,
            date: '2021-04-01 · 01:24',
            temp: '3,8 °C',
            hum: '97 %',
            sun: '0 W/m²',
            targets: 5,
          },
          annotations: [
            { x: 84, y: 130, w: 30, h: 22, label: 'vehicle' },
            { x: 188, y: 146, w: 28, h: 20, label: 'vehicle' },
            { x: 260, y: 138, w: 32, h: 22, label: 'vehicle' },
          ],
        },
        {
          obsId: '20210501208153915',
          key: 'may',
          label: 'Mai',
          series: 'ltdv2-thermal',
          rect: { x: 0.51, y: 0.53, w: 0.46, h: 0.41 },
          imageWidth: 384,
          imageHeight: 288,
          metrics: {
            sigma: 50.3,
            mean: 118.2,
            date: '2021-05-12 · 15:39',
            temp: '14,1 °C',
            hum: '58 %',
            sun: '540 W/m²',
            targets: 7,
          },
          annotations: [
            { x: 96, y: 124, w: 34, h: 24, label: 'vehicle' },
            { x: 214, y: 140, w: 36, h: 24, label: 'vehicle' },
          ],
        },
      ],
    };
  }
  return null;
}

/**
 * 0 ms deterministic Semantic Lasso layer over a figure image (`pixel -> obsId[]`).
 * Uses upstream `@leclicky/web` `resolveSemanticBoxHits`.
 */
export function SemanticFigureOverlay({
  blockId,
  dataVersion,
  observations,
  imageUrl,
  alt,
  width,
  height,
  style,
  selectedIds,
  onSelect,
  onCompare,
  onImageError,
  locale = 'fr',
}: {
  blockId: string;
  dataVersion: string;
  observations: SemanticObservation[];
  imageUrl: string;
  alt: string;
  width: number;
  height: number;
  style: React.CSSProperties;
  selectedIds: string[];
  onSelect: (payload: SemanticSelectionPayload) => void;
  onCompare: (payload: SemanticSelectionPayload) => void;
  onImageError: () => void;
  locale?: 'fr' | 'en';
}) {
  const fr = locale === 'fr';
  const stageRef = useRef<HTMLDivElement>(null);
  const draggingRef = useRef(false);
  const movedRef = useRef(false);
  const ptsRef = useRef<LassoPoint[]>([]);
  const [strokePath, setStrokePath] = useState<string>('');
  const [lastElapsedMs, setLastElapsedMs] = useState<number | null>(null);

  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);
  const selectedItems = useMemo(
    () => observations.filter((o) => selectedSet.has(o.obsId)),
    [observations, selectedSet],
  );

  const emitSelection = (
    ids: string[],
    source: 'lasso' | 'click' | 'quick',
    elapsedMs?: number,
  ) => {
    const items = observations.filter((o) => ids.includes(o.obsId));
    if (elapsedMs !== undefined) setLastElapsedMs(elapsedMs);
    onSelect({
      obsIds: items.map((i) => i.obsId),
      items,
      dataVersion,
      series: items.find((i) => i.series)?.series ?? null,
      figureId: blockId,
      blockId,
      source,
    });
  };

  const buildTargets = (): SemanticObsTarget[] => {
    const stage = stageRef.current;
    if (!stage) return [];
    const r = stage.getBoundingClientRect();
    return observations
      .filter((o) => Boolean(o.rect))
      .map((o) => ({
        obsId: o.obsId,
        key: o.key,
        label: o.label,
        series: o.series,
        dataVersion,
        rect: {
          left: o.rect!.x * r.width,
          top: o.rect!.y * r.height,
          right: (o.rect!.x + o.rect!.w) * r.width,
          bottom: (o.rect!.y + o.rect!.h) * r.height,
        },
        meta: o.metrics,
      }));
  };

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const stage = stageRef.current;
    if (!stage) return;
    e.preventDefault();
    draggingRef.current = true;
    movedRef.current = false;
    const r = stage.getBoundingClientRect();
    ptsRef.current = [{ x: e.clientX - r.left, y: e.clientY - r.top }];
    stage.setPointerCapture(e.pointerId);
  };

  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) return;
    const stage = stageRef.current;
    if (!stage) return;
    const r = stage.getBoundingClientRect();
    const pt = { x: e.clientX - r.left, y: e.clientY - r.top };
    const first = ptsRef.current[0];
    if (first && Math.hypot(pt.x - first.x, pt.y - first.y) > 10) {
      movedRef.current = true;
    }
    ptsRef.current.push(pt);
    if (movedRef.current) {
      const d = ptsRef.current
        .map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`)
        .join(' ');
      setStrokePath(d);
    }
  };

  const onPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) return;
    draggingRef.current = false;
    setStrokePath('');
    const targets = buildTargets();
    if (movedRef.current) {
      const res = resolveSemanticBoxHits(ptsRef.current, targets);
      if (res.obsIds.length > 0) {
        emitSelection(res.obsIds, 'lasso', res.elapsedMs);
      }
    } else {
      const stage = stageRef.current;
      if (!stage) return;
      const r = stage.getBoundingClientRect();
      const res = resolveSemanticBoxHits(
        [{ x: e.clientX - r.left, y: e.clientY - r.top }],
        targets,
      );
      if (res.obsIds.length === 1) {
        const hitId = res.obsIds[0]!;
        const next = selectedSet.has(hitId)
          ? selectedIds.filter((id) => id !== hitId)
          : [...selectedIds, hitId];
        emitSelection(next, 'click', res.elapsedMs);
      }
    }
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // Ignore
    }
  };

  const quickPair = observations.length >= 3
    ? [observations[1]!, observations[2]!]
    : observations.slice(0, 2);

  return (
    <div className="semfig" data-semantic-figure={blockId} data-data-version={dataVersion}>
      <div className="semfig__head">
        <span className="semfig__title">
          <Lasso size={13} aria-hidden="true" />
          {fr ? 'Lasso sémantique · glisse ou clique pour entourer' : 'Semantic lasso · drag or click to circle'}
        </span>
        <div className="semfig__head-right">
          <span className="semfig__mono">
            {lastElapsedMs !== null ? `pixel → obsId[] (${lastElapsedMs} ms)` : 'pixel → obsId[] (0 ms)'}
          </span>
          {quickPair.length >= 2 && (
            <button
              type="button"
              className="btn btn--ghost btn--sm"
              data-semantic-quick-lasso={blockId}
              onClick={() => emitSelection(quickPair.map((o) => o.obsId), 'quick', 0)}
            >
              {fr
                ? `Entourer ${quickPair.map((o) => o.label).join(' + ')}`
                : `Circle ${quickPair.map((o) => o.label).join(' + ')}`}
            </button>
          )}
        </div>
      </div>

      <div
        ref={stageRef}
        className="semfig__stage"
        data-semantic-stage={blockId}
        style={style}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
      >
        <img
          className="nimage__img semfig__img"
          src={imageUrl}
          width={width}
          height={height}
          alt={alt}
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          draggable={false}
          onError={onImageError}
        />

        {observations.map((obs) => {
          if (!obs.rect) return null;
          const active = selectedSet.has(obs.obsId);
          return (
            <div
              key={obs.obsId}
              className={`semfig__region${active ? ' is-selected' : ''}`}
              data-obs-id={obs.obsId}
              data-obs-key={obs.key}
              data-obs-label={obs.label}
              data-obs-selected={active ? '1' : '0'}
              style={{
                left: `${obs.rect.x * 100}%`,
                top: `${obs.rect.y * 100}%`,
                width: `${obs.rect.w * 100}%`,
                height: `${obs.rect.h * 100}%`,
              }}
            >
              {active && (
                <span className="semfig__tag">
                  {obs.label} · …{obs.obsId.slice(-4)}
                </span>
              )}
            </div>
          );
        })}

        {strokePath && (
          <svg className="semfig__svg" aria-hidden="true">
            <path
              d={strokePath}
              fill="rgba(16, 185, 129, 0.14)"
              stroke="#10b981"
              strokeWidth="2.4"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        )}
      </div>

      <div className="semfig__bar" data-semantic-bar={blockId}>
        <span className="semfig__status" data-semantic-status={blockId}>
          {selectedItems.length === 0
            ? (fr ? 'Aucune zone sélectionnée' : 'No observations selected')
            : (
              <>
                <strong>{selectedItems.map((i) => i.label).join(' + ')}</strong>
                {' · '}
                <code>{selectedItems.map((i) => i.obsId).join(', ')}</code>
              </>
            )}
        </span>
        {selectedItems.length > 0 && (
          <div className="semfig__actions">
            <button
              type="button"
              className="btn btn--ghost btn--sm"
              data-semantic-clear={blockId}
              onClick={() => emitSelection([], 'click', 0)}
            >
              <X size={12} aria-hidden="true" />
              {fr ? 'Effacer' : 'Clear'}
            </button>
            <button
              type="button"
              className="btn btn--primary btn--sm"
              data-semantic-compare={blockId}
              disabled={selectedItems.length < 2}
              onClick={() =>
                onCompare({
                  obsIds: selectedItems.map((i) => i.obsId),
                  items: selectedItems,
                  dataVersion,
                  series: selectedItems.find((i) => i.series)?.series ?? null,
                  figureId: blockId,
                  blockId,
                  source: 'lasso',
                })
              }
            >
              <Sparkles size={12} aria-hidden="true" />
              {fr ? 'Comparer le contraste' : 'Compare selected'}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
