import { useEffect } from 'react';
import type { TeamNode } from '../../../shared/agents-team';
import type { AgentSession } from '../../../shared/contracts';
import { agentDisplayText } from '../../../shared/agents-team';
import { AgentCharacter } from './AgentCharacter';
import { PinToggle } from './PinToggle';
import { TeamStatus, nodeName, useNodeFields, useTeam, useTeamWords } from './TeamContext';
import { stamp } from './agentWords';
import { useMainHistory } from '../RoleConversation';
import { Link, paths } from '../../router';
import { useAgentPins } from '../../lib/agentPins';
import { previewText, previewable } from '../../lib/messagePreview';
import { agentName, agentNamesRaw } from '../../lib/agents';
import { pathPastHome } from '../../lib/rooms';
import { useNow } from '../../lib/hooks';
import { usePrivacy } from '../../lib/privacy';
import { privateRow } from '../../lib/todayPage';
import { useWorkspace } from '../../state/workspace';
import { chatPath } from './chatPath';

type Pinned = { key: string; at: string; node?: TeamNode; session?: AgentSession; mainId?: string };

/** Pinned agents and conversations, in the order they were pinned. A click opens the full chat. */
export function PinnedRow() {
  const team = useTeam()?.data, { snapshot } = useWorkspace(), { fr } = useTeamWords(), pins = useAgentPins();
  const fields = useNodeFields(), privacy = usePrivacy();
  const agentItems: Pinned[] = team ? pins.pins.flatMap(pin => {
    const entry = team.directory.entries.find(e => e.id === pin.mainId), node = team.nodes.find(n => n.mainId === pin.mainId);
    return entry && node ? [{ key: `main:${pin.mainId}`, at: pin.pinnedAt, node, mainId: pin.mainId }] : [];
  }) : [];
  const agentSessions = new Set(agentItems.map(item => item.node!.sessionId));
  const sessionItems: Pinned[] = (snapshot?.sessions ?? []).filter(s => s.preferences?.pinned && !s.archived && !agentSessions.has(s.id))
    .map(session => ({ key: `chat:${session.id}`, at: session.preferences?.pinnedAt ?? '', session, node: team?.nodes.find(n => n.sessionId === session.id) }));
  const items = [...agentItems, ...sessionItems].sort((a, b) => a.at.localeCompare(b.at));
  const isPrivate = (item: Pinned) => !privacy.reveal && privateRow(item.node ? fields(item.node) : [...agentNamesRaw(item.session), pathPastHome(item.session?.directory), item.session?.project?.name]);
  const shown = items.filter(item => !isPrivate(item)), hidden = items.length - shown.length;
  useEffect(() => { if (hidden) privacy.found(); }, [hidden, privacy.found]);
  // Nothing pinned: no empty band. The pin on each tile and row is the way in.
  if (!items.length) return null;
  return <section className="team-pinned" aria-label={fr ? 'Épinglés' : 'Pinned'}>
    <h2 className="team-band-title">{fr ? 'Épinglés' : 'Pinned'}{items.length ? <span className="team-band-count">{items.length}</span> : null}</h2>
    <div className="team-pinned__row">
      {shown.map(item => <PinnedCard key={item.key} item={item} />)}
      {hidden ? (privacy.observer ? <span className="pinned-private">{hidden} {fr ? (hidden === 1 ? 'épinglé privé' : 'épinglés privés') : 'private'}</span>
        : <button type="button" className="pinned-private" onClick={privacy.toggle}>{hidden} {fr ? (hidden === 1 ? 'épinglé privé' : 'épinglés privés') : 'private'}</button>) : null}
    </div>
  </section>;
}

function PinnedCard({ item }: { item: Pinned }) {
  const team = useTeam()?.data, { fr } = useTeamWords(), now = useNow(), privacy = usePrivacy();
  const node = item.node, session = item.session;
  const entry = team?.directory.entries.find(e => e.id === item.mainId);
  const sessionId = node?.sessionId ?? session!.id;
  const history = useMainHistory(sessionId, entry?.backing.kind === 'role' ? entry.backing.role : null);
  const last = previewable(history.messages.filter(m => !m.activity && m.role !== 'system')).at(-1);
  const lastText = last ? (!privacy.reveal && privateRow([last.text]) ? (fr ? 'Message privé' : 'Private message') : `${last.role === 'user' ? (fr ? 'Vous : ' : 'You: ') : ''}${previewText(last.text)}`) : null;
  const name = node ? nodeName(node) : agentDisplayText(agentName(session!));
  const to = node ? chatPath(node, last?.id) : paths.agents(session!.id);
  return <div className="pinned-card" data-pinned={item.key}>
    <Link className="pinned-card__open" to={to} aria-label={`${fr ? 'Ouvrir le chat avec' : 'Open chat with'} ${name}`}>
      {node ? <AgentCharacter appearance={node.appearance} family={team?.family} state={node.presence.state} helper={!node.mainId} size={36} /> : <span className="pinned-card__initial" aria-hidden="true">{name.slice(0, 1)}</span>}
      <span className="pinned-card__col">
        <span className="pinned-card__name">{name}</span>
        {node ? <TeamStatus presence={node.presence} /> : null}
        <span className="pinned-card__last">{lastText ?? (history.loading ? (fr ? 'Lecture…' : 'Reading…') : (fr ? 'Aucun message' : 'No message yet'))}{last?.createdAt ? <time> · {stamp(last.createdAt, now, fr)}</time> : null}</span>
      </span>
    </Link>
    <PinToggle mainId={item.mainId} session={item.mainId ? null : session} name={name} className="pinned-card__pin" />
  </div>;
}
