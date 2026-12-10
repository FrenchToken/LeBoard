export function prepareRuntime(root: string, support: string, installDependencies?: (directory: string) => void): string;
export function probeRuntime(directory: string, node?: string, timeout?: number): Promise<void>;
export function activateRuntime(options: {
  prepared: string; runtime: string; plist: string; contents: string;
  stop: () => Promise<void>; start: () => Promise<void>; health: () => Promise<void>;
  /** #418: required. Takes the install lock and checks the jobs; resolves with the lock's release. */
  guard?: () => Promise<{ release: () => void }>;
}): Promise<void>;
export function restartRuntime(options: { guard?: () => Promise<{ release: () => void }>; restart: () => Promise<void>; health: () => Promise<void> }): Promise<void>;
/** #435: copies the owner's out-of-git files into the data folder when missing; returns the target names copied. */
export const SCAN_ONLY: Set<string>;
export const LOCAL_CONFIG: string[];
export function copyLocalSeeds(root: string, dataDir: string): string[];
export function setupHooks(root: string): boolean;
/** Adds the `patterns` and `profileAliases` of `.local-seed/owner-private-words.json` to the local files of `<supportDir>`, once; returns how many entries were added. */
export function migratePrivateWords(root: string, supportDir: string): number;
/** #515: writes <directory>/tools-stamp.json (commit, hash of the tool files, time); the last file written into the prepared app. */
export function writeToolsStamp(directory: string, commit?: string | null): void;
