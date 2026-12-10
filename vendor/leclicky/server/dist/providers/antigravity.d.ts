import { spawn } from 'node:child_process';
import type { AntigravityProviderConfig, ModelDepth, ModelRunRequest, ModelRunResult } from '../types.js';
/**
 * Resolves the local Antigravity CLI binary (`agy`), which authenticates with the
 * user's logged-in Antigravity account (Gemini models without a separate API key).
 */
export declare function resolveAntigravityBinary(configured?: string): string | null;
export declare function resolveAntigravityModel(config: AntigravityProviderConfig, depth?: ModelDepth, explicitModel?: string): string;
/**
 * Runs a prompt through the local Antigravity (`agy`) CLI using the user's
 * Antigravity account (Gemini 4 Neon: `gemini-4-neon-medium`, `gemini-4-neon-high`).
 */
export declare function runAntigravity(config: AntigravityProviderConfig, req: ModelRunRequest, spawnChild?: typeof spawn): Promise<ModelRunResult>;
//# sourceMappingURL=antigravity.d.ts.map