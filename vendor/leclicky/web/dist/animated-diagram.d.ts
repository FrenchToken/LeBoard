import type { AnimatedFlowAccent, AnimatedFlowEdge, AnimatedFlowLayout, AnimatedFlowNode, AnimatedFlowSpec, AnimatedFlowStep, VisualManifest } from '@leclicky/core/visual';
export type { AnimatedFlowAccent, AnimatedFlowEdge, AnimatedFlowLayout, AnimatedFlowNode, AnimatedFlowSpec, AnimatedFlowStep, };
export interface LayoutNode {
    node: AnimatedFlowNode;
    index: number;
    x: number;
    y: number;
    width: number;
    height: number;
    cx: number;
    cy: number;
    layer: number;
    accent: AnimatedFlowAccent;
}
export interface LayoutEdge {
    edge: AnimatedFlowEdge;
    index: number;
    path: string;
    midX: number;
    midY: number;
    accent: AnimatedFlowAccent;
    animated: boolean;
    dashed: boolean;
}
export interface LayoutGroup {
    name: string;
    x: number;
    y: number;
    width: number;
    height: number;
}
export interface AnimatedFlowLayoutResult {
    width: number;
    height: number;
    layout: AnimatedFlowLayout;
    nodes: LayoutNode[];
    edges: LayoutEdge[];
    groups: LayoutGroup[];
}
export interface AnimatedFlowRenderOptions {
    /** Zero-based step index into spec.steps for active/dimmed focus state. */
    activeStepIndex?: number | null;
    /** Optional deterministic prefix for SVG marker/filter IDs (helpful for tests & multiple instances). */
    instanceId?: string;
}
export interface AnimatedFlowController {
    setStep(index: number | null): void;
    next(): void;
    prev(): void;
    play(intervalMs?: number): void;
    pause(): void;
    replay(): void;
    getActiveStep(): number | null;
    isPlaying(): boolean;
    getManifest(): Extract<VisualManifest, {
        kind: 'flow';
    }>;
    onChange(listener: () => void): () => void;
    destroy(): void;
}
export declare function escapeFlowXml(raw: string): string;
/**
 * Pure deterministic layout engine for AnimatedFlowSpec.
 * Computes node bounding boxes, group frames, Bezier paths, and SVG canvas dimensions.
 */
export declare function layoutAnimatedFlow(spec: AnimatedFlowSpec): AnimatedFlowLayoutResult;
/**
 * Pure, zero-DOM, XSS-safe publication-grade animated SVG renderer for AnimatedFlowSpec.
 */
export declare function renderAnimatedFlowSvg(spec: AnimatedFlowSpec, options?: AnimatedFlowRenderOptions): string;
/**
 * Mounts an interactive animated flow diagram with optional step-through controls
 * ("Précédent", "Lecture auto", "Suivant") and replay button inside a host DOM container.
 */
export declare function mountAnimatedFlow(container: HTMLElement, spec: AnimatedFlowSpec): AnimatedFlowController;
//# sourceMappingURL=animated-diagram.d.ts.map