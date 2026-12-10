import { systemText } from '../i18n/system';
import { Fragment } from 'react';
import type { AgentSession } from '../../shared/contracts';
import { REACH_TONE, displayId, signalAge } from '../lib/agents';
import { useI18n } from '../i18n';
import { CopyButton } from './Copy';

export function AgentReach({ session }: { session: AgentSession }) {
  const { t } = useI18n();
  const status = session.reachability?.status ?? 'not-registered';
  const reach = t.reach[status];
  return <span className={`agent-badge agent-badge--${REACH_TONE[status]}`} title={systemText(session.reachability?.reason, t.locale) ?? reach.hint}><i aria-hidden="true" />{reach.label}</span>;
}

/** Known native signal values are named; an unknown one is shown as the provider wrote it. */
export function AgentSignal({ session, now }: { session: AgentSession; now: number }) {
  const { t, f } = useI18n();
  const signal = session.nativeSignal;
  if (!signal) return <p className="agent-signal muted">{t.agentStatus.unconfirmed(f.relativeTime(session.lastActivityAt, now))}</p>;
  const old = signalAge(session, now) === 'old';
  return <p className={`agent-signal${old ? ' is-old' : ''}`} title={`${systemText(signal.source, t.locale)} · ${f.fullDateTime(signal.observedAt)}`}>
    {t.agentStatus.signals[signal.value] ?? signal.value}<span> · {f.relativeTime(signal.observedAt, now)}{old ? t.agentStatus.oldSignal : ''}</span>
  </p>;
}

/** Presence only: says a process holds the session, never that the model is working. */
export function PresenceBadge({ session, now }: { session: AgentSession; now: number }) {
  const { t, f } = useI18n();
  const presence = session.presence;
  if (!presence) return <span className="agent-badge agent-badge--muted" title={t.agentStatus.historyTitle}>{t.agentStatus.history}</span>;
  if (presence.status === 'open') {
    return <span className="agent-badge agent-badge--ok" title={t.agentStatus.openTitle(systemText(presence.source, t.locale), f.fullDateTime(presence.observedAt))}><i aria-hidden="true" />{t.agentStatus.open}</span>;
  }
  return <span className="agent-badge agent-badge--warn" title={t.agentStatus.lastPresenceTitle(f.fullDateTime(presence.observedAt), systemText(presence.source, t.locale))}>
    {t.agentStatus.lastPresence(f.relativeTime(presence.observedAt, now))}
  </span>;
}

/**
 * Line breaks only after a hyphen, so a UUID segment is never cut in the middle.
 * The first segment (8 characters for a UUID) is emphasised like a short git
 * hash. The text content stays the exact identifier for selection and search.
 */
function IdText({ value }: { value: string }) {
  const parts = value.split('-');
  if (parts.length < 2) return <><b>{value.slice(0, 8)}</b>{value.slice(8)}</>;
  return <>{parts.map((part, index) => (
    <Fragment key={index}>
      {index > 0 && <><span className="agent-id__dash">-</span><wbr /></>}
      {index === 0 ? <b>{part}</b> : <span className="agent-id__seg">{part}</span>}
    </Fragment>
  ))}</>;
}

/**
 * The full identifier, never cut. Label and copy sit on their own line above,
 * so the identifier gets the whole card width and usually fits on one line.
 */
export function SessionIdLine({ session, large = false, inline = false }: { session: AgentSession; large?: boolean; inline?: boolean }) {
  const { t } = useI18n();
  const { label, value, native } = displayId(session, t);
  // One line in a header: label, the whole identifier, copy. Still never shortened.
  if (inline) return (
    <span className="agent-id agent-id--inline">
      <span className="agent-id__label" title={native ? t.agentStatus.nativeIdTitle : t.agentStatus.otherIdTitle}>{label}</span>
      <code className="agent-id__value" title={value}><IdText value={value} /></code>
      <CopyButton value={value} label={t.agentStatus.copyFullId(value)} />
    </span>
  );
  return (
    <div className={`agent-id${large ? ' agent-id--large' : ''}`}>
      <div className="agent-id__head">
        <span className="agent-id__label" title={native ? t.agentStatus.nativeIdTitle : t.agentStatus.otherIdTitle}>{label}</span>
        <CopyButton value={value} label={t.agentStatus.copyFullId(value)} text={t.common.copy} />
      </div>
      <code className="agent-id__value" title={value}><IdText value={value} /></code>
    </div>
  );
}
