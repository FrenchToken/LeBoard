import { pathPastHome } from '../lib/rooms';
import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
import { observeInFrame } from '../lib/frameResize';
import { ChevronLeft, Ellipsis, Eye, GalleryVertical, X } from 'lucide-react';
import { ownerName } from '../../shared/board-settings';
import { agentDisplayText } from '../../shared/agents-team';
import { api } from '../api';
import { Link, notifyLocation, paths, useRoute } from '../router';
import { useWorkspace } from '../state/workspace';
import { useI18n } from '../i18n';
import { useMainAgents, entryOfSession, entryRole } from '../lib/mainAgents';
import { useMainAgentFor } from '../lib/personalAgents';
import { useSessionHolds } from '../lib/sessionHolds';
import { useResource } from '../lib/hooks';
import { agentName, agentNamesRaw } from '../lib/agents';
import { lineageOf } from '../lib/roster';
import { isObserver } from '../lib/uiTelemetry';
import { PrivateGuard } from '../lib/privacy';
import { privateName } from '../lib/privateName';
import { useNativeChat, canIntegrate, canWrite } from '../lib/nativeChat';
import { TERMINAL_TAB } from '../lib/features';
import { ChatMenu, RenameField, useChatActions } from '../components/ChatActions';
import { anchorOf, type Anchor } from '../components/ChatControls';
import { NativeOpenNote, OpenInButton } from '../components/NativeChat';
import { TerminalTab } from '../components/TerminalTab';
import { TeamComposer } from '../components/agents/TeamComposer';
import { AgentCharacter } from '../components/agents/AgentCharacter';
import { AgentAppearance } from '../components/agents/AgentAppearance';
import { TeamStatus, mapPath, nodeName, nodePath, useTeam, useTeamWords } from '../components/agents/TeamContext';
import { AgentTicketFact } from '../components/WorkAgents';
import { RoleAgentConversation, RoleUnknown, useMainHistory } from '../components/RoleConversation';
import { RoleHoldBar } from '../components/MainAgents';
import { SessionConversation } from './Sessions';
import { AgentExchanges } from '../components/agents/AgentExchanges';
import { PinToggle } from '../components/agents/PinToggle';
import type { ChatQuery } from '../lib/agentQuery';
import { ThreadAuthorContext } from '../components/chat/Thread';
import '../styles/agent-thread.css';

/** Conversation transport stays shared. Watching suppresses every write path, including native prompts and terminal input. */
/**
 * #425: the agent's name stays readable whatever the rail's width. When the one-row bar does not fit, it gives up room
 * in steps, one at a time, each only if the previous one still does not fit (Board manager, 18 Nov):
 * 1. « Open in » shows its icon; 2. the tabs go to a second row (the bar's narrow form); 3. the cards read « 3 cards »
 * with a card glyph; 4. last, the status shows its dot (its words stay in the tooltip and for screen readers).
 * Each step turns back when the room it needed comes back. `data-fit` is the step reached (1 to 4).
 */
const BAR_STEPS = 4;
function useBarFit(bar: RefObject<HTMLElement | null>, content: string): number {
  const [fit, setFit] = useState(0);
  // needed[n]: the width the bar needs at step n (0: the full row).
  const needed = useRef<number[]>(Array(BAR_STEPS).fill(0)), level = useRef(0);
  useLayoutEffect(() => {
    const node = bar.current;
    if (!node) return;
    // The bar keeps its width when its content changes (the status, the cards): watch the name and its group too.
    const watched = [node, ...node.querySelectorAll<HTMLElement>('.agent-bar__who, .agent-bar__name')];
    const apply = (next: number) => { level.current = next; setFit(next); };
    return observeInFrame(watched, () => {
      const width = node.clientWidth;
      // Back a step when the room that step needed is there again.
      let back = level.current;
      while (back > 0 && width >= needed.current[back - 1]) back--;
      if (back !== level.current) { apply(back); return; }
      if (level.current === BAR_STEPS) return;
      // What the shrinking parts (the name, the parent line) lack, plus any overflow of the row itself.
      let missing = Math.max(0, node.scrollWidth - width);
      for (const part of node.querySelectorAll<HTMLElement>('.agent-bar__name, .agent-bar__parent')) missing += Math.max(0, part.scrollWidth - part.clientWidth);
      if (missing > 1) { needed.current[level.current] = width + missing; apply(level.current + 1); }
    });
  }, [bar, content]);
  return fit;
}

export function AgentWorkspace({ id, query, pathFor, forceWatch = false, at, phoneTeam = null }: {
  id: string; query: string; pathFor: ChatQuery['pathFor']; forceWatch?: boolean; at?: string; phoneTeam?: ReactNode;
}) {
  const { index, snapshot } = useWorkspace(), { f } = useI18n(), { fr } = useTeamWords(), team = useTeam()?.data;
  const canonical = index.sessions.get(id)?.id ?? id;
  const role = useMainAgentFor(canonical), main = entryOfSession(useMainAgents().entries, canonical);
  const historyRole = role?.role ?? (main ? entryRole(main) : null), history = useMainHistory(id, historyRole);
  const session = index.sessions.get(id) ?? history.session;
  const node = team?.nodes.find(n => n.sessionId === canonical);
  const { holds, managedRun } = useSessionHolds(id, session, Boolean(historyRole));
  const native = useNativeChat(session && canIntegrate(session) ? session.id : null);
  const [stepped, setStepped] = useState(false), [firstSent, setFirstSent] = useState(false);
  const [details, setDetails] = useState(false), [renaming, setRenaming] = useState(false), [appearance, setAppearance] = useState(false);
  const [menu, setMenu] = useState<Anchor | null>(null), actions = useChatActions(), menuButton = useRef<HTMLButtonElement>(null);
  const helper = Boolean(!node?.mainId && (node?.parentId || session?.spawnedBy));
  const watch = !team || isObserver() || ((helper || forceWatch) && !stepped);
  const taskOnly = Boolean(node?.taskOnly || session?.spawnedBy?.address === 'task-only');
  const canStep = !isObserver() && !taskOnly && !holds.hold && Boolean(native.snapshot && canWrite(native.snapshot)) && (!helper || Boolean(node?.parentId));
  const notes = useResource(helper ? `interventions:${canonical}` : null, (_key, signal) => api.agentInterventions(canonical, signal));
  const name = node ? nodeName(node) : session ? agentDisplayText(agentName(session)) : fr ? 'Conversation' : 'Conversation';
  const parents = [];
  const seen = new Set([canonical]); let parent = node?.parentId;
  while (parent && !seen.has(parent)) { seen.add(parent); const found = team?.nodes.find(n => n.sessionId === parent); if (!found) break; parents.unshift(found); parent = found.parentId; }
  const lineage = session ? lineageOf(snapshot?.sessions ?? [], index.sessions) : null;
  const tabs = ['conversation', 'messages', ...(TERMINAL_TAB && !taskOnly && !managedRun && !watch ? ['terminal'] : [])] as AgentTab[];
  const [tab, setTab] = useAgentTab(tabs);
  const tabsId = useId(), tabRefs = useRef(new Map<AgentTab, HTMLButtonElement>());
  const barRef = useRef<HTMLElement>(null), compactBar = useBarFit(barRef, `${name}|${renaming}`);
  const onTabKey = (event: KeyboardEvent<HTMLButtonElement>) => {
    const at = tabs.indexOf(tab);
    const next = event.key === 'ArrowRight' ? tabs[(at + 1) % tabs.length] : event.key === 'ArrowLeft' ? tabs[(at - 1 + tabs.length) % tabs.length]
      : event.key === 'Home' ? tabs[0] : event.key === 'End' ? tabs[tabs.length - 1] : null;
    if (!next) return;
    event.preventDefault(); setTab(next); tabRefs.current.get(next)?.focus();
  };
  const tabLabel = (value: AgentTab) => value === 'conversation' ? 'Conversation' : value === 'messages' ? (fr ? 'Échanges' : 'Exchanges') : 'Terminal';
  // Watching is a quiet bar where the composer would be, with the one action that changes it (#220).
  const watchNote = isObserver() ? (fr ? 'Mode observateur : rien ne peut être envoyé d’ici.' : 'Observer mode: nothing can be sent from here.')
    : !(helper || forceWatch) && !taskOnly ? (fr ? 'Lecture de l’équipe…' : 'Reading the team…') : taskOnly ? (fr ? 'Cette aide est contrôlée par son parent.' : 'This helper is managed by its parent.') : helper ? (fr ? 'Parent non averti. Votre premier message accepté ajoute une note dans ce fil.' : 'Parent not notified. Your first accepted message adds a note in this thread only.') : (fr ? 'Participer utilise les permissions de cette conversation.' : 'Step in uses this conversation’s existing permissions.');
  const watchBar = <div className="watch-bar" data-watch="watch" role="group" aria-label={fr ? 'Observation' : 'Watching'}>
    <Eye size={16} aria-hidden="true" /><span className="watch-bar__text"><strong>{fr ? 'Observation · lecture seule' : 'Watching · read only'}</strong><span className="watch-bar__note">{watchNote}</span></span>
    {(helper || forceWatch) && !taskOnly ? <button type="button" className="btn btn--secondary watch-bar__step" disabled={!canStep} onClick={() => setStepped(true)}>{fr ? 'Participer' : 'Step in'}</button> : null}
  </div>;
  const steppedBar = <div className="watch-bar watch-bar--in" data-watch="stepped-in"><span className="watch-bar__text"><strong>{fr ? 'Vous participez' : 'You stepped in'}</strong></span>
    <button type="button" className="btn btn--ghost btn--sm" onClick={() => { setStepped(false); setFirstSent(false); }}>{fr ? 'Observer' : 'Watch'}</button></div>;
  const face = node ? <AgentCharacter appearance={node.appearance} family={team?.family} state={node.presence.state} helper={!node.mainId} size={20} /> : undefined;
  return <PrivateGuard fields={[...agentNamesRaw(session), pathPastHome(session?.directory), node?.name, node?.task, ...parents.map(p => p.name)]}>
    <div className="agent-workspace team-workspace" data-thread-shell="">
      <header ref={barRef} className="agent-bar" data-agent-bar="" data-fit={compactBar || undefined}>
        <Link className="icon-btn agent-bar__back" to={paths.agents()} aria-label={fr ? 'Tous les agents' : 'All agents'} title={fr ? 'Tous les agents' : 'All agents'}><ChevronLeft size={18} aria-hidden="true" /></Link>
        <div className="agent-bar__who">
          {node ? <AgentCharacter appearance={node.appearance} family={team?.family} state={node.presence.state} helper={!node.mainId} size={28} /> : null}
          {renaming && session ? <RenameField session={session} onSave={value => actions.rename(session, value)} onDone={() => setRenaming(false)} /> : <h1 className="agent-bar__name" title={name}>{name}</h1>}
          <TeamStatus presence={node?.presence ?? { state: 'ready', evidence: null, observedAt: null, since: null, location: null, detail: 'Live activity is not available.' }} />
        </div>
        {parents.length ? <nav className="agent-bar__parent" aria-label={fr ? 'Parents' : 'Parents'}><span>{fr ? 'Aide de' : 'Helper of'}</span>{parents.map((p, at) => <Link key={p.sessionId} to={nodePath(p)}>{nodeName(p)}{at < parents.length - 1 ? <span aria-hidden="true"> › </span> : null}</Link>)}</nav>
          : helper ? <span className="agent-bar__parent">{fr ? 'Aide · parent non vérifié' : 'Helper · parent not verified'}</span> : null}
        <div className="agent-bar__tabs" role="tablist" aria-label={fr ? 'Vues de l’agent' : 'Agent views'}>{tabs.map(value => <button key={value} type="button" role="tab" id={`${tabsId}-${value}`} aria-selected={tab === value} aria-controls={`${tabsId}-panel`}
          tabIndex={tab === value ? 0 : -1} ref={element => { if (element) tabRefs.current.set(value, element); else tabRefs.current.delete(value); }} onKeyDown={onTabKey} onClick={() => setTab(value)}>{tabLabel(value)}</button>)}</div>
        {node?.familyCardIds.length ? <Link className="team-cards agent-bar__cards" title={`${node.familyCardIds.length} ${fr ? 'cartes pour vous' : 'cards for you'}`} to={paths.inbox(null, `?cards=${encodeURIComponent(node.familyCardIds.join(','))}`)}><GalleryVertical size={14} aria-hidden="true" className="agent-bar__cards-glyph" />{node.familyCardIds.length}<span className="agent-bar__cards-word"> {fr ? 'cartes' : 'cards'}</span><span className="agent-bar__cards-rest"> {fr ? 'pour vous' : 'for you'}</span></Link> : null}
        <div className="agent-bar__actions">
          {phoneTeam}
          {node?.mainId || session ? <PinToggle mainId={node?.mainId} session={node?.mainId ? null : session} name={name} /> : null}
          {session && !watch ? <OpenInButton session={session} name={name} hold={holds.hold} /> : null}
          {session ? <button ref={menuButton} className="icon-btn" type="button" aria-label={fr ? 'Actions de la conversation' : 'Conversation actions'} onClick={event => setMenu(anchorOf(event.currentTarget))}><Ellipsis size={18} /></button> : null}
        </div>
      </header>
      {role ? <RoleHoldBar agent={role} readOnly={isObserver()} /> : null}
      {at ? <p className="team-secondary agent-bar__note">{fr ? 'Relecture à' : 'Replay at'} {f.clockTime(at)}. {fr ? 'L’historique ouvre les derniers messages. Le saut à cet instant est indisponible.' : 'History opens at the latest messages. Seeking this timestamp is unavailable.'}</p> : null}
      {menu && session ? <ChatMenu session={session} link={lineage?.parentOf.get(session.id) ?? null} anchor={menu} actions={actions} query={query} view="chat" pathFor={pathFor} holds={holds} readOnly={watch}
        onRename={() => setRenaming(true)} onDetails={() => setDetails(true)} onClose={focus => { setMenu(null); if (focus) menuButton.current?.focus(); }} /> : null}
      {details ? <section className="team-conversation-details"><div><h2>{fr ? 'Détails' : 'Details'}</h2><button className="icon-btn" onClick={() => setDetails(false)} aria-label={fr ? 'Fermer les détails' : 'Close details'}><X size={18} /></button></div>
        <p className="team-secondary">{node?.presence.detail ? privateName(agentDisplayText(node.presence.detail)) : fr ? 'État observé par le Board.' : 'State observed by the Board.'}</p>
        {node?.presence.observedAt ? <p className="team-secondary">{fr ? 'Vérifié' : 'Checked'} {f.fullDateTime(node.presence.observedAt)}</p> : null}
        <AgentTicketFact sessionId={canonical} />
        <div className="team-inline-actions"><Link to={mapPath(canonical)}>{fr ? 'Voir sur la carte' : 'Show in map'}</Link>{historyRole ? <Link to={paths.workflows(historyRole)}>{fr ? 'Réglages et horaires' : 'Settings and schedule'}</Link> : null}<Link to={paths.library(null, `?creator=${encodeURIComponent(canonical)}`)}>{fr ? 'Documents de cet agent' : 'Documents by this agent'}</Link>
          {node?.mainId ? <button disabled={isObserver()} onClick={() => setAppearance(true)}>{fr ? 'Nom et apparence' : 'Name and appearance'}</button> : null}
        </div>
      </section> : null}
      {appearance && node ? <AgentAppearance node={node} onClose={() => setAppearance(false)} /> : null}
      <div className={`team-workspace__body is-${tab}`} role="tabpanel" id={`${tabsId}-panel`} aria-labelledby={`${tabsId}-${tab}`}>
      <ThreadAuthorContext.Provider value={node ? { name, face } : session ? { name } : null}>
      {tab === 'conversation' ? <>
        {historyRole && role && !watch ? <RoleAgentConversation agent={role} history={history} /> : historyRole && !role && !watch ? <RoleUnknown role={historyRole} /> : <SessionConversation id={id} detail={history} showLinkAction={false} legacyActions={false} header={false} nativeChat={holds} readOnly={watch || taskOnly} showNativeLive
          foot={watch || taskOnly ? watchBar : helper && node && !firstSent ? <>{steppedBar}<TeamComposer node={node} intervention onAccepted={() => { setFirstSent(true); notes.refresh(); history.refresh(); }} /></> : undefined}
          footNote={!watch && !taskOnly && (helper || forceWatch) ? steppedBar : undefined}
          after={notes.data?.notes.length ? <div className="team-interventions">{notes.data.notes.map(note => <p key={note.requestId}>{ownerName()} {fr ? 'participe à la conversation. Parent non averti.' : 'stepped in. Parent not notified.'} <time dateTime={note.acceptedAt}>{f.clockTime(note.acceptedAt)}</time><span className="team-secondary"> · {fr ? 'Note du Board' : 'Board note'}</span></p>)}</div> : undefined} />}
      </> : tab === 'messages' ? <AgentExchanges sessionId={canonical} /> : session ? <TerminalTab session={session} active onReadable={() => setTab('conversation')} /> : null}
      </ThreadAuthorContext.Provider>
      </div>
      <p className="sr-only" role="status">{actions.announcement}</p>
    </div>
  </PrivateGuard>;
}

type AgentTab = 'conversation' | 'messages' | 'terminal';
const TAB_PARAM: Record<AgentTab, string | null> = { conversation: null, messages: 'exchanges', terminal: 'terminal' };

/** The open tab lives in the address (`?tab=exchanges`), so a reload or a shared link opens it again. */
function useAgentTab(allowed: AgentTab[]): [AgentTab, (tab: AgentTab) => void] {
  useRoute();
  const param = typeof window === 'undefined' ? null : new URLSearchParams(window.location.search).get('tab');
  const wanted = (Object.keys(TAB_PARAM) as AgentTab[]).find(key => TAB_PARAM[key] === param) ?? 'conversation';
  const tab = allowed.includes(wanted) ? wanted : 'conversation';
  const set = (next: AgentTab) => {
    const url = new URL(window.location.href), value = TAB_PARAM[next];
    if (value) url.searchParams.set('tab', value); else url.searchParams.delete('tab');
    // A tab is a place on this page, never a page load: no reload even when a new Board build waits.
    window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`);
    notifyLocation();
  };
  return [tab, set];
}
