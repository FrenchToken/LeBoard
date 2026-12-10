import { boardTimezone } from '../../shared/board-settings';
import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import { ArrowUpRight, Link2 } from 'lucide-react';
import { api } from '../api';
import { Link, navigate, paths, previousLocation } from '../router';
import { useResource } from '../lib/hooks';
import { useCatalogue } from '../lib/catalogue';
import { usePrivacy, usePrivateText } from '../lib/privacy';
import { useUi } from '../state/ui';
import { indexText, rangeOf } from '../lib/textAnchor';
import { useDocumentNotes } from '../lib/useDocumentNotes';
import { NotesMargin, SelectionBar, useNotes, type PageNotesState } from '../components/PageNotes';
import { PersonalLoading } from '../components/Personal';
import { openLibraryOnTopic } from '../lib/artifactLibrary';
import { NO_TOPIC, topicLabel } from '../../shared/artifact-library';
import { AUTHORITY_WORD, normalizeContext, normalizeQuote, sourceTarget, type SourceBlock, type SourceClaim, type SourceDetail, type SourceTarget } from '../../shared/sources';
import type { NoteSelector } from '../../shared/page-notes';
import '../styles/page-notes.css';
import '../styles/sources.css';

/*
 * The raw source reader (#157). Owner reads a source he gave in reading typography, highlights and comments on it (his
 * notes, also those the Tutor entered for him before this reader existed), asks the Tutor about a passage, and sees
 * the Tutor's claims as quiet marks in the margin. A citation on a concept page (`/sources/<id>#q=…` or `#claim=…`)
 * opens here with the passage centred and highlighted, and Back returns to that page. The text is the version kept on
 * this Mac; it is never published.
 */

const day = (iso: string | null) => {
  if (!iso) return null;
  const at = Date.parse(iso.length === 10 ? `${iso}T12:00:00Z` : iso);
  return Number.isFinite(at) ? new Date(at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: boardTimezone() }) : iso;
};
const KIND_WORD: Record<string, string> = { video: 'Video transcript', post: 'Article', gist: 'Gist', paper: 'Paper', page: 'Web page', note: 'Note' };
const REMARK_WORD: Record<string, string> = {
  'good-to-know': 'Good to know', suspicious: 'Suspicious', 'counter-argument': 'Counter-argument', controversial: 'Controversial',
  'partly-true': 'Partly true', evolution: 'Changed since', disagreement: 'Disagreement', trend: 'Trend',
};

/** The library opened on one topic (or on "To file"), like a click on the topic there. The filter lasts this visit only. */
function openLibraryOn(topic: string) {
  openLibraryOnTopic(topic);
  navigate(paths.library());
}

/** The address's passage, kept in step with the hash: a citation, a claim mark or a thread link. */
function useHashTarget(): [SourceTarget, (target: SourceTarget, hash: string) => void] {
  const [target, setTarget] = useState<SourceTarget>(() => sourceTarget(window.location.hash));
  useEffect(() => {
    const read = () => setTarget(sourceTarget(window.location.hash));
    window.addEventListener('hashchange', read); window.addEventListener('popstate', read); window.addEventListener('master-board:navigate', read);
    return () => { window.removeEventListener('hashchange', read); window.removeEventListener('popstate', read); window.removeEventListener('master-board:navigate', read); };
  }, []);
  const set = useCallback((next: SourceTarget, hash: string) => {
    window.history.replaceState(window.history.state, '', `${window.location.pathname}${window.location.search}${hash}`);
    setTarget(next);
  }, []);
  return [target, set];
}

export function SourceReader({ id }: { id: string }) {
  const detail = useResource(`source:${id}`, (_, signal) => api.source(id, signal));
  // Captured once: the page he came from, for Back.
  const [from] = useState(() => previousLocation());
  if (!detail.data && !detail.error) return <PersonalLoading />;
  if (!detail.data) {
    const missing = detail.error?.status === 404;
    return <div className="view srcr"><Bar from={from} topics={[]} /><div className="srcr__empty" role="alert">
      <p>{missing ? 'This source is not on this Mac.' : 'The source could not be read.'}</p>
      {!missing && <button type="button" className="srcr__text-button" onClick={detail.refresh}>Try again</button>}
    </div></div>;
  }
  return <Reader detail={detail.data} from={from} />;
}

function Bar({ from, topics }: { from: string | null; topics: string[] }) {
  const { openDialog } = useUi();
  const catalogue = useCatalogue();
  const back = useMemo(() => {
    if (!from) return null;
    const path = new URL(from, 'http://board.local').pathname;
    const entry = catalogue.data?.entries.find(item => !item.private && new URL(item.url, 'http://board.local').pathname === path);
    return { label: entry ? `Back to ${entry.title}` : path.startsWith('/sources/') ? 'Back to the other source' : 'Back', to: from };
  }, [from, catalogue.data]);
  return <nav className="srcr__bar" aria-label="Source">
    {back && <button type="button" className="srcr__back" onClick={() => { if (window.history.length > 1) window.history.back(); else navigate(back.to); }}>‹ {back.label}</button>}
    {back && <span className="srcr__sep" aria-hidden="true">·</span>}
    <span className="srcr__crumbs">
      <Link to={paths.library()}>Library</Link><span aria-hidden="true">›</span>
      {topics.length ? <button type="button" onClick={() => openLibraryOn(topics[0])}>{topicLabel(topics[0])}</button> : <button type="button" onClick={() => openLibraryOn(NO_TOPIC)}>To file</button>}
      <span aria-hidden="true">›</span><span className="srcr__here">Source</span>
    </span>
    <span className="srcr__spacer" />
    <button type="button" className="srcr__add" onClick={() => openDialog({ kind: 'source' })}><Link2 size={15} aria-hidden="true" />Add source</button>
  </nav>;
}

function Reader({ detail, from }: { detail: SourceDetail; from: string | null }) {
  const { source } = detail;
  const privacy = usePrivacy();
  const privateText = usePrivateText([source.title, source.author, source.url]);
  if (detail.masked || privateText.masked || (source.private && privacy.observer)) {
    return <div className="view srcr"><Bar from={from} topics={[]} /><div className="srcr__empty" role="status">
      <p>Private source. Its text stays hidden{privacy.observer ? ' in observer mode' : '. Show it from Today with “Show private”'}.</p>
    </div></div>;
  }
  return <Readable detail={detail} from={from} />;
}

function Readable({ detail, from }: { detail: SourceDetail; from: string | null }) {
  const { source, blocks } = detail;
  const scroller = useRef<HTMLDivElement>(null), layout = useRef<HTMLDivElement>(null), article = useRef<HTMLElement>(null);
  const notes = useNotes({ store: 'source', id: source.id, revision: source.current ?? '0'.repeat(64) });
  useDocumentNotes(notes, article, layout);
  const [target, setTarget] = useHashTarget();
  const width = useWidth(layout);
  const wide = width >= 980;
  const marks = useMarks({ article, layout, scroller, claims: detail.claims, target, notes, ready: Boolean(blocks?.length) });
  const showClaim = (claim: SourceClaim) => setTarget({ claim: claim.claimId }, `#claim=${encodeURIComponent(claim.claimId)}`);
  const changed = Object.values(detail.anchors).filter(state => state === 'changed').length;
  return <div className="view srcr" data-source={source.id}>
    <Bar from={from} topics={source.topics} />
    <div ref={scroller} className="srcr__scroll ndoc-view">
      <div className="srcr__page">
        <header className="srcr__head">
          <p className="srcr__layer">Source · raw copy on this Mac · {KIND_WORD[source.kind] ?? source.kind}</p>
          <h1>{source.title}</h1>
          <p className="srcr__meta">
            {source.author && <><b>{source.author}</b><span aria-hidden="true"> · </span></>}
            {source.published && <>published <b>{day(source.published)}</b><span aria-hidden="true"> · </span></>}
            {source.captured && <>captured {day(source.captured)}<span aria-hidden="true"> · </span></>}
            {source.authority && <><b className="srcr__weight">{AUTHORITY_WORD[source.authority]}</b><span aria-hidden="true"> · </span></>}
            {source.url && <a className="srcr__original" href={source.url} target="_blank" rel="noreferrer noopener">Original<ArrowUpRight size={14} aria-hidden="true" /></a>}
            {source.versions > 1 && <><span aria-hidden="true"> · </span>{source.versions} versions</>}
          </p>
          <Relations detail={detail} onClaim={showClaim} />
          {marks.target === 'missing' && <p className="srcr__notice" role="status">Passage changed: the cited passage is not in this version of the source.</p>}
          {changed > 0 && <p className="srcr__notice srcr__notice--quiet">{changed === 1 ? 'One of your notes is' : `${changed} of your notes are`} on a passage this version changed. {changed === 1 ? 'It is' : 'They are'} listed at the top of your notes.</p>}
        </header>
        <div ref={layout} className={`srcr__layout${wide ? ' is-wide' : ' is-stacked'}`}>
          <div className="srcr__gutter" data-note-skip aria-label="The Tutor's claims">
            {wide && detail.claims.filter(claim => marks.claimTops[claim.claimId] !== undefined).map(claim => (
              <button type="button" key={claim.claimId} className={`srcr__claim-mark${target.claim === claim.claimId ? ' is-on' : ''}`} style={{ top: marks.claimTops[claim.claimId] }}
                title={`Claim ${claim.claimId}: ${claim.quote}`} aria-label={`Claim ${claim.claimId}`} onClick={() => showClaim(claim)}>{claim.claimId}</button>
            ))}
          </div>
          <article ref={article} className="srcr__article" aria-label="Source text">
            {blocks ? <Blocks blocks={blocks} /> : <p className="srcr__missing">{detail.format === 'pdf' ? 'This version is a PDF: its text is not read here. Open the original.' : 'This version’s text is not on this Mac.'}</p>}
          </article>
          <SelectionBar state={notes} stacked={!wide} />
          <NotesMargin state={notes} stacked={!wide} />
        </div>
      </div>
    </div>
  </div>;
}

/** Cited by, connected by you, the Tutor's notes and claims: the source's place in the wiki, above its text. */
const PRIVATE_LINE = 'Private. Show it from Today with “Show private”.';

function Relations({ detail, onClaim }: { detail: SourceDetail; onClaim: (claim: SourceClaim) => void }) {
  // A remark or a connection that touches a private source stays masked until he reveals private text (lib/privacy).
  const { reveal, found } = usePrivacy();
  const anyPrivate = detail.remarks.some(remark => remark.private) || detail.connections.some(connection => connection.private);
  useEffect(() => { if (anyPrivate) found(); }, [anyPrivate, found]);
  const out = detail.connections.filter(connection => connection.direction === 'out'), into = detail.connections.filter(connection => connection.direction === 'in');
  const connected = [...out, ...into];
  const rows: ReactNode[] = [];
  if (detail.citedBy.length) rows.push(<div key="cited" className="srcr__rel"><h2>Cited by</h2><ul>{detail.citedBy.map(cite => <li key={`${cite.store}:${cite.id}`}>
    <Link to={cite.url}>{cite.title}</Link><span className="srcr__count">{cite.passages === 1 ? '1 passage' : `${cite.passages} passages`}</span></li>)}</ul></div>);
  if (connected.length) rows.push(<div key="connected" className="srcr__rel"><h2>Connected by you</h2><ul>{connected.map(connection => connection.private && !reveal
    ? <li key={`${connection.direction}:${connection.noteId}`} className="srcr__private">{PRIVATE_LINE}</li>
    : <li key={`${connection.direction}:${connection.noteId}:${connection.sourceId}`}>
    <span className="srcr__dir" aria-label={connection.direction === 'out' ? 'Your note here links' : 'Your note there links here'}>{connection.direction === 'out' ? '→' : '←'}</span>
    <Link to={connection.direction === 'out' ? paths.source(connection.sourceId) : paths.source(connection.sourceId, { note: connection.noteId })}>{connection.title ?? connection.sourceId}</Link>
    {connection.why && <span className="srcr__why">{connection.why}</span>}</li>)}</ul></div>);
  if (detail.remarks.length) rows.push(<div key="remarks" className="srcr__rel"><h2>The Tutor’s notes</h2><ul>{detail.remarks.map(remark => remark.private && !reveal
    ? <li key={`${remark.from}:${remark.noteId}`} className="srcr__private">{PRIVATE_LINE}</li>
    : <li key={`${remark.from}:${remark.noteId}`} className="srcr__remark">
    <span className="srcr__kind">{REMARK_WORD[remark.kind] ?? remark.kind}{remark.status === 'resolved' ? ' · resolved' : ''}</span>
    <span>{remark.text}</span>
    {remark.sources.length > 0 && <span className="srcr__also">With {remark.sources.map((other, index) => <Fragment key={other.id}>{index > 0 && ', '}<Link to={paths.source(other.id)}>{other.title ?? other.id}</Link></Fragment>)}</span>}
  </li>)}</ul></div>);
  return <>
    {rows.length > 0 && <section className="srcr__rels" aria-label="This source in the wiki">{rows}</section>}
    {detail.claims.length > 0 && <details className="srcr__claims">
      <summary>{detail.claims.length === 1 ? '1 claim' : `${detail.claims.length} claims`} by the Tutor</summary>
      <ol>{detail.claims.map(claim => <li key={claim.claimId}>
        <button type="button" onClick={() => onClaim(claim)} disabled={!claim.found}><span className="srcr__cid">{claim.claimId}</span>{claim.quote}</button>
        <span className="srcr__claim-meta">{[claim.kind, claim.speaker, claim.locator, claim.found ? null : 'passage changed'].filter(Boolean).join(' · ')}</span>
      </li>)}</ol>
    </details>}
  </>;
}

function Inline({ block }: { block: SourceBlock }) {
  return <>{block.parts.map((part, index) => part.href ? <a key={index} href={part.href} target="_blank" rel="noreferrer noopener">{part.text}</a>
    : part.strong ? <strong key={index}>{part.text}</strong> : part.code ? <code key={index}>{part.text}</code> : <Fragment key={index}>{part.text}</Fragment>)}</>;
}

/** The version's blocks; consecutive list items share one list. */
function Blocks({ blocks }: { blocks: SourceBlock[] }) {
  const out: ReactNode[] = [];
  for (let i = 0; i < blocks.length; i += 1) {
    const block = blocks[i];
    if (block.kind === 'item') {
      const items: SourceBlock[] = [];
      while (i < blocks.length && blocks[i].kind === 'item') items.push(blocks[i++]);
      i -= 1;
      out.push(<ul key={i}>{items.map((item, n) => <li key={n}><Inline block={item} /></li>)}</ul>);
    } else if (block.kind === 'heading') {
      const level = block.level ?? 2;
      out.push(level <= 2 ? <h2 key={i}><Inline block={block} /></h2> : level === 3 ? <h3 key={i}><Inline block={block} /></h3> : <h4 key={i}><Inline block={block} /></h4>);
    } else if (block.kind === 'quote') out.push(<blockquote key={i}><Inline block={block} /></blockquote>);
    else if (block.kind === 'code') out.push(<pre key={i}><code>{block.parts[0]?.text}</code></pre>);
    else out.push(<p key={i}><Inline block={block} /></p>);
  }
  return <>{out}</>;
}

function useWidth(ref: RefObject<HTMLElement | null>): number {
  const [width, setWidth] = useState(() => ref.current?.getBoundingClientRect().width ?? window.innerWidth);
  useLayoutEffect(() => {
    const element = ref.current; if (!element) return;
    const observer = new ResizeObserver(() => setWidth(element.getBoundingClientRect().width));
    observer.observe(element);
    setWidth(element.getBoundingClientRect().width);
    return () => observer.disconnect();
  }, [ref]);
  return width;
}

/** The passage a target names: a quote (with its prefix), a claim, or one of his notes. */
function selectorOf(target: SourceTarget, claims: SourceClaim[], notes: PageNotesState): NoteSelector | null {
  if (target.q) { const prefix = normalizeContext(target.p, 'prefix'); return { exact: normalizeQuote(target.q), ...(prefix ? { prefix } : {}) }; }
  if (target.claim) return claims.find(claim => claim.claimId === target.claim)?.selector ?? null;
  if (target.note) return notes.notes.find(note => note.id === target.note)?.anchor?.selector ?? null;
  return null;
}

const CLAIM = 'mb-source-claim', TARGET = 'mb-source-target';

/**
 * Paints the Tutor's claims (quiet) and the cited passage (the accent), reports each claim's top for its margin mark,
 * and centres the cited passage once per target. Ranges are painted, React's text is never changed.
 */
function useMarks({ article, layout, scroller, claims, target, notes, ready }: {
  article: RefObject<HTMLElement | null>; layout: RefObject<HTMLDivElement | null>; scroller: RefObject<HTMLDivElement | null>;
  claims: SourceClaim[]; target: SourceTarget; notes: PageNotesState; ready: boolean;
}) {
  const [claimTops, setClaimTops] = useState<Record<string, number>>({});
  const [state, setState] = useState<'found' | 'missing' | null>(null);
  const centred = useRef<string | null>(null);
  const key = JSON.stringify(target);
  const selector = selectorOf(target, claims, notes);
  const selectorKey = JSON.stringify(selector);
  useEffect(() => {
    const root = article.current, stage = layout.current;
    if (!root || !stage || !ready) return;
    let frame = 0;
    const paint = () => {
      frame = 0;
      const index = indexText(root), origin = stage.getBoundingClientRect().top, tops: Record<string, number> = {}, ranges: Range[] = [];
      for (const claim of claims) {
        const range = rangeOf(index, claim.selector);
        if (!range || !range.getClientRects().length) continue;
        ranges.push(range);
        tops[claim.claimId] = Math.round(range.getBoundingClientRect().top - origin);
      }
      setClaimTops(current => JSON.stringify(current) === JSON.stringify(tops) ? current : tops);
      const passage = selector ? rangeOf(index, selector) : null;
      if (CSS.highlights && typeof Highlight !== 'undefined') {
        CSS.highlights.set(CLAIM, new Highlight(...ranges));
        // The cited passage paints over his own highlight of the same words.
        if (passage) { const mark = new Highlight(passage); mark.priority = 2; CSS.highlights.set(TARGET, mark); } else CSS.highlights.delete(TARGET);
      }
      setState(selector ? passage ? 'found' : (target.note ? null : 'missing') : null);
      // Centre the passage once per target: later layout changes never move his reading.
      if (passage && centred.current !== key && scroller.current) {
        centred.current = key;
        const box = scroller.current.getBoundingClientRect(), rect = passage.getBoundingClientRect();
        const middle = rect.height > box.height * .6 ? rect.top - box.top - 96 : rect.top + rect.height / 2 - (box.top + box.height / 2);
        scroller.current.scrollTop += middle;
      }
    };
    const later = () => { if (!frame) frame = requestAnimationFrame(paint); };
    const observer = new ResizeObserver(later);
    observer.observe(root); observer.observe(stage);
    paint();
    return () => { cancelAnimationFrame(frame); observer.disconnect(); };
  }, [article, layout, scroller, claims, key, selectorKey, ready]);
  useEffect(() => () => { if (CSS.highlights) { CSS.highlights.delete(CLAIM); CSS.highlights.delete(TARGET); } }, []);
  return { claimTops, target: state };
}
