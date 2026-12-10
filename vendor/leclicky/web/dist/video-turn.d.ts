import type { PlaybackPolicy } from '@leclicky/core/multimodal';
import type { RealtimeClientEvent } from '@leclicky/core/openai-events';
export declare const TURN_PHOTO_ACK_CAP_MS = 800;
export type TurnTrigger = 'start' | 'vad' | 'talk' | 'look' | 'text';
export type TurnPhotoResult = {
    id: string | null;
    captured: boolean;
    sent: boolean;
    acked?: boolean;
    capMs?: number;
};
export type TurnStats = {
    turnIndex: number;
    trigger: TurnTrigger;
    captured: number;
    sent: number;
    acked: number;
    totalCaptured: number;
    totalSent: number;
    totalAcked: number;
};
export type ResponseSpec = {
    beforeResponseEvents?: RealtimeClientEvent[];
    responseEvent: RealtimeClientEvent;
};
export type TurnGateDeps = {
    /** Check the signal immediately before sending a captured frame. */
    captureAndSendPhoto: (signal?: AbortSignal) => Promise<TurnPhotoResult>;
    emitResponse: (spec: ResponseSpec, opts: {
        hasPhoto: boolean;
        photoAcked: boolean;
        photoSent: boolean;
    }) => void;
    onStats?: (stats: TurnStats) => void;
    capMs?: number;
    /** Time allowed for capture, encoding and sending, per attempt. Default 2500 ms. */
    captureDeadlineMs?: number;
};
export declare class TurnGate {
    private readonly deps;
    private turn;
    private sequence;
    private totalCaptured;
    private totalSent;
    private totalAcked;
    constructor(deps: TurnGateDeps);
    get currentTurnIndex(): number;
    get stats(): TurnStats;
    getStats(): TurnStats;
    beginTurn(trigger: TurnTrigger): number;
    onItemAdded(itemId: string | undefined): void;
    requestResponse(spec: ResponseSpec, fallbackTrigger?: TurnTrigger): void;
    triggerAndRespond(trigger: TurnTrigger, spec: ResponseSpec): void;
    reset(): void;
    private acknowledge;
    private capture;
    private advance;
    private respond;
}
/** Record a frame only after send succeeds. Delete the ID returned by recordSent. */
export declare class SentFrameRing {
    readonly keepCount: number;
    private readonly ids;
    constructor(keepCount?: number);
    /** Preview the next eviction without changing retention. */
    nextEvictionId(): string | null;
    recordSent(id: string): string | null;
}
export declare function canSendDataChannel(dc: Pick<RTCDataChannel, 'readyState' | 'bufferedAmount'> | null | undefined, byteLength: number, maxBufferedBytes?: number): boolean;
export declare class VideoResponseFence {
    activeResponseId: string | null;
    readonly retiredResponseIds: Set<string>;
    activeTurnGen: number;
    private turn;
    private readonly candidates;
    private readonly speechGenerations;
    private readonly waiters;
    private watchdog?;
    private readonly work;
    get signal(): AbortSignal;
    get activeWorkCount(): number;
    get isBusy(): boolean;
    /** The returned release function is idempotent and safe across turn rotations. */
    beginWork(): () => void;
    endWork(): void;
    beginProvisionalSpeech(itemId: string, opts?: {
        expireMs?: number;
        onExpire?: (itemId: string) => void;
    }): void;
    commitSpeech(itemId: string, transcript: string): {
        committed: boolean;
        supersededPrevious: boolean;
    };
    cancelProvisionalSpeech(itemId?: string): void;
    private resolveCandidate;
    hasProvisionalSpeech(): boolean;
    waitForProvisionalResolution(signal?: AbortSignal): Promise<boolean>;
    private releaseWaiters;
    armResponseWatchdog(ms: number, onTimeout: () => void): void;
    clearResponseWatchdog(): void;
    rotate(): void;
    tag(event: RealtimeClientEvent): RealtimeClientEvent;
    accept(event: Record<string, unknown>): boolean;
    finish(): void;
    private retire;
}
/** Call inside the tap handler, before awaiting getUserMedia or a session token. */
export declare function primeAudioElement(audioEl: HTMLAudioElement): void;
/** A remote track can arrive even in a session configured for text output. */
export declare function attachRemoteAudio(stream: MediaStream, audioEl: HTMLAudioElement | null, policy: PlaybackPolicy, onBlocked?: (err: unknown) => void): () => void;
//# sourceMappingURL=video-turn.d.ts.map