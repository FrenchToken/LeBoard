import { pathPastHome } from '../../lib/rooms';
import { createContext, useContext, useState, type ReactNode } from 'react';
import { ChevronRight } from 'lucide-react';
import type { AgentsTeam, TeamNode, TeamPresence } from '../../../shared/agents-team';
import { agentDisplayText } from '../../../shared/agents-team';
import { api } from '../../api';
import { useI18n } from '../../i18n';
import { useResource, useVisibleInterval, useNow, type Resource } from '../../lib/hooks';
import { privateName } from '../../lib/privateName';
import { useWorkspace } from '../../state/workspace';
import { paths } from '../../router';
import { agentNamesRaw } from '../../lib/agents';
import { usePrivacy } from '../../lib/privacy';
import { privateRow } from '../../lib/todayPage';

const TeamContext = createContext<Resource<AgentsTeam> | null>(null);
export function TeamProvider({ children }: { children: ReactNode }) {
  const resource = useResource('agents-team', (_key, signal) => api.agentsTeam(signal));
  useVisibleInterval(resource.refresh, 5000);
  const now = useNow();
  const data = resource.data ? { ...resource.data, nodes: resource.data.nodes.map(node => {
    const stale = ['working', 'elsewhere'].includes(node.presence.state) && now - Date.parse(node.presence.observedAt ?? resource.data!.observedAt) > 30000;
    return stale ? { ...node, presence: { ...node.presence, state: 'ready' as const, evidence: null, since: null, location: null, detail: 'The activity check is out of date.' } } : node;
  }) } : null;
  return <TeamContext.Provider value={{...resource, data}}>{children}</TeamContext.Provider>;
}
export const useTeam = () => useContext(TeamContext);
export const nodeName = (node: TeamNode) => privateName(agentDisplayText(node.name));
export const nodePath = (node: TeamNode) => node.mainId ? paths.mainAgent(node.mainId) : paths.agents(node.sessionId);
export const mapPath = (id?: string) => paths.agents(id ?? null, '?view=map');
export function useNodeFields() {
  const { index } = useWorkspace(), team = useTeam()?.data;
  return (node: TeamNode): unknown[] => {
    const fields: unknown[] = [node.name, node.task];
    const seen = new Set<string>(); let current: TeamNode | undefined = node;
    while (current && !seen.has(current.sessionId)) {
      seen.add(current.sessionId);
      const session = index.sessions.get(current.sessionId);
      // Every name the conversation has anywhere (native, Desktop, Board), its folder, project and ticket: as the old list guarded it.
      fields.push(current.name, current.task, current.ticket?.title, current.project, ...agentNamesRaw(session), session?.title, session?.nativeTitle, pathPastHome(session?.directory), session?.project?.name, session?.registration?.name);
      current = team?.nodes.find(n => n.sessionId === current?.parentId);
    }
    return fields;
  };
}
const words = {
  en: { working: 'Working', waiting: 'Waiting for you', ready: 'Ready', elsewhere: 'Open elsewhere', off: 'Off', finished: 'Finished', failed: 'Failed' },
  fr: { working: 'Au travail', waiting: 'Attend votre réponse', ready: 'Prêt', elsewhere: 'Ouvert ailleurs', off: 'Éteint', finished: 'Terminé', failed: 'Échec' },
};
export function useTeamWords() {
  const { t } = useI18n();
  return { fr: t.locale === 'fr', state: words[t.locale === 'fr' ? 'fr' : 'en'] };
}
export function TeamStatus({ presence }: { presence: TeamPresence }) {
  const { state, fr } = useTeamWords();
  const where = presence.location === 'desktop' ? presence.application ?? 'Claude Desktop' : presence.location === 'terminal' ? 'Terminal' : presence.location === 'background' ? (fr ? 'en arrière-plan' : 'background') : null;
  const words = `${state[presence.state]}${presence.state === 'elsewhere' && where ? ` · ${where}` : ''}`;
  // The words sit in their own span: a compact agent bar (#425) shows only the dot, and the tooltip still says the state.
  return <span className={`team-status is-${presence.state}`} title={presence.detail ? `${words} · ${privateName(agentDisplayText(presence.detail, ''))}` : words}>
    <i aria-hidden="true" /><span className="team-status__words">{words}</span>
  </span>;
}

/** One privacy decision for a team node, with the same fields everywhere on the Agents page. */
export function usePrivateNode() {
  const fields = useNodeFields(), privacy = usePrivacy();
  return (node: TeamNode) => !privacy.reveal && privateRow(fields(node));
}

/** Persist only presentation state. No draft, task name or native identity enters these fold keys. */
/**
 * `action` sits at the end of the heading, beside the toggle, never inside it (one button per control). The toggle
 * keeps its place: the action is laid over its reserved right edge, so nothing moves when it shows.
 */
export function TeamFold({ name, label, children, count, initial = false, forceOpen = false, className, action }: { name: string; label: string; children: ReactNode; count?: number | string; initial?: boolean; forceOpen?: boolean; className?: string; action?: ReactNode }) {
  const [saved, setOpen] = useState(() => { try { const saved = localStorage.getItem(`agents-fold:${name}`); return saved === null ? initial : saved === 'open'; } catch { return initial; } });
  // A search shows its matches: a fold opens while it holds one, without changing what the owner chose.
  const open = saved || forceOpen;
  return <section className={`team-fold${action ? ' has-action' : ''}${className ? ` ${className}` : ''}`}>
    <button className="team-fold__toggle" type="button" aria-expanded={open} onClick={() => setOpen(value => {
      const next = !(value || forceOpen);
      try { localStorage.setItem(`agents-fold:${name}`, next ? 'open' : 'closed'); } catch { /* Session only. */ }
      return next;
    })}><ChevronRight className="team-fold__chevron" size={16} aria-hidden="true" />{label}{count !== undefined ? <span className="team-fold__count">{count}</span> : null}</button>
    {action ? <span className="team-fold__action">{action}</span> : null}
    {open ? <div className="team-fold__body">{children}</div> : null}
  </section>;
}
