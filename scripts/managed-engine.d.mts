export function externalEngine(env?: NodeJS.ProcessEnv): boolean;
export function managedTokenFile(dir: string): string;
export function engineStatus(dir: string): { version: string; prepared: boolean; origin: string | null };
export function startManagedEngine(dir: string): Promise<{origin:string; tokenFile:string; stop:()=>Promise<void>}>;
