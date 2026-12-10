import { useEffect, useRef, useState } from 'react';
import { MessagesSquare, Mic, MicOff, PenTool, Send, Sparkles, Square, X } from 'lucide-react';
import { clickySpotlightStore, useClickySpotlight } from '../lib/clickySpotlightStore';
import { getActiveArtifactMeta, getLeClickyGuide, getSelectedElementContext, openClickyWhiteNote, setClickyPenMode } from '../lib/leclickyBridge';
import { companionStore } from '../state/companion';
import { useI18n } from '../i18n';
import '../styles/clicky-spotlight.css';

/**
 * Sleek bottom-center Spotlight Voice & Agents pill.
 * Zero chrome at rest (returns null when closed and disconnected).
 * Summoned on demand via `⌥Space` (voice) or the quiet sidebar launcher.
 */
export function ClickySpotlight() {
  const snap = useClickySpotlight();
  const { t } = useI18n();
  const fr = t.locale.startsWith('fr');
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [compact, setCompact] = useState(() => (typeof window !== 'undefined' ? window.innerWidth <= 560 : false));
  const inputRef = useRef<HTMLInputElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const wasVisibleRef = useRef(false);

  const isLive = snap.voiceState !== 'disconnected' && snap.voiceState !== 'error';
  const visible = snap.open || isLive;

  useEffect(() => {
    const mq = window.matchMedia('(max-width: 560px)');
    const onChange = () => setCompact(mq.matches);
    onChange();
    mq.addEventListener?.('change', onChange);
    return () => mq.removeEventListener?.('change', onChange);
  }, []);

  useEffect(() => {
    if (visible && !wasVisibleRef.current) {
      previousFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      if (!isLive) {
        window.requestAnimationFrame(() => inputRef.current?.focus({ preventScroll: true }));
      }
    } else if (!visible && wasVisibleRef.current) {
      const target =
        previousFocusRef.current && previousFocusRef.current.isConnected
          ? previousFocusRef.current
          : document.querySelector<HTMLElement>('[data-guide-id="clicky-launcher"]');
      previousFocusRef.current = null;
      if (target && (document.activeElement === document.body || !document.activeElement)) {
        window.requestAnimationFrame(() => target.focus({ preventScroll: true }));
      }
    }
    wasVisibleRef.current = visible;
  }, [visible, isLive]);

  useEffect(() => {
    if (!visible) return;
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key !== 'Escape' || ev.defaultPrevented) return;
      // Don't hijack Escape when a modal, bell panel, dropdown menu, slash menu, or inline composer is open
      const layers = document.querySelectorAll<HTMLElement>(
        'dialog[open], .nv-bell__panel, [role="menu"], .slash-page-menu, .flow-inline-panel, .oc-hud-menu.is-open',
      );
      if (Array.from(layers).some(layer => layer.getClientRects().length > 0 && getComputedStyle(layer).visibility === 'visible')) return;
      ev.preventDefault();
      ev.stopPropagation();
      clickySpotlightStore.dismiss();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [visible]);

  if (!visible) return null;

  const statusText =
    snap.voiceState === 'connecting'
      ? (fr ? 'Connexion…' : 'Connecting…')
      : snap.voiceState === 'listening'
        ? (fr ? 'À l’écoute…' : 'Listening…')
        : snap.voiceState === 'thinking'
          ? (fr ? 'Réfléchit…' : 'Thinking…')
          : snap.voiceState === 'speaking'
            ? (fr ? 'Parle…' : 'Speaking…')
            : snap.voiceState === 'error'
              ? (fr ? 'Micro indisponible' : 'Mic unavailable')
              : (fr ? 'Clicky prêt' : 'Clicky ready');

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = text.trim();
    if (!clean || sending) return;
    const guide = getLeClickyGuide();
    if (!guide) return;
    setSending(true);
    try {
      const ok = await guide.guide.sendText(clean);
      if (ok) {
        clickySpotlightStore.pushMessage({ role: 'user', text: clean, via: 'text' });
        setText('');
      }
    } finally {
      setSending(false);
    }
  };

  const level = Math.max(0.18, snap.micLevel);
  const bar1 = Math.round(6 + level * 11);
  const bar2 = Math.round(9 + level * 14);
  const bar3 = Math.round(6 + level * 9);

  return (
    <div className="clicky-spot-wrap" data-openclicky-ui="spotlight" role="region" aria-label={fr ? 'Barre Clicky et Agents' : 'Clicky & Agents bar'}>
      {snap.caption && (
        <div className={`clicky-spot__caption${snap.captionTone === 'error' ? ' is-error' : ''}`} role="status" aria-live="polite">
          {snap.caption}
        </div>
      )}

      <div className={`clicky-spot is-${snap.voiceState}`}>
        <button
          type="button"
          className={`clicky-spot__mic is-${snap.voiceState}`}
          aria-label={isLive ? (fr ? 'Couper ou interrompre la voix (⌥Space)' : 'Stop or interrupt voice (⌥Space)') : (fr ? 'Parler à Clicky (⌥Space)' : 'Talk to Clicky (⌥Space)')}
          title={`${statusText} (⌥Space)`}
          onClick={() => {
            const guide = getLeClickyGuide();
            if (!guide) return;
            guide.toggleVoice();
          }}
        >
          {snap.voiceState === 'listening' || snap.voiceState === 'speaking' ? (
            <span className="clicky-spot__wave" aria-hidden="true">
              <i style={{ height: `${bar1}px` }} />
              <i style={{ height: `${bar2}px` }} />
              <i style={{ height: `${bar3}px` }} />
            </span>
          ) : snap.voiceState === 'error' ? (
            <MicOff size={15} aria-hidden="true" />
          ) : (
            <Mic size={15} aria-hidden="true" />
          )}
          <span className="clicky-spot__status">{statusText}</span>
        </button>

        <form className="clicky-spot__form" onSubmit={submit}>
          <input
            ref={inputRef}
            type="text"
            className="clicky-spot__input"
            value={text}
            onChange={(e) => setText(e.target.value)}
            disabled={sending}
            placeholder={
              compact
                ? (fr ? 'Demander…' : 'Ask Clicky…')
                : (fr ? 'Demander ou piloter la page…' : 'Ask Clicky or drive this page…')
            }
            aria-label={fr ? 'Message rapide à Clicky' : 'Quick message to Clicky'}
          />
          {text.trim() && (
            <button type="submit" className="clicky-spot__icon-btn is-send" disabled={sending} aria-label={fr ? 'Envoyer' : 'Send'}>
              <Send size={13} aria-hidden="true" />
            </button>
          )}
        </form>

        <span className="clicky-spot__sep" aria-hidden="true" />

        <button
          type="button"
          className="clicky-spot__chip"
          title={fr ? 'Ouvrir ou fermer les agents (Coach, Tuteur, T3) · ⌘J' : 'Toggle Agents (Coach, Tutor, T3) · ⌘J'}
          onClick={() => {
            const next = !companionStore.getState().open;
            companionStore.setOpen(next);
            if (next) {
              companionStore.focusComposer();
              if (!isLive && window.innerWidth < 900) {
                clickySpotlightStore.dismiss();
              }
            }
          }}
        >
          <MessagesSquare size={13} aria-hidden="true" />
          <span>{fr ? 'Agents' : 'Agents'}</span>
          <kbd>⌘J</kbd>
        </button>

        <button
          type="button"
          className="clicky-spot__icon-btn is-secondary"
          title={fr ? 'Entourer un élément (⌥C)' : 'Circle an element (⌥C)'}
          aria-label={fr ? 'Entourer un élément' : 'Circle an element'}
          onClick={() => setClickyPenMode(true)}
        >
          <PenTool size={13} aria-hidden="true" />
        </button>

        <button
          type="button"
          className="clicky-spot__icon-btn is-secondary"
          title={fr ? 'Feuille blanche live' : 'Live sketch sheet'}
          aria-label={fr ? 'Feuille blanche live' : 'Live sketch sheet'}
          onClick={() => {
            const artifact = getActiveArtifactMeta();
            openClickyWhiteNote(
              {
                title: artifact?.title ? `Feuille blanche · ${artifact.title}` : 'Feuille blanche',
                subtitle: fr ? 'Dessine ou parle à Clicky pour schématiser en direct' : 'Draw or talk to Clicky live',
                items: [],
              },
              getSelectedElementContext(),
            );
          }}
        >
          <Sparkles size={13} aria-hidden="true" />
        </button>

        {isLive && (
          <button
            type="button"
            className="clicky-spot__icon-btn is-stop"
            title={fr ? 'Arrêter la voix' : 'Stop voice'}
            aria-label={fr ? 'Arrêter la voix' : 'Stop voice'}
            onClick={() => getLeClickyGuide()?.stopVoice()}
          >
            <Square size={11} aria-hidden="true" />
          </button>
        )}

        <button
          type="button"
          className="clicky-spot__icon-btn"
          title={fr ? 'Fermer (Échap)' : 'Dismiss (Esc)'}
          aria-label={fr ? 'Fermer la barre Clicky' : 'Dismiss Clicky bar'}
          onClick={() => clickySpotlightStore.dismiss()}
        >
          <X size={14} aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}
