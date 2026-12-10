import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { isCareerText } from '../shared/private-text';
import {
  WIKILINK_NODE_KINDS,
  extractSnippet,
  formatWikilinkInsert,
  fuzzyScore,
  maskCodeRegions,
  normalizeWikilinkKey,
  parseBoardUrlLinks,
  parseWikilinks,
  slugifyWikilink,
  stripHtmlForText,
  type KnowledgeGraphEdge,
  type KnowledgeGraphNode,
  type KnowledgeGraphPayload,
  type KnowledgeGraphStats,
  type NodeBacklinksPayload,
  type WikilinkEdgeKind,
  type WikilinkLinkEntry,
  type WikilinkNodeKind,
  type WikilinkSuggestion,
} from '../shared/wikilinks';
import { withoutDomainBump } from './store';

/*
 * First-class Obsidian-style [[wikilink]] parser, SQLite `page_links` index,
 * bidirectional backlinks + unlinked mentions engine, and observer-safe Knowledge Graph builder.
 *
 * Indexes across:
 * - Native documents (`artifact:<id>`, marked `wiki` when managed by the Wiki folder)
 * - HTML artifact pages (`page:<id>`)
 * - Raw wiki Markdown entries (both synced and direct folder entries)
 * - Raw sources (`source:<id>`)
 * - Local projects (`project:<id>`) + project links, slots & plans
 * - Personal notes (`note:<id>`)
 * - Tickets (`ticket:<id>` — GitHub issues & local tasks)
 */

export interface WikilinkDocumentSource {
  id: string;
  title: string;
  revision: string;
  url: string;
  isWiki?: boolean;
  project?: string | null;
  tags?: string[];
  parentKey?: string | null;
  private?: boolean;
  /** Lazy reader returning the document's combined markdown / plain text. */
  readText: () => string;
}

export interface WikilinkPageSource {
  id: string;
  title: string;
  sha256: string;
  url: string;
  project?: string | null;
  tags?: string[];
  parentKey?: string | null;
  private?: boolean;
  /** Lazy reader returning the page's latest HTML. */
  readHtml: () => string;
}

export interface WikilinkSourceItem {
  id: string;
  title: string;
  url: string;
  author?: string | null;
  topics?: string[];
  private?: boolean;
}

export interface WikilinkProjectSource {
  id: string;
  slug: string;
  title: string;
  url: string;
  parentId?: string | null;
  private?: boolean;
  /** Explicit linked page/artifact keys (`page:<id>` or `artifact:<id>`) from project links, slots & plans. */
  linkedKeys?: string[];
}

export interface WikilinkNoteSource {
  id: string;
  title: string;
  revision: number;
  text: string;
  url: string;
  private?: boolean;
}

export interface WikilinkTicketSource {
  id: string;
  number: number | null;
  repository: string | null;
  title: string;
  body: string;
  status: string;
  url: string;
  private?: boolean;
}

export interface WikilinkIndexDeps {
  db: DatabaseSync;
  port?: number;
  documents: () => WikilinkDocumentSource[];
  pages: () => WikilinkPageSource[];
  sources?: () => WikilinkSourceItem[];
  projects?: () => WikilinkProjectSource[];
  notes?: () => WikilinkNoteSource[];
  tickets?: () => Promise<WikilinkTicketSource[]> | WikilinkTicketSource[];
  now?: () => Date;
}

interface CatalogNode {
  key: string;
  rawId: string;
  slug: string;
  title: string;
  kind: Exclude<WikilinkNodeKind, 'unresolved'>;
  url: string;
  subtitle: string | null;
  project: string | null;
  tags: string[];
  private: boolean;
  ticketNumber?: number | null;
  repository?: string | null;
  /** Content fingerprint for incremental re-indexing. */
  hash: string;
  parentKey?: string | null;
  linkedKeys?: string[];
  readRaw?: () => { markdown?: string; html?: string };
}

interface PageLinkRow {
  source_key: string;
  source_kind: string;
  source_hash: string;
  target_key: string | null;
  target_kind: string | null;
  raw_target: string;
  alias: string | null;
  heading: string | null;
  link_kind: WikilinkEdgeKind;
  snippet: string;
  updated_at: string;
}

export interface KnowledgeGraphQuery {
  center?: string | null;
  hops?: number | null;
  types?: WikilinkNodeKind[] | null;
  includeOrphans?: boolean;
  includeUnlinked?: boolean;
  includePrivate?: boolean;
  query?: string | null;
  limit?: number;
}

const SYNC_THROTTLE_MS = 3_000;
const MIN_MENTION_TITLE_LEN = 4;
const MAX_MENTION_TITLE_LEN = 80;
const MAX_UNLINKED_PER_SOURCE = 24;
const GENERIC_MENTION_STOPWORDS = new Set([
  'home',
  'index',
  'notes',
  'note',
  'todo',
  'tasks',
  'task',
  'plan',
  'test',
  'tests',
  'docs',
  'page',
  'pages',
  'work',
  'wiki',
  'draft',
  'inbox',
  'today',
  'links',
  'board',
  'intro',
  'summary',
  'readme',
  'overview',
  'general',
  'archive',
  'settings',
  'untitled',
  'sans titre',
  'accueil',
]);

const KIND_PRIORITY: Record<Exclude<WikilinkNodeKind, 'unresolved'>, number> = {
  wiki: 0,
  document: 1,
  page: 2,
  source: 3,
  project: 4,
  ticket: 5,
  note: 6,
};

const sha = (input: string) => createHash('sha1').update(input).digest('hex');

const escapeRegex = (raw: string) => raw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function isNodePrivate(node: { private?: boolean; title: string; rawId?: string; subtitle?: string | null; project?: string | null }): boolean {
  if (node.private) return true;
  if (isCareerText(node.title)) return true;
  if (node.rawId && node.rawId.length >= 4 && !/^[0-9a-f-]{24,}$/i.test(node.rawId) && isCareerText(node.rawId)) return true;
  if (node.subtitle && isCareerText(node.subtitle)) return true;
  if (node.project && isCareerText(node.project)) return true;
  return false;
}

function emptyByKind(): Record<WikilinkNodeKind, number> {
  return {
    page: 0,
    document: 0,
    wiki: 0,
    source: 0,
    project: 0,
    ticket: 0,
    note: 0,
    unresolved: 0,
  };
}

/**
 * Resolves a raw `[[target]]` string against an indexed node catalog by:
 * 1. Explicit type prefix (`page:`, `artifact:`, `doc:`, `wiki:`, `source:`, `project:`, `note:`, `ticket:`)
 * 2. Ticket number (`#123` or `owner/repo#123`)
 * 3. Exact canonical key, exact rawId, exact slug, exact normalized title, or title slug
 */
export class TargetResolver {
  private byKey = new Map<string, CatalogNode>();
  private byRawId = new Map<string, CatalogNode[]>();
  private bySlug = new Map<string, CatalogNode[]>();
  private byTitle = new Map<string, CatalogNode[]>();
  private byTicketNum = new Map<number, CatalogNode[]>();
  private byTicketRepoNum = new Map<string, CatalogNode>();

  constructor(nodes: readonly CatalogNode[]) {
    const push = (map: Map<string, CatalogNode[]>, k: string, node: CatalogNode) => {
      if (!k) return;
      const list = map.get(k);
      if (list) list.push(node);
      else map.set(k, [node]);
    };
    for (const node of nodes) {
      this.byKey.set(node.key.toLowerCase(), node);
      if (node.kind === 'wiki') {
        this.byKey.set(`wiki:${node.rawId.toLowerCase()}`, node);
      }
      push(this.byRawId, node.rawId.toLowerCase(), node);
      if (node.slug) push(this.bySlug, node.slug.toLowerCase(), node);
      const titleNorm = normalizeWikilinkKey(node.title);
      if (titleNorm) push(this.byTitle, titleNorm, node);
      const titleSlug = slugifyWikilink(node.title);
      if (titleSlug && titleSlug !== node.slug) push(this.bySlug, titleSlug, node);
      if (node.kind === 'ticket' && node.ticketNumber) {
        const list = this.byTicketNum.get(node.ticketNumber);
        if (list) list.push(node);
        else this.byTicketNum.set(node.ticketNumber, [node]);
        if (node.repository) {
          this.byTicketRepoNum.set(`${node.repository.toLowerCase()}#${node.ticketNumber}`, node);
        }
      }
    }
    const sortByPriority = (list: CatalogNode[]) => list.sort((a, b) => KIND_PRIORITY[a.kind] - KIND_PRIORITY[b.kind]);
    for (const list of this.byRawId.values()) sortByPriority(list);
    for (const list of this.bySlug.values()) sortByPriority(list);
    for (const list of this.byTitle.values()) sortByPriority(list);
  }

  resolve(rawTarget: string): CatalogNode | null {
    const trimmed = rawTarget.trim();
    if (!trimmed) return null;
    const low = trimmed.toLowerCase();

    // 1. Direct canonical key hit
    const direct = this.byKey.get(low);
    if (direct) return direct;

    // 2. Explicit ticket syntax: `#123` or `owner/repo#123`
    const ticketMatch = /^(?:([a-z0-9][\w.-]*\/[\w.-]+))?#(\d{1,7})$/i.exec(trimmed);
    if (ticketMatch) {
      const num = Number(ticketMatch[2]);
      if (ticketMatch[1]) {
        const hit = this.byTicketRepoNum.get(`${ticketMatch[1].toLowerCase()}#${num}`);
        if (hit) return hit;
      }
      const hits = this.byTicketNum.get(num);
      if (hits?.length) return hits[0];
      return null;
    }

    // 3. Explicit kind prefix (`page:`, `artifact:`, `doc:`, `wiki:`, `source:`, `project:`, `note:`, `ticket:`)
    const prefixed = /^(page|artifact|doc|document|wiki|source|project|note|ticket):(.+)$/i.exec(trimmed);
    if (prefixed) {
      const prefix = prefixed[1].toLowerCase();
      const rest = prefixed[2].trim();
      const wantedKinds: Exclude<WikilinkNodeKind, 'unresolved'>[] =
        prefix === 'page'
          ? ['page']
          : prefix === 'artifact' || prefix === 'doc' || prefix === 'document'
            ? ['document', 'wiki']
            : prefix === 'wiki'
              ? ['wiki', 'document']
              : prefix === 'source'
                ? ['source']
                : prefix === 'project'
                  ? ['project']
                  : prefix === 'note'
                    ? ['note']
                    : ['ticket'];
      return this.resolveWithin(rest, wantedKinds);
    }

    // 4. Unprefixed resolution across all kinds
    return this.resolveWithin(trimmed, null);
  }

  private resolveWithin(raw: string, kinds: readonly Exclude<WikilinkNodeKind, 'unresolved'>[] | null): CatalogNode | null {
    const low = raw.toLowerCase().replace(/\.md$/i, '');
    const norm = normalizeWikilinkKey(raw.replace(/\.md$/i, ''));
    const slug = slugifyWikilink(raw.replace(/\.md$/i, ''));
    const pick = (list: CatalogNode[] | undefined): CatalogNode | null => {
      if (!list?.length) return null;
      if (!kinds) return list[0];
      return list.find(n => kinds.includes(n.kind)) ?? null;
    };
    return (
      pick(this.byRawId.get(low)) ??
      pick(this.bySlug.get(low)) ??
      pick(this.byTitle.get(norm)) ??
      (slug ? pick(this.bySlug.get(slug)) ?? pick(this.byRawId.get(slug)) : null)
    );
  }
}

export class WikilinkIndex {
  private lastSyncAt = 0;
  private lastCatalogHash = '';
  private catalogCache: Map<string, CatalogNode> = new Map();
  private syncing: Promise<void> | null = null;

  constructor(private readonly deps: WikilinkIndexDeps) {
    deps.db.exec(`
      CREATE TABLE IF NOT EXISTS page_links(
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        source_key TEXT NOT NULL,
        source_kind TEXT NOT NULL,
        source_hash TEXT NOT NULL,
        target_key TEXT,
        target_kind TEXT,
        raw_target TEXT NOT NULL,
        alias TEXT,
        heading TEXT,
        link_kind TEXT NOT NULL,
        snippet TEXT NOT NULL DEFAULT '',
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_page_links_source ON page_links(source_key);
      CREATE INDEX IF NOT EXISTS idx_page_links_target ON page_links(target_key);
      CREATE INDEX IF NOT EXISTS idx_page_links_kind ON page_links(link_kind);
      CREATE TABLE IF NOT EXISTS page_links_sources(
        source_key TEXT PRIMARY KEY,
        source_hash TEXT NOT NULL,
        indexed_at TEXT NOT NULL
      );
    `);
  }

  private async collectCatalog(): Promise<CatalogNode[]> {
    const nodes: CatalogNode[] = [];
    const seenKeys = new Set<string>();
    const add = (node: CatalogNode) => {
      if (seenKeys.has(node.key)) return;
      seenKeys.add(node.key);
      nodes.push(node);
    };

    for (const doc of this.deps.documents()) {
      const kind: 'wiki' | 'document' = doc.isWiki ? 'wiki' : 'document';
      const priv = isNodePrivate({ private: doc.private, title: doc.title, rawId: doc.id, project: doc.project });
      add({
        key: `artifact:${doc.id}`,
        rawId: doc.id,
        slug: slugifyWikilink(doc.id),
        title: doc.title,
        kind,
        url: doc.url,
        subtitle: doc.isWiki ? 'Wiki' : doc.project && doc.project !== 'none' ? doc.project : null,
        project: doc.project ?? null,
        tags: doc.tags ?? [],
        private: priv,
        hash: sha(`doc:${doc.revision}:${doc.parentKey ?? ''}`),
        parentKey: doc.parentKey ?? null,
        readRaw: () => ({ markdown: doc.readText() }),
      });
    }

    for (const page of this.deps.pages()) {
      const priv = isNodePrivate({ private: page.private, title: page.title, rawId: page.id, project: page.project });
      add({
        key: `page:${page.id}`,
        rawId: page.id,
        slug: slugifyWikilink(page.id),
        title: page.title,
        kind: 'page',
        url: page.url,
        subtitle: page.project && page.project !== 'none' ? page.project : null,
        project: page.project ?? null,
        tags: page.tags ?? [],
        private: priv,
        hash: sha(`page:${page.sha256}:${page.parentKey ?? ''}`),
        parentKey: page.parentKey ?? null,
        readRaw: () => ({ html: page.readHtml() }),
      });
    }

    for (const src of this.deps.sources?.() ?? []) {
      const priv = isNodePrivate({ private: src.private, title: src.title, rawId: src.id, subtitle: src.author });
      add({
        key: `source:${src.id}`,
        rawId: src.id,
        slug: slugifyWikilink(src.id),
        title: src.title,
        kind: 'source',
        url: src.url,
        subtitle: src.author ?? null,
        project: null,
        tags: src.topics ?? [],
        private: priv,
        hash: sha(`source:${src.id}:${src.title}`),
      });
    }

    for (const proj of this.deps.projects?.() ?? []) {
      const priv = isNodePrivate({ private: proj.private, title: proj.title, rawId: proj.slug });
      add({
        key: `project:${proj.id}`,
        rawId: proj.slug || proj.id,
        slug: proj.slug,
        title: proj.title,
        kind: 'project',
        url: proj.url,
        subtitle: null,
        project: proj.title,
        tags: [],
        private: priv,
        hash: sha(`project:${proj.id}:${proj.parentId ?? ''}:${(proj.linkedKeys ?? []).join(',')}`),
        parentKey: proj.parentId ? `project:${proj.parentId}` : null,
        linkedKeys: proj.linkedKeys ?? [],
      });
    }

    for (const note of this.deps.notes?.() ?? []) {
      const priv = isNodePrivate({ private: note.private, title: note.title, subtitle: note.text.slice(0, 400) });
      add({
        key: `note:${note.id}`,
        rawId: note.id,
        slug: slugifyWikilink(note.title) || note.id.slice(0, 12),
        title: note.title || 'Untitled note',
        kind: 'note',
        url: note.url,
        subtitle: null,
        project: null,
        tags: [],
        private: priv,
        hash: sha(`note:${note.revision}:${note.text.length}`),
        readRaw: () => ({ markdown: note.text }),
      });
    }

    let tickets: WikilinkTicketSource[] = [];
    try {
      tickets = (await this.deps.tickets?.()) ?? [];
    } catch {
      tickets = [];
    }
    for (const t of tickets) {
      const label = t.number ? `#${t.number} ${t.title}` : t.title;
      const priv = isNodePrivate({ private: t.private, title: t.title, subtitle: t.repository });
      add({
        key: `ticket:${t.id}`,
        rawId: t.number ? `${t.repository ? `${t.repository}#` : '#'}${t.number}` : t.id,
        slug: t.number ? `ticket-${t.number}` : slugifyWikilink(t.id),
        title: label,
        kind: 'ticket',
        url: t.url,
        subtitle: [t.repository, t.status].filter(Boolean).join(' · ') || t.status,
        project: t.repository,
        tags: [],
        private: priv,
        ticketNumber: t.number,
        repository: t.repository,
        hash: sha(`ticket:${t.id}:${t.title}:${t.body.length}`),
        readRaw: t.body ? () => ({ markdown: t.body }) : undefined,
      });
    }

    return nodes;
  }

  /**
   * Synchronizes the SQLite `page_links` table incrementally.
   * Re-scans only sources whose hash changed, or all sources when the target catalog changes.
   */
  async sync(force = false): Promise<{ sourcesIndexed: number; totalLinks: number; nodes: number }> {
    const nowMs = (this.deps.now ?? (() => new Date()))().getTime();
    if (!force && this.lastSyncAt > 0 && nowMs - this.lastSyncAt < SYNC_THROTTLE_MS && this.catalogCache.size > 0) {
      const totalLinks = Number(
        (this.deps.db.prepare('SELECT COUNT(*) AS n FROM page_links').get() as { n: number | bigint }).n,
      );
      return { sourcesIndexed: 0, totalLinks, nodes: this.catalogCache.size };
    }
    if (this.syncing) {
      await this.syncing;
      const totalLinks = Number(
        (this.deps.db.prepare('SELECT COUNT(*) AS n FROM page_links').get() as { n: number | bigint }).n,
      );
      return { sourcesIndexed: 0, totalLinks, nodes: this.catalogCache.size };
    }

    let sourcesIndexed = 0;
    const run = async () => {
      const catalog = await this.collectCatalog();
      const catalogMap = new Map(catalog.map(n => [n.key, n]));
      const catalogFingerprint = sha(
        catalog
          .map(n => `${n.key}|${n.rawId}|${n.slug}|${n.title}|${n.kind}`)
          .sort()
          .join('\n'),
      );
      const catalogChanged = catalogFingerprint !== this.lastCatalogHash;
      const resolver = new TargetResolver(catalog);
      const nowIso = (this.deps.now ?? (() => new Date()))().toISOString();
      const port = this.deps.port ?? 47831;

      // Candidate targets for unlinked mention scanning (wiki, documents, pages, sources, projects)
      const mentionTargets = catalog
        .filter(n => {
          if (n.kind === 'ticket' || n.kind === 'note') return false;
          const clean = n.title.trim();
          if (clean.length < MIN_MENTION_TITLE_LEN || clean.length > MAX_MENTION_TITLE_LEN) return false;
          const norm = normalizeWikilinkKey(clean);
          if (!norm || GENERIC_MENTION_STOPWORDS.has(norm) || /^\d+$/.test(norm)) return false;
          return true;
        })
        .map(n => {
          const norm = normalizeWikilinkKey(n.title);
          const re = new RegExp(`(?<![\\p{L}\\p{N}_-])${escapeRegex(norm)}(?![\\p{L}\\p{N}_-])`, 'iu');
          return { node: n, norm, re };
        });

      const db = this.deps.db;
      const storedRows = db.prepare('SELECT source_key, source_hash FROM page_links_sources').all() as {
        source_key: string;
        source_hash: string;
      }[];
      const storedHashes = new Map(storedRows.map(r => [r.source_key, r.source_hash]));

      const activeKeys = new Set(catalog.map(n => n.key));
      const staleKeys = [...storedHashes.keys()].filter(k => !activeKeys.has(k));

      const toInsert: PageLinkRow[] = [];
      const updatedSources: { key: string; hash: string }[] = [];

      for (const node of catalog) {
        const combinedHash = sha(`${node.hash}:${catalogFingerprint}`);
        if (!force && !catalogChanged && storedHashes.get(node.key) === combinedHash) {
          continue;
        }
        sourcesIndexed += 1;
        updatedSources.push({ key: node.key, hash: combinedHash });

        const explicitTargets = new Set<string>([node.key]);
        const seenEdges = new Set<string>();
        const pushLink = (row: Omit<PageLinkRow, 'source_key' | 'source_kind' | 'source_hash' | 'updated_at'>) => {
          const dedup = `${row.link_kind}|${row.target_key ?? `unresolved:${normalizeWikilinkKey(row.raw_target)}`}`;
          if (seenEdges.has(dedup)) return;
          seenEdges.add(dedup);
          if (row.target_key) explicitTargets.add(row.target_key);
          toInsert.push({
            source_key: node.key,
            source_kind: node.kind,
            source_hash: combinedHash,
            updated_at: nowIso,
            ...row,
          });
        };

        // 1. Structural parent hierarchy edge
        if (node.parentKey && catalogMap.has(node.parentKey) && node.parentKey !== node.key) {
          const parent = catalogMap.get(node.parentKey)!;
          pushLink({
            target_key: parent.key,
            target_kind: parent.kind,
            raw_target: parent.rawId,
            alias: null,
            heading: null,
            link_kind: 'hierarchy',
            snippet: '',
          });
        }

        // 2. Project explicit links (pages, slots, plans)
        if (node.linkedKeys?.length) {
          for (const targetKey of node.linkedKeys) {
            const target = catalogMap.get(targetKey);
            if (!target || target.key === node.key) continue;
            pushLink({
              target_key: target.key,
              target_kind: target.kind,
              raw_target: target.rawId,
              alias: null,
              heading: null,
              link_kind: 'project_link',
              snippet: '',
            });
          }
        }

        // 3. Text & HTML parsing for [[wikilinks]], Board URLs, and unlinked mentions
        if (node.readRaw) {
          let raw: { markdown?: string; html?: string } = {};
          try {
            raw = node.readRaw();
          } catch {
            raw = {};
          }
          const html = raw.html ?? '';
          const prose = raw.markdown ?? (html ? stripHtmlForText(html) : '');

          // 3a. Explicit [[wikilink]] parsing
          const wikiLinks = parseWikilinks(prose);
          for (const wl of wikiLinks) {
            const resolved = resolver.resolve(wl.target);
            if (resolved && resolved.key === node.key) continue;
            pushLink({
              target_key: resolved ? resolved.key : null,
              target_kind: resolved ? resolved.kind : 'unresolved',
              raw_target: wl.target,
              alias: wl.alias,
              heading: wl.heading,
              link_kind: 'wikilink',
              snippet: wl.snippet,
            });
          }

          // 3b. Board internal URL links (check raw HTML too so `<a href="/artifacts/...">` is caught)
          const urlSource = html ? `${html}\n${prose}` : prose;
          for (const urlLink of parseBoardUrlLinks(urlSource, port)) {
            const prefixed =
              urlLink.kind === 'page'
                ? `page:${urlLink.id}`
                : urlLink.kind === 'document'
                  ? `artifact:${urlLink.id}`
                  : urlLink.kind === 'source'
                    ? `source:${urlLink.id}`
                    : urlLink.kind === 'project'
                      ? `project:${urlLink.id}`
                      : urlLink.kind === 'note'
                        ? `note:${urlLink.id}`
                        : `ticket:${urlLink.id}`;
            const resolved = resolver.resolve(prefixed) ?? resolver.resolve(urlLink.id);
            if (!resolved || resolved.key === node.key) continue;
            const linkKind: WikilinkEdgeKind = resolved.kind === 'source' ? 'source_citation' : 'url';
            pushLink({
              target_key: resolved.key,
              target_kind: resolved.kind,
              raw_target: urlLink.id,
              alias: null,
              heading: null,
              link_kind: linkKind,
              snippet: html ? '' : urlLink.snippet,
            });
          }

          // 3c. Unlinked mentions detection (skip code blocks, URLs, and explicit [[...]] spans)
          if (prose.length >= MIN_MENTION_TITLE_LEN && node.kind !== 'ticket') {
            const scrubbed = maskCodeRegions(prose)
              .replace(/\[\[[^\[\]\n]+\]\]/g, m => ' '.repeat(m.length))
              .replace(/https?:\/\/\S+/g, m => ' '.repeat(m.length));
            const folded = scrubbed
              .normalize('NFKD')
              .replace(/[\u0300-\u036f]/g, '')
              .toLowerCase();
            let foundMentions = 0;
            for (const candidate of mentionTargets) {
              if (foundMentions >= MAX_UNLINKED_PER_SOURCE) break;
              if (explicitTargets.has(candidate.node.key)) continue;
              // Never attach a private target as an unlinked mention inside a public source
              if (candidate.node.private && !node.private) continue;
              if (!folded.includes(candidate.norm)) continue;
              const match = candidate.re.exec(folded);
              if (!match) continue;
              const idx = match.index;
              const snippet = extractSnippet(prose, idx, idx + match[0].length, 64);
              pushLink({
                target_key: candidate.node.key,
                target_kind: candidate.node.kind,
                raw_target: candidate.node.title,
                alias: null,
                heading: null,
                link_kind: 'unlinked_mention',
                snippet,
              });
              foundMentions += 1;
            }
          }
        }
      }

      if (staleKeys.length > 0 || updatedSources.length > 0) {
        withoutDomainBump(db, () => {
          const delLinks = db.prepare('DELETE FROM page_links WHERE source_key = ?');
          const delSource = db.prepare('DELETE FROM page_links_sources WHERE source_key = ?');
          const upsertSource = db.prepare(
            'INSERT INTO page_links_sources(source_key, source_hash, indexed_at) VALUES(?, ?, ?) ON CONFLICT(source_key) DO UPDATE SET source_hash=excluded.source_hash, indexed_at=excluded.indexed_at',
          );
          const insLink = db.prepare(
            'INSERT INTO page_links(source_key, source_kind, source_hash, target_key, target_kind, raw_target, alias, heading, link_kind, snippet, updated_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
          );
          db.exec('BEGIN IMMEDIATE');
          try {
            for (const key of staleKeys) {
              delLinks.run(key);
              delSource.run(key);
            }
            for (const src of updatedSources) {
              delLinks.run(src.key);
              upsertSource.run(src.key, src.hash, nowIso);
            }
            for (const row of toInsert) {
              insLink.run(
                row.source_key,
                row.source_kind,
                row.source_hash,
                row.target_key,
                row.target_kind,
                row.raw_target,
                row.alias,
                row.heading,
                row.link_kind,
                row.snippet,
                row.updated_at,
              );
            }
            db.exec('COMMIT');
          } catch (error) {
            try {
              db.exec('ROLLBACK');
            } catch {
              /* ignore */
            }
            throw error;
          }
        });
      }

      this.catalogCache = catalogMap;
      this.lastCatalogHash = catalogFingerprint;
      this.lastSyncAt = Date.now();
    };

    this.syncing = run().finally(() => {
      this.syncing = null;
    });
    await this.syncing;

    const totalLinks = Number(
      (this.deps.db.prepare('SELECT COUNT(*) AS n FROM page_links').get() as { n: number | bigint }).n,
    );
    return { sourcesIndexed, totalLinks, nodes: this.catalogCache.size };
  }

  private privateNameChecker(includePrivate: boolean): (text: string) => boolean {
    if (includePrivate) return () => false;
    const secretNames: string[] = [];
    for (const node of this.catalogCache.values()) {
      if (!node.private) continue;
      if (node.title.trim().length >= 4) secretNames.push(node.title.trim());
      if (node.slug && node.slug.length >= 4 && !/^[0-9a-f-]{24,}$/i.test(node.slug)) secretNames.push(node.slug);
      if (node.rawId && node.rawId.length >= 6 && !/^[0-9a-f-]{24,}$/i.test(node.rawId)) secretNames.push(node.rawId);
    }
    const unique = [...new Set(secretNames)];
    if (!unique.length) return raw => isCareerText(raw);
    const re = new RegExp(unique.map(escapeRegex).join('|'), 'iu');
    return raw => Boolean(raw) && (isCareerText(raw) || re.test(raw));
  }

  /**
   * Builds the full or local (1-hop / 2-hop) Obsidian-style Knowledge Graph.
   * When `includePrivate` is false (observer mode), strictly excludes all private/career nodes,
   * edges touching private nodes, and any unresolved target or snippet containing private text.
   */
  async graph(options: KnowledgeGraphQuery = {}): Promise<KnowledgeGraphPayload> {
    await this.sync(false);
    const includePrivate = options.includePrivate === true;
    const includeOrphans = options.includeOrphans !== false;
    const includeUnlinked = options.includeUnlinked !== false;
    const hasPrivateText = this.privateNameChecker(includePrivate);
    const wantedTypes = options.types?.length ? new Set<WikilinkNodeKind>(options.types) : null;
    const queryStr = (options.query ?? '').trim();
    const limit = Math.max(10, Math.min(1000, options.limit ?? 500));

    // 1. Visible catalog nodes
    const visibleNodes = new Map<string, CatalogNode>();
    for (const node of this.catalogCache.values()) {
      if (!includePrivate && node.private) continue;
      visibleNodes.set(node.key, node);
    }

    // 2. Read all links from SQLite `page_links`
    const rawLinks = this.deps.db.prepare('SELECT * FROM page_links').all() as unknown as PageLinkRow[];

    const unresolvedNodes = new Map<string, KnowledgeGraphNode>();
    const allEdges: KnowledgeGraphEdge[] = [];
    const edgeDedup = new Set<string>();
    const inDeg = new Map<string, number>();
    const outDeg = new Map<string, number>();
    const mentionCount = new Map<string, number>();

    let brokenLinkCount = 0;

    for (const row of rawLinks) {
      if (!includeUnlinked && row.link_kind === 'unlinked_mention') continue;
      const src = visibleNodes.get(row.source_key);
      if (!src) continue;
      if (!includePrivate && (hasPrivateText(row.raw_target) || hasPrivateText(row.snippet))) continue;

      let targetId = row.target_key;
      if (targetId) {
        if (!visibleNodes.has(targetId)) continue;
      } else {
        // Unresolved/broken wikilink -> ghost node
        const slug = slugifyWikilink(row.raw_target) || normalizeWikilinkKey(row.raw_target);
        if (!slug) continue;
        targetId = `unresolved:${slug}`;
        brokenLinkCount += 1;
        if (!unresolvedNodes.has(targetId)) {
          unresolvedNodes.set(targetId, {
            id: targetId,
            rawId: row.raw_target,
            title: row.raw_target,
            kind: 'unresolved',
            url: null,
            subtitle: 'Unresolved wikilink',
            project: null,
            tags: [],
            inDegree: 0,
            outDegree: 0,
            unlinkedMentionCount: 0,
            isOrphan: false,
          });
        }
      }

      if (src.key === targetId) continue;
      const edgeKey = `${row.link_kind}:${src.key}->${targetId}`;
      if (edgeDedup.has(edgeKey)) continue;
      edgeDedup.add(edgeKey);

      const weight =
        row.link_kind === 'wikilink'
          ? 1.5
          : row.link_kind === 'hierarchy'
            ? 1.4
            : row.link_kind === 'project_link' || row.link_kind === 'source_citation'
              ? 1.2
              : row.link_kind === 'url'
                ? 1.1
                : 0.6;

      allEdges.push({
        id: edgeKey,
        source: src.key,
        target: targetId,
        kind: row.link_kind,
        weight,
        alias: row.alias,
        heading: row.heading,
        snippet: row.snippet || null,
      });

      if (row.link_kind === 'unlinked_mention') {
        mentionCount.set(targetId, (mentionCount.get(targetId) ?? 0) + 1);
      } else {
        outDeg.set(src.key, (outDeg.get(src.key) ?? 0) + 1);
        inDeg.set(targetId, (inDeg.get(targetId) ?? 0) + 1);
      }
    }

    // Build full node records
    const fullNodeMap = new Map<string, KnowledgeGraphNode>();
    for (const n of visibleNodes.values()) {
      const iDeg = inDeg.get(n.key) ?? 0;
      const oDeg = outDeg.get(n.key) ?? 0;
      const mCnt = mentionCount.get(n.key) ?? 0;
      fullNodeMap.set(n.key, {
        id: n.key,
        rawId: n.rawId,
        title: n.title,
        kind: n.kind,
        url: n.url,
        subtitle: n.subtitle,
        project: n.project,
        tags: n.tags,
        inDegree: iDeg,
        outDegree: oDeg,
        unlinkedMentionCount: mCnt,
        isOrphan: iDeg === 0 && oDeg === 0,
        ...(includePrivate && n.private ? { private: true } : {}),
      });
    }
    for (const [key, ghost] of unresolvedNodes) {
      const iDeg = inDeg.get(key) ?? 0;
      fullNodeMap.set(key, {
        ...ghost,
        inDegree: iDeg,
        isOrphan: iDeg === 0,
      });
    }

    // 3. Optional local neighborhood BFS around `center` (1-hop or 2-hop)
    const centerKey = options.center?.trim() || null;
    const hops = centerKey ? Math.max(1, Math.min(2, options.hops ?? 1)) : null;
    const hopDistance = new Map<string, number>();

    let candidateIds: Set<string>;
    if (centerKey) {
      // Resolve flexible center key (`artifact:foo`, `wiki:foo`, or bare `foo`)
      let resolvedCenter = fullNodeMap.has(centerKey) ? centerKey : null;
      if (!resolvedCenter && centerKey.startsWith('wiki:')) {
        const alt = `artifact:${centerKey.slice(5)}`;
        if (fullNodeMap.has(alt)) resolvedCenter = alt;
      }
      if (!resolvedCenter) {
        const resolver = new TargetResolver([...visibleNodes.values()]);
        const hit = resolver.resolve(centerKey);
        if (hit && fullNodeMap.has(hit.key)) resolvedCenter = hit.key;
      }

      candidateIds = new Set<string>();
      if (resolvedCenter) {
        const adj = new Map<string, Set<string>>();
        for (const e of allEdges) {
          if (!adj.has(e.source)) adj.set(e.source, new Set());
          if (!adj.has(e.target)) adj.set(e.target, new Set());
          adj.get(e.source)!.add(e.target);
          adj.get(e.target)!.add(e.source);
        }
        const queue: [string, number][] = [[resolvedCenter, 0]];
        hopDistance.set(resolvedCenter, 0);
        candidateIds.add(resolvedCenter);
        while (queue.length > 0) {
          const [cur, dist] = queue.shift()!;
          if (dist >= (hops ?? 1)) continue;
          for (const next of adj.get(cur) ?? []) {
            if (hopDistance.has(next)) continue;
            hopDistance.set(next, dist + 1);
            candidateIds.add(next);
            queue.push([next, dist + 1]);
          }
        }
      }
    } else {
      candidateIds = new Set(fullNodeMap.keys());
    }

    // 4. Apply type filter, orphan toggle, search query, and limit
    let filteredNodes: KnowledgeGraphNode[] = [];
    for (const id of candidateIds) {
      const node = fullNodeMap.get(id);
      if (!node) continue;
      const isCenter = hopDistance.get(id) === 0;
      if (!isCenter && wantedTypes && !wantedTypes.has(node.kind)) continue;
      if (!isCenter && !includeOrphans && node.isOrphan) continue;
      if (!isCenter && queryStr && fuzzyScore(queryStr, node.title, [node.rawId, node.project ?? '', ...(node.tags ?? [])]) <= 0) {
        continue;
      }
      filteredNodes.push(hopDistance.has(id) ? { ...node, hop: hopDistance.get(id) } : node);
    }

    // Prioritize center, then highest degree, then title
    filteredNodes.sort((a, b) => {
      const ha = a.hop ?? 99;
      const hb = b.hop ?? 99;
      if (ha !== hb) return ha - hb;
      const degA = a.inDegree + a.outDegree;
      const degB = b.inDegree + b.outDegree;
      if (degB !== degA) return degB - degA;
      return a.title.localeCompare(b.title);
    });
    if (filteredNodes.length > limit) {
      filteredNodes = filteredNodes.slice(0, limit);
    }

    const keptIds = new Set(filteredNodes.map(n => n.id));
    const filteredEdges = allEdges.filter(e => keptIds.has(e.source) && keptIds.has(e.target));

    const byKind = emptyByKind();
    let orphanCount = 0;
    for (const n of filteredNodes) {
      byKind[n.kind] += 1;
      if (n.isOrphan) orphanCount += 1;
    }
    const unlinkedEdges = filteredEdges.filter(e => e.kind === 'unlinked_mention').length;

    const stats: KnowledgeGraphStats = {
      totalNodes: filteredNodes.length,
      totalEdges: filteredEdges.length,
      explicitEdges: filteredEdges.length - unlinkedEdges,
      unlinkedEdges,
      orphanCount,
      brokenLinkCount,
      byKind,
    };

    return {
      nodes: filteredNodes,
      edges: filteredEdges,
      stats,
      center: centerKey,
      hops,
      generatedAt: (this.deps.now ?? (() => new Date()))().toISOString(),
    };
  }

  /**
   * Returns full bidirectional links for a single node:
   * - `outgoing` (resolved explicit links)
   * - `brokenOutgoing` (unresolved `[[wikilinks]]`)
   * - `incoming` (explicit backlinks from pages, docs, wiki, notes, projects)
   * - `unlinkedMentions` (pages/docs/notes mentioning this node's title without `[[...]]`)
   * - `localGraph` (1-hop or 2-hop neighborhood)
   */
  async nodeBacklinks(
    nodeKey: string,
    options: { hops?: number; includePrivate?: boolean } = {},
  ): Promise<NodeBacklinksPayload> {
    await this.sync(false);
    const includePrivate = options.includePrivate === true;
    const hasPrivateText = this.privateNameChecker(includePrivate);
    const hops = Math.max(1, Math.min(2, options.hops ?? 1));
    const nowIso = (this.deps.now ?? (() => new Date()))().toISOString();

    let canonicalKey = nodeKey.trim();
    if (canonicalKey.startsWith('wiki:') && !this.catalogCache.has(canonicalKey)) {
      const alt = `artifact:${canonicalKey.slice(5)}`;
      if (this.catalogCache.has(alt)) canonicalKey = alt;
    }
    const targetNode = this.catalogCache.get(canonicalKey) ?? null;
    if (!targetNode || (!includePrivate && targetNode.private)) {
      const emptyGraph = await this.graph({ center: canonicalKey, hops, includePrivate });
      return {
        node: null,
        outgoing: [],
        brokenOutgoing: [],
        incoming: [],
        unlinkedMentions: [],
        localGraph: emptyGraph,
        generatedAt: nowIso,
      };
    }

    const toEntry = (row: PageLinkRow): WikilinkLinkEntry | null => {
      const src = this.catalogCache.get(row.source_key);
      if (!src || (!includePrivate && src.private)) return null;
      if (!includePrivate && (hasPrivateText(row.raw_target) || hasPrivateText(row.snippet))) return null;
      const tgt = row.target_key ? this.catalogCache.get(row.target_key) ?? null : null;
      if (row.target_key && (!tgt || (!includePrivate && tgt.private))) return null;
      return {
        sourceKey: src.key,
        sourceTitle: src.title,
        sourceKind: src.kind,
        sourceUrl: src.url,
        targetKey: tgt ? tgt.key : null,
        targetTitle: tgt ? tgt.title : row.raw_target,
        targetKind: tgt ? tgt.kind : 'unresolved',
        targetUrl: tgt ? tgt.url : null,
        rawTarget: row.raw_target,
        alias: row.alias,
        heading: row.heading,
        linkKind: row.link_kind,
        snippet: row.snippet,
        resolved: tgt !== null,
      };
    };

    const outRows = this.deps.db
      .prepare('SELECT * FROM page_links WHERE source_key = ?')
      .all(canonicalKey) as unknown as PageLinkRow[];
    const inRows = this.deps.db
      .prepare('SELECT * FROM page_links WHERE target_key = ?')
      .all(canonicalKey) as unknown as PageLinkRow[];

    const outgoing: WikilinkLinkEntry[] = [];
    const brokenOutgoing: WikilinkLinkEntry[] = [];
    for (const row of outRows) {
      if (row.link_kind === 'unlinked_mention') continue;
      const entry = toEntry(row);
      if (!entry) continue;
      if (entry.resolved) outgoing.push(entry);
      else brokenOutgoing.push(entry);
    }

    const incoming: WikilinkLinkEntry[] = [];
    const unlinkedMentions: WikilinkLinkEntry[] = [];
    for (const row of inRows) {
      const entry = toEntry(row);
      if (!entry) continue;
      if (row.link_kind === 'unlinked_mention') unlinkedMentions.push(entry);
      else incoming.push(entry);
    }

    const localGraph = await this.graph({ center: canonicalKey, hops, includePrivate, includeUnlinked: true });
    const graphNode = localGraph.nodes.find(n => n.id === canonicalKey) ?? {
      id: targetNode.key,
      rawId: targetNode.rawId,
      title: targetNode.title,
      kind: targetNode.kind,
      url: targetNode.url,
      subtitle: targetNode.subtitle,
      project: targetNode.project,
      tags: targetNode.tags,
      inDegree: incoming.length,
      outDegree: outgoing.length,
      unlinkedMentionCount: unlinkedMentions.length,
      isOrphan: incoming.length === 0 && outgoing.length === 0,
    };

    return {
      node: graphNode,
      outgoing,
      brokenOutgoing,
      incoming,
      unlinkedMentions,
      localGraph,
      generatedAt: nowIso,
    };
  }

  /**
   * Fast fuzzy suggestion list for `[[` editor autocomplete across pages, docs, wiki, sources, projects & tickets.
   */
  async suggest(
    query: string,
    options: { excludeKey?: string | null; limit?: number; includePrivate?: boolean } = {},
  ): Promise<WikilinkSuggestion[]> {
    await this.sync(false);
    const includePrivate = options.includePrivate === true;
    const limit = Math.max(1, Math.min(30, options.limit ?? 12));
    const q = query.trim();

    const scored: WikilinkSuggestion[] = [];
    for (const node of this.catalogCache.values()) {
      if (!includePrivate && node.private) continue;
      if (options.excludeKey && node.key === options.excludeKey) continue;
      const score = q
        ? fuzzyScore(q, node.title, [
            node.rawId,
            node.slug,
            node.ticketNumber ? `#${node.ticketNumber}` : '',
            node.project ?? '',
            ...node.tags,
          ])
        : 50 - KIND_PRIORITY[node.kind] * 3;
      if (score <= 0) continue;
      scored.push({
        key: node.key,
        rawId: node.rawId,
        title: node.title,
        kind: node.kind,
        url: node.url,
        subtitle: [node.kind === 'wiki' ? 'Wiki' : null, node.subtitle, ...node.tags.slice(0, 2)]
          .filter(Boolean)
          .join(' · '),
        insertText: formatWikilinkInsert({
          kind: node.kind,
          rawId: node.rawId,
          title: node.title,
          ticketNumber: node.ticketNumber,
        }),
        score,
      });
    }

    scored.sort((a, b) => b.score - a.score || KIND_PRIORITY[a.kind] - KIND_PRIORITY[b.kind] || a.title.localeCompare(b.title));
    return scored.slice(0, limit);
  }
}

export function parseNodeKindsParam(raw: string | undefined): WikilinkNodeKind[] | null {
  if (!raw) return null;
  const valid = new Set<string>(WIKILINK_NODE_KINDS);
  const parsed = raw
    .split(',')
    .map(s => s.trim().toLowerCase())
    .filter((s): s is WikilinkNodeKind => valid.has(s));
  return parsed.length ? parsed : null;
}
