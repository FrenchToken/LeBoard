import { createHash, createHmac, hkdfSync, randomBytes, timingSafeEqual } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Context, Hono, Next } from 'hono';
import { z } from 'zod';
import {
  AUTH_BOILERPLATE_VERSION,
  BYOK_PROVIDERS,
  type AccountKeyTestResponse,
  type AccountKeysResponse,
  type AuthMode,
  type AuthSessionResponse,
  type AuthUser,
  type AuthWorkspace,
  type AuthWorkspaceResponse,
  type ByokProvider,
  type DevAccountPreset,
} from '../shared/auth';
import { newUserConfig, type Runtime } from './config';
import { publicBoardSettings } from './board-display-settings';
import { TenantError, TenantManager, type TenantSecretDeriver, type TenantUser, type TenantWorkspace } from './tenants';

export class AuthError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly status: 400 | 401 | 403 | 404 | 409 | 502 | 503 = 400,
  ) {
    super(message);
    this.name = 'AuthError';
  }
}

export const SESSION_COOKIE_NAME = 'mb_session';
export const OAUTH_STATE_COOKIE_NAME = 'mb_oauth_state';
export const DEFAULT_SESSION_TTL_SECONDS = 7 * 24 * 60 * 60; // 7 days
const SECRET_ROTATION_AGE_MS = 30 * 24 * 60 * 60 * 1000; // 30 days

export const DEFAULT_DEV_ACCOUNTS: readonly DevAccountPreset[] = [
  {
    id: 'dev-alice',
    email: 'alice@example.test',
    name: 'Alice Chen',
    avatarUrl: null,
    description: 'Product Designer · Isolated space A',
  },
  {
    id: 'dev-bob',
    email: 'bob@example.test',
    name: 'Bob Rivera',
    avatarUrl: null,
    description: 'Systems Engineer · Isolated space B',
  },
  {
    id: 'dev-claire',
    email: 'claire@example.test',
    name: 'Claire Moreau',
    avatarUrl: null,
    description: 'Researcher · Isolated space C',
  },
];

export interface GoogleOAuthConfig {
  clientId: string;
  clientSecret: string;
  redirectUri?: string;
  authorizeUrl?: string;
  tokenUrl?: string;
  userInfoUrl?: string;
}

export interface AuthConfigOptions {
  mode?: AuthMode;
  devAuthEnabled?: boolean;
  google?: GoogleOAuthConfig | null;
  publicOrigin?: string | null;
  allowedOrigins?: string[];
  /** Explicit opt-in (`MB_TRUST_PROXY=1`) required before trusting `x-forwarded-proto` / `x-forwarded-for`. */
  trustProxy?: boolean;
  sessionTtlSeconds?: number;
  /** Injectable fetch implementation for deterministic OAuth token/userinfo tests. */
  fetchImpl?: typeof fetch;
  /** Injectable clock for deterministic token expiry & secret rotation tests. */
  clock?: () => Date;
  /** Optional custom TenantManager instance (used in tests or shared server setup). */
  tenants?: TenantManager;
  /** Override max open tenant SQLite stores when creating default TenantManager. */
  maxOpenStores?: number;
  /** Override boilerplate dir when creating default TenantManager. */
  boilerplateDir?: string;
}

export function resolveAuthMode(env: NodeJS.ProcessEnv = process.env): AuthMode {
  const raw = env.MB_AUTH_MODE?.trim().toLowerCase();
  return raw === 'oauth' ? 'oauth' : 'local';
}

export function isDevAuthEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = env.MB_DEV_AUTH?.trim().toLowerCase();
  return raw === '1' || raw === 'true';
}

export function resolveTrustProxyFromEnv(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = env.MB_TRUST_PROXY?.trim().toLowerCase();
  return raw === '1' || raw === 'true';
}

export function resolveGoogleOAuthFromEnv(env: NodeJS.ProcessEnv = process.env): GoogleOAuthConfig | null {
  const clientId = (env.MB_GOOGLE_CLIENT_ID ?? env.GOOGLE_CLIENT_ID ?? '').trim();
  const clientSecret = (env.MB_GOOGLE_CLIENT_SECRET ?? env.GOOGLE_CLIENT_SECRET ?? '').trim();
  if (!clientId || !clientSecret) return null;
  const redirectUri = (env.MB_GOOGLE_REDIRECT_URI ?? env.GOOGLE_REDIRECT_URI ?? '').trim() || undefined;
  return { clientId, clientSecret, redirectUri };
}

export function resolvePublicOriginFromEnv(env: NodeJS.ProcessEnv = process.env): string | null {
  const raw = (env.MB_PUBLIC_ORIGIN ?? '').trim();
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

export function resolveAllowedOriginsFromEnv(env: NodeJS.ProcessEnv = process.env): string[] {
  const raw = (env.MB_ALLOWED_ORIGINS ?? '').trim();
  if (!raw) return [];
  const out: string[] = [];
  for (const part of raw.split(',')) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') out.push(parsed.origin);
    } catch {
      // Ignore malformed env entries safely.
    }
  }
  return out;
}

// ── Rotating HMAC-SHA256 Secret Ring ─────────────────────────────────────────

interface SecretKeyEntry {
  id: string;
  key: string; // base64url-encoded 32 random bytes
  createdAt: string;
}

interface SecretRingFile {
  version: 1;
  current: SecretKeyEntry;
  previous: SecretKeyEntry | null;
}

export class AuthSecretRing implements TenantSecretDeriver {
  readonly filePath: string;
  private ring: SecretRingFile;
  private readonly clock: () => Date;

  constructor(dataDir: string, clock: () => Date = () => new Date()) {
    this.clock = clock;
    mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    this.filePath = join(dataDir, '.auth-secret');
    this.ring = this.loadOrCreate();
    this.maybeAutoRotate();
  }

  private createEntry(): SecretKeyEntry {
    return {
      id: randomBytes(6).toString('hex'),
      key: randomBytes(32).toString('base64url'),
      createdAt: this.clock().toISOString(),
    };
  }

  private persist(next: SecretRingFile) {
    mkdirSync(dirname(this.filePath), { recursive: true, mode: 0o700 });
    const tmp = `${this.filePath}.${randomBytes(6).toString('hex')}.tmp`;
    writeFileSync(tmp, JSON.stringify(next, null, 2) + '\n', { mode: 0o600 });
    chmodSync(tmp, 0o600);
    renameSync(tmp, this.filePath);
    try { chmodSync(this.filePath, 0o600); } catch { /* noop */ }
  }

  private loadOrCreate(): SecretRingFile {
    if (existsSync(this.filePath)) {
      try {
        const parsed = JSON.parse(readFileSync(this.filePath, 'utf8')) as Partial<SecretRingFile>;
        if (
          parsed.version === 1
          && parsed.current
          && typeof parsed.current.id === 'string'
          && typeof parsed.current.key === 'string'
          && parsed.current.key.length >= 32
        ) {
          return {
            version: 1,
            current: parsed.current,
            previous: parsed.previous && typeof parsed.previous.id === 'string' && typeof parsed.previous.key === 'string'
              ? parsed.previous
              : null,
          };
        }
      } catch {
        // Corrupt file: regenerate cleanly.
      }
    }
    const fresh: SecretRingFile = { version: 1, current: this.createEntry(), previous: null };
    this.persist(fresh);
    return fresh;
  }

  private maybeAutoRotate() {
    const createdMs = Date.parse(this.ring.current.createdAt);
    if (Number.isFinite(createdMs) && this.clock().getTime() - createdMs >= SECRET_ROTATION_AGE_MS) {
      this.rotate();
    }
  }

  /** Rotates the signing key while retaining the previous key so active sessions stay valid until expiry. */
  rotate(): { currentId: string; previousId: string | null } {
    const next: SecretRingFile = {
      version: 1,
      current: this.createEntry(),
      previous: this.ring.current,
    };
    this.persist(next);
    this.ring = next;
    return { currentId: next.current.id, previousId: next.previous?.id ?? null };
  }

  currentKeyId(): string {
    return this.ring.current.id;
  }

  /** Derives a 32-byte AES-256-GCM encryption key scoped to `purpose` from the secret ring. */
  deriveKey(purpose: string, kid?: string): { kid: string; key: Buffer } | null {
    if (!kid) this.maybeAutoRotate();
    const resolvedKid = kid ?? this.ring.current.id;
    const rawSecret = this.keyFor(resolvedKid);
    if (!rawSecret) return null;
    const derived = Buffer.from(
      hkdfSync('sha256', rawSecret, Buffer.from(purpose, 'utf8'), Buffer.from('master-board-byok-v1', 'utf8'), 32),
    );
    return { kid: resolvedKid, key: derived };
  }

  private keyFor(kid: string): Buffer | null {
    if (this.ring.current.id === kid) return Buffer.from(this.ring.current.key, 'base64url');
    if (this.ring.previous && this.ring.previous.id === kid) return Buffer.from(this.ring.previous.key, 'base64url');
    return null;
  }

  sign(payload: Record<string, unknown>): string {
    this.maybeAutoRotate();
    const kid = this.ring.current.id;
    const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
    const body = `v1.${kid}.${encoded}`;
    const sig = createHmac('sha256', Buffer.from(this.ring.current.key, 'base64url'))
      .update(body)
      .digest('base64url');
    return `${body}.${sig}`;
  }

  verify<T extends Record<string, unknown>>(token: string | undefined | null): T | null {
    if (!token || typeof token !== 'string' || token.length > 4096) return null;
    const parts = token.split('.');
    if (parts.length !== 4) return null;
    const [version, kid, encoded, providedSig] = parts;
    if (version !== 'v1' || !kid || !encoded || !providedSig) return null;
    const secret = this.keyFor(kid);
    if (!secret) return null;
    const body = `${version}.${kid}.${encoded}`;
    const expectedSig = createHmac('sha256', secret).update(body).digest();
    let providedBuf: Buffer;
    try {
      providedBuf = Buffer.from(providedSig, 'base64url');
    } catch {
      return null;
    }
    if (providedBuf.length !== expectedSig.length || !timingSafeEqual(providedBuf, expectedSig)) {
      return null;
    }
    try {
      const decoded = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
      if (!decoded || typeof decoded !== 'object' || Array.isArray(decoded)) return null;
      return decoded as T;
    } catch {
      return null;
    }
  }
}

// ── PKCE & Cookie Utilities ──────────────────────────────────────────────────

export function generatePkcePair(): { codeVerifier: string; codeChallenge: string; method: 'S256' } {
  const codeVerifier = randomBytes(32).toString('base64url');
  const codeChallenge = createHash('sha256').update(codeVerifier).digest('base64url');
  return { codeVerifier, codeChallenge, method: 'S256' };
}

export function verifyPkceChallenge(codeVerifier: string, expectedChallenge: string): boolean {
  if (!codeVerifier || !expectedChallenge) return false;
  const computed = createHash('sha256').update(codeVerifier).digest();
  let expected: Buffer;
  try {
    expected = Buffer.from(expectedChallenge, 'base64url');
  } catch {
    return false;
  }
  return computed.length === expected.length && timingSafeEqual(computed, expected);
}

export function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const result: Record<string, string> = {};
  if (!cookieHeader) return result;
  for (const part of cookieHeader.split(';')) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const name = part.slice(0, eq).trim();
    const value = part.slice(eq + 1).trim();
    if (name) result[name] = value;
  }
  return result;
}

function serializeCookie(
  name: string,
  value: string,
  options: { maxAge: number; secure: boolean; httpOnly?: boolean; sameSite?: 'Lax' | 'Strict'; path?: string },
): string {
  const parts = [
    `${name}=${value}`,
    `Path=${options.path ?? '/'}`,
    `Max-Age=${Math.max(0, Math.floor(options.maxAge))}`,
    `SameSite=${options.sameSite ?? 'Lax'}`,
  ];
  if (options.httpOnly !== false) parts.push('HttpOnly');
  if (options.secure) parts.push('Secure');
  return parts.join('; ');
}

function appendSetCookie(c: Context, cookie: string) {
  c.header('Set-Cookie', cookie, { append: true });
}

export function sanitizeRedirectPath(raw: string | undefined | null): string {
  if (!raw || typeof raw !== 'string') return '/';
  const trimmed = raw.trim();
  if (!trimmed.startsWith('/') || trimmed.startsWith('//') || trimmed.startsWith('/\\') || /[\r\n\0]/.test(trimmed)) {
    return '/';
  }
  return trimmed;
}

function constantTimeStringEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  return bufA.length === bufB.length && timingSafeEqual(bufA, bufB);
}

function decodeJwtPayloadUnsafe(jwt: string): Record<string, unknown> | null {
  const parts = jwt.split('.');
  if (parts.length !== 3) return null;
  try {
    const parsed = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

// ── AuthController ───────────────────────────────────────────────────────────

interface SessionCookiePayload {
  sid: string;
  uid: string;
  exp: number;
  [key: string]: unknown;
}

interface OAuthStateCookiePayload {
  state: string;
  nonce: string;
  exp: number;
  [key: string]: unknown;
}

export interface AuthContext {
  mode: AuthMode;
  authenticated: boolean;
  user: AuthUser | null;
  workspace: AuthWorkspace | null;
  sessionId: string | null;
}

const DevLoginSchema = z
  .object({
    accountId: z.string().trim().min(1).max(64).optional(),
    email: z.string().trim().email().max(254).optional(),
    name: z.string().trim().min(1).max(120).optional(),
  })
  .strict();

const ByokProviderSchema = z.enum(['openai', 'anthropic', 'gemini']);

const SaveByokKeySchema = z
  .object({
    provider: ByokProviderSchema,
    apiKey: z.string().trim().min(8).max(512),
  })
  .strict();

const WorkspaceOnboardingSchema = z
  .object({
    workspaceName: z.string().trim().min(1).max(80).optional(),
    starterTemplates: z.array(z.string().trim().min(1).max(64)).max(8).optional(),
  })
  .strict();

export class AuthController {
  readonly mode: AuthMode;
  readonly devAuthEnabled: boolean;
  readonly google: GoogleOAuthConfig | null;
  readonly publicOrigin: string | null;
  readonly allowedOrigins: string[];
  readonly trustProxy: boolean;
  readonly sessionTtlSeconds: number;
  readonly secrets: AuthSecretRing | null;
  readonly tenants: TenantManager | null;
  private readonly runtime: Runtime;
  private readonly fetchImpl: typeof fetch;
  private readonly clock: () => Date;
  private readonly ownsTenants: boolean;

  constructor(runtime: Runtime, options: AuthConfigOptions = {}) {
    this.runtime = runtime;
    this.mode = options.mode ?? resolveAuthMode();
    this.devAuthEnabled = options.devAuthEnabled ?? isDevAuthEnabled();
    this.google = options.google !== undefined ? options.google : resolveGoogleOAuthFromEnv();
    this.publicOrigin = options.publicOrigin !== undefined ? options.publicOrigin : resolvePublicOriginFromEnv();
    this.allowedOrigins = options.allowedOrigins ?? resolveAllowedOriginsFromEnv();
    this.trustProxy = options.trustProxy ?? resolveTrustProxyFromEnv();
    this.sessionTtlSeconds = options.sessionTtlSeconds ?? DEFAULT_SESSION_TTL_SECONDS;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.clock = options.clock ?? (() => new Date());

    const defaultContentOrigin = `${this.publicOrigin ?? `http://127.0.0.1:${runtime.port}`}/tenant-content`;

    if (this.mode === 'oauth') {
      this.secrets = new AuthSecretRing(runtime.dataDir, this.clock);
      if (options.tenants) {
        this.tenants = options.tenants;
        this.tenants.setSecretDeriver(this.secrets);
        this.tenants.setDefaultContentOrigin(defaultContentOrigin);
        this.ownsTenants = false;
      } else {
        this.tenants = new TenantManager({
          dataDir: runtime.dataDir,
          baseRuntime: runtime,
          maxOpenStores: options.maxOpenStores,
          boilerplateDir: options.boilerplateDir,
          clock: this.clock,
          secretDeriver: this.secrets,
          defaultContentOrigin,
        });
        this.ownsTenants = true;
      }
    } else {
      this.secrets = null;
      this.tenants = options.tenants ?? null;
      this.ownsTenants = false;
    }
  }

  /** Origins permitted to issue browser mutations against this server. */
  trustedOrigins(): string[] {
    const loopback = [
      `http://127.0.0.1:${this.runtime.port}`,
      `http://localhost:${this.runtime.port}`,
      'http://127.0.0.1:5176',
      'http://localhost:5176',
      'http://127.0.0.1:5177',
      'http://localhost:5177',
    ];
    if (this.mode !== 'oauth') return loopback;
    const set = new Set(loopback);
    if (this.publicOrigin) set.add(this.publicOrigin);
    for (const origin of this.allowedOrigins) set.add(origin);
    return [...set];
  }

  /** Validates Host header: loopback always allowed; configured public/allowed origin hosts also allowed in oauth mode. */
  isAllowedHost(host: string): boolean {
    if (/^(127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/.test(host)) return true;
    if (this.mode !== 'oauth') return false;
    for (const origin of this.trustedOrigins()) {
      try {
        if (new URL(origin).host.toLowerCase() === host.toLowerCase()) return true;
      } catch {
        // Ignore malformed origins.
      }
    }
    return false;
  }

  private isSecureRequest(c: Context): boolean {
    if (this.publicOrigin?.startsWith('https://')) return true;
    if (this.trustProxy && c.req.header('x-forwarded-proto')?.split(',')[0]?.trim().toLowerCase() === 'https') {
      return true;
    }
    try {
      return new URL(c.req.url).protocol === 'https:';
    } catch {
      return false;
    }
  }

  private resolveRequestOrigin(c: Context): string {
    if (this.publicOrigin) return this.publicOrigin;
    const host = c.req.header('host');
    if (host && this.isAllowedHost(host)) {
      const proto = this.isSecureRequest(c) ? 'https' : 'http';
      return `${proto}://${host}`;
    }
    return `http://127.0.0.1:${this.runtime.port}`;
  }

  private resolveCallbackUrl(c: Context): string {
    if (this.google?.redirectUri) return this.google.redirectUri;
    if (this.publicOrigin) return `${this.publicOrigin}/api/auth/google/callback`;
    const host = c.req.header('host') ?? `127.0.0.1:${this.runtime.port}`;
    const proto = this.isSecureRequest(c) ? 'https' : 'http';
    return `${proto}://${host}/api/auth/google/callback`;
  }

  localOwnerUser(): AuthUser {
    return {
      id: 'local-owner',
      email: null,
      name: this.runtime.config.owner?.trim() || 'Local Owner',
      avatarUrl: null,
      role: 'owner',
      isLocal: true,
      createdAt: new Date(0).toISOString(),
    };
  }

  localWorkspace(): AuthWorkspace {
    return {
      id: 'local',
      slug: 'local',
      status: 'ready',
      boilerplateVersion: AUTH_BOILERPLATE_VERSION,
      provisionedAt: new Date(0).toISOString(),
    };
  }

  private toPublicUser(user: TenantUser): AuthUser {
    return {
      id: user.id,
      email: user.email,
      name: user.name,
      avatarUrl: user.avatarUrl,
      role: user.role,
      isLocal: false,
      createdAt: user.createdAt,
    };
  }

  private toPublicWorkspace(workspace: TenantWorkspace): AuthWorkspace {
    const displayName = this.tenants
      ? this.tenants.readWorkspaceDisplayName(workspace.dataDir, workspace.slug)
      : workspace.slug;
    return {
      id: workspace.id,
      slug: workspace.slug,
      displayName,
      status: workspace.status,
      boilerplateVersion: workspace.boilerplateVersion,
      provisionedAt: workspace.provisionedAt,
      stats: this.tenants ? this.tenants.readWorkspaceStats(workspace.dataDir) : undefined,
    };
  }

  /** Resolves the current session strictly from the signed HttpOnly cookie + server-side sessions table. */
  resolveRequestAuth(c: Context): AuthContext {
    if (this.mode === 'local') {
      return {
        mode: 'local',
        authenticated: true,
        user: this.localOwnerUser(),
        workspace: this.localWorkspace(),
        sessionId: null,
      };
    }
    if (!this.secrets || !this.tenants) {
      return { mode: 'oauth', authenticated: false, user: null, workspace: null, sessionId: null };
    }
    const cookies = parseCookies(c.req.header('cookie'));
    const rawCookie = cookies[SESSION_COOKIE_NAME];
    if (!rawCookie) {
      return { mode: 'oauth', authenticated: false, user: null, workspace: null, sessionId: null };
    }
    const payload = this.secrets.verify<SessionCookiePayload>(rawCookie);
    if (!payload || typeof payload.sid !== 'string' || typeof payload.uid !== 'string' || typeof payload.exp !== 'number') {
      return { mode: 'oauth', authenticated: false, user: null, workspace: null, sessionId: null };
    }
    if (payload.exp <= Math.floor(this.clock().getTime() / 1000)) {
      return { mode: 'oauth', authenticated: false, user: null, workspace: null, sessionId: null };
    }
    const activeSession = this.tenants.findActiveSession(payload.sid, payload.uid);
    if (!activeSession) {
      return { mode: 'oauth', authenticated: false, user: null, workspace: null, sessionId: null };
    }
    const user = this.tenants.getUserById(activeSession.userId);
    const workspace = this.tenants.getWorkspaceByUserId(activeSession.userId);
    if (!user || !workspace || workspace.status !== 'ready') {
      return { mode: 'oauth', authenticated: false, user: null, workspace: null, sessionId: null };
    }
    return {
      mode: 'oauth',
      authenticated: true,
      user: this.toPublicUser(user),
      workspace: this.toPublicWorkspace(workspace),
      sessionId: activeSession.id,
    };
  }

  private issueSessionCookie(c: Context, userId: string): string {
    if (!this.secrets || !this.tenants) {
      throw new AuthError('AUTH_NOT_CONFIGURED', 'OAuth mode is not initialized.', 503);
    }
    const { sessionId } = this.tenants.createSession({
      userId,
      ttlSeconds: this.sessionTtlSeconds,
      userAgent: c.req.header('user-agent') ?? null,
      ip: this.trustProxy ? (c.req.header('x-forwarded-for')?.split(',')[0]?.trim() ?? null) : null,
    });
    const exp = Math.floor(this.clock().getTime() / 1000) + this.sessionTtlSeconds;
    const signed = this.secrets.sign({ sid: sessionId, uid: userId, exp });
    appendSetCookie(
      c,
      serializeCookie(SESSION_COOKIE_NAME, signed, {
        maxAge: this.sessionTtlSeconds,
        secure: this.isSecureRequest(c),
        httpOnly: true,
        sameSite: 'Lax',
      }),
    );
    return sessionId;
  }

  private clearSessionCookie(c: Context) {
    appendSetCookie(
      c,
      serializeCookie(SESSION_COOKIE_NAME, '', {
        maxAge: 0,
        secure: this.isSecureRequest(c),
        httpOnly: true,
        sameSite: 'Lax',
      }),
    );
  }

  private clearOAuthStateCookie(c: Context) {
    appendSetCookie(
      c,
      serializeCookie(OAUTH_STATE_COOKIE_NAME, '', {
        maxAge: 0,
        secure: this.isSecureRequest(c),
        httpOnly: true,
        sameSite: 'Lax',
      }),
    );
  }

  /** Registers `/api/auth/*` routes on the Hono app. */
  registerRoutes(app: Hono) {
    app.get('/api/auth/session', c => {
      const auth = this.resolveRequestAuth(c);
      if (this.mode === 'oauth' && !auth.authenticated && parseCookies(c.req.header('cookie'))[SESSION_COOKIE_NAME]) {
        // Clear stale or tampered cookie proactively.
        this.clearSessionCookie(c);
      }
      const response: AuthSessionResponse = {
        mode: this.mode,
        authenticated: auth.authenticated,
        googleConfigured: Boolean(this.google),
        devAuthEnabled: this.mode === 'oauth' && this.devAuthEnabled,
        ...(this.mode === 'oauth' && this.devAuthEnabled ? { devAccounts: [...DEFAULT_DEV_ACCOUNTS] } : {}),
        user: auth.user,
        workspace: auth.workspace,
      };
      return c.json(response);
    });

    app.get('/api/auth/workspace', c => {
      const auth = this.resolveRequestAuth(c);
      if (!auth.authenticated || !auth.user || !auth.workspace) {
        return c.json({ error: 'Authentication required.', code: 'AUTH_REQUIRED' }, 401);
      }
      if (this.mode === 'local') {
        const response: AuthWorkspaceResponse = {
          mode: 'local',
          user: auth.user,
          workspace: auth.workspace,
          profile: {
            id: auth.user.id,
            email: auth.user.email,
            name: auth.user.name,
            workspaceId: auth.workspace.id,
            workspaceSlug: auth.workspace.slug,
            boilerplateVersion: auth.workspace.boilerplateVersion,
            provisionedAt: auth.workspace.provisionedAt,
            skills: [],
            memoryFiles: [],
            wikiEntries: [],
          },
        };
        return c.json(response);
      }
      const profile = this.tenants!.getWorkspaceProfile(auth.user.id);
      const response: AuthWorkspaceResponse = {
        mode: 'oauth',
        user: auth.user,
        workspace: auth.workspace,
        profile,
      };
      return c.json(response);
    });

    app.get('/api/auth/google/start', c => {
      if (this.mode !== 'oauth') {
        return c.json({ error: 'OAuth sign-in is disabled in local mode.', code: 'AUTH_MODE_LOCAL' }, 400);
      }
      if (!this.google || !this.secrets || !this.tenants) {
        return c.json({ error: 'Google OAuth is not configured on this server.', code: 'AUTH_PROVIDER_NOT_CONFIGURED' }, 503);
      }
      const redirectTo = sanitizeRedirectPath(c.req.query('redirectTo'));
      const state = randomBytes(32).toString('hex');
      const nonce = randomBytes(24).toString('hex');
      const pkce = generatePkcePair();

      this.tenants.createOAuthFlow({
        state,
        codeVerifier: pkce.codeVerifier,
        nonce,
        redirectTo,
        ttlSeconds: 600,
      });

      const exp = Math.floor(this.clock().getTime() / 1000) + 600;
      const stateCookie = this.secrets.sign({ state, nonce, exp });
      appendSetCookie(
        c,
        serializeCookie(OAUTH_STATE_COOKIE_NAME, stateCookie, {
          maxAge: 600,
          secure: this.isSecureRequest(c),
          httpOnly: true,
          sameSite: 'Lax',
        }),
      );

      const authorizeBase = this.google.authorizeUrl ?? 'https://accounts.google.com/o/oauth2/v2/auth';
      const url = new URL(authorizeBase);
      url.searchParams.set('client_id', this.google.clientId);
      url.searchParams.set('redirect_uri', this.resolveCallbackUrl(c));
      url.searchParams.set('response_type', 'code');
      url.searchParams.set('scope', 'openid email profile');
      url.searchParams.set('state', state);
      url.searchParams.set('nonce', nonce);
      url.searchParams.set('code_challenge', pkce.codeChallenge);
      url.searchParams.set('code_challenge_method', pkce.method);
      url.searchParams.set('prompt', 'select_account');

      return c.redirect(url.toString(), 302);
    });

    app.get('/api/auth/google/callback', async c => {
      if (this.mode !== 'oauth') {
        return c.json({ error: 'OAuth sign-in is disabled in local mode.', code: 'AUTH_MODE_LOCAL' }, 400);
      }
      const failRedirect = (code: string) => {
        this.clearOAuthStateCookie(c);
        return c.redirect(`/?authError=${encodeURIComponent(code)}`, 302);
      };
      if (!this.google || !this.secrets || !this.tenants) {
        return failRedirect('AUTH_PROVIDER_NOT_CONFIGURED');
      }

      const oauthError = c.req.query('error');
      if (oauthError) {
        return failRedirect('OAUTH_PROVIDER_ERROR');
      }

      const code = c.req.query('code')?.trim();
      const state = c.req.query('state')?.trim();
      if (!code || !state) {
        return failRedirect('OAUTH_PARAMS_MISSING');
      }

      // Login-CSRF protection: verify signed state cookie matches the state query param.
      const cookies = parseCookies(c.req.header('cookie'));
      const stateCookiePayload = this.secrets.verify<OAuthStateCookiePayload>(cookies[OAUTH_STATE_COOKIE_NAME]);
      this.clearOAuthStateCookie(c);

      if (
        !stateCookiePayload
        || typeof stateCookiePayload.state !== 'string'
        || typeof stateCookiePayload.exp !== 'number'
        || stateCookiePayload.exp <= Math.floor(this.clock().getTime() / 1000)
        || !constantTimeStringEqual(stateCookiePayload.state, state)
      ) {
        return failRedirect('OAUTH_STATE_MISMATCH');
      }

      // Consume one-time PKCE flow atomically from tenants.sqlite (prevents replay attacks).
      const flow = this.tenants.consumeOAuthFlow(state);
      if (!flow) {
        return failRedirect('OAUTH_STATE_INVALID');
      }

      const tokenUrl = this.google.tokenUrl ?? 'https://oauth2.googleapis.com/token';
      const tokenBody = new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        client_id: this.google.clientId,
        client_secret: this.google.clientSecret,
        redirect_uri: this.resolveCallbackUrl(c),
        code_verifier: flow.codeVerifier,
      });

      let tokenRes: Response;
      try {
        tokenRes = await this.fetchImpl(tokenUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
          body: tokenBody.toString(),
        });
      } catch {
        return failRedirect('OAUTH_TOKEN_EXCHANGE_FAILED');
      }
      if (!tokenRes.ok) {
        return failRedirect('OAUTH_TOKEN_EXCHANGE_FAILED');
      }
      const tokenJson = (await tokenRes.json().catch(() => null)) as {
        access_token?: string;
        id_token?: string;
      } | null;
      if (!tokenJson?.access_token) {
        return failRedirect('OAUTH_TOKEN_INVALID');
      }

      // Strict validation of nonce and audience whenever an OIDC id_token is returned.
      let idTokenSub: string | null = null;
      if (tokenJson.id_token) {
        const claims = decodeJwtPayloadUnsafe(tokenJson.id_token);
        if (!claims) {
          return failRedirect('OAUTH_ID_TOKEN_INVALID');
        }
        if (typeof claims.nonce !== 'string' || !constantTimeStringEqual(claims.nonce, flow.nonce)) {
          return failRedirect('OAUTH_NONCE_MISMATCH');
        }
        const audMatches = typeof claims.aud === 'string'
          ? claims.aud === this.google.clientId
          : Array.isArray(claims.aud) && claims.aud.includes(this.google.clientId);
        if (!audMatches) {
          return failRedirect('OAUTH_AUDIENCE_MISMATCH');
        }
        if (typeof claims.sub === 'string' && claims.sub.trim()) {
          idTokenSub = claims.sub.trim();
        }
      }

      const userInfoUrl = this.google.userInfoUrl ?? 'https://openidconnect.googleapis.com/v1/userinfo';
      let profileRes: Response;
      try {
        profileRes = await this.fetchImpl(userInfoUrl, {
          headers: { Authorization: `Bearer ${tokenJson.access_token}`, Accept: 'application/json' },
        });
      } catch {
        return failRedirect('OAUTH_USERINFO_FAILED');
      }
      if (!profileRes.ok) {
        return failRedirect('OAUTH_USERINFO_FAILED');
      }
      const profile = (await profileRes.json().catch(() => null)) as {
        sub?: string;
        email?: string;
        email_verified?: boolean;
        name?: string;
        picture?: string;
      } | null;
      if (!profile?.sub || !profile?.email) {
        return failRedirect('OAUTH_PROFILE_INVALID');
      }
      if (idTokenSub && !constantTimeStringEqual(idTokenSub, profile.sub)) {
        return failRedirect('OAUTH_SUBJECT_MISMATCH');
      }
      if (profile.email_verified !== true) {
        return failRedirect('OAUTH_EMAIL_UNVERIFIED');
      }

      let user: TenantUser;
      let newlyProvisioned: boolean;
      try {
        const upserted = this.tenants.upsertOAuthUser({
          provider: 'google',
          providerAccountId: profile.sub,
          email: profile.email,
          name: profile.name || profile.email.split('@')[0],
          avatarUrl: profile.picture ?? null,
        });
        user = upserted.user;
        newlyProvisioned = upserted.newlyProvisioned;
      } catch (error) {
        if (error instanceof TenantError) {
          return failRedirect(error.code);
        }
        return failRedirect('OAUTH_PROVISION_FAILED');
      }

      this.issueSessionCookie(c, user.id);

      const target = sanitizeRedirectPath(flow.redirectTo);
      const destination = newlyProvisioned
        ? `${target}${target.includes('?') ? '&' : '?'}welcome=1`
        : target;
      return c.redirect(destination, 302);
    });

    app.post('/api/auth/dev-login', async c => {
      if (this.mode !== 'oauth' || !this.devAuthEnabled || !this.tenants) {
        return c.json({ error: 'Dev account switcher is disabled.', code: 'DEV_AUTH_DISABLED' }, 403);
      }
      const input = DevLoginSchema.parse(await c.req.json());
      let providerAccountId: string;
      let email: string;
      let name: string;
      let avatarUrl: string | null = null;

      if (input.accountId) {
        const preset = DEFAULT_DEV_ACCOUNTS.find(item => item.id === input.accountId);
        if (!preset) {
          return c.json({ error: 'Unknown dev account preset.', code: 'DEV_ACCOUNT_NOT_FOUND' }, 404);
        }
        providerAccountId = preset.id;
        email = preset.email;
        name = preset.name;
        avatarUrl = preset.avatarUrl;
      } else if (input.email) {
        email = input.email.trim().toLowerCase();
        name = input.name?.trim() || email.split('@')[0];
        providerAccountId = `dev-email:${email}`;
      } else {
        return c.json({ error: 'Provide accountId or email.', code: 'INVALID_INPUT' }, 400);
      }

      const { user, workspace, newlyProvisioned } = this.tenants.upsertOAuthUser({
        provider: 'dev',
        providerAccountId,
        email,
        name,
        avatarUrl,
      });
      this.issueSessionCookie(c, user.id);

      return c.json({
        ok: true,
        newlyProvisioned,
        user: this.toPublicUser(user),
        workspace: this.toPublicWorkspace(workspace),
      });
    });

    app.post('/api/auth/logout', c => {
      if (this.mode === 'local') {
        return c.json({ ok: true, mode: 'local' });
      }
      const auth = this.resolveRequestAuth(c);
      if (auth.sessionId && this.tenants) {
        this.tenants.revokeSession(auth.sessionId);
      }
      this.clearSessionCookie(c);
      return c.json({ ok: true, mode: 'oauth' });
    });

    app.patch('/api/auth/workspace', async c => {
      const auth = this.resolveRequestAuth(c);
      if (!auth.authenticated || !auth.user) {
        return c.json({ error: 'Authentication required.', code: 'AUTH_REQUIRED' }, 401);
      }
      if (this.mode !== 'oauth' || !this.tenants) {
        return c.json({ error: 'Workspace customization is available in multi-user mode.', code: 'AUTH_MODE_LOCAL' }, 400);
      }
      const input = WorkspaceOnboardingSchema.parse(await c.req.json());
      const { workspace, profile } = this.tenants.updateWorkspaceOnboarding(auth.user.id, input);
      return c.json({
        ok: true,
        workspace: this.toPublicWorkspace(workspace),
        profile,
      });
    });

    // Owner-only BYOK AI key management (declared `R` in OBSERVER_GET_ROUTES).
    app.get('/api/auth/account/keys', c => {
      const auth = this.resolveRequestAuth(c);
      if (!auth.authenticated || !auth.user) {
        return c.json({ error: 'Authentication required.', code: 'AUTH_REQUIRED' }, 401);
      }
      if (this.mode !== 'oauth' || !this.tenants) {
        const empty: AccountKeysResponse = {
          mode: 'local',
          keys: BYOK_PROVIDERS.map(provider => ({ provider, configured: false, hint: null, updatedAt: null })),
        };
        return c.json(empty);
      }
      const response: AccountKeysResponse = {
        mode: 'oauth',
        keys: this.tenants.listTenantKeys(auth.user.id),
      };
      return c.json(response);
    });

    app.put('/api/auth/account/keys', async c => {
      const auth = this.resolveRequestAuth(c);
      if (!auth.authenticated || !auth.user) {
        return c.json({ error: 'Authentication required.', code: 'AUTH_REQUIRED' }, 401);
      }
      if (this.mode !== 'oauth' || !this.tenants) {
        return c.json({ error: 'BYOK key vault is available in OAuth multi-tenant mode.', code: 'AUTH_MODE_LOCAL' }, 400);
      }
      const input = SaveByokKeySchema.parse(await c.req.json());
      const key = this.tenants.setTenantKey(auth.user.id, input.provider, input.apiKey);
      return c.json({ ok: true, key, keys: this.tenants.listTenantKeys(auth.user.id) });
    });

    app.delete('/api/auth/account/keys/:provider', c => {
      const auth = this.resolveRequestAuth(c);
      if (!auth.authenticated || !auth.user) {
        return c.json({ error: 'Authentication required.', code: 'AUTH_REQUIRED' }, 401);
      }
      if (this.mode !== 'oauth' || !this.tenants) {
        return c.json({ error: 'BYOK key vault is available in OAuth multi-tenant mode.', code: 'AUTH_MODE_LOCAL' }, 400);
      }
      const provider = ByokProviderSchema.parse(c.req.param('provider'));
      const key = this.tenants.deleteTenantKey(auth.user.id, provider);
      return c.json({ ok: true, key, keys: this.tenants.listTenantKeys(auth.user.id) });
    });

    app.post('/api/auth/account/keys/:provider/test', async c => {
      const auth = this.resolveRequestAuth(c);
      if (!auth.authenticated || !auth.user) {
        return c.json({ error: 'Authentication required.', code: 'AUTH_REQUIRED' }, 401);
      }
      if (this.mode !== 'oauth' || !this.tenants) {
        return c.json({ error: 'BYOK key vault is available in OAuth multi-tenant mode.', code: 'AUTH_MODE_LOCAL' }, 400);
      }
      const provider: ByokProvider = ByokProviderSchema.parse(c.req.param('provider'));
      const keys = this.tenants.getTenantDecryptedKeys(auth.user.id);
      const rawKey = keys[provider];
      if (!rawKey) {
        const res: AccountKeyTestResponse = {
          ok: false,
          provider,
          status: 'unconfigured',
          message: `No ${provider} API key saved yet.`,
        };
        return c.json(res);
      }
      try {
        let probe: Response;
        if (provider === 'openai') {
          probe = await this.fetchImpl('https://api.openai.com/v1/models', {
            method: 'GET',
            headers: { Authorization: `Bearer ${rawKey}`, Accept: 'application/json' },
            signal: AbortSignal.timeout(8_000),
          });
        } else if (provider === 'anthropic') {
          probe = await this.fetchImpl('https://api.anthropic.com/v1/models', {
            method: 'GET',
            headers: { 'x-api-key': rawKey, 'anthropic-version': '2023-06-01', Accept: 'application/json' },
            signal: AbortSignal.timeout(8_000),
          });
        } else {
          probe = await this.fetchImpl(`https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(rawKey)}`, {
            method: 'GET',
            headers: { Accept: 'application/json' },
            signal: AbortSignal.timeout(8_000),
          });
        }
        if (probe.ok) {
          const res: AccountKeyTestResponse = {
            ok: true,
            provider,
            status: 'valid',
            message: 'Key verified with provider.',
          };
          return c.json(res);
        }
        const res: AccountKeyTestResponse = {
          ok: false,
          provider,
          status: 'invalid',
          message: `Provider rejected this key (HTTP ${probe.status}).`,
        };
        return c.json(res);
      } catch {
        const res: AccountKeyTestResponse = {
          ok: false,
          provider,
          status: 'unreachable',
          message: 'Could not reach provider right now; key remains saved encrypted.',
        };
        return c.json(res);
      }
    });

    // Owner-only portable JSON export of ONLY the authenticated user's isolated workspace (declared `R` in OBSERVER_GET_ROUTES).
    app.get('/api/auth/account/export', c => {
      const auth = this.resolveRequestAuth(c);
      if (!auth.authenticated || !auth.user) {
        return c.json({ error: 'Authentication required.', code: 'AUTH_REQUIRED' }, 401);
      }
      if (this.mode !== 'oauth' || !this.tenants) {
        return c.json({ error: 'Workspace export is available in OAuth multi-tenant mode.', code: 'AUTH_MODE_LOCAL' }, 400);
      }
      const bundle = this.tenants.exportTenantWorkspace(auth.user.id);
      const safeSlug = bundle.workspace.slug.replace(/[^a-z0-9_-]/gi, '-') || 'workspace';
      c.header('Content-Disposition', `attachment; filename="master-board-${safeSlug}-export.json"`);
      c.header('Cache-Control', 'no-store');
      return c.json(bundle);
    });
  }

  /**
   * Strict multi-tenant isolation middleware for `oauth` mode.
   * - In `local` mode: no-op pass-through (zero friction, zero overhead).
   * - In `oauth` mode:
   *   - Allows `/api/auth/*`, `/api/health`, and public pre-login display bootstrap routes.
   *   - Requires a valid signed session cookie + active `tenants.sqlite` session for every other `/api/*` route.
   *   - Routes authenticated requests exclusively to that user's isolated `TenantContext` (`BoardStore` + `BoardService` + `Hono`).
   */
  isolationMiddleware() {
    return async (c: Context, next: Next) => {
      if (this.mode === 'local') return next();
      const path = c.req.path;
      // Auth routes and health run on the outer app directly.
      if (path.startsWith('/api/auth/') || path === '/api/health') return next();

      const auth = this.resolveRequestAuth(c);

      // Pre-login UI bootstrap in src/main.tsx fetches display settings & preferences before AuthGate mounts.
      if (!auth.authenticated) {
        if (c.req.method === 'GET' && path === '/api/display-settings') {
          return c.json(publicBoardSettings(newUserConfig()));
        }
        if (c.req.method === 'GET' && path === '/api/display-preferences') {
          return c.json({});
        }
        return c.json({ error: 'Authentication required.', code: 'AUTH_REQUIRED' }, 401);
      }

      if (!this.tenants || !auth.user) {
        return c.json({ error: 'Tenant manager unavailable.', code: 'TENANT_UNAVAILABLE' }, 503);
      }

      const tenantCtx = this.tenants.getTenantContext(auth.user.id);
      const tenantContentOrigin = `${this.resolveRequestOrigin(c)}/tenant-content`;
      tenantCtx.service.artifacts.contentOrigin = tenantContentOrigin;
      tenantCtx.service.pages.contentOrigin = tenantContentOrigin;
      const response = await tenantCtx.api.fetch(c.req.raw);
      return response;
    };
  }

  close() {
    if (this.ownsTenants && this.tenants) {
      this.tenants.close();
    }
  }
}

export function isTenantOrAuthError(error: unknown): error is AuthError | TenantError {
  return error instanceof AuthError || error instanceof TenantError;
}
