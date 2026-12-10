import { useBoard } from '../../state/board';
import { useTeam, useTeamWords, nodeName } from './TeamContext';
import { useI18n } from '../../i18n';
import { PrivateRows } from '../PrivateRows';
import { Markdown } from '../Markdown';
import { Link, paths } from '../../router';
import { involves } from '../../lib/agents';

/** The team reader shows addressed mail without exposing a second way to intervene. */
export function AgentExchanges({ sessionId }: { sessionId: string }) {
  const board = useBoard(), team = useTeam()?.data, { fr } = useTeamWords(), { f } = useI18n();
  const messages = (board.data?.messages ?? []).filter(message => involves(message, sessionId));
  const name = (id: string) => { const node = team?.nodes.find(n => n.sessionId === id); return node ? nodeName(node) : (fr ? 'Agent non listé' : 'Unlisted agent'); };
  return <section className="team-exchanges"><div className="team-inline-actions"><h2>{fr ? 'Échanges' : 'Exchanges'}</h2><Link to={paths.exchanges({ agent: sessionId })}>{fr ? 'Ouvrir les échanges' : 'Open exchanges'}</Link></div>
    {board.error ? <p role="alert">{fr ? 'Les échanges ne sont pas disponibles.' : 'Exchanges are unavailable.'}</p> : null}
    <PrivateRows items={messages} fields={message => [message.text, message.from.kind === 'agent' ? name(message.from.sessionId) : null, message.to.kind === 'agent' ? name(message.to.sessionId) : null]} atEnd>{message => <article key={message.id}><header><span>{message.from.kind === 'human' ? (fr ? 'Vous' : 'You') : name(message.from.sessionId)} → {message.to.kind === 'agent' ? name(message.to.sessionId) : message.to.kind === 'human' ? (fr ? 'Vous' : 'You') : (fr ? 'Annonce' : 'Announcement')}</span><time dateTime={message.createdAt}>{f.clockTime(message.createdAt)}</time></header><Markdown text={message.text} />
      <p className="team-secondary">{message.delivery?.state === 'retrieved' || message.delivery?.state === 'replied' ? (fr ? 'Lu par l’agent' : 'Retrieved by agent') : message.delivery?.state === 'failed' || message.delivery?.state === 'refused' ? (fr ? 'Non livré' : 'Not delivered') : (fr ? 'Publié ; réception non confirmée' : 'Published; retrieval not confirmed')}</p>
    </article>}</PrivateRows>
    {!messages.length && !board.loading ? <p className="team-secondary">{fr ? 'Aucun échange enregistré.' : 'No recorded exchanges.'}</p> : null}
  </section>;
}
