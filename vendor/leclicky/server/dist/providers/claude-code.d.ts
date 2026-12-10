import { spawn } from 'node:child_process';
import type { ClaudeCodeProviderConfig, ModelRunRequest, ModelRunResult } from '../types.js';
export declare function resolveClaudeBinary(configured?: string): string | null;
export declare function runClaudeCode(config: ClaudeCodeProviderConfig, req: ModelRunRequest, spawnChild?: typeof spawn): Promise<ModelRunResult>;
//# sourceMappingURL=claude-code.d.ts.map