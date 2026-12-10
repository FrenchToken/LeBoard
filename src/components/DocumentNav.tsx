import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { ChevronDown, ChevronUp, ListTree, Search, X } from 'lucide-react';
import type { SectionEdit } from '../../shared/native-document-sections';
import { useI18n } from '../i18n';
import { parisDay } from '../lib/workBrief';
import { useCreatorName } from './CatalogueRow';
import '../styles/doc-page.css';

/*
 * #314, the Library reading of a native document: "Search this document" above the Contents tree,
 * the phone's one-line Contents bar, and each section's "Edited by …" line.
 * Only the reading pane scrolls: a search jump never scrolls the window.
 */

const ALL = 'ndoc-search', NOW = 'ndoc-search-now';
type Highlights = { set: (name: string, value: unknown) => void; delete: (name: string) => void };
const highlights = (): Highlights | null => (globalThis.CSS as unknown as { highlights?: Highlights } | undefined)?.highlights ?? null;
const HighlightClass = (globalThis as unknown as { Highlight?: new (...ranges: Range[]) => unknown }).Highlight;

/** Every place the words appear in the article's text, in reading order. Markers and controls are skipped. */
function findRanges(root: HTMLElement, query: string): Range[] {
  const wanted = query.trim().toLocaleLowerCase();
  if (wanted.length < 2) return [];
  const ranges: Range[] = [];
  const walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: node => (node.parentElement?.closest('[data-search-skip], script, style, textarea, button') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
  });
  for (let node = walker.nextNode(); node && ranges.length < 500; node = walker.nextNode()) {
    const text = (node.textContent ?? '').toLocaleLowerCase();
    for (let at = text.indexOf(wanted); at >= 0 && ranges.length < 500; at = text.indexOf(wanted, at + wanted.length)) {
      const range = root.ownerDocument.createRange();
      range.setStart(node, at);
      range.setEnd(node, at + wanted.length);
      ranges.push(range);
    }
  }
  return ranges;
}

/** "Search this document": highlights every match, Enter jumps to the next one inside the reading pane. */
export function DocSearch({ article, scroller, version, onJump }: {
  article: RefObject<HTMLElement | null>; scroller: RefObject<HTMLElement | null>; version: string; onJump?: () => void;
}) {
  const { t } = useI18n(), N = t.artifacts.native;
  const [query, setQuery] = useState('');
  // The matches and the words they are for: until they match the box, no count shows (no "No match" flash).
  const [found, setFound] = useState<{ query: string; ranges: Range[] }>({ query: '', ranges: [] });
  const ranges = found.ranges;
  const [at, setAt] = useState(-1);
  useEffect(() => {
    const root = article.current;
    const found = root ? findRanges(root, query) : [];
    setFound({ query, ranges: found });
    setAt(-1);
    const registry = highlights();
    if (registry && HighlightClass) {
      if (found.length) registry.set(ALL, new HighlightClass(...found)); else registry.delete(ALL);
      registry.delete(NOW);
    }
  }, [article, query, version]);
  useEffect(() => () => { highlights()?.delete(ALL); highlights()?.delete(NOW); }, []);

  function go(step: 1 | -1) {
    if (!ranges.length) return;
    const next = at < 0 ? (step === 1 ? 0 : ranges.length - 1) : (at + step + ranges.length) % ranges.length;
    setAt(next);
    const range = ranges[next], root = scroller.current;
    const registry = highlights();
    if (registry && HighlightClass) registry.set(NOW, new HighlightClass(range));
    if (!root) return;
    // The pane scrolls, never the window: the match lands a third of the way down.
    const box = range.getBoundingClientRect(), frame = root.getBoundingClientRect();
    root.scrollTo({ top: root.scrollTop + box.top - frame.top - root.clientHeight / 3, behavior: reducedMotion() ? 'auto' : 'smooth' });
    onJump?.();
  }

  const status = query.trim().length < 2 || found.query !== query ? null : at >= 0 ? N.searchAt(at + 1, ranges.length) : N.searchCount(ranges.length);
  return (
    <div className="ndoc-search" role="search">
      <label className="ndoc-search__box">
        <Search size={15} aria-hidden="true" />
        <input type="search" value={query} placeholder={N.search} aria-label={N.search} spellCheck={false}
          onChange={event => setQuery(event.target.value)}
          onKeyDown={event => {
            if (event.key === 'Enter') { event.preventDefault(); go(event.shiftKey ? -1 : 1); }
            else if (event.key === 'Escape' && query) { event.preventDefault(); event.stopPropagation(); setQuery(''); }
          }} />
        {query && <button type="button" className="ndoc-search__clear" aria-label={N.cancel} onClick={() => setQuery('')}><X size={14} aria-hidden="true" /></button>}
      </label>
      {status && (
        <p className="ndoc-search__status" role="status">
          <span>{status}</span>
          {ranges.length > 1 && <>
            <button type="button" className="ndoc-search__step" aria-label={N.searchPrevious} onClick={() => go(-1)}><ChevronUp size={15} aria-hidden="true" /></button>
            <button type="button" className="ndoc-search__step" aria-label={N.searchNext} onClick={() => go(1)}><ChevronDown size={15} aria-hidden="true" /></button>
          </>}
        </p>
      )}
    </div>
  );
}

/** The phone's sticky one-line bar: "Contents · the section you read ▾"; it opens search and the Contents tree. */
export function ContentsBar({ current, children }: { current: string | null; children: (close: () => void) => ReactNode }) {
  const { t } = useI18n(), N = t.artifacts.native;
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) setOpen(false); };
    // Esc closes the bar only: it never also leaves the reading (the Library's own Esc).
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape') { event.stopPropagation(); event.preventDefault(); setOpen(false); } };
    window.addEventListener('pointerdown', away);
    window.addEventListener('keydown', key, true);
    return () => { window.removeEventListener('pointerdown', away); window.removeEventListener('keydown', key, true); };
  }, [open]);
  return (
    <div ref={root} className={`ndoc-cbar${open ? ' is-open' : ''}`} data-search-skip>
      <button type="button" className="ndoc-cbar__line" aria-expanded={open} onClick={() => setOpen(value => !value)}>
        <ListTree size={15} aria-hidden="true" />
        <b>{N.contents}</b>
        {current && <span className="ndoc-cbar__here">· {current}</span>}
        <ChevronDown size={15} aria-hidden="true" className="ndoc-cbar__chev" />
      </button>
      {open && <div className="ndoc-cbar__panel">{children(() => setOpen(false))}</div>}
    </div>
  );
}

/** "Edited by Tutor · 16 Nov" above a section's heading. #608: he writes in the text itself, there is no Edit button. */
export function SectionMark({ edit }: { edit: SectionEdit | undefined }) {
  const { t, f } = useI18n(), N = t.artifacts.native;
  const nameOf = useCreatorName();
  if (!edit) return null;
  const day = f.shortDay(parisDay(edit.at) ?? edit.at.slice(0, 10));
  const who = edit.owner ? N.editedByYou(day) : N.editedBy((edit.by && nameOf(edit.by)) || N.someAgent, day);
  return (
    <div className="ndoc-edited" data-search-skip>
      <span className="ndoc-edited__who" title={f.fullDateTime(edit.at)}>{who}</span>
    </div>
  );
}

function reducedMotion() {
  return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
}
