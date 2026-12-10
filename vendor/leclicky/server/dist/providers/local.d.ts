import type { LocalModelProviderConfig, LocalModelWeight, ModelRunRequest, ModelRunResult } from '../types.js';
export interface LocalRuntimeCheck {
    ready: boolean;
    ollama: {
        baseUrl: string;
        reachable: boolean;
        models: LocalModelWeight[];
    };
    vllm: {
        baseUrl: string;
        reachable: boolean;
        models: LocalModelWeight[];
    };
}
export interface EnsureLocalModelResult {
    ready: boolean;
    backend: 'ollama' | 'vllm' | 'none';
    model: string;
    pulled: boolean;
    message: string;
}
/**
 * Checks locally running open-source model servers (Ollama + vLLM / llama.cpp / MLX)
 * and lists all currently loaded / available model weights.
 */
export declare function checkLocalRuntime(config: LocalModelProviderConfig, fetchImpl?: typeof fetch): Promise<LocalRuntimeCheck>;
/**
 * Ensures an open-source model's weights are loaded locally.
 * - If already present in Ollama or vLLM, returns immediately (`ready: true, pulled: false`).
 * - If missing and `pullIfMissing: true` with Ollama reachable, downloads weights via `POST /api/pull`.
 */
export declare function ensureLocalModel(config: LocalModelProviderConfig, model?: string, opts?: {
    pullIfMissing?: boolean;
    onProgress?: (status: string, completed?: number, total?: number) => void;
    fetchImpl?: typeof fetch;
}): Promise<EnsureLocalModelResult>;
/**
 * Runs a text or multimodal prompt against a local OpenAI-compatible open-source runtime
 * (Ollama `/v1/chat/completions` or vLLM / llama.cpp / MLX `/v1/chat/completions`).
 */
export declare function runLocalModel(config: LocalModelProviderConfig, req: ModelRunRequest, fetchImpl?: typeof fetch): Promise<ModelRunResult>;
//# sourceMappingURL=local.d.ts.map