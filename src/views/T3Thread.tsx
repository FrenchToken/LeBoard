// #530, slice 2b: `/t3/threads/:id`, one T3 Code thread, read only. Slice 2c: the header names the thread (its T3 title)
// and its project when known; the raw id stays in the title's tooltip.
// Reached by a direct address only: no menu, list or chat links here yet (the switch from the Agents chat is a later
// slice and needs the owner's yes). No composer: the Board sends nothing to T3 Code from this page.

import { useLayoutEffect, useRef } from 'react';
import { LoaderCircle, PlugZap, RefreshCw, TriangleAlert } from 'lucide-react';
import { failureText, useI18n } from '../i18n';
import { ApiFailure } from '../api';
import { T3Timeline } from '../components/T3Timeline';
import { useT3Thread } from '../lib/t3Timeline';
import type { T3ThreadView as T3View } from '../../shared/t3-chat';

/** Within this many pixels of the end, the view follows new text; further up, it stays where the reader is. */
const FOLLOW_SLACK_PX = 48;

export function T3ThreadView({ threadId }: { threadId: string }) {
  const { t } = useI18n();
  const c = t.t3chat;
  const { read, retry } = useT3Thread(threadId);
  const view = read.status === 'ready' ? read.view : null;
  const timeline = view?.timeline ?? null;
  const scroller = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  // Follow the end only when the thread itself changes (new rows, streamed text), never on a fold the reader opens.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && following.current) el.scrollTop = el.scrollHeight;
  }, [timeline]);
  const onScroll = () => {
    const el = scroller.current;
    if (el) following.current = el.scrollHeight - el.scrollTop - el.clientHeight <= FOLLOW_SLACK_PX;
  };
  const down = view && view.engine.state === 'not-connected' ? view.engine : null;
  // The thread's own title once T3 sent it; before that, or with none, the page's name.
  const heading = timeline ? timeline.title ?? c.untitled : c.title;
  const status = timeline?.waitingForApproval ? c.waitingApproval : timeline?.working ? c.working : null;

  return <section className="view t3view" data-t3-view={read.status} data-engine={view?.engine.state}>
    <header className="t3view__head">
      <div className="t3view__col t3view__head-row">
        <h1 className="t3view__title" title={c.threadTooltip(threadId)} data-t3-title>{heading}</h1>
        <span className="t3view__pill">{c.readOnly}</span>
        <span className="t3view__live" role="status" data-t3-live>{status ? <><i aria-hidden="true" />{status}</> : null}</span>
      </div>
      {/* The thread id stays in the title's tooltip only. The line keeps its height before the snapshot comes. */}
      <p className="t3view__col t3view__sub" data-t3-sub>{timeline ? <>{c.title}{timeline.projectName ? <> · <span data-t3-project>{c.project(timeline.projectName)}</span></> : null}</> : '\u00a0'}</p>
    </header>
    <div className="t3view__scroll" ref={scroller} onScroll={onScroll} data-t3-scroll>
      <div className="t3view__col">
        {read.status === 'loading' ? <p className="t3view__wait" role="status"><LoaderCircle size={14} className="spin" aria-hidden="true" />{c.loading}</p> : null}
        {read.status === 'failed' ? <div className="t3view__state is-failed" role="alert">
          <p className="t3view__state-title"><TriangleAlert size={16} aria-hidden="true" />{c.readFailed}</p>
          {read.error instanceof ApiFailure ? <p className="t3view__state-text">{failureText(read.error, t)}</p> : null}
          <button type="button" className="btn btn--secondary btn--sm" onClick={retry}><RefreshCw size={13} aria-hidden="true" />{c.retry}</button>
        </div> : null}
        {down && !timeline ? <NotConnected reason={down.reason} /> : null}
        {down && timeline ? <p className="t3view__stale" role="status" data-t3-stale><PlugZap size={14} aria-hidden="true" />{c.lastKnown} {c.reason[down.reason]}</p> : null}
        {timeline ? <T3Timeline timeline={timeline} /> : null}
      </div>
    </div>
  </section>;
}

function NotConnected({ reason }: { reason: Extract<T3View['engine'], { state: 'not-connected' }>['reason'] }) {
  const { t } = useI18n();
  const c = t.t3chat;
  return <div className="t3view__state" role="status" data-t3-not-connected={reason}>
    <p className="t3view__state-title"><PlugZap size={16} aria-hidden="true" />{c.notConnected}</p>
    <p className="t3view__state-text">{c.reason[reason]}</p>
    <p className="t3view__state-text">{c.notConnectedText}</p>
  </div>;
}
