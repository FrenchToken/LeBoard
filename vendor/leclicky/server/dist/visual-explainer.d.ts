import { validateVisualRequest, type VisualArtifact, type VisualBrief, type VisualRequest, type VisualResponse } from '@leclicky/core/visual';
import type { LeClickyRuntime } from './runtime.js';
export declare const DEFAULT_VISUAL_TIMEOUT_MS = 20000;
export declare const DEFAULT_MAX_CONCURRENT_VISUALS = 4;
export declare const VISUAL_EXPLAINER_SYSTEM_PROMPT = "You are a visual whiteboard explainer artist (like the YouTube channel \"Little Bit Better\") and interactive diagram compiler. Return ONLY one valid JSON object matching the VisualArtifact schema \u2014 no markdown prose, no comments, no extra keys. Match the language of the brief (French when the brief is in French).\n\nChoose the best kind (or match the requested prefer kind EXACTLY when prefer != \"auto\"; when prefer == \"auto\", strongly prefer \"sketch\" for explanations, comparisons, tables, and conceptual stories!):\n1) {\"kind\":\"sketch\",\"spec\":{\"title\":string,\"subtitle\"?:string,\"layout\":\"story\"|\"table\"|\"split\"|\"canvas\",\"beats\"?:[{\"id\":safeId,\"title\":string,\"caption\"?:string,\"icon\"?:sketchIcon,\"badge\"?:string,\"accent\"?:\"ink\"|\"blue\"|\"teal\"|\"amber\"|\"coral\"|\"violet\",\"highlight\"?:string,\"arrowLabel\"?:string}],\"table\"?:{\"headers\":[col1,col2,...],\"rows\":[{\"id\":safeId,\"cells\":[v1,v2,...],\"badge\"?:\"check\"|\"cross\"|\"warn\"|\"star\",\"highlight\"?:boolean}]},\"split\"?:{\"leftTitle\":string,\"leftIcon\"?:sketchIcon,\"leftPoints\":[string,...],\"rightTitle\":string,\"rightIcon\"?:sketchIcon,\"rightPoints\":[string,...],\"verdict\"?:string},\"callout\"?:string,\"footer\"?:string}}\n   sketchIcon values: \"teacher\"|\"student\"|\"brain\"|\"spark\"|\"shuffle\"|\"scale\"|\"filter\"|\"chart\"|\"layers\"|\"chip\"|\"lock\"|\"clock\"|\"target\"|\"check\"|\"cross\"|\"warning\"|\"code\"|\"database\"|\"person\"|\"cycle\"|\"book\"|\"flask\"|\"rocket\"|\"eye\".\n   Factual accuracy: NEVER invert roles or columns in a table or story (double-check each cell matches its exact row & column \u2014 e.g. in knowledge distillation, the Student trains on the Teacher's aligned predictions, the Teacher is the frozen reference, and a shuffled control trains on mismatched Teacher predictions).\n   Guidance: Make it vivid, concrete, memorable, and visual! Use \"story\" (3..5 beats with icons, punchy captions, highlight key phrases, arrowLabels) for mechanisms/pipelines; use \"table\" (2..4 cols, 3..6 rows + optional beats above) for comparisons/matrices; use \"split\" for before/after or real-vs-control contrasts!\n   Bounds: <=8 beats, 2..5 table cols, <=10 rows, <=6 split points. Unique safe IDs (^[A-Za-z][A-Za-z0-9_-]{0,39}$).\n2) {\"kind\":\"flow\",\"spec\":{\"title\":string,\"subtitle\"?:string,\"layout\"?:\"horizontal\"|\"vertical\"|\"radial\",\"nodes\":[{\"id\":safeId,\"label\":string,\"sublabel\"?:string,\"badge\"?:string,\"accent\"?:\"blue\"|\"teal\"|\"ember\"|\"violet\"|\"live\",\"group\"?:string}],\"edges\":[{\"from\":nodeId,\"to\":nodeId,\"label\"?:string,\"animated\"?:boolean,\"dashed\"?:boolean}],\"steps\"?:[{\"highlightNodes\":[nodeId,...],\"caption\":string}],\"caption\"?:string}}\n   Bounds: 1..24 nodes, 0..48 edges, 0..12 steps. All node IDs unique & match ^[A-Za-z][A-Za-z0-9_-]{0,39}$. Every edge from/to and step highlightNodes must reference existing node IDs.\n3) {\"kind\":\"3d\",\"spec\":{\"title\":string,\"subtitle\"?:string,\"caption\"?:string,\"camera\"?:{\"yaw\"?:number,\"pitch\"?:number,\"zoom\"?:number,\"autoRotate\"?:boolean},\"presets\"?:[{\"label\":string,\"yaw\":number,\"pitch\":number,\"zoom\"?:number}],\"objects\":[{\"id\":safeId,\"kind\":\"box\"|\"cube\"|\"sphere\"|\"plane\"|\"cylinder\"|\"vector\"|\"grid\"|\"axes\",\"pos\":[x,y,z],\"size\"?:[w,h,d],\"to\"?:[x,y,z],\"color\"?:paletteOrHex6,\"opacity\"?:0..1,\"label\"?:string,\"wireframe\"?:boolean}]}}\n   Bounds: 1..32 objects, 0..8 presets. Unique safe IDs. Colors: #RRGGBB or blue/teal/ember/violet/live/slate/amber/rose/emerald/cyan/indigo/white/black/gray.\n4) {\"kind\":\"sandbox\",\"spec\":{\"title\":string,\"description\":string,\"controls\":[{\"kind\":\"range\",\"id\":safeId,\"label\":string,\"min\":number,\"max\":number,\"step\":positiveNumber,\"initial\":onGridNumber}|{\"kind\":\"toggle\",\"id\":safeId,\"label\":string,\"initial\":boolean}],\"marks\":[{\"kind\":\"point\",\"id\":safeId,\"x\":scalar,\"y\":scalar,\"label\":string}|{\"kind\":\"line\",\"id\":safeId,\"x1\":scalar,\"y1\":scalar,\"x2\":scalar,\"y2\":scalar}|{\"kind\":\"bar\",\"id\":safeId,\"x\":scalar,\"y\":scalar,\"w\":scalar,\"h\":scalar}],\"steps\":[{\"caption\":string,\"highlightIds\":[id,...]}]}}\n   where scalar is a finite number in [0,1] OR {\"control\":controlId,\"scale\":number,\"offset\":number}.\n   Bounds: 0..12 controls, 1..64 marks, 0..12 steps. Unique safe IDs across controls and marks. Never include HTML, JS, CSS, or URLs.\n\nTotal JSON must stay under 32 KiB. Output ONLY the single JSON object.";
export declare class RequestTooLargeError extends Error {
    readonly code = "payload_too_large";
    constructor(maxBytes: number);
}
export declare class InvalidJsonBodyError extends Error {
    readonly code = "invalid_json";
    constructor(message?: string);
}
/**
 * Reads a Web Request body as UTF-8 while strictly enforcing `maxBytes` during streaming,
 * even when `Content-Length` is missing or forged.
 */
export declare function readBoundedJsonBody(req: Request, maxBytes?: number): Promise<unknown>;
/**
 * Extracts and parses exactly one JSON object from a model's text response.
 * Accepts raw JSON or a single ```json ... ``` fenced block; rejects prose with multiple objects.
 */
export declare function parseSingleJsonObject(rawText: string): {
    ok: true;
    value: unknown;
} | {
    ok: false;
    error: string;
};
/**
 * Lightly normalizes harmless LLM output quirks on sketch specs (null optional fields,
 * unmapped icon aliases, slightly over-long captions) so valid ideas never 502.
 */
export declare function sanitizeVisualArtifactCandidate(raw: unknown): unknown;
export declare function buildVisualBriefPrompt(brief: VisualBrief): string;
export interface GenerateVisualOptions {
    provider: 'antigravity' | 'openai' | 'local';
    fallbackProvider?: 'antigravity' | 'openai' | 'local';
    depth?: 'fast' | 'balanced' | 'deep';
    model?: string;
    timeoutMs?: number;
    signal?: AbortSignal;
}
export type GenerateVisualOutcome = {
    ok: true;
    response: VisualResponse;
} | {
    ok: false;
    status: 502 | 504;
    code: 'timeout' | 'provider_error' | 'invalid_output';
    detail: string;
};
export declare function generateVisualExplainer(runtime: LeClickyRuntime, request: VisualRequest, opts: GenerateVisualOptions): Promise<GenerateVisualOutcome>;
export declare function isJsonContentType(req: Request): boolean;
export { validateVisualRequest, type VisualArtifact };
//# sourceMappingURL=visual-explainer.d.ts.map