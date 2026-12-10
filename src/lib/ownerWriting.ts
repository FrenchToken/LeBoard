import type { DocumentBlock } from '../../shared/native-documents';
import { OWNER_TEXT_BODY_MAX, TEXT_BLOCK_MAX_CHARS, freshBlockId, passagesOf } from '../../shared/owner-words';
import { segmentsOf, textSignature, type FlowBlock, type Segment } from './flowDocument';

/*
 * #608: his writing session in a native document, without React (the hook `useOwnerWriting` wraps it).
 *
 * Every change waits 2 s of quiet, then the whole list of blocks is saved over the revision he started from, naming
 * the draft this editor wrote last (#615: another tab's draft makes the save stale, it never writes over it). The
 * server makes one revision by him after a 30 s pause; a little after that, the reader reads the document again
 * without touching the editors. The segments are frozen while he writes: only a document that is not his own last
 * save restarts the editors, and a restart cancels the save that was waiting (its blocks are the old ones).
 *
 * What he wrote and the server has not confirmed is a list of block changes: a block's id, his text, and the text
 * it had when he started (#616 review: an edited paragraph is replaced, never copied beside the old one). The list is
 * kept in the browser (`storage`, per document) with the revision it starts from, and carried over a refused save.
 * On a new version he asked for (« Read the new version »), a change to a block someone else also changed is merged
 * passage by passage: his edited paragraph replaces its old version, both sides' new paragraphs stay; only a passage
 * both changed differently is offered. On load from the browser, changes apply by themselves only over the same
 * revision and draft they started from; when the document moved on (another device, an agent) they are offered with
 * « Restore »: never lost, never put back over something he removed elsewhere.
 */

export const SAVE_AFTER_MS = 2000;
export const FOLLOW_AFTER_MS = 32_000;
export const RETRY_AFTER_MS = 5000;
/** Words kept longer than this in the browser are offered, never applied by themselves. */
export const KEPT_FRESH_MS = 14 * 24 * 3600 * 1000;

export type WritingStatus = 'idle' | 'saving' | 'saved' | 'failed' | 'stale' | 'tooLarge';
export interface FlowSource { blocks: () => FlowBlock[] }

/** One block he changed: his text (null: he removed the block) and the text it had when he started (null: new). */
export interface KeptChange {
  id: string;
  type: 'text' | 'heading';
  text: string | null;
  base: string | null;
  /** The block before it, and its section's heading: where a new paragraph goes. */
  after: string | null;
  section: string | null;
}

/** What the browser keeps for one document until the server confirms it. */
export interface KeptWords {
  /** The revision and draft his changes start from. */
  revision: string;
  draftVersion: string | null;
  changes: KeptChange[];
  /** Changes that could not apply by themselves, offered with « Restore ». */
  offers: KeptChange[];
  at: string;
  /** #615 follow-up: its tab left the document (page hidden or closed): another tab offers these words at once. */
  closed?: boolean;
}

export interface WordsStore {
  read: () => KeptWords | null;
  write: (kept: KeptWords | null) => void;
  /** The tab leaves the document: its entry is marked closed. */
  close?: () => void;
}

/** The part of localStorage the store uses (a Map stands in for it in tests). */
export interface KeyValueStore { getItem(key: string): string | null; setItem(key: string, value: string): void; removeItem(key: string): void; key(index: number): string | null; readonly length: number }

/** Another tab's entry untouched this long is taken as left behind (a crash, where no « closed » mark was written). */
export const ORPHAN_AFTER_MS = 2 * 60_000;

/**
 * This tab's id for its entry. Kept only across a reload of the same tab: a duplicated tab (Chrome copies the
 * sessionStorage) or a new navigation gets a new id, so it never writes over another tab's words.
 */
export function pickTabId(navigation: string | undefined, stored: string | null, mint: () => string): string {
  return navigation === 'reload' && stored ? stored : mint();
}

const parseKept = (raw: string | null): KeptWords | null => {
  try {
    const kept = JSON.parse(raw ?? 'null') as KeptWords | null;
    return kept && typeof kept.revision === 'string' && Array.isArray(kept.changes) && typeof kept.at === 'string' ? { ...kept, offers: Array.isArray(kept.offers) ? kept.offers : [] } : null;
  } catch { return null; }
};

/**
 * #615: his unconfirmed words for one document, in this browser, until the server has them. One entry per tab
 * (two tabs never erase each other's words). On load, a tab also takes the words another tab left behind, as
 * « Restore » choices only: at once when that tab marked them closed, else after 2 minutes untouched.
 */
export function createWordsStore(storage: KeyValueStore, artifactId: string, tab: string, now: () => number = () => Date.now()): WordsStore {
  const prefix = `master-board:owner-words:${artifactId}`, key = `${prefix}:${tab}`;
  return {
    read: () => {
      try {
        const own = parseKept(storage.getItem(key));
        const left: KeptChange[] = [];
        for (let i = storage.length - 1; i >= 0; i--) {
          const other = storage.key(i);
          if (!other || other === key || (other !== prefix && !other.startsWith(`${prefix}:`))) continue;
          const kept = parseKept(storage.getItem(other));
          if (kept && !kept.closed && now() - Date.parse(kept.at) < ORPHAN_AFTER_MS) continue;
          if (kept) left.push(...kept.offers, ...kept.changes.filter(change => change.text !== null));
          storage.removeItem(other);
        }
        if (!own && !left.length) return null;
        const base = own ?? { revision: '', draftVersion: null, changes: [], offers: [], at: new Date(now()).toISOString() };
        const { closed: _closed, ...open } = base;
        return { ...open, offers: [...base.offers, ...left] };
      } catch { return null; }
    },
    write: kept => {
      try { if (kept) storage.setItem(key, JSON.stringify(kept)); else storage.removeItem(key); }
      catch { /* Private mode or full: the server copy still holds what was saved. */ }
    },
    close: () => {
      try { const kept = parseKept(storage.getItem(key)); if (kept) storage.setItem(key, JSON.stringify({ ...kept, closed: true })); }
      catch { /* Nothing kept. */ }
    },
  };
}

export interface WritingDeps {
  /**
   * Saves the blocks over `base`, continuing `draftVersion`; resolves with the base and draft version the next save
   * continues. Rejects with `{ code, status }`: DOCUMENT_STALE on another revision or another tab's draft,
   * BODY_TOO_LARGE above the size limit, status 0 when the server did not answer.
   */
  save: (blocks: DocumentBlock[], base: string, draftVersion: string | null, keepalive: boolean) => Promise<{ base: string; draftVersion: string | null }>;
  /** Read the document again (his revision exists, or he asked for the new version). */
  follow: () => void;
  /** Something the screen shows changed: status, segments, lock, offers. */
  changed: () => void;
  storage?: WordsStore;
  now?: () => number;
  island?: (block: DocumentBlock) => boolean;
  breaks?: (block: DocumentBlock) => boolean;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (timer: unknown) => void;
}

interface Frozen { signature: string; revision: string; draftVersion: string | null; epoch: number; segments: Segment[] }

const textOf = (block: DocumentBlock): string | null => (block.type === 'text' ? block.markdown : block.type === 'heading' ? block.text : null);
const kindOf = (block: DocumentBlock): KeptChange['type'] | null => (block.type === 'text' && (block as { requiresFeedbackFor?: unknown }).requiresFeedbackFor === undefined ? 'text' : block.type === 'heading' ? 'heading' : null);
/** Signature of non-flow islands (images, videos, interactive captions, asides) — excludes flow headings/text so local text block additions never look like remote island edits. */
const islandSignature = (blocks: readonly DocumentBlock[]): string =>
  JSON.stringify(blocks.filter(block => block.type !== 'heading' && block.type !== 'text'));

/** The blocks of `pending` that differ from `saved`: new, changed, or removed text blocks, and changed headings. */
export function changesOf(saved: readonly DocumentBlock[], pending: readonly DocumentBlock[]): KeptChange[] {
  const before = new Map(saved.flatMap(block => (kindOf(block) ? [[block.id, block] as const] : [])));
  const out: KeptChange[] = [];
  const seen = new Set<string>();
  let previous: string | null = null, section: string | null = null;
  for (const block of pending) {
    const type = kindOf(block);
    if (block.type === 'heading') section = block.id;
    if (type) {
      seen.add(block.id);
      const old = before.get(block.id), text = textOf(block);
      if (!old) { if (type === 'text') out.push({ id: block.id, type, text, base: null, after: previous, section }); }
      else if (textOf(old) !== text) out.push({ id: block.id, type, text, base: textOf(old), after: previous, section });
    }
    previous = block.id;
  }
  for (const [id, block] of before) if (!seen.has(id) && block.type === 'text') out.push({ id, type: 'text', text: null, base: block.markdown, after: null, section: null });
  return out;
}

/** Puts one change in: replaces its block's text, removes it, or inserts a new paragraph where it was. */
function put(blocks: DocumentBlock[], change: KeptChange): DocumentBlock[] {
  const at = blocks.findIndex(block => block.id === change.id && kindOf(block) === change.type);
  if (change.text === null) return at < 0 ? blocks : blocks.filter((_, index) => index !== at);
  if (at >= 0) return blocks.map((block, index) => (index !== at ? block : block.type === 'heading' ? { ...block, text: change.text! } : { ...block, markdown: change.text! }) as DocumentBlock);
  if (change.type === 'heading') return blocks;
  const id = blocks.some(block => block.id === change.id) ? freshBlockId(blocks) : change.id;
  const fresh = { type: 'text', id, markdown: change.text } as DocumentBlock;
  const after = change.after ? blocks.findIndex(block => block.id === change.after) : -1;
  if (after >= 0) return [...blocks.slice(0, after + 1), fresh, ...blocks.slice(after + 1)];
  const heading = change.section ? blocks.findIndex(block => block.type === 'heading' && block.id === change.section) : -1;
  if (heading < 0) return [...blocks, fresh];
  let end = heading + 1;
  while (end < blocks.length && blocks[end].type !== 'heading') end++;
  return [...blocks.slice(0, end), fresh, ...blocks.slice(end)];
}

const fold = (text: string) => text.replace(/\s+/g, ' ').trim();

/** Longest common subsequence of two passage lists (spaces folded): pairs of indexes, in order. */
function common(a: readonly string[], b: readonly string[]): [number, number][] {
  const n = a.length, m = b.length, table = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) table[i][j] = fold(a[i]) === fold(b[j]) ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
  const out: [number, number][] = [];
  for (let i = 0, j = 0; i < n && j < m;) {
    if (fold(a[i]) === fold(b[j])) { out.push([i, j]); i++; j++; } else if (table[i + 1][j] >= table[i][j + 1]) i++; else j++;
  }
  return out;
}

const same = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((text, i) => fold(text) === fold(b[i]));

/**
 * A three-way merge of one text block, passage by passage: what he changed from `base` (ours) and what the document
 * changed (theirs). His edited paragraph replaces its old version; additions on both sides stay. A passage both
 * changed differently is a conflict: the merge keeps theirs then his (nothing lost) and says so.
 */
export function mergeText(base: string, ours: string, theirs: string): { text: string; conflict: boolean } {
  const b = passagesOf(base), o = passagesOf(ours), t = passagesOf(theirs);
  const bo = new Map(common(b, o)), bt = new Map(common(b, t));
  const out: string[] = [];
  let conflict = false, bi = 0, oi = 0, ti = 0;
  const chunk = (b1: number, o1: number, t1: number) => {
    const bs = b.slice(bi, b1), os = o.slice(oi, o1), ts = t.slice(ti, t1);
    if (same(os, bs)) out.push(...ts);
    else if (same(ts, bs)) out.push(...os);
    else if (same(os, ts)) out.push(...os);
    else {
      // Both added (nothing of the base here): both stay. Both changed the same passages: a conflict.
      if (bs.length) conflict = true;
      out.push(...ts, ...os.filter(text => !ts.some(their => fold(their) === fold(text))));
    }
  };
  for (let i = 0; i < b.length; i++) {
    if (!bo.has(i) || !bt.has(i)) continue;
    const o1 = bo.get(i)!, t1 = bt.get(i)!;
    if (o1 < oi || t1 < ti) continue;
    chunk(i, o1, t1);
    out.push(t[t1]);
    bi = i + 1; oi = o1 + 1; ti = t1 + 1;
  }
  chunk(b.length, o.length, t.length);
  return { text: out.join('\n\n'), conflict };
}

/** The document already has his text for this block. */
const holdsChange = (blocks: readonly DocumentBlock[], change: KeptChange) => blocks.some(block => block.id === change.id && kindOf(block) === change.type && textOf(block) === change.text);

/**
 * His changes over a document: each applies where it is safe (its block still has the text it started from; a new
 * paragraph only when `sameBase`), is dropped when the document already has it, and is offered otherwise. A removal
 * that cannot apply is dropped: nothing of his is lost by not removing.
 */
export function applyChanges(blocks: readonly DocumentBlock[], changes: readonly KeptChange[], sameBase: boolean, merge = false): { blocks: DocumentBlock[]; offers: KeptChange[] } {
  let out = [...blocks];
  const offers: KeptChange[] = [];
  for (const change of changes) {
    if (holdsChange(out, change)) continue;
    const current = out.find(block => block.id === change.id && kindOf(block) === change.type);
    const now = current ? textOf(current) : null;
    if (change.text === null) { if (current && now === change.base) out = put(out, change); continue; }
    if (!sameBase && !merge) { offers.push(change); continue; }
    if (change.base === null ? !current : current !== undefined && now === change.base) { out = put(out, change); continue; }
    // His block changed elsewhere too: merged when no passage was changed on both sides.
    if (current && now !== null && change.base !== null && change.type === 'text') {
      const merged = mergeText(change.base, change.text, now);
      if (!merged.conflict) { out = put(out, { ...change, text: merged.text }); continue; }
    }
    offers.push(change);
  }
  return { blocks: out, offers };
}

/**
 * « Restore » on an offer: a new paragraph comes back where it was; a changed block is merged with what it has now,
 * his text after theirs where both changed the same passage, so neither side loses a word.
 */
export function restoreChange(blocks: readonly DocumentBlock[], change: KeptChange): DocumentBlock[] {
  const current = blocks.find(block => block.id === change.id && kindOf(block) === change.type);
  const now = current ? textOf(current) : null;
  if (current && now !== null && change.text !== null && change.type === 'text')
    return put([...blocks], { ...change, text: mergeText(change.base ?? '', change.text, now).text });
  return put([...blocks], change);
}

/**
 * What a change adds, in one short line: its passages the base did not have; in an edited paragraph, from a little
 * before the first changed word. At most 160 characters.
 */
export function changeExcerpt(change: KeptChange): string {
  const base = passagesOf(change.base ?? ''), had = new Set(base.map(fold));
  const parts = passagesOf(change.text ?? '').filter(passage => !had.has(fold(passage))).map(passage => {
    const text = fold(passage);
    let prefix = 0;
    for (const old of base.map(fold)) { let n = 0; while (n < old.length && n < text.length && old[n] === text[n]) n++; prefix = Math.max(prefix, n); }
    return prefix > 40 ? `…${text.slice(text.lastIndexOf(' ', prefix - 20) + 1)}` : text;
  });
  const line = parts.join(' · ') || fold(change.text ?? '');
  return line.length > 160 ? `${line.slice(0, 159).trimEnd()}…` : line;
}

/** Above what the server takes: the whole body, or one text block between two headings. */
export function tooLarge(blocks: readonly DocumentBlock[], base: string, draftVersion: string | null): boolean {
  if (blocks.some(block => block.type === 'text' && block.markdown.length > TEXT_BLOCK_MAX_CHARS)) return true;
  const body = JSON.stringify({ blocks, expectedRevision: base, draftVersion });
  return new TextEncoder().encode(body).length > OWNER_TEXT_BODY_MAX;
}

/** A refusal worth trying again: the server did not answer, or failed (5xx). */
const retryable = (error: unknown) => {
  const status = (error as { status?: unknown } | null)?.status;
  return typeof status !== 'number' || status === 0 || status >= 500;
};

export class WritingSession {
  status: WritingStatus = 'idle';
  frozen: Frozen;
  /** Ids of the whole document: a new text block takes an id no block has. */
  ids: Set<string>;
  /** His kept changes that could not apply by themselves: shown with « Restore ». */
  offers: KeptChange[] = [];
  private lastSent: string;
  private saved: DocumentBlock[];
  private savedIslands: string;
  private base: string;
  private draftVersion: string | null;
  /** Temporary superseded base while waiting for `follow()` to catch the reader up after a save advanced `this.base` (cleared on catch-up or any authoritative `latest` fetch). */
  private awaitingBaseCatchup: string | null = null;
  /** Last reader prop snapshot processed by `observe()`, kept separate from save-acknowledged `this.base` so replaying unchanged props never rewinds the editor. */
  private observed: { revision: string; base: string; draftVersion: string | null; signature: string; islands: string; seq: number | null };
  private sources = new Map<string, FlowSource>();
  private timer: unknown = null;
  private followTimer: unknown = null;
  private saving: Promise<void> | null = null;
  private again = false;
  /** Incremented on every `restart()` so late completions/rejections from an earlier revision never clobber the current one. */
  private generation = 0;
  /** After a refused save: his unsaved changes, waiting for the new revision. */
  private carry: KeptChange[] | null = null;

  /** `from`: when the revision shown is his own draft made a revision, the revision and draft it came from. */
  constructor(private deps: WritingDeps, blocks: DocumentBlock[], revision: string, base: string, draftVersion: string | null = null, from: { base: string; version: string | null } | null = null) {
    this.lastSent = textSignature(blocks);
    this.saved = blocks;
    this.savedIslands = islandSignature(blocks);
    this.base = base;
    this.draftVersion = draftVersion;
    this.observed = { revision, base, draftVersion, signature: this.lastSent, islands: this.savedIslands, seq: null };
    // Changes kept in the browser: the safe ones back in place (and saved), the others offered.
    const kept = deps.storage?.read() ?? null;
    let shown = blocks;
    if (kept) {
      const fresh = (deps.now?.() ?? Date.now()) - Date.parse(kept.at) < KEPT_FRESH_MS;
      // The same revision and draft, or the revision his own kept draft became after the pause.
      const sameBase = (kept.revision === base && kept.draftVersion === draftVersion) || (from !== null && kept.revision === from.base && kept.draftVersion === from.version && draftVersion === null);
      const applied = fresh ? applyChanges(blocks, kept.changes ?? [], sameBase) : { blocks, offers: (kept.changes ?? []).filter(change => change.text !== null) };
      shown = applied.blocks;
      this.offers = [...(kept.offers ?? []), ...applied.offers].filter(change => !holdsChange(shown, change));
    }
    this.ids = new Set(shown.map(block => block.id));
    this.frozen = { signature: this.lastSent, revision, draftVersion, epoch: 0, segments: this.segments(shown) };
    if (textSignature(shown) !== this.lastSent) this.change();
    if (kept) this.keep(shown);
  }

  /** His editors take no keys while a refused save waits for him to read the new version. */
  get locked() { return this.status === 'stale'; }

  /** The document the reader has now. Restarts the editors when it is not his own text. Call on every render. */
  observe(
    blocks: DocumentBlock[],
    revision: string,
    base: string,
    draftVersion: string | null = null,
    meta?: { seq?: number; authoritative?: boolean } | null,
  ) {
    const signature = textSignature(blocks);
    const islands = islandSignature(blocks);
    const islandsChanged = islands !== this.savedIslands;
    const metaSeq = meta?.seq ?? null;
    const isFreshAuthoritativeLatest = Boolean(
      meta?.authoritative && (metaSeq === null || metaSeq !== this.observed.seq),
    );
    if (this.carry) {
      // Waiting for the new version: the one shown (same revision, same text, same islands, same draft) never restarts the editors unless an authoritative latest fetch arrived.
      if (!isFreshAuthoritativeLatest && revision === this.frozen.revision && signature === this.frozen.signature && !islandsChanged && draftVersion === this.frozen.draftVersion) return;
      this.observed = { revision, base, draftVersion, signature, islands, seq: metaSeq };
      const changes = this.carry;
      this.carry = null;
      const applied = applyChanges(blocks, changes, false, true);
      this.offers = [...this.offers, ...applied.offers];
      this.restart(blocks, revision, base, draftVersion, applied.blocks);
      this.status = 'idle';
      if (textSignature(applied.blocks) !== signature) this.change();
      this.keep(applied.blocks);
      this.deps.changed();
      return;
    }
    // Ignore stale non-authoritative polls for the superseded base ONLY until catch-up or a fresh authoritative `latest` fetch arrives.
    // An authoritative `latest` fetch started by follow(null) is ALWAYS honored — even if a collaborator restored the old content hash (e.g. R1)!
    if (this.awaitingBaseCatchup !== null) {
      if (!isFreshAuthoritativeLatest && base === this.awaitingBaseCatchup && base !== this.base) {
        return;
      }
      this.awaitingBaseCatchup = null;
    }
    // Replaying unchanged reader props (same snapshot & not a fresh authoritative latest fetch) must never rewind or restart the editor.
    if (
      !isFreshAuthoritativeLatest &&
      revision === this.observed.revision &&
      base === this.observed.base &&
      draftVersion === this.observed.draftVersion &&
      signature === this.observed.signature &&
      islands === this.observed.islands
    ) {
      return;
    }
    const prevObserved = this.observed;
    this.observed = { revision, base, draftVersion, signature, islands, seq: metaSeq };

    const textChangedRemotely = signature !== this.frozen.signature && signature !== this.lastSent;
    // Detect our own draft promoted into a committed revision after the pause (same text, same islands, draft cleared):
    // adopt the new base without restarting the editors. Any other genuinely new reader base, authoritative latest mismatch, or island change
    // must reconcile cleanly, refresh island segments, update base + generation, and preserve dirty flows.
    const ownDraftPromoted = !islandsChanged && signature === this.lastSent && this.draftVersion !== null && draftVersion === null;
    const remoteBaseChanged = (isFreshAuthoritativeLatest || base !== prevObserved.base) && base !== this.base && !ownDraftPromoted;
    if (textChangedRemotely || islandsChanged || remoteBaseChanged) {
      // Live co-authoring: rebase any unsaved local typing onto the incoming revision instead of wiping it.
      // Independent edits (e.g., typing in B while voice/agent rewrites A or an image caption) stay cleanly and auto-save on the new revision;
      // same-passage conflicts land in `offers` with « Restore » so zero words are ever lost.
      const localChanges = changesOf(this.saved, this.assemble());
      if (localChanges.length > 0) {
        const applied = applyChanges(blocks, localChanges, false, true);
        this.offers = [...this.offers, ...applied.offers].filter(change => !holdsChange(applied.blocks, change));
        this.restart(blocks, revision, base, draftVersion, applied.blocks);
        if (textSignature(applied.blocks) !== signature) this.change();
        this.keep(applied.blocks);
      } else {
        this.restart(blocks, revision, base, draftVersion, blocks);
      }
      this.deps.changed();
      return;
    }
    if (ownDraftPromoted) {
      this.base = base;
      this.draftVersion = null;
      this.frozen = { ...this.frozen, signature, revision, draftVersion: null };
      return;
    }
    if (signature !== this.frozen.signature || revision !== this.frozen.revision) this.frozen = { ...this.frozen, signature, revision };
  }

  register(key: string, source: FlowSource | null) {
    if (source) this.sources.set(key, source); else this.sources.delete(key);
  }

  change() {
    if (this.locked) return;
    this.cancelTimer();
    this.timer = this.set(() => { this.timer = null; void this.save(); }, SAVE_AFTER_MS);
    if (this.status !== 'idle') { this.status = 'idle'; this.deps.changed(); }
  }

  /** « Restore » on an offer: it goes into his text and saves. */
  restoreOffer(index: number) {
    const change = this.offers[index];
    if (!change || this.locked) return;
    const shown = restoreChange(this.assemble(), change);
    this.offers = this.offers.filter((_, at) => at !== index);
    this.restart(this.saved, this.frozen.revision, this.base, this.draftVersion, shown);
    this.change();
    this.keep(shown);
    this.deps.changed();
  }

  /** × on an offer: forgotten, here and in the browser. */
  dropOffer(index: number) {
    this.offers = this.offers.filter((_, at) => at !== index);
    this.keep(this.assemble());
    this.deps.changed();
  }

  /** Saves now what is waiting (before a restore, or on leaving: `keepalive`, sent even while a save runs). */
  async save(keepalive = false): Promise<void> {
    this.cancelTimer();
    if (this.locked) { this.keep(this.saved); return; }
    const next = this.assemble();
    const signature = textSignature(next);
    // Kept in the browser first, even while a save runs: a reload or a crash from here on loses nothing.
    this.keep(next);
    if (signature === this.lastSent) return this.saving ?? undefined;
    if (tooLarge(next, this.base, this.draftVersion)) { this.setStatus('tooLarge'); return; }
    if (keepalive) { void this.deps.save(next, this.base, this.draftVersion, true).catch(() => {}); return; }
    if (this.saving) { this.again = true; return this.saving; }
    const gen = this.generation;
    const baseAtStart = this.base;
    const draftAtStart = this.draftVersion;
    this.setStatus('saving');
    let run!: Promise<void>;
    run = (async () => {
      try {
        const done = await this.deps.save(next, baseAtStart, draftAtStart, false);
        // Ignore stale completion if a newer revision already restarted this session while the request was in flight.
        if (gen !== this.generation) return;
        const baseAdvanced = done.base !== this.base;
        if (baseAdvanced) this.awaitingBaseCatchup = this.base;
        this.base = done.base;
        this.draftVersion = done.draftVersion;
        this.lastSent = signature;
        this.saved = next;
        // Confirmed: the browser keeps only what he typed since.
        this.keep(this.assemble());
        this.setStatus('saved');
        if (this.followTimer) this.clear(this.followTimer);
        if (baseAdvanced && !this.timer) {
          // Immediately refresh the live reader onto the promoted base so subsequent polls stop hitting the retired revision.
          this.deps.follow();
        } else {
          this.followTimer = this.set(() => { this.followTimer = null; if (!this.timer && !this.saving) this.deps.follow(); }, FOLLOW_AFTER_MS);
        }
      } catch (error) {
        // Ignore stale failure from an earlier revision (e.g. R1 DOCUMENT_STALE arriving after observe(R2)) so it never cancels R2's timer or locks the current editor.
        if (gen !== this.generation) return;
        const code = (error as { code?: unknown } | null)?.code;
        if (code === 'DOCUMENT_STALE') {
          // Keep what he wrote since the last good save, up to his last key (not only what this save sent: he may have
          // typed while it ran); it goes back into the new version. The save that waited for this one is dropped.
          this.carry = changesOf(this.saved, this.assemble());
          this.again = false;
          this.cancelTimer();
          this.setStatus('stale');
          this.keep(this.saved);
        } else if (code === 'BODY_TOO_LARGE') this.setStatus('tooLarge');
        else {
          this.setStatus('failed');
          // No answer or a server failure: the Board tries again by itself. A refusal waits for his next change.
          if (retryable(error) && !this.timer) this.timer = this.set(() => { this.timer = null; void this.save(); }, RETRY_AFTER_MS);
        }
      } finally {
        if (this.saving === run) this.saving = null;
        if (gen === this.generation && this.again) { this.again = false; void this.save(); }
      }
    })();
    this.saving = run;
    return run;
  }

  /** « Read the new version »: his carried words come back once it is here. */
  reload() { this.cancelTimer(); this.carry ??= []; this.deps.follow(); }

  /** The page goes or the reader leaves: what waits is kept in the browser and sent, and the entry is marked closed. */
  leave() {
    void this.save(true);
    this.deps.storage?.close?.();
  }

  /** The reader unmounts: as leaving, and its timers stop. */
  dispose() {
    this.leave();
    if (this.followTimer) this.clear(this.followTimer);
  }

  /** True while a save waits for 2 s of quiet. */
  get pending() { return this.timer !== null; }

  /** His changes not yet confirmed (carried ones too) and his offers, in the browser; nothing when there are none. */
  private keep(pending: DocumentBlock[]) {
    const changes = [...(this.carry ?? []), ...changesOf(this.saved, pending)];
    this.deps.storage?.write(changes.length || this.offers.length
      ? { revision: this.base, draftVersion: this.draftVersion, changes, offers: this.offers, at: new Date(this.deps.now?.() ?? Date.now()).toISOString() }
      : null);
  }

  private restart(server: DocumentBlock[], revision: string, base: string, draftVersion: string | null, shown: DocumentBlock[]) {
    // The save that waited holds the old blocks: never send it over the new revision. Bump generation so any
    // in-flight save from the previous revision is orphaned and cannot lock or clobber the new revision on settle.
    this.generation += 1;
    this.awaitingBaseCatchup = null;
    this.saving = null;
    this.cancelTimer();
    this.again = false;
    this.sources.clear();
    this.lastSent = textSignature(server);
    this.saved = server;
    this.savedIslands = islandSignature(server);
    this.base = base;
    this.draftVersion = draftVersion;
    this.ids = new Set(shown.map(block => block.id));
    this.frozen = { signature: textSignature(server), revision, draftVersion, epoch: this.frozen.epoch + 1, segments: this.segments(shown) };
  }

  private assemble(): DocumentBlock[] {
    return this.frozen.segments.flatMap(segment => (segment.kind === 'island' ? [segment.block] : this.sources.get(segment.key)?.blocks() ?? segment.blocks));
  }

  private segments(blocks: DocumentBlock[]) { return segmentsOf(blocks, this.deps.island, this.deps.breaks); }
  private setStatus(status: WritingStatus) { if (this.status !== status) { this.status = status; this.deps.changed(); } }
  private set(fn: () => void, ms: number) { return (this.deps.setTimer ?? setTimeout)(fn, ms); }
  private clear(timer: unknown) { if (this.deps.clearTimer) this.deps.clearTimer(timer); else clearTimeout(timer as ReturnType<typeof setTimeout>); }
  private cancelTimer() {
    if (this.timer === null) return;
    this.clear(this.timer);
    this.timer = null;
  }
}
