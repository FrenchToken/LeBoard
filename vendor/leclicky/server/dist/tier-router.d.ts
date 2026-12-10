import type { MultimodalTier } from '@leclicky/core/multimodal';
import type { LeClickyRuntime } from './runtime.js';
import type { ModelProviderId, ModelRunRequest, ModelRunResult } from './types.js';
type BackgroundTier = Exclude<MultimodalTier, 'realtime'>;
export type TierModelRequest = Pick<ModelRunRequest, 'prompt' | 'system' | 'images' | 'maxOutputTokens' | 'signal'> & {
    model?: string;
    depth?: 'balanced' | 'deep';
    jsonSchema?: NonNullable<ModelRunRequest['jsonSchema']>;
};
export type TierModelResult = Pick<ModelRunResult, 'provider' | 'model' | 'text' | 'durationMs'> & {
    tier: BackgroundTier;
};
export interface TierTelemetry {
    tier: MultimodalTier | 'unknown';
    provider: ModelProviderId | 'host';
    model: string | null;
    toolName: string;
    durationMs: number;
    status: 'completed' | 'failed' | 'rejected';
}
export interface TierValidator<T> {
    parse(input: unknown): T;
}
export interface TierTool<Context, Args, Output> {
    tier: MultimodalTier;
    args: TierValidator<Args>;
    output: TierValidator<Output>;
    authorize(ctx: Context, args: Args): boolean | Promise<boolean>;
    execute(ctx: Context, args: Args, runModel: (req: TierModelRequest) => Promise<TierModelResult>): Output | Promise<Output>;
}
export interface TierJobExecutor {
    run<T>(tool: {
        toolName: string;
        tier: BackgroundTier;
    }, execute: () => Promise<T>): Promise<T>;
}
/** Retains each schema's argument and output types in heterogeneous registries. */
export declare function defineTierTool<C, A, O>(tool: TierTool<C, A, O>): TierTool<C, A, O>;
/** Only dispatch is model-facing. runTierModel and all routing configuration are server-side capabilities. */
export declare function createTierRouter<C, A extends Record<string, unknown>, O extends Record<string, unknown>>(opts: {
    runtime: {
        config: LeClickyRuntime['config'];
        models: Pick<LeClickyRuntime['models'], 'run' | 'status'>;
    };
    tools: {
        [K in keyof A]: TierTool<C, A[K], unknown>;
    } & {
        [K in keyof O]: Pick<TierTool<C, never, O[K]>, 'output' | 'execute'>;
    };
    jobs?: TierJobExecutor;
    onTelemetry?: (event: TierTelemetry) => void;
    deepFallback?: Exclude<ModelProviderId, 'antigravity'>;
}): {
    dispatch: {
        <K extends keyof A & keyof O & string>(toolName: K, ctx: C, input: unknown): Promise<O[K]>;
        (toolName: string, ctx: C, input: unknown): Promise<unknown>;
    };
    runTierModel: (tier: BackgroundTier, req: TierModelRequest, toolName?: string) => Promise<TierModelResult>;
};
export {};
//# sourceMappingURL=tier-router.d.ts.map