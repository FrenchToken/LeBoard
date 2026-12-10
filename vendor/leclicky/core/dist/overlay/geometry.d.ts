import type { GlobalPoint as Pt, GlobalRect as Rect } from '../shared/contracts.js';
export declare const INK: {
    readonly tutor: "#E8590C";
    readonly user: "#1971C2";
    readonly marker: "#FFD43B";
    readonly pill: "#14161A";
};
export declare const LOOK: {
    readonly strokePt: 3;
    readonly strongStrokePt: 4.5;
    readonly casingExtraPt: 3;
    readonly shadowExtraPt: 2;
    readonly circlePaddingPt: 8;
    readonly circleMinPt: 28;
    readonly arrowMinLengthPt: 48;
    readonly arrowGapPt: 6;
    readonly arrowHeadPt: 14;
    readonly arrowHeadDeg: 26;
    readonly arrowSag: 0.12;
    readonly highlightPadPt: 2;
    readonly highlightRadiusPt: 3;
    readonly highlightJitterPt: 1;
    readonly highlightMaxLines: 6;
    readonly pointerDotPt: 12;
    readonly pointerRingPt: 36;
    readonly labelMaxChars: 28;
    readonly labelEdgePt: 8;
    readonly labelGapPt: 8;
    readonly labelPadX: 10;
    readonly labelPadY: 6;
    readonly labelFontPt: 15;
    readonly haloMinRadiusPt: 28;
    readonly pathSpacingPt: 4;
};
export declare const TIMING: {
    readonly circleMinMs: 140;
    readonly circleMaxMs: 220;
    readonly arrowShaftMs: 142;
    readonly arrowHeadMs: 68;
    readonly highlightLineMs: 160;
    readonly highlightStaggerMs: 18;
    readonly pulseMs: 900;
    readonly labelFadeMs: 140;
    readonly labelRisePt: 4;
    readonly pathPtPerSec: 600;
    readonly pathMaxMs: 1500;
    readonly coarseFadeMs: 200;
    readonly evictFadeMs: 200;
    readonly lingerMs: 2500;
    readonly lingerFadeMs: 600;
    readonly finishDrawingMs: 100;
    readonly dimOpacity: 0.45;
    readonly dimMs: 180;
    readonly reducedMotionFadeMs: 150;
};
export declare const add: (a: Pt, b: Pt) => Pt;
export declare const sub: (a: Pt, b: Pt) => Pt;
export declare const scale: (a: Pt, k: number) => Pt;
export declare const len: (a: Pt) => number;
export declare const dist: (a: Pt, b: Pt) => number;
export declare const norm: (a: Pt) => Pt;
export declare const rotate: (a: Pt, rad: number) => Pt;
export declare const clamp: (v: number, lo: number, hi: number) => number;
export declare function inflate(r: Rect, d: number): Rect;
export declare function center(r: Rect): Pt;
export declare function intersects(a: Rect, b: Rect): boolean;
export declare function overlapArea(a: Rect, b: Rect): number;
export declare function containsRect(outer: Rect, inner: Rect): boolean;
export declare function boundsOf(points: Pt[]): Rect;
export declare function polylineLength(points: Pt[]): number;
/** CSS cubic-bezier(x1,y1,x2,y2) as a function of time fraction t ∈ [0,1]. */
export declare function cubicBezier(x1: number, y1: number, x2: number, y2: number): (t: number) => number;
/** D11 draw-on easing. */
export declare const easeOutDraw: (t: number) => number;
export declare const easeInOut: (t: number) => number;
export declare const linear: (t: number) => number;
export declare function polylinePath(points: Pt[]): string;
/**
 * Smooth path through the points: Catmull-Rom (uniform, tension 0.5 → the classic 1/6 factor)
 * converted to cubic Béziers.
 */
export declare function smoothPath(points: Pt[], tension?: number): string;
/** Catmull-Rom spline through `points`, resampled at an even arc-length spacing (default 4 pt). */
export declare function catmullRomResample(points: Pt[], spacing?: number): Pt[];
export declare function pathDrawMs(lengthPt: number): number;
export interface EllipseRing {
    points: Pt[];
    cx: number;
    cy: number;
    rx: number;
    ry: number;
    tiltDeg: number;
    startDeg: number;
    turns: number;
    perimeter: number;
    drawMs: number;
}
/**
 * Ellipse around `rect` + 8 pt padding (min 28×28), tilted −8° ± 4°, starting at −110° and running
 * 1.08 turns so the end overshoots the start. Radius noise ±2.5 % on two low harmonics. Seeded.
 * The radii grow until the target rect's corners sit inside the noisy ring, so ink never crosses it.
 */
export declare function ellipseRing(rect: Rect, seed: string): EllipseRing;
/** True when every corner of `rect` lies strictly inside the ring polygon (first full turn). */
export declare function ringContainsRect(ring: EllipseRing, rect: Rect): boolean;
export declare function pointInPolygon(p: Pt, poly: Pt[]): boolean;
export type ArrowGeometry = {
    kind: 'arrow';
    start: Pt;
    control: Pt;
    end: Pt;
    shaft: string;
    heads: [string, string];
    headTips: [Pt, Pt];
    length: number;
} | {
    kind: 'pointer';
    at: Pt;
};
/** Quadratic arrow; sag 12 % of length, stops 6 pt before `to`; open head 2 × 14 pt at ±26°. */
export declare function arrowGeometry(from: Pt, to: Pt): ArrowGeometry;
/** Point on the quadratic at t (for tests and label anchoring). */
export declare function quadPoint(a: Pt, c: Pt, b: Pt, t: number): Pt;
export interface Band {
    rect: Rect;
    d: string;
    underline: {
        x1: number;
        y1: number;
        x2: number;
        y2: number;
    };
    delayMs: number;
}
/** One band per line rect + 2 pt, radius 3, corners jittered ±1 pt; max 6 lines; 40 ms stagger. */
export declare function highlightBands(rects: Rect[], seed: string): Band[];
/** Glide duration: clamp(180 + 0.35 × distance, 240, 700) ms. */
export declare function pointerGlideMs(distancePt: number): number;
/** A slight arc from `from` to `to` (control offset 12 % of the distance, bowing upward). */
export declare function pointerGlideControl(from: Pt, to: Pt): Pt;
/** Where a first pointer enters from when there is no previous pointer: down-left of the target. */
export declare function pointerEntry(to: Pt, screen: Rect): Pt;
/** Ring scale at time fraction t ∈ [0,1] of the 900 ms pulse: 1.0 → 1.35 → 1.0, twice. */
export declare function pulseScale(t: number): number;
/** Dashed halo for precision 'coarse': centred on the geometry, radius ≥ 28 pt. */
export declare function haloFor(bounds: Rect): {
    cx: number;
    cy: number;
    r: number;
};
export declare function truncateLabel(text: string, max?: number): string;
export interface LabelPlacement {
    rect: Rect;
    side: 'above-right' | 'above-left' | 'right' | 'below-right' | 'below-left' | 'left' | 'above' | 'below';
    leader: {
        from: Pt;
        to: Pt;
    };
    overlaps: number;
}
/**
 * Places a label pill of `size` near `target`: above-right first, never over the target or an
 * obstacle (other marks), 8 pt inside the screen edges. Falls back to the candidate with the least
 * overlap, clamped into the screen. The leader joins the closest points of pill and target.
 */
export declare function placeLabel(target: Rect, size: {
    width: number;
    height: number;
}, obstacles: Rect[], screen: Rect, gap?: number, edge?: number): LabelPlacement;
/** Pill size for a measured text width (padding 6×10 pt, 15 pt text). */
export declare function pillSize(textWidth: number): {
    width: number;
    height: number;
};
/** Rough text width estimate when no DOM is available (tests); the renderer measures for real. */
export declare function estimateTextWidth(text: string, fontPt?: number): number;
//# sourceMappingURL=geometry.d.ts.map