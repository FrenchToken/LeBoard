export type VisualKind = 'sketch' | 'flow' | '3d' | 'sandbox';
export type AnimatedFlowAccent = 'blue' | 'teal' | 'ember' | 'violet' | 'live';
export type AnimatedFlowLayout = 'horizontal' | 'vertical' | 'radial';
export interface AnimatedFlowNode {
    id: string;
    label: string;
    sublabel?: string;
    badge?: string;
    accent?: AnimatedFlowAccent;
    group?: string;
}
export interface AnimatedFlowEdge {
    from: string;
    to: string;
    label?: string;
    animated?: boolean;
    dashed?: boolean;
}
export interface AnimatedFlowStep {
    highlightNodes: string[];
    caption: string;
}
export interface AnimatedFlowSpec {
    title: string;
    subtitle?: string;
    layout?: AnimatedFlowLayout;
    nodes: AnimatedFlowNode[];
    edges: AnimatedFlowEdge[];
    steps?: AnimatedFlowStep[];
    caption?: string;
}
export type Vec3 = [number, number, number];
export type Scene3DObjectKind = 'box' | 'cube' | 'sphere' | 'plane' | 'cylinder' | 'vector' | 'grid' | 'axes';
export interface Scene3DCamera {
    yaw?: number;
    pitch?: number;
    zoom?: number;
    autoRotate?: boolean;
}
export interface Scene3DCameraState {
    yaw: number;
    pitch: number;
    zoom: number;
    autoRotate: boolean;
}
export interface Scene3DPreset {
    label: string;
    yaw: number;
    pitch: number;
    zoom?: number;
}
export interface Scene3DObject {
    id: string;
    kind: Scene3DObjectKind;
    pos: Vec3;
    size?: Vec3;
    to?: Vec3;
    color?: string;
    opacity?: number;
    label?: string;
    wireframe?: boolean;
}
export interface Scene3DSpec {
    title: string;
    subtitle?: string;
    caption?: string;
    camera?: Scene3DCamera;
    presets?: Scene3DPreset[];
    objects: Scene3DObject[];
}
export type SandboxControl = {
    kind: 'range';
    id: string;
    label: string;
    min: number;
    max: number;
    step: number;
    initial: number;
} | {
    kind: 'toggle';
    id: string;
    label: string;
    initial: boolean;
};
export type Scalar = number | {
    control: string;
    scale: number;
    offset: number;
};
export type SandboxMark = {
    kind: 'point';
    id: string;
    x: Scalar;
    y: Scalar;
    label: string;
} | {
    kind: 'line';
    id: string;
    x1: Scalar;
    y1: Scalar;
    x2: Scalar;
    y2: Scalar;
} | {
    kind: 'bar';
    id: string;
    x: Scalar;
    y: Scalar;
    w: Scalar;
    h: Scalar;
};
export interface SandboxStep {
    caption: string;
    highlightIds: string[];
}
export interface SandboxSpec {
    title: string;
    description: string;
    controls: SandboxControl[];
    marks: SandboxMark[];
    steps: SandboxStep[];
}
export interface SandboxEnvelope<T> {
    version: 1;
    channel: string;
    generation: number;
    seq: number;
    payload: T;
}
export type SketchLayout = 'story' | 'table' | 'split' | 'canvas';
export type SketchAccent = 'ink' | 'blue' | 'teal' | 'amber' | 'coral' | 'violet';
export type SketchIcon = 'teacher' | 'student' | 'brain' | 'spark' | 'shuffle' | 'scale' | 'filter' | 'chart' | 'layers' | 'chip' | 'lock' | 'clock' | 'target' | 'check' | 'cross' | 'warning' | 'code' | 'database' | 'person' | 'cycle' | 'book' | 'flask' | 'rocket' | 'eye';
export interface SketchBeat {
    id: string;
    title: string;
    caption?: string;
    icon?: SketchIcon;
    badge?: string;
    accent?: SketchAccent;
    highlight?: string;
    arrowLabel?: string;
}
export interface SketchTableRow {
    id: string;
    cells: string[];
    badge?: 'check' | 'cross' | 'warn' | 'star';
    highlight?: boolean;
}
export interface SketchTable {
    headers: string[];
    rows: SketchTableRow[];
}
export interface SketchSplit {
    leftTitle: string;
    leftIcon?: SketchIcon;
    leftPoints: string[];
    rightTitle: string;
    rightIcon?: SketchIcon;
    rightPoints: string[];
    verdict?: string;
}
export interface SketchBoardSpec {
    title: string;
    subtitle?: string;
    layout: SketchLayout;
    beats?: SketchBeat[];
    table?: SketchTable;
    split?: SketchSplit;
    callout?: string;
    footer?: string;
}
export interface VisualBrief {
    title: string;
    firstFact: string;
    goal: string;
    prefer: VisualKind | 'auto';
}
export interface VisualRequest {
    version: 1;
    requestId: string;
    generation: number;
    brief: VisualBrief;
}
export type VisualArtifact = {
    kind: 'sketch';
    spec: SketchBoardSpec;
} | {
    kind: 'flow';
    spec: AnimatedFlowSpec;
} | {
    kind: '3d';
    spec: Scene3DSpec;
} | {
    kind: 'sandbox';
    spec: SandboxSpec;
};
export interface VisualResponse {
    version: 1;
    requestId: string;
    generation: number;
    artifact: VisualArtifact;
}
export type FlowCommand = {
    op: 'focus';
    index: number | null;
} | {
    op: 'next' | 'prev' | 'pause' | 'replay';
} | {
    op: 'play';
    intervalMs?: number;
};
export type SceneCommand = {
    op: 'focus';
    objectId: string;
} | {
    op: 'highlight';
    objectIds: string[];
} | {
    op: 'orbit';
    yaw: number;
    pitch: number;
    zoom?: number;
} | {
    op: 'preset';
    index: number;
} | {
    op: 'autoRotate';
    enabled: boolean;
};
export type InkCommand = {
    op: 'stroke';
    id: string;
    points: [number, number][];
} | {
    op: 'append';
    id: string;
    points: [number, number][];
} | {
    op: 'annotate';
    id: string;
    at: [number, number];
    text: string;
} | {
    op: 'clear';
    id?: string;
};
export type SandboxCommand = {
    op: 'setState';
    id: string;
    value: number | boolean;
} | {
    op: 'highlight';
    id: string | null;
} | {
    op: 'step';
    index: number;
};
export type SketchCommand = {
    op: 'focus';
    index: number | null;
} | {
    op: 'next' | 'prev' | 'play' | 'pause' | 'replay' | 'revealAll';
} | {
    op: 'addBeat';
    beat: SketchBeat;
} | {
    op: 'addRow';
    cells: string[];
    badge?: 'check' | 'cross' | 'warn' | 'star';
    highlight?: boolean;
} | {
    op: 'setCallout';
    text: string;
};
export type VisualCommand = {
    kind: 'sketch';
    command: SketchCommand;
} | {
    kind: 'flow';
    command: FlowCommand;
} | {
    kind: '3d';
    command: SceneCommand;
} | {
    kind: 'ink';
    command: InkCommand;
} | {
    kind: 'sandbox';
    command: SandboxCommand;
};
export type VisualManifest = {
    kind: 'sketch';
    layout: SketchLayout;
    beats: {
        id: string;
        title: string;
    }[];
    rowCount: number;
    activeIndex: number | null;
    revealedCount: number;
    playing: boolean;
} | {
    kind: 'flow';
    nodes: {
        id: string;
        label: string;
    }[];
    steps: AnimatedFlowStep[];
    activeStep: number | null;
    playing: boolean;
} | {
    kind: '3d';
    objects: {
        id: string;
        label?: string;
    }[];
    presets: Scene3DPreset[];
    camera: Scene3DCameraState;
    focusedId: string | null;
    highlightedIds: string[];
} | {
    kind: 'sandbox';
    controls: SandboxControl[];
    steps: string[];
    values: Record<string, number | boolean>;
    activeStep: number | null;
    highlightedId: string | null;
};
export interface VisualSnapshot {
    blockId: string;
    generation: number;
    revision: number;
    manifest: VisualManifest;
}
export type ControlErrorCode = 'closed' | 'not_found' | 'wrong_kind' | 'not_ready' | 'invalid_args' | 'stale' | 'limit';
export type ControlResult = {
    ok: true;
    blockId: string;
    revision: number;
} | {
    ok: false;
    code: ControlErrorCode;
    error?: string;
};
export interface WhiteboardVisualPort {
    apply(command: VisualCommand, blockId?: string): Promise<ControlResult>;
    getSnapshot(blockId?: string): VisualSnapshot | null;
    subscribe(listener: (snapshot: VisualSnapshot) => void): () => void;
}
export declare const VISUAL_LIMITS: {
    readonly maxRequestBytes: number;
    readonly maxArtifactBytes: number;
    readonly maxTitleChars: 100;
    readonly maxFirstFactChars: 240;
    readonly maxGoalChars: 1600;
    readonly maxRequestIdChars: 128;
    readonly maxSketchBeats: 8;
    readonly maxSketchCols: 5;
    readonly maxSketchRows: 10;
    readonly maxSketchSplitPoints: 6;
    readonly maxFlowNodes: 24;
    readonly maxFlowEdges: 48;
    readonly maxFlowSteps: 12;
    readonly maxSceneObjects: 32;
    readonly maxScenePresets: 8;
    readonly maxSandboxControls: 12;
    readonly maxSandboxMarks: 64;
    readonly maxSandboxSteps: 12;
    readonly maxLiveSandboxes: 4;
    readonly maxInkStrokesPerBlock: 32;
    readonly maxInkPointsPerStroke: 128;
    readonly maxInkAnnotationsPerBlock: 24;
    readonly maxInkTextChars: 80;
    readonly minSceneSize: 0.01;
    readonly maxSceneSize: 50;
    readonly maxSceneCoord: 100;
};
export declare const SAFE_ID_RE: RegExp;
export declare const HEX_COLOR_RE: RegExp;
export type ValidationResult<T> = {
    ok: true;
    value: T;
} | {
    ok: false;
    error: string;
};
export declare function isSafeId(v: unknown): v is string;
export declare function isValidColor(v: unknown): v is string;
export declare function utf8ByteLength(str: string): number;
export declare function validateVisualBrief(raw: unknown): ValidationResult<VisualBrief>;
export declare function validateVisualRequest(raw: unknown): ValidationResult<VisualRequest>;
export declare function validateAnimatedFlowSpec(raw: unknown): ValidationResult<AnimatedFlowSpec>;
export declare function validateScene3DSpec(raw: unknown): ValidationResult<Scene3DSpec>;
export declare function isOnRangeGrid(min: number, max: number, step: number, value: number): boolean;
export declare function validateSandboxSpec(raw: unknown): ValidationResult<SandboxSpec>;
export declare function validateSketchBoardSpec(raw: unknown): ValidationResult<SketchBoardSpec>;
export declare function validateVisualArtifact(raw: unknown, expectedKind?: VisualKind | 'auto'): ValidationResult<VisualArtifact>;
export declare function validateVisualResponse(raw: unknown, expectedKind?: VisualKind | 'auto'): ValidationResult<VisualResponse>;
export declare function validateVisualCommand(raw: unknown): ValidationResult<VisualCommand>;
//# sourceMappingURL=visual.d.ts.map