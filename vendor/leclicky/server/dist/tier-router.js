import { resolveAntigravityBinary } from './providers/antigravity.js';
/** Retains each schema's argument and output types in heterogeneous registries. */
export function defineTierTool(tool) { return tool; }
const defaultSchema = {
    name: 'vision_result',
    schema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'], additionalProperties: false },
};
/** Only dispatch is model-facing. runTierModel and all routing configuration are server-side capabilities. */
export function createTierRouter(opts) {
    const outputs = opts.tools;
    const { runtime } = opts;
    const { config } = runtime;
    async function fallbackProvider() {
        const fallback = opts.deepFallback ?? config.defaultModelProvider;
        if (fallback !== 'auto' && fallback !== 'antigravity')
            return fallback;
        const status = await runtime.models.status();
        if (status.openai.ready)
            return 'openai';
        if (status.local.ready)
            return 'local';
        if (status.claudeCode.ready)
            return 'claude-code';
        throw new Error('No deep model provider available');
    }
    async function runTierModel(tier, req, toolName = tier) {
        const start = performance.now();
        if (tier !== 'vlm' && tier !== 'deep')
            throw new Error('Unknown model tier');
        const depth = req.depth ?? 'deep';
        // Build requests from host-approved fields. Credentials, endpoints, workspace and sandbox are runtime policy.
        const request = {
            prompt: req.prompt, system: req.system, signal: req.signal, maxOutputTokens: req.maxOutputTokens,
            store: false, sandboxed: true, depth: tier === 'vlm' ? 'fast' : depth,
        };
        const run = async (provider, model) => {
            const attempt = performance.now();
            req.signal?.throwIfAborted();
            try {
                const result = await runtime.models.run({ ...request, provider, model });
                req.signal?.throwIfAborted();
                opts.onTelemetry?.({ tier, provider: result.provider, model: result.model, toolName,
                    durationMs: performance.now() - attempt, status: 'completed' });
                return { tier, provider: result.provider, model: result.model, text: result.text, durationMs: performance.now() - start };
            }
            catch (error) {
                opts.onTelemetry?.({ tier, provider, model: model ?? null, toolName, durationMs: performance.now() - attempt, status: 'failed' });
                throw error;
            }
        };
        if (tier === 'vlm') {
            request.images = req.images?.map(({ dataUrl }) => ({ dataUrl, detail: 'high' }));
            request.jsonSchema = { ...(req.jsonSchema ?? defaultSchema), strict: true };
            return run('openai', req.model ?? config.openai.vlmModel);
        }
        if (resolveAntigravityBinary(config.antigravity.binary)) {
            try {
                return await run('antigravity', req.model ?? config.antigravity.models[depth]);
            }
            catch (error) {
                req.signal?.throwIfAborted();
            }
        }
        return run(await fallbackProvider()); // The fallback uses its own configured model.
    }
    async function dispatch(toolName, ctx, input) {
        const start = performance.now();
        const tool = Object.hasOwn(opts.tools, toolName) ? opts.tools[toolName] : undefined;
        let status = 'rejected';
        try {
            if (!tool)
                throw new Error('Unregistered tool');
            const args = tool.args.parse(input);
            if (await tool.authorize(ctx, args) !== true)
                throw new Error('Unauthorized tool call');
            status = 'failed';
            const run = async () => tool.execute(ctx, args, request => {
                if (tool.tier === 'realtime')
                    throw new Error('Quick tools cannot run a tier model');
                return runTierModel(tool.tier, request, toolName);
            });
            const result = opts.jobs && tool.tier !== 'realtime'
                ? await opts.jobs.run({ toolName, tier: tool.tier }, run)
                : await run();
            const checked = outputs[toolName].output.parse(result);
            status = 'completed';
            return checked;
        }
        finally {
            opts.onTelemetry?.({ tier: tool?.tier ?? 'unknown', provider: 'host', model: null, toolName, status,
                durationMs: performance.now() - start });
        }
    }
    return { dispatch, runTierModel };
}
//# sourceMappingURL=tier-router.js.map