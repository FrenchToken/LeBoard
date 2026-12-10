import type { LeClickyServerConfig, LeClickyServerOverrides } from './types.js';
export interface ResolvedConfigMeta {
    configDir: string;
    openAIKeySource: 'override' | 'env' | 'leclicky-config' | 'none';
}
export interface LoadedServerConfig {
    config: LeClickyServerConfig;
    meta: ResolvedConfigMeta;
}
/**
 * Resolves LeClicky server configuration with clean precedence:
 *   1. Host app overrides passed to `createLeClickyRuntime(overrides)`
 *   2. Host app environment variables (`process.env`)
 *   3. Shared personal config (`~/.leclicky/config.json` & `~/.leclicky/.env`)
 *   4. Built-in first-class defaults (OpenAI Realtime + TTS, Antigravity Gemini, Local Ollama/vLLM, Claude Code)
 */
export declare function resolveServerConfig(overrides?: LeClickyServerOverrides): LoadedServerConfig;
//# sourceMappingURL=config.d.ts.map