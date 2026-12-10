import type { Hono } from 'hono';
import { z } from 'zod';
import type { BoardService } from './service';
import { withoutDomainBump } from './store';
import { projectAgentsTeam } from './agents-team';
import { readAgentsReplay } from './agents-replay';
import { AgentAppearanceSchema, CharacterFamilySchema } from './main-agents';
import { NativeChatError, NativeChatQueueSchema } from './native-chat';
import type { AgentIntervention } from '../shared/agents-team';
import { AgentPinInputSchema, AgentsLayoutInputSchema, MapPositionsInputSchema, RailHiddenInputSchema, type AgentPins, type AgentsLayout, type MapPositions, type RailHidden } from '../shared/agents-layout';

/** How old a role's hold inspection may be before a display read starts another (in the background). */
const HOLD_REFRESH_MS = 2_000;

/** These routes inherit the app's local-owner mutation guard (observer cookie, Origin, action header). */
export function agentsApi(app: Hono, service: BoardService) {
  // Open the store on first use: registering routes must not touch the database.
  let opened: BoardService['store']['db'] | null = null;
  const store = () => {
    if (opened) return opened;
    opened = service.store.db;
    opened.exec('CREATE TABLE IF NOT EXISTS agent_interventions(request_id TEXT PRIMARY KEY,session_id TEXT NOT NULL,payload TEXT NOT NULL)');
    opened.exec('CREATE TABLE IF NOT EXISTS agents_layout(id INTEGER PRIMARY KEY CHECK(id=1),version INTEGER NOT NULL,tiles TEXT NOT NULL,updated_at TEXT NOT NULL)');
    opened.exec('CREATE TABLE IF NOT EXISTS agents_pins(main_id TEXT PRIMARY KEY,pinned_at TEXT NOT NULL)');
    opened.exec('CREATE TABLE IF NOT EXISTS agents_rail_hidden(key TEXT PRIMARY KEY,kind TEXT NOT NULL,label TEXT,hidden_at TEXT NOT NULL)');
    opened.exec('CREATE TABLE IF NOT EXISTS agents_map_positions(id INTEGER PRIMARY KEY CHECK(id=1),version INTEGER NOT NULL,positions TEXT NOT NULL,updated_at TEXT NOT NULL)');
    return opened;
  };
  const holdChecks = new Map<string, { at: number; running: boolean }>();
  const refreshHolds = () => {
    for (const agent of service.personalAgents.all()) {
      const check = holdChecks.get(agent.role);
      if (check?.running || (check && Date.now() - check.at < HOLD_REFRESH_MS)) continue;
      holdChecks.set(agent.role, { at: check?.at ?? 0, running: true });
      void service.personalAgents.inspectHold(agent.role).catch(() => undefined)
        .finally(() => holdChecks.set(agent.role, { at: Date.now(), running: false }));
    }
  };
  const team = async () => {
    await service.freshenAgentDirectory();
    // #425: « held » is read the same way as /api/personal-agents (inspectHold), but this display read never waits for it:
    // it answers from each role's last inspection and starts a new one in the background when that one is older than
    // HOLD_REFRESH_MS (shorter than the page's 5 s poll), so a release or a new hold shows at the next refresh. Sending keeps
    // its full check.
    refreshHolds();
    const [workspace, work] = await Promise.all([service.workspaceView.get(), service.workSnapshot()]);
    const outcomes = store().prepare("SELECT session_id AS sessionId,json_extract(payload,'$.status') AS status,COALESCE(json_extract(payload,'$.finishedAt'),json_extract(payload,'$.startedAt')) AS at FROM native_chat_turns WHERE rowid IN (SELECT MAX(rowid) FROM native_chat_turns GROUP BY session_id) ORDER BY rowid DESC LIMIT 2000").all() as {sessionId:string;status:string;at:string}[];
    return projectAgentsTeam(workspace, service.mainAgents.snapshot(), work, service.personalAgents.all(), service.work.list(), new Date().toISOString(), outcomes);
  };
  // The /api guard refuses the observer cookie and foreign origins; this also refuses the `?observer=1` form.
  const writes = ['/api/agents/layout', '/api/agents/map-positions', '/api/agents/pins', '/api/agents/hidden', '/api/agents/characters', '/api/main-agents/:id/appearance', '/api/agents/:id/step-in'];
  for (const path of writes) app.post(path, async (c, next) => c.req.query('observer') === '1'
    ? c.json({ error: 'Observer mode is read-only.', code: 'OBSERVER_READ_ONLY' }, 403) : next());
  app.get('/api/agents/team', async c => c.json(await team()));
  // The tiles of the Agents home, one layout per Board. A stale version is refused with the current layout.
  const layout = (): AgentsLayout => {
    const row = store().prepare('SELECT version,tiles,updated_at FROM agents_layout WHERE id=1').get() as { version: number; tiles: string; updated_at: string } | undefined;
    return row ? { version: row.version, tiles: JSON.parse(row.tiles), updatedAt: row.updated_at } : { version: 0, tiles: [], updatedAt: null };
  };
  app.get('/api/agents/layout', c => c.json(layout()));
  app.post('/api/agents/layout', async c => {
    const input = AgentsLayoutInputSchema.parse(await c.req.json());
    const db = store();
    db.exec('BEGIN IMMEDIATE');
    try {
      const current = layout();
      if (current.version !== input.expectedVersion) { db.exec('ROLLBACK'); return c.json({ code: 'AGENTS_LAYOUT_CHANGED', error: 'The layout changed elsewhere.', layout: current }, 409); }
      db.prepare('INSERT INTO agents_layout VALUES(1,?,?,?) ON CONFLICT(id) DO UPDATE SET version=excluded.version,tiles=excluded.tiles,updated_at=excluded.updated_at')
        .run(current.version + 1, JSON.stringify(input.tiles), new Date().toISOString());
      db.exec('COMMIT');
    } catch (error) { try { db.exec('ROLLBACK'); } catch { /* Already closed. */ } throw error; }
    return c.json(layout());
  });
  // Where the owner placed things on the Map: one set per Board, versioned like the tiles. A stale version is refused with the current set.
  const positions = (): MapPositions => {
    const row = store().prepare('SELECT version,positions,updated_at FROM agents_map_positions WHERE id=1').get() as { version: number; positions: string; updated_at: string } | undefined;
    return row ? { version: row.version, positions: JSON.parse(row.positions), updatedAt: row.updated_at } : { version: 0, positions: {}, updatedAt: null };
  };
  app.get('/api/agents/map-positions', c => c.json(positions()));
  app.post('/api/agents/map-positions', async c => {
    const input = MapPositionsInputSchema.parse(await c.req.json());
    const db = store();
    db.exec('BEGIN IMMEDIATE');
    try {
      const current = positions();
      if (current.version !== input.expectedVersion) { db.exec('ROLLBACK'); return c.json({ code: 'MAP_POSITIONS_CHANGED', error: 'The Map positions changed elsewhere.', positions: current }, 409); }
      withoutDomainBump(db, () => db.prepare('INSERT INTO agents_map_positions VALUES(1,?,?,?) ON CONFLICT(id) DO UPDATE SET version=excluded.version,positions=excluded.positions,updated_at=excluded.updated_at')
        .run(current.version + 1, JSON.stringify(input.positions), new Date().toISOString()));
      db.exec('COMMIT');
    } catch (error) { try { db.exec('ROLLBACK'); } catch { /* Already closed. */ } throw error; }
    return c.json(positions());
  });
  // Main agents pinned at the top of the Agents home. Pinning again keeps the first pin time; the order is the pin order.
  const pins = (): AgentPins => ({ agents: (store().prepare('SELECT main_id AS mainId,pinned_at AS pinnedAt FROM agents_pins ORDER BY pinned_at,main_id').all() as { mainId: string; pinnedAt: string }[]).map(row => ({ ...row })) });
  app.get('/api/agents/pins', c => c.json(pins()));
  app.post('/api/agents/pins', async c => {
    const input = AgentPinInputSchema.parse(await c.req.json());
    if (input.pinned) store().prepare('INSERT INTO agents_pins VALUES(?,?) ON CONFLICT(main_id) DO NOTHING').run(input.mainId, new Date().toISOString());
    else store().prepare('DELETE FROM agents_pins WHERE main_id=?').run(input.mainId);
    return c.json(pins());
  });
  // What the owner hid from the rail (#278). Hiding again keeps the first time; showing again removes the row.
  const hidden = (): RailHidden => ({ items: (store().prepare('SELECT key,kind,label,hidden_at AS hiddenAt FROM agents_rail_hidden ORDER BY hidden_at,key').all() as { key: string; kind: 'conversation' | 'group'; label: string | null; hiddenAt: string }[]).map(row => ({ ...row })) });
  app.get('/api/agents/hidden', c => c.json(hidden()));
  app.post('/api/agents/hidden', async c => {
    const input = RailHiddenInputSchema.parse(await c.req.json());
    if (input.hidden) store().prepare('INSERT INTO agents_rail_hidden VALUES(?,?,?,?) ON CONFLICT(key) DO UPDATE SET label=COALESCE(excluded.label,agents_rail_hidden.label)').run(input.key, input.kind, input.label ?? null, new Date().toISOString());
    else store().prepare('DELETE FROM agents_rail_hidden WHERE key=?').run(input.key);
    return c.json(hidden());
  });
  app.post('/api/agents/characters', async c => c.json(service.mainAgents.family(CharacterFamilySchema.parse(await c.req.json()))));
  app.post('/api/main-agents/:id/appearance', async c => c.json(service.mainAgents.appearance(c.req.param('id'), AgentAppearanceSchema.parse(await c.req.json()))));
  app.get('/api/agents/replay', async c => {
    const range = z.object({ from: z.iso.datetime(), to: z.iso.datetime() }).parse({ from: c.req.query('from'), to: c.req.query('to') });
    if (Date.parse(range.to) < Date.parse(range.from) || Date.parse(range.to) - Date.parse(range.from) > 7 * 86400_000) return c.json({ code: 'REPLAY_RANGE_INVALID' }, 400);
    const value = await team();
    // An earlier session's turns belong to the conversation it folds into.
    const fold = new Map(value.nodes.flatMap(n => (n.earlierSessionIds ?? []).map(id => [id, n.sessionId] as const)));
    const replay = readAgentsReplay(store(), new Set([...value.nodes.map(n => n.sessionId), ...fold.keys()]), range.from, range.to,
      service.attention.list(), service.work.list(), service.channel.board().messages);
    const to = <T extends { sessionId: string }>(row: T): T => fold.has(row.sessionId) ? { ...row, sessionId: fold.get(row.sessionId)! } : row;
    return c.json({ ...replay, spans: replay.spans.map(to), events: replay.events.map(to), waits: replay.waits.map(to) });
  });
  app.get('/api/agents/:id/interventions', c => c.json({ notes: (store().prepare('SELECT payload FROM agent_interventions WHERE session_id=? ORDER BY rowid DESC LIMIT 100').all(c.req.param('id')) as {payload:string}[]).map(row => JSON.parse(row.payload) as AgentIntervention) }));
  app.post('/api/agents/:id/step-in', async c => {
    const id = c.req.param('id'), input = NativeChatQueueSchema.parse(await c.req.json());
    const value = await team(), node = value.nodes.find(n => n.sessionId === id);
    if (!node?.parentId || node.taskOnly) throw new NativeChatError('SUBAGENT_PARENT_ONLY', 409);
    // Native admission, writer ownership, queueing, and retry identity remain authoritative.
    const send = await service.nativeChat.dispatch(id, input);
    if (send.outcome !== 'accepted') return c.json({ send, note: null }, 202);
    const note: AgentIntervention = { requestId: input.requestId, sessionId: id, parentId: node.parentId,
      acceptedAt: new Date().toISOString(), notification: 'unavailable' };
    store().prepare('INSERT OR IGNORE INTO agent_interventions VALUES(?,?,?)').run(input.requestId, id, JSON.stringify(note));
    const saved = store().prepare('SELECT payload FROM agent_interventions WHERE request_id=?').get(input.requestId) as {payload:string};
    return c.json({ send, note: JSON.parse(saved.payload) as AgentIntervention }, 202);
  });
}
