import type { AgentSession, Provider } from '../../shared/contracts';
import { statusKind, statusProgress } from '../lib/status';
import { observationHint, stateLabel } from '../lib/sessions';
import { initials } from '../lib/text';
import { useI18n } from '../i18n';

export function BrandMark({ size = 22, lit = false }: { size?: number; lit?: boolean }) {
  return (
    <svg className="brand-mark" width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
      <rect x="2" y="2" width="9" height="9" rx="2.6" fill="currentColor" />
      <rect x="2" y="13" width="9" height="9" rx="2.6" fill="currentColor" opacity="0.55" />
      <rect x="13" y="13" width="9" height="9" rx="2.6" fill="currentColor" opacity="0.8" />
      <rect x="13" y="2" width="9" height="9" rx="2" className={lit ? 'brand-mark__signal is-lit' : 'brand-mark__signal'} />
    </svg>
  );
}

function piePath(fraction: number, radius: number): string {
  const angle = fraction * Math.PI * 2;
  const x = 8 + radius * Math.sin(angle);
  const y = 8 - radius * Math.cos(angle);
  const large = fraction > 0.5 ? 1 : 0;
  return `M8 8 L8 ${8 - radius} A${radius} ${radius} 0 ${large} 1 ${x.toFixed(3)} ${y.toFixed(3)} Z`;
}

/** Progress by the board's own column order: empty, pie, or quiet check when done. */
export function StatusGlyph({ status, order, size = 14 }: { status: string; order: string[]; size?: number }) {
  const kind = statusKind(status);
  const fraction = statusProgress(status, order);
  return (
    <svg className={`status-glyph status-glyph--${kind}`} width={size} height={size} viewBox="0 0 16 16" aria-hidden="true">
      {kind === 'none' ? (
        <circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" strokeWidth="1.5" strokeDasharray="2.2 2.3" />
      ) : kind === 'done' ? (
        <>
          <circle cx="8" cy="8" r="7" fill="currentColor" />
          <path d="M4.9 8.3 7 10.3 11.2 5.9" fill="none" style={{ stroke: 'var(--surface)' }} strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
        </>
      ) : (
        <>
          <circle cx="8" cy="8" r="6.25" fill="none" stroke="currentColor" strokeWidth="1.5" />
          {fraction > 0 && <path d={piePath(fraction, 3.6)} fill="currentColor" />}
        </>
      )}
    </svg>
  );
}

/** GitHub issue state, distinct from any project status: open ring, closed check, draft dashed ring. */
export function IssueGlyph({ state, size = 14 }: { state: 'open' | 'closed' | 'draft'; size?: number }) {
  return (
    <svg className={`issue-glyph issue-glyph--${state}`} width={size} height={size} viewBox="0 0 16 16" aria-hidden="true">
      {state === 'closed' ? (
        <>
          <circle cx="8" cy="8" r="7" fill="currentColor" />
          <path d="M4.9 8.3 7 10.3 11.2 5.9" fill="none" style={{ stroke: 'var(--surface)' }} strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
        </>
      ) : (
        <>
          <circle cx="8" cy="8" r="6.25" fill="none" stroke="currentColor" strokeWidth="1.5" strokeDasharray={state === 'draft' ? '2.2 2.3' : undefined} />
          {state === 'open' && <circle cx="8" cy="8" r="1.8" fill="currentColor" />}
        </>
      )}
    </svg>
  );
}

export function StateDot({ session, withLabel = false }: { session: AgentSession; withLabel?: boolean }) {
  const { t } = useI18n();
  const label = stateLabel(session, t);
  const live = session.observation === 'live';
  return (
    <span className="state" title={`${label}. ${observationHint(session, t)}`}>
      <span className={`state-dot state-dot--${session.state}${live ? ' is-live' : ''}`} aria-hidden="true" />
      {withLabel ? <span className="state__label">{label}</span> : <span className="sr-only">{label}</span>}
    </span>
  );
}

export function ProviderGlyph({ provider, size = 14 }: { provider: Provider; size?: number }) {
  return (
    <svg className={`provider-glyph provider-glyph--${provider}`} width={size} height={size} viewBox="0 0 16 16" aria-hidden="true">
      {provider === 'claude' ? (
        <g stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
          <path d="M8 1.8v12.4M1.8 8h12.4M3.6 3.6l8.8 8.8M12.4 3.6l-8.8 8.8" />
        </g>
      ) : provider === 'codex' ? (
        <>
          <path d="M8 1.6 13.6 4.8v6.4L8 14.4 2.4 11.2V4.8Z" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
          <path d="M6.2 6.4 8 8l-1.8 1.6M8.9 10h1.6" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
        </>
      ) : provider === 'gemini' ? (
        <path d="M8 1.4C8.5 5.2 10.8 7.5 14.6 8 10.8 8.5 8.5 10.8 8 14.6 7.5 10.8 5.2 8.5 1.4 8 5.2 7.5 7.5 5.2 8 1.4Z" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
      ) : (
        <>
          <circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" strokeWidth="1.5" />
          <circle cx="8" cy="8" r="2" fill="currentColor" />
        </>
      )}
    </svg>
  );
}

export function LabelChip({ label }: { label: string }) {
  return (
    <span className="chip" title={label}>
      {label}
    </span>
  );
}

export function Avatar({ login }: { login: string }) {
  return (
    <span className="avatar" title={`@${login}`}>
      {initials(login)}
    </span>
  );
}
