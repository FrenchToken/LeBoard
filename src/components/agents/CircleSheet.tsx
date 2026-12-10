import { useId, useRef, useState, type FormEvent } from 'react';
import { Plus, X } from 'lucide-react';
import type { TeamNode } from '../../../shared/agents-team';
import type { RoomJoin } from '../../../shared/rooms';
import { AgentCharacter } from './AgentCharacter';
import { nodeName, useTeam, useTeamWords } from './TeamContext';
import { ActionMenu, anchorOf, type Anchor } from '../ChatControls';
import { api } from '../../api';
import { chatDock } from '../../lib/chatDock';
import { isObserver } from '../../lib/uiTelemetry';
import { busyNow, defaultJoin } from './dropToChat';
import { JoinChoice } from './JoinChoice';
import '../../styles/agents-map.css';

/** A first name for the group: the shared ticket's work, or the members' names. */
export function circleName(members: readonly TeamNode[], fr: boolean): string {
  const ticket = members.find(m => m.ticket)?.ticket;
  if (ticket && members.filter(m => !m.mainId).every(m => m.ticket?.id === ticket.id)) return ticket.title;
  const names = members.slice(0, 3).map(nodeName);
  return `${fr ? 'Groupe' : 'Group'} · ${names.join(', ')}${members.length > 3 ? '…' : ''}`;
}

/**
 * Start a group: a Room with these agents, started from the Map. Each member joins as the real agent (default) or as a copy
 * (a copy keeps its main conversation unchanged). A busy real agent reads the group after its current turn. The Room shows in Rooms too, with the same thread.
 */
export function CircleSheet({ members: initial, candidates, onClose, onStarted }: {
  members: TeamNode[]; candidates: readonly TeamNode[]; onClose: () => void; onStarted: (roomId: string) => void;
}) {
  const team = useTeam()?.data, { fr } = useTeamWords(), id = useId();
  const [members, setMembers] = useState(initial), [join, setJoin] = useState<Record<string, RoomJoin>>({});
  const [name, setName] = useState(() => circleName(initial, fr)), [task, setTask] = useState('');
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [adding, setAdding] = useState<Anchor | null>(null);
  const pending = useRef<{ payload: string; requestId: string } | null>(null), addButton = useRef<HTMLButtonElement>(null);
  async function start(event: FormEvent) {
    event.preventDefault();
    if (busy || isObserver() || !members.length || !name.trim() || !task.trim()) return;
    setBusy(true); setError('');
    const chosen = members.map(m => ({ sessionId: m.sessionId, join: join[m.sessionId] ?? defaultJoin(m) }));
    const payload = JSON.stringify([name, task, chosen]);
    const requestId = pending.current?.payload === payload ? pending.current.requestId : crypto.randomUUID();
    pending.current = { payload, requestId };
    try {
      const room = await api.createRoom({ title: name.trim(), goal: task.trim(), firstMessage: task.trim(), members: chosen, requestId });
      chatDock.openRoom(room.id); onStarted(room.id);
    } catch { setError(fr ? 'Le groupe n’a pas pu être créé. Réessayez.' : 'The group could not be started. Try again.'); }
    finally { setBusy(false); }
  }
  const left = candidates.filter(c => !members.some(m => m.sessionId === c.sessionId)).slice(0, 30);
  return <form className="circle-sheet" role="dialog" aria-label={fr ? 'Démarrer un groupe' : 'Start a group'} onSubmit={event => void start(event)}
    onKeyDown={event => { if (event.key === 'Escape' && !adding) { event.preventDefault(); onClose(); } }}>
    <header><h2>{fr ? 'Démarrer un groupe' : 'Start a group'}</h2></header>
    <div className="circle-sheet__body">
      <label className="circle-field" htmlFor={`${id}-name`}><span>{fr ? 'Nom' : 'Name'}</span><input id={`${id}-name`} value={name} maxLength={180} disabled={busy} onChange={event => setName(event.target.value)} required /></label>
      <label className="circle-field" htmlFor={`${id}-task`}><span>{fr ? 'Tâche' : 'Task'}</span><textarea id={`${id}-task`} rows={2} value={task} maxLength={16000} disabled={busy} data-autofocus placeholder={fr ? 'Ce que le groupe doit décider ou faire' : 'What the group must decide or do'} onChange={event => setTask(event.target.value)} required /></label>
      <fieldset className="circle-field" disabled={busy}><legend>{fr ? 'Membres' : 'Members'} · {members.length}</legend>
        {members.map(member => { const mode = join[member.sessionId] ?? defaultJoin(member); return <div className="circle-member" key={member.sessionId}>
          <AgentCharacter appearance={member.appearance} family={team?.family} state={member.presence.state} helper={!member.mainId} size={30} />
          <span className="circle-member__name">{nodeName(member)}</span>
          <JoinChoice name={nodeName(member)} value={mode} busy={busyNow(member)} fr={fr} disabled={isObserver()} onChange={value => setJoin({ ...join, [member.sessionId]: value })} />
          <button type="button" className="icon-btn" aria-label={`${fr ? 'Retirer' : 'Remove'} ${nodeName(member)}`} onClick={() => setMembers(members.filter(m => m !== member))}><X size={16} aria-hidden="true" /></button>
        </div>; })}
        {left.length ? <button ref={addButton} type="button" className="btn btn--secondary circle-add" onClick={event => setAdding(adding ? null : anchorOf(event.currentTarget))}><Plus size={16} aria-hidden="true" />{fr ? 'Ajouter un agent' : 'Add agent'}</button> : null}
      </fieldset>
      {error ? <p role="alert" className="circle-error">{error}</p> : null}
    </div>
    <footer><span className="circle-note">{fr ? 'Chaque agent rejoint en tant qu’agent réel, sauf si vous choisissez une copie. Le groupe apparaît aussi dans Groupes.' : 'Each agent joins as the real agent unless you choose Copy. The group also shows in Rooms.'}</span>
      <button type="button" className="btn btn--secondary" onClick={onClose} disabled={busy}>{fr ? 'Annuler' : 'Cancel'}</button>
      <button type="submit" className="btn btn--primary" disabled={busy || isObserver() || !members.length || !name.trim() || !task.trim()}>{busy ? (fr ? 'Création…' : 'Starting…') : (fr ? 'Démarrer le groupe' : 'Start group')}</button></footer>
    {adding ? <ActionMenu anchor={adding} label={fr ? 'Ajouter un agent' : 'Add agent'} onClose={focus => { setAdding(null); if (focus) addButton.current?.focus(); }}
      entries={left.map(node => ({ kind: 'item' as const, key: node.sessionId, label: nodeName(node), onSelect: () => setMembers([...members, node]) }))} /> : null}
  </form>;
}
