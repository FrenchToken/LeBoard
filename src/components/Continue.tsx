import { useRef, useState } from 'react';
import { ChevronDown, Copy, LoaderCircle, Split, TriangleAlert } from 'lucide-react';
import type { AgentSession } from '../../shared/contracts';
import type { CompanionProvider } from '../../shared/companion';
import type { ContinueInput } from '../../shared/continuation';
import { useI18n, type Messages } from '../i18n';
import { Link, paths } from '../router';
import { useUi } from '../state/ui';
import { useWorkspace } from '../state/workspace';
import { useCompanion, asApiFailure } from '../state/companion';
import { continuationStore, isSettled, useContinuation, type ContinuationAttempt } from '../state/continuations';
import { agentName } from '../lib/agents';
import { nativeActionsOf, nativeReason } from '../lib/native';
import { isTaskOnly } from '../lib/roster';
import { providerName } from '../lib/sessions';
import { companionFailure, companionReason, reasonLine } from '../lib/companionErrors';
import { ActionMenu, anchorOf, type Anchor, type MenuEntry } from './ChatControls';
import { CopyButton } from './Copy';

/*
 * Continuing a conversation into a new native one. Two modes, chosen
 * explicitly and named on each choice:
 * - fork (same provider, a genuine conversation): the provider's own fork,
 *   with its full history;
 * - copy (the other provider, or a task-only subagent with either): a new
 *   conversation that starts with a labelled copy of recent visible messages.
 * The original conversation is unchanged. A task-only subagent is copied from
 * its own messages, never forked, and never stands in for its parent.
 */

export interface ContinueOption { provider: CompanionProvider; mode: ContinueInput['mode']; label: string; detail: string; enabled: boolean; hint: string | null }

export function useContinueOptions(session: AgentSession): ContinueOption[] {
  const { t } = useI18n();
  const companion = useCompanion();
  const c = t.companion.continue;
  const taskOnly = isTaskOnly(session);
  const own = session.provider === 'claude' || session.provider === 'codex' ? session.provider : null;
  const available = (provider: CompanionProvider) => {
    const known = companion.snapshot?.providers.find(item => item.provider === provider);
    // Before the first read, the server decides; afterwards an absent CLI is said up front.
    if (!known) return { enabled: true, hint: null };
    return { enabled: known.available, hint: known.available ? null : companionReason(known.reason, t)?.text ?? c.unavailable(providerName(provider, t)) };
  };
  const options: ContinueOption[] = [];
  if (own && !taskOnly) {
    const fork = nativeActionsOf(session).fork;
    options.push({
      provider: own, mode: 'native-fork', label: c.fork(providerName(own, t)), detail: c.forkDetail,
      enabled: fork.enabled, hint: fork.enabled ? null : nativeReason(fork.reason, t),
    });
  }
  for (const provider of ['claude', 'codex'] as const) {
    if (!taskOnly && provider === own) continue;
    const state = available(provider);
    options.push({ provider, mode: 'context-copy', label: c.copy(providerName(provider, t)), detail: taskOnly ? c.copyDetailChild : c.copyDetail, ...state });
  }
  return options;
}

/** Starts a continuation and says its outcome as a notification, wherever it was started from. */
export function useStartContinuation() {
  const { notify } = useUi();
  const { afterMutation } = useWorkspace();
  return (session: AgentSession, option: ContinueOption, questionId?: string) => {
    void continuationStore.start(session.id, option.provider, option.mode, questionId).then(attempt => {
      const created = delivered(attempt);
      notify({
        tone: attempt.phase === 'ready' ? 'success' : created ? 'neutral' : 'danger',
        title: m => continuationTitle(attempt, m), detail: m => continuationDetail(attempt, m),
      });
      // The new conversation, and its verified lineage, appear on the next read.
      if (attempt.phase === 'ready' || created) void afterMutation();
    });
  };
}

/** A context copy whose initialization accepted the copy: the new conversation exists, whatever happened to opening it. */
const delivered = (attempt: ContinuationAttempt) => attempt.input.mode === 'context-copy' && attempt.receipt?.contextDelivered === true;

/**
 * Menu entries for a chat's ⋯ menu. `questionId`: started from that Inbox
 * question, so the copy carries the question as displayed, even when it only
 * exists in a tool call.
 */
export function useContinueEntries(session: AgentSession, questionId?: string): MenuEntry[] {
  const options = useContinueOptions(session);
  const start = useStartContinuation();
  const attempt = useContinuation(session.id);
  const running = attempt !== undefined && !isSettled(attempt.phase);
  const { t } = useI18n();
  // One line each: the verb and provider, a one-word tag (history or copy), the full detail spoken and in the tooltip.
  return options.map(option => ({
    kind: 'item' as const, key: `continue-${option.mode}-${option.provider}`, label: option.label,
    tag: option.mode === 'native-fork' ? t.companion.continue.forkTag : t.companion.continue.copyTag, note: option.detail,
    icon: option.mode === 'native-fork' ? <Split size={14} /> : <Copy size={14} />,
    hint: option.hint ?? undefined, disabled: !option.enabled || running, onSelect: () => start(session, option, questionId),
  }));
}

export function ContinueButton({ session, questionId, className = 'btn btn--secondary btn--sm' }: { session: AgentSession; questionId?: string; className?: string }) {
  const { t } = useI18n();
  const entries = useContinueEntries(session, questionId);
  const attempt = useContinuation(session.id);
  const [anchor, setAnchor] = useState<Anchor | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const running = attempt !== undefined && !isSettled(attempt.phase);
  if (!entries.length) return null;
  return (
    <>
      <button ref={button} type="button" className={`${className} continue-btn`} aria-haspopup="menu" aria-expanded={anchor !== null} aria-busy={running || undefined}
        title={t.companion.continue.menu(agentName(session))} onClick={event => setAnchor(anchor ? null : anchorOf(event.currentTarget))}>
        {running ? <LoaderCircle size={14} className="spin" aria-hidden="true" /> : <Split size={14} aria-hidden="true" />}
        <span className="native__label">{t.companion.continue.button}</span><ChevronDown size={12} aria-hidden="true" />
      </button>
      {anchor && <ActionMenu anchor={anchor} label={t.companion.continue.menu(agentName(session))} entries={entries} align="start"
        onClose={focus => { setAnchor(null); if (focus) button.current?.focus(); }} />}
    </>
  );
}

function continuationTitle(attempt: ContinuationAttempt, m: Messages): string {
  const c = m.companion.continue;
  const provider = providerName(attempt.input.provider, m);
  if (attempt.phase === 'ready') {
    if (attempt.receipt?.action?.outcome === 'simulated') return c.simulated;
    return attempt.input.mode === 'native-fork' ? c.readyFork(provider) : c.readyCopy(provider);
  }
  // A copy that arrived exists even when opening it failed or is unconfirmed; one that did not is not claimed.
  if (attempt.phase === 'failed') return delivered(attempt) ? c.deliveredNotOpened(provider) : c.failed(provider);
  if (attempt.phase === 'uncertain') return delivered(attempt) ? c.deliveredUncertain(provider) : c.uncertain;
  if (attempt.phase === 'lost') return c.lost;
  return attempt.phase === 'sending' ? c.sending : c.preparing(provider, attempt.input.mode);
}

function continuationDetail(attempt: ContinuationAttempt, m: Messages): string {
  const c = m.companion.continue;
  const receipt = attempt.receipt;
  const created = delivered(attempt);
  const copied = receipt?.copied ? c.copied(receipt.copied.messages, receipt.copied.truncated) : null;
  if (created && (attempt.phase === 'failed' || attempt.phase === 'uncertain')) {
    return [copied, receipt?.nativeId ? (m.locale === 'fr' ? 'Nouvelle conversation créée' : 'New conversation created') : null, attempt.phase === 'failed' ? c.deliveredNote : null].filter(Boolean).join(' · ');
  }
  if (attempt.phase === 'failed') {
    const reason = receipt?.error ? reasonLine(companionReason(receipt.error, m, true), m)
      : attempt.failure ? reasonLine(companionFailure(asApiFailure(attempt.failure), m, true), m) : '';
    // An ID captured before initialization finished does not mean the copy arrived: it is not shown as a conversation.
    const undelivered = attempt.input.mode === 'context-copy' && receipt?.nativeId ? c.notDelivered : null;
    return [reason, undelivered].filter(Boolean).join(' ');
  }
  if (attempt.phase !== 'ready') return '';
  const parts = [
    attempt.input.mode === 'context-copy' ? copied : null,
    receipt?.nativeId ? (m.locale === 'fr' ? 'Nouvelle conversation créée' : 'New conversation created') : c.newIdPending,
  ];
  return parts.filter(Boolean).join(' · ');
}

/** Where a continuation stands, beside the actions that started it; dismissible once settled. */
export function ContinuationNote({ sessionId }: { sessionId: string }) {
  const { t } = useI18n();
  const attempt = useContinuation(sessionId);
  if (!attempt) return null;
  const c = t.companion.continue;
  const settled = isSettled(attempt.phase);
  const created = delivered(attempt);
  const tone = attempt.phase === 'failed' ? (created ? ' is-partial' : ' is-failed') : attempt.phase === 'ready' ? ' is-ready' : '';
  const nativeId = attempt.receipt?.nativeId ?? null;
  // An ID is offered only for a conversation known to exist: a fork that is ready, or a copy that arrived.
  const showId = nativeId !== null && (attempt.input.mode === 'native-fork' ? attempt.phase === 'ready' : created);
  const detail = continuationDetail(attempt, t);
  return (
    <div className={`continue-note${tone}`} role={attempt.phase === 'failed' && !created ? 'alert' : 'status'}>
      {settled
        ? attempt.phase === 'failed' ? <TriangleAlert size={13} aria-hidden="true" /> : attempt.input.mode === 'native-fork' ? <Split size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />
        : <LoaderCircle size={13} className="spin" aria-hidden="true" />}
      <span className="continue-note__text">
        <strong>{continuationTitle(attempt, t)}</strong>
        {detail && <span> · {detail}</span>}
        {attempt.phase === 'lost' && attempt.failure?.status === 404 && <span> · {c.lostNotFound}</span>}
      </span>
      {showId && nativeId && <CopyButton value={nativeId} label={t.locale === 'fr' ? 'Copier la référence' : 'Copy conversation reference'} />}
      {showId && nativeId && created && attempt.phase !== 'ready' && (
        <Link to={paths.agents(null, `?q=${encodeURIComponent(nativeId)}&archived=all`)} className="btn btn--ghost btn--sm">{c.findIt}</Link>
      )}
      {attempt.phase === 'lost' && attempt.failure?.status === 404 && (
        <button type="button" className="btn btn--ghost btn--sm" onClick={() => continuationStore.resend(sessionId)}>{c.resend}</button>
      )}
      {settled && <button type="button" className="btn btn--ghost btn--sm" onClick={() => continuationStore.dismiss(sessionId)}>{c.dismiss}</button>}
    </div>
  );
}
