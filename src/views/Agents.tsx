import { lazy, Suspense, useEffect, useMemo, useState } from 'react';
import { ArrowLeft, Plug, Users, X } from 'lucide-react';
import { CompanionHeaderButton } from '../components/Companion';
import { McpConnectorsPanel } from '../components/McpConnectorsPanel';
import { useI18n } from '../i18n';
import { Link, paths } from '../router';
import { useChatQuery } from '../lib/agentQuery';
import { useWorkspace } from '../state/workspace';
import { TeamProvider, useTeam, useTeamWords } from '../components/agents/TeamContext';
import { TeamTiles } from '../components/agents/TeamTiles';
import { ChatDock } from '../components/agents/ChatDock';
import { TeamRail } from '../components/agents/TeamRail';
import { OtherConversations } from '../components/agents/OtherConversations';
import { NewAgentMenu } from '../components/agents/NewAgentMenu';
import { AgentsHeader } from '../components/agents/AgentsHeader';
import { Dialog } from '../components/Dialog';
import { AgentWorkspace } from './AgentWorkspace';
import { GroupsPane } from './Rooms';
import { useViewportWidth } from '../lib/dockLayout';
import { useColumnResize } from '../components/ColumnLayout';
import { CONTENT_MIN } from '../lib/columns';
import { pickDefaultAgentId, readSavedAgentId, writeSavedAgentId } from '../lib/defaultAgentSelection';
import { T3StudioView } from './T3Studio';
import '../styles/agents-team.css';
export { AgentWorkspace } from './AgentWorkspace';
export type { ChatQuery } from '../lib/agentQuery';
const AgentsMap = lazy(() => import('./AgentsMap').then(module => ({ default: module.AgentsMap })));

const isT3ThreadId = (id: string) => id.startsWith('thread:') || id.startsWith('import:');

export function AgentsView(props: { selectedId: string | null; query?: string; mainAgentId?: string | null }) {
  const { index } = useWorkspace();
  const { t } = useI18n();
  const fr = t.locale.startsWith('fr');
  const [mcpDrawerOpen, setMcpDrawerOpen] = useState(false);

  const params = new URLSearchParams(props.query ?? '');
  const viewMode = params.get('view') ?? '';
  const mcpView = viewMode === 'mcp' || viewMode === 'connectors';
  const map = ['map', 'graph', 'canvas'].includes(viewMode);
  const grid = viewMode === 'grid';
  const isRoomsRoute = props.selectedId === 'rooms';
  const roomId = isRoomsRoute ? params.get('room') : null;
  const legacySelected = Boolean(
    props.selectedId &&
    !isRoomsRoute &&
    !isT3ThreadId(props.selectedId) &&
    (props.mainAgentId != null || /^(claude|codex|gemini):/.test(props.selectedId) || index.sessions.has(props.selectedId)),
  );

  useEffect(() => {
    if (!mcpDrawerOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMcpDrawerOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [mcpDrawerOpen]);

  if (mcpView) {
    return (
      <div className="view agents-page agents-mcp-page">
        <div className="agents-mcp-page__bar">
          <Link to={paths.agents()} className="mcp-btn mcp-btn--sm">
            <ArrowLeft size={14} aria-hidden="true" />
            <span>{fr ? 'Retour aux agents' : 'Back to Agents'}</span>
          </Link>
        </div>
        <McpConnectorsPanel />
      </div>
    );
  }

  const mcpOverlay = (
    <>
      <button
        type="button"
        className="agents-mcp-trigger"
        onClick={() => setMcpDrawerOpen(true)}
        aria-label={fr ? 'Ouvrir les connecteurs MCP' : 'Open MCP Connectors'}
        title={fr ? 'Connecteurs MCP' : 'MCP Connectors'}
      >
        <Plug size={14} aria-hidden="true" />
        <span>{fr ? 'Connecteurs MCP' : 'MCP Connectors'}</span>
      </button>
      {mcpDrawerOpen ? (
        <div
          className="mcp-drawer-backdrop"
          role="presentation"
          onMouseDown={event => {
            if (event.target === event.currentTarget) setMcpDrawerOpen(false);
          }}
        >
          <div
            className="mcp-drawer mcp-drawer--wide"
            role="dialog"
            aria-modal="true"
            aria-labelledby="agents-mcp-drawer-title"
          >
            <header className="mcp-drawer__head">
              <div>
                <h2 id="agents-mcp-drawer-title" className="mcp-drawer__title">
                  {fr ? 'Connecteurs MCP' : 'MCP Connectors'}
                </h2>
                <p className="mcp-drawer__sub">
                  {fr
                    ? 'Connectez vos agents à LeBoard et gérez vos serveurs MCP externes.'
                    : 'Connect agents to LeBoard and manage external MCP servers.'}
                </p>
              </div>
              <button
                type="button"
                className="mcp-btn mcp-btn--ghost mcp-btn--sm"
                onClick={() => setMcpDrawerOpen(false)}
                aria-label={fr ? 'Fermer' : 'Close'}
              >
                <X size={16} aria-hidden="true" />
              </button>
            </header>
            <div className="mcp-drawer__body">
              <McpConnectorsPanel />
            </div>
          </div>
        </div>
      ) : null}
    </>
  );

  if (!map && !grid && !legacySelected) {
    return (
      <div className="agents-mcp-shell">
        <T3StudioView
          threadId={isRoomsRoute ? null : props.selectedId}
          roomId={roomId}
          roomsMode={isRoomsRoute}
          routeBase="agents"
        />
        {mcpOverlay}
      </div>
    );
  }
  return (
    <TeamProvider>
      <AgentsPage {...props} />
      <ChatDock chipsInHeader={!map} />
      {mcpOverlay}
    </TeamProvider>
  );
}

function AgentsPage({ selectedId, query = '', mainAgentId = null }: { selectedId: string | null; query?: string; mainAgentId?: string | null }) {
  const { index, snapshot } = useWorkspace(), { fr } = useTeamWords(), team = useTeam()?.data;
  const [sheet, setSheet] = useState(false);
  const narrow = useViewportWidth() <= 860;
  // #425: the rail keeps its drag handle (width remembered, double-click resets); the conversation keeps CONTENT_MIN.
  const railColumn = useColumnResize('agents', !narrow, CONTENT_MIN);
  const params = new URLSearchParams(query);
  const viewMode = params.get('view') ?? '';
  const map = ['map', 'graph', 'canvas'].includes(viewMode);
  const grid = viewMode === 'grid';

  useEffect(() => {
    if (selectedId && selectedId !== 'rooms') writeSavedAgentId(selectedId);
  }, [selectedId]);

  const defaultId = useMemo(
    () => (selectedId || narrow ? null : pickDefaultAgentId({
      team,
      sessions: snapshot?.sessions ?? [],
      savedId: readSavedAgentId(),
    })),
    [selectedId, narrow, team, snapshot?.sessions],
  );

  const effectiveId = selectedId ?? defaultId;
  const chat = useChatQuery(effectiveId, query, mainAgentId);
  const resolved = effectiveId ? index.sessions.get(effectiveId)?.id ?? effectiveId : null;
  const other = <OtherConversations chat={chat} selectedId={resolved} groupId={params.get('room')} />;

  if (map) return <Suspense fallback={<p role="status">{fr ? 'Lecture de la carte…' : 'Reading the map…'}</p>}><AgentsMap selectedId={resolved} newControl={<NewAgentMenu />} /></Suspense>;
  if (grid && !selectedId) return <div className="view agents-page"><TeamTiles header={<AgentsHeader><NewAgentMenu /></AgentsHeader>} other={other} /></div>;

  // On phone with no open chat, show the compact thread rail full-width instead of giant tiles.
  if (narrow && !effectiveId) {
    return (
      <div className="view agents-page">
        <AgentsHeader><NewAgentMenu /></AgentsHeader>
        <div className="agents-phone-rail">
          <TeamRail selectedId={null} other={other} onNavigate={() => {}} />
        </div>
      </div>
    );
  }

  const rooms = effectiveId === 'rooms';
  // On a phone the agent’s own bar holds the way back and the team: no page header above it (#220).
  const teamButton = narrow ? <button className={rooms ? 'btn btn--secondary team-phone-button' : 'icon-btn team-phone-button'} type="button" aria-label={fr ? 'Fils' : 'Threads'} title={fr ? 'Fils' : 'Threads'} onClick={() => setSheet(true)}>{rooms ? (fr ? 'Fils' : 'Threads') : <Users size={18} aria-hidden="true" />}</button> : null;

  return (
    <div className={`view agents-page${narrow && !rooms ? ' is-agent-phone' : ''}`}>
      {narrow && !rooms ? null : <AgentsHeader><NewAgentMenu /></AgentsHeader>}
      <div className="agents-conversation-layout" ref={railColumn.ref} style={narrow ? undefined : railColumn.style}>
        {!narrow ? <aside className="agents-team-rail"><TeamRail selectedId={resolved} other={other} /></aside> : rooms ? teamButton : null}
        {railColumn.handle}
        <div className="agents-conversation-pane">
          {rooms ? (
            <GroupsPane roomId={params.get('room')} />
          ) : effectiveId ? (
            <AgentWorkspace key={effectiveId} id={effectiveId} query={chat.query} pathFor={chat.pathFor} phoneTeam={narrow ? <>{teamButton}<CompanionHeaderButton /></> : null} />
          ) : (
            <div className="agents-empty-pane" role="status">
              <p>{team ? (fr ? 'Sélectionne un fil à gauche pour ouvrir la conversation.' : 'Select a thread on the left to open the conversation.') : (fr ? 'Lecture des fils…' : 'Loading threads…')}</p>
            </div>
          )}
        </div>
      </div>
      {narrow && sheet ? (
        <Dialog open className="team-phone-sheet" title={fr ? 'Fils' : 'Threads'} onClose={() => setSheet(false)}>
          <div className="dialog__body" onClick={event => { if ((event.target as HTMLElement).closest('a')) setSheet(false); }}>
            <TeamRail selectedId={resolved} other={other} onNavigate={() => setSheet(false)} />
          </div>
        </Dialog>
      ) : null}
    </div>
  );
}
