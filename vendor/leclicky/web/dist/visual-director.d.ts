import { type ControlResult, type VisualCommand, type VisualSnapshot } from '@leclicky/core/visual';
import type { WebWhiteboard } from './whiteboard.js';
export type VisualInvalidationReason = 'supersede' | 'barge_in' | 'toggle_interrupt' | 'typed_turn' | 'route_change' | 'close' | 'clear' | 'disconnect' | 'adapter_abort' | 'destroy' | 'direct_draw';
export interface VisualDirectorSessionState {
    sessionSeq: number;
    turnToken: number;
    connected: boolean;
}
export interface VisualDirectorOptions {
    whiteboard: WebWhiteboard;
    visualEndpoint: string;
    sessionHeaders?: Record<string, string>;
    fetchImpl?: typeof fetch;
    getSessionState: () => VisualDirectorSessionState;
    /** Publishes silent visual context to the active voice session. Must NEVER trigger response.create. */
    publishSilentVisualContext: (dedupKey: string, text: string) => boolean;
    /** Coalesce window for rapid slider/camera updates (default 120ms). */
    coalesceMs?: number;
}
export interface RequestVisualAck {
    ok: true;
    status: 'pending';
    blockId: string;
    generation: number;
}
export interface RequestVisualError {
    ok: false;
    error: string;
}
export declare function isSameOriginEndpoint(endpoint: string): boolean;
export declare function formatVisualSnapshotForContext(snapshot: VisualSnapshot): string;
export declare class VisualDirector {
    private readonly opts;
    private generation;
    private pendingJob;
    private destroyed;
    private readonly unsubVisual;
    private readonly unsubLifecycle;
    private lastPublishedKey;
    private coalesceTimer;
    private pendingSnapshot;
    private retainedDisconnectedSnapshot;
    private readonly coalesceMs;
    constructor(opts: VisualDirectorOptions);
    /**
     * Synchronously creates the immediate first-fact pending card, starts async System 2 generation,
     * and returns the immediate pending ACK without waiting for network I/O.
     */
    requestVisual(rawBrief: unknown): RequestVisualAck | RequestVisualError;
    /**
     * Applies a live visual control command against the mounted whiteboard.
     */
    applyControl(command: VisualCommand, blockId?: string): Promise<ControlResult>;
    /**
     * Flushes any retained live visual snapshot once the voice DataChannel reconnects
     * within the same session ownership.
     */
    flushRetainedContext(): void;
    /**
     * Invalidates the active pending job (always invalidating BEFORE aborting), removes any
     * interrupted pending card silently, and updates playback/context state per reason.
     */
    invalidate(reason: VisualInvalidationReason): void;
    destroy(): void;
    private clearPendingContextTimers;
    private isJobCurrent;
    private retryBlock;
    private executeJob;
    private handleJobFailure;
    private scheduleSnapshotPublish;
    private publishSnapshotNow;
}
//# sourceMappingURL=visual-director.d.ts.map