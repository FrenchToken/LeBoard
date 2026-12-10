import { createHash } from 'node:crypto';
import { lstatSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { extname, join, posix, sep } from 'node:path';
import type { DocumentBlock, NativeDocument } from '../shared/native-documents';
import type { ArtifactStore } from './artifacts';
import { documentPath } from './native-documents';
import type { NativeDocumentTool } from './native-document-tool';

/*
 * #465: the wiki is a git folder of Markdown entries (his decision of 18 Nov 2026), `<learningRoot>/knowledge/wiki/` by
 * default, or `personal.wikiRoot`. The folder is the source; the Board reads it and never writes it. Each entry becomes a
 * native Board document under the same id, so the Library tree, the reader, comments, reading marks and concept state
 * (all keyed by document id and revision) work on it with no new store. The revision is the content: an edited file is a
 * new revision of the same document, and an unchanged file is not re-registered.
 *
 * Files: `index.md` and `log.md` are not entries; `index.md` gives the order. An entry is any other `*.md` with a front
 * matter (id, title, topics, sources, lang, summary). Figures and images are read from inside the folder only, never
 * through a link out of it.
 */

const MAX_ENTRY = 1024 * 1024, MAX_ASSET = 4 * 1024 * 1024, MAX_ASSETS = 40, MAX_BLOCKS = 400;
const IMAGES = ['.svg', '.png', '.jpg', '.jpeg', '.webp', '.gif'];
const ENTRY_ID = /^[a-z0-9][a-z0-9._-]{0,99}$/i;
const NOT_ENTRIES = new Set(['index.md', 'log.md', 'readme.md']);

export interface WikiEntry {
  id: string; file: string; title: string; topics: string[]; sources: string[]; summary: string; lang: string; lead?: string;
  document: NativeDocument; assets: { path: string; bytes: Buffer }[]; hash: string; warnings: string[];
}
export interface WikiEntryStatus {
  id: string; file: string; title: string; order: number; revision: string | null; hash: string; syncedAt: string | null;
  warnings: string[]; problem: string | null;
}
export interface WikiSnapshot { present: boolean; entries: WikiEntryStatus[]; problems: { file: string; problem: string }[]; checkedAt: string }

/* ───────────── Front matter: the small YAML subset the keeper writes ───────────── */

type Value = string | string[] | Record<string, string>[];
const unquote = (raw: string) => { const t = raw.trim(); return /^(["']).*\1$/.test(t) && t.length > 1 ? t.slice(1, -1) : t; };

export function parseFrontMatter(text: string): { data: Record<string, Value>; body: string } {
  const match = text.replace(/^﻿/, '').match(/^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/);
  if (!match) return { data: {}, body: text };
  const lines = match[1].split(/\r?\n/), data: Record<string, Value> = {};
  for (let i = 0; i < lines.length; i++) {
    const head = lines[i].match(/^([A-Za-z_][\w-]*):\s*(.*)$/);
    if (!head) continue;
    const [, key, rest] = head, inline = rest.trim();
    if (inline.startsWith('[') && inline.endsWith(']')) { data[key] = inline.slice(1, -1).split(',').map(unquote).filter(Boolean); continue; }
    if (inline) { data[key] = unquote(inline); continue; }
    const items: (string | Record<string, string>)[] = [];
    while (i + 1 < lines.length && /^\s+(?:-\s|\S)/.test(lines[i + 1])) {
      const line = lines[++i], item = line.match(/^\s*-\s+(.*)$/);
      if (item) {
        const pair = item[1].match(/^([A-Za-z_][\w-]*):\s*(.*)$/);
        items.push(pair ? { [pair[1]]: unquote(pair[2]) } : unquote(item[1]));
      } else {
        const pair = line.match(/^\s+([A-Za-z_][\w-]*):\s*(.*)$/), last = items[items.length - 1];
        if (pair && last && typeof last === 'object') last[pair[1]] = unquote(pair[2]);
      }
    }
    data[key] = items.every(item => typeof item === 'string') ? items as string[] : items.map(item => typeof item === 'string' ? { value: item } : item);
  }
  return { data, body: text.slice(match[0].length) };
}

const asText = (value: Value | undefined) => typeof value === 'string' ? value.trim() : '';
const asList = (value: Value | undefined): string[] => Array.isArray(value)
  ? value.map(item => typeof item === 'string' ? item : item.title ?? item.url ?? item.id ?? item.value ?? Object.values(item).join(' ')).map(item => item.trim()).filter(Boolean) : asText(value) ? [asText(value)] : [];

/* ───────────── Markdown body → native document blocks ───────────── */

const slugOf = (text: string) => text.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 56);
const MEDIA = /^\s*(!?)\[([^\]]*)\]\(([^)\s]+)\)\s*$/;

function dimensionsOf(bytes: Buffer, path: string): { width: number; height: number } {
  const type = extname(path).toLowerCase();
  try {
    if (type === '.png' && bytes.length > 24 && bytes.toString('latin1', 1, 4) === 'PNG') return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
    if (type === '.gif' && bytes.length > 10) return { width: bytes.readUInt16LE(6), height: bytes.readUInt16LE(8) };
    if (type === '.svg') {
      const head = bytes.toString('utf8', 0, 2000), box = head.match(/viewBox\s*=\s*["']\s*[-\d.]+[\s,]+[-\d.]+[\s,]+([\d.]+)[\s,]+([\d.]+)/);
      const width = Number(head.match(/<svg[^>]*\swidth\s*=\s*["']([\d.]+)(?:px)?["']/)?.[1]), height = Number(head.match(/<svg[^>]*\sheight\s*=\s*["']([\d.]+)(?:px)?["']/)?.[1]);
      if (width > 0 && height > 0) return { width: Math.round(width), height: Math.round(height) };
      if (box && Number(box[1]) > 0 && Number(box[2]) > 0) return { width: Math.round(Number(box[1])), height: Math.round(Number(box[2])) };
    }
  } catch { /* The default below stands. */ }
  return { width: 1200, height: 800 };
}

/** A line of prose that the document schema accepts: no inline image, no raw HTML the reader refuses, no heading marker. */
function cleanProse(line: string): string {
  let out = line.replace(/!\[([^\]]*)\]\([^)]*\)/g, (_all, alt: string) => alt);
  out = out.replace(/<(\/?(?:script|style|iframe|html|body|h[1-6]|img)\b)/gi, '&lt;$1');
  const deep = out.match(/^\s{0,3}#{1,6}\s+(.*)$/);
  return deep ? `**${deep[1].replace(/\s*#+\s*$/, '')}**` : out;
}

class Reader {
  constructor(private readonly root: string) {}
  warnings: string[] = [];
  assets = new Map<string, Buffer>();

  /** A file inside the wiki folder, never through a link out of it. Null when it is not usable. */
  file(path: string, max: number): Buffer | null {
    try {
      const full = join(this.root, ...path.split('/'));
      const stat = lstatSync(full);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > max) return null;
      const real = realpathSync(full), base = realpathSync(this.root);
      return real.startsWith(base + sep) ? readFileSync(real) : null;
    } catch { return null; }
  }

  /** A relative link in the entry's folder, as a bundle path, or null. */
  local(entryDir: string, href: string): string | null {
    if (/^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith('/') || href.startsWith('#')) return null;
    let decoded: string;
    try { decoded = decodeURIComponent(href.split(/[?#]/)[0]); } catch { return null; }
    const joined = posix.normalize(posix.join(entryDir, decoded));
    return documentPath.safeParse(joined).success ? joined : null;
  }

  media(entryDir: string, bang: string, label: string, href: string, id: string): DocumentBlock | { text: string } {
    const path = this.local(entryDir, href), type = path ? extname(path).toLowerCase() : '';
    if (!path || (type !== '.html' && !IMAGES.includes(type))) return { text: bang ? label : `[${label}](${href})` };
    if (this.assets.size >= MAX_ASSETS) { this.warnings.push(`Too many figures: ${path} left out.`); return { text: label || path }; }
    const bytes = this.assets.get(path) ?? this.file(path, MAX_ASSET);
    if (!bytes) { this.warnings.push(`File not found or unreadable: ${path}`); return { text: label ? `${label} (${path} is not available)` : `${path} is not available` }; }
    if (type === '.html') {
      const text = bytes.toString('utf8');
      if (/<(?:script|link|img|iframe)\b[^>]*\s(?:src|href)\s*=\s*["']?(?:https?:)?\/\//i.test(text)) { this.warnings.push(`${path} loads something remote and was not shown.`); return { text: label || path }; }
      this.assets.set(path, bytes);
      return { type: 'interactive', id, entry: path, title: label || path, minHeight: 240, maxHeight: 900, fallback: { text: label || path } };
    }
    if (type === '.svg' && /<script\b|\son[a-z]+\s*=/i.test(bytes.toString('utf8'))) { this.warnings.push(`${path} holds a script and was not shown as an image.`); return { text: label || path }; }
    this.assets.set(path, bytes);
    return { type: 'image', id, src: path, ...dimensionsOf(bytes, path), alt: label, ...(label ? {} : { decorative: true }) } as DocumentBlock;
  }
}

function blocksOf(body: string, entryDir: string, reader: Reader, title: string): DocumentBlock[] {
  const blocks: DocumentBlock[] = [], used = new Set<string>();
  const unique = (wanted: string) => {
    let id = (wanted || 'part').slice(0, 56), n = 2;
    while (used.has(id)) id = `${(wanted || 'part').slice(0, 52)}-${n++}`;
    used.add(id); return id;
  };
  let section = 'intro', pending: string[] = [], fence: string | null = null, first = true;
  const flush = () => {
    const markdown = pending.join('\n').replace(/^\s*\n+/, '').replace(/\s+$/, '');
    pending = [];
    if (markdown) blocks.push({ type: 'text', id: unique(`${section}-text`), markdown });
  };
  for (const line of body.replace(/\r\n/g, '\n').split('\n')) {
    const marker = line.match(/^\s{0,3}(`{3,}|~{3,})/);
    if (marker) { if (!fence) fence = marker[1]; else if (marker[1][0] === fence[0] && marker[1].length >= fence.length) fence = null; pending.push(line); continue; }
    if (fence) { pending.push(line); continue; }
    const heading = line.match(/^(#{1,3})\s+(.+?)\s*#*\s*$/);
    if (heading) {
      const text = heading[2].trim();
      if (heading[1] === '#' && first && (text === title || !blocks.length)) { first = false; continue; }
      first = false; flush();
      const id = unique(slugOf(text) || 'section');
      section = id;
      blocks.push({ type: 'heading', id, level: heading[1] === '###' ? 3 : 2, text: text.slice(0, 500) });
      continue;
    }
    if (line.trim()) first = false;
    const media = line.match(MEDIA);
    if (media && reader.local(entryDir, media[3]) && /\.(?:html|svg|png|jpe?g|webp|gif)$/i.test(media[3].split(/[?#]/)[0])) {
      const made = reader.media(entryDir, media[1], media[2].trim(), media[3], unique(`${section}-${/\.html/i.test(media[3]) ? 'figure' : 'image'}`));
      if ('type' in made) { flush(); blocks.push(made); } else pending.push(made.text);
      continue;
    }
    pending.push(cleanProse(line));
  }
  flush();
  return blocks;
}

/** One file as an entry, or the reason it is not one. */
export function readEntry(root: string, file: string, text: string): WikiEntry | { problem: string } {
  const { data, body } = parseFrontMatter(text);
  const stem = file.replace(/\.md$/i, '');
  const id = asText(data.id) || stem;
  if (!ENTRY_ID.test(id)) return { problem: `The id "${id.slice(0, 40)}" is not a valid entry id (letters, digits, dot, dash, underscore).` };
  const h1 = body.match(/^\s*#\s+(.+?)\s*$/m)?.[1]?.trim();
  const title = (asText(data.title) || h1 || id).slice(0, 180);
  const reader = new Reader(root);
  const blocks = blocksOf(body, posix.dirname(file) === '.' ? '' : posix.dirname(file), reader, title);
  const sources = asList(data.sources);
  if (sources.length) blocks.push({ type: 'heading', id: 'sources', level: 2, text: 'Sources' }, { type: 'text', id: 'sources-text', markdown: sources.map(item => `- ${cleanProse(item)}`).join('\n') });
  if (!blocks.length) return { problem: 'The entry has no content.' };
  if (blocks.length > MAX_BLOCKS) return { problem: `The entry has ${blocks.length} blocks; the limit is ${MAX_BLOCKS}.` };
  const lang = /^[a-zA-Z]{2,8}(?:-[a-zA-Z0-9]{1,8})*$/.test(asText(data.lang)) ? asText(data.lang) : 'en';
  const lead = asText(data.lead).slice(0, 8000) || undefined;
  const document = { schema: 'master-board.document/1', lang, ...(lead ? { lead } : {}), blocks } as NativeDocument;
  const assets = [...reader.assets].sort(([a], [b]) => a.localeCompare(b)).map(([path, bytes]) => ({ path, bytes }));
  const hash = createHash('sha256').update(text).update('\0').update(JSON.stringify(document)).update('\0')
    .update(assets.map(asset => `${asset.path}:${createHash('sha256').update(asset.bytes).digest('hex')}`).join('\n')).digest('hex');
  return { id, file, title, topics: asList(data.topics), sources, summary: asText(data.summary).slice(0, 3000), lang, ...(lead ? { lead } : {}), document, assets, hash, warnings: reader.warnings };
}

/** Entry ids or file names in the order `index.md` lists them; what it does not list follows, by name. */
export function indexOrder(indexText: string | null, known: { id: string; file: string }[]): string[] {
  const byKey = new Map<string, string>();
  for (const item of known) { byKey.set(item.id.toLowerCase(), item.id); byKey.set(item.file.replace(/\.md$/i, '').toLowerCase(), item.id); byKey.set(item.file.toLowerCase(), item.id); }
  const order: string[] = [];
  for (const line of (indexText ?? '').split(/\r?\n/)) {
    for (const match of line.matchAll(/\]\(([^)\s]+?)\)|\[\[([^\]|]+)(?:\|[^\]]*)?\]\]|`([^`]+)`/g)) {
      const raw = (match[1] ?? match[2] ?? match[3] ?? '').split('#')[0].trim().toLowerCase().replace(/^\.\//, '');
      const id = byKey.get(raw) ?? byKey.get(raw.replace(/\.md$/, ''));
      if (id && !order.includes(id)) order.push(id);
    }
  }
  return [...order, ...known.map(item => item.id).filter(id => !order.includes(id)).sort()];
}

/* ───────────── The folder, and its copy in the document registry ───────────── */

export interface WikiFolderOptions {
  root: () => string;
  store: ArtifactStore;
  tool: NativeDocumentTool;
  /** The Board config project a published entry files under; `none` when it is not configured. */
  project: () => string;
  /** Library topics are facts about the entry, set the way board_document sets them. */
  topics: (id: string, topics: string[]) => void;
  now?: () => Date;
}

export class WikiFolder {
  private last: WikiSnapshot | null = null;
  constructor(private readonly options: WikiFolderOptions) {
    options.store.db.exec('CREATE TABLE IF NOT EXISTS wiki_entries(id TEXT PRIMARY KEY,file TEXT NOT NULL,hash TEXT NOT NULL,revision TEXT,synced_at TEXT,warnings TEXT NOT NULL DEFAULT \'[]\',problem TEXT)');
  }

  get folder(): string { return this.options.root(); }

  private text(path: string, max = MAX_ENTRY): string | null {
    try {
      const stat = lstatSync(path);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > max) return null;
      const real = realpathSync(path), base = realpathSync(this.folder);
      return real.startsWith(base + sep) ? readFileSync(real, 'utf8') : null;
    } catch { return null; }
  }

  /** Reads the folder and registers every entry whose content changed. Never throws: a bad entry is reported, the rest go on. */
  sync(): WikiSnapshot {
    const db = this.options.store.db, now = (this.options.now ?? (() => new Date()))().toISOString();
    const problems: { file: string; problem: string }[] = [];
    let names: string[];
    try { names = readdirSync(this.folder).filter(name => /\.md$/i.test(name) && !NOT_ENTRIES.has(name.toLowerCase())).sort(); }
    catch { return this.last = { present: false, entries: [], problems, checkedAt: now }; }
    const entries = new Map<string, WikiEntry>();
    for (const file of names) {
      const text = this.text(join(this.folder, file));
      if (text === null) { problems.push({ file, problem: 'The file is not readable, or it is too large or a link.' }); continue; }
      const entry = readEntry(this.folder, file, text);
      if ('problem' in entry) { problems.push({ file, problem: entry.problem }); continue; }
      if (entries.has(entry.id)) { problems.push({ file, problem: `The id "${entry.id}" is already used by ${entries.get(entry.id)!.file}.` }); continue; }
      entries.set(entry.id, entry);
    }
    const order = indexOrder(this.text(join(this.folder, 'index.md')), [...entries.values()]);
    const statuses = new Map<string, WikiEntryStatus>();
    // First import: the first entry of the index is registered last, so it is the newest and the Library lists it first.
    for (const id of [...order].reverse()) {
      const entry = entries.get(id)!, row = db.prepare('SELECT hash,revision FROM wiki_entries WHERE id=?').get(id) as { hash: string; revision: string | null } | undefined;
      const exists = db.prepare('SELECT 1 FROM artifacts WHERE id=?').get(id) !== undefined;
      let problem: string | null = null, revision = row?.revision ?? null, syncedAt: string | null = null;
      if (exists && !row) {
        // A document that is not a wiki entry is never taken over by a file with the same id.
        problem = 'id already used by an existing document';
      } else if (!row || row.hash !== entry.hash || !exists) {
        try {
          const before = exists ? this.options.store.revision(id).revision : null;
          const receipt = this.options.tool.handle({
            action: 'publish', id, title: entry.title, project: this.options.project(), purpose: 'consolidate', origin: 'work',
            summary: entry.summary, document: entry.document, assets: entry.assets.map(asset => ({ path: asset.path, base64: asset.bytes.toString('base64') })),
            ...(before ? { expectedRevision: before } : {}),
          }, { provider: 'cli', sessionId: null }) as { revision: string };
          revision = receipt.revision; syncedAt = now;
          this.options.topics(id, entry.topics);
          db.prepare('INSERT INTO wiki_entries(id,file,hash,revision,synced_at,warnings,problem) VALUES(?,?,?,?,?,?,NULL) ON CONFLICT(id) DO UPDATE SET file=excluded.file,hash=excluded.hash,revision=excluded.revision,synced_at=excluded.synced_at,warnings=excluded.warnings,problem=NULL')
            .run(id, entry.file, entry.hash, revision, now, JSON.stringify(entry.warnings));
        } catch (error) {
          problem = error instanceof Error ? error.message.slice(0, 300) : 'The entry could not be registered.';
          db.prepare('INSERT INTO wiki_entries(id,file,hash,revision,synced_at,warnings,problem) VALUES(?,?,?,NULL,NULL,?,?) ON CONFLICT(id) DO UPDATE SET problem=excluded.problem,warnings=excluded.warnings')
            .run(id, entry.file, '', JSON.stringify(entry.warnings), problem);
        }
      } else {
        syncedAt = (db.prepare('SELECT synced_at FROM wiki_entries WHERE id=?').get(id) as { synced_at: string | null }).synced_at;
        // Topics and file name can change without a new revision: keep the facts current.
        db.prepare('UPDATE wiki_entries SET file=? WHERE id=?').run(entry.file, id);
        this.options.topics(id, entry.topics);
      }
      statuses.set(id, { id, file: entry.file, title: entry.title, order: order.indexOf(id), revision, hash: entry.hash, syncedAt, warnings: entry.warnings, problem });
    }
    for (const status of statuses.values()) if (status.problem) problems.push({ file: status.file, problem: status.problem });
    return this.last = { present: true, entries: [...statuses.values()].sort((a, b) => a.order - b.order), problems, checkedAt: now };
  }

  snapshot(): WikiSnapshot { return this.last ?? this.sync(); }
}
