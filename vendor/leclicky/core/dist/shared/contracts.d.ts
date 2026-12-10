export interface GlobalPoint {
    x: number;
    y: number;
}
export interface GlobalRect {
    x: number;
    y: number;
    width: number;
    height: number;
}
export interface NormBox {
    x1: number;
    y1: number;
    x2: number;
    y2: number;
}
export interface NormPoint {
    x: number;
    y: number;
}
export type BboxConvention = 'xyxy-norm1000' | 'xywh-norm1000' | 'yxyx-norm1000' | 'xyxy-abs-px' | 'xyxy-rel01';
export interface DisplayInfo {
    id: string;
    bounds: GlobalRect;
    workArea: GlobalRect;
    scaleFactor: number;
    primary: boolean;
}
export interface CoordinateFrame {
    frameId: string;
    displayId: string;
    captureRectGlobalPt: GlobalRect;
    imageSizePx: {
        width: number;
        height: number;
    };
    scaleFactor: number;
}
export interface ViewportMapping {
    originGlobalPt: GlobalPoint;
    originSource: 'ax' | 'fiducial' | 'formula';
    pageZoom: number;
    pageZoomY?: number;
    visualViewport: {
        offsetLeft: number;
        offsetTop: number;
        scale: number;
    };
    computedAtMs: number;
    verified: boolean;
}
export type ContextMode = 'dom' | 'screen';
export interface DomNodeBox {
    nodeRef: string;
    role: string;
    tag: string;
    text: string;
    cssRect: GlobalRect;
    globalRect: GlobalRect;
    normBox: NormBox;
    interactive: boolean;
}
export interface ContextSnapshot {
    snapshotId: string;
    frameId: string;
    capturedAtMs: number;
    mode: ContextMode;
    frame: CoordinateFrame;
    imagePng?: Buffer;
    imageSha256?: string;
    overlayMarksVisible: 0;
    app?: {
        name: string;
        bundleId?: string;
        windowTitle?: string;
    };
    url?: string;
    title?: string;
    viewport?: ViewportMapping;
    domNodes?: DomNodeBox[];
    axSummary?: Array<{
        role: string;
        title?: string;
        globalRect?: GlobalRect;
    }>;
}
export interface ContextProvider {
    readonly id: string;
    readonly mode: ContextMode;
    isAvailable(): Promise<boolean>;
    capture(opts?: {
        includeImage?: boolean;
    }): Promise<ContextSnapshot>;
}
export interface CaptureSource {
    readonly id: 'desktop-capturer' | 'native-helper' | 'test-surface';
    capture(displayId?: string): Promise<{
        png: Buffer;
        frame: CoordinateFrame;
    }>;
}
export interface GroundingRequest {
    jobId: string;
    epoch: number;
    task: 'locate' | 'reason';
    prompt: string;
    domText?: string;
    snapshot: ContextSnapshot;
}
export interface GroundedTarget {
    label: string;
    normBox: NormBox;
    globalRect: GlobalRect;
    source: 'dom' | 'vision' | 'ax' | 'mock';
    nodeRef?: string;
    confidence?: number;
}
export interface GroundingResult {
    jobId: string;
    targets: GroundedTarget[];
    answerText?: string;
    rawModelOutput?: string;
    latencyMs: number;
    providerId: string;
    model: string;
}
export interface VisionGrounder {
    readonly id: string;
    readonly bboxConvention: BboxConvention;
    ground(req: GroundingRequest, signal: AbortSignal): Promise<GroundingResult>;
}
export type Ink = 'tutor' | 'user' | 'marker';
export type Precision = 'coarse' | 'precise';
interface OverlayBase {
    id: string;
    turnEpoch: number;
    frameId: string;
    ink: Ink;
    precision: Precision;
    emphasis?: 'normal' | 'strong';
    label?: string;
    delayMs?: number;
    createdAtMs: number;
    confidence?: number;
}
export type OverlayCommand = (OverlayBase & {
    kind: 'circle';
    rect: GlobalRect;
}) | (OverlayBase & {
    kind: 'highlight';
    rects: GlobalRect[];
}) | (OverlayBase & {
    kind: 'arrow';
    from: GlobalPoint;
    to: GlobalPoint;
}) | (OverlayBase & {
    kind: 'pointer';
    at: GlobalPoint;
}) | (OverlayBase & {
    kind: 'path';
    points: GlobalPoint[];
}) | (OverlayBase & {
    kind: 'label';
    anchor: GlobalPoint;
    text: string;
}) | (OverlayBase & {
    kind: 'spotlight';
    rect: GlobalRect;
}) | {
    kind: 'clear';
    id: string;
    turnEpoch: number;
    ids?: string[];
    createdAtMs: number;
};
export interface OverlayRenderMessage {
    type: 'draw' | 'clear' | 'dim' | 'undim' | 'finish-drawing' | 'linger-start' | 'linger-pause' | 'opacity';
    displayOrigin: GlobalPoint;
    commands?: OverlayCommand[];
    ids?: string[];
    value?: number;
    reducedMotion?: boolean;
}
export type DrawAction = 'point_at' | 'circle' | 'highlight' | 'draw_arrow' | 'add_label' | 'freehand' | 'clear_marks';
export interface DrawingIntent {
    epoch: number;
    action: DrawAction;
    targets: GroundedTarget[];
    label?: string;
    text?: string;
    emphasis?: 'normal' | 'strong';
}
export interface DrawingPlanner {
    readonly id: string;
    plan(intent: DrawingIntent, snapshot: ContextSnapshot): OverlayCommand[];
}
export type VoiceMode = 'toggle' | 'hands-free';
export interface VoiceCapabilities {
    duplex: boolean;
    vad: 'server' | 'local' | 'none';
    toolCalls: boolean;
    audioIn: 'webrtc' | 'pcm16-24k' | 'pcm16-16k' | 'none';
    audioOut: 'webrtc' | 'pcm16-24k' | 'none';
    truncation: boolean;
}
export interface ToolSpec {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
}
export interface VoiceSessionConfig {
    model: string;
    voice?: string;
    instructions: string;
    mode: VoiceMode;
    tools: ToolSpec[];
}
export type VoiceEvent = {
    type: 'session.ready';
    tsMs: number;
} | {
    type: 'user.speech_started';
    tsMs: number;
} | {
    type: 'user.speech_stopped';
    tsMs: number;
} | {
    type: 'user.transcript';
    text: string;
    final: boolean;
    tsMs: number;
} | {
    type: 'assistant.audio_started';
    itemId: string;
    tsMs: number;
} | {
    type: 'assistant.text_delta';
    itemId: string;
    delta: string;
    tsMs: number;
} | {
    type: 'assistant.tool_call';
    callId: string;
    name: string;
    args: Record<string, unknown>;
    tsMs: number;
} | {
    type: 'assistant.audio_done';
    itemId: string;
    tsMs: number;
} | {
    type: 'assistant.response_done';
    itemId: string;
    status: 'completed' | 'cancelled';
    tsMs: number;
} | {
    type: 'error';
    code: string;
    message: string;
    recoverable: boolean;
    tsMs: number;
};
export interface VoiceProvider {
    readonly id: string;
    readonly capabilities: VoiceCapabilities;
    connect(config: VoiceSessionConfig): Promise<void>;
    disconnect(): Promise<void>;
    startTalking(): Promise<void>;
    stopTalking(): Promise<void>;
    sendToolOutput(callId: string, output: Record<string, unknown>, opts?: {
        triggerResponse?: boolean;
    }): Promise<void>;
    sendText(text: string): Promise<void>;
    interrupt(p: {
        itemId?: string;
        playedMs: number;
    }): Promise<void>;
    speakAck?(text: string): Promise<void>;
    onEvent(listener: (e: VoiceEvent) => void): () => void;
}
export interface HudModel {
    phase: 'idle' | 'listening' | 'thinking' | 'speaking' | 'error';
    voiceMode: VoiceMode;
    contextMode: ContextMode | 'none';
    egress: 'mock' | 'local' | 'cloud';
    profile: string;
    providers: {
        voice: string;
        grounder: string;
        planner: string;
    };
    hotkey: 'toggle' | 'hold';
    loggerOn: boolean;
    marksVisible: number;
    permissions: {
        screen: PermissionState;
        accessibility: PermissionState;
        microphone: PermissionState;
    };
    lastExport?: {
        path: string;
        atMs: number;
    };
    error?: {
        code: string;
        message: string;
    };
    transcriptTail?: string;
}
export type PermissionState = 'granted' | 'denied' | 'not-determined' | 'unavailable';
export type TrajectoryKind = 'session_start' | 'context_snapshot' | 'user_utterance' | 'model_output' | 'tool_call' | 'grounding_result' | 'overlay_command' | 'barge_in' | 'latency' | 'feedback' | 'provider_swap' | 'session_end';
export interface TrajectoryEvent {
    schemaVersion: 1;
    sessionId: string;
    seq: number;
    tsMs: number;
    epoch: number;
    kind: TrajectoryKind;
    payload: Record<string, unknown>;
    snapshotRef?: {
        snapshotId: string;
        frameId: string;
        imageSha256?: string;
        mode: ContextMode;
    };
}
export interface TrajectoryLogger {
    readonly enabled: boolean;
    append(e: TrajectoryEvent): void;
    flush(): Promise<void>;
}
export interface ExportResult {
    bundleDir: string;
    manifestPath: string;
    sessionId: string;
    fileCount: number;
    valid: true;
}
export interface MasterBoardExporter {
    exportSession(sessionId: string, outDir?: string): Promise<ExportResult>;
}
export interface MasterBoardBridge {
    readonly enabled: boolean;
    ping(): Promise<{
        reachable: boolean;
    }>;
    sync(bundle: ExportResult, opts?: {
        dryRun?: boolean;
    }): Promise<{
        status: 'disabled' | 'dry-run' | 'sent';
        requestPath?: string;
    }>;
}
export type Native<T> = {
    status: 'ok';
    value: T;
} | {
    status: 'unavailable';
    reason: string;
};
export interface NativeHostBridge {
    available(): boolean;
    axWebAreaFrame(pid: number): Promise<Native<GlobalRect>>;
    axSummary(): Promise<Native<Array<{
        role: string;
        title?: string;
        globalRect?: GlobalRect;
    }>>>;
    frontmostApp(): Promise<Native<{
        name: string;
        bundleId: string;
        pid: number;
    }>>;
    captureDisplay(displayId: string, excludeOwnWindows: true): Promise<Native<{
        png: Buffer;
        frame: CoordinateFrame;
    }>>;
    permissions(): Promise<Native<{
        screen: PermissionState;
        accessibility: PermissionState;
    }>>;
}
export type OverlayClearCommand = Extract<OverlayCommand, {
    kind: 'clear';
}>;
export type OverlayDrawCommand = Exclude<OverlayCommand, {
    kind: 'clear';
}>;
export type OverlayCommandKind = OverlayCommand['kind'];
export type OverlayRenderMessageType = OverlayRenderMessage['type'];
export type VoiceEventType = VoiceEvent['type'];
export {};
//# sourceMappingURL=contracts.d.ts.map