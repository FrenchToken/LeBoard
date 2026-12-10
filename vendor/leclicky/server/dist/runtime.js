import { resolveServerConfig } from './config.js';
import { resolveAntigravityBinary, runAntigravity } from './providers/antigravity.js';
import { resolveClaudeBinary, runClaudeCode } from './providers/claude-code.js';
import { checkLocalRuntime, ensureLocalModel, runLocalModel, } from './providers/local.js';
import { DEFAULT_STREAM_CHAT_MODEL, isOpenAIReady, mintRealtimeSession, runOpenAIResponses, speakText, streamOpenAIResponses, transcribeAudio, } from './providers/openai.js';
/**
 * Creates a shared LeClicky model & voice runtime.
 *
 * Works out of the box with LeClicky's built-in defaults (OpenAI Realtime/TTS,
 * local Antigravity Gemini account, local Ollama/vLLM open-source weights, Claude Code),
 * while letting any host app override its API key, model, voice, or default provider.
 */
export function createLeClickyRuntime(overrides = {}) {
    const { config, meta } = resolveServerConfig(overrides);
    const fetchImpl = overrides.fetchImpl ?? fetch;
    async function resolveAutoProvider(req) {
        if (req.provider && req.provider !== 'auto')
            return req.provider;
        if (config.defaultModelProvider !== 'auto')
            return config.defaultModelProvider;
        // Web search or image inputs route directly to OpenAI or Local VLM when available.
        if (req.webSearch && isOpenAIReady(config.openai, req.apiKey)) {
            return 'openai';
        }
        if (req.images && req.images.length > 0) {
            if (isOpenAIReady(config.openai, req.apiKey))
                return 'openai';
            const localCheck = await checkLocalRuntime(config.local, fetchImpl);
            if (localCheck.ready)
                return 'local';
        }
        // Default priority for general reasoning:
        // 1. Antigravity (Gemini via logged-in local account, zero extra API cost)
        // 2. OpenAI Responses (if API key configured)
        // 3. Local open-source model (Ollama / vLLM if weights loaded)
        // 4. Claude Code CLI
        if (resolveAntigravityBinary(config.antigravity.binary))
            return 'antigravity';
        if (isOpenAIReady(config.openai, req.apiKey))
            return 'openai';
        const localCheck = await checkLocalRuntime(config.local, fetchImpl);
        if (localCheck.ready)
            return 'local';
        if (resolveClaudeBinary(config.claudeCode.binary))
            return 'claude-code';
        throw new Error('No model provider available in LeClicky. Sign in to Antigravity (`agy`), set OPENAI_API_KEY, or load local weights via Ollama (`ollama pull qwen3:8b`).');
    }
    async function getStatus() {
        const agyBin = resolveAntigravityBinary(config.antigravity.binary);
        const claudeBin = resolveClaudeBinary(config.claudeCode.binary);
        const openAIReady = isOpenAIReady(config.openai);
        const localCheck = await checkLocalRuntime(config.local, fetchImpl);
        let resolvedDefault = null;
        if (config.defaultModelProvider !== 'auto') {
            resolvedDefault = config.defaultModelProvider;
        }
        else if (agyBin) {
            resolvedDefault = 'antigravity';
        }
        else if (openAIReady) {
            resolvedDefault = 'openai';
        }
        else if (localCheck.ready) {
            resolvedDefault = 'local';
        }
        else if (claudeBin) {
            resolvedDefault = 'claude-code';
        }
        return {
            defaultProvider: config.defaultModelProvider,
            resolvedDefaultProvider: resolvedDefault,
            openai: {
                ready: openAIReady,
                mock: Boolean(config.openai.mock),
                hasApiKey: Boolean(config.openai.apiKey),
                keySource: meta.openAIKeySource,
                realtimeModel: config.openai.realtimeModel,
                ttsModel: config.openai.ttsModel,
                transcribeModel: config.openai.transcribeModel,
                responsesModel: config.openai.responsesModel,
                streamChatModel: config.openai.streamChatModel ?? DEFAULT_STREAM_CHAT_MODEL,
                vlmModel: config.openai.vlmModel,
                voice: config.openai.voice,
            },
            antigravity: {
                ready: Boolean(agyBin),
                binary: agyBin,
                models: { ...config.antigravity.models },
            },
            local: {
                ready: localCheck.ready,
                defaultModel: config.local.defaultModel,
                defaultVisionModel: config.local.defaultVisionModel,
                ollama: localCheck.ollama,
                vllm: localCheck.vllm,
            },
            claudeCode: {
                ready: Boolean(claudeBin),
                binary: claudeBin,
            },
        };
    }
    return {
        config,
        meta,
        realtime: {
            isReady: (apiKeyOverride) => isOpenAIReady(config.openai, apiKeyOverride),
            mintSession: (req) => mintRealtimeSession(config.openai, { language: config.defaultLanguage, ...req }, fetchImpl),
        },
        tts: {
            speak: (req) => speakText(config.openai, { lang: req.lang, ...req }, fetchImpl),
        },
        stt: {
            transcribe: (file, opts) => transcribeAudio(config.openai, file, { language: config.defaultLanguage, ...opts }, fetchImpl),
        },
        models: {
            async run(req) {
                const provider = await resolveAutoProvider(req);
                switch (provider) {
                    case 'antigravity':
                        return runAntigravity(config.antigravity, req);
                    case 'openai':
                        return runOpenAIResponses(config.openai, req, fetchImpl);
                    case 'local':
                        return runLocalModel(config.local, req, fetchImpl);
                    case 'claude-code':
                        return runClaudeCode(config.claudeCode, req);
                }
            },
            streamChat(req) {
                return streamOpenAIResponses({
                    ...req,
                    apiKey: req.apiKey?.trim() || config.openai.apiKey,
                    baseUrl: req.baseUrl?.trim() || config.openai.baseUrl,
                    model: req.model?.trim() || config.openai.streamChatModel || DEFAULT_STREAM_CHAT_MODEL,
                }, fetchImpl);
            },
            status: getStatus,
            ensureLocalWeights: (model, opts) => ensureLocalModel(config.local, model, { ...opts, fetchImpl }),
        },
    };
}
//# sourceMappingURL=runtime.js.map