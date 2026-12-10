import type { ViewportRect } from './dom-snapshot.js';
export interface InkPoint {
    x: number;
    y: number;
}
export declare function polygonHitsRect(polygon: readonly InkPoint[], rect: ViewportRect): boolean;
export declare function selectionBounds(points: readonly InkPoint[], padding?: number): ViewportRect;
export declare class UserDraw {
    readonly canvas: HTMLCanvasElement;
    private readonly onStroke;
    private pointer;
    private ink;
    private readonly strokes;
    private enabled;
    constructor(canvas: HTMLCanvasElement, onStroke: (points: readonly InkPoint[]) => void);
    setPenMode(on: boolean): void;
    private start;
    private move;
    private end;
    private cancel;
    private release;
    private render;
    undo(): void;
    clear(): void;
    destroy(): void;
}
//# sourceMappingURL=user-draw.d.ts.map