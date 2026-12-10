export function assertLocalT3Ready(dataDir: string, demo?: boolean, env?: NodeJS.ProcessEnv, home?: string): Promise<void>;
export function configuredT3Origin(env?: NodeJS.ProcessEnv): string;
export function detectEnvironment(env?: NodeJS.ProcessEnv, homeDir?: string): Promise<Record<string, unknown>>;
