import type { DatabaseSync } from 'node:sqlite';
import type { Context, Hono } from 'hono';
import { tabOf } from '../shared/attention';
import { isCareerText } from '../shared/private-text';
import type { PresenceHeartbeatResponse, WhileAwayEvent, WhileAwaySnapshot } from '../shared/while-away';
import { isSystemPromptText } from '../src/lib/todayRecallFilter';
import type { ObserverRule } from './observer-filter';
import type { BoardService } from './service';
import { withoutDomainBump } from './store';

/** Gap between activity pings that marks a real away period (20 minutes). */
export const AWAY_GAP_MS = 20 * 60_000;
/** Fallback lookback window on first run before any away gap has been recorded (12 hours). */
export const FALLBACK_AWAY_WINDOW_MS = 12 * 60 * 60_000;

export const WHILE_AWAY_GET_ROUTES: Readonly<Record<string, ObserverRule>> = {
  '/api/while-away': 'filtered',
};

interface PresenceRow {
  last_active_at: string | null;
  previous_session_end_at: string | null;
}

export class PresenceStore {
  constructor(private readonly db: DatabaseSync) {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS user_presence (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        last_active_at TEXT,
        previous_session_end_at TEXT
      )
    `);
  }

  get(): { lastActiveAt: string | null; previousSessionEndAt: string | null } {
    const row = this.db
      .prepare('SELECT last_active_at, previous_session_end_at FROM user_presence WHERE id = 1')
      .get() as PresenceRow | undefined;
    return {
      lastActiveAt: row?.last_active_at ?? null,
      previousSessionEndAt: row?.previous_session_end_at ?? null,
    };
  }

  /**
   * Record a presence ping. Whenever the gap since `last_active_at` is >= 20 minutes,
   * rolls `previous_session_end_at` forward to that previous `last_active_at` so
   * `GET /api/while-away` reflects everything that happened while Owner was away.
   */
  heartbeat(now: Date = new Date()): PresenceHeartbeatResponse {
    const nowIso = now.toISOString();
    const nowMs = now.getTime();
    const current = this.get();
    const lastMs = current.lastActiveAt ? Date.parse(current.lastActiveAt) : NaN;
    let previousSessionEndAt = current.previousSessionEndAt;
    let sessionRolledOver = false;

    if (Number.isFinite(lastMs) && nowMs - lastMs >= AWAY_GAP_MS) {
      previousSessionEndAt = current.lastActiveAt;
      sessionRolledOver = true;
    }

    withoutDomainBump(this.db, () => {
      this.db
        .prepare(
          `INSERT INTO user_presence (id, last_active_at, previous_session_end_at)
           VALUES (1, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             last_active_at = excluded.last_active_at,
             previous_session_end_at = excluded.previous_session_end_at`,
        )
        .run(nowIso, previousSessionEndAt);
    });

    return {
      lastActiveAt: nowIso,
      previousSessionEndAt,
      sessionRolledOver,
    };
  }
}

function cleanEventTitle(raw: string | null | undefined): string | null {
  const text = (raw ?? '').replace(/\s+/g, ' ').trim();
  if (!text || text.length < 2) return null;
  if (isSystemPromptText(text)) return null;
  return text.length > 140 ? `${text.slice(0, 137)}…` : text;
}

/** Drop background sub-agent chunk/hash/cron noise that clogs While You Were Away. */
function isBackgroundNoiseSession(title: string, projectName?: string | null): boolean {
  const t = title.trim();
  // Short generated worker slugs like "<slug>-6a", "<slug>-51", "memory-7c", "memory-36"
  if (/^[a-z0-9_]+-[0-9a-f]{2,4}$/i.test(t)) return true;
  // Batch chunk workers ("chunk 1", "batch 4", "shard 2", "worker 3")
  if (/\b(chunk|batch|shard|worker)\s*#?\d+\b/i.test(t)) return true;
  // Routine plumbing & background system roles
  if (/^(master board\s*·\s*native open controls|coach\s*·|tutor\s*·|skills editor|memory consolidation|reader|morning brief|work recall|evening course)/i.test(t)) {
    return true;
  }
  const proj = (projectName ?? '').trim().toLowerCase();
  if (proj === 'memory') return true;
  return false;
}

function isBulkClosedNoiseTicket(status: string | null | undefined): boolean {
  const s = (status ?? '').trim().toLowerCase();
  return s === 'closed' || s === 'fermé' || s === 'ferme' || s === 'cancelled' || s === 'canceled' || s === 'archived';
}

export async function buildWhileAwaySnapshot(
  service: BoardService,
  presence: PresenceStore,
  now: Date = new Date(),
): Promise<WhileAwaySnapshot> {
  const nowMs = now.getTime();
  const state = presence.get();
  const prevMs = state.previousSessionEndAt ? Date.parse(state.previousSessionEndAt) : NaN;
  const fallbackWindow = !Number.isFinite(prevMs) || prevMs > nowMs;
  const sinceMs = fallbackWindow ? nowMs - FALLBACK_AWAY_WINDOW_MS : prevMs;
  const sinceAt = new Date(sinceMs).toISOString();

  const events: WhileAwayEvent[] = [];
  const seen = new Set<string>();

  const push = (event: WhileAwayEvent) => {
    if (seen.has(event.id)) return;
    const atMs = Date.parse(event.at);
    if (!Number.isFinite(atMs) || atMs < sinceMs || atMs > nowMs + 60_000) return;
    seen.add(event.id);
    events.push(event);
  };

  // 1. Live workspace snapshot: Inbox questions, tickets, agent runs/sessions
  try {
    const snap = await service.snapshot(false, true);

    // Pending / newly asked Inbox questions
    for (const req of snap.inputRequests ?? []) {
      if (req.kind === 'permission') continue;
      if (tabOf(req) !== 'owe') continue;
      const title = cleanEventTitle(req.document?.title ?? req.document?.ask ?? req.text);
      if (!title) continue;
      push({
        id: `inbox:${req.id}`,
        kind: 'inbox',
        at: req.askedAt,
        title,
        subtitle: req.document?.standsNow ? cleanEventTitle(req.document.standsNow) : null,
        url: `/inbox/${encodeURIComponent(req.id)}`,
        private: isCareerText(title),
      });
    }

    // Updated tickets (only actionable / active / to-validate / newly opened — skip bulk-closed legacy sync spam)
    for (const ticket of snap.tickets ?? []) {
      const updated = ticket.updatedAt;
      if (!updated) continue;
      if (isBulkClosedNoiseTicket(ticket.status)) continue;
      const title = cleanEventTitle(ticket.title);
      if (!title) continue;
      const num = ticket.number !== null && ticket.number !== undefined ? `#${ticket.number} ` : '';
      push({
        id: `ticket:${ticket.id}`,
        kind: 'ticket',
        at: updated,
        title: `${num}${title}`,
        subtitle: ticket.status ? ticket.status : null,
        url: `/work/item/${encodeURIComponent(ticket.id)}`,
        private: isCareerText(title),
      });
    }

    // Meaningful agent sessions only (skip background, subagent chunks, hash workers & cron plumbing)
    const seenAgentTitles = new Set<string>();
    for (const session of snap.sessions ?? []) {
      const at = session.lastActivityAt ?? session.observedAt;
      if (!at) continue;
      if (session.kind === 'background') continue;
      const rawTitle = session.title ?? session.project?.name;
      const title = cleanEventTitle(rawTitle);
      if (!title) continue;
      const proj = session.project?.name && session.project.name !== title ? session.project.name : null;
      if (isBackgroundNoiseSession(title, proj)) continue;
      const dedupeKey = title.toLowerCase();
      if (seenAgentTitles.has(dedupeKey)) continue;
      seenAgentTitles.add(dedupeKey);
      const statusLabel =
        session.state === 'working'
          ? 'Working'
          : session.state === 'waiting'
            ? 'Waiting'
            : 'Completed';
      push({
        id: `agent:${session.id}`,
        kind: 'agent-run',
        at,
        title,
        subtitle: proj ? `${statusLabel} · ${proj}` : statusLabel,
        url: `/agents/${encodeURIComponent(session.id)}`,
        private: isCareerText(title) || (proj ? isCareerText(proj) : false),
      });
    }
  } catch {
    // Keep partial sources resilient
  }

  // 2. Newly published / updated Library pages & documents
  try {
    const catalogue = await service.catalogue.read(undefined, { warm: false });
    for (const entry of catalogue.entries ?? []) {
      if (entry.store === 'course') continue;
      const title = cleanEventTitle(entry.title);
      if (!title) continue;
      push({
        id: `page:${entry.key}`,
        kind: 'page',
        at: entry.at,
        title,
        subtitle: entry.kind ? entry.kind : null,
        url: entry.url,
        private: entry.space === 'private' || isCareerText(title),
      });
    }
  } catch {
    // Keep partial sources resilient
  }

  events.sort((a, b) => Date.parse(b.at) - Date.parse(a.at) || a.id.localeCompare(b.id));

  // Curated executive digest: high-signal highlights capped per category (max 15 total, never an 80-row log dump)
  const inboxItems = events.filter((e) => e.kind === 'inbox').slice(0, 5);
  const ticketItems = events.filter((e) => e.kind === 'ticket').slice(0, 5);
  const pageItems = events.filter((e) => e.kind === 'page').slice(0, 5);
  const agentItems = events.filter((e) => e.kind === 'agent-run').slice(0, 4);
  const curated = [...inboxItems, ...ticketItems, ...pageItems, ...agentItems].sort(
    (a, b) => Date.parse(b.at) - Date.parse(a.at) || a.id.localeCompare(b.id),
  );

  const counts = {
    agentRuns: agentItems.length,
    tickets: ticketItems.length,
    inbox: inboxItems.length,
    pages: pageItems.length,
    total: curated.length,
  };

  return {
    sinceAt,
    previousSessionEndAt: state.previousSessionEndAt,
    lastActiveAt: state.lastActiveAt,
    awayMinutes: Math.max(1, Math.round((nowMs - sinceMs) / 60_000)),
    fallbackWindow,
    counts,
    items: curated,
    generatedAt: now.toISOString(),
  };
}

export function registerWhileAwayRoutes(
  app: Hono,
  service: BoardService,
  options: { ownerOnly: (c: Context) => Response | null },
) {
  const presence = new PresenceStore(service.store.db);

  app.post('/api/presence/heartbeat', (c) => {
    const refused = options.ownerOnly(c);
    if (refused) return refused;
    return c.json(presence.heartbeat(new Date()));
  });

  app.get('/api/while-away', async (c) => {
    const snapshot = await buildWhileAwaySnapshot(service, presence, new Date());
    return c.json(snapshot);
  });
}
