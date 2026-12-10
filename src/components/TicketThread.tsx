import { useEffect } from 'react';
import { ArrowRight, CheckCircle2, FileText, MessageCircleQuestion, TrendingUp } from 'lucide-react';
import type { ThreadEntry, ThreadKind } from '../../shared/ticket-thread';
import { api } from '../api';
import { useI18n } from '../i18n';
import { useNow, useResource, useVisibleInterval } from '../lib/hooks';
import { isObserver } from '../lib/uiTelemetry';
import { privateName } from '../lib/privateName';
import { navigate, paths } from '../router';
import { AgentLink } from './AgentLink';
import { DocSection } from './DocPage';

/*
 * #374: « Fil du ticket ». The whole trace of the work on one ticket, in time order: spec notes, cards to him with his
 * answer, progress lines, messages between agents, end summaries. Agents write it with board_work action comment; the
 * Board copies the cards itself. Read-only here.
 */
const ICON: Record<ThreadKind, typeof FileText> = { spec: FileText, question: MessageCircleQuestion, progress: TrendingUp, message: ArrowRight, end: CheckCircle2 };
/** A conversation the Board can open: a native one, or a Claude Code sub-agent's own transcript. */
const chatTarget = (sessionId: string | null) => sessionId && /^(claude|codex):[a-f0-9-]{36}(:agent:[a-z0-9_-]+)?$/i.test(sessionId) ? sessionId : null;
const prLabel = (url: string) => { const m = /\/([^/]+)\/pull\/(\d+)$/.exec(url); return m ? `${m[1]}#${m[2]}` : url; };

export function TicketThreadSection({ itemId, refreshKey }: { itemId: string; refreshKey: string | null }) {
  const w = useI18n().t.workItem;
  const thread = useResource(`work-item-thread:${itemId}`, (_, signal) => api.workItemThread(itemId, signal));
  useVisibleInterval(thread.refresh, 15_000);
  // A new work snapshot (an agent wrote, a card was answered) reads the thread again at once.
  useEffect(() => { if (refreshKey) thread.refresh(); }, [refreshKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const entries = thread.data?.entries ?? [];
  return (
    <DocSection id="thread" title={w.thread} count={entries.length || undefined}>
      {!thread.data && (thread.error
        ? <p className="doc-quiet doc-none" role="alert">{w.threadFailed}</p>
        : <p className="doc-quiet doc-none" role="status">{w.threadLoading}</p>)}
      {thread.data && !entries.length && <p className="doc-quiet doc-none">{w.threadEmpty}</p>}
      {entries.length > 0 && <ol className="doc-thread">{entries.map(entry => <ThreadRow key={entry.id} entry={entry} />)}</ol>}
    </DocSection>
  );
}

function ThreadRow({ entry }: { entry: ThreadEntry }) {
  const { t, f } = useI18n(), w = t.workItem;
  const now = useNow();
  const Icon = ICON[entry.kind];
  const author = privateName(entry.author.name, 'agent');
  const q = entry.question;
  const cardHref = q ? paths.inbox(q.cardId, isObserver() ? '?observer=1' : undefined) : null;
  return (
    <li className="doc-thread__e" data-thread-kind={entry.kind} data-thread-entry={entry.id}>
      <span className={`doc-thread__icon is-${entry.kind}`} aria-hidden="true"><Icon size={15} /></span>
      <div className="doc-thread__main">
        <div className="doc-thread__top">
          <AgentLink target={chatTarget(entry.author.sessionId)} name={author} className="doc-thread__who">{author}</AgentLink>
          <span className="doc-thread__kind">{q?.private ? w.threadPrivate : w.threadKinds[entry.kind]}</span>
          {entry.to && <span className="doc-thread__to">
            <AgentLink target={chatTarget(entry.to.sessionId)} name={privateName(entry.to.name, 'agent')} className="doc-thread__who">{w.threadTo(privateName(entry.to.name, 'agent'))}</AgentLink>
            {entry.to.readAt && <span className="doc-quiet"> · {w.threadRead}</span>}
          </span>}
          <time className="doc-quiet doc-thread__at" dateTime={entry.at} title={f.fullDateTime(entry.at)}>{f.relativeTime(entry.at, now)}</time>
        </div>
        {q?.title && <div className="doc-thread__title">{q.title}</div>}
        {entry.text && <div className="doc-thread__text">{privateName(entry.text, 'conversation')}</div>}
        {entry.end && (entry.end.delivered || entry.end.prs.length > 0) && <div className="doc-thread__meta">
          {entry.end.delivered && <span className="doc-thread__badge">{w.threadDelivered}</span>}
          {entry.end.prs.map(url => <a key={url} className="doc-link" href={url} target="_blank" rel="noreferrer">{prLabel(url)}</a>)}
        </div>}
        {q && <div className="doc-thread__meta">
          {cardHref && <a className="doc-link" href={cardHref} onClick={event => { if (event.metaKey || event.ctrlKey || event.button !== 0) return; event.preventDefault(); navigate(cardHref); }}>{w.threadOpenCard}</a>}
          {!q.answer && <span className="doc-quiet">{q.status === 'closed' ? w.threadClosed : w.threadWaiting}</span>}
        </div>}
        {q?.answer && !q.private && <div className="doc-thread__answer">
          <div className="doc-thread__answer-h">{q.answer.via === 'chat' ? w.threadAnswerChat : w.threadAnswer}<span className="doc-quiet"> · {f.relativeTime(q.answer.at, now)}</span></div>
          <div className="doc-thread__text">{q.answer.text}</div>
        </div>}
        {entry.mirror.state === 'failed' && <div className="doc-quiet doc-thread__sync">{w.threadGithubFailed}</div>}
      </div>
    </li>
  );
}
