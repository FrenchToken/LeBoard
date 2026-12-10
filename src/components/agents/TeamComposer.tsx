import { useRef, useState } from 'react';
import { ArrowRight } from 'lucide-react';
import type { TeamNode } from '../../../shared/agents-team';
import { AgentCharacter } from './AgentCharacter';
import { nodeName, nodePath, useTeam, useTeamWords } from './TeamContext';
import { canWrite, chatReason, nativeChatStore, useDraft, useNativeChat } from '../../lib/nativeChat';
import { useMainAgentFor } from '../../lib/personalAgents';
import { useSessionHolds } from '../../lib/sessionHolds';
import { useWorkspace } from '../../state/workspace';
import { isObserver } from '../../lib/uiTelemetry';
import { useI18n } from '../../i18n';
import { navigate } from '../../router';
import { playSound } from '../../lib/uiSound';

/** Uses the existing native queue, including its exact retry and ownership rules. */
export function TeamComposer({ node, intervention = false, onAccepted, recipient, compact = false }: {
  node: TeamNode; intervention?: boolean; onAccepted?: () => void; recipient?: React.ReactNode;
  /** One line with an arrow, for a tile or a docked chat. The same send, retry and ownership rules. */
  compact?: boolean;
}) {
  const team = useTeam(), { fr } = useTeamWords(), { t } = useI18n(), { index } = useWorkspace();
  const entry = useNativeChat(node.sessionId), role = useMainAgentFor(node.sessionId);
  const { holds } = useSessionHolds(node.sessionId, index.sessions.get(node.sessionId) ?? null, false);
  const [draft, setDraft] = useDraft(node.sessionId), [busy, setBusy] = useState(false), [error, setError] = useState('');
  const sending = useRef(false);
  const directoryEntry = team?.data?.directory.entries.find(e => e.id === node.mainId);
  const permitted = Boolean(entry.snapshot && canWrite(entry.snapshot)) && !node.taskOnly && !holds.hold && !directoryEntry?.unavailableReason && !(role && !role.enabled) && !isObserver();
  const sendBusy = busy || entry.send.phase === 'sending';
  async function send() {
    const text = draft.trim();
    if (!permitted || sending.current || sendBusy || !text) return;
    sending.current = true; setBusy(true); setError('');
    try {
      const accepted = entry.send.phase === 'lost'
        ? await nativeChatStore.retrySend(node.sessionId)
        : await nativeChatStore.send(node.sessionId, text, intervention ? { intervention: true } : {});
      if (!accepted) { setError(fr ? 'Envoi non confirmé. Vérifiez avant de réessayer.' : 'Send not confirmed. Check before trying again.'); return; }
      playSound('send');
      team?.refresh();
      if (onAccepted) onAccepted(); else navigate(nodePath(node));
    } catch { setError(fr ? 'Envoi non confirmé. Le brouillon est conservé.' : 'Send not confirmed. Your draft is kept.'); }
    finally { sending.current = false; setBusy(false); }
  }
  const specific = isObserver() ? (fr ? 'Vue en lecture seule.' : 'Read-only view.') : role && !role.enabled ? (fr ? 'Cet agent est éteint.' : 'This agent is off.') : chatReason(holds.hold, t) || (entry.snapshot ? chatReason(entry.snapshot.reason, t) : null);
  const reason = specific || (fr ? 'La disponibilité de cette conversation doit être vérifiée.' : 'This conversation must be available before you can send.');
  // A compact box says only a definite reason; the general one stays its tooltip, so tiles keep their content first.
  const note = !permitted && (!compact || specific) ? <p className="team-composer__note">{reason}</p> : null;
  const label = `${fr ? 'Message à' : 'Message'} ${nodeName(node)}`;
  if (compact) return <form className="team-composer team-composer--compact" onSubmit={event => { event.preventDefault(); void send(); }}>
    <div className="team-composer__line" title={!permitted ? reason : undefined}><textarea rows={1} aria-label={label} placeholder={`${label}…`} value={draft} maxLength={16000} disabled={!permitted || sendBusy || entry.send.phase === 'lost'}
      onChange={event => setDraft(event.target.value)} onKeyDown={event => { if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); void send(); } }} />
      <button className="icon-btn team-composer__send" type="submit" aria-label={sendBusy ? (fr ? 'Envoi…' : 'Sending…') : entry.send.phase === 'lost' ? (fr ? 'Réessayer le même envoi' : 'Retry same message') : (fr ? 'Envoyer' : 'Send')} disabled={!permitted || sendBusy || !draft.trim()}><ArrowRight size={16} aria-hidden="true" /></button></div>
    {note}{error ? <p role="alert" className="team-composer__note">{error}</p> : null}
  </form>;
  return <form className="team-composer" onSubmit={event => { event.preventDefault(); void send(); }}>
    <div className="team-composer__recipient"><AgentCharacter appearance={node.appearance} family={team?.data?.family} state={node.presence.state} size={44} helper={!node.mainId} />{recipient ?? <span>{fr ? 'Message à' : 'Message'} {nodeName(node)}</span>}</div>
    <div className="team-composer__input"><textarea rows={2} aria-label={`${fr ? 'Message à' : 'Message'} ${nodeName(node)}`} placeholder={`${fr ? 'Message à' : 'Message'} ${nodeName(node)}…`} value={draft} maxLength={16000} disabled={!permitted || sendBusy || entry.send.phase === 'lost'}
      onChange={event => setDraft(event.target.value)} onKeyDown={event => { if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); void send(); } }} />
      <button className="btn btn--primary" type="submit" disabled={!permitted || sendBusy || !draft.trim()}>{sendBusy ? (fr ? 'Envoi…' : 'Sending…') : entry.send.phase === 'lost' ? (fr ? 'Réessayer le même envoi' : 'Retry same message') : (fr ? 'Envoyer' : 'Send')}</button></div>
    {note}
    {error ? <p role="alert" className="team-composer__note">{error}</p> : null}
  </form>;
}
