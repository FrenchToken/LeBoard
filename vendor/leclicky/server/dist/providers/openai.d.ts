import type { ModelRunRequest, ModelRunResult, OpenAIProviderConfig, RealtimeSessionRequest, RealtimeSessionResult, SpeakLang, SpeakRequest, StreamChatRequest, StreamChatResult } from '../types.js';
/** Default fast interactive Responses model (benchmarked live for lowest TTFT + tool-calling latency). */
export declare const DEFAULT_STREAM_CHAT_MODEL = "gpt-6-luna";
/** Canonical OpenAI Realtime models supported for voice/video WebRTC sessions. */
export declare const OPENAI_REALTIME_MODELS: readonly ["gpt-realtime-2.1", "gpt-realtime-2.1-mini", "gpt-realtime", "gpt-realtime-mini", "gpt-4o-realtime-preview", "gpt-4o-mini-realtime-preview"];
export type KnownOpenAIRealtimeModel = (typeof OPENAI_REALTIME_MODELS)[number];
/**
 * Validates that a requested Realtime model override is either in the canonical allowlist
 * or matches a strict OpenAI Realtime model identifier pattern.
 */
export declare function isValidRealtimeModel(model: string): boolean;
export declare function detectSpeakLang(text: string, fallback?: SpeakLang): SpeakLang;
export declare function plainForSpeech(raw: string): string;
export declare function splitSpeechChunks(text: string, maxChars?: number): string[];
export declare function isOpenAIReady(config: OpenAIProviderConfig, overrideKey?: string): boolean;
/**
 * Mints a short-lived OpenAI Realtime ephemeral client secret (`POST /v1/realtime/client_secrets`).
 * Supports both voice-guide WebRTC (`mode: 'voice'`) and hands-free camera AR (`mode: 'video'`).
 */
export declare function mintRealtimeSession(config: OpenAIProviderConfig, req?: RealtimeSessionRequest, fetchImpl?: typeof fetch): Promise<RealtimeSessionResult>;
export { mintRealtimeSession as createOpenAIRealtimeSession };
export interface SpeakResponseResult {
    response: Response;
    cache: 'hit' | 'miss' | 'disabled';
    model: string;
    voice: string;
    lang: SpeakLang;
}
/**
 * Streams `audio/mpeg` from OpenAI TTS with optional SHA-256 disk cache.
 * Returns a standard Web `Response` ready to return from Next.js App Router, Hono, or Node HTTP.
 */
export declare function speakText(config: OpenAIProviderConfig, req: SpeakRequest, fetchImpl?: typeof fetch): Promise<SpeakResponseResult>;
/**
 * Transcribes an audio Blob using `POST /v1/audio/transcriptions`.
 */
export declare function transcribeAudio(config: OpenAIProviderConfig, file: Blob, opts?: {
    filename?: string;
    language?: SpeakLang;
    prompt?: string;
    apiKey?: string;
}, fetchImpl?: typeof fetch): Promise<string>;
/**
 * Runs a text / multimodal / web-search prompt via OpenAI Responses API (`POST /v1/responses`).
 */
export declare function runOpenAIResponses(config: OpenAIProviderConfig, req: ModelRunRequest, fetchImpl?: typeof fetch): Promise<ModelRunResult>;
/**
 * Streams an OpenAI Responses API turn (`POST .../v1/responses` with `stream: true`)
 * with native function calling, multi-turn `input` items, `previous_response_id`,
 * robust SSE frame buffering across arbitrary UTF-8 chunk splits, and `AbortSignal` propagation.
 */
export declare function streamOpenAIResponses(req: StreamChatRequest, fetchImpl?: typeof fetch): Promise<StreamChatResult>;
//# sourceMappingURL=openai.d.ts.map