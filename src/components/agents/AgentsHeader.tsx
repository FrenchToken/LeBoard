import type { ReactNode } from 'react';
import { Link, paths } from '../../router';
import { useTeam, useTeamWords } from './TeamContext';
import { DockChats } from './ChatDock';
import { CompanionHeaderButton } from '../Companion';

export function AgentsHeader({ map = false, children }: { map?: boolean; children?: ReactNode }) {
  const team = useTeam(), { fr } = useTeamWords();
  return <header className={`agents-header${map ? ' agents-header--map' : ''}`}><h1><Link className="agents-header__home" to={paths.agents()} title={fr ? 'Accueil des agents' : 'Agents home'}>Agents</Link></h1><nav aria-label={fr ? 'Vue des agents' : 'Agents view'}><Link to={paths.agents()} aria-current={!map ? 'page' : undefined}>{fr ? 'Fils' : 'Chats'}</Link><Link to={paths.agents(null, '?view=map')} aria-current={map ? 'page' : undefined}>{fr ? 'Carte' : 'Map'}</Link></nav>
    <div className="agents-header__actions">{map ? null : <><DockChats /><CompanionHeaderButton /></>}{children}</div>
    {team?.error ? <span className="team-secondary" role="status">{fr ? 'La dernière lecture de l’équipe a échoué.' : 'The latest team read failed.'}</span> : null}
  </header>;
}
