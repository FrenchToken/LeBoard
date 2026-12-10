import type { VoiceMode } from '@leclicky/core/contracts';
import { AsyncTaskManager, type AsyncTaskKind, type AsyncTaskRecord, type AsyncTaskSource, type AsyncTaskStatus } from './async-tasks.js';
import { captureViewportJpeg, type CapturedScreenImage, type ScreenCaptureOptions } from './screen-capture.js';
import { captureDomSnapshot, clickableFor, extractCleanHtml, extractNavigationItems, findExactTextRange, formatCompactSnapshot, getTextLineRects, isPrivateOrSensitive, isNavigationChrome, NAVIGATION_CHROME_SELECTOR, resolveNavigationElement, resolveTargetElement, type ExactTextRangeMatch, type NavTargetSummary } from './dom-snapshot.js';
import { runDoSteps, waitForDomSettle, type DoStep, type DoStepsResult } from './do-steps.js';
import { FOCUS_COLOR_CYCLE, WebOverlayEngine, type ActiveMarkInfo, type FocusColor, type FocusItemSpec, type FocusStyle } from './overlay-engine.js';
import { WEB_GUIDE_TOOLS, WebRealtimeGuide, buildGuideInstructions, buildWebGuideSessionUpdateEvent, formatSnapshotForPrompt, type GuideConnectionState, type GuideLogEntry, type GuideMetrics, type WebRealtimeGuideOptions } from './realtime-guide.js';
import { collectSemanticDomTargets, lassoBounds, pointInPolygon, pointInRect, resolveSemanticBoxHits, resolveSemanticDomHits, type LassoPoint, type LassoRect, type SemanticLassoResult, type SemanticObsTarget } from './semantic-lasso.js';
import { WebWhiteboard, escapeHtml, sanitizeWhiteboardSvg, type WhiteboardBlock, type WhiteboardDiagramSpec, type WhiteboardGaugeSpec, type WhiteboardScheduleSpec, type WhiteboardStepsSpec } from './whiteboard.js';
export { captureDomSnapshot, clickableFor, formatCompactSnapshot, runDoSteps, waitForDomSettle, extractCleanHtml, getTextLineRects, isPrivateOrSensitive, extractNavigationItems, findExactTextRange, isNavigationChrome, NAVIGATION_CHROME_SELECTOR, resolveNavigationElement, resolveTargetElement, FOCUS_COLOR_CYCLE, WebOverlayEngine, WebWhiteboard, escapeHtml, sanitizeWhiteboardSvg, WebRealtimeGuide, WEB_GUIDE_TOOLS, buildGuideInstructions, buildWebGuideSessionUpdateEvent, formatSnapshotForPrompt, AsyncTaskManager, captureViewportJpeg, collectSemanticDomTargets, lassoBounds, pointInPolygon, pointInRect, resolveSemanticBoxHits, resolveSemanticDomHits, };
export type { LassoPoint, LassoRect, SemanticLassoResult, SemanticObsTarget, ExactTextRangeMatch, NavTargetSummary, DoStep, DoStepsResult, AsyncTaskKind, AsyncTaskRecord, AsyncTaskSource, AsyncTaskStatus, CapturedScreenImage, ScreenCaptureOptions, ActiveMarkInfo, FocusColor, FocusItemSpec, FocusStyle, GuideConnectionState, GuideLogEntry, GuideMetrics, WhiteboardBlock, WhiteboardDiagramSpec, WhiteboardGaugeSpec, WhiteboardScheduleSpec, WhiteboardStepsSpec, };
export interface MountWebGuideOptions {
    playbackPolicy?: WebRealtimeGuideOptions['playbackPolicy'];
    multimodal?: WebRealtimeGuideOptions['multimodal'];
    /** Backend endpoint returning { client_secret, model?, voice?, callsUrl? }. Default: '/api/realtime/session'. */
    sessionEndpoint?: string;
    /** Optional extra HTTP headers sent with POST sessionEndpoint (e.g. host CSRF header). */
    sessionHeaders?: Record<string, string>;
    /** Optional custom system-prompt builder overriding the default guide instructions. */
    instructionsBuilder?: WebRealtimeGuideOptions['instructionsBuilder'];
    adapter?: WebRealtimeGuideOptions['adapter'];
    onStateChange?: WebRealtimeGuideOptions['onStateChange'];
    onMicLevel?: WebRealtimeGuideOptions['onMicLevel'];
    /** Backend base endpoint for async Claude Code & Web Search tasks. Default: '/api/tasks'. */
    tasksEndpoint?: string;
    /** Optional same-origin POST endpoint for System 2 strong-model visual synthesis (e.g. '/api/leclicky/visual'). */
    visualEndpoint?: string;
    /** Whether to capture and send live JPEG screenshots alongside DOM/HTML. Default: true. */
    enableVisualCapture?: boolean;
    /** Initial voice mode ('toggle' = tap-to-talk immune to ambient noise, 'hands-free' = noise-filtered server_vad). Default: 'toggle'. */
    mode?: VoiceMode;
    /** OpenAI Realtime voice (e.g. 'marin', 'coral', 'alloy'). */
    voice?: string;
    /** Noise reduction mode for OpenAI Realtime input audio. Default: 'near_field'. */
    noiseReduction?: 'near_field' | 'far_field' | null;
    /** Current app route getter. */
    getRoute?: () => string;
    /** Callback invoked when the AI calls navigate({ tab }). */
    onNavigate?: (tab: string) => boolean | Promise<boolean>;
    /** K1-B: optional route resolver for settle wait. */
    resolveRoute?: (tab: string) => string | null;
    /** Optional post-navigation hook returning live host context right inside navigate/click_element. */
    onAfterNavigate?: WebRealtimeGuideOptions['onAfterNavigate'];
    /** Optional predicate to curate which session tools are registered with Realtime. */
    toolFilter?: WebRealtimeGuideOptions['toolFilter'];
    /** Strip legacy whiteboard tools when the host provides its own visual stage. */
    disableLegacyWhiteboardTools?: boolean;
    /** Callback invoked when the AI calls save_voice_note(...). */
    onSaveVoiceNote?: (note: {
        title: string;
        summary: string;
        category?: string;
    }) => boolean | Promise<boolean>;
    /** Extra instructions appended to the French health guide prompt. */
    extraInstructions?: string;
    /** Optional listener for logs & metrics. */
    onLog?: (entry: GuideLogEntry) => void;
    onMetrics?: (metrics: GuideMetrics) => void;
    /** Bottom offset on mobile so the floating dock sits cleanly above a bottom tab bar. Default: 74. */
    mobileBottomOffsetPx?: number;
    /** K1: host tools, see WebRealtimeGuideOptions. */
    extraTools?: WebRealtimeGuideOptions['extraTools'];
    onExtraTool?: WebRealtimeGuideOptions['onExtraTool'];
    forceToolFor?: WebRealtimeGuideOptions['forceToolFor'];
    /** K1: the person whose shared memory the session route returns. */
    personId?: WebRealtimeGuideOptions['personId'];
    /** Hide the default floating bottom-right HUD so a host app can mount its own native Spotlight / sidebar trigger. */
    headlessDock?: boolean;
    /** Optional callback receiving live assistant/system captions so a custom host Spotlight bar can display them. */
    onCaption?: (text: string, tone: 'normal' | 'error') => void;
}
export interface MountedWebGuide {
    overlay: WebOverlayEngine;
    whiteboard: WebWhiteboard;
    guide: WebRealtimeGuide;
    runTool: (name: string, args?: Record<string, unknown>) => Promise<Record<string, unknown>>;
    doSteps: (args: {
        goal?: string;
        steps: DoStep[];
    }) => Promise<DoStepsResult>;
    notifyRouteChange: (route?: string) => void;
    updatePageContext: (contextText: string, label?: string) => boolean;
    toggleVoice: () => void;
    startVoice: () => void;
    stopVoice: () => void;
    sendText: (text: string) => void;
    getState: () => GuideConnectionState;
    setHidden: (hidden: boolean) => void;
    setDockHidden: (hidden: boolean) => void;
    destroy: () => void;
}
export declare function mountWebGuide(options?: MountWebGuideOptions): MountedWebGuide;
export * from './adapter.js';
export { RealtimeCropChannel } from './crop-channel.js';
export type { AsyncTaskManagerOptions, FollowRunOptions, RunTerminalSnapshot } from './async-tasks.js';
export { UserDraw, polygonHitsRect, selectionBounds } from './user-draw.js';
export * from './video-turn.js';
export { VideoAR, VideoSceneFence, computeSceneDelta, estimateSceneShift, sampleVideoKeyframes, captureTurnPhoto, fitTurnFrameForDataChannel, normalizeVideoPoint, projectVideoPoint, readVideoMarks, videoContentRect, type VideoAROptions, type VideoMark, type VideoMarkAccent, type SceneFrame, type KeyframeSamplerOptions, type KeyframeSamplerStats, type TurnPhotoOptions, type TurnPhotoCapture, } from './video-ar.js';
export { DEFAULT_TRACK_WIDTH, DEFAULT_TRACK_HEIGHT, DEFAULT_PATCH_SIZE, MultiObjectTracker, rgbaToTrackingFrame, downsampleLuma, readTrackingFrame, type TrackingFrame, type TrackTargetInput, type ObjectTrackerOptions, type TrackedObjectState, } from './object-tracker.js';
export { encodeCanvasJpeg } from './screen-capture.js';
export { allowsDirectGuideResponse, conversationalReply, playVerifiedText, stopVerifiedSpeech, type VerifiedSpeechOptions, primeVerifiedAudio, rdvReviewAction, VERIFICATION_UNAVAILABLE, NOT_FOUND_IN_RECORD, splitSpeechChunks, } from './speech.js';
export { buildGenericGuideInstructions } from './realtime-guide.js';
export { escapeFlowXml, layoutAnimatedFlow, renderAnimatedFlowSvg, mountAnimatedFlow, type AnimatedFlowAccent, type AnimatedFlowLayout, type AnimatedFlowNode, type AnimatedFlowEdge, type AnimatedFlowStep, type AnimatedFlowSpec, type LayoutNode, type LayoutEdge, type LayoutGroup, type AnimatedFlowLayoutResult, type AnimatedFlowRenderOptions, type AnimatedFlowController, } from './animated-diagram.js';
export { rotatePoint3D, projectPoint3D, buildBoxFaces, sortFacesByDepth, renderScene3DToSvg, mountInteractiveScene3D, type Vec3, type Scene3DObjectKind, type Scene3DCamera, type Scene3DPreset, type Scene3DObject, type Scene3DSpec, type ProjectionOptions, type ProjectedPoint3D, type Face3D, type BoxFaceOptions, type Scene3DSvgOptions, type Scene3DCameraState, type Scene3DController, } from './scene-3d.js';
export { VisualDirector, isSameOriginEndpoint, formatVisualSnapshotForContext, type VisualDirectorOptions, type VisualDirectorSessionState, type VisualInvalidationReason, type RequestVisualAck, type RequestVisualError, } from './visual-director.js';
export { VISUAL_DIRECTOR_TOOLS, VISUAL_DIRECTOR_TOOL_NAMES, parseVisualBriefToolArgs, parseVisualControlToolArgs, } from './visual-tools.js';
export { SANDBOX_CSP, buildSandboxSrcdoc, mountInteractiveSandbox, type SandboxTheme, type SandboxController, type SandboxMountOptions, } from './sandbox.js';
export { escapeSketchXml, sketchLinePath, sketchRectPath, sketchArrowPath, renderDoodleIcon, renderSketchBoardSvg, mountSketchBoard, type SketchAccent, type SketchBeat, type SketchBoardSpec, type SketchIcon, type SketchLayout, type SketchTableRow, type SketchRenderOptions, type SketchBoardController, } from './sketch-board.js';
export * from './multimodal-router.js';
//# sourceMappingURL=index.d.ts.map