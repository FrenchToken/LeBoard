import '@xterm/xterm/css/xterm.css';
import { useEffect, useEffectEvent, useRef, useState, type ReactNode } from 'react';
import { RefreshCw, TriangleAlert } from 'lucide-react';
import { Terminal, type ITheme } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import type { TerminalEvent, TerminalView } from '../../shared/terminal';
import { api, sameOriginPath, toFailure } from '../api';
import { useI18n } from '../i18n';
import { batchOf, clampSize, reasonKey, terminalReason } from '../lib/terminal';

/*
 * One browser view of the provider's own terminal (its shared tmux pane).
 * Loaded only when a view is opened. Output arrives as base64 bytes over SSE
 * and is written as is; keystrokes leave in order, in small batches, each
 * batch with the next sequence number. An unconfirmed batch is sent again
 * with the same number (the server treats that as a replay), never with a new
 * one. Unmounting closes the stream and nothing else: no Ctrl-C, no close
 * request, the agent keeps running and the server keeps the view a while.
 *
 * Deliberately inert: no link handler (OSC 8 links do nothing), no clipboard
 * addon (OSC 52 is ignored), no image or web-link addon, no proposed API.
 */

/** Automatic re-sends of one unconfirmed batch before asking you. */
const MAX_REPLAYS = 4;

const FONT = 'ui-monospace, "SF Mono", SFMono-Regular, Menlo, "JetBrains Mono", Consolas, monospace';

/**
 * The next sequence of each view, kept beyond one mount: if the same view is
 * shown again, typing continues its numbering instead of restarting at 1
 * (which the server would take for a replay of the first batch).
 */
const nextSequences = new Map<string, number>();

/* Palettes tuned for the board's two themes; the CLI's own ANSI colors map onto them. */
const DARK: ITheme = {
  background: '#141312', foreground: '#e9e5de', cursor: '#e9e5de', cursorAccent: '#141312', selectionBackground: 'rgba(255, 245, 230, .22)',
  black: '#2a2826', red: '#f07a6a', green: '#6fcf97', yellow: '#e6c06a', blue: '#8aaee0', magenta: '#c49be8', cyan: '#6fcdd0', white: '#d9d4cb',
  brightBlack: '#6f6a62', brightRed: '#ff9a8a', brightGreen: '#8ee0b0', brightYellow: '#f2d38a', brightBlue: '#a9c6ee', brightMagenta: '#d8b8f2', brightCyan: '#8fdfe2', brightWhite: '#f6f3ee',
};
const LIGHT: ITheme = {
  background: '#fcfbf8', foreground: '#1d1b18', cursor: '#1d1b18', cursorAccent: '#fcfbf8', selectionBackground: 'rgba(60, 48, 30, .16)',
  black: '#1d1b18', red: '#b8342a', green: '#1f7650', yellow: '#8a5a12', blue: '#2f5e9e', magenta: '#7e47a8', cyan: '#18727a', white: '#8c867c',
  brightBlack: '#6b665e', brightRed: '#d33a3a', brightGreen: '#2e9d6a', brightYellow: '#b7791f', brightBlue: '#3f6ea8', brightMagenta: '#9a5fc4', brightCyan: '#1f8f98', brightWhite: '#b9b4ab',
};
const themeNow = (): ITheme => (document.documentElement.dataset.theme === 'dark' ? DARK : LIGHT);

function decode(base64: string): Uint8Array | null {
  try {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return bytes;
  } catch { return null; }
}

type Link = 'connecting' | 'live' | 'reconnecting';
type Input = 'idle' | 'uncertain' | 'stalled' | 'conflict' | 'refused';

export function NativeTerminal({ view, label, toolbar, onClosed, onReconnect }: {
  view: TerminalView;
  label: string;
  /** The native open action, so the same session can be brought up in iTerm. */
  toolbar: ReactNode;
  /** The view ended (the CLI exited, the view expired…): the agent was not touched. */
  onClosed: (reason: string | null) => void;
  /** Start a new view after a sequence conflict. */
  onReconnect: () => void;
}) {
  const { t } = useI18n();
  const x = t.terminal;
  const screen = useRef<HTMLDivElement>(null);
  const bar = useRef<HTMLDivElement>(null);
  const retry = useRef<() => void>(() => {});
  const [link, setLink] = useState<Link>('connecting');
  const [size, setSize] = useState({ cols: view.cols, rows: view.rows });
  const [input, setInput] = useState<Input>('idle');
  /** The server's code for a conflict or refusal, explained under the banner. */
  const [inputReason, setInputReason] = useState<string | null>(null);
  const closed = useEffectEvent((reason: string | null) => onClosed(reason));

  useEffect(() => {
    const element = screen.current;
    if (!element) return;
    let disposed = false;

    const term = new Terminal({
      cols: Math.max(2, view.cols), rows: Math.max(2, view.rows),
      fontFamily: FONT, fontSize: 14, lineHeight: 1.1, cursorBlink: true, scrollback: 5000,
      theme: themeNow(), allowProposedApi: false, allowTransparency: false,
      // OSC 8 hyperlinks stay inert: no window is ever opened from terminal output.
      linkHandler: { activate: () => {} },
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(element);
    if (term.textarea) term.textarea.setAttribute('aria-label', label);

    // F6 leaves the terminal for the toolbar: Tab and Escape belong to the CLI.
    term.attachCustomKeyEventHandler(event => {
      if (event.type === 'keydown' && event.key === 'F6') {
        event.preventDefault();
        term.blur();
        bar.current?.querySelector<HTMLElement>('button, a, [tabindex="0"]')?.focus();
        return false;
      }
      return true;
    });

    /* ── Keystrokes, in order ── */
    let buffer = '';
    let nextSequence = nextSequences.get(view.id) ?? 1;
    let inflight: { sequence: number; data: string } | null = null;
    let replays = 0;
    let halted = false;
    let replayTimer: number | undefined;

    const deliver = () => {
      const batch = inflight;
      if (!batch || disposed) return;
      api.terminalInput(view.inputUrl, batch.sequence, batch.data).then(() => {
        if (disposed || inflight !== batch) return;
        inflight = null;
        replays = 0;
        setInput('idle');
        pump();
      }, error => {
        if (disposed || inflight !== batch) return;
        const failure = toFailure(error);
        const code = failure.code;
        // Out of order: never renumbered, never resent under a new sequence. A new view starts a new count.
        if (code === 'TERMINAL_INPUT_ORDER' || code === 'REQUEST_CONFLICT' || failure.status === 409) { halted = true; setInputReason(code); setInput('conflict'); return; }
        // The view itself ended: the agent was not touched.
        if (code === 'TERMINAL_VIEW_EXPIRED' || code === 'TERMINAL_CLOSED' || code === 'TERMINAL_OWNER_CHANGED' || failure.status === 404 || failure.status === 410) {
          halted = true;
          closed(code.startsWith('TERMINAL_') ? code : 'TERMINAL_VIEW_EXPIRED');
          return;
        }
        if (failure.status >= 400 && failure.status < 500 && failure.status !== 408 && failure.status !== 429) { halted = true; setInputReason(code); setInput('refused'); return; }
        // Not known to have arrived: the same batch, same sequence, after a pause. Nothing newer leaves before it.
        replays += 1;
        if (replays > MAX_REPLAYS) { setInput('stalled'); return; }
        setInput('uncertain');
        replayTimer = window.setTimeout(deliver, Math.min(4000, 300 * 2 ** (replays - 1)));
      });
    };
    const pump = () => {
      if (disposed || halted || inflight || !buffer) return;
      const data = batchOf(buffer);
      buffer = buffer.slice(data.length);
      inflight = { sequence: nextSequence, data };
      nextSequence += 1;
      nextSequences.set(view.id, nextSequence);
      deliver();
    };
    retry.current = () => {
      if (!inflight || halted || disposed) return;
      window.clearTimeout(replayTimer);
      replays = 0;
      setInput('uncertain');
      deliver();
    };
    const typed = (data: string) => {
      if (halted) return;
      buffer += data;
      pump();
    };
    // Keys, pastes and SGR mouse reports (ASCII) arrive here. `onBinary` (legacy X10 mouse bytes above 127)
    // is left unconnected: the input API carries UTF-8 text and could not forward those bytes faithfully.
    const dataSub = term.onData(typed);

    /* ── Size: the pane's own, adopted; ours proposed when the space changes ── */
    let requested = { cols: term.cols, rows: term.rows };
    let resizeTimer: number | undefined;
    let frame = 0;
    const adopt = (cols: number, rows: number) => {
      if (disposed || cols < 2 || rows < 2) return;
      if (term.cols !== cols || term.rows !== rows) term.resize(cols, rows);
      setSize({ cols, rows });
    };
    const measure = () => {
      // Hidden behind another tab: nothing to measure, nothing to send.
      if (disposed || element.clientWidth === 0 || element.clientHeight === 0) return;
      const proposed = fit.proposeDimensions();
      // Within the server's bounds (20–400 columns, 6–160 rows), so a proposal is never refused for its size.
      const fitted = proposed ? clampSize(proposed.cols, proposed.rows) : null;
      if (!fitted) return;
      const { cols, rows } = fitted;
      if (cols === requested.cols && rows === requested.rows) return;
      requested = { cols, rows };
      window.clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(() => {
        api.terminalResize(view.resizeUrl, cols, rows).then(
          () => adopt(cols, rows),
          // Refused or lost: the pane keeps its size; a later `ready` says which.
          () => { if (!disposed) requested = { cols: term.cols, rows: term.rows }; },
        );
      }, 140);
    };
    const remeasure = () => {
      window.cancelAnimationFrame(frame);
      frame = window.requestAnimationFrame(measure);
    };
    const observer = new ResizeObserver(remeasure);
    observer.observe(element);
    // Measured once opened and again once the monospace font is ready: cell sizes change when it loads.
    remeasure();
    void document.fonts?.ready.then(() => { if (!disposed) remeasure(); });

    /* ── Output ── */
    let events: EventSource | null = null;
    try {
      events = new EventSource(sameOriginPath(view.eventsUrl));
    } catch {
      closed('TERMINAL_VIEW_EXPIRED');
    }
    if (events) {
      const source = events;
      source.onopen = () => { if (!disposed) setLink('live'); };
      source.onmessage = message => {
        if (disposed) return;
        let event: TerminalEvent;
        try { event = JSON.parse(message.data as string) as TerminalEvent; } catch { return; }
        if (event.kind === 'output') {
          const bytes = decode(event.data);
          if (bytes) term.write(bytes);
        } else if (event.kind === 'ready') {
          // The pane's actual size first (the capture is drawn at it), then this view's own fit is proposed:
          // a view never stays at the initial size until an unrelated window resize.
          requested = { cols: event.cols, rows: event.rows };
          adopt(event.cols, event.rows);
          setLink('live');
          remeasure();
        } else if (event.kind === 'closed') {
          halted = true;
          source.close();
          closed(event.reason || null);
        }
      };
      source.onerror = () => {
        if (disposed) return;
        // The browser reconnects by itself; a refused stream (the view is gone) does not.
        if (source.readyState === EventSource.CLOSED) { halted = true; closed('TERMINAL_VIEW_EXPIRED'); }
        else setLink('reconnecting');
      };
    }

    /* ── Theme ── */
    const themeWatch = new MutationObserver(() => { term.options.theme = themeNow(); });
    themeWatch.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });

    return () => {
      disposed = true;
      events?.close();
      observer.disconnect();
      themeWatch.disconnect();
      dataSub.dispose();
      window.clearTimeout(replayTimer);
      window.clearTimeout(resizeTimer);
      window.cancelAnimationFrame(frame);
      term.dispose();
    };
    // One terminal per view; the label is set once, as the view opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view]);

  return (
    <section className="term" aria-label={label}>
      <div ref={bar} className="term__bar">
        <span className={`term__status term__status--${link}`} role="status">
          <i aria-hidden="true" />{link === 'live' ? x.live : link === 'reconnecting' ? x.reconnecting : x.connecting}
        </span>
        <span className="term__size mono" title={`${size.cols} × ${size.rows}`}>{x.size(size.cols, size.rows)}</span>
        <span className="term__note">{x.shared}</span>
        <span className="term__keys" title={x.leaveHint}><kbd className="kbd" aria-hidden="true">F6</kbd><span className="sr-only">{x.leaveHint}</span></span>
        <span className="term__tools">{toolbar}</span>
      </div>
      {input !== 'idle' && (
        <p className={`term__input term__input--${input}`} role={input === 'uncertain' ? 'status' : 'alert'}>
          <TriangleAlert size={13} aria-hidden="true" />
          <span>
            {x.input[input]}
            {(input === 'conflict' || input === 'refused') && inputReason && reasonKey(inputReason) !== 'input-order' && <> {terminalReason(inputReason, t)}</>}
          </span>
          {input === 'stalled' && <button type="button" className="btn btn--ghost btn--sm" onClick={() => retry.current()}><RefreshCw size={12} aria-hidden="true" />{x.input.retry}</button>}
          {(input === 'conflict' || input === 'refused') && <button type="button" className="btn btn--ghost btn--sm" onClick={onReconnect}><RefreshCw size={12} aria-hidden="true" />{t.terminal.closed.reconnect}</button>}
        </p>
      )}
      <div className="term__frame">
        <div ref={screen} className="term__screen" />
      </div>
    </section>
  );
}
