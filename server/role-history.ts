import { z } from 'zod';
import type { AgentSession, SessionDetail, TranscriptMessage } from '../shared/contracts';
import { PERSONAL_ROLES, PERSONAL_ROLE_LABEL, type PersonalAgentSnapshot } from '../shared/personal-agents';
import { HistoryError } from './transcript';

const cursorSchema = z.object({ v: z.literal(1), role: z.enum(PERSONAL_ROLES), nativeId: z.string().uuid(), before: z.string().max(12_000).nullable() }).strict();
type Cursor = z.infer<typeof cursorSchema>;
const encode = (cursor: Cursor) => Buffer.from(JSON.stringify(cursor)).toString('base64url');

/** A paged reading projection only. The role registry controls access to every native segment. */
export async function roleHistory(agent: PersonalAgentSnapshot, read: (id: string, before?: string) => Promise<SessionDetail | null>, before?: string): Promise<SessionDetail> {
  const known = (agent.sessions ?? []).filter(s => s.reason !== 'privacy-purge' && (agent.historyScope !== 'current' || s.nativeId === agent.nativeId));
  const segments = [known.find(s => s.nativeId === agent.nativeId) ?? { nativeId: agent.nativeId, retiredAt: null, reason: null },
    ...known.filter(s => s.nativeId !== agent.nativeId)];
  const seen = new Set<string>();
  const ordered = segments.filter(s => !seen.has(s.nativeId) && Boolean(seen.add(s.nativeId)));
  let cursor: Cursor = { v: 1, role: agent.role, nativeId: agent.nativeId, before: null };
  if (before) {
    try {
      if (before.length > 20_000) throw Error('length');
      cursor = cursorSchema.parse(JSON.parse(Buffer.from(before, 'base64url').toString()));
      if (cursor.role !== agent.role || !ordered.some(s => s.nativeId === cursor.nativeId)) throw Error('scope');
    } catch { throw new HistoryError('INVALID_HISTORY_CURSOR'); }
  }
  const position = ordered.findIndex(s => s.nativeId === cursor.nativeId), source = ordered[position];
  const id = `claude:${source.nativeId}`, page = await read(id, cursor.before ?? undefined);
  const segment: NonNullable<TranscriptMessage['segment']> = { sessionId: id, nativeId: source.nativeId, provider: 'claude',
    startedAt: source.createdAt ?? null, retiredAt: source.retiredAt, reason: source.reason };
  // Missing files remain visible as gaps; still-readable older conversations remain reachable.
  const messages: TranscriptMessage[] = page ? page.messages.map(message => ({ ...message, id: `${id}:${message.id}`, segment: { ...segment, nativeMessageId: message.id } })) : [{
    id: `role-history-gap:${agent.role}:${source.nativeId}`, role: 'system', text: `Native history unavailable: ${id}`,
    createdAt: source.createdAt ?? null, activity: { type: 'system', title: 'Native history unavailable' }, segment,
  }];
  const older = page?.history?.hasMore && page.history.before ? { ...cursor, before: page.history.before }
    : ordered[position + 1] ? { ...cursor, nativeId: ordered[position + 1].nativeId, before: null } : null;
  const fallback: AgentSession = { id, nativeId: source.nativeId, provider: 'claude', source: 'claude', bridgeId: null,
    title: PERSONAL_ROLE_LABEL[agent.role], state: 'unknown', observation: 'unknown', observedAt: new Date().toISOString(),
    directory: null, branch: null, lastActivityAt: null, controllable: false, controlReason: 'Native history unavailable',
    capabilities: { send: false, attach: false, resume: false, switchProvider: false }, threadIds: [] };
  return { session: page?.session ?? fallback, messages, truncated: Boolean(older) || Boolean(page?.truncated),
    history: { ...page?.history, before: older ? encode(older) : null, hasMore: Boolean(older), limitation: page?.history?.limitation ?? null } };
}
