import { useEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type RefObject } from 'react';
import { ImageOff, LoaderCircle, RotateCcw } from 'lucide-react';
import { DARK_FIGURE_PAPER } from '../../shared/board-canvas';
import type { InteractiveBlock } from '../../shared/native-documents';
import type { SemanticObservation, SemanticSelectionPayload } from '../../shared/artifact-probes';
import { NOTE_EXACT_MAX, type FigurePart } from '../../shared/page-notes';
import { useI18n } from '../i18n';
import { blockAnchor, bundleUrl } from '../lib/nativeDocument';
import { requestId as newToken } from '../lib/uuid';

/*
 * An interactive figure: one small page from this revision's bundle, alone in
 * a sandboxed frame (scripts, no same origin, no Board access). It learns the
 * theme, the language and a token for this load from its address, and may
 * report its height and selection with that token. The board clamps the
 * height to the block's own minHeight–maxHeight (never to the window, so the
 * page keeps one reading scroll), ignores anything else and never gives it questions, drafts or
 * navigation. Its static version is there before it loads, if it fails, in
 * print, and whenever you prefer it.
 */

export const FIGURE_PROTOCOL = 'master-board.figure/1';
/** #606: bubbling DOM event dispatched on the figure host when text is selected inside its sandboxed iframe. */
export const FIGURE_SELECTION_EVENT = 'board:figure-selection';
export interface FigureSelectionDetail {
  figureEl: HTMLElement;
  part: FigurePart | null;
  state: string | null;
  rect: { top: number; bottom: number; left: number; right: number } | null;
  clear?: () => void;
}
const MAX_LIVE = 3;
const LOAD_MS = 15_000;
export const RATE_WINDOW = 1_000;
export const RATE_MAX = 20;

/** Sliding-window rate limit shared by figure size and selection messages. */
export function allowFigureMessage(bucket: number[], now = Date.now(), windowMs = RATE_WINDOW, max = RATE_MAX): boolean {
  const cutoff = now - windowMs;
  let drop = 0;
  while (drop < bucket.length && bucket[drop] <= cutoff) drop++;
  if (drop > 0) bucket.splice(0, drop);
  if (bucket.length >= max) return false;
  bucket.push(now);
  return true;
}
/**
 * The server's own ceilings, kept here too so a reported height stays bounded:
 * maxHeight up to 6000 (a block opts in, e.g. a comparison stacked on a
 * phone), minHeight up to 1600. Each block still sets its own bounds.
 */
const MAX_HEIGHT = 6000;
const MIN_HEIGHT_CAP = 1600;

/* At most a few live figures at once: the nearest ones; the others wait for a free place. */
const live = new Set<string>();
const waiting: { id: string; grant: () => void }[] = [];
function acquire(id: string, grant: () => void) {
  if (live.has(id)) { grant(); return; }
  if (live.size < MAX_LIVE) { live.add(id); grant(); return; }
  if (!waiting.some(item => item.id === id)) waiting.push({ id, grant });
}
function release(id: string) {
  live.delete(id);
  const index = waiting.findIndex(item => item.id === id);
  if (index >= 0) waiting.splice(index, 1);
  while (live.size < MAX_LIVE && waiting.length) {
    const next = waiting.shift()!;
    live.add(next.id);
    next.grant();
  }
}

/** The board's resolved theme, followed as it changes. */
function subscribeTheme(callback: () => void) {
  const observer = new MutationObserver(callback);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  return () => observer.disconnect();
}
const readTheme = (): 'dark' | 'light' => (document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light');
const useBoardTheme = () => useSyncExternalStore<'dark' | 'light'>(subscribeTheme, readTheme, () => 'light');

type Phase = 'waiting' | 'loading' | 'shown' | 'failed';

export function DocumentFigure({ block, contentBase, lang, scrollRoot }: {
  block: InteractiveBlock; contentBase: string | null; lang: string; scrollRoot: RefObject<HTMLElement | null>;
}) {
  const { t } = useI18n();
  const F = t.artifacts.native.figure;
  const entry = bundleUrl(contentBase, block.entry);
  const fallbackImage = bundleUrl(contentBase, block.fallback?.image);
  const theme = useBoardTheme();
  const host = useRef<HTMLElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const slotId = useRef(newToken());
  const [prefersStatic, setPrefersStatic] = useState(false);
  const [near, setNear] = useState(false);
  const [granted, setGranted] = useState(false);
  const themeRef = useRef(theme);
  themeRef.current = theme;
  const [load, setLoad] = useState<{ token: string; phase: Phase; initialTheme: 'light' | 'dark' } | null>(null);
  const [darkInkToken, setDarkInkToken] = useState<string | null>(null);
  const [height, setHeight] = useState<number | null>(null);
  const [width, setWidth] = useState(0);
  const rate = useRef<number[]>([]);
  const selectionRate = useRef<number[]>([]);
  const hasSelection = useRef(false);
  const wantsLive = Boolean(entry) && !prefersStatic && near;

  // Near the reading position (generously), on the scroll the reader actually uses.
  useEffect(() => {
    const element = host.current;
    if (!element) return;
    const observer = new IntersectionObserver(([item]) => setNear(item.isIntersecting), { root: scrollRoot.current, rootMargin: '600px 0px' });
    observer.observe(element);
    return () => observer.disconnect();
  }, [scrollRoot]);

  useEffect(() => {
    const element = host.current;
    if (!element) return;
    const observer = new ResizeObserver(([item]) => setWidth(item.contentRect.width));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const id = slotId.current;
    if (!wantsLive) { release(id); setGranted(false); return; }
    let active = true;
    acquire(id, () => { if (active) setGranted(true); });
    return () => { active = false; release(id); setGranted(false); };
  }, [wantsLive]);

  // Each load is its own: a new token for every start, restart, retry and language change.
  // Theme changes after load are sent via postMessage (master-board.theme/1) so figure state survives.
  useEffect(() => {
    if (!granted) { setLoad(null); setHeight(null); return; }
    setLoad({ token: newToken(), phase: 'loading', initialTheme: themeRef.current });
  }, [granted, lang]);

  useEffect(() => {
    if (load?.phase !== 'loading') return;
    const token = load.token;
    const timer = window.setTimeout(() => setLoad(prev => (prev && prev.token === token && prev.phase === 'loading' ? { ...prev, phase: 'failed' } : prev)), LOAD_MS);
    return () => window.clearTimeout(timer);
  }, [load]);

  /*
   * Only the block's own validated bounds, never the window: a figure up to
   * its maxHeight is shown whole, so the page keeps one reading scroll. The
   * frame scrolls itself only when its content is taller than maxHeight.
   */
  const minHeight = Math.min(MIN_HEIGHT_CAP, Math.max(80, finite(block.minHeight, 240)));
  const maxHeight = Math.min(MAX_HEIGHT, Math.max(minHeight, finite(block.maxHeight, 720)));
  const clampHeight = (value: number) => Math.round(Math.min(Math.max(value, minHeight), maxHeight));

  useEffect(() => {
    const token = load?.token;
    if (!token) return;
    const loadToken = token;
    const emitClear = () => {
      if (!hasSelection.current || !host.current) return;
      hasSelection.current = false;
      host.current.dispatchEvent(new CustomEvent<FigureSelectionDetail>(FIGURE_SELECTION_EVENT, {
        bubbles: true,
        detail: { figureEl: host.current, part: null, state: null, rect: null },
      }));
    };
    function onMessage(event: MessageEvent) {
      const source = frame.current?.contentWindow;
      if (!source || event.source !== source || event.origin !== 'null') return;
      const data = event.data as {
        protocol?: unknown; type?: unknown; token?: unknown; height?: unknown;
        part?: unknown; state?: unknown; rect?: unknown;
        obsIds?: unknown; items?: unknown; dataVersion?: unknown; series?: unknown; source?: unknown;
      } | null;
      if (!data || typeof data !== 'object' || data.protocol !== FIGURE_PROTOCOL || data.token !== token) return;
      if (data.type === 'obs-selection' && Array.isArray(data.obsIds) && host.current) {
        const obsIds = data.obsIds.filter((x): x is string => typeof x === 'string' && x.trim().length > 0).slice(0, 64);
        const items = Array.isArray(data.items)
          ? (data.items as SemanticObservation[]).filter((item) => item && typeof item.obsId === 'string')
          : obsIds.map((obsId) => ({ obsId, label: obsId }));
        host.current.dispatchEvent(new CustomEvent<SemanticSelectionPayload>('board:obs-selection', {
          bubbles: true,
          detail: {
            obsIds,
            items,
            dataVersion: typeof data.dataVersion === 'string' ? data.dataVersion : (block.dataVersion ?? null),
            series: typeof data.series === 'string' ? data.series : null,
            figureId: block.id,
            blockId: block.id,
            source: data.source === 'click' ? 'click' : 'lasso',
          },
        }));
        return;
      }
      if (data.type === 'dark-ink') { setDarkInkToken(loadToken); return; }
      if (data.type === 'size') {
        if (typeof data.height !== 'number' || !Number.isFinite(data.height) || data.height <= 0) return;
        if (!allowFigureMessage(rate.current)) return;
        const next = clampHeight(data.height);
        setHeight(prev => (prev !== null && Math.abs(prev - next) < 1 ? prev : next));
        return;
      }
      if (data.type === 'selection') {
        if (!allowFigureMessage(selectionRate.current)) return;
        if (data.part == null) { emitClear(); return; }
        const rawPart = data.part as { text?: unknown; prefix?: unknown; suffix?: unknown; start?: unknown };
        const rawRect = data.rect as { top?: unknown; bottom?: unknown; left?: unknown; right?: unknown } | null;
        if (typeof rawPart.text !== 'string') return;
        const text = rawPart.text.trim();
        if (!text || text.length > NOTE_EXACT_MAX) return;
        if (!rawRect || typeof rawRect.top !== 'number' || typeof rawRect.bottom !== 'number' || typeof rawRect.left !== 'number' || typeof rawRect.right !== 'number') return;
        if (![rawRect.top, rawRect.bottom, rawRect.left, rawRect.right].every(Number.isFinite)) return;
        const el = host.current, iframe = frame.current;
        if (!el || !iframe) return;
        const fbox = iframe.getBoundingClientRect();
        const rect = {
          top: Math.max(fbox.top, Math.min(fbox.bottom, fbox.top + rawRect.top)),
          bottom: Math.max(fbox.top, Math.min(fbox.bottom, fbox.top + rawRect.bottom)),
          left: Math.max(fbox.left, Math.min(fbox.right, fbox.left + rawRect.left)),
          right: Math.max(fbox.left, Math.min(fbox.right, fbox.left + rawRect.right)),
        };
        const part: FigurePart = {
          text,
          prefix: typeof rawPart.prefix === 'string' ? rawPart.prefix.slice(-64) : '',
          suffix: typeof rawPart.suffix === 'string' ? rawPart.suffix.slice(0, 64) : '',
          ...(typeof rawPart.start === 'number' && Number.isFinite(rawPart.start) && rawPart.start >= 0 ? { start: Math.floor(rawPart.start) } : {}),
        };
        const state = typeof data.state === 'string' && data.state.trim() ? data.state.trim().slice(0, 120) : null;
        hasSelection.current = true;
        el.dispatchEvent(new CustomEvent<FigureSelectionDetail>(FIGURE_SELECTION_EVENT, {
          bubbles: true,
          detail: {
            figureEl: el, part, state, rect,
            clear: () => {
              hasSelection.current = false;
              frame.current?.contentWindow?.postMessage({ protocol: FIGURE_PROTOCOL, type: 'clear-selection', token }, '*');
            },
          },
        }));
      }
    }
    window.addEventListener('message', onMessage);
    return () => { window.removeEventListener('message', onMessage); emitClear(); };
    // The clamp reads the block's own bounds only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [load?.token]);

  useEffect(() => {
    const win = frame.current?.contentWindow;
    if (!win || load?.phase !== 'shown') return;
    win.postMessage({ protocol: 'master-board.theme/1', theme }, '*');
  }, [theme, load?.phase, load?.token]);

  const restart = () => { setHeight(null); setLoad({ token: newToken(), phase: 'loading', initialTheme: themeRef.current }); };
  const reserved = height ?? (block.aspect && block.aspect > 0 && width > 0 ? clampHeight(width / block.aspect) : minHeight);
  const src = entry && load ? figureAddress(entry, load.initialTheme, lang, load.token) : null;
  const showFrame = Boolean(src) && load?.phase !== 'failed';
  const staticShown = !showFrame;

  return (
    <figure ref={host} id={blockAnchor(block.id)} className={`nmedia nfigure${block.wide ? ' is-wide' : ''}`} aria-label={block.title}
      style={{ '--figure-paper': DARK_FIGURE_PAPER } as CSSProperties}>
      {showFrame && src
        ? (
          <div className="nfigure__stage" data-dark-ink={darkInkToken === load?.token || undefined} style={{ height: reserved }}>
            {load?.phase === 'loading' && <p className="nfigure__loading" role="status"><LoaderCircle size={14} className="spin" aria-hidden="true" />{F.loading}</p>}
            <iframe key={load?.token} ref={frame} className="nfigure__frame" src={src} title={block.title} sandbox="allow-scripts" referrerPolicy="no-referrer"
              allow="" loading="eager" onLoad={() => setLoad(prev => (prev && prev.phase === 'loading' ? { ...prev, phase: 'shown' } : prev))} />
          </div>
        )
        : (
          <div className="nfigure__static">
            {!entry && <p className="anote anote--warn" role="status"><ImageOff size={13} aria-hidden="true" /><span>{F.unavailable}</span></p>}
            {load?.phase === 'failed' && (
              <p className="anote anote--warn" role="status"><span>{F.failed}</span>
                <button type="button" className="btn btn--ghost btn--sm" onClick={restart}>{F.retry}</button></p>
            )}
            {entry && !prefersStatic && !load && <p className="nfigure__waiting muted">{F.waiting}</p>}
            <StaticFigure block={block} image={fallbackImage} />
          </div>
        )}

      {/* The static version, for print, while the live figure is shown. */}
      {!staticShown && <div className="nfigure__print" aria-hidden="true"><StaticFigure block={block} image={fallbackImage} /></div>}

      {block.caption && <figcaption className="nmedia__caption">{block.caption}</figcaption>}

      {/* The figure sits on the page like a drawing. Its tools appear on hover or focus, under it, never as a title bar. */}
      {entry && (
        <div className="nfigure__tools">
          {!prefersStatic && showFrame && (
            <button type="button" className="nfigure__tool" title={F.restartTitle} onClick={restart}><RotateCcw size={12} aria-hidden="true" />{F.restart}</button>
          )}
          <button type="button" className="nfigure__tool" aria-pressed={prefersStatic} onClick={() => setPrefersStatic(value => !value)}>
            {prefersStatic ? F.showLive : F.showStatic}
          </button>
          {!staticShown && block.fallback?.text && (
            <details className="nfigure__more"><summary className="nfigure__tool">{F.description}</summary><p className="nfigure__text">{block.fallback.text}</p></details>
          )}
        </div>
      )}
    </figure>
  );
}

function StaticFigure({ block, image }: { block: InteractiveBlock; image: string | null }) {
  const fallback = block.fallback ?? { text: '' };
  const width = finite(fallback.width, 0);
  const height = finite(fallback.height, 0);
  return (
    <>
      {image && (
        <img className="nfigure__image" src={image} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer"
          width={width || undefined} height={height || undefined} style={width && height ? { aspectRatio: `${width} / ${height}` } : undefined} />
      )}
      {fallback.text && <p className="nfigure__text">{fallback.text}</p>}
    </>
  );
}

function finite(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : fallback;
}

function figureAddress(entry: string, theme: string, lang: string, token: string): string {
  const url = new URL(entry);
  url.searchParams.set('theme', theme);
  url.searchParams.set('lang', lang);
  url.searchParams.set('boardFigureToken', token);
  return url.toString();
}
