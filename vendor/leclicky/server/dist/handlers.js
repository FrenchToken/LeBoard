import { DEFAULT_MAX_CONCURRENT_VISUALS, DEFAULT_VISUAL_TIMEOUT_MS, InvalidJsonBodyError, RequestTooLargeError, generateVisualExplainer, isJsonContentType, readBoundedJsonBody, validateVisualRequest, } from './visual-explainer.js';
function jsonResponse(payload, status = 200) {
    return new Response(JSON.stringify(payload), {
        status,
        headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
    });
}
/**
 * Drop-in POST handler for `/api/web-guide/session` or `/api/video/session`.
 * Works natively in Next.js App Router (`export const POST = createRealtimeSessionHandler(runtime, ...)`).
 */
export function createRealtimeSessionHandler(runtime, opts = {}) {
    return async function POST(req) {
        const body = ((await req.json().catch(() => ({}))) ?? {});
        let context;
        if (opts.authorize) {
            const auth = await opts.authorize(req, body);
            if (!auth.allowed)
                return jsonResponse({ error: auth.error }, auth.status);
            context = auth.context;
        }
        const resolved = opts.resolveSession ? await opts.resolveSession(req, body, context) : {};
        const extra = resolved.extra ?? {};
        if (!runtime.realtime.isReady(resolved.session?.apiKey)) {
            return jsonResponse({ error: 'Realtime voice needs an OpenAI API key — run ./install.sh --reconfigure and enable Hey Clicky.', mock: true, ...extra }, 503);
        }
        try {
            const session = await runtime.realtime.mintSession({
                mode: opts.mode ?? 'voice',
                ...resolved.session,
            });
            return jsonResponse({
                mock: false,
                client_secret: session.clientSecret,
                clientSecret: session.clientSecret,
                expiresAt: session.expiresAt,
                model: session.model,
                voice: session.voice,
                callsUrl: session.callsUrl,
                ...extra,
            });
        }
        catch (err) {
            console.warn('[leclicky/server] realtime session mint failed:', err.message);
            return jsonResponse({ error: 'Failed to start realtime voice session.', ...extra }, 502);
        }
    };
}
/**
 * Drop-in GET + POST handler for `/api/voice/speak` (iOS Safari `<audio playsinline>` streaming + disk cache).
 */
export function createSpeakHandler(runtime, opts = {}) {
    async function handle(req, rawText, rawLang) {
        if (opts.authorize) {
            const auth = await opts.authorize(req, { text: rawText, lang: rawLang });
            if (!auth.allowed)
                return jsonResponse({ error: auth.error }, auth.status);
        }
        const text = typeof rawText === 'string' ? rawText : '';
        const lang = rawLang === 'fr' || rawLang === 'en' || rawLang === 'tr' ? rawLang : undefined;
        const result = await runtime.tts.speak({
            text,
            lang,
            voice: opts.voice,
            model: opts.model,
            instructions: opts.instructions,
            useCache: opts.useCache,
        });
        return result.response;
    }
    return {
        async GET(req) {
            const url = new URL(req.url);
            return handle(req, url.searchParams.get('text'), url.searchParams.get('lang'));
        },
        async POST(req) {
            const body = (await req.json().catch(() => null));
            return handle(req, body?.text, body?.lang);
        },
    };
}
function isObject(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function isModelImage(value) {
    return isObject(value) && typeof value.dataUrl === 'string' &&
        (value.detail === undefined || value.detail === 'low' || value.detail === 'high' || value.detail === 'auto');
}
function isOutputSchema(value) {
    return isObject(value) && typeof value.name === 'string' && isObject(value.schema) &&
        (value.strict === undefined || typeof value.strict === 'boolean');
}
/**
 * Drop-in POST handler for `/api/leclicky/run` — exposes the unified model router
 * (Antigravity Gemini / OpenAI / Local Ollama & vLLM / Claude Code).
 */
export function createRunModelHandler(runtime, opts = {}) {
    return async function POST(req) {
        const body = ((await req.json().catch(() => ({}))) ?? {});
        if (opts.authorize) {
            const auth = await opts.authorize(req, body);
            if (!auth.allowed)
                return jsonResponse({ error: auth.error }, auth.status);
        }
        const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : '';
        if (!prompt)
            return jsonResponse({ error: 'prompt is required' }, 400);
        const { images, jsonSchema, store } = body;
        if (images !== undefined && !(Array.isArray(images) && images.every(isModelImage))) {
            return jsonResponse({ error: 'images must contain dataUrl and optional detail' }, 400);
        }
        if (jsonSchema !== undefined && !isOutputSchema(jsonSchema)) {
            return jsonResponse({ error: 'jsonSchema must contain name, schema and optional boolean strict' }, 400);
        }
        if (store !== undefined && typeof store !== 'boolean')
            return jsonResponse({ error: 'store must be boolean' }, 400);
        const provider = body.provider === 'antigravity' ||
            body.provider === 'openai' ||
            body.provider === 'local' ||
            body.provider === 'claude-code' ||
            body.provider === 'auto'
            ? body.provider
            : 'auto';
        const depth = body.depth === 'balanced' || body.depth === 'deep' ? body.depth : 'fast';
        try {
            const result = await runtime.models.run({
                prompt,
                system: typeof body.system === 'string' ? body.system : opts.defaultSystem,
                provider,
                depth,
                model: typeof body.model === 'string' ? body.model : undefined,
                webSearch: Boolean(body.webSearch),
                images,
                jsonSchema,
                store,
                signal: req.signal,
            });
            return jsonResponse(result, 200);
        }
        catch (err) {
            return jsonResponse({ error: err.message }, 502);
        }
    };
}
/**
 * Drop-in GET handler for `/api/leclicky/models` — reports readiness of all internal
 * LeClicky providers (OpenAI Realtime/TTS, Antigravity Gemini, Local Ollama/vLLM weights, Claude Code).
 */
export function createModelsStatusHandler(runtime, opts = {}) {
    return async function GET(req) {
        if (opts.authorize) {
            const auth = await opts.authorize(req, {});
            if (!auth.allowed)
                return jsonResponse({ error: auth.error }, auth.status);
        }
        const status = await runtime.models.status();
        return jsonResponse(status, 200);
    };
}
function visualJsonResponse(payload, status = 200) {
    return new Response(JSON.stringify(payload), {
        status,
        headers: {
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': 'no-store',
        },
    });
}
/**
 * Drop-in POST handler for `/api/leclicky/visual` (System 2 strong-model visual explainer).
 * Enforces authorization before body parsing, media type, 8 KiB streamed body cap,
 * concurrency cap, fixed constrained prompt, 32 KiB artifact validation, and no-store responses.
 */
export function createVisualExplainerHandler(runtime, options) {
    let inFlight = 0;
    const maxConcurrent = typeof options.maxConcurrent === 'number' && options.maxConcurrent >= 1
        ? Math.floor(options.maxConcurrent)
        : DEFAULT_MAX_CONCURRENT_VISUALS;
    return async function POST(req) {
        if (options.authorize) {
            const auth = await options.authorize(req, {});
            if (!auth.allowed) {
                return visualJsonResponse({ error: { code: 'unauthorized', message: auth.error } }, auth.status);
            }
        }
        if (!isJsonContentType(req)) {
            return visualJsonResponse({ error: { code: 'unsupported_media_type' } }, 415);
        }
        let rawBody;
        try {
            rawBody = await readBoundedJsonBody(req);
        }
        catch (err) {
            if (err instanceof RequestTooLargeError) {
                return visualJsonResponse({ error: { code: 'payload_too_large' } }, 413);
            }
            if (err instanceof InvalidJsonBodyError) {
                return visualJsonResponse({ error: { code: 'invalid_input' } }, 400);
            }
            return visualJsonResponse({ error: { code: 'invalid_input' } }, 400);
        }
        const validated = validateVisualRequest(rawBody);
        if (!validated.ok) {
            return visualJsonResponse({ error: { code: 'invalid_input' } }, 400);
        }
        if (inFlight >= maxConcurrent) {
            return visualJsonResponse({ error: { code: 'busy' } }, 429);
        }
        inFlight += 1;
        try {
            const outcome = await generateVisualExplainer(runtime, validated.value, {
                provider: options.provider,
                fallbackProvider: options.fallbackProvider,
                depth: options.depth,
                model: options.model,
                timeoutMs: options.timeoutMs ?? DEFAULT_VISUAL_TIMEOUT_MS,
                signal: req.signal,
            });
            if (!outcome.ok) {
                return visualJsonResponse({ error: { code: outcome.code, ...(outcome.detail ? { detail: outcome.detail } : {}) } }, outcome.status);
            }
            return visualJsonResponse(outcome.response, 200);
        }
        finally {
            inFlight = Math.max(0, inFlight - 1);
        }
    };
}
//# sourceMappingURL=handlers.js.map