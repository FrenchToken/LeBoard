import type { ViewportRect } from './dom-snapshot.js';
export declare const DEFAULT_TRACK_WIDTH = 160;
export declare const DEFAULT_TRACK_HEIGHT = 120;
export declare const DEFAULT_PATCH_SIZE = 16;
export interface TrackingFrame {
    readonly width: number;
    readonly height: number;
    /** BT.601 luma plane (0..255), length = width * height. */
    readonly luma: Uint8Array;
    /** Optional Cb chroma plane (0..255, neutral 128), length = width * height. */
    readonly chromaU?: Uint8Array;
    /** Optional Cr chroma plane (0..255, neutral 128), length = width * height. */
    readonly chromaV?: Uint8Array;
}
export interface TrackTargetInput {
    /** Original mark index (or caller slot index). */
    markIndex: number;
    /** Normalized 0..1 bounding rectangle on the anchor frame. */
    roi: ViewportRect;
    /** Optional caller identifier. */
    id?: string;
}
export interface ObjectTrackerOptions {
    /** Patch width/height in samples (default 16 -> 16x16 descriptor). */
    patchSize?: number;
    /** Three scale multipliers evaluated per tick (default [0.93, 1.0, 1.07]). */
    scaleFactors?: readonly [number, number, number];
    /** Normalized search radius relative to frame size around predicted center (default 0.18). */
    searchRadius?: number;
    /** Coarse search step in working-frame pixels (default 3). */
    coarseStride?: number;
    /** Base EMA smoothing factor for center position (0..1, default 0.58). */
    positionSmoothing?: number;
    /** EMA smoothing factor for width/height scale updates (0..1, default 0.45). */
    scaleSmoothing?: number;
    /** Minimum combined ZNCC score to treat a match as valid (default 0.52). */
    minConfidence?: number;
    /** Consecutive low-confidence frames before transitioning to lost (default 4). */
    lostAfterFrames?: number;
    /** Minimum confidence required to cautiously refresh the template (default 0.88). */
    templateUpdateMinConfidence?: number;
    /** Template EMA blend rate during cautious refresh (default 0.08). */
    templateUpdateRate?: number;
    /** Minimum frames between cautious template refreshes (default 5). */
    templateUpdateInterval?: number;
    /** Minimum cumulative scale relative to initial ROI (default 0.45). */
    minScale?: number;
    /** Maximum cumulative scale relative to initial ROI (default 2.4). */
    maxScale?: number;
    /** Allow a lost track to recover when re-acquired at high confidence (default true). */
    allowRecovery?: boolean;
    /** Minimum confidence required to recover a lost track (default 0.72). */
    recoveryConfidence?: number;
}
export interface TrackedObjectState {
    readonly markIndex: number;
    readonly id?: string;
    /** Initial normalized ROI captured from the anchor frame. */
    readonly initialRoi: ViewportRect;
    /** Current tracked normalized ROI (smoothed x, y, width, height). */
    readonly roi: ViewportRect;
    /** Cumulative scale relative to initialRoi (1.0 at initialization). */
    readonly scale: number;
    /** Match confidence in [0, 1] on the most recent update. */
    readonly confidence: number;
    /** True when the object is currently considered lost/occluded. */
    readonly lost: boolean;
    /** True only on the tick where the object transitioned from active to lost. */
    readonly justLost: boolean;
    /** Consecutive low-confidence frame count. */
    readonly lowConfidenceFrames: number;
}
/** Convert an RGBA pixel buffer into a compact BT.601 luma + Cb/Cr TrackingFrame. */
export declare function rgbaToTrackingFrame(rgba: Uint8ClampedArray | Uint8Array, width: number, height: number): TrackingFrame;
/** Box-downsample a luma plane into a smaller grid (e.g. 160x120 -> 24x16 scene signature). */
export declare function downsampleLuma(luma: Uint8Array, srcW: number, srcH: number, dstW: number, dstH: number): Uint8Array;
/** Capture a TrackingFrame from a video or canvas element onto a reusable working canvas. */
export declare function readTrackingFrame(canvas: HTMLCanvasElement, source: HTMLVideoElement | HTMLCanvasElement): TrackingFrame | null;
/**
 * Fast, dependency-free multi-object 2D translation + scale tracker operating on a
 * compact luma+chroma working frame (e.g. 160x120) at 30 fps (< 3 ms for 6 objects).
 */
export declare class MultiObjectTracker {
    private readonly patchSize;
    private readonly scaleFactors;
    private readonly searchRadius;
    private readonly coarseStride;
    private readonly positionSmoothing;
    private readonly scaleSmoothing;
    private readonly minConfidence;
    private readonly lostAfterFrames;
    private readonly templateUpdateMinConfidence;
    private readonly templateUpdateRate;
    private readonly templateUpdateInterval;
    private readonly minScale;
    private readonly maxScale;
    private readonly allowRecovery;
    private readonly recoveryConfidence;
    private tracks;
    private readonly byMarkIndex;
    private readonly coarseScratch;
    private readonly xCoords;
    private readonly yCoords;
    private readonly refreshY;
    private readonly refreshU;
    private readonly refreshV;
    private readonly coarseOffsetsX;
    private readonly coarseOffsetsY;
    constructor(options?: ObjectTrackerOptions);
    get count(): number;
    clear(): void;
    /** Capture independent per-object patch descriptors from the anchor frame. */
    init(anchorFrame: TrackingFrame, targets: readonly TrackTargetInput[]): readonly TrackedObjectState[];
    /** Advance all tracked objects independently on a new live frame. */
    update(liveFrame: TrackingFrame, globalShiftHint?: {
        dx: number;
        dy: number;
    }): readonly TrackedObjectState[];
    getStates(): readonly TrackedObjectState[];
    getByMarkIndex(markIndex: number): TrackedObjectState | undefined;
    private updateTrack;
}
//# sourceMappingURL=object-tracker.d.ts.map