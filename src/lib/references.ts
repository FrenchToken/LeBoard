import { createContext } from 'react';
import type { Ticket } from '../../shared/contracts';
import type { CatalogueEntry } from '../../shared/catalogue';
import { formatWikilinkInsert, fuzzyScore, normalizeWikilinkKey, slugifyWikilink, type WikilinkSuggestion } from '../../shared/wikilinks';

/*
 * #358 + Pillar 4: a ticket, Board page, or Obsidian `[[wikilink]]` named in Markdown shows its title.
 * `#350`, `owner/repo#350` and a GitHub issue address resolve against the tickets the workspace snapshot already holds;
 * `/artifacts/<id>`, `/bibliotheque/<id>`, and `[[target|alias]]` resolve against the catalogue, wiki & tickets the client
 * already reads. Nothing calls GitHub.
 */

export interface TicketReference { kind: 'ticket'; number: number; title: string; href: string; closed: boolean }
export interface PageReference { kind: 'page'; title: string; href: string }
export interface WikilinkReference {
  kind: 'page' | 'document' | 'wiki' | 'source' | 'project' | 'ticket' | 'note';
  key: string;
  rawId: string;
  title: string;
  href: string;
  closed?: boolean;
}
export type Reference = TicketReference | PageReference;

/** The repository a bare `#n` belongs to: the item page's own ticket. Elsewhere a number must be unique. */
export const ReferenceRepository = createContext<string | null>(null);

let tickets: Ticket[] = [];
let pages = new Map<string, PageReference>();
let catalogEntries: CatalogueEntry[] = [];
let wikiById = new Map<string, WikilinkReference>();
let wikiBySlug = new Map<string, WikilinkReference>();
let wikiByTitle = new Map<string, WikilinkReference>();
let ticketKey = '';
let pageKey = '';
let version = 0;
const listeners = new Set<() => void>();
const changed = () => { version += 1; listeners.forEach(listener => listener()); };

/** Written by the workspace provider from each snapshot. */
export function setReferenceTickets(next: readonly Ticket[]) {
  const key = next.map(ticket => `${ticket.id}\u0001${ticket.number}\u0001${ticket.repository}\u0001${ticket.title}\u0001${ticket.issueState ?? ''}`).join('\u0002');
  if (key === ticketKey) return;
  ticketKey = key;
  tickets = [...next];
  changed();
}

/** Written by the catalogue store from each read: public pages and documents only. */
export function setReferencePages(entries: readonly CatalogueEntry[]) {
  const next = new Map<string, PageReference>();
  const nextById = new Map<string, WikilinkReference>();
  const nextBySlug = new Map<string, WikilinkReference>();
  const nextByTitle = new Map<string, WikilinkReference>();
  const publicEntries: CatalogueEntry[] = [];
  for (const entry of entries) {
    if (entry.private || entry.space === 'private') continue;
    publicEntries.push(entry);
    const match = /^\/(artifacts|bibliotheque)\/([^/?#]+)/.exec(entry.url);
    if (!match) continue;
    let id = match[2];
    try { id = decodeURIComponent(id); } catch { /* Keep it as written. */ }
    const href = entry.url;
    const rawId = entry.id || id;
    const entryKey = entry.key || `${match[1] === 'artifacts' ? 'page' : 'artifact'}:${rawId}`;
    next.set(`/${match[1]}/${id}`, { kind: 'page', title: entry.title, href: `/${match[1]}/${match[2]}` });
    const ref: WikilinkReference = {
      kind: entry.store === 'page' || match[1] === 'artifacts' ? 'page' : 'document',
      key: entryKey,
      rawId,
      title: entry.title,
      href,
    };
    const idLow = rawId.toLowerCase();
    const keyLow = entryKey.toLowerCase();
    if (!nextById.has(keyLow)) nextById.set(keyLow, ref);
    if (!nextById.has(idLow)) nextById.set(idLow, ref);
    const idSlug = slugifyWikilink(rawId);
    if (idSlug && !nextBySlug.has(idSlug)) nextBySlug.set(idSlug, ref);
    const titleNorm = normalizeWikilinkKey(entry.title ?? '');
    if (titleNorm && !nextByTitle.has(titleNorm)) nextByTitle.set(titleNorm, ref);
    const titleSlug = slugifyWikilink(entry.title ?? '');
    if (titleSlug && !nextBySlug.has(titleSlug)) nextBySlug.set(titleSlug, ref);
  }
  const key = [...next].map(([path, page]) => `${path}\u0001${page.title}`).join('\u0002');
  if (key === pageKey) return;
  pageKey = key;
  pages = next;
  catalogEntries = publicEntries;
  wikiById = nextById;
  wikiBySlug = nextBySlug;
  wikiByTitle = nextByTitle;
  changed();
}

export const subscribeReferences = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
export const referencesVersion = () => version;

/** A cheap test before any work: could this text hold a reference or `[[wikilink]]` at all? */
export const mayHoldReference = (text: string) => /\[\[|#\d|github\.com\/[\w.-]+\/[\w.-]+\/issues\/\d|\/(?:artifacts|bibliotheque)\/[\w%-]/.test(text);
export const mayHoldPagePath = (text: string) => /\[\[|\/(?:artifacts|bibliotheque)\/[\w%-]/.test(text);

const itemPath = (id: string) => `/work/item/${encodeURIComponent(id)}`;

function ticketReference(ticket: Ticket): TicketReference {
  return { kind: 'ticket', number: ticket.number!, title: ticket.title, href: itemPath(ticket.id), closed: ticket.issueState === 'closed' };
}

/**
 * `#n` in `repository` (or anywhere when no repository is given and the number is unique), or `owner/repo#n`. Several
 * board cards of one issue (one per project) are the same ticket.
 */
export function resolveTicket(number: number, repository: string | null): TicketReference | null {
  if (!Number.isSafeInteger(number) || number <= 0) return null;
  const repo = repository?.toLowerCase() ?? null;
  const found = new Map<string, Ticket>();
  for (const ticket of tickets) {
    if (ticket.number !== number || ticket.source !== 'github' || !ticket.repository) continue;
    if (repo && ticket.repository.toLowerCase() !== repo) continue;
    found.set(ticket.repository.toLowerCase(), found.get(ticket.repository.toLowerCase()) ?? ticket);
  }
  return found.size === 1 ? ticketReference([...found.values()][0]) : null;
}

/** A GitHub issue address of a known ticket. */
export function resolveIssueUrl(url: string): TicketReference | null {
  const match = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/issues\/(\d+)\/?$/.exec(url);
  return match ? resolveTicket(Number(match[2]), match[1]) : null;
}

/** `/artifacts/<id>` or `/bibliotheque/<id>` of a page the catalogue lists. */
export function resolvePage(path: string): PageReference | null {
  const match = /^\/(artifacts|bibliotheque)\/([^/?#\s]+)\/?$/.exec(path.trim());
  if (!match) return null;
  let id = match[2];
  try { id = decodeURIComponent(id); } catch { /* Keep it as written. */ }
  return pages.get(`/${match[1]}/${id}`) ?? null;
}

/**
 * Resolves an Obsidian `[[target]]` against loaded public catalogue entries, sources, projects, notes & tickets.
 * Returns null if the target does not exist yet (so the UI renders broken/create-new styling).
 */
export function resolveWikilink(rawTarget: string, repository: string | null = null): WikilinkReference | null {
  const trimmed = rawTarget.trim();
  if (!trimmed) return null;

  // 1. Explicit ticket `#123` or `owner/repo#123`
  const ticketMatch = /^(?:([A-Za-z0-9][\w.-]*\/[\w.-]+))?#(\d{1,7})$/.exec(trimmed);
  if (ticketMatch) {
    const t = resolveTicket(Number(ticketMatch[2]), ticketMatch[1] ?? repository);
    if (!t) return null;
    return { kind: 'ticket', key: `ticket:${t.number}`, rawId: `#${t.number}`, title: `#${t.number} ${t.title}`, href: t.href, closed: t.closed };
  }

  // 2. Explicit prefixes (`source:`, `project:`, `note:`, `page:`, `artifact:`, `doc:`, `wiki:`, `ticket:`)
  const prefixed = /^(page|artifact|doc|document|wiki|source|project|note|ticket):(.+)$/i.exec(trimmed);
  if (prefixed) {
    const kind = prefixed[1].toLowerCase();
    const rest = prefixed[2].trim();
    if (!rest) return null;
    if (kind === 'source') {
      return { kind: 'source', key: `source:${rest}`, rawId: rest, title: rest, href: `/sources/${encodeURIComponent(rest)}` };
    }
    if (kind === 'project') {
      return { kind: 'project', key: `project:${rest}`, rawId: rest, title: rest, href: `/projects/${encodeURIComponent(rest)}` };
    }
    if (kind === 'note') {
      return { kind: 'note', key: `note:${rest}`, rawId: rest, title: rest, href: `/notes/${encodeURIComponent(rest)}` };
    }
    if (kind === 'ticket') {
      const num = /^#?(\d+)$/.exec(rest);
      if (num) {
        const t = resolveTicket(Number(num[1]), repository);
        if (t) return { kind: 'ticket', key: `ticket:${t.number}`, rawId: `#${t.number}`, title: `#${t.number} ${t.title}`, href: t.href, closed: t.closed };
      }
      const byId = tickets.find(t => t.id === rest);
      if (byId) return { kind: 'ticket', key: `ticket:${byId.id}`, rawId: byId.id, title: byId.title, href: itemPath(byId.id), closed: byId.issueState === 'closed' };
      return null;
    }
    const storeKey = kind === 'page' ? `page:${rest.toLowerCase()}` : `artifact:${rest.toLowerCase()}`;
    return wikiById.get(storeKey) ?? wikiById.get(rest.toLowerCase()) ?? wikiBySlug.get(slugifyWikilink(rest)) ?? wikiByTitle.get(normalizeWikilinkKey(rest)) ?? null;
  }

  // 3. Direct id, slug, or title match in catalogue
  const low = trimmed.toLowerCase().replace(/\.md$/i, '');
  const norm = normalizeWikilinkKey(trimmed.replace(/\.md$/i, ''));
  const slug = slugifyWikilink(trimmed.replace(/\.md$/i, ''));
  return wikiById.get(low) ?? wikiByTitle.get(norm) ?? (slug ? wikiBySlug.get(slug) ?? wikiById.get(slug) : null) ?? null;
}

/** Fast zero-latency local fuzzy suggestions from loaded catalogue entries & tickets for `[[` autocomplete. */
export function localWikilinkSuggestions(query: string, excludeKey?: string | null, limit = 10): WikilinkSuggestion[] {
  const q = query.trim();
  const out: WikilinkSuggestion[] = [];
  for (const entry of catalogEntries) {
    if (entry.store === 'course' || entry.archivedAt || entry.replacedBy) continue;
    if (excludeKey && entry.key === excludeKey) continue;
    const score = q ? fuzzyScore(q, entry.title, [entry.id, entry.project ?? '', entry.folderPath ?? '']) : 45;
    if (score <= 0) continue;
    const kind = entry.store === 'page' ? 'page' : 'document';
    out.push({
      key: entry.key,
      rawId: entry.id,
      title: entry.title,
      kind,
      url: entry.url,
      subtitle: [entry.folderPath, entry.project && entry.project !== 'none' ? entry.project : null].filter(Boolean).join(' · '),
      insertText: formatWikilinkInsert({ kind, rawId: entry.id, title: entry.title }),
      score,
    });
  }
  const seenTicket = new Set<string>();
  for (const ticket of tickets) {
    if (ticket.private) continue;
    const k = ticket.number && ticket.repository ? `${ticket.repository}#${ticket.number}` : ticket.id;
    if (seenTicket.has(k)) continue;
    seenTicket.add(k);
    const label = ticket.number ? `#${ticket.number} ${ticket.title}` : ticket.title;
    const score = q ? fuzzyScore(q, label, [ticket.repository ?? '', ticket.number ? `#${ticket.number}` : '']) : 20;
    if (score <= 0) continue;
    out.push({
      key: `ticket:${ticket.id}`,
      rawId: ticket.number ? `#${ticket.number}` : ticket.id,
      title: label,
      kind: 'ticket',
      url: itemPath(ticket.id),
      subtitle: [ticket.repository, ticket.status].filter(Boolean).join(' · '),
      insertText: formatWikilinkInsert({ kind: 'ticket', rawId: ticket.id, title: ticket.title, ticketNumber: ticket.number }),
      score: score * 0.9,
    });
  }
  out.sort((a, b) => b.score - a.score || a.title.localeCompare(b.title));
  return out.slice(0, limit);
}

/** A long title is cut at a word, about 60 characters, with an ellipsis; the whole title stays in the tooltip. */
export function shortTitle(title: string, max = 60): string {
  const clean = title.replace(/\s+/g, ' ').trim();
  if (clean.length <= max) return clean;
  const cut = clean.slice(0, max);
  const space = cut.lastIndexOf(' ');
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).replace(/[\s,;:.·—–-]+$/, '')}…`;
}
