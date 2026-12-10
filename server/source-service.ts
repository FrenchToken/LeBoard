import { createHash } from 'node:crypto';
import { isCareerText, privateWordsRevision } from '../shared/private-text';
import { NOTE_EXACT_MAX, resolveQuote, type NoteImport, type PageNote } from '../shared/page-notes';
import {
  anchorStates, blocksText, sourceLinksIn,
  type SourceCitation, type SourceClaim, type SourceConnection, type SourceDetail, type SourceRemark, type SourceSummary, type SourcesSnapshot,
} from '../shared/sources';
import type { CatalogueEntry } from '../shared/catalogue';
import type { PageNotes } from './page-notes';
import { SourceError, SourceLibrary, annotationSelector, authorityOf, claimSelector, versionNumber, versionsOf, type SourceFiles, type SourceMeta } from './sources';

/*
 * The Board's side of raw sources (#157): the list and one source for the reader, his notes on it (the page-notes store
 * `source`), his annotations the Tutor recorded (imported once as his own notes), the pages that cite it and the sources
 * his comments connect. Reads only the learning repository; writes only the Board's notes.
 */

export interface SourceServiceDeps {
  library: SourceLibrary;
  notes: PageNotes;
  /** The Artifacts catalogue (pages and documents, with topics and privacy). */
  catalogue: () => Promise<CatalogueEntry[]>;
  /** The text of one catalogue entry's version, where a citation link can be. Null when it cannot be read. */
  text: (entry: CatalogueEntry, stamp: string) => string | null;
  /** Each page's latest version and each document's revision, by catalogue key: the scans stay cached per version. */
  stamps: () => Map<string, string>;
}

const MASKED_TITLE = 'Private source';

export class SourceService {
  /** Citation scans, by entry and version: which sources it links, how many times. */
  private scans = new Map<string, Map<string, number>>();
  /** annotations.json already imported, by source, as the hash of the file read. */
  private imported = new Map<string, string>();
  /** Whether a version's text matches the private-word rule, by its sha256. */
  private privateText = new Map<string, boolean>();

  constructor(private deps: SourceServiceDeps) {}

  /** His annotations on a source, as his own notes. Runs again only when the Tutor rewrote the file. */
  importAnnotations(files: SourceFiles, titles: (id: string) => string | null): void {
    const { meta, annotations, annotationsText } = files;
    if (annotationsText === null) return;
    const hash = createHash('sha256').update(annotationsText).digest('hex');
    if (this.imported.get(meta.id) === hash) return;
    for (const annotation of annotations) {
      const selector = annotationSelector(annotation);
      if (!selector.exact) continue;
      if (selector.exact.length > NOTE_EXACT_MAX) selector.exact = selector.exact.slice(0, NOTE_EXACT_MAX);
      const revision = annotation.target.sha256 ?? meta.current ?? null;
      const detail: NoteImport = {
        annotationId: annotation.id, enteredBy: annotation.enteredBy ?? null, via: annotation.via ?? null, original: annotation.comment?.original ?? null,
        links: (annotation.comment?.links ?? []).map(link => ({ sourceId: link.sourceId, title: titles(link.sourceId), why: link.why ?? null })),
      };
      this.deps.notes.importAnnotation(meta.id, { annotationId: annotation.id, text: annotation.comment?.text ?? '', anchor: { selector }, revision,
        pageVersion: versionNumber(meta, revision), createdAt: annotation.enteredAt ?? null, detail });
    }
    this.imported.set(meta.id, hash);
  }

  /** His notes on a source, each imported one with what it came from. */
  notes(id: string): PageNote[] {
    const imports = this.deps.notes.imports(id);
    return this.deps.notes.list(id, 'source').map(note => imports.has(note.id) ? { ...note, imported: imports.get(note.id)! } : note);
  }

  private titleOf(metas: SourceMeta[]) {
    const byId = new Map(metas.map(meta => [meta.id, meta]));
    return (id: string) => { const meta = byId.get(id); return meta ? (sourcePrivate(meta) ? null : meta.title) : null; };
  }

  /** Which sources each public catalogue entry links, scanned once per version. */
  private async citations(): Promise<{ entry: CatalogueEntry; links: Map<string, number> }[]> {
    const entries = (await this.deps.catalogue()).filter(entry => !entry.private && entry.space !== 'private' && (entry.store === 'page' || entry.store === 'artifact'));
    const seen = new Set<string>(), out: { entry: CatalogueEntry; links: Map<string, number> }[] = [], stamps = this.deps.stamps();
    for (const entry of entries) {
      const stamp = stamps.get(entry.key);
      if (!stamp) continue;
      const key = `${entry.key}@${stamp}`;
      seen.add(key);
      let links = this.scans.get(key);
      if (!links) {
        let text: string | null = null;
        try { text = this.deps.text(entry, stamp); } catch { text = null; }
        links = text ? sourceLinksIn(text) : new Map();
        if (text !== null) this.scans.set(key, links);
      }
      if (links.size) out.push({ entry, links });
    }
    for (const key of this.scans.keys()) if (!seen.has(key)) this.scans.delete(key);
    return out;
  }

  private versionPrivate(meta: SourceMeta): boolean {
    const sha = `${meta.current ?? ''}:${privateWordsRevision()}`;
    if (!this.privateText.has(sha)) {
      const { blocks } = this.deps.library.version(meta);
      this.privateText.set(sha, Boolean(blocks && isCareerText(blocksText(blocks))));
    }
    return this.privateText.get(sha)!;
  }

  private summary(meta: SourceMeta, catalogue: Map<string, CatalogueEntry>, cites: { entry: CatalogueEntry; links: Map<string, number> }[], counts: { claims: number; notes: number }): SourceSummary {
    const own = meta.page_artifact ? catalogue.get(`artifact:${meta.page_artifact}`) : undefined;
    const citing = cites.filter(cite => cite.links.has(meta.id));
    const topics = [...new Set([...(own && !own.private ? own.topics : []), ...citing.flatMap(cite => cite.entry.topics)])];
    return {
      id: meta.id, title: meta.title, author: meta.author ?? null, kind: meta.kind, url: meta.url ?? meta.resolved_url ?? null,
      published: meta.published ?? meta.date ?? null, captured: meta.added ?? null, authority: authorityOf(meta.authority), use: meta.use ?? null,
      versions: meta.versions.length, current: meta.current ?? null, claims: counts.claims, notes: counts.notes, citedBy: citing.length, topics, private: sourcePrivate(meta),
    };
  }

  private masked(summary: SourceSummary): SourceSummary {
    return { ...summary, title: MASKED_TITLE, author: null, url: null, topics: [], citedBy: 0, claims: 0, notes: 0 };
  }

  /** An observer's list leaves a private source out: even its id is a slug of its title. */
  async list(observer: boolean): Promise<SourcesSnapshot> {
    const { metas, problems } = this.deps.library.list();
    const entries = await this.deps.catalogue(), catalogue = new Map(entries.map(entry => [entry.key, entry])), cites = await this.citations();
    const title = this.titleOf(metas);
    const sources = metas.map(meta => {
      let files: SourceFiles | null = null;
      try { files = this.deps.library.files(meta.id); this.importAnnotations(files, title); } catch { /* Its list row still shows. */ }
      const notes = this.deps.notes.list(meta.id, 'source').filter(note => !note.replyTo && note.author.kind === 'owner').length;
      const summary = this.summary(meta, catalogue, cites, { claims: files?.claims.length ?? 0, notes });
      return observer && (summary.private || this.versionPrivate(meta)) ? null : summary;
    }).filter((summary): summary is SourceSummary => summary !== null);
    return { sources, root: this.deps.library.folder, problems };
  }

  async detail(id: string, observer: boolean): Promise<SourceDetail> {
    const files = this.deps.library.files(id), { meta } = files;
    const { metas } = this.deps.library.list();
    const title = this.titleOf(metas);
    this.importAnnotations(files, title);
    const entries = await this.deps.catalogue(), catalogue = new Map(entries.map(entry => [entry.key, entry])), cites = await this.citations();
    const notes = this.guard(this.notes(id), observer);
    const summary = this.summary(meta, catalogue, cites, { claims: files.claims.length, notes: notes.filter(note => !note.replyTo && note.author.kind === 'owner').length });
    const { format, blocks } = this.deps.library.version(meta);
    const versions = versionsOf(meta);
    if (observer && (summary.private || this.versionPrivate(meta))) {
      return { source: this.masked(summary), versions, format, blocks: null, masked: true, claims: [], remarks: [], citedBy: [], connections: [], anchors: {}, tutorPage: null };
    }
    const text = blocks ? blocksText(blocks) : '';
    const claims: SourceClaim[] = files.claims.map(claim => {
      const selector = claimSelector(claim.quote);
      return { claimId: claim.claimId, quote: claim.quote, selector, locator: claim.locator?.value ?? null, kind: claim.kind ?? null, speaker: claim.speaker ?? null,
        statedAt: claim.statedAt ?? null, current: !claim.sha256 || claim.sha256 === meta.current, found: Boolean(blocks && resolveQuote(text, selector)) };
    });
    // What reaches this source from another one (a remark, a connection, a link) follows the other source's privacy.
    const secret = this.secrecy(observer);
    const remarks: SourceRemark[] = this.deps.library.allRemarks()
      .filter(({ from, remark }) => from === id || remark.sourceIds.includes(id) || remark.claimIds.some(claim => claim.startsWith(`${id}/`)))
      .map(({ from, remark }) => {
        const touched = [...new Set([from, ...remark.sourceIds, ...remark.claimIds.filter(claim => claim.includes('/')).map(claim => claim.split('/')[0])])];
        const hidden = touched.some(secret) || isCareerText([remark.text, ...remark.claimIds].join(' '));
        return { noteId: remark.noteId, kind: remark.kind, text: remark.text, status: remark.status, at: remark.at ?? null, from,
          sources: touched.filter(other => other !== id).map(other => ({ id: other, title: title(other) })), claimIds: remark.claimIds, ...(hidden ? { private: true } : {}) };
      })
      .filter(remark => !(observer && remark.private));
    const citedBy: SourceCitation[] = cites.filter(cite => cite.links.has(id))
      .map(({ entry, links }) => ({ store: entry.store as 'page' | 'artifact', id: entry.id, title: entry.title, url: entry.url, passages: links.get(id)!, topics: entry.topics }));
    const tutorEntry = meta.page_artifact ? catalogue.get(`artifact:${meta.page_artifact}`) : undefined;
    return {
      source: summary, versions, format, blocks, masked: false, claims, remarks, citedBy, connections: this.connections(id, notes, title, secret, observer), anchors: anchorStates(text, notes),
      tutorPage: tutorEntry && !tutorEntry.private ? { id: tutorEntry.id, url: tutorEntry.url } : null,
    };
  }

  /** Sources his notes connect with this one, both ways: an imported comment's links, and a Board comment that links a source. */
  private connections(id: string, notes: PageNote[], title: (id: string) => string | null, secret: (id: string) => boolean, observer: boolean): SourceConnection[] {
    const out: SourceConnection[] = [];
    const excerpt = (note: PageNote) => (note.text || note.anchor?.selector?.exact || '').slice(0, 240);
    for (const note of notes) {
      if (note.author.kind !== 'owner') continue;
      for (const link of note.imported?.links ?? []) if (link.sourceId !== id) out.push({ direction: 'out', sourceId: link.sourceId, title: title(link.sourceId), why: link.why, noteId: note.id, excerpt: excerpt(note) });
      for (const other of sourceLinksIn(note.text).keys()) if (other !== id && !out.some(c => c.direction === 'out' && c.sourceId === other && c.noteId === note.id)) out.push({ direction: 'out', sourceId: other, title: title(other), why: null, noteId: note.id, excerpt: excerpt(note) });
    }
    const imports = new Map(this.deps.notes.allImports().map(item => [item.noteId, item]));
    for (const note of this.deps.notes.sourceNotes()) {
      if (note.pageId === id || note.author.kind !== 'owner') continue;
      const linked = imports.get(note.id)?.detail.links.filter(link => link.sourceId === id) ?? [];
      for (const link of linked) out.push({ direction: 'in', sourceId: note.pageId, title: title(note.pageId), why: link.why, noteId: note.id, excerpt: excerpt(note) });
      if (!linked.length && sourceLinksIn(note.text).has(id)) out.push({ direction: 'in', sourceId: note.pageId, title: title(note.pageId), why: null, noteId: note.id, excerpt: excerpt(note) });
    }
    // Both ends and the words: an observer never receives a private one; the reader masks it until he reveals private text.
    return out.map(connection => secret(connection.sourceId) || isCareerText([connection.why, connection.excerpt, connection.title].filter(Boolean).join(' '))
      ? { ...connection, private: true } : connection).filter(connection => !(observer && connection.private));
  }

  /**
   * Whether a source is private for this reader: its title, author or address (always), its id, or for an observer its
   * current text, by the private-word rule. A source that is not on this Mac is private only by its id.
   */
  private secrecy(observer: boolean): (id: string) => boolean {
    const known = new Map<string, boolean>();
    return id => {
      if (!known.has(id)) {
        let value = isCareerText(id);
        try { const meta = this.deps.library.meta(id); value ||= sourcePrivate(meta) || (observer && this.versionPrivate(meta)); } catch { /* Not on this Mac. */ }
        known.set(id, value);
      }
      return known.get(id)!;
    };
  }

  /**
   * His notes on a source as a reader may receive them: a link to a private source is marked (the reader masks it), and
   * an observer receives neither that link nor a note whose words match the private-word rule.
   */
  guard(notes: PageNote[], observer: boolean): PageNote[] {
    const secret = this.secrecy(observer);
    return notes.flatMap(note => {
      if (observer && isCareerText([note.text, note.anchor?.selector?.exact, note.imported?.original].filter(Boolean).join(' '))) return [];
      if (!note.imported?.links.length) return [note];
      const links = note.imported.links.map(link => secret(link.sourceId) || isCareerText([link.why, link.title].filter(Boolean).join(' ')) ? { ...link, private: true } : link)
        .filter(link => !(observer && link.private));
      return [{ ...note, imported: { ...note.imported, links } }];
    });
  }

  /** Where a note on a source lives, for routing and the thread's link. */
  target(id: string) {
    const meta = this.deps.library.meta(id);
    return { meta, private: sourcePrivate(meta) };
  }

  /** Observer mode: a source whose title or text matches the private-word rule shows no note either. */
  hidden(id: string, observer: boolean): boolean {
    if (!observer) return false;
    const meta = this.deps.library.meta(id);
    return sourcePrivate(meta) || this.versionPrivate(meta);
  }
}

/** Its title, author or address matches the private-word rule. */
export const sourcePrivate = (meta: SourceMeta) => isCareerText([meta.title, meta.author, meta.url, meta.submitted_url].filter(Boolean).join(' '));

export { SourceError };
