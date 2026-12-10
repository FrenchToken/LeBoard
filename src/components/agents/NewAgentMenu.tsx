import { pathPastHome } from '../../lib/rooms';
import { useRef, useState } from 'react';
import { Plus } from 'lucide-react';
import { ActionMenu, anchorOf, type Anchor } from '../ChatControls';
import { AddMainAgentDialog } from '../MainAgents';
import { CreateGroupDialog } from '../../views/Rooms';
import { Dialog } from '../Dialog';
import { Select } from '../Select';
import { useWorkspace } from '../../state/workspace';
import { useTeam, useTeamWords } from './TeamContext';
import { agentName, agentNamesRaw } from '../../lib/agents';
import { agentDisplayText } from '../../../shared/agents-team';
import { usePrivacy } from '../../lib/privacy';
import { privateRow } from '../../lib/todayPage';
import { isObserver } from '../../lib/uiTelemetry';
import { navigate, paths } from '../../router';
import { ContinueButton } from '../Continue';
import { NativePinsDialog } from '../NativePins';
import { useI18n } from '../../i18n';

/** All creation starts here. Groups and native continuations keep their existing stores and permissions. */
export function NewAgentMenu() {
  const { fr } = useTeamWords(), { t } = useI18n(), team = useTeam(), trigger = useRef<HTMLButtonElement>(null);
  const [anchor, setAnchor] = useState<Anchor | null>(null), [dialog, setDialog] = useState<'conversation' | 'group' | 'main' | 'pins' | null>(null);
  return <><button ref={trigger} className="btn btn--primary" data-sound="open" type="button" disabled={isObserver()} aria-haspopup="menu" aria-expanded={Boolean(anchor)} onClick={event => setAnchor(anchor ? null : anchorOf(event.currentTarget))}><Plus size={16} />{fr ? 'Nouveau' : 'New'}</button>
    {anchor ? <ActionMenu label={fr ? 'Nouveau' : 'New'} anchor={anchor} onClose={focus => { setAnchor(null); if (focus) trigger.current?.focus(); }} entries={[
      { kind: 'item', key: 'conversation', label: 'Conversation', onSelect: () => setDialog('conversation') },
      { kind: 'item', key: 'group', label: fr ? 'Groupe' : 'Group', onSelect: () => setDialog('group') },
      { kind: 'item', key: 'main', label: fr ? 'Agent permanent' : 'Always-on agent', onSelect: () => setDialog('main') },
      // #425 (lost with #230): import the pins of Codex and the stars of Claude desktop. Here it is reachable before the first pin.
      { kind: 'item', key: 'pins', label: t.nativeChat.pins.title, onSelect: () => setDialog('pins') },
    ]} /> : null}
    {dialog === 'group' ? <CreateGroupDialog onClose={() => setDialog(null)} onCreated={id => { setDialog(null); navigate(paths.rooms(id)); }} /> : null}
    {dialog === 'main' ? <AddMainAgentDialog onClose={() => { setDialog(null); team?.refresh(); }} /> : null}
    {dialog === 'conversation' ? <NewConversation onClose={() => setDialog(null)} /> : null}
    <NativePinsDialog open={dialog === 'pins'} onClose={() => { setDialog(null); team?.refresh(); }} />
  </>;
}

function NewConversation({ onClose }: { onClose: () => void }) {
  const { snapshot } = useWorkspace(), privacy = usePrivacy(), { fr } = useTeamWords();
  const [picked, setPicked] = useState(''), [query, setQuery] = useState('');
  const sessions = (snapshot?.sessions ?? []).filter(session => !session.archived && session.spawnedBy?.address !== 'task-only' && (privacy.reveal || !privateRow([...agentNamesRaw(session), pathPastHome(session.directory)])));
  const selected = sessions.find(session => session.id === picked);
  return <Dialog open title={fr ? 'Nouvelle conversation' : 'New conversation'} onClose={onClose}><div className="dialog__body new-conversation">
    <p>{fr ? 'Démarrez depuis une conversation existante. Choisissez une copie native ou une copie du contexte récent.' : 'Start from an existing conversation. Choose a native copy or a copy of recent context.'}</p>
    <label>{fr ? 'Rechercher' : 'Search'}<input type="search" value={query} onChange={event => setQuery(event.target.value)} /></label>
    <label>{fr ? 'Conversation de départ' : 'Starting conversation'}<Select value={picked} onChange={event => setPicked(event.target.value)}><option value="">{fr ? 'Choisir une conversation' : 'Choose a conversation'}</option>{sessions.filter(session => session === selected || agentName(session).toLowerCase().includes(query.toLowerCase())).slice(0, 100).map(session => <option key={session.id} value={session.id}>{agentDisplayText(agentName(session))}</option>)}</Select></label>
    {selected ? <ContinueButton session={selected} /> : null}
    <p className="team-secondary">{fr ? 'Le Board conserve les permissions et les confirmations du fournisseur.' : 'The Board keeps the provider’s permissions and confirmation rules.'}</p>
  </div></Dialog>;
}
