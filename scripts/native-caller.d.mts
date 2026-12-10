export function claudeCallerSession(env?: NodeJS.ProcessEnv, parentPid?: number): string | undefined;
export interface GeminiCallerOptions { meta?: Record<string, unknown>; tool?: string; args?: Record<string, unknown>; cwd?: string; home?: string; now?: number; fallback?: boolean }
export function geminiCallerSession(env?: NodeJS.ProcessEnv | Record<string, string | undefined>, options?: GeminiCallerOptions): { parentSessionId: string; toolUseId: string } | undefined;
export function geminiRowCalls(row: unknown): { tool: string; input: Record<string, unknown>; key: string }[];
export function geminiCallKey(key: string): string;
