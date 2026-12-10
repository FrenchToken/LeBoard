import type { SketchAccent, SketchBeat, SketchBoardSpec, SketchIcon, SketchLayout, SketchTableRow, VisualManifest } from '@leclicky/core/visual';
export type { SketchAccent, SketchBeat, SketchBoardSpec, SketchIcon, SketchLayout, SketchTableRow };
export interface SketchRenderOptions {
    theme?: 'light' | 'dark';
    revealedCount?: number;
    activeIndex?: number | null;
    animateIndex?: number | null;
}
export interface SketchBoardController {
    focus: (index: number | null) => void;
    next: () => void;
    prev: () => void;
    play: (intervalMs?: number) => void;
    pause: () => void;
    replay: () => void;
    revealAll: () => void;
    addBeat: (beat: SketchBeat) => boolean;
    addRow: (cells: string[], badge?: SketchTableRow['badge'], highlight?: boolean) => boolean;
    setCallout: (text: string) => void;
    getSpec: () => SketchBoardSpec;
    getManifest: () => Extract<VisualManifest, {
        kind: 'sketch';
    }>;
    onChange: (listener: () => void) => () => void;
    destroy: () => void;
}
export declare function escapeSketchXml(s: string): string;
/** Organic hand-drawn line with slight natural bow and micro-jitter. */
export declare function sketchLinePath(x1: number, y1: number, x2: number, y2: number, seedStr: string, roughness?: number): string;
/** Hand-drawn rounded-corner sketch box (single organic loop with subtle corner character). */
export declare function sketchRectPath(x: number, y: number, w: number, h: number, seedStr: string, roughness?: number): string;
/** Organic hand-drawn curved arrow with sketchy arrowhead. */
export declare function sketchArrowPath(x1: number, y1: number, x2: number, y2: number, seedStr: string): {
    shaft: string;
    head: string;
};
/** Renders one of 24 hand-drawn Little-Bit-Better doodle icons centered at (cx, cy). */
export declare function renderDoodleIcon(icon: SketchIcon | undefined, cx: number, cy: number, accent: string, ink: string, tint: string): string;
/**
 * Pure, deterministic, Node-testable SVG renderer for SketchBoardSpec (Little Bit Better style).
 * Sized at W = 540 so that inside a ~540-600px drawer every label renders at ~1:1 CSS pixel scale (>= 12 CSS px).
 */
export declare function renderSketchBoardSvg(spec: SketchBoardSpec, options?: SketchRenderOptions): string;
/**
 * Mounts an interactive, stroke-by-stroke animated Little-Bit-Better SketchBoard into `container`.
 * Supports progressive reveal playback AND live mutation (`addBeat`, `addRow`, `setCallout`) while speaking!
 */
export declare function mountSketchBoard(container: HTMLElement, initialSpec: SketchBoardSpec, opts?: {
    startProgressive?: boolean;
}): SketchBoardController;
//# sourceMappingURL=sketch-board.d.ts.map