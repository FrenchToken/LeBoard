import { Component, type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { Eye, EyeOff, Maximize2, Minus, RotateCcw, Sparkles, X } from "lucide-react";
import type {
  LivingPaperCurve,
  LivingPaperDetection,
  LivingPaperPolaroid,
  LivingPaperPRCurve,
  LivingPaperSketch,
  LivingPaperTable,
} from "../../shared/leclicky";
import { api } from "../api";
import {
  closeLivingPaper,
  highlightTextOnPage,
  getLivingPaperSnapshot,
  subscribeLivingPaper,
  type ClickyLivingPaperState,
} from "../lib/leclickyBridge";
import "../styles/clicky-living-paper.css";

/* ── Geometry & math helpers ── */

function computeIoU(
  a: [number, number, number, number],
  b: [number, number, number, number],
): number {
  const ax1 = a[0], ay1 = a[1], ax2 = a[0] + a[2], ay2 = a[1] + a[3];
  const bx1 = b[0], by1 = b[1], bx2 = b[0] + b[2], by2 = b[1] + b[3];
  const ix = Math.max(0, Math.min(ax2, bx2) - Math.max(ax1, bx1));
  const iy = Math.max(0, Math.min(ay2, by2) - Math.max(ay1, by1));
  const inter = ix * iy;
  const union = a[2] * a[3] + b[2] * b[3] - inter;
  return union > 0 ? inter / union : 0;
}

function computeMap5095FromIoU(iou: number): number {
  const thresholds = [0.5, 0.55, 0.6, 0.65, 0.7, 0.75, 0.8, 0.85, 0.9, 0.95];
  const passed = thresholds.filter((t) => iou >= t).length;
  return passed / thresholds.length;
}

function computePRStaircase(detections: LivingPaperDetection[], totalPositives: number, threshold: number) {
  const totalPos = Math.max(1, totalPositives);
  const kept = [...detections]
    .filter((d) => d.score >= threshold)
    .sort((a, b) => b.score - a.score);

  let tp = 0;
  let fp = 0;
  const raw: Array<{ r: number; p: number }> = [];
  for (const d of kept) {
    if (d.correct) tp += 1;
    else fp += 1;
    raw.push({ r: Math.min(1, tp / totalPos), p: tp / Math.max(1, tp + fp) });
  }

  // Right-to-left monotonic precision envelope (standard VOC/COCO AP definition)
  const env: Array<{ r: number; p: number }> = raw.map((pt) => ({ ...pt }));
  for (let i = env.length - 2; i >= 0; i--) {
    env[i]!.p = Math.max(env[i]!.p, env[i + 1]!.p);
  }

  const steps: Array<{ r: number; p: number }> = [];
  let prevR = 0;
  let ap = 0;
  for (const pt of env) {
    if (pt.r > prevR) {
      steps.push({ r: prevR, p: pt.p });
      steps.push({ r: pt.r, p: pt.p });
      ap += (pt.r - prevR) * pt.p;
      prevR = pt.r;
    } else if (steps.length === 0) {
      steps.push({ r: 0, p: pt.p });
    }
  }

  const finalPrecision = kept.length > 0 ? tp / kept.length : 0;
  const finalRecall = Math.min(1, tp / totalPos);
  return { steps, ap, finalPrecision, finalRecall, keptCount: kept.length };
}

function computeRowAp(marks: Array<"ok" | "bad">): number {
  const totalPos = marks.filter((m) => m === "ok").length;
  if (totalPos === 0) return 0;
  let tp = 0;
  let sumPrec = 0;
  for (let i = 0; i < marks.length; i++) {
    if (marks[i] === "ok") {
      tp += 1;
      sumPrec += tp / (i + 1);
    }
  }
  return Math.round((sumPrec / totalPos) * 100);
}

/* ── Sub-component 1: Polaroid Card (real photo + optional interactive IoU bounding box) ── */

function PolaroidCard({
  polaroid,
  wide,
}: {
  polaroid: LivingPaperPolaroid;
  wide?: boolean;
}) {
  const [imgUrl, setImgUrl] = useState<string | null>(polaroid.imageUrl || null);
  const [imgFailed, setImgFailed] = useState(false);
  const [imgLoaded, setImgLoaded] = useState(false);

  const gtBox: [number, number, number, number] = polaroid.gtBox ?? [30, 26, 36, 38];
  const initialPred: [number, number, number, number] = polaroid.predBox ?? [
    Math.min(62, gtBox[0] + 9),
    Math.min(58, gtBox[1] + 7),
    gtBox[2],
    gtBox[3],
  ];
  const [predBox, setPredBox] = useState<[number, number, number, number]>(initialPred);
  const wrapRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{ dx: number; dy: number } | null>(null);

  useEffect(() => {
    setPredBox(initialPred);
  }, [polaroid.title, polaroid.query]);

  useEffect(() => {
    if (polaroid.imageUrl) {
      setImgUrl(polaroid.imageUrl);
      setImgFailed(false);
      return;
    }
    if (!polaroid.query) return;
    let alive = true;
    const ctrl = new AbortController();
    api
      .leclickyPhotoSearch(polaroid.query, ctrl.signal)
      .then((res) => {
        if (alive && res.ok && res.imageUrl) {
          setImgUrl(res.imageUrl);
          setImgFailed(false);
        }
      })
      .catch(() => {
        // Silent fallback
      });
    return () => {
      alive = false;
      ctrl.abort();
    };
  }, [polaroid.imageUrl, polaroid.query]);

  const isInteractive = polaroid.interactive === "bbox_iou";
  const iou = isInteractive ? computeIoU(gtBox, predBox) : 0;
  const pass50 = iou >= 0.5;
  const pass75 = iou >= 0.75;
  const map5095 = Math.round(computeMap5095FromIoU(iou) * 100);

  const onPredPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isInteractive || !wrapRef.current) return;
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    const rect = wrapRef.current.getBoundingClientRect();
    const clickX = ((e.clientX - rect.left) / rect.width) * 100;
    const clickY = ((e.clientY - rect.top) / rect.height) * 100;
    dragRef.current = { dx: clickX - predBox[0], dy: clickY - predBox[1] };
  };

  const onPredPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragRef.current || !wrapRef.current) return;
    const rect = wrapRef.current.getBoundingClientRect();
    const x = ((e.clientX - rect.left) / rect.width) * 100 - dragRef.current.dx;
    const y = ((e.clientY - rect.top) / rect.height) * 100 - dragRef.current.dy;
    const clampedX = Math.max(2, Math.min(98 - predBox[2], x));
    const clampedY = Math.max(2, Math.min(98 - predBox[3], y));
    setPredBox([clampedX, clampedY, predBox[2], predBox[3]]);
  };

  const onPredPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragRef.current) return;
    dragRef.current = null;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // Ignore
    }
  };

  // NEVER show broken empty grey placeholder Polaroids — hide cleanly unless a real photo resolved!
  if (!imgUrl || imgFailed) return null;

  const tilt = typeof polaroid.tilt === "number" ? polaroid.tilt : -1.8;

  return (
    <div
      className={`clicky-lp__polaroid${wide || isInteractive ? " clicky-lp__polaroid--wide" : ""}`}
      style={{ transform: `rotate(${tilt}deg)`, opacity: imgLoaded ? 1 : 0 }}
    >
      <div className="clicky-lp__tape" aria-hidden="true" />
      <div ref={wrapRef} className="clicky-lp__photo-wrap">
        <img
          className="clicky-lp__photo"
          src={imgUrl}
          alt={polaroid.title}
          onLoad={() => setImgLoaded(true)}
          onError={() => setImgFailed(true)}
        />

        {isInteractive && (
          <>
            <div
              className="clicky-lp__bbox-gt"
              style={{
                left: `${gtBox[0]}%`,
                top: `${gtBox[1]}%`,
                width: `${gtBox[2]}%`,
                height: `${gtBox[3]}%`,
              }}
            >
              <span className="clicky-lp__bbox-gt-tag">Vérité terrain</span>
            </div>
            <div
              className={`clicky-lp__bbox-pred${!pass50 ? " clicky-lp__bbox-pred--bad" : ""}`}
              style={{
                left: `${predBox[0]}%`,
                top: `${predBox[1]}%`,
                width: `${predBox[2]}%`,
                height: `${predBox[3]}%`,
              }}
              onPointerDown={onPredPointerDown}
              onPointerMove={onPredPointerMove}
              onPointerUp={onPredPointerUp}
              title="Glisse la boîte prédite pour tester l’IoU"
            >
              <span className="clicky-lp__bbox-pred-tag">
                {polaroid.className || "cible"} · glisser
              </span>
            </div>
          </>
        )}
      </div>

      <div className="clicky-lp__polaroid-cap">
        <div className="clicky-lp__polaroid-title">{polaroid.title}</div>
        {polaroid.subtitle && <div className="clicky-lp__polaroid-sub">{polaroid.subtitle}</div>}
      </div>

      {isInteractive && (
        <>
          <div className="clicky-lp__iou-strip">
            <span className="clicky-lp__iou-pill">IoU {(iou * 100).toFixed(0)} %</span>
            <span className={`clicky-lp__iou-pill ${pass50 ? "clicky-lp__iou-pill--ok" : "clicky-lp__iou-pill--bad"}`}>
              mAP@50 {pass50 ? "✓" : "✗"}
            </span>
            <span className={`clicky-lp__iou-pill ${pass75 ? "clicky-lp__iou-pill--ok" : "clicky-lp__iou-pill--bad"}`}>
              mAP@75 {pass75 ? "✓" : "✗"}
            </span>
            <span className="clicky-lp__iou-pill">mAP@50-95 : {map5095} %</span>
          </div>
          <div className="clicky-lp__iou-presets">
            <button
              type="button"
              className="clicky-lp__mini-btn"
              onClick={() => setPredBox([gtBox[0], gtBox[1], gtBox[2], gtBox[3]])}
            >
              Boîte parfaite
            </button>
            <button
              type="button"
              className="clicky-lp__mini-btn"
              onClick={() =>
                setPredBox([
                  Math.min(96 - gtBox[2], gtBox[0] + gtBox[2] * 0.28),
                  Math.min(96 - gtBox[3], gtBox[1] + gtBox[3] * 0.14),
                  gtBox[2],
                  gtBox[3],
                ])
              }
            >
              Décalée 3 px
            </button>
            <button
              type="button"
              className="clicky-lp__mini-btn"
              onClick={() =>
                setPredBox([
                  Math.min(96 - gtBox[2], gtBox[0] + gtBox[2] * 0.56),
                  Math.min(96 - gtBox[3], gtBox[1] + gtBox[3] * 0.25),
                  gtBox[2],
                  gtBox[3],
                ])
              }
            >
              Ratée
            </button>
          </div>
        </>
      )}
    </div>
  );
}

/* ── Sub-component 2: Interactive Hand-Drawn Precision–Recall Staircase ── */

function PRCurveView({ prCurve, animKey }: { prCurve: LivingPaperPRCurve; animKey: number }) {
  const [detections, setDetections] = useState<LivingPaperDetection[]>(prCurve.detections);
  const [threshold, setThreshold] = useState<number>(prCurve.threshold ?? 0.2);

  useEffect(() => {
    setDetections(prCurve.detections);
    setThreshold(prCurve.threshold ?? 0.2);
  }, [prCurve]);

  const totalPos = useMemo(
    () =>
      prCurve.totalPositives ??
      Math.max(1, detections.filter((d) => d.correct).length),
    [prCurve.totalPositives, detections],
  );

  const { steps, ap, finalPrecision, finalRecall } = useMemo(
    () => computePRStaircase(detections, totalPos, threshold),
    [detections, totalPos, threshold],
  );

  const ox = 72;
  const oy = 192;
  const w = 310;
  const h = 150;

  const toX = (r: number) => ox + r * w;
  const toY = (p: number) => oy - p * h;

  const lineD = steps.length
    ? steps
        .map((pt, i) => `${i === 0 ? "M" : "L"} ${toX(pt.r).toFixed(1)} ${toY(pt.p).toFixed(1)}`)
        .join(" ")
    : `M ${ox} ${oy} L ${ox} ${oy}`;

  const areaD =
    steps.length >= 2
      ? `${lineD} L ${toX(steps[steps.length - 1]!.r).toFixed(1)} ${oy} L ${ox} ${oy} Z`
      : "";

  const toggleDetection = (index: number) => {
    setDetections((cur) =>
      cur.map((d, i) => (i === index ? { ...d, correct: !d.correct } : d)),
    );
  };

  return (
    <div>
      <svg
        key={animKey}
        className="clicky-lp__chart"
        viewBox="0 0 440 232"
        role="img"
        aria-label="Courbe Précision-Rappel interactive"
      >
        {/* Hand-drawn Y axis + arrow */}
        <path
          d={`M ${ox} ${oy + 10} Q ${ox - 1} ${oy - h / 2} ${ox} ${oy - h - 18}`}
          fill="none"
          stroke="var(--lp-ink)"
          strokeWidth="2"
          strokeLinecap="round"
          className="clicky-lp__stroke-anim"
        />
        <path
          d={`M ${ox - 6} ${oy - h - 9} L ${ox} ${oy - h - 20} L ${ox + 6} ${oy - h - 9}`}
          fill="none"
          stroke="var(--lp-ink)"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <text
          x={ox - 4}
          y={16}
          fontSize="16"
          fontFamily="var(--lp-font-hand)"
          fill="var(--lp-ink)"
        >
          {prCurve.yLabel || "Précision"}
        </text>

        {/* Hand-drawn X axis + arrow */}
        <path
          d={`M ${ox - 12} ${oy} Q ${ox + w / 2} ${oy + 1} ${ox + w + 24} ${oy}`}
          fill="none"
          stroke="var(--lp-ink)"
          strokeWidth="2"
          strokeLinecap="round"
          className="clicky-lp__stroke-anim"
        />
        <path
          d={`M ${ox + w + 14} ${oy - 6} L ${ox + w + 26} ${oy} L ${ox + w + 14} ${oy + 6}`}
          fill="none"
          stroke="var(--lp-ink)"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <text
          x={ox + w + 26}
          y={oy + 28}
          textAnchor="end"
          fontSize="16"
          fontFamily="var(--lp-font-hand)"
          fill="var(--lp-ink)"
        >
          {prCurve.xLabel || "Rappel"}
        </text>

        {areaD && (
          <path d={areaD} fill="var(--lp-blue-fill)" className="clicky-lp__area-anim" />
        )}

        <path
          d={lineD}
          fill="none"
          stroke="var(--lp-blue)"
          strokeWidth="4.2"
          strokeLinecap="round"
          strokeLinejoin="round"
          className="clicky-lp__stroke-anim clicky-lp__stroke-anim--slow"
        />

        <text
          x={ox + Math.max(58, (steps.length ? steps[steps.length - 1]!.r * w * 0.52 : 90))}
          y={oy - 22}
          textAnchor="middle"
          fontSize="17"
          fontWeight="700"
          fontFamily="var(--lp-font-hand)"
          fill="var(--lp-ink)"
        >
          {(prCurve.areaLabel || "AP")} = {Math.round(ap * 100)} %
        </text>
      </svg>

      <div className="clicky-lp__controls">
        <label className="clicky-lp__slider-row">
          <span>Seuil confiance</span>
          <input
            type="range"
            min={0}
            max={0.95}
            step={0.05}
            value={threshold}
            onChange={(e) => setThreshold(Number(e.target.value))}
          />
          <strong>{Math.round(threshold * 100)} %</strong>
          <span style={{ color: "var(--lp-muted)" }}>
            P {Math.round(finalPrecision * 100)}% · R {Math.round(finalRecall * 100)}%
          </span>
        </label>

        <div className="clicky-lp__det-chips" title="Clique sur une détection pour l’inverser ✓ / ✗">
          {detections.map((d, i) => {
            const filtered = d.score < threshold;
            return (
              <button
                key={`${d.label}-${i}`}
                type="button"
                className={`clicky-lp__det-chip ${
                  d.correct ? "clicky-lp__det-chip--ok" : "clicky-lp__det-chip--bad"
                }${filtered ? " clicky-lp__det-chip--filtered" : ""}`}
                onClick={() => toggleDetection(i)}
              >
                <span>{d.correct ? "✓" : "✗"}</span>
                <span>{d.label}</span>
                <span>{Math.round(d.score * 100)}%</span>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}

/* ── Sub-component 3: General Interactive Hand-Drawn Curve ── */

function CurveView({ curve, animKey }: { curve: LivingPaperCurve; animKey: number }) {
  const slider = curve.slider;
  const [val, setVal] = useState<number>(slider?.value ?? 0.5);

  useEffect(() => {
    if (slider) setVal(slider.value);
  }, [curve]);

  const ox = 66;
  const oy = 186;
  const w = 320;
  const h = 144;

  const normT = slider
    ? Math.max(0.05, Math.min(1, (val - slider.min) / Math.max(1e-6, slider.max - slider.min)))
    : 1;

  const pts = curve.points.length ? curve.points : [[0, 0.85], [0.5, 0.7], [1, 0.25]];
  const displayed = pts.map(([x, y]) => {
    if (slider?.mode === "scale") {
      return [x, Math.max(0.04, Math.min(1, y * (0.45 + normT * 0.75)))] as [number, number];
    }
    return [x, y] as [number, number];
  });

  const toX = (x: number) => ox + x * w;
  const toY = (y: number) => oy - y * h;

  const pathD = displayed
    .map(([x, y], i) => {
      if (i === 0) return `M ${toX(x).toFixed(1)} ${toY(y).toFixed(1)}`;
      if (curve.stepped) {
        const prevY = displayed[i - 1]![1];
        return `L ${toX(x).toFixed(1)} ${toY(prevY).toFixed(1)} L ${toX(x).toFixed(1)} ${toY(y).toFixed(1)}`;
      }
      return `L ${toX(x).toFixed(1)} ${toY(y).toFixed(1)}`;
    })
    .join(" ");

  const last = displayed[displayed.length - 1]!;
  const areaD = `${pathD} L ${toX(last[0]).toFixed(1)} ${oy} L ${toX(displayed[0]![0]).toFixed(1)} ${oy} Z`;
  const markerX = ox + normT * w;

  return (
    <div>
      <svg key={animKey} className="clicky-lp__chart" viewBox="0 0 440 226" role="img" aria-label={curve.yLabel}>
        <path
          d={`M ${ox} ${oy + 10} L ${ox} ${oy - h - 18}`}
          fill="none"
          stroke="var(--lp-ink)"
          strokeWidth="2"
          strokeLinecap="round"
        />
        <path
          d={`M ${ox - 6} ${oy - h - 9} L ${ox} ${oy - h - 19} L ${ox + 6} ${oy - h - 9}`}
          fill="none"
          stroke="var(--lp-ink)"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <text x={ox - 4} y={16} fontSize="15.5" fontFamily="var(--lp-font-hand)" fill="var(--lp-ink)">
          {curve.yLabel}
        </text>

        <path
          d={`M ${ox - 10} ${oy} L ${ox + w + 22} ${oy}`}
          fill="none"
          stroke="var(--lp-ink)"
          strokeWidth="2"
          strokeLinecap="round"
        />
        <path
          d={`M ${ox + w + 12} ${oy - 6} L ${ox + w + 24} ${oy} L ${ox + w + 12} ${oy + 6}`}
          fill="none"
          stroke="var(--lp-ink)"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <text
          x={ox + w + 24}
          y={oy + 26}
          textAnchor="end"
          fontSize="15.5"
          fontFamily="var(--lp-font-hand)"
          fill="var(--lp-ink)"
        >
          {curve.xLabel}
        </text>

        <path d={areaD} fill="var(--lp-blue-fill)" className="clicky-lp__area-anim" />
        <path
          d={pathD}
          fill="none"
          stroke="var(--lp-blue)"
          strokeWidth="4"
          strokeLinecap="round"
          strokeLinejoin="round"
          className="clicky-lp__stroke-anim clicky-lp__stroke-anim--slow"
        />

        {slider && slider.mode !== "scale" && (
          <line
            x1={markerX}
            y1={oy - h}
            x2={markerX}
            y2={oy}
            stroke="var(--lp-coral)"
            strokeWidth="2.2"
            strokeDasharray="5 4"
          />
        )}

        {curve.areaLabel && (
          <text
            x={ox + w * 0.45}
            y={oy - 22}
            textAnchor="middle"
            fontSize="16"
            fontWeight="700"
            fontFamily="var(--lp-font-hand)"
            fill="var(--lp-ink)"
          >
            {curve.areaLabel}
          </text>
        )}
      </svg>

      {slider && (
        <div className="clicky-lp__controls">
          <label className="clicky-lp__slider-row">
            <span>{slider.label}</span>
            <input
              type="range"
              min={slider.min}
              max={slider.max}
              step={slider.step ?? 1}
              value={val}
              onChange={(e) => setVal(Number(e.target.value))}
            />
            <strong>
              {val} {slider.unit || ""}
            </strong>
          </label>
        </div>
      )}
    </div>
  );
}

/* ── Sub-component 4: Interactive Comparison / Ranking Table on Grid Paper ── */

function MarkGlyph({ kind }: { kind: "ok" | "bad" }) {
  if (kind === "ok") {
    return (
      <svg width="20" height="20" viewBox="0 0 22 22" aria-label="Correct">
        <path
          d="M 4 12 L 9 17 L 18 5"
          fill="none"
          stroke="var(--lp-green)"
          strokeWidth="2.8"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    );
  }
  return (
    <svg width="18" height="18" viewBox="0 0 20 20" aria-label="Incorrect">
      <path
        d="M 5 5 L 15 15 M 15 5 L 5 15"
        fill="none"
        stroke="var(--lp-coral)"
        strokeWidth="2.6"
        strokeLinecap="round"
      />
    </svg>
  );
}

function LiveTableView({ table, animKey }: { table: LivingPaperTable; animKey: number }) {
  const safeRows = Array.isArray(table?.rows) ? table.rows : [];
  const safeHeaders = Array.isArray(table?.headers) ? table.headers : [];
  const [rows, setRows] = useState(safeRows);

  useEffect(() => {
    setRows(Array.isArray(table?.rows) ? table.rows : []);
  }, [table]);

  const toggleCell = (rIdx: number, cIdx: number) => {
    setRows((cur) =>
      cur.map((row, i) => {
        if (i !== rIdx) return row;
        const nextCells = (Array.isArray(row.cells) ? row.cells : []).map((cell, j) => {
          if (j !== cIdx || typeof cell === "string") return cell;
          return { mark: cell.mark === "ok" ? ("bad" as const) : ("ok" as const) };
        });
        let nextMetric = row.metric;
        if (table.interactiveAp) {
          const marks = nextCells
            .filter((c): c is { mark: "ok" | "bad" } => typeof c !== "string")
            .map((c) => c.mark);
          if (marks.length > 0) {
            nextMetric = `${computeRowAp(marks)} %`;
          }
        }
        return { ...row, cells: nextCells, metric: nextMetric };
      }),
    );
  };

  const liveAvgFooter = useMemo(() => {
    if (!table.interactiveAp) return table.footer;
    const vals = rows
      .map((r) => {
        const marks = (Array.isArray(r.cells) ? r.cells : [])
          .filter((c): c is { mark: "ok" | "bad" } => typeof c !== "string")
          .map((c) => c.mark);
        return marks.length ? computeRowAp(marks) : null;
      })
      .filter((v): v is number => v !== null);
    if (vals.length === 0) return table.footer;
    const avg = Math.round(vals.reduce((a, b) => a + b, 0) / vals.length);
    return `mAP moyenne : (${vals.map((v) => `${v} %`).join(" + ")}) ÷ ${vals.length} = ${avg} %`;
  }, [rows, table.interactiveAp, table.footer]);

  return (
    <div>
      <table className="clicky-lp__table">
        <thead>
          <tr>
            {safeHeaders.map((h, i) => (
              <th key={`${h}-${i}`}>{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, rIdx) => (
            <tr key={`${animKey}-${row.label}-${rIdx}`} className={`clicky-lp__table-row--ink${row.highlight ? " clicky-lp__table-row--hl" : ""}`} style={{ animationDelay: `${(0.32 + rIdx * 0.22).toFixed(2)}s` }}>
              <td>{row.label}</td>
              {(Array.isArray(row.cells) ? row.cells : []).map((cell, cIdx) => (
                <td key={cIdx}>
                  {typeof cell === "string" ? (
                    cell
                  ) : (
                    <button
                      type="button"
                      className="clicky-lp__mark-btn"
                      onClick={() => toggleCell(rIdx, cIdx)}
                      title="Clique pour inverser ✓ / ✗ et voir le score recalculer"
                    >
                      <MarkGlyph kind={cell.mark} />
                    </button>
                  )}
                </td>
              ))}
              {row.metric !== undefined && <td className="clicky-lp__table-metric">{row.metric}</td>}
            </tr>
          ))}
        </tbody>
      </table>
      {liveAvgFooter && <p className="clicky-lp__table-footer">{liveAvgFooter}</p>}
    </div>
  );
}

/* ── Sub-component 5: Animated Hand-Drawn Concept Sketch (progressive stroke-by-stroke, zero text overlap) ── */

function wrapSvgLines(raw: string, maxChars: number, maxLines = 2): string[] {
  const clean = (raw || "").replace(/\s+/g, " ").trim();
  if (!clean) return [];
  const words = clean.split(" ");
  const lines: string[] = [];
  let cur = "";
  for (const w of words) {
    const cand = cur ? `${cur} ${w}` : w;
    if (cand.length <= maxChars) {
      cur = cand;
    } else {
      if (cur) lines.push(cur);
      if (lines.length >= maxLines) {
        const last = lines[maxLines - 1]!;
        lines[maxLines - 1] = last.length > maxChars - 1 ? `${last.slice(0, maxChars - 1)}…` : `${last}…`;
        return lines;
      }
      cur = w.length > maxChars ? `${w.slice(0, maxChars - 1)}…` : w;
    }
  }
  if (cur && lines.length < maxLines) lines.push(cur);
  return lines;
}

function handRectPath(x: number, y: number, w: number, h: number, seed: number): string {
  const j = (k: number) => Math.sin(seed * 12.7 + k * 4.3) * 1.15;
  const r = 10;
  return [
    `M ${(x + r + j(1)).toFixed(1)} ${(y + j(2)).toFixed(1)}`,
    `Q ${(x + w * 0.5).toFixed(1)} ${(y - 1.1 + j(3)).toFixed(1)} ${(x + w - r + j(4)).toFixed(1)} ${(y + j(5)).toFixed(1)}`,
    `Q ${(x + w + 0.8).toFixed(1)} ${(y + 0.6).toFixed(1)} ${(x + w + j(6)).toFixed(1)} ${(y + r).toFixed(1)}`,
    `Q ${(x + w + 1.0 + j(7)).toFixed(1)} ${(y + h * 0.5).toFixed(1)} ${(x + w + j(8)).toFixed(1)} ${(y + h - r).toFixed(1)}`,
    `Q ${(x + w - 0.5).toFixed(1)} ${(y + h + 0.8).toFixed(1)} ${(x + w - r).toFixed(1)} ${(y + h + j(9)).toFixed(1)}`,
    `Q ${(x + w * 0.5).toFixed(1)} ${(y + h + 1.2 + j(10)).toFixed(1)} ${(x + r).toFixed(1)} ${(y + h + j(11)).toFixed(1)}`,
    `Q ${(x - 0.6).toFixed(1)} ${(y + h - 0.4).toFixed(1)} ${(x + j(12)).toFixed(1)} ${(y + h - r).toFixed(1)}`,
    `Q ${(x - 1.0 + j(13)).toFixed(1)} ${(y + h * 0.5).toFixed(1)} ${(x + j(14)).toFixed(1)} ${(y + r).toFixed(1)}`,
    `Q ${(x + 0.4).toFixed(1)} ${(y - 0.4).toFixed(1)} ${(x + r + j(1)).toFixed(1)} ${(y + j(2)).toFixed(1)}`,
  ].join(" ");
}

function renderFormulaTokens(text: string): ReactNode[] {
  const parts: ReactNode[] = [];
  const regex = /([A-Za-zα-ωΑ-Ω])_([A-Za-z0-9@\-]+)/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let k = 0;
  while ((m = regex.exec(text)) !== null) {
    if (m.index > last) parts.push(text.slice(last, m.index));
    parts.push(
      <span key={`sub-${k++}`} className="clicky-lp__math-term">
        {m[1]}
        <sub>{m[2]}</sub>
      </span>,
    );
    last = m.index + m[0].length;
  }
  if (last < text.length) parts.push(text.slice(last));
  return parts;
}

function renderRichFormula(line: string): ReactNode {
  const sepIdx = line.indexOf(":");
  if (sepIdx > 0 && sepIdx < 34) {
    const head = line.slice(0, sepIdx).trim();
    const rest = line.slice(sepIdx + 1).trim();
    return (
      <>
        <strong className="clicky-lp__formula-lead">{renderFormulaTokens(head)}</strong>
        <span className="clicky-lp__formula-sep"> : </span>
        <span>{renderFormulaTokens(rest)}</span>
      </>
    );
  }
  return renderFormulaTokens(line);
}

function SketchView({ sketch, animKey }: { sketch: LivingPaperSketch; animKey: number }) {
  const [activeNodeId, setActiveNodeId] = useState<string | null>(null);
  const nodes = (Array.isArray(sketch?.nodes) ? sketch.nodes : []).slice(0, 5);
  const count = Math.max(1, nodes.length);
  const isTwoByTwo = count === 4;
  const isFive = count === 5;
  const vbW = 540;
  const vbH = isTwoByTwo || isFive ? 232 : 134;

  const pos = new Map<string, { x: number; y: number; w: number; h: number; idx: number }>();
  if (isTwoByTwo) {
    const boxW = 222;
    const boxH = 76;
    const gapX = 52;
    const gapY = 46;
    const startX = (vbW - (boxW * 2 + gapX)) / 2;
    const coords: Array<[number, number]> = [
      [startX, 16],
      [startX + boxW + gapX, 16],
      [startX, 16 + boxH + gapY],
      [startX + boxW + gapX, 16 + boxH + gapY],
    ];
    nodes.forEach((n, i) => {
      const [x, y] = coords[i]!;
      pos.set(n.id, { x, y, w: boxW, h: boxH, idx: i });
    });
  } else if (isFive) {
    const boxW = 156;
    const boxH = 74;
    const gapX = 20;
    const gapY = 48;
    const topStart = (vbW - (boxW * 3 + gapX * 2)) / 2;
    const botStart = (vbW - (boxW * 2 + 44)) / 2;
    const coords: Array<[number, number]> = [
      [topStart, 16],
      [topStart + boxW + gapX, 16],
      [topStart + (boxW + gapX) * 2, 16],
      [botStart, 16 + boxH + gapY],
      [botStart + boxW + 44, 16 + boxH + gapY],
    ];
    nodes.forEach((n, i) => {
      const [x, y] = coords[i]!;
      pos.set(n.id, { x, y, w: boxW, h: boxH, idx: i });
    });
  } else {
    const boxW = count === 1 ? 260 : count === 2 ? 210 : 154;
    const boxH = 78;
    const gap = count === 1 ? 0 : count === 2 ? 60 : 24;
    const totalW = count * boxW + (count - 1) * gap;
    const startX = (vbW - totalW) / 2;
    nodes.forEach((n, i) => {
      pos.set(n.id, { x: startX + i * (boxW + gap), y: 26, w: boxW, h: boxH, idx: i });
    });
  }

  const toneStroke = (tone?: string) => {
    switch (tone) {
      case "blue": return "var(--lp-blue)";
      case "green": return "var(--lp-green)";
      case "amber": return "var(--lp-amber)";
      case "coral": return "var(--lp-coral)";
      default: return "var(--lp-ink)";
    }
  };

  const maxTitleChars = isTwoByTwo ? 22 : count >= 3 ? 16 : 22;
  const maxSubChars = isTwoByTwo ? 28 : count >= 3 ? 20 : 28;

  const onNodeClick = (node: { id: string; label: string; sub?: string }) => {
    setActiveNodeId((cur) => (cur === node.id ? null : node.id));
    const cleanQuote = node.label.replace(/^\d+\s*[·.:\-]\s*/, "").trim();
    if (cleanQuote.length >= 2) {
      void highlightTextOnPage(cleanQuote, { style: "underline", color: "green", keepPrevious: false });
    }
  };

  return (
    <svg key={animKey} className="clicky-lp__chart" viewBox={`0 0 ${vbW} ${vbH}`} role="img" aria-label="Schéma dessiné étape par étape">
      <defs>
        {nodes.map((n) => {
          const p = pos.get(n.id)!;
          return (
            <clipPath key={`clip-${n.id}`} id={`lp-clip-${animKey}-${p.idx}`}>
              <rect x={p.x + 6} y={p.y + 4} width={p.w - 12} height={p.h - 8} rx="6" />
            </clipPath>
          );
        })}
      </defs>

      {/* Nodes drawn stroke-by-stroke sequentially — clickable to highlight matching concept on page */}
      {nodes.map((n) => {
        const p = pos.get(n.id)!;
        const stroke = toneStroke(n.tone);
        const strokeDelay = 0.24 + p.idx * 0.48;
        const textDelay = strokeDelay + 0.22;
        const titleLines = wrapSvgLines(n.label, maxTitleChars, 1);
        const subLines = n.sub ? wrapSvgLines(n.sub, maxSubChars, 2) : [];
        const isSelected = activeNodeId === n.id;

        return (
          <g
            key={n.id}
            className={`clicky-lp__sketch-node${isSelected ? " is-selected" : ""}`}
            onClick={() => onNodeClick(n)}
            role="button"
            tabIndex={0}
            onKeyDown={(ev) => {
              if (ev.key === "Enter" || ev.key === " ") {
                ev.preventDefault();
                onNodeClick(n);
              }
            }}
          >
            <title>Cliquer pour montrer « {n.label} » dans la page</title>
            <rect
              x={p.x}
              y={p.y}
              width={p.w}
              height={p.h}
              rx="10"
              fill={isSelected ? "var(--lp-blue-fill)" : "var(--lp-node-bg)"}
              className="clicky-lp__sketch-fade"
              style={{ animationDelay: `${strokeDelay.toFixed(2)}s` }}
            />
            <path
              d={handRectPath(p.x, p.y, p.w, p.h, p.idx + 1)}
              pathLength={100}
              fill="none"
              stroke={stroke}
              strokeWidth={isSelected ? "3" : "2.3"}
              strokeLinecap="round"
              strokeLinejoin="round"
              className="clicky-lp__sketch-stroke"
              style={{ animationDelay: `${strokeDelay.toFixed(2)}s` }}
            />
            <g
              clipPath={`url(#lp-clip-${animKey}-${p.idx})`}
              className="clicky-lp__sketch-fade"
              style={{ animationDelay: `${textDelay.toFixed(2)}s` }}
            >
              <text
                x={p.x + p.w / 2}
                y={p.y + (subLines.length === 0 ? p.h / 2 + 5 : subLines.length === 1 ? 29 : 23)}
                textAnchor="middle"
                fontSize="14.5"
                fontWeight="700"
                fontFamily="var(--lp-font-hand)"
                fill="var(--lp-ink)"
              >
                {titleLines[0] ?? ""}
              </text>
              {subLines.map((line, li) => (
                <text
                  key={li}
                  x={p.x + p.w / 2}
                  y={p.y + (subLines.length === 1 ? 50 : 44 + li * 16)}
                  textAnchor="middle"
                  fontSize="12"
                  fontFamily="var(--lp-font-hand)"
                  fill="var(--lp-muted)"
                >
                  {line}
                </text>
              ))}
            </g>
          </g>
        );
      })}

      {/* Arrows trace smoothly from box to box with a live glowing ink-pen tip */}
      {(Array.isArray(sketch?.edges) ? sketch.edges : []).map((e, i) => {
        const a = pos.get(e.from);
        const b = pos.get(e.to);
        if (!a || !b) return null;
        const edgeDelay = 0.52 + Math.min(a.idx, b.idx) * 0.48;
        const sameRow = Math.abs(a.y - b.y) < 12;
        const isConnected = activeNodeId === e.from || activeNodeId === e.to;

        let pathD = "";
        let headD = "";
        let labelX = 0;
        let labelY = 0;

        if (sameRow && b.x > a.x) {
          const x1 = a.x + a.w + 4;
          const x2 = b.x - 6;
          const y = a.y + a.h / 2;
          const mid = (x1 + x2) / 2;
          pathD = `M ${x1} ${y} Q ${mid} ${y - 5} ${x2} ${y}`;
          headD = `M ${x2 - 7} ${y - 5} L ${x2 + 1} ${y} L ${x2 - 7} ${y + 5}`;
          labelX = mid;
          labelY = y - 10;
        } else {
          const x1 = a.x + a.w / 2;
          const y1 = a.y + a.h + 4;
          const x2 = b.x + b.w / 2;
          const y2 = b.y - 6;
          const midY = (y1 + y2) / 2;
          pathD = `M ${x1} ${y1} C ${x1} ${midY + 6}, ${x2} ${midY - 6}, ${x2} ${y2}`;
          headD = `M ${x2 - 6} ${y2 - 7} L ${x2} ${y2 + 1} L ${x2 + 6} ${y2 - 7}`;
          labelX = (x1 + x2) / 2;
          labelY = midY - 4;
        }

        const cleanLabel = e.label ? wrapSvgLines(e.label, 18, 1)[0] : "";
        return (
          <g key={`${e.from}-${e.to}-${i}`}>
            <path
              d={pathD}
              pathLength={100}
              fill="none"
              stroke={isConnected ? "var(--lp-green)" : "var(--lp-blue)"}
              strokeWidth={isConnected ? "3" : "2.4"}
              strokeLinecap="round"
              className="clicky-lp__sketch-stroke"
              style={{ animationDelay: `${edgeDelay.toFixed(2)}s` }}
            />
            <path
              d={headD}
              pathLength={100}
              fill="none"
              stroke={isConnected ? "var(--lp-green)" : "var(--lp-blue)"}
              strokeWidth={isConnected ? "3" : "2.4"}
              strokeLinecap="round"
              strokeLinejoin="round"
              className="clicky-lp__sketch-stroke"
              style={{ animationDelay: `${(edgeDelay + 0.16).toFixed(2)}s` }}
            />
            <circle r="3.4" fill="var(--lp-green)" opacity="0">
              <animateMotion
                dur="0.42s"
                begin={`${edgeDelay.toFixed(2)}s`}
                path={pathD}
                fill="remove"
              />
              <animate
                attributeName="opacity"
                values="0;1;1;0"
                keyTimes="0;0.12;0.85;1"
                dur="0.42s"
                begin={`${edgeDelay.toFixed(2)}s`}
                fill="remove"
              />
            </circle>
            {cleanLabel && (
              <text
                x={labelX}
                y={labelY}
                textAnchor="middle"
                fontSize="11.5"
                fontFamily="var(--lp-font-hand)"
                fill="var(--lp-muted)"
                className="clicky-lp__sketch-fade"
                style={{ animationDelay: `${(edgeDelay + 0.18).toFixed(2)}s` }}
              >
                {cleanLabel}
              </text>
            )}
          </g>
        );
      })}
    </svg>
  );
}

/* ── Main Floating Living Paper Stage ── */

function ClickyLivingPaperInner({ routeKey }: { routeKey?: string }) {
  const [state, setState] = useState<ClickyLivingPaperState>(() => getLivingPaperSnapshot());
  const [animKey, setAnimKey] = useState(0);
  const [offset, setOffset] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [minimized, setMinimized] = useState(false);
  const [ghost, setGhost] = useState(false);
  const [customWidth, setCustomWidth] = useState<number | null>(null);
  const [customHeight, setCustomHeight] = useState<number | null>(null);
  const dragStartRef = useRef<{ mx: number; my: number; ox: number; oy: number } | null>(null);
  const resizeStartRef = useRef<{ mx: number; my: number; w: number; h: number } | null>(null);
  const currentRouteKey =
    routeKey ?? (typeof window !== "undefined" ? window.location.pathname + window.location.search : "");
  const routeRef = useRef(currentRouteKey);

  useEffect(() => subscribeLivingPaper(() => setState(getLivingPaperSnapshot())), []);

  useEffect(() => {
    setAnimKey((k) => k + 1);
    setMinimized(false);
  }, [state.revision]);

  // Auto-minimize when user navigates / opens another page so Living Paper never blocks reading.
  useEffect(() => {
    if (currentRouteKey !== routeRef.current) {
      routeRef.current = currentRouteKey;
      if (state.open) setMinimized(true);
    }
  }, [currentRouteKey, state.open]);

  useEffect(() => {
    if (!state.open || routeKey !== undefined) return;
    const onRoute = () => {
      const next = window.location.pathname + window.location.search;
      if (next !== routeRef.current) {
        routeRef.current = next;
        setMinimized(true);
      }
    };
    window.addEventListener("popstate", onRoute);
    return () => window.removeEventListener("popstate", onRoute);
  }, [state.open, routeKey]);

  useEffect(() => {
    if (!state.open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopImmediatePropagation();
        closeLivingPaper();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [state.open]);

  if (!state.open || !state.spec) return null;

  const { spec, loading, error } = state;

  if (minimized) {
    return (
      <div
        className="clicky-lp-pill"
        data-openclicky-ui="1"
        data-clicky-living-paper="minimized"
      >
        <button
          type="button"
          className="clicky-lp-pill__open"
          onClick={() => setMinimized(false)}
          title="Rouvrir la feuille Clicky"
        >
          <Sparkles size={13} aria-hidden="true" />
          <span className="clicky-lp-pill__title">{spec.title}</span>
          <Maximize2 size={12} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="clicky-lp__icon-btn"
          title="Fermer (Échap)"
          aria-label="Fermer"
          onClick={() => closeLivingPaper()}
        >
          <X size={13} />
        </button>
      </div>
    );
  }

  const polaroids = spec.polaroids?.slice(0, 2) ?? [];

  const sketchCount = Array.isArray(spec.sketch?.nodes) ? Math.min(5, spec.sketch.nodes.length) : 0;
  const tableCount = Array.isArray(spec.table?.rows) ? spec.table.rows.length : 0;
  const formulaBaseDelay = sketchCount > 0
    ? 0.42 + sketchCount * 0.46
    : tableCount > 0
      ? 0.55 + tableCount * 0.22
      : 1.05;
  const formulaCount = Array.isArray(spec.formulas) ? Math.min(3, spec.formulas.length) : 0;
  const challengeDelay = formulaBaseDelay + formulaCount * 0.38 + 0.12;

  const onBarPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest("button")) return;
    e.preventDefault();
    const start = { mx: e.clientX, my: e.clientY, ox: offset.x, oy: offset.y };
    dragStartRef.current = start;
    document.documentElement.classList.add("clicky-dragging");
    const onMove = (ev: PointerEvent) => {
      if (!dragStartRef.current) return;
      setOffset({
        x: dragStartRef.current.ox + (ev.clientX - dragStartRef.current.mx),
        y: dragStartRef.current.oy + (ev.clientY - dragStartRef.current.my),
      });
    };
    const onUp = () => {
      dragStartRef.current = null;
      document.documentElement.classList.remove("clicky-dragging");
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  };

  const onBarPointerMove = () => {};
  const onBarPointerUp = () => {};

  const onResizePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.stopPropagation();
    e.preventDefault();
    const aside = e.currentTarget.closest<HTMLElement>(".clicky-lp");
    const rect = aside?.getBoundingClientRect();
    resizeStartRef.current = {
      mx: e.clientX,
      my: e.clientY,
      w: customWidth ?? Math.round(rect?.width ?? 440),
      h: customHeight ?? Math.round(rect?.height ?? 320),
    };
    document.documentElement.classList.add("clicky-dragging");
    const onMove = (ev: PointerEvent) => {
      if (!resizeStartRef.current) return;
      const dx = resizeStartRef.current.mx - ev.clientX; // anchored right: dragging left grows width
      const dy = ev.clientY - resizeStartRef.current.my;
      const maxW = Math.min(820, Math.round(window.innerWidth * 0.85));
      const maxH = Math.round(window.innerHeight * 0.88);
      setCustomWidth(Math.max(290, Math.min(maxW, Math.round(resizeStartRef.current.w + dx))));
      setCustomHeight(Math.max(180, Math.min(maxH, Math.round(resizeStartRef.current.h + dy))));
    };
    const onUp = () => {
      resizeStartRef.current = null;
      document.documentElement.classList.remove("clicky-dragging");
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  };

  const onResizePointerMove = () => {};
  const onResizePointerUp = () => {};

  return (
    <aside
      className={`clicky-lp${ghost ? " clicky-lp--ghost" : ""}`}
      data-openclicky-ui="1"
      data-clicky-living-paper="1"
      aria-label={spec.title}
      style={{
        transform: offset.x || offset.y ? `translate(${offset.x}px, ${offset.y}px)` : undefined,
        width: customWidth ? `${customWidth}px` : undefined,
        height: customHeight ? `${customHeight}px` : undefined,
        maxHeight: customHeight ? `${customHeight}px` : undefined,
      }}
    >
      {polaroids.length > 0 && (
        <div className="clicky-lp__polaroids">
          {polaroids.map((pol, idx) => (
            <PolaroidCard
              key={`${pol.title}-${idx}`}
              polaroid={pol}
              wide={polaroids.length === 1}
            />
          ))}
        </div>
      )}

      <div
        className="clicky-lp__sheet"
        style={customHeight ? { flex: "1 1 auto", minHeight: 0 } : undefined}
      >
        <div
          className="clicky-lp__bar"
          onPointerDown={onBarPointerDown}
          onPointerMove={onBarPointerMove}
          onPointerUp={onBarPointerUp}
          onDoubleClick={() => {
            setOffset({ x: 0, y: 0 });
            setCustomWidth(null);
            setCustomHeight(null);
          }}
          title="Glisser pour déplacer · Double-clic pour réinitialiser la taille"
        >
          <span className="clicky-lp__kicker">{spec.kicker || "living paper"}</span>
          <div className="clicky-lp__bar-actions">
            <button
              type="button"
              className={`clicky-lp__icon-btn${ghost ? " is-active" : ""}`}
              data-lp-ghost
              title={ghost ? "Opacité normale" : "Mode transparent (lire derrière)"}
              aria-label={ghost ? "Opacité normale" : "Mode transparent"}
              aria-pressed={ghost}
              onClick={() => setGhost((v) => !v)}
            >
              {ghost ? <EyeOff size={13} /> : <Eye size={13} />}
            </button>
            <button
              type="button"
              className="clicky-lp__icon-btn"
              data-lp-minimize
              title="Réduire en pilule"
              aria-label="Réduire"
              onClick={() => setMinimized(true)}
            >
              <Minus size={13} />
            </button>
            <button
              type="button"
              className="clicky-lp__icon-btn"
              title="Rejouer le tracé"
              aria-label="Rejouer le tracé"
              onClick={() => setAnimKey((k) => k + 1)}
            >
              <RotateCcw size={13} />
            </button>
            <button
              type="button"
              className="clicky-lp__icon-btn"
              title="Fermer (Échap)"
              aria-label="Fermer"
              onClick={() => closeLivingPaper()}
            >
              <X size={14} />
            </button>
          </div>
        </div>
        <div
          className="clicky-lp__resize"
          data-lp-resize
          onPointerDown={onResizePointerDown}
          onPointerMove={onResizePointerMove}
          onPointerUp={onResizePointerUp}
          title="Glisser pour redimensionner"
          aria-hidden="true"
        />

        <div className="clicky-lp__body" key={animKey}>
          <div className="clicky-lp__title-wrap">
            <h3 className="clicky-lp__title clicky-lp__title-ink">{spec.title}</h3>
            <svg className="clicky-lp__title-rule" viewBox="0 0 220 8" preserveAspectRatio="none" aria-hidden="true">
              <path
                d="M 2 5 Q 72 2 140 5 T 218 4"
                pathLength={100}
                fill="none"
                stroke="var(--lp-green)"
                strokeWidth="2.4"
                strokeLinecap="round"
                className="clicky-lp__sketch-stroke"
                style={{ animationDelay: "0.08s" }}
              />
            </svg>
          </div>
          {spec.subtitle && (
            <p className="clicky-lp__subtitle clicky-lp__sketch-fade" style={{ animationDelay: "0.24s" }}>
              {spec.subtitle}
            </p>
          )}

          {loading ? (
            <div className="clicky-lp__draft">
              <svg className="clicky-lp__draft-svg" viewBox="0 0 320 44" aria-hidden="true">
                <path
                  d="M 10 26 Q 55 8 105 24 T 205 20 T 308 22"
                  pathLength={100}
                  fill="none"
                  stroke="var(--lp-blue)"
                  strokeWidth="2.4"
                  strokeLinecap="round"
                  className="clicky-lp__draft-stroke"
                />
                <circle r="3.6" fill="var(--lp-green)">
                  <animateMotion dur="1.35s" repeatCount="indefinite" path="M 10 26 Q 55 8 105 24 T 205 20 T 308 22" />
                </circle>
              </svg>
              <span className="clicky-lp__draft-label">Tracé en cours…</span>
            </div>
          ) : error ? (
            <p className="clicky-lp__subtitle" style={{ color: "var(--lp-coral)" }}>
              {error}
            </p>
          ) : (
            <>
              {spec.prCurve && <PRCurveView prCurve={spec.prCurve} animKey={animKey} />}
              {spec.curve && <CurveView curve={spec.curve} animKey={animKey} />}
              {spec.table && <LiveTableView table={spec.table} animKey={animKey} />}
              {spec.sketch && <SketchView sketch={spec.sketch} animKey={animKey} />}

              {spec.formulas && spec.formulas.length > 0 && (
                <div className="clicky-lp__formulas">
                  {spec.formulas.slice(0, 3).map((line, i) => (
                    <p
                      key={`${animKey}-f-${i}`}
                      className="clicky-lp__formula"
                      style={{ animationDelay: `${(formulaBaseDelay + i * 0.38).toFixed(2)}s` }}
                    >
                      {renderRichFormula(line)}
                    </p>
                  ))}
                </div>
              )}

              {spec.challenge && (
                <p
                  className="clicky-lp__challenge clicky-lp__challenge--ink"
                  style={{ animationDelay: `${challengeDelay.toFixed(2)}s` }}
                >
                  <strong>À retenir :</strong> {spec.challenge}
                </p>
              )}
            </>
          )}
        </div>
      </div>
    </aside>
  );
}

class LivingPaperErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch() {
    // Keep the Board alive if a malformed Living Paper spec arrives.
  }
  render() {
    if (this.state.failed) return null;
    return this.props.children;
  }
}

export function ClickyLivingPaper({ routeKey }: { routeKey?: string }) {
  return (
    <LivingPaperErrorBoundary>
      <ClickyLivingPaperInner routeKey={routeKey} />
    </LivingPaperErrorBoundary>
  );
}
