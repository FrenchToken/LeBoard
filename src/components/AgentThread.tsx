import type { ReactNode } from 'react';
import { useSessionHistory, type SessionHistory } from '../lib/history';
import { SessionConversation } from '../views/Sessions';
import '../styles/agent-thread.css';

/*
 * One agent's conversation in a fixed-height shell: only the message list scrolls, the composer stays pinned at the
 * bottom, the list follows new messages while you are at the bottom and offers "Jump to latest" when you are not.
 * Long threads are windowed by the reader (only the rows near the view are in the page).
 *
 * The shell fills its parent. Give the parent a height (the agent page pane, a docked chat, a sheet).
 */

/** The fixed-height frame. Anything inside that renders a `ConversationReader` scrolls only its list. */
export function ThreadShell({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={className ? `thread-shell ${className}` : 'thread-shell'} data-thread-shell="">{children}</div>;
}

/**
 * A ready-made thread for one session, read only unless the host passes a composer in `foot`.
 * Docked chats use it as `<AgentThread sessionId={id} />` inside a box with a height.
 */
export function AgentThread({ sessionId, history, readOnly = true, foot, className }: {
  sessionId: string;
  /** The page's own read, when it already has one: nothing is read twice. */
  history?: SessionHistory;
  readOnly?: boolean;
  foot?: ReactNode;
  className?: string;
}) {
  return history ? <ThreadBody sessionId={sessionId} history={history} readOnly={readOnly} foot={foot} className={className} />
    : <OwnHistory sessionId={sessionId} readOnly={readOnly} foot={foot} className={className} />;
}

function OwnHistory(props: { sessionId: string; readOnly: boolean; foot?: ReactNode; className?: string }) {
  const history = useSessionHistory(props.sessionId);
  return <ThreadBody {...props} history={history} />;
}

function ThreadBody({ sessionId, history, readOnly, foot, className }: { sessionId: string; history: SessionHistory; readOnly: boolean; foot?: ReactNode; className?: string }) {
  return <ThreadShell className={className}>
    <SessionConversation id={sessionId} detail={history} header={false} showLinkAction={false} legacyActions={false} readOnly={readOnly} foot={foot} showNativeLive />
  </ThreadShell>;
}
