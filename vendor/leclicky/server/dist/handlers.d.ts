import type { LeClickyRuntime } from './runtime.js';
import type { RealtimeSessionRequest } from './types.js';
export type AuthorizeFn<TContext = unknown> = (req: Request, body: Record<string, unknown>) => Promise<{
    allowed: true;
    context?: TContext;
} | {
    allowed: false;
    status: number;
    error: string;
}> | {
    allowed: true;
    context?: TContext;
} | {
    allowed: false;
    status: number;
    error: string;
};
export interface RealtimeHandlerOptions<TContext = unknown> {
    mode?: 'voice' | 'video';
    authorize?: AuthorizeFn<TContext>;
    /** Dynamically build session options & extra JSON response fields (e.g. memoryBrief). */
    resolveSession?: (req: Request, body: Record<string, unknown>, context?: TContext) => Promise<{
        session?: RealtimeSessionRequest;
        extra?: Record<string, unknown>;
    }> | {
        session?: RealtimeSessionRequest;
        extra?: Record<string, unknown>;
    };
}
/**
 * Drop-in POST handler for `/api/web-guide/session` or `/api/video/session`.
 * Works natively in Next.js App Router (`export const POST = createRealtimeSessionHandler(runtime, ...)`).
 */
export declare function createRealtimeSessionHandler<TContext = unknown>(runtime: LeClickyRuntime, opts?: RealtimeHandlerOptions<TContext>): (req: Request) => Promise<Response>;
export interface SpeakHandlerOptions {
    voice?: string;
    model?: string;
    instructions?: string;
    useCache?: boolean;
    authorize?: AuthorizeFn;
}
/**
 * Drop-in GET + POST handler for `/api/voice/speak` (iOS Safari `<audio playsinline>` streaming + disk cache).
 */
export declare function createSpeakHandler(runtime: LeClickyRuntime, opts?: SpeakHandlerOptions): {
    GET(req: Request): Promise<Response>;
    POST(req: Request): Promise<Response>;
};
/**
 * Drop-in POST handler for `/api/leclicky/run` — exposes the unified model router
 * (Antigravity Gemini / OpenAI / Local Ollama & vLLM / Claude Code).
 */
export declare function createRunModelHandler(runtime: LeClickyRuntime, opts?: {
    authorize?: AuthorizeFn;
    defaultSystem?: string;
}): (req: Request) => Promise<Response>;
/**
 * Drop-in GET handler for `/api/leclicky/models` — reports readiness of all internal
 * LeClicky providers (OpenAI Realtime/TTS, Antigravity Gemini, Local Ollama/vLLM weights, Claude Code).
 */
export declare function createModelsStatusHandler(runtime: LeClickyRuntime, opts?: {
    authorize?: AuthorizeFn;
}): (req: Request) => Promise<Response>;
export interface VisualHandlerOptions<TContext = unknown> {
    authorize?: AuthorizeFn<TContext>;
    provider: 'antigravity' | 'openai' | 'local';
    fallbackProvider?: 'antigravity' | 'openai' | 'local';
    depth?: 'fast' | 'balanced' | 'deep';
    model?: string;
    timeoutMs?: number;
    maxConcurrent?: number;
}
/**
 * Drop-in POST handler for `/api/leclicky/visual` (System 2 strong-model visual explainer).
 * Enforces authorization before body parsing, media type, 8 KiB streamed body cap,
 * concurrency cap, fixed constrained prompt, 32 KiB artifact validation, and no-store responses.
 */
export declare function createVisualExplainerHandler<TContext = unknown>(runtime: LeClickyRuntime, options: VisualHandlerOptions<TContext>): (req: Request) => Promise<Response>;
//# sourceMappingURL=handlers.d.ts.map