import { useEffect, useRef, useState } from "react";
import {
  Eye,
  EyeOff,
  Maximize2,
  Minimize2,
  Minus,
  PenTool,
  RotateCcw,
  Sparkles,
  Trash2,
  Wand2,
  X,
  Crosshair,
} from "lucide-react";
import type { ClickyWhiteNoteSpec, WhiteNoteDrawItem } from "../../shared/leclicky";
import { BoardCanvas } from "./BoardCanvas";
import {
  applyLivePagePatchPreview,
  closeClickyStage,
  getActiveArtifactMeta,
  highlightTextOnPage,
  subscribeClickyStudio,
  updateClickyStage,
  getClickyStudioSnapshot,
  type ClickyExplorableStageState,
} from "../lib/leclickyBridge";
import "../styles/clicky-studio.css";

type InkColorKey = "blue" | "teal" | "amber" | "coral" | "violet" | "ink";

function resolvePalette(isDark: boolean): Record<InkColorKey, string> {
  return isDark
    ? {
        blue: "#60a5fa",
        teal: "#34d399",
        amber: "#fbbf24",
        coral: "#fb7185",
        violet: "#c084fc",
        ink: "#f0eee9",
      }
    : {
        blue: "#1d4ed8",
        teal: "#047857",
        amber: "#b45309",
        coral: "#be123c",
        violet: "#6d28d9",
        ink: "#1c1917",
      };
}

/** Deterministic hand-drawn micro-wobble along a segment for authentic whiteboard stroke feel. */
function wobblyLinePoints(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  seed: number,
  steps = 18,
  amp = 1.6,
): Array<[number, number]> {
  const pts: Array<[number, number]> = [];
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len = Math.hypot(dx, dy) || 1;
  const nx = -dy / len;
  const ny = dx / len;
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const wobble =
      i === 0 || i === steps
        ? 0
        : Math.sin(t * Math.PI * 3 + seed * 1.7) * amp * Math.sin(t * Math.PI);
    pts.push([x1 + dx * t + nx * wobble, y1 + dy * t + ny * wobble]);
  }
  return pts;
}

function drawPartialPolyline(
  ctx: CanvasRenderingContext2D,
  pts: Array<[number, number]>,
  progress: number,
): [number, number] | null {
  if (pts.length < 2 || progress <= 0) return null;
  const clamped = Math.min(1, progress);
  const totalSegs = pts.length - 1;
  const exact = clamped * totalSegs;
  const whole = Math.floor(exact);
  const frac = exact - whole;

  ctx.beginPath();
  ctx.moveTo(pts[0]![0], pts[0]![1]);
  for (let i = 1; i <= whole && i < pts.length; i++) {
    ctx.lineTo(pts[i]![0], pts[i]![1]);
  }
  let tip: [number, number] = pts[Math.min(whole, pts.length - 1)]!;
  if (whole < totalSegs && frac > 0) {
    const a = pts[whole]!;
    const b = pts[whole + 1]!;
    tip = [a[0] + (b[0] - a[0]) * frac, a[1] + (b[1] - a[1]) * frac];
    ctx.lineTo(tip[0], tip[1]);
  }
  ctx.stroke();
  return tip;
}

function scaleCoord(v: unknown, span: number, fallback: number): number {
  const n = typeof v === "number" && Number.isFinite(v) ? v : fallback;
  return n >= 0 && n <= 1 ? n * span : n;
}

/** Accepts either 720x440 pixel coords or 0..1 normalized coords, plus friendly aliases (title/caption, arrow x/y). */
function normalizeWhiteNoteItem(raw: WhiteNoteDrawItem): WhiteNoteDrawItem {
  const rec = raw as unknown as Record<string, unknown>;
  const kind = String(rec.kind || "text");
  const color = typeof rec.color === "string" ? rec.color : undefined;
  const sx = (v: unknown, fb: number) => scaleCoord(v, 720, fb);
  const sy = (v: unknown, fb: number) => scaleCoord(v, 440, fb);

  if (kind === "title" || kind === "caption" || kind === "text") {
    const text = String(rec.text ?? rec.label ?? "");
    const size = kind === "title" ? "lg" : kind === "caption" ? "sm" : (rec.size as "sm" | "md" | "lg" | undefined);
    const x = Math.max(20, Math.min(680, sx(rec.x, 36)));
    const y = Math.max(30, Math.min(418, sy(rec.y, 44)));
    return { kind: "text", x, y, text, size, color: color as WhiteNoteDrawItem["color"] };
  }
  if (kind === "box") {
    const x = Math.max(12, Math.min(640, sx(rec.x, 40)));
    const y = Math.max(16, Math.min(370, sy(rec.y, 100)));
    const w = Math.max(72, Math.min(700 - x, sx(rec.w, 160)));
    const h = Math.max(48, Math.min(424 - y, sy(rec.h, 76)));
    return {
      kind: "box",
      x,
      y,
      w,
      h,
      label: String(rec.label ?? rec.text ?? ""),
      detail: typeof rec.detail === "string" ? rec.detail : undefined,
      color: color as WhiteNoteDrawItem["color"],
    };
  }
  if (kind === "arrow") {
    const x1 = sx(rec.x1 ?? rec.x, 180);
    const y1 = sy(rec.y1 ?? rec.y, 140);
    const x2 = sx(rec.x2, 280);
    const y2 = sy(rec.y2, 140);
    return {
      kind: "arrow",
      x1,
      y1,
      x2,
      y2,
      label: typeof rec.label === "string" ? rec.label : undefined,
      curved: Boolean(rec.curved),
      color: color as WhiteNoteDrawItem["color"],
    };
  }
  if (kind === "highlight") {
    const x = Math.max(10, sx(rec.x, 40));
    const y = Math.max(14, sy(rec.y, 90));
    const w = Math.max(40, sx(rec.w, 180));
    const h = rec.h !== undefined ? Math.max(24, sy(rec.h, 28)) : 28;
    return {
      kind: "highlight",
      x,
      y,
      w,
      text: typeof rec.text === "string" ? rec.text : "",
      color: color as WhiteNoteDrawItem["color"],
      ...(h !== 28 ? { h } : {}),
    } as WhiteNoteDrawItem;
  }
  if (kind === "circle") {
    return {
      kind: "circle",
      cx: sx(rec.cx ?? rec.x, 360),
      cy: sy(rec.cy ?? rec.y, 220),
      rx: Math.max(24, sx(rec.rx ?? rec.r, 64)),
      ry: Math.max(20, sy(rec.ry ?? rec.r, 44)),
      label: typeof rec.label === "string" ? rec.label : undefined,
      color: color as WhiteNoteDrawItem["color"],
    };
  }
  if (kind === "polyline" && Array.isArray(rec.points)) {
    const pts = (rec.points as Array<[number, number]>).map(([px, py]) => [sx(px, 0), sy(py, 0)] as [number, number]);
    return {
      kind: "polyline",
      points: pts,
      label: typeof rec.label === "string" ? rec.label : undefined,
      color: color as WhiteNoteDrawItem["color"],
    };
  }
  return raw;
}

function drawItemAnimated(
  ctx: CanvasRenderingContext2D,
  item: WhiteNoteDrawItem,
  idx: number,
  progress: number,
  palette: Record<InkColorKey, string>,
  isDark: boolean,
): [number, number] | null {
  if (progress <= 0) return null;
  item = normalizeWhiteNoteItem(item);
  const color = palette[(item.color as InkColorKey) || "ink"] || palette.ink;
  ctx.save();
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.strokeStyle = color;
  ctx.fillStyle = color;

  let tip: [number, number] | null = null;

  if (item.kind === "highlight") {
    const p = Math.min(1, progress);
    const customH = (item as unknown as { h?: number }).h;
    const rectY = customH ? item.y : item.y - 16;
    const rectH = customH ?? 26;
    ctx.save();
    ctx.globalAlpha = isDark ? 0.22 : 0.22;
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.roundRect(item.x, rectY, Math.max(8, item.w * p), rectH, 8);
    ctx.fill();
    ctx.restore();
    if (item.text && p > 0.3) {
      ctx.globalAlpha = Math.min(1, (p - 0.3) / 0.45);
      ctx.font = "700 13.5px -apple-system, BlinkMacSystemFont, system-ui, sans-serif";
      ctx.fillStyle = palette.ink;
      ctx.fillText(item.text, item.x + 8, item.y + 2);
    }
    tip = [item.x + item.w * p, rectY + rectH / 2];
  } else if (item.kind === "box") {
    const { x, y, w, h } = item;
    const perim = [
      ...wobblyLinePoints(x, y, x + w, y, idx + 1, 14, 1.5),
      ...wobblyLinePoints(x + w, y, x + w, y + h, idx + 2, 12, 1.5),
      ...wobblyLinePoints(x + w, y + h, x, y + h, idx + 3, 14, 1.5),
      ...wobblyLinePoints(x, y + h, x, y, idx + 4, 12, 1.5),
    ];
    if (progress > 0.15) {
      ctx.save();
      ctx.globalAlpha = Math.min(0.11, (progress - 0.15) * 0.16);
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.roundRect(x + 2, y + 2, w - 4, h - 4, 10);
      ctx.fill();
      ctx.restore();
    }
    ctx.lineWidth = 2.4;
    tip = drawPartialPolyline(ctx, perim, Math.min(1, progress / 0.8));
    if (progress > 0.45) {
      ctx.globalAlpha = Math.min(1, (progress - 0.45) / 0.4);
      ctx.font = "700 13px -apple-system, BlinkMacSystemFont, system-ui, sans-serif";
      ctx.fillStyle = color;
      ctx.fillText(item.label, x + 12, y + 24, Math.max(40, w - 24));
      if (item.detail) {
        ctx.font = "500 11.5px -apple-system, BlinkMacSystemFont, system-ui, sans-serif";
        ctx.fillStyle = palette.ink;
        ctx.fillText(item.detail, x + 12, y + 44, Math.max(40, w - 24));
      }
    }
  } else if (item.kind === "arrow") {
    const pts: Array<[number, number]> = [];
    const steps = 22;
    const mx = (item.x1 + item.x2) / 2;
    const my = (item.y1 + item.y2) / 2 - (item.curved ? 26 : 0);
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const omt = 1 - t;
      const px = omt * omt * item.x1 + 2 * omt * t * mx + t * t * item.x2;
      const py = omt * omt * item.y1 + 2 * omt * t * my + t * t * item.y2;
      pts.push([px, py]);
    }
    ctx.lineWidth = 2.4;
    tip = drawPartialPolyline(ctx, pts, Math.min(1, progress / 0.85));
    if (progress > 0.8) {
      const prev = pts[pts.length - 3]!;
      const end = pts[pts.length - 1]!;
      const ang = Math.atan2(end[1] - prev[1], end[0] - prev[0]);
      const head = 10;
      ctx.beginPath();
      ctx.moveTo(end[0], end[1]);
      ctx.lineTo(end[0] - head * Math.cos(ang - 0.45), end[1] - head * Math.sin(ang - 0.45));
      ctx.moveTo(end[0], end[1]);
      ctx.lineTo(end[0] - head * Math.cos(ang + 0.45), end[1] - head * Math.sin(ang + 0.45));
      ctx.stroke();
    }
    if (item.label && progress > 0.5) {
      ctx.globalAlpha = Math.min(1, (progress - 0.5) / 0.35);
      ctx.font = "600 11.5px ui-monospace, SFMono-Regular, Menlo, monospace";
      ctx.fillStyle = color;
      ctx.textAlign = "center";
      ctx.fillText(item.label, mx, my - 10);
    }
  } else if (item.kind === "circle") {
    const pts: Array<[number, number]> = [];
    const steps = 36;
    for (let i = 0; i <= steps; i++) {
      const a = (i / steps) * Math.PI * 2.08 - 0.2;
      const wobble = 1 + Math.sin(a * 3 + idx) * 0.04;
      pts.push([item.cx + Math.cos(a) * item.rx * wobble, item.cy + Math.sin(a) * item.ry * wobble]);
    }
    ctx.lineWidth = 2.4;
    tip = drawPartialPolyline(ctx, pts, Math.min(1, progress / 0.88));
    if (item.label && progress > 0.5) {
      ctx.globalAlpha = Math.min(1, (progress - 0.5) / 0.35);
      ctx.font = "700 12.5px -apple-system, BlinkMacSystemFont, system-ui, sans-serif";
      ctx.textAlign = "center";
      ctx.fillStyle = palette.ink;
      ctx.fillText(item.label, item.cx, item.cy + 4, item.rx * 1.7);
    }
  } else if (item.kind === "polyline" && item.points.length >= 2) {
    ctx.lineWidth = 2.6;
    tip = drawPartialPolyline(ctx, item.points, progress);
    if (item.label && progress > 0.6) {
      const last = item.points[item.points.length - 1]!;
      ctx.font = "600 11.5px -apple-system, BlinkMacSystemFont, system-ui, sans-serif";
      ctx.fillText(item.label, last[0] + 6, last[1] - 4);
    }
  } else if (item.kind === "text") {
    const sz = item.size === "lg" ? 16 : item.size === "sm" ? 11.5 : 13.5;
    ctx.globalAlpha = Math.min(1, progress * 1.4);
    ctx.font = `${item.size === "lg" ? "700" : "600"} ${sz}px -apple-system, BlinkMacSystemFont, system-ui, sans-serif`;
    ctx.fillStyle = color;
    ctx.fillText(item.text, item.x, item.y);
    tip = [item.x + Math.min(220, item.text.length * 7) * progress, item.y - 4];
  }

  ctx.restore();
  return tip;
}

interface UserStroke {
  color: string;
  width: number;
  alpha: number;
  points: Array<[number, number]>;
}

function AnimatedWhiteNoteCanvas({ spec }: { spec: ClickyWhiteNoteSpec | null }) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [replayNonce, setReplayNonce] = useState(0);
  const [penColor, setPenColor] = useState<string>("#3b82f6");
  const [highlighter, setHighlighter] = useState(false);
  const userStrokesRef = useRef<UserStroke[]>([]);
  const activeStrokeRef = useRef<UserStroke | null>(null);
  const animProgressRef = useRef<number>(1);
  const rafRef = useRef<number>(0);

  const renderFrame = (globalElapsedMs: number) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = Math.max(320, Math.round(rect.width));
    const h = Math.max(320, Math.round(rect.height));
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const isDark = document.documentElement.dataset.theme === "dark";
    const palette = resolvePalette(isDark);
    const scaleX = w / 720;
    const scaleY = h / 440;
    const scale = Math.min(scaleX, scaleY);

    let activeTip: [number, number] | null = null;
    const items = spec?.items ?? [];
    const itemDur = 420;
    const stagger = 260;

    ctx.save();
    ctx.scale(scale, scale);
    for (let i = 0; i < items.length; i++) {
      const start = i * stagger;
      const p = Math.max(0, Math.min(1, (globalElapsedMs - start) / itemDur));
      if (p <= 0) continue;
      const tip = drawItemAnimated(ctx, items[i]!, i, p, palette, isDark);
      if (p > 0 && p < 1 && tip) activeTip = tip;
    }
    // Draw animated pen nib while Clicky is actively sketching
    if (activeTip) {
      ctx.save();
      ctx.fillStyle = "#f97316";
      ctx.beginPath();
      ctx.arc(activeTip[0], activeTip[1], 5, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = "#fff";
      ctx.lineWidth = 1.6;
      ctx.stroke();
      ctx.restore();
    }
    ctx.restore();

    // Render Owner's own freehand strokes on top
    const allUser = activeStrokeRef.current
      ? [...userStrokesRef.current, activeStrokeRef.current]
      : userStrokesRef.current;
    for (const st of allUser) {
      if (st.points.length < 2) continue;
      ctx.save();
      ctx.strokeStyle = st.color;
      ctx.lineWidth = st.width;
      ctx.globalAlpha = st.alpha;
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      ctx.beginPath();
      ctx.moveTo(st.points[0]![0], st.points[0]![1]);
      for (let i = 1; i < st.points.length - 1; i++) {
        const xc = (st.points[i]![0] + st.points[i + 1]![0]) / 2;
        const yc = (st.points[i]![1] + st.points[i + 1]![1]) / 2;
        ctx.quadraticCurveTo(st.points[i]![0], st.points[i]![1], xc, yc);
      }
      const last = st.points[st.points.length - 1]!;
      ctx.lineTo(last[0], last[1]);
      ctx.stroke();
      ctx.restore();
    }
  };

  useEffect(() => {
    cancelAnimationFrame(rafRef.current);
    const items = spec?.items ?? [];
    const totalMs = Math.max(600, items.length * 260 + 500);
    const startAt = performance.now();
    const tick = (now: number) => {
      const elapsed = now - startAt;
      animProgressRef.current = elapsed;
      renderFrame(elapsed);
      if (elapsed < totalMs) {
        rafRef.current = requestAnimationFrame(tick);
      }
    };
    rafRef.current = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafRef.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [spec, replayNonce]);

  const toLocal = (e: React.PointerEvent<HTMLCanvasElement>): [number, number] => {
    const r = e.currentTarget.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  };

  return (
    <div className="clicky-wn">
      <div className="clicky-wn__canvas-wrap">
        <canvas
          ref={canvasRef}
          className="clicky-wn__canvas"
          onPointerDown={(e) => {
            e.currentTarget.setPointerCapture(e.pointerId);
            activeStrokeRef.current = {
              color: penColor,
              width: highlighter ? 16 : 2.6,
              alpha: highlighter ? 0.24 : 0.92,
              points: [toLocal(e)],
            };
          }}
          onPointerMove={(e) => {
            if (!activeStrokeRef.current) return;
            activeStrokeRef.current.points.push(toLocal(e));
            renderFrame(Math.max(animProgressRef.current, 999_999));
          }}
          onPointerUp={() => {
            if (!activeStrokeRef.current) return;
            userStrokesRef.current.push(activeStrokeRef.current);
            activeStrokeRef.current = null;
            renderFrame(999_999);
          }}
        />
        <div className="clicky-wn__dock" role="toolbar" aria-label="Outils de dessin">
          {["#1c1917", "#2563eb", "#059669", "#d97706", "#e11d48"].map((c) => (
            <button
              key={c}
              type="button"
              className={`clicky-wn__swatch${penColor === c ? " is-active" : ""}`}
              style={{ background: c }}
              aria-label={`Couleur ${c}`}
              onClick={() => setPenColor(c)}
            />
          ))}
          <span className="clicky-wn__sep" aria-hidden="true" />
          <button
            type="button"
            className={`clicky-wn__icon-btn${highlighter ? " is-active" : ""}`}
            title={highlighter ? "Mode surligneur actif" : "Passer en surligneur"}
            aria-label={highlighter ? "Surligneur" : "Stylo"}
            onClick={() => setHighlighter((v) => !v)}
          >
            <PenTool size={13} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="clicky-wn__icon-btn"
            title="Rejouer le dessin"
            aria-label="Rejouer le dessin"
            onClick={() => setReplayNonce((n) => n + 1)}
          >
            <RotateCcw size={13} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="clicky-wn__icon-btn"
            title="Effacer mes traits"
            aria-label="Effacer mes traits"
            onClick={() => {
              userStrokesRef.current = [];
              renderFrame(999_999);
            }}
          >
            <Trash2 size={13} aria-hidden="true" />
          </button>
        </div>
      </div>
    </div>
  );
}

export function ClickyExplorableStage({ routeKey }: { routeKey?: string }) {
  const [stage, setStage] = useState<ClickyExplorableStageState>(() => getClickyStudioSnapshot().stage);
  const [injecting, setInjecting] = useState(false);
  const [minimized, setMinimized] = useState(false);
  const [ghost, setGhost] = useState(false);
  const [offset, setOffset] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [customWidth, setCustomWidth] = useState<number | null>(null);
  const [customHeight, setCustomHeight] = useState<number | null>(null);
  const dragStartRef = useRef<{ mx: number; my: number; ox: number; oy: number } | null>(null);
  const resizeStartRef = useRef<{ mx: number; my: number; w: number; h: number } | null>(null);
  const currentRouteKey =
    routeKey ?? (typeof window !== "undefined" ? window.location.pathname + window.location.search : "");
  const routeRef = useRef(currentRouteKey);
  const lastTitleRef = useRef(stage.title);

  useEffect(() => {
    return subscribeClickyStudio((snap) => setStage(snap.stage));
  }, []);

  // Re-expand when a brand-new stage opens or starts loading
  useEffect(() => {
    if (stage.open && (stage.loading || stage.title !== lastTitleRef.current)) {
      lastTitleRef.current = stage.title;
      setMinimized(false);
    }
  }, [stage.open, stage.loading, stage.title]);

  // Auto-minimize when navigating / opening another page so Clicky never blocks reading.
  useEffect(() => {
    if (currentRouteKey !== routeRef.current) {
      routeRef.current = currentRouteKey;
      if (stage.open) setMinimized(true);
    }
  }, [currentRouteKey, stage.open]);

  useEffect(() => {
    if (!stage.open || routeKey !== undefined) return;
    const onRoute = () => {
      const next = window.location.pathname + window.location.search;
      if (next !== routeRef.current) {
        routeRef.current = next;
        setMinimized(true);
      }
    };
    window.addEventListener("popstate", onRoute);
    return () => window.removeEventListener("popstate", onRoute);
  }, [stage.open, routeKey]);

  useEffect(() => {
    if (!stage.open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        closeClickyStage();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [stage.open]);

  if (!stage.open) return null;

  if (minimized) {
    return (
      <div
        className="clicky-stage-pill"
        data-openclicky-ui="1"
        data-clicky-stage="minimized"
      >
        <button
          type="button"
          className="clicky-stage-pill__open"
          onClick={() => setMinimized(false)}
          title="Rouvrir Clicky Studio"
        >
          <Sparkles size={13} aria-hidden="true" />
          <span className="clicky-stage-pill__title">{stage.title || "Clicky"}</span>
          <Maximize2 size={12} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="clicky-stage__btn"
          aria-label="Fermer Clicky Studio"
          onClick={() => closeClickyStage()}
        >
          <X size={13} aria-hidden="true" />
        </button>
      </div>
    );
  }

  const onHeadPointerDown = (e: React.PointerEvent<HTMLElement>) => {
    if (stage.layout === "fullscreen" || (e.target as HTMLElement).closest("button")) return;
    e.preventDefault();
    dragStartRef.current = { mx: e.clientX, my: e.clientY, ox: offset.x, oy: offset.y };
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

  const onHeadPointerMove = () => {};
  const onHeadPointerUp = () => {};

  const onResizePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (stage.layout === "fullscreen") return;
    e.stopPropagation();
    e.preventDefault();
    const aside = e.currentTarget.closest<HTMLElement>(".clicky-stage");
    const rect = aside?.getBoundingClientRect();
    resizeStartRef.current = {
      mx: e.clientX,
      my: e.clientY,
      w: customWidth ?? Math.round(rect?.width ?? 620),
      h: customHeight ?? Math.round(rect?.height ?? 560),
    };
    document.documentElement.classList.add("clicky-dragging");
    const onMove = (ev: PointerEvent) => {
      if (!resizeStartRef.current) return;
      const dx = resizeStartRef.current.mx - ev.clientX;
      const dy = ev.clientY - resizeStartRef.current.my;
      const maxW = Math.round(window.innerWidth * 0.92);
      const maxH = Math.round(window.innerHeight * 0.88);
      setCustomWidth(Math.max(330, Math.min(maxW, Math.round(resizeStartRef.current.w + dx))));
      setCustomHeight(Math.max(280, Math.min(maxH, Math.round(resizeStartRef.current.h + dy))));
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

  const anchorLabel = stage.element
    ? stage.element.figure?.label ||
      stage.element.sectionHeading ||
      `<${stage.element.tag}> ${stage.element.text.slice(0, 34)}`
    : null;

  const activeMeta = getActiveArtifactMeta();
  const canInjectIntoPage = Boolean(
    stage.tab === "explorable" &&
      stage.html &&
      !stage.loading &&
      activeMeta &&
      stage.element,
  );

  const handleInjectIntoPage = async () => {
    if (!canInjectIntoPage || !activeMeta || !stage.element) return;
    setInjecting(true);
    try {
      const wrapped = `<section data-mb-clicky-unit="1" style="margin:16px 0;padding:14px;border-radius:12px;border:1px solid color-mix(in srgb,currentColor 18%,transparent)">${stage.html}</section>`;
      const res = await applyLivePagePatchPreview({
        pageId: activeMeta.pageId,
        baseVersion: activeMeta.pageVersion,
        targetId: stage.element.targetId,
        domId: stage.element.domId ?? null,
        quote: stage.element.selectedText || stage.element.text.slice(0, 80),
        patchHtml: wrapped,
        mode: "insert_after",
        changeTitle: stage.title.slice(0, 55),
        summary: `Figure interactive ajoutée : ${stage.title}`,
      });
      if (res.ok) {
        closeClickyStage();
      }
    } finally {
      setInjecting(false);
    }
  };

  return (
    <aside
      className={`clicky-stage${stage.layout === "fullscreen" ? " clicky-stage--fullscreen" : ""}${ghost ? " clicky-stage--ghost" : ""}`}
      role="dialog"
      aria-label={stage.title}
      data-clicky-stage="open"
      style={
        stage.layout === "fullscreen"
          ? undefined
          : {
              transform: offset.x || offset.y ? `translate(${offset.x}px, ${offset.y}px)` : undefined,
              width: customWidth ? `${customWidth}px` : undefined,
              height: customHeight ? `${customHeight}px` : undefined,
              bottom: customHeight ? "auto" : undefined,
            }
      }
    >
      <header
        className="clicky-stage__head"
        onPointerDown={onHeadPointerDown}
        onPointerMove={onHeadPointerMove}
        onPointerUp={onHeadPointerUp}
        onDoubleClick={() => {
          setOffset({ x: 0, y: 0 });
          setCustomWidth(null);
          setCustomHeight(null);
        }}
        title="Glisser pour déplacer · Double-clic pour réinitialiser la taille"
      >
        <div className="clicky-stage__brand">
          <div className="clicky-stage__title-row">
            <Sparkles size={15} aria-hidden="true" />
            <h2 className="clicky-stage__title">{stage.title}</h2>
            {anchorLabel && (
              <button
                type="button"
                className="clicky-stage__anchor"
                title="Pointer cet élément sur la page"
                onClick={() => {
                  const q = stage.element?.selectedText || stage.element?.text.slice(0, 60);
                  if (q) void highlightTextOnPage(q, { label: anchorLabel.slice(0, 32) });
                }}
              >
                <Crosshair size={11} aria-hidden="true" style={{ flexShrink: 0 }} />
                <span className="clicky-stage__anchor-label">{anchorLabel}</span>
              </button>
            )}
          </div>
          {stage.subtitle && <p className="clicky-stage__subtitle">{stage.subtitle}</p>}
        </div>

        <div className="clicky-stage__actions">
          <div className="clicky-stage__tabs" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={stage.tab === "explorable"}
              className={`clicky-stage__tab${stage.tab === "explorable" ? " is-active" : ""}`}
              onClick={() => updateClickyStage({ tab: "explorable" })}
            >
              Animé
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={stage.tab === "white_note"}
              className={`clicky-stage__tab${stage.tab === "white_note" ? " is-active" : ""}`}
              onClick={() => updateClickyStage({ tab: "white_note" })}
            >
              Feuille
            </button>
          </div>

          {canInjectIntoPage && (
            <button
              type="button"
              className="clicky-stage__btn clicky-stage__btn--accent"
              disabled={injecting}
              onClick={() => void handleInjectIntoPage()}
              title="Injecter ce visuel en preview live dans la page (avec Garder / Annuler)"
            >
              <Wand2 size={12} aria-hidden="true" />
              {injecting ? "Injection..." : "Injecter dans la page"}
            </button>
          )}

          <button
            type="button"
            className={`clicky-stage__btn${ghost ? " is-active" : ""}`}
            data-stage-ghost
            aria-label={ghost ? "Opacité normale" : "Mode transparent (lire derrière)"}
            title={ghost ? "Opacité normale" : "Mode transparent (lire derrière)"}
            aria-pressed={ghost}
            onClick={() => setGhost((v) => !v)}
          >
            {ghost ? <EyeOff size={13} aria-hidden="true" /> : <Eye size={13} aria-hidden="true" />}
          </button>

          <button
            type="button"
            className="clicky-stage__btn"
            data-stage-minimize
            aria-label="Réduire en pilule"
            title="Réduire en pilule"
            onClick={() => setMinimized(true)}
          >
            <Minus size={13} aria-hidden="true" />
          </button>

          <button
            type="button"
            className="clicky-stage__btn"
            aria-label={stage.layout === "fullscreen" ? "Réduire en split" : "Plein écran"}
            title={stage.layout === "fullscreen" ? "Taille normale" : "Plein écran"}
            onClick={() =>
              updateClickyStage({
                layout: stage.layout === "fullscreen" ? "split" : "fullscreen",
              })
            }
          >
            {stage.layout === "fullscreen" ? (
              <Minimize2 size={13} aria-hidden="true" />
            ) : (
              <Maximize2 size={13} aria-hidden="true" />
            )}
          </button>

          <button
            type="button"
            className="clicky-stage__btn"
            aria-label="Fermer Clicky Studio"
            onClick={() => closeClickyStage()}
          >
            <X size={13} aria-hidden="true" />
          </button>
        </div>
      </header>

      <div className="clicky-stage__body">
        {stage.tab === "white_note" ? (
          <>
            <AnimatedWhiteNoteCanvas spec={stage.whiteNote} />
            {stage.caption && (
              <div className="clicky-stage__caption">
                <span>{stage.caption}</span>
              </div>
            )}
          </>
        ) : stage.loading ? (
          <div className="clicky-stage__loading" role="status">
            <svg className="clicky-stage__loading-svg" viewBox="0 0 240 76" aria-hidden="true">
              <path
                className="clicky-stage__loading-path"
                d="M 14 52 C 52 14, 92 14, 122 42 C 152 68, 190 18, 226 36"
                fill="none"
                stroke="#3b82f6"
                strokeWidth="3"
                strokeLinecap="round"
              />
              <path
                className="clicky-stage__loading-path"
                d="M 28 62 Q 120 56 212 62"
                fill="none"
                stroke="#10b981"
                strokeWidth="2"
                strokeLinecap="round"
              />
            </svg>
            <strong>Clicky prépare la scène animée interactive…</strong>
            {stage.firstFact && <div className="clicky-stage__first-fact">{stage.firstFact}</div>}
          </div>
        ) : stage.error ? (
          <div className="clicky-stage__error" role="alert">
            {stage.error}
          </div>
        ) : stage.html ? (
          <>
            <BoardCanvas
              mode="live"
              html={stage.html}
              title={stage.title}
              initialHeight={460}
              minHeight={420}
              maxHeight={2200}
            />
            {(stage.caption || stage.provider) && (
              <div className="clicky-stage__caption">
                <span>{stage.caption || "Manipule les contrôles ci-dessus — la page d’origine reste intacte."}</span>
                {stage.provider && (
                  <span className="clicky-stage__meta">
                    {stage.provider}
                    {stage.model ? ` · ${stage.model}` : ""}
                    {stage.timingMs ? ` · ${(stage.timingMs / 1000).toFixed(1)}s` : ""}
                  </span>
                )}
              </div>
            )}
          </>
        ) : (
          <div className="clicky-stage__loading">
            <span>Clique ou entoure un élément de la page, puis demande à Clicky de l’animer.</span>
          </div>
        )}
      </div>
      {stage.layout !== "fullscreen" && (
        <div
          className="clicky-stage__resize"
          data-stage-resize
          onPointerDown={onResizePointerDown}
          onPointerMove={onResizePointerMove}
          onPointerUp={onResizePointerUp}
          title="Glisser pour redimensionner"
          aria-hidden="true"
        />
      )}
    </aside>
  );
}
