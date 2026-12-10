import { DatabaseSync } from 'node:sqlite';
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { lookup as nodeDnsLookup } from 'node:dns/promises';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { isIP } from 'node:net';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import {
  MCP_CONNECTOR_CATALOG,
  type McpBoardToolSummary,
  type McpConnector,
  type McpConnectorCreateInput,
  type McpConnectorsListResponse,
  type McpConnectorStatus,
  type McpConnectorTestResponse,
  type McpConnectorUpdateInput,
  type McpDiscoveredTool,
  type McpExportConfigResponse,
  type McpExportSnippet,
  type McpHeaderMask,
  type McpServerInfo,
  type McpTransport,
} from '../shared/mcp-connectors';
import { boardTools, type BoardTool } from '../scripts/board-tools.mjs';
import { BOARD_TOOLS_VERSION } from '../scripts/board-tools-version.mjs';
import type { Runtime } from './config';
import type { TenantSecretDeriver } from './tenants';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_PROBE_TIMEOUT_MS = 6_000;
const MAX_DISCOVERED_TOOLS = 500;
const HEADER_NAME_PATTERN = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]{1,80}$/;
const ENV_KEY_PATTERN = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;

const SECRET_HEADER_PATTERN = /(?:auth|token|secret|key|cookie|credential|password|bearer|session)/i;
const CLOUD_METADATA_HOSTS = new Set([
  'metadata.google.internal',
  'metadata.goog',
  'metadata',
  'instance-data',
  '169.254.169.254',
  '100.100.100.200',
  'fd00:ec2::254',
]);

export class McpConnectorError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly status: 400 | 403 | 404 | 409 | 500 | 502 = 400,
  ) {
    super(message);
    this.name = 'McpConnectorError';
  }
}

interface EncryptedEnvelope {
  version: 1;
  kid: string;
  iv: string;
  tag: string;
  ciphertext: string;
}

interface StoredConnectorRow {
  id: string;
  name: string;
  slug: string;
  preset_id: string | null;
  description: string;
  transport: McpTransport;
  enabled: number;
  url: string | null;
  headers_encrypted: string | null;
  headers_meta: string;
  command: string | null;
  args_json: string;
  env_encrypted: string | null;
  env_keys_json: string;
  status: McpConnectorStatus;
  latency_ms: number | null;
  server_info_json: string | null;
  tools_json: string;
  last_checked_at: string | null;
  last_error: string | null;
  created_at: string;
  updated_at: string;
}

export type DnsLookupFn = (hostname: string) => Promise<Array<{ address: string; family: number }>>;

export interface McpConnectorStoreOptions {
  /** Override secret ring / deriver for AES-256-GCM encryption; pass `null` to disable encryption in unit tests. */
  secretDeriver?: TenantSecretDeriver | null;
  /** Injectable fetch implementation for deterministic HTTP/SSE MCP handshake tests. */
  fetchImpl?: typeof fetch;
  /** Injectable DNS resolver for deterministic SSRF tests. */
  dnsLookup?: DnsLookupFn;
  /** Handshake timeout in milliseconds (default 6000ms). */
  probeTimeoutMs?: number;
  /** Injectable clock for deterministic timestamps. */
  clock?: () => Date;
}

const HeaderEntrySchema = z.object({
  name: z.string().trim().regex(HEADER_NAME_PATTERN, 'Invalid HTTP header name.'),
  value: z.string().max(4096),
}).strict();

export const McpConnectorCreateSchema = z.object({
  name: z.string().trim().min(1, 'Connector name is required.').max(120),
  presetId: z.string().trim().min(1).max(64).nullable().optional(),
  description: z.string().trim().max(400).optional(),
  transport: z.enum(['http', 'stdio']),
  enabled: z.boolean().optional(),
  url: z.string().trim().max(2048).nullable().optional(),
  headers: z.array(HeaderEntrySchema).max(24).optional(),
  command: z.string().trim().max(300).nullable().optional(),
  args: z.array(z.string().max(1024)).max(40).optional(),
  env: z.record(z.string().regex(ENV_KEY_PATTERN, 'Invalid environment variable name.'), z.string().max(4096)).optional(),
}).strict();

export const McpConnectorUpdateSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  description: z.string().trim().max(400).optional(),
  transport: z.enum(['http', 'stdio']).optional(),
  enabled: z.boolean().optional(),
  url: z.string().trim().max(2048).nullable().optional(),
  headers: z.array(HeaderEntrySchema).max(24).optional(),
  removeHeaders: z.array(z.string().trim().regex(HEADER_NAME_PATTERN)).max(24).optional(),
  command: z.string().trim().max(300).nullable().optional(),
  args: z.array(z.string().max(1024)).max(40).optional(),
  env: z.record(z.string().regex(ENV_KEY_PATTERN, 'Invalid environment variable name.'), z.string().max(4096)).optional(),
  removeEnvKeys: z.array(z.string().trim().regex(ENV_KEY_PATTERN)).max(40).optional(),
}).strict();

// ── Masking & Slug Helpers ───────────────────────────────────────────────────

function slugify(name: string): string {
  const base = name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return base || 'connector';
}

export function maskSecretValue(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '••••••';
  const schemeMatch = trimmed.match(/^(Bearer|Token|Basic)\s+(.+)$/i);
  if (schemeMatch) {
    const [, scheme, credential] = schemeMatch;
    return `${scheme} ${maskRawToken(credential.trim())}`;
  }
  return maskRawToken(trimmed);
}

function maskRawToken(token: string): string {
  if (token.length <= 4) return '••••••';
  if (token.length <= 8) return `••••${token.slice(-2)}`;
  return `${token.slice(0, 3)}…${token.slice(-4)}`;
}

function buildHeadersMeta(headers: Record<string, string>): McpHeaderMask[] {
  return Object.entries(headers)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, value]) => ({
      name,
      hint: maskSecretValue(value),
      secret: SECRET_HEADER_PATTERN.test(name) || /^bearer\s+/i.test(value.trim()),
    }));
}

// ── SSRF & IP Address Guards ─────────────────────────────────────────────────

function stripBrackets(hostname: string): string {
  const lowered = hostname.trim().toLowerCase().replace(/\.$/, '');
  return lowered.startsWith('[') && lowered.endsWith(']') ? lowered.slice(1, -1) : lowered;
}

function parseIpv4Octets(ip: string): [number, number, number, number] | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  const nums = parts.map(part => (/^\d{1,3}$/.test(part) ? Number(part) : NaN));
  if (nums.some(n => !Number.isInteger(n) || n < 0 || n > 255)) return null;
  return [nums[0], nums[1], nums[2], nums[3]];
}

function ipv4FromMappedIpv6(host: string): string | null {
  const lower = host.toLowerCase();
  const dotted = lower.match(/^::ffff:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/);
  if (dotted) return dotted[1];
  const hex = lower.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (hex) {
    const hi = parseInt(hex[1], 16);
    const lo = parseInt(hex[2], 16);
    return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
  }
  return null;
}

export function isPrivateOrReservedIp(rawHost: string): boolean {
  const host = stripBrackets(rawHost);
  const mappedV4 = ipv4FromMappedIpv6(host);
  if (mappedV4) return isPrivateOrReservedIp(mappedV4);

  const ipVersion = isIP(host);
  if (ipVersion === 4) {
    const octets = parseIpv4Octets(host);
    if (!octets) return true;
    const [a, b] = octets;
    if (a === 0) return true;                          // 0.0.0.0/8
    if (a === 10) return true;                         // 10.0.0.0/8
    if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
    if (a === 127) return true;                        // 127.0.0.0/8 loopback
    if (a === 169 && b === 254) return true;           // 169.254.0.0/16 link-local & cloud metadata
    if (a === 172 && b >= 16 && b <= 31) return true;  // 172.16.0.0/12
    if (a === 192 && b === 168) return true;           // 192.168.0.0/16
    if (a === 192 && b === 0) return true;             // 192.0.0.0/24 & 192.0.2.0/24
    if (a >= 224) return true;                         // multicast & reserved
    return false;
  }

  if (ipVersion === 6) {
    const norm = host.toLowerCase();
    if (norm === '::' || norm === '::1') return true;
    if (/^f[cd][0-9a-f]{2}:/.test(norm) || norm.startsWith('fc00:') || norm.startsWith('fd00:')) return true; // fc00::/7
    if (/^fe[89ab][0-9a-f]:/.test(norm)) return true; // fe80::/10 link-local
    if (/^ff[0-9a-f]{2}:/.test(norm)) return true;    // multicast
    return false;
  }

  return false;
}

function isLoopbackHost(rawHost: string): boolean {
  const host = stripBrackets(rawHost);
  if (host === 'localhost' || host === '::1') return true;
  if (host.startsWith('127.')) return parseIpv4Octets(host) !== null;
  return false;
}

function isCloudMetadataHost(rawHost: string): boolean {
  const host = stripBrackets(rawHost);
  if (CLOUD_METADATA_HOSTS.has(host)) return true;
  const mapped = ipv4FromMappedIpv6(host);
  if (mapped && CLOUD_METADATA_HOSTS.has(mapped)) return true;
  if (host.startsWith('169.254.')) return true;
  return false;
}

export function validateHttpConnectorUrl(rawUrl: string, { isTenant }: { isTenant: boolean }): URL {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    throw new McpConnectorError('INVALID_URL', 'HTTP/SSE connector requires a URL.', 400);
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new McpConnectorError('INVALID_URL', 'Connector URL is not a valid URL.', 400);
  }
  if (parsed.username || parsed.password) {
    throw new McpConnectorError('INVALID_URL', 'Credentials in URL are not allowed; use headers instead.', 400);
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new McpConnectorError('INVALID_URL', 'Only https:// (or local loopback http://) URLs are allowed.', 400);
  }

  const host = stripBrackets(parsed.hostname);
  if (!host) {
    throw new McpConnectorError('INVALID_URL', 'Connector URL must include a host.', 400);
  }

  // Always block cloud metadata endpoints (even in local mode).
  if (isCloudMetadataHost(host)) {
    throw new McpConnectorError('SSRF_BLOCKED', 'Access to link-local or cloud metadata addresses is blocked.', 403);
  }

  if (isTenant) {
    if (
      isLoopbackHost(host)
      || isPrivateOrReservedIp(host)
      || host.endsWith('.localhost')
      || host.endsWith('.local')
      || host.endsWith('.internal')
    ) {
      throw new McpConnectorError('SSRF_BLOCKED', 'Private, loopback, and internal hosts are blocked in multi-tenant mode.', 403);
    }
    if (parsed.protocol !== 'https:') {
      throw new McpConnectorError('INVALID_URL', 'Multi-tenant MCP connectors require https://.', 400);
    }
    return parsed;
  }

  // Single-user local mode: allow https:// (except metadata) and http:// ONLY for loopback.
  if (parsed.protocol === 'http:' && !isLoopbackHost(host)) {
    throw new McpConnectorError('INVALID_URL', 'Plain http:// is allowed only for loopback (127.0.0.1 / localhost). Use https:// for remote servers.', 400);
  }

  return parsed;
}

// ── JSON-RPC / SSE Parsing Helpers ───────────────────────────────────────────

function extractJsonRpcFromText(contentType: string, text: string, expectedId: number): unknown {
  const trimmed = text.trim();
  if (!trimmed) return null;

  if (contentType.includes('text/event-stream') || /^event:|^data:/m.test(trimmed)) {
    const candidates: unknown[] = [];
    let dataLines: string[] = [];
    const flush = () => {
      if (!dataLines.length) return;
      const joined = dataLines.join('\n').trim();
      dataLines = [];
      if (!joined || joined === '[DONE]') return;
      try {
        candidates.push(JSON.parse(joined));
      } catch {
        // Ignore non-JSON SSE control frames.
      }
    };
    for (const line of trimmed.split(/\r?\n/)) {
      if (line === '') {
        flush();
      } else if (line.startsWith('data:')) {
        dataLines.push(line.slice(5).trimStart());
      }
    }
    flush();
    for (const item of candidates) {
      if (item && typeof item === 'object' && (item as { id?: unknown }).id === expectedId) {
        return item;
      }
    }
    return candidates[candidates.length - 1] ?? null;
  }

  const parsed = JSON.parse(trimmed) as unknown;
  if (Array.isArray(parsed)) {
    return parsed.find(entry => entry && typeof entry === 'object' && (entry as { id?: unknown }).id === expectedId) ?? parsed[0] ?? null;
  }
  return parsed;
}

function summarizeInputSchema(schema: unknown): string | undefined {
  if (!schema || typeof schema !== 'object') return undefined;
  const props = (schema as { properties?: Record<string, unknown> }).properties;
  if (!props || typeof props !== 'object') return undefined;
  const keys = Object.keys(props);
  if (keys.length === 0) return undefined;
  const required = new Set(Array.isArray((schema as { required?: unknown }).required) ? (schema as { required: string[] }).required : []);
  const preview = keys.slice(0, 6).map(k => (required.has(k) ? `${k}*` : k)).join(', ');
  return keys.length > 6 ? `${preview} (+${keys.length - 6})` : preview;
}

function normalizeDiscoveredTools(rawTools: unknown): McpDiscoveredTool[] {
  if (!Array.isArray(rawTools)) return [];
  const out: McpDiscoveredTool[] = [];
  for (const item of rawTools) {
    if (!item || typeof item !== 'object') continue;
    const name = typeof (item as { name?: unknown }).name === 'string' ? (item as { name: string }).name.trim() : '';
    if (!name) continue;
    const rawDesc = typeof (item as { description?: unknown }).description === 'string' ? (item as { description: string }).description.trim() : '';
    const description = rawDesc.length > 300 ? `${rawDesc.slice(0, 297)}…` : rawDesc;
    const inputSchemaSummary = summarizeInputSchema((item as { inputSchema?: unknown }).inputSchema);
    out.push({ name, description, ...(inputSchemaSummary ? { inputSchemaSummary } : {}) });
    if (out.length >= MAX_DISCOVERED_TOOLS) break;
  }
  return out;
}

function sanitizeErrorMessage(error: unknown, secrets: string[]): string {
  let msg = error instanceof Error ? error.message : String(error ?? 'Unknown error');
  for (const secret of secrets) {
    if (secret && secret.length >= 4) {
      msg = msg.split(secret).join('[REDACTED]');
    }
  }
  return msg.replace(/\s+/g, ' ').trim().slice(0, 400) || 'Connection test failed.';
}

function categorizeBoardTool(name: string): string {
  if (/^board_(ask|await|mailbox|mark_delivered|revise|cancel|link_answer|rank)/.test(name)) return 'Inbox & Questions';
  if (/^board_(work|project|work_item|brief_link|delete)/.test(name)) return 'Work & Projects';
  if (/^board_(knowledge|recall|ingest|library|learner_profile|practice|examples)/.test(name)) return 'Knowledge & Learning';
  if (/^board_(document|page_notes|publish_artifact)/.test(name)) return 'Pages & Docs';
  if (/^board_mcp$/.test(name)) return 'Connectors';
  if (/^board_(room|role_inbox)/.test(name)) return 'Rooms & Agents';
  if (/^(calendar_|board_night_block)/.test(name)) return 'Calendar & Routines';
  return 'General';
}

function conciseDescription(raw: string): string {
  const cleaned = raw.replace(/\s+/g, ' ').trim();
  if (cleaned.length <= 160) return cleaned;
  const firstSentence = cleaned.match(/^(.{30,160}?[.!?])(?:\s|$)/);
  return firstSentence ? firstSentence[1] : `${cleaned.slice(0, 157)}…`;
}

// ── Lazy Workspace Secret Ring (.mcp-secret, 0o600, never touches .auth-secret) ─

interface McpSecretKeyEntry {
  id: string;
  key: string;
  createdAt: string;
}

interface McpSecretRingFile {
  version: 1;
  current: McpSecretKeyEntry;
  previous: McpSecretKeyEntry | null;
}

class LazyMcpSecretRing implements TenantSecretDeriver {
  private readonly filePath: string;
  private cached: McpSecretRingFile | null = null;

  constructor(private readonly dataDir: string, private readonly clock: () => Date) {
    this.filePath = join(dataDir, '.mcp-secret');
  }

  private loadIfPresent(): McpSecretRingFile | null {
    if (this.cached) return this.cached;
    if (!existsSync(this.filePath)) return null;
    try {
      const parsed = JSON.parse(readFileSync(this.filePath, 'utf8')) as Partial<McpSecretRingFile>;
      if (
        parsed.version === 1
        && parsed.current
        && typeof parsed.current.id === 'string'
        && typeof parsed.current.key === 'string'
        && parsed.current.key.length >= 32
      ) {
        this.cached = {
          version: 1,
          current: parsed.current,
          previous: parsed.previous && typeof parsed.previous.id === 'string' && typeof parsed.previous.key === 'string'
            ? parsed.previous
            : null,
        };
        return this.cached;
      }
    } catch {
      // Corrupt ring file will be regenerated on write.
    }
    return null;
  }

  private loadOrCreate(): McpSecretRingFile {
    const existing = this.loadIfPresent();
    if (existing) return existing;
    mkdirSync(this.dataDir, { recursive: true, mode: 0o700 });
    const fresh: McpSecretRingFile = {
      version: 1,
      current: {
        id: randomBytes(6).toString('hex'),
        key: randomBytes(32).toString('base64url'),
        createdAt: this.clock().toISOString(),
      },
      previous: null,
    };
    const tmp = `${this.filePath}.${randomBytes(6).toString('hex')}.tmp`;
    writeFileSync(tmp, JSON.stringify(fresh, null, 2) + '\n', { mode: 0o600 });
    chmodSync(tmp, 0o600);
    renameSync(tmp, this.filePath);
    try { chmodSync(this.filePath, 0o600); } catch { /* noop */ }
    this.cached = fresh;
    return fresh;
  }

  deriveKey(purpose: string, kid?: string): { kid: string; key: Buffer } | null {
    const ring = kid ? this.loadIfPresent() : this.loadOrCreate();
    if (!ring) return null;
    const entry = !kid || ring.current.id === kid
      ? ring.current
      : ring.previous?.id === kid
        ? ring.previous
        : null;
    if (!entry) return null;
    const raw = Buffer.from(entry.key, 'base64url');
    const derived = Buffer.from(
      hkdfSync('sha256', raw, Buffer.from(purpose, 'utf8'), Buffer.from('master-board-mcp-v1', 'utf8'), 32),
    );
    return { kid: entry.id, key: derived };
  }
}

// ── Main Store & Protocol Engine ─────────────────────────────────────────────

export class McpConnectorStore {
  private readonly isTenant: boolean;
  private readonly secretDeriver: TenantSecretDeriver | null;
  private readonly fetchImpl: typeof fetch;
  private readonly dnsLookup: DnsLookupFn;
  private readonly probeTimeoutMs: number;
  private readonly clock: () => Date;

  constructor(
    private readonly db: DatabaseSync,
    private readonly runtime: Pick<Runtime, 'dataDir' | 'home' | 'port' | 'tenant'>,
    options: McpConnectorStoreOptions = {},
  ) {
    this.isTenant = Boolean(runtime.tenant);
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.dnsLookup = options.dnsLookup ?? (hostname => nodeDnsLookup(hostname, { all: true }));
    this.probeTimeoutMs = Math.max(500, Math.min(30_000, options.probeTimeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS));
    this.clock = options.clock ?? (() => new Date());

    if (options.secretDeriver !== undefined) {
      this.secretDeriver = options.secretDeriver;
    } else if (runtime.dataDir) {
      this.secretDeriver = new LazyMcpSecretRing(runtime.dataDir, this.clock);
    } else {
      this.secretDeriver = null;
    }

    this.db.exec(`
      CREATE TABLE IF NOT EXISTS mcp_connectors (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        slug TEXT NOT NULL,
        preset_id TEXT,
        description TEXT NOT NULL DEFAULT '',
        transport TEXT NOT NULL CHECK (transport IN ('http', 'stdio')),
        enabled INTEGER NOT NULL DEFAULT 1,
        url TEXT,
        headers_encrypted TEXT,
        headers_meta TEXT NOT NULL DEFAULT '[]',
        command TEXT,
        args_json TEXT NOT NULL DEFAULT '[]',
        env_encrypted TEXT,
        env_keys_json TEXT NOT NULL DEFAULT '[]',
        status TEXT NOT NULL DEFAULT 'untested',
        latency_ms INTEGER,
        server_info_json TEXT,
        tools_json TEXT NOT NULL DEFAULT '[]',
        last_checked_at TEXT,
        last_error TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_mcp_connectors_updated ON mcp_connectors(updated_at DESC);
    `);
  }

  get encryptionActive(): boolean {
    return this.secretDeriver !== null;
  }

  private encryptSecretMap(connectorId: string, field: 'headers' | 'env', map: Record<string, string>): string | null {
    if (Object.keys(map).length === 0) return null;
    const plain = JSON.stringify(map);
    if (!this.secretDeriver) {
      return JSON.stringify({ version: 0, plain });
    }
    const derived = this.secretDeriver.deriveKey('mcp-connectors-v1');
    if (!derived) {
      throw new McpConnectorError('SECRET_RING_UNAVAILABLE', 'Could not derive encryption key for connector secrets.', 500);
    }
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', derived.key, iv);
    cipher.setAAD(Buffer.from(`mcp-connector:v1:${connectorId}:${field}`, 'utf8'));
    const ciphertext = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    const envelope: EncryptedEnvelope = {
      version: 1,
      kid: derived.kid,
      iv: iv.toString('base64url'),
      tag: tag.toString('base64url'),
      ciphertext: ciphertext.toString('base64url'),
    };
    return JSON.stringify(envelope);
  }

  private decryptSecretMap(connectorId: string, field: 'headers' | 'env', raw: string | null): Record<string, string> {
    if (!raw) return {};
    try {
      const parsed = JSON.parse(raw) as ({ version: 0; plain?: string } | Partial<EncryptedEnvelope>);
      if (parsed.version === 0 && typeof parsed.plain === 'string') {
        const obj = JSON.parse(parsed.plain) as Record<string, unknown>;
        return Object.fromEntries(Object.entries(obj).filter(([, v]) => typeof v === 'string') as [string, string][]);
      }
      if (
        parsed.version === 1
        && typeof parsed.kid === 'string'
        && typeof parsed.iv === 'string'
        && typeof parsed.tag === 'string'
        && typeof parsed.ciphertext === 'string'
        && this.secretDeriver
      ) {
        const derived = this.secretDeriver.deriveKey('mcp-connectors-v1', parsed.kid);
        if (!derived) return {};
        const decipher = createDecipheriv('aes-256-gcm', derived.key, Buffer.from(parsed.iv, 'base64url'));
        decipher.setAAD(Buffer.from(`mcp-connector:v1:${connectorId}:${field}`, 'utf8'));
        decipher.setAuthTag(Buffer.from(parsed.tag, 'base64url'));
        const plain = Buffer.concat([
          decipher.update(Buffer.from(parsed.ciphertext, 'base64url')),
          decipher.final(),
        ]).toString('utf8');
        const obj = JSON.parse(plain) as Record<string, unknown>;
        return Object.fromEntries(Object.entries(obj).filter(([, v]) => typeof v === 'string') as [string, string][]);
      }
    } catch {
      // Corrupt or rotated secret blob treated as empty rather than crashing reads.
    }
    return {};
  }

  private rowToPublic(row: StoredConnectorRow): McpConnector {
    const safeJson = <T,>(raw: string | null, fallback: T): T => {
      if (!raw) return fallback;
      try { return JSON.parse(raw) as T; } catch { return fallback; }
    };
    return {
      id: row.id,
      name: row.name,
      slug: row.slug,
      presetId: row.preset_id,
      description: row.description,
      transport: row.transport,
      enabled: Boolean(row.enabled),
      url: row.url,
      headers: safeJson<McpHeaderMask[]>(row.headers_meta, []),
      command: row.command,
      args: safeJson<string[]>(row.args_json, []),
      envKeys: safeJson<string[]>(row.env_keys_json, []),
      status: row.status,
      latencyMs: row.latency_ms === null ? null : Number(row.latency_ms),
      serverInfo: safeJson<McpServerInfo | null>(row.server_info_json, null),
      tools: safeJson<McpDiscoveredTool[]>(row.tools_json, []),
      lastCheckedAt: row.last_checked_at,
      lastError: row.last_error,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  private getRow(id: string): StoredConnectorRow | null {
    const row = this.db.prepare('SELECT * FROM mcp_connectors WHERE id = ?').get(id) as StoredConnectorRow | undefined;
    return row ?? null;
  }

  list(): McpConnectorsListResponse {
    const rows = this.db.prepare('SELECT * FROM mcp_connectors ORDER BY created_at DESC').all() as unknown as StoredConnectorRow[];
    const catalog = this.isTenant
      ? MCP_CONNECTOR_CATALOG.filter(item => !item.localOnly)
      : [...MCP_CONNECTOR_CATALOG];
    return {
      connectors: rows.map(row => this.rowToPublic(row)),
      catalog,
      isTenant: this.isTenant,
      stdioAllowed: !this.isTenant,
      encryptionActive: this.encryptionActive,
    };
  }

  get(id: string): McpConnector | null {
    const row = this.getRow(id);
    return row ? this.rowToPublic(row) : null;
  }

  private assertStdioAllowed(transport: McpTransport): void {
    if (transport === 'stdio' && this.isTenant) {
      throw new McpConnectorError(
        'TENANT_STDIO_FORBIDDEN',
        'Local stdio MCP connectors are disabled in multi-tenant mode. Use a remote HTTPS MCP server instead.',
        403,
      );
    }
  }

  private validateCommand(rawCommand: string | null | undefined): string {
    const cmd = (rawCommand ?? '').trim();
    if (!cmd || /[\0\r\n]/.test(cmd)) {
      throw new McpConnectorError('INVALID_INPUT', 'Stdio connector requires a valid command.', 400);
    }
    return cmd;
  }

  create(rawInput: McpConnectorCreateInput): McpConnector {
    const parsed = McpConnectorCreateSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new McpConnectorError('INVALID_INPUT', parsed.error.issues[0]?.message ?? 'Invalid connector input.', 400);
    }
    const input = parsed.data;
    this.assertStdioAllowed(input.transport);

    const id = `mcp_${randomUUID()}`;
    const now = this.clock().toISOString();
    const slug = slugify(input.name);
    const description = input.description ?? '';
    const enabled = input.enabled ?? true;

    let url: string | null = null;
    let headersMap: Record<string, string> = {};
    let command: string | null = null;
    let args: string[] = [];
    let envMap: Record<string, string> = {};

    if (input.transport === 'http') {
      const validated = validateHttpConnectorUrl(input.url ?? '', { isTenant: this.isTenant });
      url = validated.href;
      for (const h of input.headers ?? []) {
        const val = h.value.trim();
        if (val) headersMap[h.name] = val;
      }
    } else {
      command = this.validateCommand(input.command);
      args = (input.args ?? []).map(a => a);
      for (const [k, v] of Object.entries(input.env ?? {})) {
        if (v !== '') envMap[k] = v;
      }
    }

    const headersEncrypted = this.encryptSecretMap(id, 'headers', headersMap);
    const headersMeta = buildHeadersMeta(headersMap);
    const envEncrypted = this.encryptSecretMap(id, 'env', envMap);
    const envKeys = Object.keys(envMap).sort();

    this.db.prepare(`
      INSERT INTO mcp_connectors (
        id, name, slug, preset_id, description, transport, enabled,
        url, headers_encrypted, headers_meta, command, args_json, env_encrypted, env_keys_json,
        status, latency_ms, server_info_json, tools_json, last_checked_at, last_error, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'untested', NULL, NULL, '[]', NULL, NULL, ?, ?)
    `).run(
      id,
      input.name,
      slug,
      input.presetId ?? null,
      description,
      input.transport,
      enabled ? 1 : 0,
      url,
      headersEncrypted,
      JSON.stringify(headersMeta),
      command,
      JSON.stringify(args),
      envEncrypted,
      JSON.stringify(envKeys),
      now,
      now,
    );

    return this.get(id)!;
  }

  update(id: string, rawInput: McpConnectorUpdateInput): McpConnector {
    const existing = this.getRow(id);
    if (!existing) {
      throw new McpConnectorError('NOT_FOUND', 'MCP connector not found.', 404);
    }
    const parsed = McpConnectorUpdateSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new McpConnectorError('INVALID_INPUT', parsed.error.issues[0]?.message ?? 'Invalid connector update.', 400);
    }
    const patch = parsed.data;
    const nextTransport = patch.transport ?? existing.transport;
    this.assertStdioAllowed(nextTransport);

    const nextName = patch.name ?? existing.name;
    const nextSlug = patch.name ? slugify(patch.name) : existing.slug;
    const nextDescription = patch.description ?? existing.description;
    const nextEnabled = patch.enabled !== undefined ? (patch.enabled ? 1 : 0) : existing.enabled;

    let nextUrl = existing.url;
    let headersMap = this.decryptSecretMap(id, 'headers', existing.headers_encrypted);
    let nextCommand = existing.command;
    let nextArgs: string[] = (() => {
      try { return JSON.parse(existing.args_json) as string[]; } catch { return []; }
    })();
    let envMap = this.decryptSecretMap(id, 'env', existing.env_encrypted);

    let connectionChanged = patch.transport !== undefined && patch.transport !== existing.transport;

    if (nextTransport === 'http') {
      const candidateUrl = patch.url !== undefined ? (patch.url ?? '') : (existing.url ?? '');
      const validated = validateHttpConnectorUrl(candidateUrl, { isTenant: this.isTenant });
      if (validated.href !== existing.url) connectionChanged = true;
      nextUrl = validated.href;
      nextCommand = null;
      nextArgs = [];
      envMap = {};

      if (patch.removeHeaders?.length) {
        for (const name of patch.removeHeaders) {
          delete headersMap[name];
        }
        connectionChanged = true;
      }
      if (patch.headers) {
        for (const h of patch.headers) {
          const val = h.value.trim();
          if (val) headersMap[h.name] = val;
          else delete headersMap[h.name];
        }
        connectionChanged = true;
      }
    } else {
      const candidateCmd = patch.command !== undefined ? patch.command : existing.command;
      nextCommand = this.validateCommand(candidateCmd);
      if (nextCommand !== existing.command) connectionChanged = true;
      if (patch.args !== undefined) {
        nextArgs = patch.args;
        connectionChanged = true;
      }
      nextUrl = null;
      headersMap = {};

      if (patch.removeEnvKeys?.length) {
        for (const key of patch.removeEnvKeys) {
          delete envMap[key];
        }
        connectionChanged = true;
      }
      if (patch.env) {
        for (const [k, v] of Object.entries(patch.env)) {
          if (v !== '') envMap[k] = v;
          else delete envMap[k];
        }
        connectionChanged = true;
      }
    }

    const headersEncrypted = this.encryptSecretMap(id, 'headers', headersMap);
    const headersMeta = buildHeadersMeta(headersMap);
    const envEncrypted = this.encryptSecretMap(id, 'env', envMap);
    const envKeys = Object.keys(envMap).sort();
    const now = this.clock().toISOString();

    this.db.prepare(`
      UPDATE mcp_connectors
      SET name = ?, slug = ?, description = ?, transport = ?, enabled = ?,
          url = ?, headers_encrypted = ?, headers_meta = ?,
          command = ?, args_json = ?, env_encrypted = ?, env_keys_json = ?,
          status = ?, last_error = ?, updated_at = ?
      WHERE id = ?
    `).run(
      nextName,
      nextSlug,
      nextDescription,
      nextTransport,
      nextEnabled,
      nextUrl,
      headersEncrypted,
      JSON.stringify(headersMeta),
      nextCommand,
      JSON.stringify(nextArgs),
      envEncrypted,
      JSON.stringify(envKeys),
      connectionChanged ? 'untested' : existing.status,
      connectionChanged ? null : existing.last_error,
      now,
      id,
    );

    return this.get(id)!;
  }

  delete(id: string): { ok: true; id: string } {
    const res = this.db.prepare('DELETE FROM mcp_connectors WHERE id = ?').run(id);
    if (res.changes === 0) {
      throw new McpConnectorError('NOT_FOUND', 'MCP connector not found.', 404);
    }
    return { ok: true, id };
  }

  // ── Live MCP Handshake & Tool Discovery ────────────────────────────────────

  async testConnector(id: string): Promise<McpConnectorTestResponse> {
    const row = this.getRow(id);
    if (!row) {
      throw new McpConnectorError('NOT_FOUND', 'MCP connector not found.', 404);
    }
    this.assertStdioAllowed(row.transport);

    const started = performance.now();
    const now = this.clock().toISOString();

    if (row.transport === 'http') {
      const validated = validateHttpConnectorUrl(row.url ?? '', { isTenant: this.isTenant });
      await this.assertDnsSafe(validated);
      const headers = this.decryptSecretMap(id, 'headers', row.headers_encrypted);
      const secretValues = Object.values(headers);
      try {
        const result = await this.probeHttpMcp(validated.href, headers);
        const latencyMs = Math.max(1, Math.round(performance.now() - started));
        this.saveProbeSuccess(id, latencyMs, result.serverInfo, result.tools, now);
        const updated = this.get(id)!;
        return { ok: true, connector: updated, latencyMs, toolCount: updated.tools.length, error: null };
      } catch (error) {
        if (error instanceof McpConnectorError && error.status === 403) throw error;
        const latencyMs = Math.max(1, Math.round(performance.now() - started));
        const message = sanitizeErrorMessage(error, secretValues);
        this.saveProbeFailure(id, latencyMs, message, now);
        const updated = this.get(id)!;
        return { ok: false, connector: updated, latencyMs, toolCount: updated.tools.length, error: message };
      }
    }

    // Local stdio probe (strictly local single-user mode only)
    const command = this.validateCommand(row.command);
    const args: string[] = (() => {
      try { return JSON.parse(row.args_json) as string[]; } catch { return []; }
    })();
    const envVars = this.decryptSecretMap(id, 'env', row.env_encrypted);
    const secretValues = Object.values(envVars);
    try {
      const result = await this.probeStdioMcp(command, args, envVars);
      const latencyMs = Math.max(1, Math.round(performance.now() - started));
      this.saveProbeSuccess(id, latencyMs, result.serverInfo, result.tools, now);
      const updated = this.get(id)!;
      return { ok: true, connector: updated, latencyMs, toolCount: updated.tools.length, error: null };
    } catch (error) {
      const latencyMs = Math.max(1, Math.round(performance.now() - started));
      const message = sanitizeErrorMessage(error, secretValues);
      this.saveProbeFailure(id, latencyMs, message, now);
      const updated = this.get(id)!;
      return { ok: false, connector: updated, latencyMs, toolCount: updated.tools.length, error: message };
    }
  }

  private async assertDnsSafe(url: URL): Promise<void> {
    const host = stripBrackets(url.hostname);
    if (isIP(host)) {
      if (isCloudMetadataHost(host) || (this.isTenant && isPrivateOrReservedIp(host))) {
        throw new McpConnectorError('SSRF_BLOCKED', 'Target IP address is blocked by SSRF policy.', 403);
      }
      return;
    }
    if (!this.isTenant) return;
    let records: Array<{ address: string; family: number }>;
    try {
      records = await this.dnsLookup(host);
    } catch {
      return; // Let fetch surface a clean DNS error if hostname does not resolve.
    }
    for (const record of records) {
      if (isCloudMetadataHost(record.address) || isPrivateOrReservedIp(record.address)) {
        throw new McpConnectorError('SSRF_BLOCKED', 'Connector hostname resolves to a private or internal IP address.', 403);
      }
    }
  }

  private async probeHttpMcp(
    url: string,
    customHeaders: Record<string, string>,
  ): Promise<{ serverInfo: McpServerInfo | null; tools: McpDiscoveredTool[] }> {
    const deadline = Date.now() + this.probeTimeoutMs;
    const remainingSignal = () => {
      const ms = Math.max(100, deadline - Date.now());
      return AbortSignal.timeout(ms);
    };

    const baseHeaders: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      ...customHeaders,
    };

    // 1. JSON-RPC 2.0 initialize
    const initResponse = await this.fetchImpl(url, {
      method: 'POST',
      headers: baseHeaders,
      redirect: 'error',
      signal: remainingSignal(),
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-03-26',
          capabilities: {},
          clientInfo: { name: 'master-board', version: '1.0.0' },
        },
      }),
    });

    if (!initResponse.ok) {
      throw new Error(`HTTP ${initResponse.status} during MCP initialize.`);
    }

    const sessionId = initResponse.headers.get('mcp-session-id');
    const initText = await initResponse.text();
    const initRpc = extractJsonRpcFromText(initResponse.headers.get('content-type') ?? '', initText, 1) as {
      result?: { protocolVersion?: string; serverInfo?: { name?: string; version?: string } };
      error?: { message?: string; code?: number };
    } | null;

    if (!initRpc || typeof initRpc !== 'object') {
      throw new Error('Server did not return a valid JSON-RPC 2.0 initialize response.');
    }
    if (initRpc.error) {
      throw new Error(`MCP initialize error: ${initRpc.error.message ?? initRpc.error.code ?? 'rejected'}`);
    }

    const serverInfo: McpServerInfo | null = initRpc.result?.serverInfo?.name
      ? {
          name: String(initRpc.result.serverInfo.name),
          ...(initRpc.result.serverInfo.version ? { version: String(initRpc.result.serverInfo.version) } : {}),
          ...(initRpc.result.protocolVersion ? { protocolVersion: String(initRpc.result.protocolVersion) } : {}),
        }
      : initRpc.result?.protocolVersion
        ? { name: new URL(url).hostname, protocolVersion: String(initRpc.result.protocolVersion) }
        : null;

    const sessionHeaders: Record<string, string> = sessionId
      ? { ...baseHeaders, 'Mcp-Session-Id': sessionId }
      : baseHeaders;

    // 2. notifications/initialized (best-effort; some lightweight servers return 202/204/405)
    try {
      await this.fetchImpl(url, {
        method: 'POST',
        headers: sessionHeaders,
        redirect: 'error',
        signal: remainingSignal(),
        body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
      });
    } catch {
      // Non-fatal notification failure; continue to tools/list.
    }

    // 3. tools/list
    const listResponse = await this.fetchImpl(url, {
      method: 'POST',
      headers: sessionHeaders,
      redirect: 'error',
      signal: remainingSignal(),
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }),
    });

    if (!listResponse.ok) {
      throw new Error(`HTTP ${listResponse.status} during MCP tools/list.`);
    }

    const listText = await listResponse.text();
    const listRpc = extractJsonRpcFromText(listResponse.headers.get('content-type') ?? '', listText, 2) as {
      result?: { tools?: unknown[] };
      error?: { message?: string; code?: number };
    } | null;

    if (!listRpc || typeof listRpc !== 'object') {
      throw new Error('Server did not return a valid JSON-RPC 2.0 tools/list response.');
    }
    if (listRpc.error) {
      throw new Error(`MCP tools/list error: ${listRpc.error.message ?? listRpc.error.code ?? 'rejected'}`);
    }

    return {
      serverInfo,
      tools: normalizeDiscoveredTools(listRpc.result?.tools),
    };
  }

  private probeStdioMcp(
    command: string,
    args: string[],
    envVars: Record<string, string>,
  ): Promise<{ serverInfo: McpServerInfo | null; tools: McpDiscoveredTool[] }> {
    return new Promise((resolvePromise, rejectPromise) => {
      const child = spawn(command, args, {
        env: { ...process.env, ...envVars },
        stdio: ['pipe', 'pipe', 'pipe'],
        shell: false,
      });

      let settled = false;
      let serverInfo: McpServerInfo | null = null;
      let stderrSnippet = '';

      const cleanup = (forceKill: boolean) => {
        clearTimeout(timer);
        lines.close();
        try { child.stdin.end(); } catch { /* noop */ }
        if (!child.killed && child.exitCode === null) {
          try { child.kill(forceKill ? 'SIGKILL' : 'SIGTERM'); } catch { /* noop */ }
          if (!forceKill) {
            const killTimer = setTimeout(() => {
              if (child.exitCode === null) {
                try { child.kill('SIGKILL'); } catch { /* noop */ }
              }
            }, 300);
            killTimer.unref();
          }
        }
      };

      const finish = (error: Error | null, value?: { serverInfo: McpServerInfo | null; tools: McpDiscoveredTool[] }) => {
        if (settled) return;
        settled = true;
        cleanup(Boolean(error));
        if (error) rejectPromise(error);
        else resolvePromise(value!);
      };

      const timer = setTimeout(() => {
        finish(new Error(`MCP stdio handshake timed out after ${this.probeTimeoutMs}ms.`));
      }, this.probeTimeoutMs);
      timer.unref();

      const lines = createInterface({ input: child.stdout });
      child.stderr.on('data', chunk => {
        if (stderrSnippet.length < 400) stderrSnippet += String(chunk);
      });

      child.on('error', err => {
        finish(new Error(`Failed to start "${command}": ${err.message}`));
      });

      child.on('exit', (code, signal) => {
        if (!settled) {
          const detail = stderrSnippet.trim() ? `: ${stderrSnippet.trim().slice(0, 200)}` : '';
          finish(new Error(`Process exited before completing MCP handshake (code=${code ?? 'null'}, signal=${signal ?? 'null'})${detail}`));
        }
      });

      lines.on('line', line => {
        const trimmed = line.trim();
        if (!trimmed || !trimmed.startsWith('{')) return;
        let msg: { id?: number; result?: Record<string, unknown>; error?: { message?: string; code?: number } };
        try {
          msg = JSON.parse(trimmed) as typeof msg;
        } catch {
          return;
        }
        if (msg.id === 1) {
          if (msg.error) {
            finish(new Error(`MCP initialize error: ${msg.error.message ?? msg.error.code ?? 'rejected'}`));
            return;
          }
          const rawInfo = msg.result?.serverInfo as { name?: string; version?: string } | undefined;
          const proto = typeof msg.result?.protocolVersion === 'string' ? msg.result.protocolVersion : undefined;
          serverInfo = rawInfo?.name
            ? { name: String(rawInfo.name), ...(rawInfo.version ? { version: String(rawInfo.version) } : {}), ...(proto ? { protocolVersion: proto } : {}) }
            : { name: command, ...(proto ? { protocolVersion: proto } : {}) };
          child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
          child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }) + '\n');
        } else if (msg.id === 2) {
          if (msg.error) {
            finish(new Error(`MCP tools/list error: ${msg.error.message ?? msg.error.code ?? 'rejected'}`));
            return;
          }
          const tools = normalizeDiscoveredTools(msg.result?.tools);
          finish(null, { serverInfo, tools });
        }
      });

      child.stdin.write(JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2024-11-05',
          capabilities: {},
          clientInfo: { name: 'master-board', version: '1.0.0' },
        },
      }) + '\n');
    });
  }

  private saveProbeSuccess(
    id: string,
    latencyMs: number,
    serverInfo: McpServerInfo | null,
    tools: McpDiscoveredTool[],
    checkedAt: string,
  ): void {
    this.db.prepare(`
      UPDATE mcp_connectors
      SET status = 'connected', latency_ms = ?, server_info_json = ?, tools_json = ?,
          last_checked_at = ?, last_error = NULL, updated_at = ?
      WHERE id = ?
    `).run(
      latencyMs,
      serverInfo ? JSON.stringify(serverInfo) : null,
      JSON.stringify(tools),
      checkedAt,
      checkedAt,
      id,
    );
  }

  private saveProbeFailure(id: string, latencyMs: number, errorMessage: string, checkedAt: string): void {
    this.db.prepare(`
      UPDATE mcp_connectors
      SET status = 'error', latency_ms = ?, last_checked_at = ?, last_error = ?, updated_at = ?
      WHERE id = ?
    `).run(latencyMs, checkedAt, errorMessage, checkedAt, id);
  }

  // ── 1-Click Inbound MCP Export Config Generator ────────────────────────────

  exportConfig(requestOrigin?: string): McpExportConfigResponse {
    const unmanagedNames = new Set(boardTools({ managed: false }).map(tool => tool.name));
    const allTools: BoardTool[] = boardTools({ managed: true });
    const tools: McpBoardToolSummary[] = allTools.map(tool => ({
      name: tool.name,
      description: conciseDescription(tool.description ?? ''),
      managedOnly: !unmanagedNames.has(tool.name),
      readOnly: Boolean(tool.annotations?.readOnlyHint),
      category: categorizeBoardTool(tool.name),
    }));

    const boardOrigin = requestOrigin ?? `http://127.0.0.1:${this.runtime.port || 47831}`;
    const installedHelper = join(this.runtime.home, 'Library/Application Support/Master Board/app/scripts/human-input.mjs');
    const helperPath = this.isTenant
      ? '/path/to/master-board/scripts/human-input.mjs'
      : existsSync(installedHelper)
        ? installedHelper
        : join(REPO_ROOT, 'scripts/human-input.mjs');
    const credentialPath = this.isTenant
      ? '~/.config/master-board/input-tool.json'
      : join(this.runtime.dataDir, 'input-tool.json');
    const nodeCmd = this.isTenant ? 'node' : process.execPath;
    const mcpArgs = [helperPath, '--config', credentialPath];

    const allowList = allTools.map(tool => `mcp__master_board__${tool.name}`);
    const claudeCodeJson = JSON.stringify({
      mcpServers: {
        master_board: {
          type: 'stdio',
          command: nodeCmd,
          args: mcpArgs,
        },
      },
      permissions: {
        allow: allowList,
      },
    }, null, 2);

    const claudeDesktopJson = JSON.stringify({
      mcpServers: {
        master_board: {
          command: nodeCmd,
          args: mcpArgs,
        },
      },
    }, null, 2);

    const codexToml = [
      '[mcp_servers.master_board]',
      `command = ${JSON.stringify(nodeCmd)}`,
      `args = ${JSON.stringify(mcpArgs)}`,
      '',
      ...allTools.map(tool => `[mcp_servers.master_board.tools.${tool.name}]\napproval_mode = "approve"`),
    ].join('\n');

    const cursorJson = JSON.stringify({
      mcpServers: {
        master_board: {
          command: nodeCmd,
          args: mcpArgs,
        },
      },
    }, null, 2);

    const antigravityJson = JSON.stringify({
      mcpServers: {
        master_board: {
          command: nodeCmd,
          args: mcpArgs,
        },
      },
    }, null, 2);

    const snippets: McpExportSnippet[] = [
      {
        id: 'claude-code',
        label: 'Claude Code',
        filename: '~/.claude.json + ~/.claude/settings.json',
        format: 'json',
        content: claudeCodeJson,
        note: 'Add mcpServers to ~/.claude.json and permissions.allow to ~/.claude/settings.json (or run node scripts/install-input-tools.mjs).',
      },
      {
        id: 'claude-desktop',
        label: 'Claude Desktop',
        filename: '~/Library/Application Support/Claude/claude_desktop_config.json',
        format: 'json',
        content: claudeDesktopJson,
        note: 'Paste under mcpServers in Claude Desktop config, then restart Claude Desktop.',
      },
      {
        id: 'codex',
        label: 'Codex',
        filename: '~/.codex/config.toml',
        format: 'toml',
        content: codexToml,
        note: 'Append to ~/.codex/config.toml to register La Régie and pre-approve all Board tools.',
      },
      {
        id: 'cursor',
        label: 'Cursor',
        filename: '.cursor/mcp.json',
        format: 'json',
        content: cursorJson,
        note: 'Add to ~/.cursor/mcp.json (global) or .cursor/mcp.json (project) and refresh MCP tools in Cursor Settings.',
      },
      {
        id: 'antigravity',
        label: 'Antigravity',
        filename: '~/.gemini/config/mcp_config.json',
        format: 'json',
        content: antigravityJson,
        note: 'Save in ~/.gemini/config/mcp_config.json so Antigravity and T3 profiles share the La Régie MCP server.',
      },
    ];

    return {
      serverName: 'master_board',
      toolsVersion: BOARD_TOOLS_VERSION,
      isTenant: this.isTenant,
      stdioAllowed: !this.isTenant,
      boardOrigin,
      toolCount: tools.length,
      tools,
      snippets,
    };
  }
}

const McpToolInputSchema = z.object({
  action: z.enum(['catalog', 'list', 'connect', 'update', 'test', 'toggle', 'remove', 'export_config']),
  id: z.string().trim().min(1).max(120).optional(),
  presetId: z.string().trim().min(1).max(64).optional(),
  name: z.string().trim().min(1).max(120).optional(),
  description: z.string().trim().max(400).optional(),
  transport: z.enum(['http', 'stdio']).optional(),
  url: z.string().trim().max(2048).optional(),
  headers: z.array(HeaderEntrySchema).max(24).optional(),
  command: z.string().trim().max(256).optional(),
  args: z.array(z.string().max(512)).max(64).optional(),
  env: z.record(z.string().regex(ENV_KEY_PATTERN), z.string().max(4096)).optional(),
  enabled: z.boolean().optional(),
  autoTest: z.boolean().optional(),
  client: z.enum(['claude-code', 'claude-desktop', 'codex', 'cursor', 'antigravity']).optional(),
}).strict();

/**
 * `board_mcp`: lets any connected agent browse MCP presets, add & live-test a connector,
 * list discovered tools, toggle/remove connectors, or export client config snippets.
 */
export async function runMcpTool(
  rawInput: unknown,
  store: McpConnectorStore,
  options: { boardOrigin?: string } = {},
): Promise<Record<string, unknown>> {
  const input = McpToolInputSchema.parse(rawInput);

  switch (input.action) {
    case 'catalog': {
      const list = store.list();
      return {
        ok: true,
        isTenant: list.isTenant,
        stdioAllowed: list.stdioAllowed,
        catalog: list.catalog,
      };
    }

    case 'list': {
      const list = store.list();
      return {
        ok: true,
        isTenant: list.isTenant,
        stdioAllowed: list.stdioAllowed,
        encryptionActive: list.encryptionActive,
        connectors: list.connectors,
      };
    }

    case 'connect': {
      const preset = input.presetId
        ? MCP_CONNECTOR_CATALOG.find(item => item.id === input.presetId) ?? null
        : null;
      if (input.presetId && !preset) {
        throw new McpConnectorError('MCP_PRESET_NOT_FOUND', `Unknown MCP preset "${input.presetId}". Call action "catalog" to see valid presetIds.`, 400);
      }
      const transport: McpTransport = input.transport ?? preset?.transport ?? 'http';
      const name = input.name ?? preset?.name ?? '';
      if (!name) {
        throw new McpConnectorError('MCP_NAME_REQUIRED', 'Give either presetId or name when calling board_mcp action "connect".', 400);
      }
      const created = store.create({
        name,
        presetId: preset?.id ?? null,
        description: input.description ?? preset?.description ?? '',
        transport,
        enabled: input.enabled ?? true,
        ...(transport === 'http'
          ? {
              url: input.url ?? preset?.defaultUrl ?? '',
              headers: input.headers,
            }
          : {
              command: input.command ?? preset?.defaultCommand ?? '',
              args: input.args ?? preset?.defaultArgs ?? [],
              env: input.env,
            }),
      });
      if (input.autoTest === false) {
        return { ok: true, connector: created, tested: false };
      }
      const test = await store.testConnector(created.id);
      return {
        ok: test.ok,
        connector: test.connector,
        tested: true,
        latencyMs: test.latencyMs,
        toolCount: test.toolCount,
        error: test.error,
      };
    }

    case 'update': {
      if (!input.id) throw new McpConnectorError('MCP_ID_REQUIRED', 'Connector id is required for action "update".', 400);
      const updated = store.update(input.id, {
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.description !== undefined ? { description: input.description } : {}),
        ...(input.transport !== undefined ? { transport: input.transport } : {}),
        ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
        ...(input.url !== undefined ? { url: input.url } : {}),
        ...(input.headers !== undefined ? { headers: input.headers } : {}),
        ...(input.command !== undefined ? { command: input.command } : {}),
        ...(input.args !== undefined ? { args: input.args } : {}),
        ...(input.env !== undefined ? { env: input.env } : {}),
      });
      return { ok: true, connector: updated };
    }

    case 'toggle': {
      if (!input.id) throw new McpConnectorError('MCP_ID_REQUIRED', 'Connector id is required for action "toggle".', 400);
      if (typeof input.enabled !== 'boolean') {
        throw new McpConnectorError('MCP_ENABLED_REQUIRED', 'Boolean "enabled" is required for action "toggle".', 400);
      }
      const updated = store.update(input.id, { enabled: input.enabled });
      return { ok: true, connector: updated };
    }

    case 'test': {
      if (!input.id) throw new McpConnectorError('MCP_ID_REQUIRED', 'Connector id is required for action "test".', 400);
      const test = await store.testConnector(input.id);
      return {
        ok: test.ok,
        connector: test.connector,
        latencyMs: test.latencyMs,
        toolCount: test.toolCount,
        error: test.error,
      };
    }

    case 'remove': {
      if (!input.id) throw new McpConnectorError('MCP_ID_REQUIRED', 'Connector id is required for action "remove".', 400);
      store.delete(input.id);
      return { ok: true, removedId: input.id };
    }

    case 'export_config': {
      const cfg = store.exportConfig(options.boardOrigin);
      const snippets = input.client ? cfg.snippets.filter(s => s.id === input.client) : cfg.snippets;
      return {
        ok: true,
        serverName: cfg.serverName,
        toolsVersion: cfg.toolsVersion,
        isTenant: cfg.isTenant,
        stdioAllowed: cfg.stdioAllowed,
        toolCount: cfg.toolCount,
        snippets,
      };
    }
  }
}
