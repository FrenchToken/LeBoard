import { useEffect, useState } from 'react';
import type { InputRequest } from '../../shared/attention';
import type { AgentSession } from '../../shared/contracts';
import { api, toFailure } from '../api';
import { failureText, useI18n } from '../i18n';
import { useResource, useVisibleInterval } from '../lib/hooks';
import { refreshRequest, tabOf } from '../lib/attention';
import { requestId } from '../lib/uuid';
import { useSessionHistory } from '../lib/history';
import { canIntegrate, canWrite, chatReason, nativeChatStore, resumeCommand, useDraft, useNativeChat } from '../lib/nativeChat';
import { NativeChatLive, useLiveTurns } from './NativeChat';
import { isObserver } from '../lib/uiTelemetry';
import { Markdown } from './Markdown';
import { Link, paths } from '../router';
import { CardContent } from './DecisionCard';
import { OutputVote } from './OutputVote';

export const INBOX_CLARIFY_EVENT = 'mb:inbox-clarify';
export function clarificationOf(request: InputRequest) { return request.clarifications?.at(-1); }
export function ClarificationMark({ request, part }: { request: InputRequest; part: string }) {
  const last = clarificationOf(request);
  if (last?.state !== 'clarified' || last.resolvedRevision !== request.revision || !last.changed?.includes(part)) return null;
  return <aside className="inbox-added"><strong>Added after your question</strong><span>{last.text}</span></aside>;
}
export function InboxCardTalk({ request, asker }: { request: InputRequest; asker: AgentSession | null }) {
  const { t } = useI18n();
  const [mode, setMode] = useState<'ask' | 'thread' | null>(null), [text,setText] = useState(''), [busy,setBusy] = useState(false), [error,setError] = useState<string | null>(null);
  const [operation,setOperation] = useState(() => requestId());
  const [history,setHistory] = useState(false);
  const observer = isObserver(), open = tabOf(request) === 'owe';
  const last = clarificationOf(request);
  const ask = async () => {
    if (busy || observer || !text.trim()) return;
    setBusy(true); setError(null);
    try {
      await api.clarifyRequest(request.id, { requestId:operation, revision:request.revision, contentHash:request.contentHash, text:text.trim() });
      await refreshRequest(request.id); setMode(null); setText(''); setOperation(requestId());
      window.dispatchEvent(new CustomEvent(INBOX_CLARIFY_EVENT, { detail:request.id }));
    } catch (error) { setError(failureText(toFailure(error),t)); await refreshRequest(request.id).catch(()=>{}); }
    finally {setBusy(false);}
  };
  return <section className="inbox-talk">
    <div className="inbox-talk__actions">{open && <button type="button" className="btn btn--ghost" disabled={observer} aria-expanded={mode==='ask'} onClick={()=>setMode(mode==='ask'?null:'ask')}>Ask the agent</button>}
      <button type="button" className="btn btn--ghost" aria-expanded={mode==='thread'} onClick={()=>setMode(mode==='thread'?null:'thread')}>Continue with the agent</button>
      {!!request.clarifications?.length && <button type="button" className="btn btn--ghost" aria-expanded={history} onClick={()=>setHistory(!history)}>Revision history</button>}
      <OutputVote kind="card" id={request.id} version={String(request.revision)} compact />
    </div>
    {last?.state==='failed' && <p role="status">Clarification was not confirmed. {last.error ? chatReason(last.error,t) ?? 'Open the conversation to check its availability.' : ''}</p>}
    {mode==='ask' && <form className="inbox-clarification" onSubmit={e=>{e.preventDefault();void ask();}}>
      <label htmlFor={`clarify-${request.id}`}>What should the agent make clearer?</label>
      <textarea id={`clarify-${request.id}`} value={text} maxLength={8000} rows={3} readOnly={busy || observer} onChange={e=>{setText(e.target.value);setOperation(requestId());}} />
      <button className="btn btn--primary" disabled={busy || observer || !text.trim()}>{busy?'Sending…':'Ask for a clearer card'}</button>{error && <p role="alert">{error}</p>}
    </form>}
    {history && <RevisionHistory request={request} />}
    {mode==='thread' && (asker && canIntegrate(asker) ? <CardThread request={request} asker={asker} /> : <div className="inbox-thread"><p>The Board cannot write to this asking session. {asker?.spawnedBy?.address==='task-only'?'Its parent runtime owns this helper.':'No writable native session is available.'}</p>{asker && <><Link to={paths.agents(asker.id)}>Show the asking agent</Link>{resumeCommand(asker) && <pre>{resumeCommand(asker)}</pre>}</>}</div>)}
  </section>;
}
function RevisionHistory({request}:{request:InputRequest}) {
  const revisions=useResource(`question-revisions:${request.id}:${request.revision}`,(_,signal)=>api.questionRevisions(request.id,signal));
  return <div className="inbox-revisions">{request.clarifications?.map(item=><p key={item.id}>Revision {item.revision}: {item.text} · {item.state}</p>)}
    {revisions.data?.map(item=><details key={item.revision}><summary>Revision {item.revision}</summary><p>{item.document?.ask}</p><p>{item.document?.comesFrom}</p><p>{item.document?.standsNow}</p>{item.document?.content && <CardContent blocks={item.document.content} />}</details>)}
    {revisions.error && <p role="alert">Revision history is unavailable.</p>}
  </div>;
}
function CardThread({request,asker}:{request:InputRequest;asker:AgentSession}) {
  const {t}=useI18n(), history=useSessionHistory(asker.id), entry=useNativeChat(asker.id);
  const {hideFrom,hideTo}=useLiveTurns(asker.id,history);
  const [draft,setDraft]=useDraft(asker.id), [earlier,setEarlier]=useState(false);
  const observer=isObserver(), snapshot=entry.snapshot;
  useVisibleInterval(history.refresh,3000);
  const writable=!!snapshot && canWrite(snapshot) && !entry.error && !observer;
  const locked=entry.send.phase==='sending'||entry.send.phase==='lost';
  const messages=history.messages.filter(m => (earlier || !m.createdAt || m.createdAt >= request.askedAt) && (!hideFrom || !m.createdAt || m.createdAt < hideFrom || !!hideTo && m.createdAt > hideTo));
  const send=async()=>{
    if(!writable||locked||!draft.trim())return;
    const text=draft.trim();
    const sent=await nativeChatStore.send(asker.id,`About Inbox card ${request.id}, revision ${request.revision}: ${request.document?.ask??request.text}\n${paths.inbox(request.id)}\n\n${text}\n\nContinue this conversation. Revise this card with board_revise_question if useful. If my message answers it, record my exact answer with board_link_answer; do not infer an answer from discussion alone.`);
    if(sent){setDraft('');history.refresh();}
  };
  return <section className="inbox-thread" aria-label="Conversation with the asking agent">
    <p className="inbox-thread__intro">The same conversation is available on the Agents page. The card stays above it.</p>
    <button type="button" className="btn btn--ghost" onClick={()=>{setEarlier(true);if(history.hasMore)history.loadOlder();}}>Earlier conversation</button>
    {history.loading && <p role="status">Loading conversation…</p>}{history.error && <p role="alert">{failureText(history.error,t)}</p>}
    {messages.map(m=><article key={m.id} className={`inbox-thread-message inbox-thread-message--${m.role}`}><span>{m.role==='user'?'You':m.role==='assistant'?'Agent':'Session'}</span><Markdown text={m.text} /></article>)}
    <fieldset disabled={observer} className="inbox-thread-live"><NativeChatLive session={asker} history={history} /></fieldset>
    {history.pending && <button type="button" className="btn btn--ghost" onClick={history.applyPending}>Show new messages</button>}
    {!writable && <p role="status">{observer?'Read only':entry.error?failureText(entry.error,t):snapshot?chatReason(snapshot.reason,t)??'This session cannot receive messages here.':'Checking this session…'}</p>}
    {!writable && snapshot && <details><summary>Open this session elsewhere</summary><Link to={paths.agents(asker.id)}>Show the asking agent</Link>{resumeCommand(asker) && <pre>{resumeCommand(asker)}</pre>}</details>}
    {entry.send.phase==='lost' && <div role="alert"><p>Delivery is unconfirmed.</p><button type="button" className="btn btn--secondary" disabled={observer} onClick={()=>void nativeChatStore.retrySend(asker.id)}>Check and retry the same message</button></div>}
    {entry.send.phase==='refused' && <p role="alert">{chatReason(entry.send.failure.code,t)??failureText(entry.send.failure,t)}</p>}
    <form onSubmit={e=>{e.preventDefault();void send();}}><label htmlFor={`thread-${request.id}`}>Message the asking agent</label><textarea id={`thread-${request.id}`} value={draft} maxLength={8000} readOnly={!writable||locked} rows={3} onChange={e=>{if(writable)setDraft(e.target.value);}} />
      <button type="submit" className="btn btn--primary" disabled={!writable||locked||!draft.trim()}>Send message</button>
    </form>
  </section>;
}
