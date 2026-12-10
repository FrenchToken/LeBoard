export type Easing = (t: number) => number;
export interface Tween {
    id: number;
    owner: string;
    start: number;
    duration: number;
    easing: Easing;
    apply(progress: number): void;
    /** draw-on tweens are compressed by finish-drawing; fades are not. */
    drawOn: boolean;
    onDone?: () => void;
    started: boolean;
}
export declare function tween(owner: string, opts: {
    delay?: number;
    duration: number;
    easing: Easing;
    drawOn?: boolean;
    apply(p: number): void;
    onDone?: () => void;
}): number;
export declare function cancelTweens(owner: string): void;
/** Ends of every pending draw-on tween of an owner (ms timeline); 0 when none. */
export declare function drawOnEndsAt(owner: string): number;
export declare function hasDrawOn(owner: string): boolean;
/**
 * D9: every in-flight draw-on completes within `windowMs`. A running tween keeps its current
 * progress and is re-timed to end at now + windowMs; a tween not yet started starts now (or a few
 * ms later, keeping order) with a duration ≤ windowMs.
 */
export declare function finishDrawing(windowMs: number): void;
export declare function activeTweenCount(): number;
//# sourceMappingURL=tween.d.ts.map