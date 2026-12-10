// The Board's two read-only T3 tokens, read from the macOS login Keychain (commands: docs/t3-tokens.md).
//
// - #555 slice 2, the spend reader: scope `diagnostics:read`, service `master-board-t3-diagnostics`.
// - #530 slice 2c, the chat thread reader: scope `orchestration:read`, service `master-board-t3-chat`.
// Both use the account `master-board`. Each reader has its own provider instance and reads only its own item:
// the usage token never serves the chat reader, and the chat token never serves the spend reader.
//
// Rules: `security` runs through execFile (no shell) with a short limit, because a locked Keychain can wait
// for a person for ever. The value stays in this process memory for a few minutes. It is never logged, never
// put in an error message and never put in an API answer. A missing item, a timeout or any other failure
// gives `undefined`: the reader then answers `no-token`, as before this slice.

import { execFile } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import type { T3TokenProvider } from './t3-threads';

export const T3_USAGE_KEYCHAIN_SERVICE = 'master-board-t3-diagnostics';
export const T3_USAGE_KEYCHAIN_ACCOUNT = 'master-board';
export const T3_CHAT_KEYCHAIN_SERVICE = 'master-board-t3-chat';
export const T3_CHAT_KEYCHAIN_ACCOUNT = 'master-board';
const SECURITY = '/usr/bin/security';
const WAIT_MS = 5_000;
const CACHE_MS = 5 * 60_000;
/** A Keychain miss is remembered this long, so a missing item does not trigger a `security` call on every request. */
const MISS_MS = 60_000;

/** Cross-platform private token file (mode 0600) stored inside Master Board's data directory. */
export function resolveT3TokenFile(env: NodeJS.ProcessEnv = process.env, homeDir = homedir()): string {
  const override = env.MASTER_BOARD_T3_TOKEN_FILE?.trim();
  if (override) return resolve(override);
  const dataDir = env.MASTER_BOARD_DATA_DIR?.trim()
    ? resolve(env.MASTER_BOARD_DATA_DIR.trim())
    : join(homeDir, '.local', 'share', 'master-board');
  return join(dataDir, 't3-tokens.json');
}

function readTokenFromFile(tokenFile: string, service: string): string | undefined {
  try {
    if (!existsSync(tokenFile)) return undefined;
    const raw = JSON.parse(readFileSync(tokenFile, 'utf8')) as Record<string, unknown>;
    const value = raw?.[service];
    return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
  } catch {
    return undefined;
  }
}

/** Runs `security` with the given arguments and returns its stdout. Tests inject a fake; nothing else does. */
export type SecurityRunner = (file: string, args: readonly string[], options: { timeout: number }) => Promise<string>;

const realSecurity: SecurityRunner = (file, args, options) =>
  new Promise((resolve, reject) => {
    execFile(file, [...args], { timeout: options.timeout, maxBuffer: 64 * 1024 }, (error, stdout) => {
      // Only the exit code leaves this function. The error object can carry stdout, so it is dropped here.
      if (error) reject(Object.assign(new Error('T3_KEYCHAIN_READ_FAILED'), { code: (error as { code?: unknown }).code }));
      else resolve(String(stdout));
    });
  });

/** A token provider with a cache the caller can drop (after T3 refused the token). */
export interface T3TokenSource {
  token: T3TokenProvider;
  /** Forgets the cached value: the next read asks the Keychain again. */
  invalidate(): void;
}

export interface KeychainT3TokenOptions {
  run?: SecurityRunner;
  waitMs?: number;
  cacheMs?: number;
  missMs?: number;
  now?: () => number;
  /** Optional explicit private token file path (mode 0600). Used automatically on Linux/non-macOS or when present. */
  tokenFile?: string;
}

/** The spend reader's source (kept name: #555 code and tests use it). */
export type T3UsageTokenSource = T3TokenSource;

/** One Keychain item. One read at a time; concurrent callers share it. Misses are cached for `missMs`. */
function keychainT3Token(item: { service: string; account: string }, options: KeychainT3TokenOptions): T3TokenSource {
  const run = options.run ?? realSecurity;
  const waitMs = options.waitMs ?? WAIT_MS;
  const cacheMs = options.cacheMs ?? CACHE_MS;
  const missMs = options.missMs ?? MISS_MS;
  const now = options.now ?? Date.now;
  // Only check the private token file when not running with an injected SecurityRunner mock (unless tokenFile is explicit).
  const tokenFile = options.tokenFile ?? (options.run ? undefined : resolveT3TokenFile());
  let missUntil = 0;
  let cached: { value: string; until: number } | null = null;
  let pending: Promise<string | undefined> | null = null;

  const read = async (): Promise<string | undefined> => {
    if (tokenFile) {
      const fromFile = readTokenFromFile(tokenFile, item.service);
      if (fromFile) {
        missUntil = 0;
        cached = { value: fromFile, until: now() + cacheMs };
        return fromFile;
      }
    }
    if (process.platform !== 'darwin' && !options.run) {
      missUntil = now() + missMs;
      return undefined;
    }
    try {
      const stdout = await run(SECURITY, ['find-generic-password', '-a', item.account, '-s', item.service, '-w'], { timeout: waitMs });
      const value = stdout.trim();
      if (!value) { missUntil = now() + missMs; return undefined; }
      missUntil = 0;
      cached = { value, until: now() + cacheMs };
      return value;
    } catch {
      // Missing item (exit 44), a locked Keychain, a timeout: no token. The miss is cached for a minute; then the next read tries again.
      missUntil = now() + missMs;
      return undefined;
    }
  };

  return {
    token: () => {
      if (cached && cached.until > now()) return cached.value;
      cached = null;
      if (missUntil > now()) return undefined;
      pending ??= read().finally(() => { pending = null; });
      return pending;
    },
    invalidate: () => { cached = null; missUntil = 0; },
  };
}

/** The provider for the spend reader: the `diagnostics:read` item only. */
export function keychainT3UsageToken(options: KeychainT3TokenOptions = {}): T3TokenSource {
  return keychainT3Token({ service: T3_USAGE_KEYCHAIN_SERVICE, account: T3_USAGE_KEYCHAIN_ACCOUNT }, options);
}

/** The provider for the chat thread reader (#530): the `orchestration:read` item only. Same cache, miss cache and wait limit. */
export function keychainT3ChatToken(options: KeychainT3TokenOptions = {}): T3TokenSource {
  return keychainT3Token({ service: T3_CHAT_KEYCHAIN_SERVICE, account: T3_CHAT_KEYCHAIN_ACCOUNT }, options);
}

/** No token: a demo Board, the bench and tests. */
export const noT3TokenSource: T3TokenSource = { token: () => undefined, invalidate: () => {} };
