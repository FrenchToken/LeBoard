import { lazy, Suspense, useEffect, useRef, useState, type ReactNode } from 'react';
import { BookOpen, LoaderCircle, Play, RefreshCw, SquareTerminal, TriangleAlert } from 'lucide-react';
import type { AgentSession } from '../../shared/contracts';
import type { TerminalView } from '../../shared/terminal';
import { api, isAbort, toFailure, type ApiFailure } from '../api';
import { failureText, useI18n } from '../i18n';
import { reasonKey, terminalFailure, terminalReason } from '../lib/terminal';
import { useWorkspace } from '../state/workspace';
import { useResource } from '../lib/hooks';
import { requestId } from '../lib/uuid';
import { agentName } from '../lib/agents';
import { providerName } from '../lib/sessions';
import { NativeOpenButton } from './SessionNativeActions';

/** Reasons that pass by themselves: worth checking again. */
const TRANSIENT = new Set(['starting', 'view-limit', 'native-presence-unavailable', 'attach-timeout', 'coordination-worker-busy']);

/*
 * The provider's own CLI, as its shared tmux pane shows it: the same native
 * session iTerm can show, never a new model process. This part decides
 * whether that is possible and asks for a view only on an explicit choice
 * (opening the tab for a pane that already runs, or pressing Resume). xterm
 * itself loads only then. Closing or leaving the view never signals the agent.
 */

function TerminalLoadFailed() {
  const { t } = useI18n();
  return <p className="term-card__text term-card__text--warn" role="alert"><TriangleAlert size={13} aria-hidden="true" />{t.terminal.loadFailed}</p>;
}

const NativeTerminal = lazy(() => import('./NativeTerminal')
  .then(module => ({ default: module.NativeTerminal }))
  .catch(() => ({ default: TerminalLoadFailed })));

type Connection =
  | { phase: 'idle' }
  | { phase: 'opening'; requestId: string }
  | { phase: 'failed'; requestId: string; failure: ApiFailure }
  | { phase: 'open'; view: TerminalView }
  | { phase: 'closed'; reason: string | null };

export function TerminalTab({ session, active, onReadable }: { session: AgentSession; active: boolean; onReadable: () => void }) {
  const { t } = useI18n();
  const { afterMutation } = useWorkspace();
  const x = t.terminal;
  const capability = useResource(`terminal:${session.id}`, (_, signal) => api.terminalCapability(session.id, signal));
  const [connection, setConnection] = useState<Connection>({ phase: 'idle' });
  const attached = useRef(false);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

  const cap = capability.data;
  const provider = providerName(cap?.provider ?? session.provider, t);

  /** `same`: the identity of an open that may already have reached the server, reused so it can never open twice. */
  function open(same?: string) {
    const id = same ?? requestId();
    setConnection({ phase: 'opening', requestId: id });
    api.openTerminal(session.id, id).then(view => {
      if (!alive.current) return;
      setConnection({ phase: 'open', view });
      // A resume changes presence: read it again so the iTerm action names the shared pane.
      if (cap?.mode === 'resume') void afterMutation();
    }, error => {
      if (!alive.current || isAbort(error)) return;
      setConnection({ phase: 'failed', requestId: id, failure: toFailure(error) });
    });
  }

  // A pane that already runs is shown when you open the tab: a view of it starts nothing. Once per explicit open.
  useEffect(() => {
    // After a reconnect, only a fresh read decides: the pane may have exited since.
    if (!active || attached.current || capability.loading || connection.phase !== 'idle' || cap?.available !== true || cap.mode !== 'attach') return;
    attached.current = true;
    open();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, cap, capability.loading, connection.phase]);

  function reconnect() {
    attached.current = false;
    setConnection({ phase: 'idle' });
    capability.reload();
  }

  if (connection.phase === 'open') {
    return (
      <Suspense fallback={<TerminalWaiting text={x.connecting} />}>
        <NativeTerminal key={connection.view.id} view={connection.view} label={x.region(provider, agentName(session))}
          toolbar={<NativeOpenButton session={session} />}
          onClosed={reason => { if (alive.current) setConnection({ phase: 'closed', reason }); }}
          onReconnect={reconnect} />
      </Suspense>
    );
  }

  if (connection.phase === 'closed') {
    const reason = terminalReason(connection.reason, t, provider);
    return (
      <TerminalCard icon={<SquareTerminal size={18} aria-hidden="true" />} title={x.closed.title} text={[reason, x.closed.agentKept].filter(Boolean).join(' ')}>
        <button type="button" className="btn btn--primary btn--sm" onClick={reconnect}><RefreshCw size={14} aria-hidden="true" />{x.closed.reconnect}</button>
        <NativeOpenButton session={session} />
        <ReadableButton onClick={onReadable} />
      </TerminalCard>
    );
  }

  if (capability.loading && !cap) return <TerminalWaiting text={x.checking} />;
  if (!cap) {
    return (
      <TerminalCard icon={<TriangleAlert size={18} aria-hidden="true" />} title={x.checkFailed} text={capability.error ? failureText(capability.error, t) : null} tone="warn">
        <button type="button" className="btn btn--secondary btn--sm" onClick={capability.reload}><RefreshCw size={14} aria-hidden="true" />{t.common.retry}</button>
        <ReadableButton onClick={onReadable} />
      </TerminalCard>
    );
  }

  if (connection.phase === 'opening') return <TerminalWaiting text={cap.mode === 'resume' ? x.resume.busy : x.connecting} />;

  if (connection.phase === 'failed') {
    // The same request again: if the first one did reach the server, nothing opens twice.
    return (
      <TerminalCard icon={<TriangleAlert size={18} aria-hidden="true" />} title={cap.mode === 'resume' ? x.resume.title : x.unavailable.title}
        text={terminalFailure(connection.failure, t)} tone="warn">
        <button type="button" className="btn btn--primary btn--sm" onClick={() => open(connection.requestId)}><RefreshCw size={14} aria-hidden="true" />{t.common.retry}</button>
        <NativeOpenButton session={session} />
        <ReadableButton onClick={onReadable} />
      </TerminalCard>
    );
  }

  if (cap.available && cap.mode === 'resume') {
    return (
      <TerminalCard icon={<SquareTerminal size={18} aria-hidden="true" />} title={x.resume.title} text={x.resume.text(provider)}>
        <button type="button" className="btn btn--primary btn--sm" onClick={() => open()}><Play size={14} aria-hidden="true" />{x.resume.button}</button>
        <ReadableButton onClick={onReadable} />
      </TerminalCard>
    );
  }

  if (cap.available && cap.mode === 'attach') return <TerminalWaiting text={x.connecting} />;

  // A running CLI outside tmux, a session the Codex app holds, an unknown identity: said plainly, with the native way to reach it.
  return (
    <TerminalCard icon={<SquareTerminal size={18} aria-hidden="true" />} title={x.unavailable.title} text={terminalReason(cap.reason, t, provider)}>
      {/* Only a passing state offers to check again; a lasting limitation offers the native way instead. */}
      {cap.reason && TRANSIENT.has(reasonKey(cap.reason)) && (
        <button type="button" className="btn btn--secondary btn--sm" onClick={capability.reload} disabled={capability.loading}>
          <RefreshCw size={14} className={capability.loading ? 'spin' : undefined} aria-hidden="true" />{t.common.retry}
        </button>
      )}
      <NativeOpenButton session={session} />
      <ReadableButton onClick={onReadable} />
    </TerminalCard>
  );
}

function ReadableButton({ onClick }: { onClick: () => void }) {
  const { t } = useI18n();
  return <button type="button" className="btn btn--ghost btn--sm" onClick={onClick}><BookOpen size={14} aria-hidden="true" />{t.terminal.unavailable.readable}</button>;
}

function TerminalWaiting({ text }: { text: string }) {
  return <div className="term-card term-card--wait" role="status"><LoaderCircle size={15} className="spin" aria-hidden="true" /><span>{text}</span></div>;
}

function TerminalCard({ icon, title, text, tone, children }: { icon: ReactNode; title: string; text: string | null; tone?: 'warn'; children: ReactNode }) {
  return (
    <div className={`term-card${tone ? ` term-card--${tone}` : ''}`}>
      <div className="term-card__box">
        <span className="term-card__icon">{icon}</span>
        <div className="term-card__body">
          <h2 className="term-card__title">{title}</h2>
          {text && <p className="term-card__text">{text}</p>}
          <div className="term-card__actions">{children}</div>
        </div>
      </div>
    </div>
  );
}
