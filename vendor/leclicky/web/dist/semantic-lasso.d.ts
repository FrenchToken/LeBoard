/**
 * Semantic Lasso (`pixel -> obsId[]` in 0 ms)
 *
 * Deterministic client-side geometry resolver that maps a freehand lasso stroke
 * or click onto structured observation IDs (`data-obs-id`) in charts, grids,
 * and interactive figures — without relying on slow VLM screenshot parsing.
 */
export interface LassoPoint {
    x: number;
    y: number;
}
export interface LassoRect {
    left: number;
    top: number;
    right: number;
    bottom: number;
}
export interface SemanticObsTarget {
    obsId: string;
    key?: string;
    label?: string;
    series?: string;
    dataVersion?: string;
    rect: LassoRect;
    meta?: Record<string, string | number>;
}
export interface SemanticLassoResult {
    obsIds: string[];
    targets: SemanticObsTarget[];
    dataVersion: string | null;
    series: string | null;
    bounds: LassoRect | null;
    elapsedMs: number;
}
/** Standard ray-casting point-in-polygon check. */
export declare function pointInPolygon(pt: LassoPoint, polygon: readonly LassoPoint[]): boolean;
export declare function pointInRect(pt: LassoPoint, rect: LassoRect): boolean;
export declare function lassoBounds(points: readonly LassoPoint[]): LassoRect | null;
/**
 * Pure geometric hit-test: resolves every target whose center is enclosed by
 * the lasso polygon OR whose bounding box is touched/crossed by the stroke.
 * Preserves input order and deduplicates by `obsId`.
 */
export declare function resolveSemanticBoxHits(points: readonly LassoPoint[], targets: readonly SemanticObsTarget[]): SemanticLassoResult;
/**
 * Extracts `[data-obs-id]` targets from any DOM root (chart SVG, figure grid,
 * or BoardCanvas document) in coordinates relative to `stageEl`.
 */
export declare function collectSemanticDomTargets(stageEl: Element, selector?: string): SemanticObsTarget[];
/**
 * Convenience DOM hit-tester: resolves freehand lasso points in `stageEl` local
 * coordinates straight into `obsId[]` in 0 ms.
 */
export declare function resolveSemanticDomHits(points: readonly LassoPoint[], stageEl: Element, selector?: string): SemanticLassoResult;
//# sourceMappingURL=semantic-lasso.d.ts.map