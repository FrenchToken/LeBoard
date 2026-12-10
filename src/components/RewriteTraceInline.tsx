import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, History, RotateCcw } from 'lucide-react';
import type { RewriteTrace } from '../../shared/artifact-probes';
import { Markdown } from './Markdown';

/** Remembers traces already revealed in this tab so re-renders / mounts never replay an animation. */
const revealedTraceIds = new Set<string>();

function prefersReducedMotion(): boolean {
  try {
    return Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
  } catch {
    return false;
  }
}

function shouldAnimateOnMount(trace: RewriteTrace): boolean {
  if (prefersReducedMotion()) return false;
  if (revealedTraceIds.has(trace.id)) return false;
  const ageMs = Date.now() - Date.parse(trace.createdAt);
  return Number.isFinite(ageMs) && ageMs >= -5000 && ageMs <= 8000;
}

/**
 * Inline Google Docs-style Track Changes card shown right on a block rewritten by an LLM:
 * - Color-coded by edit pass (`passNumber`: 1 = emerald, 2 = blue, 3+ = amber) in WCAG AA tokens.
 * - Live streaming whole-word reveal decided ONCE per trace id (never freezes mid-sentence,
 *   respects `prefers-reduced-motion`, renders full Markdown upon completion).
 * - Accepting hides this inline diff while PERMANENTLY keeping `(before, feedback, after)`
 *   in SQLite so future LLM / evening review loops improve instructions.
 */
export function RewriteTraceInline({
  trace,
  busy,
  error,
  onAccept,
  onRevert,
  locale = 'fr',
}: {
  trace: RewriteTrace;
  busy?: boolean;
  error?: string | null;
  onAccept: (traceId: string) => void;
  onRevert: (traceId: string) => void;
  locale?: 'fr' | 'en';
}) {
  const fr = locale === 'fr';
  const pass = Math.max(1, trace.passNumber || 1);
  const passTier = Math.min(3, pass);
  const isOwnerSuggestion = /^(?:Suggestion Owner|Owner suggestion)\b/i.test(trace.feedback);
  const displayFeedback = isOwnerSuggestion
    ? trace.feedback.replace(/^(?:Suggestion Owner|Owner suggestion)\s*·\s*/i, '').trim() || trace.feedback
    : trace.feedback;

  const words = useMemo(() => trace.afterText.match(/\S+\s*/g) ?? [trace.afterText], [trace.afterText]);

  // Decide animation ONCE per trace.id so crossing the 8 s threshold mid-reveal never freezes text.
  const animateForTraceRef = useRef<{ id: string; animate: boolean }>({ id: '', animate: false });
  if (animateForTraceRef.current.id !== trace.id) {
    const animate = shouldAnimateOnMount(trace);
    revealedTraceIds.add(trace.id);
    animateForTraceRef.current = { id: trace.id, animate };
  }
  const willAnimate = animateForTraceRef.current.animate;

  const [revealedWords, setRevealedWords] = useState<number>(() =>
    willAnimate ? Math.min(3, words.length) : words.length,
  );

  // Reset word counter cleanly if the component receives a different trace.id
  useEffect(() => {
    setRevealedWords(willAnimate ? Math.min(3, words.length) : words.length);
  }, [trace.id, willAnimate, words.length]);

  // Drive whole-word reveal to 100% completion once started.
  useEffect(() => {
    if (!willAnimate) return;
    const wordsPerTick = Math.max(1, Math.ceil(words.length / 22));
    const timer = window.setInterval(() => {
      setRevealedWords((prev) => {
        const next = Math.min(words.length, prev + wordsPerTick);
        if (next >= words.length) window.clearInterval(timer);
        return next;
      });
    }, 28);
    return () => window.clearInterval(timer);
  }, [trace.id, willAnimate, words.length]);

  const streaming = willAnimate && revealedWords < words.length;
  const shownStreaming = streaming ? words.slice(0, revealedWords).join('') : trace.afterText;

  const passBadgeLabel = isOwnerSuggestion
    ? fr
      ? 'Suggestion · Modification proposée'
      : 'Suggestion · Proposed edit'
    : fr
      ? pass === 1
        ? 'Passe 1 · Ajout / réécriture agent'
        : pass === 2
          ? 'Passe 2 · 2e raffinement agent'
          : `Passe ${pass} · Itération agent`
      : pass === 1
        ? 'Pass 1 · Agent rewrite'
        : pass === 2
          ? 'Pass 2 · 2nd refinement'
          : `Pass ${pass} · Agent iteration`;

  return (
    <div
      className={`rwt-inline rwt-inline--pass-${passTier}${isOwnerSuggestion ? ' is-owner-suggestion' : ''}${streaming ? ' is-streaming' : ''}`}
      data-rewrite-trace={trace.id}
      data-rewrite-status={trace.status}
      data-rewrite-pass={passTier}
      data-rewrite-author={isOwnerSuggestion ? 'owner' : 'agent'}
      role="region"
      aria-label={isOwnerSuggestion ? (fr ? 'Suggestion de modification' : 'Suggested edit') : (fr ? 'Modification réécrite par l’IA' : 'AI rewrite suggestion')}
    >
      <div className="rwt-inline__head">
        <span className="rwt-inline__badge">
          <History size={12} aria-hidden="true" />
          {passBadgeLabel}
        </span>
        <div className="rwt-inline__actions">
          <button
            type="button"
            className="btn btn--primary btn--sm"
            data-rewrite-accept={trace.id}
            disabled={busy}
            title={fr
              ? 'Valide l’affichage propre et conserve avant + feedback + après pour améliorer les instructions futures'
              : 'Accept clean display while keeping before + feedback + after for future LLM instructions'}
            onClick={() => onAccept(trace.id)}
          >
            <Check size={12} aria-hidden="true" />
            {fr ? 'Accepter' : 'Accept'}
          </button>
          <button
            type="button"
            className="btn btn--ghost btn--sm"
            data-rewrite-revert={trace.id}
            disabled={busy}
            onClick={() => onRevert(trace.id)}
          >
            <RotateCcw size={12} aria-hidden="true" />
            {fr ? 'Annuler' : 'Revert'}
          </button>
        </div>
      </div>

      <div className="rwt-inline__feedback">
        <strong>{isOwnerSuggestion ? (fr ? 'Note :' : 'Note:') : (fr ? 'Ton feedback :' : 'Your feedback:')}</strong> « {displayFeedback} »
      </div>

      {error && (
        <p className="rwt-inline__err" role="alert" style={{ margin: '0 0 8px', fontSize: 12, color: 'var(--danger, #c44536)' }}>
          {error}
        </p>
      )}

      <div className="rwt-inline__diff">
        {trace.beforeText && (
          <div className="rwt-inline__before">
            <span className="rwt-inline__tag">{fr ? 'Avant' : 'Before'}</span>
            <del className="aportal-diff-del">
              <Markdown text={trace.beforeText} className="md--doc" />
            </del>
          </div>
        )}
        <div className="rwt-inline__after">
          <span className="rwt-inline__tag">{isOwnerSuggestion ? (fr ? 'Proposé' : 'Proposed') : (fr ? 'Réécrit' : 'Rewritten')}</span>
          <ins className="aportal-diff-add">
            {streaming ? (
              <>
                {shownStreaming}
                <span className="rwt-inline__caret" aria-hidden="true" />
              </>
            ) : (
              <Markdown text={trace.afterText} className="md--doc" />
            )}
          </ins>
        </div>
      </div>
    </div>
  );
}
