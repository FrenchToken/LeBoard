import type { PlaybackPolicy } from '@leclicky/core/multimodal';
import { MultimodalRouter, type MultimodalRouterOptions } from './multimodal-router.js';
import { type GuideSelection, type SuperClickyHostAdapter } from './adapter.js';
import { type RealtimeClientEvent } from '@leclicky/core/openai-events';
import type { ToolSpec, VoiceMode } from '@leclicky/core/contracts';
import { type AsyncTaskRecord } from './async-tasks.js';
import { clickableFor, formatCompactSnapshot, type DomSnapshot } from './dom-snapshot.js';
import { type DoStep, type DoStepsResult } from './do-steps.js';
export { clickableFor, formatCompactSnapshot };
import type { WebOverlayEngine } from './overlay-engine.js';
import type { WebWhiteboard } from './whiteboard.js';
import { VisualDirector } from './visual-director.js';
export declare function setOutgoingTextMask(fn: (text: string) => string): void;
export type GuideConnectionState = 'disconnected' | 'connecting' | 'idle' | 'listening' | 'thinking' | 'speaking' | 'error';
export interface GuideMetrics {
    connectMs?: number;
    lastToolName?: string;
    lastToolMs?: number;
    lastFirstAudioMs?: number;
    lastImageBytes?: number;
    isMobileViewport: boolean;
}
export interface GuideLogEntry {
    tsMs: number;
    role: 'user' | 'assistant' | 'tool' | 'system';
    text: string;
}
export interface WebRealtimeGuideOptions {
    overlay: WebOverlayEngine;
    playbackPolicy?: PlaybackPolicy;
    multimodal?: Omit<MultimodalRouterOptions, 'send' | 'playbackPolicy' | 'binding'>;
    adapter?: SuperClickyHostAdapter;
    whiteboard: WebWhiteboard;
    /** Backend endpoint returning { client_secret, model?, voice?, callsUrl? }. Default: '/api/realtime/session'. */
    sessionEndpoint?: string;
    /** Optional extra HTTP headers sent with POST sessionEndpoint (e.g. host CSRF header). */
    sessionHeaders?: Record<string, string>;
    /** Optional custom system-prompt builder overriding the default guide instructions. */
    instructionsBuilder?: (snapshot: DomSnapshot, memoryBrief: string) => string;
    /** Backend base endpoint for async background tools (/claude-code, /web-search, /stream). Default: '/api/tasks'. */
    tasksEndpoint?: string;
    /** Optional same-origin POST endpoint for System 2 strong-model visual synthesis (e.g. '/api/leclicky/visual'). */
    visualEndpoint?: string;
    /** Optional fetch implementation override for VisualDirector (primarily for tests). */
    visualFetch?: typeof fetch;
    /** Initial voice mode ('toggle' = tap-to-talk immune to ambient noise, 'hands-free' = noise-filtered server_vad). Default: 'toggle'. */
    mode?: VoiceMode;
    /** Optional voice name (e.g. 'marin', 'coral', 'alloy'). */
    voice?: string;
    /** OpenAI Realtime input noise reduction profile. Default: 'near_field'. */
    noiseReduction?: 'near_field' | 'far_field' | null;
    /** Whether to send live visual JPEG screenshots alongside DOM/HTML. Default: true. */
    enableVisualCapture?: boolean;
    /** Optional app route getter for DOM snapshot metadata. */
    getRoute?: () => string;
    /** Optional callback when the AI asks to switch tab/view in the host app. */
    onNavigate?: (tab: string) => boolean | Promise<boolean>;
    /** K1-B: optional route resolver (e.g. "médicaments" -> "/medicaments") for settle wait. */
    resolveRoute?: (tab: string) => string | null;
    /** Optional hook called right after navigate/click_element settles on a destination route so the host can return live page/domain context in the same tool call. */
    onAfterNavigate?: (route: string, snapshot: DomSnapshot) => Promise<Record<string, unknown> | void> | Record<string, unknown> | void;
    /** Optional predicate to curate which session tools are sent to Realtime (replaces consumer monkey-patching). */
    toolFilter?: (tool: ToolSpec) => boolean;
    /** Strip legacy whiteboard drawing tools when the host uses a custom visual stage or leaner toolset. */
    disableLegacyWhiteboardTools?: boolean;
    /** Optional callback when the AI saves a dictated patient voice note. */
    onSaveVoiceNote?: (note: {
        title: string;
        summary: string;
        category?: string;
    }) => boolean | Promise<boolean>;
    /** Extra domain-specific instructions appended to the system prompt. */
    extraInstructions?: string;
    /** State/status listener for the HUD. */
    onStateChange?: (state: GuideConnectionState, detail?: string) => void;
    /** Transcript & tool activity listener. */
    onLog?: (entry: GuideLogEntry) => void;
    /** Live audio/tool latency metrics listener. */
    onMetrics?: (metrics: GuideMetrics) => void;
    /** Live microphone amplitude 0..1 while connected. */
    onMicLevel?: (level: number) => void;
    /** Live async background tasks listener (Claude Code & Web Search status for HUD). */
    onTasksChange?: (tasks: AsyncTaskRecord[]) => void;
    /** K1 (alan-hackathon): host tools added to the session, run by onExtraTool. */
    extraTools?: ToolSpec[];
    /** K1: runs a host tool; return null when the name is not a host tool. */
    onExtraTool?: (name: string, args: Record<string, unknown>, signal?: AbortSignal) => Promise<Record<string, unknown> | null>;
    /** K1: for a user turn, the tool the model must call (e.g. 'ask_claude_code' for a record question), or null. */
    forceToolFor?: (text: string) => string | null;
    /** K1: the person whose shared memory the session route returns (memoryBrief). */
    personId?: string | (() => string);
}
/** K1: the shared memory block added to the session instructions. */
export declare function memorySection(brief: string | null | undefined): string;
export declare const MAX_TOOL_ROUNDS_PER_TURN = 6;
export declare const WEB_GUIDE_TOOLS: ToolSpec[];
/**
 * Builds the OpenAI Realtime GA `session.update` payload tuned for noisy environments
 * (near_field noise suppression + high-threshold server_vad without ambient self-interruption,
 * or null turn_detection in tap-to-talk `toggle` mode).
 */
export declare function buildWebGuideSessionUpdateEvent(opts: {
    instructions: string;
    mode: VoiceMode;
    voice?: string;
    tools: ToolSpec[];
    noiseReduction?: 'near_field' | 'far_field' | null;
    deferAudioResponse?: boolean;
    manualInterrupt?: boolean;
}): RealtimeClientEvent;
export declare function formatSnapshotForPrompt(snapshot: DomSnapshot): string;
export declare function buildGenericGuideInstructions(initialSnapshot?: DomSnapshot, extra?: string): string;
export declare function buildGuideInstructions(initialSnapshot?: DomSnapshot, extra?: string): string;
export declare class WebRealtimeGuide {
    private readonly opts;
    private pc;
    private dc;
    private micStream;
    private remoteAudioEl;
    private audioCtx;
    private analyser;
    private micMeterRaf;
    private taskManager;
    private readonly mapper;
    private state;
    private mode;
    private metrics;
    private turnStartMs;
    private talkStartedAtMs;
    private assistantTranscriptBuf;
    private sessionReady;
    private pendingToolsCount;
    private needsResponseAfterTools;
    private audioPlaybackBlocked;
    private lastScreenFingerprint;
    private lastScreenPushMs;
    private pendingAsyncDeliveries;
    private readonly foregroundRunTurns;
    private sessionSeq;
    private abortController;
    private disconnectGraceTimer;
    private turnAbort;
    private readonly crops;
    private readonly staleResponses;
    private speechItemId?;
    private userSpeaking;
    private echoGuardOwners;
    private desiredMicEnabled;
    private lastVerifiedText?;
    private uiResponseAllowed;
    private allowedRdvReview?;
    private nextTurn;
    private captureTargets;
    submitSelection(selection: GuideSelection, turnSignal?: AbortSignal): Promise<boolean>;
    private pendingSessionUpdate;
    private visualDirector;
    private lastVisualContextKey;
    constructor(opts: WebRealtimeGuideOptions);
    private router;
    get multimodalRouter(): MultimodalRouter;
    private createRouter;
    getVisualDirector(): VisualDirector | null;
    private static readonly LEGACY_WHITEBOARD_TOOLS;
    private buildSessionTools;
    /** K1: tools called since the last user turn, and whether this turn was already forced. */
    private turnTools;
    private turnForced;
    /** Advances on every new user turn or interruption to fence late tool and run results. */
    private turnToken;
    /** K1-B: number of tool continuation rounds emitted in the current user turn (max MAX_TOOL_ROUNDS_PER_TURN). */
    private toolRoundsInTurn;
    /** K1: call_ids already answered (one function_call_output per call). */
    private answeredCalls;
    /** K1: a response that must call `tool` (tool_choice forced on this response only). */
    private forcedResponseEvent;
    /** K1: sends a forced response; if the tool is not called within 6 s (a previous response was still
     *  active), cancels and asks once more. */
    private sendForced;
    getState(): GuideConnectionState;
    getMode(): VoiceMode;
    getMetrics(): GuideMetrics;
    getBackgroundTasks(): AsyncTaskRecord[];
    private memoryBrief;
    private personId;
    private instructions;
    /**
     * K1: the app's « agent speaks first » card. Gives the text to the model as a conversation item and asks
     * for a response, so HeyClicky says it in its own voice and remembers it. Returns false when no session is live.
     */
    announce(text: string): boolean;
    getTransportGeneration(): number;
    isConnected(): boolean;
    private setState;
    private emitLog;
    private emitMetrics;
    private sendEvent;
    private writeEvent;
    private setMicEnabled;
    /** Mutes the microphone while local audio (verified TTS or cue) plays to prevent speaker self-interruption. */
    setEchoGuard(guarded: boolean, owner?: string): void;
    private applyMicEnabled;
    private clearTimers;
    private pushScreenContext;
    /** Creates a fresh AsyncTaskManager bound to the active voice session sequence token. */
    private initTaskManager;
    /**
     * Injects any finished async background task results into the live Realtime voice conversation
     * as soon as the AI is free (never interrupting mid-sentence!).
     */
    private maybeDeliverAsyncResults;
    /**
     * Ensures an iOS-Safari-compatible <audio playsinline autoplay> element exists and is primed
     * synchronously inside the user's tap gesture.
     */
    private primeAudioForIos;
    resumeAudioPlayback(): void;
    private startMicMeter;
    /**
     * Connects to OpenAI Realtime over WebRTC.
     * MUST be invoked directly from a button click / touch tap handler for iOS Safari compatibility.
     */
    connect(connectOpts?: {
        autoStartTalking?: boolean;
    }): Promise<boolean>;
    disconnect(): void;
    private cleanupTransport;
    setMode(nextMode: VoiceMode): void;
    startTalking(): void;
    stopTalking(): void;
    interrupt(reason?: 'explicit' | 'speech'): void;
    sendText(text: string): Promise<boolean>;
    /** Pushes a silent Image + DOM/HTML update whenever the host app switches tabs/routes. */
    private lastPageContextKey;
    /**
     * Silently injects rich structured page content into the active WebRTC session
     * (no response.create triggered) so the model answers immediately with 0 tool latency.
     */
    updatePageContext(contextText: string, label?: string): boolean;
    /**
     * Silently injects a live visual snapshot using an independent (sessionSeq, blockId, generation, revision)
     * dedup key so equal-length/shared-prefix visual summaries never collide with page context.
     * Never triggers response.create.
     */
    publishSilentVisualContext(dedupKey: string, text: string): boolean;
    notifyRouteChange(route?: string): void;
    private finishTurnToReady;
    /** K1: bind a data channel (or fake data channel in unit tests) to the Realtime event loop. */
    attachDataChannel(dc: {
        readyState: RTCDataChannelState;
        send: (data: string) => void;
        onmessage: ((ev: MessageEvent) => void) | null;
        onclose?: (() => void) | null;
        close?: () => void;
    }): void;
    private handleDataChannelMessage;
    private handleVoiceEvent;
    private routeHostedTurn;
    private hostedUiResponse;
    private playVerifiedAnswer;
    private startVerifiedAnswer;
    private maybeTriggerResponse;
    /** K1-B: run any registered guide or host tool directly (used by Playwright and client callers). */
    invokeTool(name: string, args?: Record<string, unknown>): Promise<Record<string, unknown>>;
    /** K1-B: run a multi-step UI sequence directly on the client. */
    doSteps(args: {
        goal?: string;
        steps: DoStep[];
    }): Promise<DoStepsResult>;
    private executeToolCall;
    private runTool;
    destroy(): void;
}
//# sourceMappingURL=realtime-guide.d.ts.map