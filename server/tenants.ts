import { DatabaseSync } from 'node:sqlite';
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Hono } from 'hono';
import {
  AUTH_BOILERPLATE_VERSION,
  BYOK_PROVIDERS,
  type AuthUser,
  type AuthWorkspace,
  type AuthWorkspaceProfile,
  type AuthWorkspaceStats,
  type ByokKeyStatus,
  type ByokProvider,
  type WorkspaceExportBundle,
  type WorkspaceOnboardingInput,
} from '../shared/auth';
import { newUserConfig, type BoardConfig, type Runtime } from './config';
import { BoardStore } from './store';
import { BoardService } from './service';

export interface TenantSecretDeriver {
  deriveKey(purpose: string, kid?: string): { kid: string; key: Buffer } | null;
}

interface EncryptedSecretsFile {
  version: 1;
  kid: string;
  iv: string;
  tag: string;
  ciphertext: string;
  meta: Partial<Record<ByokProvider, { hint: string; updatedAt: string }>>;
}

export class TenantError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly status: 400 | 401 | 403 | 404 | 409 | 500 = 400,
  ) {
    super(message);
    this.name = 'TenantError';
  }
}

export interface TenantUser extends AuthUser {
  updatedAt: string;
  lastLoginAt: string | null;
}

export interface TenantWorkspace extends AuthWorkspace {
  userId: string;
  dataDir: string;
  updatedAt: string;
}

export interface TenantSession {
  id: string;
  userId: string;
  expiresAt: string;
  createdAt: string;
  lastSeenAt: string;
  revokedAt: string | null;
}

export interface OAuthFlowRecord {
  state: string;
  codeVerifier: string;
  nonce: string;
  redirectTo: string;
  createdAt: string;
  expiresAt: string;
}

export interface TenantUserProfileFile {
  schema: 'master-board.tenant-profile/1';
  id: string;
  email: string;
  name: string;
  avatarUrl: string | null;
  workspaceId: string;
  workspaceSlug: string;
  workspaceDisplayName?: string;
  boilerplateVersion: string;
  provisionedAt: string;
  paths: {
    database: string;
    config: string;
    memory: string;
    wiki: string;
    sources: string;
    skills: string;
  };
}

export interface TenantContext {
  userId: string;
  tenantDir: string;
  workspace: TenantWorkspace;
  store: BoardStore;
  service: BoardService;
  api: Hono;
  lastUsedAt: number;
}

export interface TenantManagerOptions {
  /** Global directory holding `tenants.sqlite` and `tenants/` (unless `tenantsDir` overrides). */
  dataDir: string;
  /** Base runtime used for shared port/settings defaults; tenant runtimes never share `home` or `dataDir`. */
  baseRuntime: Runtime;
  /** Override where per-user tenant directories live. Defaults to `<dataDir>/tenants`. */
  tenantsDir?: string;
  /** Override where `templates/user-boilerplate` lives. */
  boilerplateDir?: string;
  /** Maximum number of concurrently open per-tenant SQLite stores (LRU cache). */
  maxOpenStores?: number;
  /** Injectable clock for deterministic tests. */
  clock?: () => Date;
  /** Factory that creates the tenant-scoped Hono API for a tenant's BoardService. */
  createTenantApi?: (service: BoardService, userId: string) => Hono;
  /** Key derivation source for per-tenant AES-256-GCM BYOK secrets. */
  secretDeriver?: TenantSecretDeriver;
  /** Base content origin (e.g. `https://board.example.com/tenant-content`) for tenant iframes & bundles. */
  defaultContentOrigin?: string;
}

/** Strict allowlist for tenant IDs: lowercase ASCII alphanumeric, hyphen or underscore, no dots or slashes. */
export const TENANT_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{2,63}$/;
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const DEFAULT_BOILERPLATE_DIR = join(REPO_ROOT, 'templates', 'user-boilerplate');

const sha256Hex = (value: string) => createHash('sha256').update(value).digest('hex');

function isInside(parent: string, child: string): boolean {
  const rel = relative(parent, child);
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel);
}

function slugifyName(input: string, fallback: string): string {
  const base = input
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32);
  return base.length >= 2 ? base : fallback;
}

function readBoilerplateVersion(boilerplateDir: string): string {
  const manifestPath = join(boilerplateDir, 'manifest.json');
  try {
    const parsed = JSON.parse(readFileSync(manifestPath, 'utf8')) as { version?: unknown };
    if (typeof parsed.version === 'string' && parsed.version.trim()) return parsed.version.trim();
  } catch {
    // Fallback to shared constant if custom test boilerplate omits manifest.json.
  }
  return AUTH_BOILERPLATE_VERSION;
}

/** Recursively copies a template directory without following symlinks and without overwriting existing user files. */
function copyBoilerplateTree(srcRoot: string, srcDir: string, dstRoot: string, dstDir: string): void {
  if (!existsSync(srcDir)) return;
  mkdirSync(dstDir, { recursive: true, mode: 0o700 });
  for (const entry of readdirSync(srcDir, { withFileTypes: true })) {
    if (entry.name === '.' || entry.name === '..') continue;
    const srcPath = join(srcDir, entry.name);
    const dstPath = join(dstDir, entry.name);
    const stat = lstatSync(srcPath);
    if (stat.isSymbolicLink()) continue; // Never copy symlinks out of templates.
    if (!isInside(srcRoot, srcPath) || !isInside(dstRoot, dstPath)) {
      throw new TenantError('TENANT_PATH_ESCAPE', 'Boilerplate copy attempted to escape target directory.', 400);
    }
    if (stat.isDirectory()) {
      copyBoilerplateTree(srcRoot, srcPath, dstRoot, dstPath);
    } else if (stat.isFile()) {
      if (!existsSync(dstPath)) {
        copyFileSync(srcPath, dstPath);
        chmodSync(dstPath, 0o600);
      }
    }
  }
}

export class TenantManager {
  readonly db: DatabaseSync;
  readonly dbPath: string;
  readonly tenantsRoot: string;
  readonly boilerplateDir: string;
  readonly maxOpenStores: number;
  private readonly baseRuntime: Runtime;
  private readonly clock: () => Date;
  private createTenantApi?: (service: BoardService, userId: string) => Hono;
  private secretDeriver?: TenantSecretDeriver;
  private defaultContentOrigin: string;
  private readonly openTenants = new Map<string, TenantContext>();
  private closed = false;

  constructor(options: TenantManagerOptions) {
    mkdirSync(options.dataDir, { recursive: true, mode: 0o700 });
    this.tenantsRoot = resolve(options.tenantsDir ?? join(options.dataDir, 'tenants'));
    mkdirSync(this.tenantsRoot, { recursive: true, mode: 0o700 });
    this.boilerplateDir = resolve(options.boilerplateDir ?? DEFAULT_BOILERPLATE_DIR);
    this.maxOpenStores = Math.max(1, options.maxOpenStores ?? 32);
    this.baseRuntime = options.baseRuntime;
    this.clock = options.clock ?? (() => new Date());
    this.createTenantApi = options.createTenantApi;
    this.secretDeriver = options.secretDeriver;
    this.defaultContentOrigin = options.defaultContentOrigin ?? `http://127.0.0.1:${options.baseRuntime.port}/tenant-content`;

    this.dbPath = join(options.dataDir, 'tenants.sqlite');
    this.db = new DatabaseSync(this.dbPath);
    try { chmodSync(this.dbPath, 0o600); } catch { /* in-memory or restricted fs */ }
    this.db.exec(`
      PRAGMA journal_mode=WAL;
      PRAGMA synchronous=NORMAL;
      PRAGMA foreign_keys=ON;
      PRAGMA busy_timeout=5000;

      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        email TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL,
        avatar_url TEXT,
        role TEXT NOT NULL DEFAULT 'member',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        last_login_at TEXT
      );

      CREATE TABLE IF NOT EXISTS oauth_accounts (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        provider TEXT NOT NULL,
        provider_account_id TEXT NOT NULL,
        email TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE(provider, provider_account_id)
      );

      CREATE TABLE IF NOT EXISTS sessions (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        token_hash TEXT NOT NULL UNIQUE,
        expires_at TEXT NOT NULL,
        created_at TEXT NOT NULL,
        last_seen_at TEXT NOT NULL,
        revoked_at TEXT,
        user_agent TEXT,
        ip TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
      CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at);

      CREATE TABLE IF NOT EXISTS workspaces (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
        slug TEXT NOT NULL UNIQUE,
        data_dir TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'ready',
        boilerplate_version TEXT NOT NULL,
        provisioned_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS oauth_flows (
        state TEXT PRIMARY KEY,
        code_verifier TEXT NOT NULL,
        nonce TEXT NOT NULL,
        redirect_to TEXT NOT NULL,
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        used_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_oauth_flows_expires ON oauth_flows(expires_at);
    `);
  }

  /** Attaches the per-tenant API builder (called once during server bootstrap). */
  setTenantApiFactory(factory: (service: BoardService, userId: string) => Hono) {
    this.createTenantApi = factory;
  }

  setSecretDeriver(deriver: TenantSecretDeriver) {
    this.secretDeriver = deriver;
  }

  setDefaultContentOrigin(origin: string) {
    this.defaultContentOrigin = origin.replace(/\/+$/, '');
  }

  private assertOpen() {
    if (this.closed) throw new TenantError('TENANT_MANAGER_CLOSED', 'Tenant manager is closed.', 500);
  }

  /** Validates a tenant user ID and resolves its isolated directory with strict path-traversal protection. */
  resolveTenantDir(userId: string): string {
    if (
      typeof userId !== 'string'
      || !TENANT_ID_PATTERN.test(userId)
      || userId.includes('..')
      || userId.includes('/')
      || userId.includes('\\')
      || userId.includes('\0')
    ) {
      throw new TenantError('INVALID_TENANT_ID', 'Invalid tenant identifier.', 400);
    }
    const rootReal = realpathSync(this.tenantsRoot);
    const candidate = resolve(rootReal, userId);
    if (!isInside(rootReal, candidate) || basename(candidate) !== userId || dirname(candidate) !== rootReal) {
      throw new TenantError('TENANT_PATH_TRAVERSAL', 'Tenant path escapes the tenants root.', 403);
    }
    if (existsSync(candidate)) {
      const stat = lstatSync(candidate);
      if (stat.isSymbolicLink() || !stat.isDirectory()) {
        throw new TenantError('TENANT_PATH_INVALID', 'Tenant directory must be a regular directory.', 403);
      }
      const realCandidate = realpathSync(candidate);
      if (!isInside(rootReal, realCandidate) || realCandidate !== candidate) {
        throw new TenantError('TENANT_PATH_TRAVERSAL', 'Tenant symlink escape rejected.', 403);
      }
    }
    return candidate;
  }

  private rowToUser(row: Record<string, unknown>): TenantUser {
    return {
      id: String(row.id),
      email: row.email == null ? null : String(row.email),
      name: String(row.name),
      avatarUrl: row.avatar_url == null ? null : String(row.avatar_url),
      role: row.role === 'owner' ? 'owner' : 'member',
      isLocal: false,
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
      lastLoginAt: row.last_login_at == null ? null : String(row.last_login_at),
    };
  }

  private rowToWorkspace(row: Record<string, unknown>): TenantWorkspace {
    return {
      id: String(row.id),
      userId: String(row.user_id),
      slug: String(row.slug),
      dataDir: String(row.data_dir),
      status: (row.status === 'provisioning' || row.status === 'suspended') ? row.status : 'ready',
      boilerplateVersion: String(row.boilerplate_version),
      provisionedAt: String(row.provisioned_at),
      updatedAt: String(row.updated_at),
    };
  }

  getUserById(userId: string): TenantUser | null {
    this.assertOpen();
    if (!TENANT_ID_PATTERN.test(userId)) return null;
    const row = this.db.prepare('SELECT * FROM users WHERE id = ?').get(userId) as Record<string, unknown> | undefined;
    return row ? this.rowToUser(row) : null;
  }

  getUserByEmail(email: string): TenantUser | null {
    this.assertOpen();
    const normalized = email.trim().toLowerCase();
    const row = this.db.prepare('SELECT * FROM users WHERE email = ?').get(normalized) as Record<string, unknown> | undefined;
    return row ? this.rowToUser(row) : null;
  }

  getWorkspaceByUserId(userId: string): TenantWorkspace | null {
    this.assertOpen();
    if (!TENANT_ID_PATTERN.test(userId)) return null;
    const row = this.db.prepare('SELECT * FROM workspaces WHERE user_id = ?').get(userId) as Record<string, unknown> | undefined;
    return row ? this.rowToWorkspace(row) : null;
  }

  listUsers(): TenantUser[] {
    this.assertOpen();
    const rows = this.db.prepare('SELECT * FROM users ORDER BY created_at ASC').all() as Record<string, unknown>[];
    return rows.map(row => this.rowToUser(row));
  }

  /** Creates or updates a user authenticated via Google OAuth or local dev switcher and ensures their isolated workspace is provisioned. */
  upsertOAuthUser(input: {
    provider: 'google' | 'dev';
    providerAccountId: string;
    email: string;
    name: string;
    avatarUrl?: string | null;
  }): { user: TenantUser; workspace: TenantWorkspace; newlyProvisioned: boolean } {
    this.assertOpen();
    const email = input.email.trim().toLowerCase();
    const name = input.name.trim() || email.split('@')[0] || 'User';
    const avatarUrl = input.avatarUrl?.trim() || null;
    const providerAccountId = input.providerAccountId.trim();
    if (!email || !email.includes('@')) {
      throw new TenantError('INVALID_EMAIL', 'A valid email address is required.', 400);
    }
    if (!providerAccountId) {
      throw new TenantError('INVALID_PROVIDER_ACCOUNT', 'Provider account ID is required.', 400);
    }
    const now = this.clock().toISOString();

    this.db.exec('BEGIN IMMEDIATE');
    let userId: string;
    try {
      const existingOauth = this.db
        .prepare('SELECT user_id FROM oauth_accounts WHERE provider = ? AND provider_account_id = ?')
        .get(input.provider, providerAccountId) as { user_id: string } | undefined;

      if (existingOauth) {
        userId = existingOauth.user_id;
        this.db
          .prepare('UPDATE users SET name = ?, avatar_url = COALESCE(?, avatar_url), updated_at = ?, last_login_at = ? WHERE id = ?')
          .run(name, avatarUrl, now, now, userId);
        this.db
          .prepare('UPDATE oauth_accounts SET email = ?, updated_at = ? WHERE provider = ? AND provider_account_id = ?')
          .run(email, now, input.provider, providerAccountId);
      } else {
        const existingUser = this.db
          .prepare('SELECT id FROM users WHERE email = ?')
          .get(email) as { id: string } | undefined;

        if (existingUser) {
          const linkedProviders = this.db
            .prepare('SELECT provider, provider_account_id FROM oauth_accounts WHERE user_id = ?')
            .all(existingUser.id) as { provider: string; provider_account_id: string }[];
          const differentProvider = linkedProviders.some(row => row.provider !== input.provider);
          if (differentProvider) {
            throw new TenantError(
              'AUTH_PROVIDER_CONFLICT',
              'This email is already registered with a different authentication provider.',
              409,
            );
          }
          const differentSubject = linkedProviders.some(
            row => row.provider === input.provider && row.provider_account_id !== providerAccountId,
          );
          if (differentSubject) {
            throw new TenantError(
              'AUTH_ACCOUNT_CONFLICT',
              'This email is already linked to another account.',
              409,
            );
          }
          userId = existingUser.id;
          this.db
            .prepare('UPDATE users SET name = ?, avatar_url = COALESCE(?, avatar_url), updated_at = ?, last_login_at = ? WHERE id = ?')
            .run(name, avatarUrl, now, now, userId);
        } else {
          userId = `usr_${randomBytes(12).toString('hex')}`;
          this.db
            .prepare('INSERT INTO users (id, email, name, avatar_url, role, created_at, updated_at, last_login_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
            .run(userId, email, name, avatarUrl, 'member', now, now, now);
        }
        const oauthId = `oa_${randomBytes(12).toString('hex')}`;
        this.db
          .prepare('INSERT INTO oauth_accounts (id, user_id, provider, provider_account_id, email, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
          .run(oauthId, userId, input.provider, providerAccountId, email, now, now);
      }
      this.db.exec('COMMIT');
    } catch (error) {
      try { this.db.exec('ROLLBACK'); } catch { /* noop */ }
      throw error;
    }

    const user = this.getUserById(userId)!;
    const { workspace, newlyProvisioned } = this.ensureWorkspaceProvisioned(user);
    return { user, workspace, newlyProvisioned };
  }

  /** Idempotently provisions `tenants/<userId>/` with `board.sqlite`, `memory/`, `wiki/`, `sources/`, `skills/`, `config.json`, and `user.json`. */
  ensureWorkspaceProvisioned(user: TenantUser): { workspace: TenantWorkspace; newlyProvisioned: boolean } {
    this.assertOpen();
    const tenantDir = this.resolveTenantDir(user.id);
    const existing = this.getWorkspaceByUserId(user.id);
    const boilerplateVersion = readBoilerplateVersion(this.boilerplateDir);

    const memoryDir = join(tenantDir, 'memory');
    const memoryInboxDir = join(memoryDir, 'inbox');
    const wikiDir = join(tenantDir, 'wiki');
    const sourcesDir = join(tenantDir, 'sources');
    const skillsDir = join(tenantDir, 'skills');
    const dbPath = join(tenantDir, 'board.sqlite');
    const userJsonPath = join(tenantDir, 'user.json');
    const configJsonPath = join(tenantDir, 'config.json');

    const alreadyIntact = Boolean(
      existing
      && existsSync(tenantDir)
      && existsSync(dbPath)
      && existsSync(userJsonPath)
      && existsSync(skillsDir),
    );
    if (alreadyIntact && existing) {
      return {
        workspace: { ...existing, stats: this.readWorkspaceStats(tenantDir) },
        newlyProvisioned: false,
      };
    }

    mkdirSync(tenantDir, { recursive: true, mode: 0o700 });
    mkdirSync(memoryInboxDir, { recursive: true, mode: 0o700 });
    mkdirSync(wikiDir, { recursive: true, mode: 0o700 });
    mkdirSync(sourcesDir, { recursive: true, mode: 0o700 });
    mkdirSync(skillsDir, { recursive: true, mode: 0o700 });

    // Copy starter skills, memory, and wiki boilerplate without overwriting any existing user files.
    copyBoilerplateTree(this.boilerplateDir, join(this.boilerplateDir, 'skills'), tenantDir, skillsDir);
    copyBoilerplateTree(this.boilerplateDir, join(this.boilerplateDir, 'memory'), tenantDir, memoryDir);
    copyBoilerplateTree(this.boilerplateDir, join(this.boilerplateDir, 'wiki'), tenantDir, wikiDir);

    // Ensure fallback starter files even if a minimal custom boilerplateDir was supplied.
    const memoryIndexPath = join(memoryDir, 'MEMORY.md');
    if (!existsSync(memoryIndexPath)) {
      writeFileSync(memoryIndexPath, `# Personal Memory\n\nNo facts recorded yet for ${user.name}.\n`, { mode: 0o600 });
    }
    const wikiReadmePath = join(wikiDir, 'README.md');
    if (!existsSync(wikiReadmePath)) {
      writeFileSync(wikiReadmePath, `# Personal Wiki\n\nIsolated wiki space for ${user.name}.\n`, { mode: 0o600 });
    }

    const now = this.clock().toISOString();
    const workspaceId = existing?.id ?? `ws_${randomBytes(12).toString('hex')}`;
    const workspaceSlug = existing?.slug ?? this.allocateUniqueSlug(user.name || user.email?.split('@')[0] || user.id, user.id);

    if (!existsSync(configJsonPath)) {
      const tenantConfig: BoardConfig = {
        ...newUserConfig(),
        owner: user.name,
        skillsHome: skillsDir,
        sessionRoots: [],
        personal: {
          learningRoot: tenantDir,
          memoryRoot: memoryDir,
          wikiRoot: wikiDir,
          agentsEnabled: false,
        },
      };
      writeFileSync(configJsonPath, JSON.stringify(tenantConfig, null, 2) + '\n', { mode: 0o600 });
    }

    const profile: TenantUserProfileFile = {
      schema: 'master-board.tenant-profile/1',
      id: user.id,
      email: user.email ?? '',
      name: user.name,
      avatarUrl: user.avatarUrl,
      workspaceId,
      workspaceSlug,
      boilerplateVersion,
      provisionedAt: existing?.provisionedAt ?? now,
      paths: {
        database: 'board.sqlite',
        config: 'config.json',
        memory: 'memory',
        wiki: 'wiki',
        sources: 'sources',
        skills: 'skills',
      },
    };
    writeFileSync(userJsonPath, JSON.stringify(profile, null, 2) + '\n', { mode: 0o600 });

    // Initialize isolated board.sqlite schema right away.
    if (!existsSync(dbPath)) {
      const initStore = new BoardStore(dbPath, this.clock);
      initStore.close();
      chmodSync(dbPath, 0o600);
    }

    if (!existing) {
      this.db
        .prepare('INSERT INTO workspaces (id, user_id, slug, data_dir, status, boilerplate_version, provisioned_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .run(workspaceId, user.id, workspaceSlug, tenantDir, 'ready', boilerplateVersion, now, now);
    } else {
      this.db
        .prepare('UPDATE workspaces SET status = ?, boilerplate_version = ?, updated_at = ? WHERE user_id = ?')
        .run('ready', boilerplateVersion, now, user.id);
    }

    const workspace = this.getWorkspaceByUserId(user.id)!;
    return {
      workspace: { ...workspace, stats: this.readWorkspaceStats(tenantDir) },
      newlyProvisioned: !existing,
    };
  }

  private allocateUniqueSlug(preferred: string, userId: string): string {
    const base = slugifyName(preferred, userId.slice(4, 12));
    let candidate = base;
    for (let attempt = 0; attempt < 20; attempt++) {
      const taken = this.db.prepare('SELECT 1 FROM workspaces WHERE slug = ?').get(candidate);
      if (!taken) return candidate;
      candidate = `${base}-${randomBytes(2).toString('hex')}`;
    }
    return `${base}-${userId.slice(4, 12)}`;
  }

  readWorkspaceStats(tenantDir: string): AuthWorkspaceStats {
    const skillsDir = join(tenantDir, 'skills');
    let skillsCount = 0;
    try {
      skillsCount = readdirSync(skillsDir, { withFileTypes: true }).filter(
        entry => entry.isDirectory() && existsSync(join(skillsDir, entry.name, 'SKILL.md')),
      ).length;
    } catch {
      skillsCount = 0;
    }
    return {
      skillsCount,
      hasMemory: existsSync(join(tenantDir, 'memory', 'MEMORY.md')),
      hasWiki: existsSync(join(tenantDir, 'wiki')),
      hasSources: existsSync(join(tenantDir, 'sources')),
    };
  }

  getWorkspaceProfile(userId: string): AuthWorkspaceProfile {
    this.assertOpen();
    const user = this.getUserById(userId);
    const workspace = this.getWorkspaceByUserId(userId);
    if (!user || !workspace) throw new TenantError('TENANT_NOT_FOUND', 'Workspace not found.', 404);
    const tenantDir = this.resolveTenantDir(userId);

    const listDirEntries = (dir: string, onlySkillDirs = false): string[] => {
      try {
        return readdirSync(dir, { withFileTypes: true })
          .filter(entry => {
            if (entry.name.startsWith('.')) return false;
            if (onlySkillDirs) return entry.isDirectory() && existsSync(join(dir, entry.name, 'SKILL.md'));
            return entry.isFile();
          })
          .map(entry => entry.name)
          .sort();
      } catch {
        return [];
      }
    };

    let workspaceDisplayName: string | undefined;
    try {
      const profileJson = JSON.parse(readFileSync(join(tenantDir, 'user.json'), 'utf8')) as Partial<TenantUserProfileFile>;
      if (typeof profileJson.workspaceDisplayName === 'string' && profileJson.workspaceDisplayName.trim()) {
        workspaceDisplayName = profileJson.workspaceDisplayName.trim();
      }
    } catch {
      // Optional display name
    }

    return {
      id: user.id,
      email: user.email,
      name: user.name,
      workspaceId: workspace.id,
      workspaceSlug: workspace.slug,
      ...(workspaceDisplayName ? { workspaceDisplayName } : {}),
      boilerplateVersion: workspace.boilerplateVersion,
      provisionedAt: workspace.provisionedAt,
      skills: listDirEntries(join(tenantDir, 'skills'), true),
      memoryFiles: listDirEntries(join(tenantDir, 'memory')),
      wikiEntries: listDirEntries(join(tenantDir, 'wiki')),
    };
  }

  /** Resolves and returns an isolated tenant context from the LRU store cache. */
  getTenantContext(userId: string): TenantContext {
    this.assertOpen();
    const tenantDir = this.resolveTenantDir(userId);
    const cached = this.openTenants.get(userId);
    if (cached) {
      // Refresh LRU recency.
      this.openTenants.delete(userId);
      cached.lastUsedAt = this.clock().getTime();
      this.openTenants.set(userId, cached);
      return cached;
    }

    const user = this.getUserById(userId);
    const workspace = this.getWorkspaceByUserId(userId);
    if (!user || !workspace) {
      throw new TenantError('TENANT_NOT_FOUND', 'Tenant workspace does not exist.', 404);
    }
    if (workspace.status !== 'ready') {
      throw new TenantError('TENANT_UNAVAILABLE', `Tenant workspace is ${workspace.status}.`, 403);
    }
    if (!this.createTenantApi) {
      throw new TenantError('TENANT_API_UNCONFIGURED', 'Tenant API factory is not configured.', 500);
    }

    // Evict least-recently-used store when at capacity.
    while (this.openTenants.size >= this.maxOpenStores) {
      const oldestKey = this.openTenants.keys().next().value;
      if (!oldestKey) break;
      const oldest = this.openTenants.get(oldestKey)!;
      this.openTenants.delete(oldestKey);
      this.disposeContext(oldest);
    }

    const dbPath = join(tenantDir, 'board.sqlite');
    const store = new BoardStore(dbPath, this.clock);
    try { chmodSync(dbPath, 0o600); } catch { /* noop */ }

    let config: BoardConfig = newUserConfig();
    try {
      config = { ...config, ...JSON.parse(readFileSync(join(tenantDir, 'config.json'), 'utf8')) };
    } catch {
      config = {
        ...newUserConfig(),
        owner: user.name,
        skillsHome: join(tenantDir, 'skills'),
        sessionRoots: [],
        personal: {
          learningRoot: tenantDir,
          memoryRoot: join(tenantDir, 'memory'),
          wikiRoot: join(tenantDir, 'wiki'),
          agentsEnabled: false,
        },
      };
    }

    const tenantRuntime: Runtime = {
      config,
      dataDir: tenantDir,
      home: tenantDir,
      demo: false,
      port: this.baseRuntime.port,
      tenant: true,
    };
    const service = new BoardService(tenantRuntime, store);
    service.inputDelivery.stop();
    service.workDelivery.stop();
    service.native.reference = async () => null;
    service.artifacts.contentOrigin = this.defaultContentOrigin;
    service.pages.contentOrigin = this.defaultContentOrigin;
    const api = this.createTenantApi(service, userId);

    const context: TenantContext = {
      userId,
      tenantDir,
      workspace,
      store,
      service,
      api,
      lastUsedAt: this.clock().getTime(),
    };
    this.openTenants.set(userId, context);
    return context;
  }

  private disposeContext(ctx: TenantContext) {
    try { ctx.service.dispose(); } catch { /* noop */ }
    try { ctx.store.close(); } catch { /* noop */ }
  }

  openStoreCount(): number {
    return this.openTenants.size;
  }

  cachedTenantIds(): string[] {
    return [...this.openTenants.keys()];
  }

  // ── Server-side session persistence ────────────────────────────────────────

  createSession(input: {
    userId: string;
    ttlSeconds: number;
    userAgent?: string | null;
    ip?: string | null;
  }): { sessionId: string; session: TenantSession } {
    this.assertOpen();
    this.resolveTenantDir(input.userId);
    const now = this.clock();
    const sessionId = `ses_${randomBytes(24).toString('hex')}`;
    const tokenHash = sha256Hex(sessionId);
    const createdAt = now.toISOString();
    const expiresAt = new Date(now.getTime() + input.ttlSeconds * 1000).toISOString();
    this.db
      .prepare('INSERT INTO sessions (id, user_id, token_hash, expires_at, created_at, last_seen_at, revoked_at, user_agent, ip) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?)')
      .run(sessionId, input.userId, tokenHash, expiresAt, createdAt, createdAt, input.userAgent?.slice(0, 300) ?? null, input.ip?.slice(0, 64) ?? null);
    return {
      sessionId,
      session: { id: sessionId, userId: input.userId, expiresAt, createdAt, lastSeenAt: createdAt, revokedAt: null },
    };
  }

  findActiveSession(sessionId: string, expectedUserId?: string): TenantSession | null {
    this.assertOpen();
    if (!sessionId || sessionId.length > 128) return null;
    const tokenHash = sha256Hex(sessionId);
    const nowIso = this.clock().toISOString();
    const row = this.db
      .prepare('SELECT id, user_id, expires_at, created_at, last_seen_at, revoked_at FROM sessions WHERE token_hash = ? AND revoked_at IS NULL AND expires_at > ?')
      .get(tokenHash, nowIso) as Record<string, unknown> | undefined;
    if (!row) return null;
    const userId = String(row.user_id);
    if (expectedUserId && userId !== expectedUserId) return null;
    this.db.prepare('UPDATE sessions SET last_seen_at = ? WHERE token_hash = ?').run(nowIso, tokenHash);
    return {
      id: String(row.id),
      userId,
      expiresAt: String(row.expires_at),
      createdAt: String(row.created_at),
      lastSeenAt: nowIso,
      revokedAt: null,
    };
  }

  revokeSession(sessionId: string): boolean {
    this.assertOpen();
    if (!sessionId) return false;
    const tokenHash = sha256Hex(sessionId);
    const nowIso = this.clock().toISOString();
    const result = this.db
      .prepare('UPDATE sessions SET revoked_at = ? WHERE token_hash = ? AND revoked_at IS NULL')
      .run(nowIso, tokenHash);
    return Number(result.changes) > 0;
  }

  revokeAllUserSessions(userId: string): number {
    this.assertOpen();
    const nowIso = this.clock().toISOString();
    const result = this.db
      .prepare('UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL')
      .run(nowIso, userId);
    return Number(result.changes);
  }

  // ── OAuth 2.0 PKCE one-time flow storage ───────────────────────────────────

  createOAuthFlow(input: {
    state: string;
    codeVerifier: string;
    nonce: string;
    redirectTo: string;
    ttlSeconds?: number;
  }): OAuthFlowRecord {
    this.assertOpen();
    const now = this.clock();
    const createdAt = now.toISOString();
    const expiresAt = new Date(now.getTime() + (input.ttlSeconds ?? 600) * 1000).toISOString();
    // Prune expired pending flows opportunistically.
    this.db.prepare('DELETE FROM oauth_flows WHERE expires_at <= ?').run(createdAt);
    this.db
      .prepare('INSERT INTO oauth_flows (state, code_verifier, nonce, redirect_to, created_at, expires_at, used_at) VALUES (?, ?, ?, ?, ?, ?, NULL)')
      .run(input.state, input.codeVerifier, input.nonce, input.redirectTo, createdAt, expiresAt);
    return {
      state: input.state,
      codeVerifier: input.codeVerifier,
      nonce: input.nonce,
      redirectTo: input.redirectTo,
      createdAt,
      expiresAt,
    };
  }

  /** Atomically consumes a pending OAuth PKCE flow once; returns null if missing, expired, or already used. */
  consumeOAuthFlow(state: string): OAuthFlowRecord | null {
    this.assertOpen();
    if (!state || state.length > 256) return null;
    const nowIso = this.clock().toISOString();
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const row = this.db
        .prepare('SELECT state, code_verifier, nonce, redirect_to, created_at, expires_at FROM oauth_flows WHERE state = ? AND used_at IS NULL AND expires_at > ?')
        .get(state, nowIso) as Record<string, unknown> | undefined;
      if (!row) {
        this.db.exec('COMMIT');
        return null;
      }
      this.db.prepare('UPDATE oauth_flows SET used_at = ? WHERE state = ?').run(nowIso, state);
      this.db.exec('COMMIT');
      return {
        state: String(row.state),
        codeVerifier: String(row.code_verifier),
        nonce: String(row.nonce),
        redirectTo: String(row.redirect_to),
        createdAt: String(row.created_at),
        expiresAt: String(row.expires_at),
      };
    } catch (error) {
      try { this.db.exec('ROLLBACK'); } catch { /* noop */ }
      throw error;
    }
  }

  // ── Per-tenant AES-256-GCM encrypted BYOK AI key storage ───────────────────

  private secretsFilePath(userId: string): string {
    const tenantDir = this.resolveTenantDir(userId);
    return join(tenantDir, 'secrets.enc.json');
  }

  private maskApiKeyHint(apiKey: string): string {
    const trimmed = apiKey.trim();
    if (trimmed.length <= 8) return `***${trimmed.slice(-2)}`;
    const prefix = trimmed.slice(0, 3);
    const suffix = trimmed.slice(-4);
    return `${prefix}...${suffix}`;
  }

  private readEncryptedSecretsFile(userId: string): EncryptedSecretsFile | null {
    const path = this.secretsFilePath(userId);
    if (!existsSync(path)) return null;
    try {
      const parsed = JSON.parse(readFileSync(path, 'utf8')) as Partial<EncryptedSecretsFile>;
      if (
        parsed.version === 1
        && typeof parsed.kid === 'string'
        && typeof parsed.iv === 'string'
        && typeof parsed.tag === 'string'
        && typeof parsed.ciphertext === 'string'
      ) {
        return {
          version: 1,
          kid: parsed.kid,
          iv: parsed.iv,
          tag: parsed.tag,
          ciphertext: parsed.ciphertext,
          meta: parsed.meta && typeof parsed.meta === 'object' ? parsed.meta : {},
        };
      }
    } catch {
      // Corrupt secrets file treated as empty
    }
    return null;
  }

  private decryptSecrets(userId: string): {
    keys: Partial<Record<ByokProvider, string>>;
    meta: Partial<Record<ByokProvider, { hint: string; updatedAt: string }>>;
  } {
    const record = this.readEncryptedSecretsFile(userId);
    if (!record) return { keys: {}, meta: {} };
    if (!this.secretDeriver) {
      throw new TenantError('SECRET_RING_UNAVAILABLE', 'Encryption ring is not configured.', 500);
    }
    const derived = this.secretDeriver.deriveKey(`tenant-byok:${userId}`, record.kid);
    if (!derived) {
      return { keys: {}, meta: {} };
    }
    try {
      const decipher = createDecipheriv('aes-256-gcm', derived.key, Buffer.from(record.iv, 'base64url'));
      decipher.setAAD(Buffer.from(`tenant-secrets:v1:${userId}`, 'utf8'));
      decipher.setAuthTag(Buffer.from(record.tag, 'base64url'));
      const plain = Buffer.concat([
        decipher.update(Buffer.from(record.ciphertext, 'base64url')),
        decipher.final(),
      ]).toString('utf8');
      const parsed = JSON.parse(plain) as Record<string, unknown>;
      const keys: Partial<Record<ByokProvider, string>> = {};
      for (const provider of BYOK_PROVIDERS) {
        const val = parsed[provider];
        if (typeof val === 'string' && val.trim().length > 0) keys[provider] = val.trim();
      }
      return { keys, meta: record.meta };
    } catch {
      return { keys: {}, meta: {} };
    }
  }

  private writeEncryptedSecrets(
    userId: string,
    keys: Partial<Record<ByokProvider, string>>,
    meta: Partial<Record<ByokProvider, { hint: string; updatedAt: string }>>,
  ): void {
    if (!this.secretDeriver) {
      throw new TenantError('SECRET_RING_UNAVAILABLE', 'Encryption ring is not configured.', 500);
    }
    const derived = this.secretDeriver.deriveKey(`tenant-byok:${userId}`);
    if (!derived) {
      throw new TenantError('SECRET_RING_UNAVAILABLE', 'Could not derive encryption key.', 500);
    }
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', derived.key, iv);
    cipher.setAAD(Buffer.from(`tenant-secrets:v1:${userId}`, 'utf8'));
    const ciphertext = Buffer.concat([
      cipher.update(JSON.stringify(keys), 'utf8'),
      cipher.final(),
    ]);
    const tag = cipher.getAuthTag();
    const filePayload: EncryptedSecretsFile = {
      version: 1,
      kid: derived.kid,
      iv: iv.toString('base64url'),
      tag: tag.toString('base64url'),
      ciphertext: ciphertext.toString('base64url'),
      meta,
    };
    const targetPath = this.secretsFilePath(userId);
    mkdirSync(dirname(targetPath), { recursive: true, mode: 0o700 });
    const tmp = `${targetPath}.${randomBytes(6).toString('hex')}.tmp`;
    writeFileSync(tmp, JSON.stringify(filePayload, null, 2) + '\n', { mode: 0o600 });
    chmodSync(tmp, 0o600);
    renameSync(tmp, targetPath);
    try { chmodSync(targetPath, 0o600); } catch { /* noop */ }
  }

  /** Returns public non-secret status for every supported BYOK provider (never raw keys). */
  listTenantKeys(userId: string): ByokKeyStatus[] {
    this.assertOpen();
    this.resolveTenantDir(userId);
    const { keys, meta } = this.decryptSecrets(userId);
    return BYOK_PROVIDERS.map(provider => {
      const configured = Boolean(keys[provider]);
      const info = meta[provider];
      return {
        provider,
        configured,
        hint: configured ? (info?.hint ?? this.maskApiKeyHint(keys[provider]!)) : null,
        updatedAt: configured ? (info?.updatedAt ?? null) : null,
      };
    });
  }

  /** Encrypts and stores a single provider API key for a tenant with AES-256-GCM. */
  setTenantKey(userId: string, provider: ByokProvider, apiKey: string): ByokKeyStatus {
    this.assertOpen();
    this.resolveTenantDir(userId);
    const cleaned = apiKey.trim();
    if (cleaned.length < 8 || cleaned.length > 512 || /[\s\0\r\n]/.test(cleaned)) {
      throw new TenantError('INVALID_API_KEY', 'API key must be 8–512 non-whitespace characters.', 400);
    }
    const current = this.decryptSecrets(userId);
    const now = this.clock().toISOString();
    const hint = this.maskApiKeyHint(cleaned);
    current.keys[provider] = cleaned;
    current.meta[provider] = { hint, updatedAt: now };
    this.writeEncryptedSecrets(userId, current.keys, current.meta);
    return { provider, configured: true, hint, updatedAt: now };
  }

  /** Removes a stored provider API key for a tenant. */
  deleteTenantKey(userId: string, provider: ByokProvider): ByokKeyStatus {
    this.assertOpen();
    this.resolveTenantDir(userId);
    const current = this.decryptSecrets(userId);
    delete current.keys[provider];
    delete current.meta[provider];
    this.writeEncryptedSecrets(userId, current.keys, current.meta);
    return { provider, configured: false, hint: null, updatedAt: null };
  }

  /** Internal server-only helper to supply a tenant's decrypted BYOK keys to its isolated AI runtime. */
  getTenantDecryptedKeys(userId: string): Partial<Record<ByokProvider, string>> {
    if (this.closed) return {};
    try {
      return this.decryptSecrets(userId).keys;
    } catch {
      return {};
    }
  }

  // ── Workspace onboarding customization & full tenant export ────────────────

  readWorkspaceDisplayName(tenantDir: string, fallback: string): string {
    try {
      const parsed = JSON.parse(readFileSync(join(tenantDir, 'user.json'), 'utf8')) as Partial<TenantUserProfileFile>;
      if (typeof parsed.workspaceDisplayName === 'string' && parsed.workspaceDisplayName.trim()) {
        return parsed.workspaceDisplayName.trim();
      }
    } catch {
      // Ignore missing profile file
    }
    return fallback;
  }

  updateWorkspaceOnboarding(userId: string, input: WorkspaceOnboardingInput): { workspace: TenantWorkspace; profile: AuthWorkspaceProfile } {
    this.assertOpen();
    const user = this.getUserById(userId);
    const workspace = this.getWorkspaceByUserId(userId);
    if (!user || !workspace) throw new TenantError('TENANT_NOT_FOUND', 'Workspace not found.', 404);
    const tenantDir = this.resolveTenantDir(userId);
    const now = this.clock().toISOString();

    const displayName = input.workspaceName?.trim();
    if (displayName) {
      // Update user.json workspaceDisplayName atomically.
      const userJsonPath = join(tenantDir, 'user.json');
      try {
        const existingProfile = JSON.parse(readFileSync(userJsonPath, 'utf8')) as TenantUserProfileFile;
        existingProfile.workspaceDisplayName = displayName;
        writeFileSync(userJsonPath, JSON.stringify(existingProfile, null, 2) + '\n', { mode: 0o600 });
      } catch {
        // Ignore if user.json was custom
      }
      this.db.prepare('UPDATE workspaces SET updated_at = ? WHERE user_id = ?').run(now, userId);
    }

    const templates = Array.isArray(input.starterTemplates) ? input.starterTemplates : [];
    if (templates.length > 0 && this.createTenantApi) {
      const ctx = this.getTenantContext(userId);
      const existingProjects = new Set(ctx.service.store.workProjects.snapshot().projects.map(p => p.title.toLowerCase()));
      const existingDocs = new Set(ctx.service.artifacts.list().map(a => a.id));

      const starterMap: Record<string, { projectTitle: string; projectGoal: string; docId: string; docTitle: string; markdown: string }> = {
        'product-workspace': {
          projectTitle: 'Product Roadmap',
          projectGoal: 'Track milestones, decisions, specs, and weekly priorities in one calm space.',
          docId: 'starter-product-brief',
          docTitle: 'Product Strategy & Roadmap',
          markdown: '## Goals\n\nDefine your key outcomes for this quarter.\n\n## Key Initiatives\n\n- Capture decisions as native documents\n- Link related specs with `[[wikilinks]]`\n- Track execution in Work\n',
        },
        'research-wiki': {
          projectTitle: 'Research & Reading',
          projectGoal: 'Synthesize papers, notes, and evergreen concepts into your knowledge graph.',
          docId: 'starter-research-hub',
          docTitle: 'Research Synthesis Hub',
          markdown: '## Active Questions\n\nList the core concepts and hypotheses you are investigating.\n\n## Reading Queue\n\nUse Sources and Wiki entries to build durable understanding over time.\n',
        },
        'engineering-specs': {
          projectTitle: 'Engineering Architecture',
          projectGoal: 'Design RFCs, runbooks, and technical specifications alongside active tasks.',
          docId: 'starter-architecture-rfc',
          docTitle: 'Architecture RFC Template',
          markdown: '## Context\n\nWhat problem are we solving and what constraints matter?\n\n## Proposed Design\n\nOutline the system boundaries, invariants, and verification plan.\n',
        },
      };

      for (const tplId of templates) {
        const spec = starterMap[tplId];
        if (!spec) continue;
        let projectId: string | null = null;
        if (!existingProjects.has(spec.projectTitle.toLowerCase())) {
          const created = ctx.service.store.workProjects.create(spec.projectTitle, spec.projectGoal);
          projectId = created.id;
          existingProjects.add(spec.projectTitle.toLowerCase());
        } else {
          projectId = ctx.service.store.workProjects.snapshot().projects.find(p => p.title.toLowerCase() === spec.projectTitle.toLowerCase())?.id ?? null;
        }
        if (!existingDocs.has(spec.docId)) {
          try {
            ctx.service.nativeDocuments.handle(
              {
                action: 'publish',
                id: spec.docId,
                title: spec.docTitle,
                document: {
                  schema: 'master-board.document/1',
                  lang: 'en',
                  blocks: [
                    { type: 'heading', id: 'overview', level: 2, text: spec.docTitle },
                    { type: 'text', id: 'body', markdown: spec.markdown },
                  ],
                },
              },
              { provider: 'cli', sessionId: null },
            );
            existingDocs.add(spec.docId);
            if (projectId) {
              try {
                ctx.service.store.workProjects.addLink(projectId, { kind: 'page', ref: `artifact:${spec.docId}` }, user.name);
              } catch { /* ignore link duplication */ }
            }
          } catch {
            // Non-fatal starter seed
          }
        }
      }
      ctx.service.payloads?.invalidate?.();
      ctx.service.catalogue?.invalidateCache?.();
    }

    const updatedWorkspace = this.getWorkspaceByUserId(userId)!;
    const resolvedDisplayName = this.readWorkspaceDisplayName(tenantDir, updatedWorkspace.slug);
    return {
      workspace: {
        ...updatedWorkspace,
        displayName: resolvedDisplayName,
        stats: this.readWorkspaceStats(tenantDir),
      },
      profile: this.getWorkspaceProfile(userId),
    };
  }

  /** Exports a complete, portable JSON snapshot of ONLY this tenant's workspace (never secrets or host data). */
  exportTenantWorkspace(userId: string): WorkspaceExportBundle {
    this.assertOpen();
    const user = this.getUserById(userId);
    const workspace = this.getWorkspaceByUserId(userId);
    if (!user || !workspace) throw new TenantError('TENANT_NOT_FOUND', 'Workspace not found.', 404);
    const tenantDir = this.resolveTenantDir(userId);
    const ctx = this.getTenantContext(userId);

    const readMarkdownTree = (rootDir: string): Array<{ path: string; content: string }> => {
      if (!existsSync(rootDir)) return [];
      const rootReal = realpathSync(rootDir);
      const out: Array<{ path: string; content: string }> = [];
      const walk = (dir: string) => {
        for (const entry of readdirSync(dir, { withFileTypes: true })) {
          if (entry.name.startsWith('.')) continue;
          const full = join(dir, entry.name);
          const stat = lstatSync(full);
          if (stat.isSymbolicLink()) continue;
          if (!isInside(rootReal, full)) continue;
          if (stat.isDirectory()) walk(full);
          else if (stat.isFile() && /\.(md|markdown|txt|json)$/i.test(entry.name) && stat.size <= 1_000_000) {
            out.push({ path: relative(rootReal, full), content: readFileSync(full, 'utf8') });
          }
        }
      };
      walk(rootReal);
      return out.sort((a, b) => a.path.localeCompare(b.path));
    };

    const pages = ctx.service.pages.list().map(summary => {
      let html: string | null = null;
      try { html = ctx.service.pages.served(summary.id, summary.latest.version); } catch { html = null; }
      return {
        id: summary.id,
        title: summary.title,
        summary: summary.summary ?? null,
        project: summary.project ?? null,
        latestVersion: summary.latest.version,
        updatedAt: summary.updatedAt,
        html,
      };
    });

    const documents = ctx.service.artifacts.list().map(summary => {
      let detail: Record<string, unknown> | null = null;
      try {
        const d = ctx.service.artifacts.detail(summary.id) as { artifact?: unknown; document?: unknown };
        detail = { artifact: d.artifact ?? summary, document: d.document ?? null };
      } catch {
        detail = { artifact: summary, document: null };
      }
      return detail;
    });

    const projectSnapshot = ctx.service.store.workProjects.snapshot();
    const allLinks = ctx.service.store.workProjects.links();
    const projects = projectSnapshot.projects.map(project => ({
      ...project,
      links: allLinks.filter(link => link.projectId === project.id),
    }));

    const tasks = [
      ...ctx.service.store.tasks().map(t => ({ store: 'local', ...t })),
      ...ctx.service.workBoard.list().map(t => ({ store: 'work-board', ...t })),
    ];

    const notes = ctx.service.notes.snapshot().notes.map(n => ({ ...n }));
    const pageNotes: Array<Record<string, unknown>> = [];
    for (const p of ctx.service.pages.list()) {
      for (const note of ctx.service.pageNotes.list(p.id, 'page')) {
        pageNotes.push({ targetKind: 'page', targetId: p.id, ...note });
      }
    }
    for (const a of ctx.service.artifacts.list()) {
      for (const note of ctx.service.pageNotes.list(a.id, 'artifact')) {
        pageNotes.push({ targetKind: 'artifact', targetId: a.id, ...note });
      }
    }

    return {
      schema: 'master-board.workspace-export/1',
      exportedAt: this.clock().toISOString(),
      user: { id: user.id, email: user.email, name: user.name },
      workspace: {
        id: workspace.id,
        slug: workspace.slug,
        displayName: this.readWorkspaceDisplayName(tenantDir, workspace.slug),
        boilerplateVersion: workspace.boilerplateVersion,
        provisionedAt: workspace.provisionedAt,
      },
      pages,
      documents,
      projects,
      tasks,
      notes,
      pageNotes,
      wiki: readMarkdownTree(join(tenantDir, 'wiki')),
      memory: readMarkdownTree(join(tenantDir, 'memory')),
    };
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    for (const ctx of this.openTenants.values()) {
      this.disposeContext(ctx);
    }
    this.openTenants.clear();
    try { this.db.close(); } catch { /* noop */ }
  }
}
