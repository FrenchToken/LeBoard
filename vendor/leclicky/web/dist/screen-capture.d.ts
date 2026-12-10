import { type ViewportRect } from './dom-snapshot.js';
export interface CapturedScreenImage {
    dataUrl: string;
    width: number;
    height: number;
    bytes: number;
    elapsedMs: number;
    fingerprint: string;
}
export interface ScreenCaptureOptions {
    /** Maximum output width in pixels. Default: 720 (crisp text while staying light for WebRTC). */
    maxWidth?: number;
    /** Maximum dataUrl byte budget for WebRTC DataChannel safety. Default: 52000. */
    maxBytes?: number;
    /** Whether to include the OpenClicky whiteboard if open. Default: true. */
    includeWhiteboard?: boolean;
    /** Whether to include active OpenClicky focus highlights. Default: false. */
    includeMarks?: boolean;
    crop?: ViewportRect;
}
/**
 * Renders the currently visible viewport DOM onto an offscreen canvas and encodes a compact JPEG data URL
 * ready for OpenAI Realtime `conversation.item.create` (`input_image`).
 */
export declare function captureViewportJpeg(options?: ScreenCaptureOptions): Promise<CapturedScreenImage | null>;
export declare function encodeCanvasJpeg(canvas: HTMLCanvasElement, maxBytes?: number, quality?: number): Promise<string | undefined>;
/** One JPEG encode supplies both the upload and its data URL. The budget includes base64 overhead. */
export declare function encodeCanvasJpegWithBlob(canvas: HTMLCanvasElement, maxBytes: number, quality: number): Promise<{
    dataUrl: string;
    blob: Blob;
} | undefined>;
//# sourceMappingURL=screen-capture.d.ts.map