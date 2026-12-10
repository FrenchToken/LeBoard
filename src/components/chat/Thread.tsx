import { createContext, useContext, type ReactNode } from 'react';
import { Check, LoaderCircle, TriangleAlert } from 'lucide-react';
import { useI18n, useLocaleOrEnglish } from '../../i18n';

/*
 * One message anatomy for every chat surface (#220): the agent page, a docked chat and a group.
 * Type comes from the shared chat tokens in `chat-thread.css` (one scale, CSS variables).
 * An agent's message reads as the agent: face, its name, its time. Never the provider.
 * Your own message is a bubble on the right with its time under it.
 */

export type ThreadAuthor = { name: string; face?: ReactNode };

/** The agent that speaks in this thread. A page sets it once; rows read it instead of the provider name. */
export const ThreadAuthorContext = createContext<ThreadAuthor | null>(null);
export const useThreadAuthor = () => useContext(ThreadAuthorContext);

export { ellipsis, toolStateOf, type ToolState } from '../../lib/chatThread';
import type { ToolState } from '../../lib/chatThread';

/** Done, Failed or Running: an icon and a word, never colour alone. */
export function ToolBadge({ state }: { state: ToolState }) {
  const fr = useLocaleOrEnglish() === 'fr';
  const word = state === 'ok' ? (fr ? 'Terminé' : 'Done') : state === 'failed' ? (fr ? 'Échec' : 'Failed') : (fr ? 'En cours' : 'Running');
  const Icon = state === 'ok' ? Check : state === 'failed' ? TriangleAlert : LoaderCircle;
  return <span className={`tbadge tbadge--${state}`} data-tool-state={state}><Icon size={13} aria-hidden="true" className={state === 'running' ? 'tbadge__spin' : undefined} />{word}</span>;
}

/** The line above an agent's message: face, name, then quiet meta (model, time) and an optional badge. */
export function MessageMeta({ name, face, at, extra, badge, actions, title }: {
  name: ReactNode; face?: ReactNode; at?: string | null; extra?: ReactNode; badge?: ReactNode; actions?: ReactNode; title?: string;
}) {
  const { f } = useI18n();
  return <header className="msg__meta tmsg__meta">
    {face ? <span className="tmsg__face" aria-hidden="true">{face}</span> : null}
    <span className="msg__who tmsg__who">{name}</span>
    {extra ? <span className="tmsg__extra">{extra}</span> : null}
    {at ? <time className="tmsg__time" dateTime={at} title={title ?? f.fullDateTime(at)}>{f.clockTime(at)}</time> : null}
    {badge}
    {actions ? <span className="msg__tools tmsg__acts">{actions}</span> : null}
  </header>;
}

/**
 * One message. `mine`: your bubble on the right, its time below. Otherwise the author's meta line, then the body.
 * `continued`: the same author as the row above; the meta line folds to keep a run of messages calm.
 */
export function ThreadMessage({ mine = false, author, at, badge, extra, actions, id, className = '', role, continued = false, children, data }: {
  mine?: boolean; author?: ThreadAuthor | null; at?: string | null; badge?: ReactNode; extra?: ReactNode; actions?: ReactNode;
  id?: string; className?: string; role?: string; continued?: boolean; children: ReactNode; data?: Record<string, string | undefined>;
}) {
  const { t, f } = useI18n(), fr = t.locale === 'fr';
  const kind = role ?? (mine ? 'user' : 'assistant');
  const attrs = Object.fromEntries(Object.entries(data ?? {}).filter(([, value]) => value !== undefined).map(([key, value]) => [`data-${key}`, value]));
  if (mine) return <article id={id} className={`msg msg--${kind} tmsg tmsg--mine ${className}`.trim()} {...attrs}>
    <div className="msg__content tmsg__bubble">{children}</div>
    <footer className="tmsg__foot">
      <span className="sr-only">{fr ? 'Vous' : 'You'}</span>
      {at ? <time className="tmsg__time" dateTime={at} title={f.fullDateTime(at)}>{f.clockTime(at)}</time> : null}
      {badge}
      {actions ? <span className="tmsg__acts">{actions}</span> : null}
    </footer>
  </article>;
  return <article id={id} className={`msg msg--${kind} tmsg tmsg--agent${continued ? ' is-continued' : ''} ${className}`.trim()} {...attrs}>
    {continued ? <span className="sr-only">{author?.name}</span> : <MessageMeta name={author?.name ?? ''} face={author?.face} at={at} extra={extra} badge={badge} actions={actions} />}
    <div className="msg__content tmsg__body">{children}</div>
  </article>;
}

/** A quiet centred line inside a thread: a skip, a pause, a day. */
export function ThreadNote({ icon, children, className = '' }: { icon?: ReactNode; children: ReactNode; className?: string }) {
  return <p className={`tnote ${className}`.trim()}>{icon ? <span className="tnote__icon" aria-hidden="true">{icon}</span> : null}<span>{children}</span></p>;
}
