import { type ControlResult, type SandboxSpec, type SketchBoardSpec, type VisualArtifact, type VisualCommand, type VisualSnapshot, type WhiteboardVisualPort } from '@leclicky/core/visual';
import { type AnimatedFlowSpec } from './animated-diagram.js';
import { type Scene3DSpec } from './scene-3d.js';
export interface WhiteboardGaugeSpec {
    title: string;
    value: number;
    unit: string;
    min: number;
    max: number;
    targetMin?: number;
    targetMax?: number;
    caption?: string;
}
export interface WhiteboardScheduleSlot {
    time: string;
    label: string;
    dose: string;
    note?: string;
    accent?: 'ember' | 'teal' | 'amber' | 'slate';
}
export interface WhiteboardScheduleSpec {
    title: string;
    subtitle?: string;
    slots: WhiteboardScheduleSlot[];
}
export interface WhiteboardStepItem {
    title: string;
    detail: string;
    tag?: string;
}
export interface WhiteboardStepsSpec {
    title: string;
    subtitle?: string;
    steps: WhiteboardStepItem[];
}
export interface WhiteboardDiagramSpec {
    title: string;
    subtitle?: string;
    svg: string;
    caption?: string;
}
export type WhiteboardBlock = {
    id: string;
    kind: 'gauge';
    spec: WhiteboardGaugeSpec;
} | {
    id: string;
    kind: 'schedule';
    spec: WhiteboardScheduleSpec;
} | {
    id: string;
    kind: 'steps';
    spec: WhiteboardStepsSpec;
} | {
    id: string;
    kind: 'diagram';
    spec: WhiteboardDiagramSpec;
} | {
    id: string;
    kind: 'animated-flow';
    spec: AnimatedFlowSpec;
} | {
    id: string;
    kind: 'scene-3d';
    spec: Scene3DSpec;
} | {
    id: string;
    kind: 'sketch';
    spec: SketchBoardSpec;
} | {
    id: string;
    kind: 'sandbox';
    spec: SandboxSpec;
} | {
    id: string;
    kind: 'pending';
    spec: {
        title: string;
        firstFact: string;
        generation: number;
    };
};
export declare function escapeHtml(raw: string): string;
/**
 * Pure allowlist sanitizer for AI-generated SVG diagrams.
 * Safe in both browser and Node (unit-testable without jsdom).
 */
export declare function sanitizeWhiteboardSvg(rawSvg: string): string;
export type WhiteboardLifecycleEvent = 'open' | 'close' | 'clear' | 'destroy' | 'direct-draw';
export declare class WebWhiteboard implements WhiteboardVisualPort {
    private readonly backdrop;
    private readonly panel;
    private readonly titleEl;
    private readonly bodyEl;
    private blocks;
    private openState;
    private destroyed;
    private seq;
    private readonly registry;
    private readonly visualListeners;
    private readonly lifecycleListeners;
    private readonly onStateChange?;
    constructor(opts?: {
        container?: HTMLElement;
        onStateChange?: (open: boolean) => void;
    });
    private wireSwipeDismiss;
    private emitLifecycle;
    onLifecycle(listener: (ev: WhiteboardLifecycleEvent) => void): () => void;
    private renderEmpty;
    private ensureBodyReady;
    private makeSnapshot;
    private emitSnapshot;
    private renderInkLayer;
    private applyInkCommand;
    private countLiveSandboxes;
    private createVisualStage;
    private mountRichEntry;
    private snapshotAndDisposeForClose;
    private remountSuspendedEntries;
    open(title?: string): void;
    openInstant(title?: string): void;
    close(): void;
    toggle(): boolean;
    isOpen(): boolean;
    pauseAllPlayback(): void;
    private disposeAllRegistryEntries;
    clear(): void;
    getBlocks(): WhiteboardBlock[];
    subscribe(listener: (snapshot: VisualSnapshot) => void): () => void;
    private resolveEntry;
    getSnapshot(blockId?: string): VisualSnapshot | null;
    apply(rawCommand: VisualCommand, blockId?: string): Promise<ControlResult>;
    createPendingVisual(opts: {
        title: string;
        firstFact: string;
        generation: number;
    }): string;
    commitPendingVisual(blockId: string, generation: number, artifact: VisualArtifact, opts?: {
        onSandboxReady?: () => void;
    }): {
        ok: true;
        revision: number;
    } | {
        ok: false;
        code: 'stale' | 'not_found' | 'limit' | 'invalid_args';
    };
    failPendingVisual(blockId: string, generation: number, message: string, onRetry: () => void): boolean;
    removeBlock(blockId: string): boolean;
    drawGauge(spec: WhiteboardGaugeSpec): string;
    drawSchedule(spec: WhiteboardScheduleSpec): string;
    drawSteps(spec: WhiteboardStepsSpec): string;
    drawDiagram(spec: WhiteboardDiagramSpec): string;
    drawSketchBoard(rawSpec: SketchBoardSpec, opts?: {
        startProgressive?: boolean;
        generation?: number;
        fromDirector?: boolean;
    }): string;
    drawAnimatedFlow(spec: AnimatedFlowSpec, opts?: {
        generation?: number;
        fromDirector?: boolean;
    }): string;
    draw3DScene(spec: Scene3DSpec, opts?: {
        generation?: number;
        fromDirector?: boolean;
    }): string;
    drawSandbox(spec: SandboxSpec, opts?: {
        generation?: number;
        fromDirector?: boolean;
        onReady?: () => void;
    }): string;
    destroy(): void;
}
//# sourceMappingURL=whiteboard.d.ts.map