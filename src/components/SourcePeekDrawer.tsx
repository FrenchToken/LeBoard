import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import {
  CONVERSATION_DEFAULT_WINDOW,
  CONVERSATION_MAX_WINDOW,
  highlightQuoteParts,
  sourcePeekLabel,
  type JsonlRow,
  type SourcePeekArtifact,
  type SourcePeekBlock,
  type SourcePeekConversation,
  type SourcePeekFile,
  type SourcePeekPage,
  type SourcePeekPdf,
  type SourcePeekRequest,
  type SourcePeekResponse,
  type SourcePeekSource,
  type SourcePeekWeb,
} from '../../shared/source-peek';
import { api, isAbort, toFailure } from '../api';
import { useI18n } from '../i18n';
import { Link } from '../router';
import { Markdown } from './Markdown';

/*
 * Lot 2 Source Peek: a click on a citation opens the cited object over the card, without leaving it. A file shows
 * its numbered lines scrolled to the cited line; a JSONL dataset shows readable records (or the raw lines); a CSV/TSV
 * file shows its table (or the raw lines); a PDF opens at its cited page; a conversation shows the turns around the
 * cited message, with more on demand; a document, a Board page and a captured source show their blocks with the cited
 * section lit and the exact passage marked; a web address not yet captured shows the passage and captures in one click.
 * Escape, the backdrop and the close button close it, and focus returns to the citation.
 */

type Fr = boolean;
type DataMode = 'formatted' | 'raw';
const MORE_STEP = 6;

const requestKey = (req: SourcePeekRequest) => JSON.stringify(req);

function titleOf(data: SourcePeekResponse | null, fr: Fr): string {
  if (!data) return fr ? 'Source' : 'Source';
  switch (data.kind) {
    case 'file': return data.name;
    case 'conversation': return fr ? 'Conversation' : 'Conversation';
    case 'web': return data.title ?? data.host;
    default: return data.title;
  }
}

const SourcePeekContext = createContext<((request: SourcePeekRequest) => void) | null>(null);

export function SourcePeekProvider({ children }: { children: ReactNode }) {
  const [request, open] = useState<SourcePeekRequest | null>(null);
  return <SourcePeekContext.Provider value={open}>
    {children}{request && <SourcePeekDrawer request={request} onClose={() => open(null)} />}
  </SourcePeekContext.Provider>;
}

export function useSourcePeek() {
  const open = useContext(SourcePeekContext);
  const [request, setRequest] = useState<SourcePeekRequest | null>(null);
  return { open: open ?? setRequest, drawer: !open && request ? <SourcePeekDrawer request={request} onClose={() => setRequest(null)} /> : null };
}

export function SourcePeekDrawer({ request, onClose }: { request: SourcePeekRequest; onClose: () => void }) {
  const { t } = useI18n();
  const fr: Fr = t.locale === 'fr';
  const [current, setCurrent] = useState<SourcePeekRequest>(request);
  const [data, setData] = useState<SourcePeekResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const panel = useRef<HTMLDivElement>(null);
  const opener = useRef<Element | null>(null);

  // A new citation from the parent starts over.
  const incoming = requestKey(request);
  useEffect(() => { setCurrent(request); setData(null); setError(null); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [incoming]);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    api.sourcePeek(current, controller.signal)
      .then(peek => { setData(peek); setLoading(false); })
      .catch(failure => {
        if (isAbort(failure)) return;
        const f = toFailure(failure);
        setError(f.status === 404 ? (fr ? 'Introuvable : cette source n’existe pas ou plus.' : 'Not found: this source does not exist, or no longer does.')
          : f.status === 403 ? (fr ? 'Cette source est hors des dossiers que le Board peut lire.' : 'This source is outside the folders the Board may read.')
          : f.status === 413 ? (fr ? 'Fichier trop gros pour un aperçu rapide.' : 'File too large for a quick look.')
          : f.status === 400 ? (fr ? 'Citation non valable : seules les adresses http et https s’ouvrent ici.' : 'Invalid citation: only http and https addresses open here.')
          : f.message);
        setLoading(false);
      });
    return () => controller.abort();
  }, [requestKey(current), fr]); // eslint-disable-line react-hooks/exhaustive-deps

  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    opener.current = document.activeElement;
    panel.current?.focus();
    const key = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      event.preventDefault();
      event.stopPropagation();
      close.current();
    };
    window.addEventListener('keydown', key, true);
    return () => {
      window.removeEventListener('keydown', key, true);
      if (opener.current instanceof HTMLElement) opener.current.focus();
    };
  }, []);

  const title = titleOf(data, fr);

  return createPortal(
    <div className="sp-layer" onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}>
      <div ref={panel} className="sp-panel" role="dialog" aria-modal="true" aria-label={fr ? `Aperçu de la source : ${title}` : `Source preview: ${title}`} tabIndex={-1}>
        <header className="sp-head">
          <div className="sp-head__title">
            <span className="sp-head__kind">{sourcePeekLabel(current, fr)}</span>
            <strong className="sp-head__name">{title}</strong>
            {data?.kind === 'file' && <span className="sp-head__path" title={data.path}>{data.path}</span>}
            {data?.kind === 'pdf' && data.path && <span className="sp-head__path" title={data.path}>{data.path}</span>}
          </div>
          <button type="button" className="sp-close" onClick={onClose} aria-label={fr ? 'Fermer l’aperçu' : 'Close preview'}>×</button>
        </header>
        <div className="sp-body" aria-busy={loading}>
          {error ? <p className="sp-status" role="alert">{error}</p>
            : !data ? <p className="sp-status" role="status">{fr ? 'Chargement…' : 'Loading…'}</p>
            : <PeekBody data={data} fr={fr} loading={loading} request={current} onRequest={setCurrent} onClose={onClose} />}
        </div>
      </div>
    </div>,
    document.body,
  );
}

function PeekBody({ data, fr, loading, request, onRequest, onClose }: {
  data: SourcePeekResponse; fr: Fr; loading: boolean; request: SourcePeekRequest; onRequest: (req: SourcePeekRequest) => void; onClose: () => void;
}) {
  switch (data.kind) {
    case 'file': return <FilePeek data={data} fr={fr} />;
    case 'conversation': return <ConversationPeek data={data} fr={fr} loading={loading} request={request as Extract<SourcePeekRequest, { kind: 'conversation' }>} onMore={onRequest} />;
    case 'artifact': return <ArtifactPeek data={data} />;
    case 'pdf': return <PdfPeek data={data} fr={fr} onClose={onClose} />;
    case 'page': return <PagePeek data={data} fr={fr} onClose={onClose} />;
    case 'source': return <SourcePeekView data={data} fr={fr} onClose={onClose} />;
    case 'web': return <WebPeek data={data} fr={fr} onOpen={onRequest} />;
  }
}

/** The cited passage, each exact occurrence wrapped in a mark. */
function QuoteText({ text, quote }: { text: string; quote?: string }) {
  if (!quote) return <>{text}</>;
  return <>{highlightQuoteParts(text, quote).map((part, i) => part.hit ? <mark key={i} className="source-peek__mark">{part.text}</mark> : <span key={i}>{part.text}</span>)}</>;
}

/**
 * Once per `key`, scrolls the cited place to the middle of the drawer: the marked passage inside the focused element,
 * else the focused element, else the first marked passage.
 */
function useFocusScroll(root: RefObject<HTMLElement | null>, key: string) {
  const done = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (done.current === key || !root.current) return;
    const el = root.current.querySelector<HTMLElement>('[data-peek-focus="true"] mark.source-peek__mark')
      ?? root.current.querySelector<HTMLElement>('[data-peek-focus="true"]')
      ?? root.current.querySelector<HTMLElement>('mark.source-peek__mark');
    if (!el) return;
    done.current = key;
    el.scrollIntoView?.({ block: 'center' });
  });
}

const inFocus = (line: number, data: SourcePeekFile) =>
  data.focusStart !== undefined && line >= data.focusStart && line <= (data.focusEnd ?? data.focusStart);

function rangeLabel(from: number, to: number, total: number, fr: Fr) {
  if (!total) return fr ? 'Fichier vide' : 'Empty file';
  return fr ? `Lignes ${from}–${to} sur ${total}` : `Lines ${from}–${to} of ${total}`;
}

function FilePeek({ data, fr }: { data: SourcePeekFile; fr: Fr }) {
  const [mode, setMode] = useState<DataMode>('formatted');
  const root = useRef<HTMLDivElement>(null);
  const showRows = data.isJsonl && mode === 'formatted' && !!data.jsonlRows;
  const showTable = !!data.isTable && mode === 'formatted' && !!data.csvRows;
  useFocusScroll(root, `${data.path}:${data.focusStart ?? 0}:${mode}`);
  const rows = data.jsonlRows ?? [];
  const records = data.csvRows ?? [];
  const range = showRows
    ? rangeLabel(rows[0]?.line ?? 0, rows[rows.length - 1]?.line ?? 0, data.totalLines, fr)
    : showTable ? rangeLabel(records[0]?.line ?? 0, records[records.length - 1]?.line ?? 0, data.totalLines, fr)
    : rangeLabel(data.startLine, data.endLine, data.totalLines, fr);
  let marked = false;
  const focusOnce = (focus: boolean) => {
    if (!focus || marked) return undefined;
    marked = true;
    return 'true' as const;
  };
  const table = data.isTable ? (data.name.toLowerCase().endsWith('.csv') ? 'CSV' : 'TSV') : null;
  return <div ref={root}>
    <div className="sp-bar">
      <span className="sp-bar__count">{range}{data.truncated ? (fr ? ' · aperçu partiel' : ' · partial view') : ''}</span>
      {(data.isJsonl || data.isTable) && <div className="sp-toggle" role="group" aria-label={fr ? 'Affichage du dataset' : 'Dataset view'}>
        <button type="button" aria-pressed={mode === 'formatted'} onClick={() => setMode('formatted')}>{table ? (fr ? 'Tableau' : 'Table') : (fr ? 'Formaté' : 'Formatted')}</button>
        <button type="button" aria-pressed={mode === 'raw'} onClick={() => setMode('raw')}>{table ? (fr ? `${table} brut` : `Raw ${table}`) : (fr ? 'JSONL brut' : 'Raw JSONL')}</button>
      </div>}
    </div>
    {showRows
      ? <ol className="sp-records">{rows.map(row => {
          const focus = inFocus(row.line, data);
          return <li key={row.line} data-peek-focus={focusOnce(focus)} className={`sp-record${focus ? ' is-focus' : ''}${row.parseError ? ' is-error' : ''}`} aria-current={focus ? 'true' : undefined}>
            <header className="sp-record__head"><span className="sp-record__num">#{row.line}</span>
              {row.parseError && <span className="sp-record__error">{fr ? 'Ligne non lisible en JSON' : 'Not valid JSON'} · {row.parseError}</span>}</header>
            <JsonlRecord row={row} />
          </li>;
        })}</ol>
      : showTable
      ? <div className="sp-table-wrap"><table className="sp-table">
          <thead><tr><th scope="col" aria-label={fr ? 'Enregistrement' : 'Record'}>#</th>{(data.csvHeaders ?? []).map((name, i) => <th key={i} scope="col">{name}</th>)}</tr></thead>
          <tbody>{records.map(record => {
            const focus = inFocus(record.line, data);
            const width = Math.max(record.cells.length, data.csvHeaders?.length ?? 0);
            return <tr key={record.line} data-peek-focus={focusOnce(focus)} className={focus ? 'is-focus' : undefined} aria-current={focus ? 'true' : undefined}>
              <th scope="row" title={fr ? `Ligne ${record.line} du fichier` : `File line ${record.line}`}>{record.line - 1}</th>
              {Array.from({ length: width }, (_, i) => <td key={i}><QuoteText text={record.cells[i] ?? ''} quote={data.quote} /></td>)}
            </tr>;
          })}</tbody>
        </table></div>
      : <ol className="sp-lines" aria-label={fr ? 'Lignes du fichier' : 'File lines'}>{data.lines.map(line => {
          const focus = inFocus(line.line, data);
          return <li key={line.line} data-peek-focus={focusOnce(focus)} className={`sp-line${focus ? ' is-focus' : ''}`} aria-current={focus ? 'true' : undefined}>
            <span className="sp-line__num" aria-hidden="true">{line.line}</span><code className="sp-line__text">{line.text ? <QuoteText text={line.text} quote={data.quote} /> : ' '}</code>
          </li>;
        })}</ol>}
  </div>;
}

function JsonlRecord({ row }: { row: JsonlRow }) {
  if (row.parseError) return <pre className="sp-record__raw">{row.raw}</pre>;
  const data = row.data;
  if (!data || typeof data !== 'object' || Array.isArray(data)) return <pre className="sp-record__raw">{JSON.stringify(data, null, 2)}</pre>;
  return <dl className="sp-kv">{Object.entries(data as Record<string, unknown>).map(([key, value]) =>
    <div key={key} className="sp-kv__row"><dt className="sp-kv__key">{key}</dt><dd className="sp-kv__value"><JsonValue value={value} /></dd></div>)}</dl>;
}

function JsonValue({ value }: { value: unknown }): ReactNode {
  if (value === null) return <span className="sp-v sp-v--lit">null</span>;
  if (typeof value === 'string') return <span className="sp-v sp-v--str">{value}</span>;
  if (typeof value === 'number' || typeof value === 'boolean') return <span className="sp-v sp-v--lit">{String(value)}</span>;
  return <pre className="sp-v sp-v--json">{JSON.stringify(value, null, 2)}</pre>;
}

function ConversationPeek({ data, fr, loading, request, onMore }: {
  data: SourcePeekConversation; fr: Fr; loading: boolean;
  request: Extract<SourcePeekRequest, { kind: 'conversation' }>; onMore: (req: SourcePeekRequest) => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  useFocusScroll(root, `${data.sessionId}:${data.messageId}`);
  const before = request.before ?? CONVERSATION_DEFAULT_WINDOW, after = request.after ?? CONVERSATION_DEFAULT_WINDOW;
  const more = (side: 'before' | 'after') => onMore({ ...request, [side]: Math.min(CONVERSATION_MAX_WINDOW, (side === 'before' ? before : after) + MORE_STEP) });
  return <div ref={root}>
    {data.hasMoreBefore && before < CONVERSATION_MAX_WINDOW &&
      <button type="button" className="sp-more" disabled={loading} onClick={() => more('before')}>{loading ? (fr ? 'Chargement…' : 'Loading…') : (fr ? '↑ Charger plus avant' : '↑ Load earlier')}</button>}
    <ol className="sp-turns">{data.turns.map(turn => {
      const focus = turn.highlight === 'focus';
      return <li key={turn.id} data-peek-focus={focus ? 'true' : undefined} className={`sp-turn${focus ? ' is-focus' : ''}`} aria-current={focus ? 'true' : undefined}>
        <div className="sp-turn__meta"><strong>{turn.speaker}</strong>{turn.at && <time dateTime={turn.at}>{formatAt(turn.at, fr)}</time>}</div>
        <p className="sp-turn__text">{turn.text}</p>
      </li>;
    })}</ol>
    {data.hasMoreAfter && after < CONVERSATION_MAX_WINDOW &&
      <button type="button" className="sp-more" disabled={loading} onClick={() => more('after')}>{loading ? (fr ? 'Chargement…' : 'Loading…') : (fr ? '↓ Charger plus après' : '↓ Load later')}</button>}
  </div>;
}

function formatAt(at: string, fr: Fr) {
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return at;
  return date.toLocaleString(fr ? 'fr-FR' : 'en-GB', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
}

function ArtifactPeek({ data }: { data: SourcePeekArtifact }) {
  const root = useRef<HTMLDivElement>(null);
  useFocusScroll(root, `${data.id}:${data.sectionId ?? ''}:${data.quote ?? ''}`);
  return <div ref={root}><Blocks blocks={data.blocks} quote={data.quote} markdown /></div>;
}

/**
 * Readable blocks: the cited section lit, the block with the passage focused and the passage marked. The scroll goes
 * to the passage's block, else to the first block of the section. `markdown`: a block without the passage renders its
 * Markdown (a document's own blocks); otherwise it is plain text (a page or a source, already read as text).
 */
function Blocks({ blocks, quote, markdown = false }: { blocks: SourcePeekBlock[]; quote?: string; markdown?: boolean }) {
  const target = blocks.findIndex(block => block.focus) >= 0 ? blocks.findIndex(block => block.focus) : blocks.findIndex(block => block.highlight);
  return <div className="sp-doc">{blocks.map((block, i) => {
    const cls = `sp-block sp-block--${block.kind}${block.highlight ? ' is-focus' : ''}${block.focus ? ' is-passage' : ''}`;
    const focus = i === target ? 'true' : undefined;
    const body = block.focus || (quote && !markdown) ? <QuoteText text={block.text} quote={quote} /> : markdown ? null : block.text;
    if (block.kind === 'heading') return <h3 key={block.id ?? i} data-peek-focus={focus} className={cls} data-level={block.level}>{body ?? block.text}</h3>;
    if (block.kind === 'code') return <pre key={block.id ?? i} data-peek-focus={focus} className={cls}>{body ?? block.text}</pre>;
    if (block.kind === 'quote') return <blockquote key={block.id ?? i} data-peek-focus={focus} className={cls}>{body ?? block.text}</blockquote>;
    if (body === null) return <div key={block.id ?? i} data-peek-focus={focus} className={cls}><Markdown text={block.text} /></div>;
    return <p key={block.id ?? i} data-peek-focus={focus} className={cls}>{block.kind === 'item' && <span aria-hidden="true">• </span>}{body}</p>;
  })}</div>;
}

/** The cited passage as a callout: where the reader looks first. */
function PassageCallout({ quote, fr, found }: { quote?: string; fr: Fr; found?: boolean }) {
  if (!quote) return null;
  return <figure className="sp-callout">
    <figcaption className="sp-callout__label">{fr ? 'Passage cité' : 'Cited passage'}
      {found === false && <span className="sp-callout__warn"> · {fr ? 'introuvable dans cette version' : 'not found in this version'}</span>}</figcaption>
    <blockquote className="sp-callout__text"><mark className="source-peek__mark">{quote}</mark></blockquote>
  </figure>;
}

/** The PDF bytes, fetched with the Board's action header (the route is owner-only), shown from a blob address. */
function usePdfBlob(url: string, fr: Fr): { src: string | null; error: string | null } {
  const [state, setState] = useState<{ src: string | null; error: string | null }>({ src: null, error: null });
  useEffect(() => {
    const controller = new AbortController();
    let made: string | null = null;
    setState({ src: null, error: null });
    fetch(url, { headers: { 'X-Master-Board-Action': 'local' }, signal: controller.signal, credentials: 'same-origin' })
      .then(async response => {
        if (!response.ok) throw new Error(response.status === 413 ? (fr ? 'PDF trop gros pour un aperçu rapide.' : 'PDF too large for a quick look.')
          : response.status === 403 ? (fr ? 'Ce PDF est hors des dossiers que le Board peut lire.' : 'This PDF is outside the folders the Board may read.')
          : (fr ? 'PDF introuvable.' : 'PDF not found.'));
        made = URL.createObjectURL(new Blob([await response.blob()], { type: 'application/pdf' }));
        setState({ src: made, error: null });
      })
      .catch((failure: unknown) => {
        if (isAbort(failure) || (failure instanceof Error && failure.name === 'AbortError')) return;
        setState({ src: null, error: failure instanceof Error ? failure.message : String(failure) });
      });
    return () => { controller.abort(); if (made) URL.revokeObjectURL(made); };
  }, [url, fr]);
  return state;
}

function PdfPeek({ data, fr, onClose }: { data: SourcePeekPdf; fr: Fr; onClose: () => void }) {
  const { src, error } = usePdfBlob(data.pdfUrl, fr);
  const fragment = data.page ? `#page=${data.page}` : '';
  return <div className="sp-pdf-wrap">
    <div className="sp-bar">
      <span className="sp-bar__count">{data.page ? (fr ? `Page ${data.page}` : `Page ${data.page}`) : (fr ? 'Document PDF' : 'PDF document')}</span>
      <span className="sp-links">
        {data.openUrl && <Link className="sp-link" to={data.openUrl} onClick={onClose}>{fr ? 'Ouvrir dans le Board' : 'Open in the Board'}</Link>}
        {data.sourceUrl && <a className="sp-link" href={data.sourceUrl} target="_blank" rel="noopener noreferrer">{fr ? 'Original' : 'Original'} ↗</a>}
        {src && <a className="sp-link" href={`${src}${fragment}`} target="_blank" rel="noopener">{fr ? 'Ouvrir le PDF' : 'Open the PDF'} ↗</a>}
      </span>
    </div>
    <PassageCallout quote={data.quote} fr={fr} />
    {error ? <p className="sp-status" role="alert">{error}</p>
      : !src ? <p className="sp-status" role="status">{fr ? 'Chargement du PDF…' : 'Loading the PDF…'}</p>
      : <iframe className="source-peek__pdf" src={`${src}${fragment}`} title={data.title} />}
  </div>;
}

function PagePeek({ data, fr, onClose }: { data: SourcePeekPage; fr: Fr; onClose: () => void }) {
  const root = useRef<HTMLDivElement>(null);
  useFocusScroll(root, `${data.id}:${data.version}:${data.section ?? ''}:${data.quote ?? ''}`);
  return <div ref={root}>
    <div className="sp-bar">
      <span className="sp-meta">
        <span className="sp-badge">v{data.version}</span>
        {data.section && <span className={`sp-badge${data.sectionFound === false ? ' is-missing' : ''}`} title={data.sectionFound === false ? (fr ? 'Section absente de cette version' : 'Section not in this version') : undefined}>#{data.section}</span>}
      </span>
      <span className="sp-links"><Link className="sp-link" to={data.openUrl} onClick={onClose}>{fr ? 'Ouvrir la page complète' : 'Open the full page'}</Link></span>
    </div>
    <PassageCallout quote={data.quote} fr={fr} found={data.quoteFound} />
    {data.blocks.length ? <Blocks blocks={data.blocks} quote={data.quote} /> : <p className="sp-status">{fr ? 'Cette page n’a pas de texte lisible.' : 'This page has no readable text.'}</p>}
  </div>;
}

const SOURCE_KIND: Record<string, [string, string]> = {
  video: ['Vidéo', 'Video'], post: ['Article', 'Post'], gist: ['Gist', 'Gist'], paper: ['Article scientifique', 'Paper'], page: ['Page web', 'Web page'], note: ['Note', 'Note'],
};

function SourcePeekView({ data, fr, onClose }: { data: SourcePeekSource; fr: Fr; onClose: () => void }) {
  const root = useRef<HTMLDivElement>(null);
  useFocusScroll(root, `${data.id}:${data.quote ?? ''}:${data.claimId ?? ''}`);
  const kind = SOURCE_KIND[data.sourceKind]?.[fr ? 0 : 1] ?? data.sourceKind;
  return <div ref={root}>
    <div className="sp-bar">
      <span className="sp-meta">
        <span className="sp-badge">{kind}</span>
        {data.author && <span className="sp-meta__author">{data.author}</span>}
      </span>
      <span className="sp-links">
        <Link className="sp-link" to={data.openUrl} onClick={onClose}>{fr ? 'Ouvrir dans le Board' : 'Open in the Board'}</Link>
        {data.url && <a className="sp-link" href={data.url} target="_blank" rel="noopener noreferrer">{fr ? 'Original' : 'Original'} ↗</a>}
      </span>
    </div>
    <PassageCallout quote={data.quote} fr={fr} found={data.quoteFound} />
    {!data.available ? <p className="sp-status">{fr ? 'Le texte de cette source n’est pas sur ce Mac.' : 'This source’s text is not on this Mac.'}</p>
      : data.blocks.length ? <Blocks blocks={data.blocks} quote={data.quote} />
      : <p className="sp-status">{fr ? 'Cette source n’a pas de texte lisible.' : 'This source has no readable text.'}</p>}
  </div>;
}

function WebPeek({ data, fr, onOpen }: { data: SourcePeekWeb; fr: Fr; onOpen: (req: SourcePeekRequest) => void }) {
  const [state, setState] = useState<'idle' | 'busy' | 'error'>('idle');
  const [failure, setFailure] = useState<string | null>(null);
  const capture = async () => {
    setState('busy');
    setFailure(null);
    try {
      const receipt = await api.captureSource(data.url);
      onOpen({ kind: 'source', sourceId: receipt.id, ...(data.quote ? { quote: data.quote } : {}), ...(data.page ? { page: data.page } : {}) });
    } catch (error) {
      setState('error');
      setFailure(toFailure(error).message);
    }
  };
  return <div className="sp-web">
    <div className="sp-bar">
      <span className="sp-meta"><span className="sp-badge">{data.host}</span>{data.page && <span className="sp-badge">{`p. ${data.page}`}</span>}</span>
      <span className="sp-links"><a className="sp-link" href={data.url} target="_blank" rel="noopener noreferrer">{fr ? 'Ouvrir le site' : 'Open the site'} ↗</a></span>
    </div>
    <PassageCallout quote={data.quote} fr={fr} />
    <p className="sp-web__url">{data.url}</p>
    <p className="sp-web__note">{fr ? 'Cette adresse n’est pas encore capturée dans le Board. Une capture garde la page et ouvre ici le passage exact.'
      : 'This address is not captured in the Board yet. A capture keeps the page and opens the exact passage here.'}</p>
    <button type="button" className="sp-capture" disabled={state === 'busy'} onClick={() => { void capture(); }}>
      {state === 'busy' ? (fr ? 'Capture en cours…' : 'Capturing…') : (fr ? 'Capturer & ouvrir le passage exact' : 'Capture & open the exact passage')}
    </button>
    {failure && <p className="sp-status" role="alert">{fr ? `Capture impossible : ${failure}` : `Capture failed: ${failure}`}</p>}
  </div>;
}

/** A compact citation pill. With `onOpen`, the parent owns the drawer; without it, the chip opens its own. */
export function SourceCiteChip({ label, request, onOpen, className }: {
  label?: string; request: SourcePeekRequest; onOpen?: (req: SourcePeekRequest) => void; className?: string;
}) {
  const { t } = useI18n();
  const fr: Fr = t.locale === 'fr';
  const [open, setOpen] = useState(false);
  const text = label ?? sourcePeekLabel(request, fr);
  return <>
    <button type="button" className={`sp-chip${className ? ` ${className}` : ''}`} title={fr ? 'Voir la source complète' : 'View the full source'}
      onClick={event => { event.preventDefault(); event.stopPropagation(); if (onOpen) onOpen(request); else setOpen(true); }}>
      <span aria-hidden="true">↗</span> {text}
    </button>
    {!onOpen && open && <SourcePeekDrawer request={request} onClose={() => setOpen(false)} />}
  </>;
}
