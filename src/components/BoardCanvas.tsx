import { createContext, useCallback, useContext, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { SemanticObservation, SemanticSelectionPayload } from '../../shared/artifact-probes';
import {
  buildBoardCanvasDoc,
  canvasPeekRequest,
  type CanvasOption,
  CANVAS_PROTOCOL,
  canvasThemeVars,
  DEFAULT_CANVAS_TOKENS,
  loopbackMediaOrigin,
  sandboxForMode,
  type BoardCanvasMode,
  type BoardCanvasTokens,
  type BoardTheme,
} from '../../shared/board-canvas';
import { useSourcePeek } from './SourcePeekDrawer';
import { isObserver } from '../lib/uiTelemetry';
import { stillPicture } from './CardPreview';
import { useReducedMotion } from './CardFigure';

function readBoardTheme(): BoardTheme {
  if (typeof document === 'undefined') return 'light';
  return document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
}

/** The Board's own origin, when it is loopback HTTP: local images and videos may load from it, nothing else. */
function boardMediaOrigin(): string | undefined {
  if (typeof window === 'undefined') return undefined;
  return loopbackMediaOrigin(window.location.origin) ?? undefined;
}

export function readBoardTokens(theme: BoardTheme): BoardCanvasTokens {
  const d = DEFAULT_CANVAS_TOKENS[theme];
  if (typeof document === 'undefined') return d;
  const css = getComputedStyle(document.documentElement);
  const v = (name: string, fallback: string) => css.getPropertyValue(name).trim() || fallback;
  return {
    bg: v('--bg', d.bg),
    surface: v('--surface', d.surface),
    surfaceMuted: v('--surface-muted', d.surfaceMuted),
    text: v('--text', v('--ink', d.text)),
    text2: v('--text-2', v('--ink-2', d.text2)),
    text3: v('--text-3', v('--ink-3', d.text3)),
    line: v('--line', d.line),
    line2: v('--line-2', d.line2),
    accent: v('--accent', d.accent),
    accentSoft: v('--accent-soft', d.accentSoft),
    signal: v('--signal', d.signal),
    live: v('--live', d.live),
    liveSoft: v('--live-soft', d.liveSoft),
    danger: v('--danger', d.danger),
    dangerSoft: v('--danger-soft', d.dangerSoft),
    caution: v('--caution', d.caution),
    cautionSoft: v('--caution-soft', d.cautionSoft),
    radius: v('--r-control', d.radius),
    font: v('--font', v('--font-sans', d.font)),
    mono: v('--mono', v('--font-mono', d.mono)),
  };
}

// Undefined outside an Inbox figure. Null is its unselected state.
export const CanvasOptionContext = createContext<CanvasOption | null | undefined>(undefined);

export interface BoardCanvasProps {
  html: string;
  mode?: BoardCanvasMode;
  title: string;
  initialHeight?: number;
  minHeight?: number;
  maxHeight?: number;
  className?: string;
  /** Overrides the Board's own origin for local media. Still ignored unless it is loopback HTTP. */
  mediaOrigin?: string;
  selectedOption?: CanvasOption | null;
  /** Called in 0 ms when the user circles or clicks `[data-obs-id]` targets inside a live canvas. */
  onSemanticSelect?: (selection: SemanticSelectionPayload) => void;
}

/**
 * Unified, isolated canvas for agent HTML/SVG content.
 * - `static`: sanitized, no scripts, transparent ground, Board tokens injected.
 * - `live`: opaque origin (`sandbox="allow-scripts"`, no `allow-same-origin`), height & theme synced via `postMessage`.
 */
export function BoardCanvas({
  html,
  mode = 'static',
  title,
  initialHeight = 180,
  minHeight = 64,
  maxHeight = 640,
  className,
  mediaOrigin,
  selectedOption,
  onSemanticSelect,
}: BoardCanvasProps) {
  const { open, drawer } = useSourcePeek();
  const inheritedOption = useContext(CanvasOptionContext);
  const option = selectedOption === undefined ? inheritedOption : selectedOption;
  const optionId = option?.id ?? null, partId = option?.partId;
  const sendOption = useCallback(() => {
    if (mode === 'live' && option !== undefined) iframeRef.current?.contentWindow?.postMessage(
      { type: 'board:option-selected', optionId, partId }, '*');
  }, [mode, option !== undefined, optionId, partId]);
  useEffect(sendOption, [sendOption]);
  const slotId = useId();
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const reducedMotion = useReducedMotion();
  const [theme, setTheme] = useState<BoardTheme>(readBoardTheme);
  const [height, setHeight] = useState(initialHeight);

  useEffect(() => {
    if (typeof document === 'undefined') return;
    const observer = new MutationObserver(() => setTheme(readBoardTheme()));
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    return () => observer.disconnect();
  }, []);

  const srcDoc = useMemo(() => {
    const safeHtml = mode === 'static' ? stillPicture(html) : html;
    return buildBoardCanvasDoc({
      html: safeHtml,
      mode,
      theme,
      tokens: readBoardTokens(theme),
      slotId,
      reducedMotion,
      mediaOrigin: mediaOrigin ?? boardMediaOrigin(),
    });
  }, [html, mode, theme, slotId, reducedMotion, mediaOrigin]);

  // Live mode: accept bounded height reports only from our own iframe + slotId.
  useEffect(() => {
    if (mode !== 'live') return;
    const onMessage = (event: MessageEvent) => {
      if (event.source !== iframeRef.current?.contentWindow) return;
      if (event.data?.type === 'board:peek') {
        const request = canvasPeekRequest(event.data);
        if (request && !isObserver()) open(request);
        return;
      }
      const data = event.data as {
        protocol?: string;
        slot?: string;
        type?: string;
        height?: number;
        obsIds?: unknown;
        items?: unknown;
        dataVersion?: unknown;
        series?: unknown;
        source?: unknown;
      } | null;
      if (!data || data.protocol !== CANVAS_PROTOCOL || data.slot !== slotId) return;
      if (data.type === 'obs-select' && Array.isArray(data.obsIds)) {
        const obsIds = data.obsIds.filter((x): x is string => typeof x === 'string' && x.trim().length > 0).slice(0, 64);
        const items = Array.isArray(data.items)
          ? (data.items as SemanticObservation[]).filter((item) => item && typeof item.obsId === 'string')
          : obsIds.map((obsId) => ({ obsId, label: obsId }));
        const payload: SemanticSelectionPayload = {
          obsIds,
          items,
          dataVersion: typeof data.dataVersion === 'string' ? data.dataVersion : null,
          series: typeof data.series === 'string' ? data.series : null,
          figureId: slotId,
          source: data.source === 'lasso' || data.source === 'click' ? data.source : 'lasso',
        };
        onSemanticSelect?.(payload);
        iframeRef.current?.dispatchEvent(new CustomEvent<SemanticSelectionPayload>('board:obs-selection', {
          bubbles: true,
          detail: payload,
        }));
        return;
      }
      if (data.type !== 'height') return;
      if (typeof data.height === 'number' && Number.isFinite(data.height) && data.height > 0) {
        setHeight(Math.min(maxHeight, Math.max(minHeight, Math.ceil(data.height) + 2)));
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [mode, slotId, minHeight, maxHeight, open, onSemanticSelect]);

  // Live mode: push theme updates over postMessage when data-theme changes.
  useEffect(() => {
    if (mode !== 'live') return;
    const win = iframeRef.current?.contentWindow;
    if (!win) return;
    win.postMessage(
      { protocol: CANVAS_PROTOCOL, slot: slotId, type: 'theme', theme, vars: canvasThemeVars(theme, readBoardTokens(theme)) },
      '*',
    );
  }, [mode, slotId, theme]);

  return (
    <>{drawer}<iframe
      ref={iframeRef}
      className={className ? `bcanvas ${className}` : 'bcanvas'}
      sandbox={sandboxForMode(mode)}
      srcDoc={srcDoc}
      inert={mode === 'static' ? true : undefined}
      tabIndex={mode === 'static' ? -1 : undefined}
      title={title}
      style={{ width: '100%', border: 0, display: 'block', background: 'transparent', height }}
      onLoad={event => {
        if (mode !== 'static') { sendOption(); return; }
        const measured = event.currentTarget.contentDocument?.body?.getBoundingClientRect().height;
        if (measured && measured > 0) {
          setHeight(Math.min(maxHeight, Math.max(minHeight, Math.ceil(measured) + 2)));
        }
      }}
    /></>
  );
}
