import type { ApprovedUtterance, JobEvent, PlaybackPolicy, RouterMetrics, ToolReceipt, TurnBinding } from '@leclicky/core/multimodal';
import { type RealtimeClientEvent } from '@leclicky/core/openai-events';
type Args = Record<string, unknown>;
type Priority = NonNullable<ApprovedUtterance['priority']>;
export interface RouterToolResult {
    data?: Args;
    /** A host-verified sentence, never a Realtime audio or transcript delta. */
    spokenSummary?: string;
    clipId?: string;
}
export interface RouterToolContext {
    callId: string;
    binding: TurnBinding;
    signal: AbortSignal;
}
export interface BackgroundToolContext extends RouterToolContext {
    jobId: string;
    idempotencyKey: string;
}
export type RouterTool = {
    tier: 'realtime';
    run(args: Args, context: RouterToolContext): RouterToolResult | Promise<RouterToolResult>;
    timeoutMs?: number;
} | {
    tier: 'vlm' | 'deep';
    label?: string;
    deliverMode: 'speakDirectly' | 'injectAndRespond';
    acknowledgement?: Pick<ApprovedUtterance, 'text' | 'clipId'>;
    /** Resolve on backend admission. Supply completion, or report the terminal SSE/poll event via settleJob. */
    admit(args: Args, context: BackgroundToolContext): Promise<{
        completion?: Promise<RouterToolResult>;
    } | void>;
};
export interface MultimodalRouterOptions {
    playbackPolicy: PlaybackPolicy;
    /** Synchronously send on the current transport. Return false on transport refusal. */
    send(events: RealtimeClientEvent[]): void | boolean;
    binding?: TurnBinding;
    tools?: Readonly<Record<string, RouterTool>>;
    isSceneStillValid?(binding: TurnBinding): boolean;
    /** Resolve when the clip/sentence ends. The player must stop on signal.abort. */
    speakApproved?(utterance: ApprovedUtterance, signal: AbortSignal): Promise<void>;
    stopLocalPlayback?(): void;
    onPlaybackBlocked?(error: unknown): void;
    isPlaybackEcho?(event: Record<string, unknown>): boolean;
    onJobEvent?(event: JobEvent): void;
}
export type JobSettlement = {
    status: 'completed';
    result: RouterToolResult;
} | {
    status: 'failed';
    error: string;
} | {
    status: 'cancelled' | 'stale';
};
/** One router per ordered Realtime transport. Disable VAD create_response when using this scheduler. */
export declare class MultimodalRouter {
    private readonly opts;
    private slot?;
    private requests;
    private deliveries;
    private outputs;
    private calls;
    private jobs;
    private retired;
    private finished;
    private turn;
    private binding;
    private remote?;
    private audioEnded;
    private local;
    private playback?;
    private detachRemote?;
    private echoItems;
    private remoteElement;
    private speaking;
    private disposed;
    private draining;
    private sequence;
    private audioRequestedAt?;
    private counters;
    constructor(opts: MultimodalRouterOptions);
    get currentBinding(): TurnBinding;
    get metrics(): RouterMetrics;
    get responseState(): 'idle' | 'reserved' | 'generating';
    get remoteAudioPlaying(): boolean;
    get localAudioPlaying(): boolean;
    get playbackPolicy(): PlaybackPolicy;
    applyRemoteTrack(stream: MediaStream, audioEl: HTMLAudioElement | null): void;
    requestResponse(event: RealtimeClientEvent, opts?: {
        priority?: Priority;
    }): boolean;
    private send;
    private get blocked();
    private flush;
    /** Returns false for discarded events. Hosts must also discard those before updating their UI. */
    handleRealtimeEvent(event: Record<string, unknown>, options?: {
        waitForAudioCommit?: boolean;
    }): boolean;
    private recordFirstAudio;
    onLocalPlaybackStart(): void;
    onLocalPlaybackEnd(): void;
    onUserSpeechStart(opts?: {
        playbackEcho?: boolean;
    }): void;
    onUserSpeechEnd(): void;
    onExplicitInterrupt(): void;
    private interrupt;
    private stopPlayback;
    setBinding(next: TurnBinding): void;
    onSubjectChange(subjectId?: string): void;
    private invalidate;
    private valid;
    dispose(): void;
    speakApproved(utterance: ApprovedUtterance): Promise<boolean>;
    private play;
    /** Shared output ledger for hosts migrating existing synchronous tools. */
    sendToolOutput(callId: string, data: Args): boolean;
    dispatchToolCall(call: {
        callId: string;
        toolName: string;
        args: Args;
        binding?: TurnBinding;
    }): Promise<ToolReceipt>;
    private quick;
    private admit;
    /** First terminal source wins. Check binding again at the actual delivery boundary. */
    settleJob(jobId: string, outcome: JobSettlement): void;
    private deliver;
    cancelJob(jobId: string): void;
    private finish;
}
export {};
//# sourceMappingURL=multimodal-router.d.ts.map