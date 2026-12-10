import type { Scene3DCamera, Scene3DCameraState, Scene3DObject, Scene3DObjectKind, Scene3DPreset, Scene3DSpec, Vec3, VisualManifest } from '@leclicky/core/visual';
export type { Scene3DCamera, Scene3DCameraState, Scene3DObject, Scene3DObjectKind, Scene3DPreset, Scene3DSpec, Vec3, };
export interface ProjectionOptions {
    width?: number;
    height?: number;
    yaw?: number;
    pitch?: number;
    zoom?: number;
    fov?: number;
    cameraDistance?: number;
}
export interface ProjectedPoint3D {
    x: number;
    y: number;
    depth: number;
    scale: number;
    visible: boolean;
}
export interface Face3D {
    id: string;
    objectId: string;
    vertices: Vec3[];
    normal: Vec3;
    color: string;
    opacity: number;
    wireframe?: boolean;
    strokeColor?: string;
    strokeWidth?: number;
    primitive?: 'polygon' | 'line' | 'vector';
}
export interface BoxFaceOptions {
    objectId?: string;
    color?: string;
    opacity?: number;
    wireframe?: boolean;
}
export interface Scene3DSvgOptions {
    width?: number;
    height?: number;
    yaw?: number;
    pitch?: number;
    zoom?: number;
    theme?: 'light' | 'dark';
    focusedId?: string | null;
    highlightedIds?: string[];
}
export interface Scene3DController {
    setCamera(partial: Partial<Scene3DCameraState>): void;
    animateToPreset(preset: Scene3DPreset, durationMs?: number): void;
    setAutoRotate(enabled: boolean): void;
    focusObject(objectId: string): boolean;
    setHighlights(objectIds: string[]): boolean;
    getCamera(): Scene3DCameraState;
    getPresets(): Scene3DPreset[];
    getFocusedId(): string | null;
    getHighlightedIds(): string[];
    getManifest(): Extract<VisualManifest, {
        kind: '3d';
    }>;
    onChange(listener: () => void): () => void;
    renderNow(): void;
    destroy(): void;
}
/**
 * Pure right-handed 3D orbit rotation (Y-axis yaw followed by X-axis pitch).
 * Strictly preserves Euclidean vector norm ||p||.
 */
export declare function rotatePoint3D(point: Vec3, yaw: number, pitch: number): Vec3;
/**
 * Projects a world-space 3D point into 2D viewport coordinates using perspective projection.
 * Camera looks along -Z from +cameraDistance, so larger `depth` is closer to the viewer.
 */
export declare function projectPoint3D(point: Vec3, options?: ProjectionOptions): ProjectedPoint3D;
/**
 * Builds the 6 oriented quad faces of an axis-aligned 3D box/cube with outward normals.
 */
export declare function buildBoxFaces(center: Vec3, size: Vec3, options?: BoxFaceOptions): Face3D[];
/**
 * Pure Painter's algorithm depth sorter: orders drawables strictly back-to-front
 * (smallest / furthest depth first, largest / closest depth last) without mutating input.
 */
export declare function sortFacesByDepth<T extends {
    depth: number;
}>(faces: readonly T[]): T[];
/**
 * Pure, zero-DOM, 100% Node-testable SVG renderer for Scene3DSpec.
 * Produces crisp Painter-sorted shaded 3D geometry and screen-projected labels.
 */
export declare function renderScene3DToSvg(spec: Scene3DSpec, options?: Scene3DSvgOptions): string;
/**
 * Mounts an interactive 3D explainer viewport inside a DOM container with
 * drag-to-orbit, wheel zoom, animated camera presets, focus/highlight, auto-orbit toggle, and dark/light harmony.
 */
export declare function mountInteractiveScene3D(container: HTMLElement, spec: Scene3DSpec): Scene3DController;
//# sourceMappingURL=scene-3d.d.ts.map