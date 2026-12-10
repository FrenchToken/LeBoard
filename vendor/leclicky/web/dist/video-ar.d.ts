import type { ViewportRect } from './dom-snapshot.js';
import { type InkPoint } from './user-draw.js';
import { type ObjectTrackerOptions, type TrackedObjectState, type TrackingFrame } from './object-tracker.js';
export type VideoMarkAccent = 'primary' | 'take' | 'caution' | 'info';
export type VideoMark = {
    kind: 'circle';
    roi: ViewportRect;
    label?: string;
    step?: number;
    accent?: VideoMarkAccent;
} | {
    kind: 'arrow';
    from: InkPoint;
    to: InkPoint;
    label?: string;
    accent?: VideoMarkAccent;
} | {
    kind: 'callout' | 'reticle';
    at: InkPoint;
    label?: string;
    step?: number;
    accent?: VideoMarkAccent;
};
export interface VideoAROptions {
    /** Keep AR circles/arrows anchored smoothly across handheld motion via per-object 2D translation + scale tracking. */
    tracking?: boolean;
    /** Tracking loop cadence in ms when tracking is enabled. Default: 33 (~30 fps). */
    trackingIntervalMs?: number;
    /** Optional configuration overrides for MultiObjectTracker. */
    trackerOptions?: ObjectTrackerOptions;
    /** Called once when an individually tracked mark transitions to the lost state. */
    onTrackLost?: (index: number, mark: VideoMark) => void;
    onMarksChange?: (count: number) => void;
}
export type SceneFrame = {
    frameId: number;
    sceneSignature: Uint8Array;
    trackingFrame?: TrackingFrame;
};
export declare function computeSceneDelta(a: Uint8Array, b: Uint8Array): number;
/** Estimate normalized 2D translation (dx, dy) between an anchor scene grid and a live frame. */
export declare function estimateSceneShift(anchor: Uint8Array, live: Uint8Array, width?: number, height?: number, maxShift?: number): {
    dx: number;
    dy: number;
    residual: number;
};
export declare class VideoSceneFence {
    private frameId;
    private pending;
    private marked;
    get needsObservation(): boolean;
    capture(sceneSignature: Uint8Array): SceneFrame;
    beginLocate(frame: SceneFrame): void;
    finishLocate(frame: SceneFrame): void;
    canApplyLocate(frame: SceneFrame, live: SceneFrame | null): boolean;
    bindMarks(frame: SceneFrame | null): void;
    observe(live: SceneFrame | null): boolean;
    sameScene(frame: SceneFrame, live: SceneFrame | null): boolean;
    /** Handheld-tolerant scene continuity check (tolerates micro-tremor/auto-exposure, rejects genuine scene swaps). */
    sameCoarseScene(frame: SceneFrame, live: SceneFrame | null, maxDelta?: number): boolean;
}
export declare function videoContentRect(videoWidth: number, videoHeight: number, frame: ViewportRect, fit?: string): ViewportRect;
export declare function normalizeVideoPoint(point: InkPoint, content: ViewportRect): InkPoint;
export declare function projectVideoPoint(point: InkPoint, content: ViewportRect): InkPoint;
export declare class VideoAR {
    readonly video: HTMLVideoElement;
    readonly canvas: HTMLCanvasElement;
    private readonly resize;
    private marks;
    private raf;
    private animProgress;
    private readonly scene;
    private readonly sceneCanvas;
    private readonly trackCanvas;
    private readonly objectTracker;
    private readonly sceneTimer;
    private readonly tracking;
    private readonly trackingIntervalMs;
    private readonly onMarksChange?;
    private readonly onTrackLost?;
    private anchorFrame;
    private trackOffset;
    private lostTicks;
    private readonly lastRenderedStates;
    constructor(video: HTMLVideoElement, canvas: HTMLCanvasElement, options?: VideoAROptions);
    hasMarks(): boolean;
    /** Return the latest independent per-object tracker states for active circle ROIs. */
    getTrackedStates(): readonly TrackedObjectState[];
    contentRect(): ViewportRect;
    captureScene(source: HTMLVideoElement | HTMLCanvasElement): SceneFrame | null;
    beginLocate(frame: SceneFrame): void;
    finishLocate(frame: SceneFrame): void;
    canApplyLocate(frame: SceneFrame, opts?: {
        coarse?: boolean;
    }): boolean;
    matchesLiveScene(frame: SceneFrame): boolean;
    matchesCoarseScene(frame: SceneFrame, maxDelta?: number): boolean;
    private snapshotRenderedStates;
    private observeLiveFrame;
    setMarks(marks: VideoMark[], frame?: SceneFrame, opts?: {
        coarse?: boolean;
    }): boolean;
    private redraw;
    private render;
    select(points: readonly InkPoint[]): Promise<{
        roi: ViewportRect;
        imageUrl?: string;
        scene?: SceneFrame;
    } | null>;
    destroy(): void;
}
export interface KeyframeSamplerOptions {
    minIntervalMs?: number;
    pollIntervalMs?: number;
    settleMs?: number;
    changeThreshold?: number;
    stableThreshold?: number;
    shouldPause?: () => boolean;
    onStats?: (stats: KeyframeSamplerStats) => void;
}
export interface KeyframeSamplerStats {
    deltaFromEmitted: number;
    deltaFromPrevious: number;
    stableMs: number;
    emitted: boolean;
}
export declare function sampleVideoKeyframes(video: HTMLVideoElement, onChange: () => void, options?: KeyframeSamplerOptions): () => void;
export interface TurnPhotoOptions {
    maxWaitMs?: number;
    settleMs?: number;
    pollIntervalMs?: number;
    stableThreshold?: number;
    minLuma?: number;
    previewMaxWidth?: number;
    previewQuality?: number;
    /** Byte limit for the full ASCII data URL, including its prefix and base64 expansion. */
    previewMaxBytes?: number;
    includeHighRes?: boolean;
    highResMaxWidth?: number;
    highResQuality?: number;
}
export interface TurnPhotoCapture {
    preview: string;
    highRes?: string;
    highResBlob?: Blob;
    sceneSignature: Uint8Array;
    meanLuma: number;
    /** Dimensions of the camera frame before resizing. */
    width: number;
    height: number;
    settled: boolean;
    /** Time spent waiting for the frame, excluding JPEG encoding. */
    waitMs: number;
}
/** Measure the UTF-8 bytes of the exact Realtime event the caller will send. */
export declare function fitTurnFrameForDataChannel(source: HTMLCanvasElement, opts?: {
    targetMaxWidth?: number;
    targetQuality?: number;
    maxEventBytes?: number;
    minWidth?: number;
    minQuality?: number;
    wrapEvent?: (dataUrl: string) => unknown;
    channel?: Pick<RTCDataChannel, 'readyState' | 'bufferedAmount'> | null;
}): Promise<{
    dataUrl: string;
    width: number;
    height: number;
    quality: number;
    bytes: number;
} | null>;
/** Keep the latest non-black frame, even if the camera goes dark before the deadline. */
export declare function captureTurnPhoto(video: HTMLVideoElement, opts?: TurnPhotoOptions): Promise<TurnPhotoCapture | null>;
export declare function readVideoMarks(raw: unknown): VideoMark[] | undefined;
//# sourceMappingURL=video-ar.d.ts.map