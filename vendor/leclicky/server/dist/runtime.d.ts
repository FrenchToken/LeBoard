import { type ResolvedConfigMeta } from './config.js';
import { type EnsureLocalModelResult } from './providers/local.js';
import { type SpeakResponseResult } from './providers/openai.js';
import type { LeClickyServerConfig, LeClickyServerOverrides, ModelRunRequest, ModelRunResult, ModelsStatusReport, RealtimeSessionRequest, RealtimeSessionResult, SpeakLang, SpeakRequest, StreamChatRequest, StreamChatResult } from './types.js';
export interface LeClickyRuntime {
    readonly config: LeClickyServerConfig;
    readonly meta: ResolvedConfigMeta;
    readonly realtime: {
        isReady(apiKeyOverride?: string): boolean;
        mintSession(req?: RealtimeSessionRequest): Promise<RealtimeSessionResult>;
    };
    readonly tts: {
        speak(req: SpeakRequest): Promise<SpeakResponseResult>;
    };
    readonly stt: {
        transcribe(file: Blob, opts?: {
            filename?: string;
            language?: SpeakLang;
            prompt?: string;
            apiKey?: string;
        }): Promise<string>;
    };
    readonly models: {
        run(req: ModelRunRequest): Promise<ModelRunResult>;
        streamChat(req: StreamChatRequest): Promise<StreamChatResult>;
        status(): Promise<ModelsStatusReport>;
        ensureLocalWeights(model?: string, opts?: {
            pullIfMissing?: boolean;
            onProgress?: (status: string, completed?: number, total?: number) => void;
        }): Promise<EnsureLocalModelResult>;
    };
}
/**
 * Creates a shared LeClicky model & voice runtime.
 *
 * Works out of the box with LeClicky's built-in defaults (OpenAI Realtime/TTS,
 * local Antigravity Gemini account, local Ollama/vLLM open-source weights, Claude Code),
 * while letting any host app override its API key, model, voice, or default provider.
 */
export declare function createLeClickyRuntime(overrides?: LeClickyServerOverrides): LeClickyRuntime;
//# sourceMappingURL=runtime.d.ts.map