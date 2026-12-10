import type { AgentSession } from '../../shared/contracts';
import type { RoomWakeState } from '../../shared/rooms';
import type { TeamNode } from '../../shared/agents-team';

export const roomSessionId = (session: AgentSession) => session.nativeId && ['claude', 'codex'].includes(session.provider) && session.spawnedBy?.address !== 'task-only'
  ? `${session.provider}:${session.nativeId}` : session.id;

export function roomMention(text: string, cursor: number) {
  const prefix = text.slice(0, cursor), match = /(?:^|\s)@([a-z0-9-]*)$/i.exec(prefix);
  return match ? { start: cursor - match[1].length - 1, end: cursor, query: match[1].toLowerCase() } : null;
}
export function insertRoomMention(text: string, mention: { start: number; end: number }, handle: string) {
  const token = `@${handle} `;
  return { text: text.slice(0, mention.start) + token + text.slice(mention.end), cursor: mention.start + token.length };
}
export const roomWakeLabel = (state: RoomWakeState | null): string => ({
  pending: 'Waiting to send', sending: 'Sending mention', queued: 'Mention queued', read: 'Read by the tool',
  done: 'Wake finished', unreachable: "Can't be reached", uncertain: 'Delivery not confirmed', cancelled: 'Wake cancelled',
})[state ?? 'done'];

/**
 * Who you can add to a room, from real data (458 sessions on 6 Nov): never an archived chat or a scheduled job's
 * worker (morning brief readers); the most recent first; a search narrows; without one, the 40 most recent.
 */
export const ROOM_PICKER_LIMIT = 40;
export function roomCandidates(sessions: readonly AgentSession[], query: string, exclude: ReadonlySet<string> = new Set()): AgentSession[] {
  const q = query.trim().toLowerCase();
  const usable = sessions.filter(s => !s.archived && !s.worker && !exclude.has(roomSessionId(s)))
    .filter(s => !q || s.title.toLowerCase().includes(q));
  const at = (s: AgentSession) => Date.parse(s.lastActivityAt ?? '') || 0;
  const sorted = [...usable].sort((a, b) => at(b) - at(a) || a.id.localeCompare(b.id));
  return q ? sorted : sorted.slice(0, ROOM_PICKER_LIMIT);
}

/**
 * The New group picker (#220): each main agent once, as its current conversation, then the other chats.
 * Earlier sessions of a conversation (Desktop continuations, a role's own earlier sessions) are folded into it
 * and never offered as separate members.
 */
export interface PickerTeam { directory: { entries: readonly { id: string; label: string }[] }; nodes: readonly TeamNode[] }
export function groupPickerRows(sessions: readonly AgentSession[], team: PickerTeam | null | undefined, query: string): { mains: TeamNode[]; others: AgentSession[] } {
  const q = query.trim().toLowerCase();
  const mains = (team?.directory.entries ?? []).flatMap(entry => team!.nodes.find(n => n.mainId === entry.id) ?? [])
    .filter(node => !q || node.name.toLowerCase().includes(q) || team!.directory.entries.find(e => e.id === node.mainId)?.label.toLowerCase().includes(q));
  const hidden = new Set((team?.nodes ?? []).flatMap(n => [...n.earlierSessionIds ?? [], ...n.mainId ? [n.sessionId] : []]));
  const others = roomCandidates(sessions.filter(s => !hidden.has(s.id) && !hidden.has(roomSessionId(s))), query);
  return { mains, others };
}

/** WhatsApp-style: each member's read mark shows once, under the latest message that member has read. */
export function latestReads(messages: readonly { id: string; readBy: readonly string[] }[]): Map<string, string[]> {
  const last = new Map<string, string>();
  for (const message of messages) for (const id of message.readBy) last.set(id, message.id);
  const byMessage = new Map<string, string[]>();
  for (const [member, messageId] of last) byMessage.set(messageId, [...(byMessage.get(messageId) ?? []), member]);
  return byMessage;
}

/** A folder without its home prefix: the home name (/tmp/regie-home/<name>) matches the private words; the rest still counts. */
export const pathPastHome = (path: string | null | undefined) => path ? path.replace(/^(?:\/Users|\/home)\/[^/]+|^~/, '~') : path;
/** The texts a room member's privacy check reads: names, project and folder past the home prefix (Sol review, PR 133). */
export function memberPrivacyText(member: { name: string }, names: readonly (string | null | undefined)[], project?: string | null, directory?: string | null): (string | null | undefined)[] {
  return [member.name, ...names, project, pathPastHome(directory)];
}

/* ───────────── Groups (#194): the UI says "Group"; the code keeps `rooms`. ───────────── */

/** Merges a poll page (`?after=<seq>`) into the shown messages: one per seq, the newer copy wins, ordered by seq. */
export function mergeRoomMessages<T extends { seq: number }>(shown: readonly T[], page: readonly T[]): T[] {
  if (!page.length) return shown as T[];
  const bySeq = new Map<number, T>();
  for (const message of shown) bySeq.set(message.seq, message);
  for (const message of page) bySeq.set(message.seq, message);
  return [...bySeq.values()].sort((a, b) => a.seq - b.seq);
}
export const lastRoomSeq = (messages: readonly { seq: number }[]) => messages.reduce((max, m) => Math.max(max, m.seq), 0);

/** The handles Owner can mention: `all` first (`everyone` is accepted as its alias), then the ready members. */
export const ROOM_ALL_HANDLES = ['all', 'everyone'] as const;
/** The handles a text mentions, among `all`/`everyone` and the members' handles (exact `@handle`, not inside an e-mail). */
export function roomMentionsIn(text: string, handles: readonly string[]): string[] {
  const known = new Set([...ROOM_ALL_HANDLES, ...handles.map(h => h.toLowerCase())]), found = new Set<string>();
  for (const match of text.matchAll(/(?:^|[^a-z0-9_.@-])@([a-z0-9-]+)/gi)) {
    const handle = match[1].toLowerCase();
    if (known.has(handle)) found.add(handle);
  }
  return [...found];
}

/** Decisions are edited as one plain list, one per line; a leading dash or bullet is only display. */
export function parseDecisions(text: string): string[] {
  return text.split('\n').map(line => line.replace(/^\s*(?:[–—•*-]\s*)?/, '').trim()).filter(Boolean);
}
export const formatDecisions = (decisions: readonly string[]) => decisions.map(d => `– ${d}`).join('\n');

export type MemberTone = 'idle' | 'busy' | 'wait' | 'failed' | 'ready';
/** Why a group message did not reach a member (#279), in plain words. Unknown codes stay visible as they are. */
export function notDeliveredReason(code: string | null, fr = false): string {
  switch (code) {
    case 'DESKTOP_NO_INBOX': return fr ? 'Sa conversation est ouverte dans Claude Desktop, et le Board ne peut pas l’atteindre.' : 'Its chat is open in Claude Desktop, and the Board cannot reach it.';
    case 'DESKTOP_DID_NOT_START': return fr ? 'Sa conversation ouverte a reçu le message mais n’a pas répondu.' : 'Its open chat got the message but did not start a reply.';
    case 'INBOX_UNAVAILABLE': case 'INBOX_WRITE_FAILED': return fr ? 'Le Board n’a pas pu écrire dans sa conversation ouverte.' : 'The Board could not write to its open chat.';
    case 'NATIVE_HELD_IN_CLAUDE': return fr ? 'Sa conversation est ouverte dans Claude : le message attend.' : 'Its chat is open in Claude: the message waits.';
    case 'BOARD_JOB_SESSION': return fr ? 'C’est une tâche de fond du Board : elle ne reçoit pas les messages du groupe.' : 'It is a Board background job: it does not take group messages.';
    case 'DESKTOP_QUEUE_HELD': return fr ? 'Le message attendait dans la file du Board pendant que sa conversation était ouverte dans Claude. Réessayer l’envoie à la conversation ouverte.' : 'The message waited in the Board queue while its chat was open in Claude. Retry sends it to the open chat.';
    case 'ROOM_MEMBER_BUSY': return fr ? 'Il traitait encore un autre message de groupe : celui-ci n’est pas parti.' : 'It was still on another group message, so this one was not sent.';
    case 'ROOM_WAKE_LIMIT': return fr ? 'Trop de messages de groupe étaient en cours : celui-ci n’est pas parti.' : 'Too many group messages were in progress, so this one was not sent.';
    case 'NATIVE_TURN_RUNNING': return fr ? 'Il répond déjà ailleurs : le message attend.' : 'It is replying elsewhere: the message waits.';
    default: return code ? (fr ? `Non remis : ${code}` : `Not delivered: ${code}`) : (fr ? 'Non remis.' : 'Not delivered.');
  }
}
/** One label for a member chip: the join state first, then the turn; after close, where its conclusion is. */
export function roomMemberState(member: {
  joinState: 'preparing' | 'ready' | 'failed'; joinError: string | null; turn: 'idle' | 'thinking' | 'needs-input' | 'failed' | 'not-delivered';
  turnError: string | null; conclusion: 'pending' | 'sent' | 'not-delivered' | null;
}, closed: boolean): { label: string; tone: MemberTone; detail: string | null } {
  if (member.joinState === 'preparing') return { label: 'Off', tone: 'idle', detail: 'Joining as a copy of its session' };
  if (member.joinState === 'failed') return { label: 'Failed', tone: 'failed', detail: member.joinError ? `Could not join: ${member.joinError}` : 'Could not join' };
  if (closed) {
    if (member.conclusion === 'sent') return { label: 'Finished', tone: 'ready', detail: 'Conclusion sent' };
    if (member.conclusion === 'not-delivered') return { label: 'Failed', tone: 'failed', detail: 'Its main session refused the conclusion' };
    if (member.conclusion === 'pending') return { label: 'Finished', tone: 'idle', detail: 'Conclusion pending' };
  }
  if (member.turn === 'thinking') return { label: 'Working', tone: 'busy', detail: null };
  if (member.turn === 'needs-input') return { label: 'Waiting for you', tone: 'wait', detail: 'Waiting for your approval in its chat' };
  if (member.turn === 'failed') return { label: 'Failed', tone: 'failed', detail: member.turnError ? `Last turn failed: ${member.turnError}` : 'Last turn failed' };
  if (member.turn === 'not-delivered') return { label: 'Not delivered', tone: 'failed', detail: notDeliveredReason(member.turnError) };
  return { label: 'Ready', tone: 'idle', detail: null };
}

/** The second line of a group row in the Agents list: what moves now, else how many agents. */
export function roomRowSummary(room: { status: 'open' | 'closing' | 'closed'; members: readonly { joinState: string; turn: string }[] }): string {
  if (room.status !== 'open') return 'Group · closed';
  const count = (test: (m: { joinState: string; turn: string }) => boolean) => room.members.filter(test).length;
  const parts = [
    [count(m => m.joinState === 'preparing'), 'preparing'],
    [count(m => m.joinState === 'ready' && m.turn === 'thinking'), 'working'],
    [count(m => m.joinState === 'failed' || (m.joinState === 'ready' && m.turn === 'failed')), 'failed'],
    [count(m => m.joinState === 'ready' && m.turn === 'not-delivered'), 'not delivered'],
    [count(m => m.joinState === 'ready' && m.turn === 'needs-input'), 'waiting for you'],
  ].filter(([n]) => (n as number) > 0).map(([n, word]) => `${n} ${word}`);
  return `Group · ${parts.length ? parts.join(', ') : `${room.members.length} ${room.members.length === 1 ? 'agent' : 'agents'}`}`;
}

/** Where Close sends the conclusion: one message per distinct main session of the ready members, in member order. */
export function roomConclusionTargets<M extends { joinState: string; mainSessionId: string | null }>(members: readonly M[]): M[] {
  const seen = new Set<string>();
  return members.filter(m => m.joinState === 'ready' && m.mainSessionId !== null && !seen.has(m.mainSessionId) && (seen.add(m.mainSessionId), true));
}

/**
 * The goal and decisions editor keeps the revision it was opened (or explicitly reloaded) from. A poll never moves it:
 * a concurrent save then makes the next Save fail with ROOM_DECISIONS_STALE instead of silently replacing it (Sol, PR 197).
 */
export interface DecisionsEditor { goal: string; text: string; base: { goal: string; decisions: string[]; revision: number } }
export function openDecisionsEditor(room: { goal: string | null; decisions: readonly string[]; decisionsRevision: number }): DecisionsEditor {
  return { goal: room.goal ?? '', text: formatDecisions(room.decisions), base: { goal: room.goal ?? '', decisions: [...room.decisions], revision: room.decisionsRevision } };
}
/** What Save sends: the goal if it changed, the decisions with the editor's own revision if they changed. */
export function decisionsEditorChanges(editor: DecisionsEditor): { goal?: string | null; decisions?: { decisions: string[]; revision: number } } {
  const out: { goal?: string | null; decisions?: { decisions: string[]; revision: number } } = {};
  if (editor.goal.trim() !== editor.base.goal.trim()) out.goal = editor.goal.trim() || null;
  const decisions = parseDecisions(editor.text);
  if (JSON.stringify(decisions) !== JSON.stringify(editor.base.decisions)) out.decisions = { decisions, revision: editor.base.revision };
  return out;
}
/** Someone saved since the editor's revision: the pane says so and offers a reload. */
export const decisionsChangedElsewhere = (editor: DecisionsEditor, room: { decisionsRevision: number }) => room.decisionsRevision !== editor.base.revision;

/** The Groups block of the Agents list: open groups first, then the most recent closed ones (the shown one always stays). */
export const ROOM_CLOSED_SHOWN = 5;
export function roomListRows<R extends { id: string; status: 'open' | 'closing' | 'closed'; closedAt: string | null }>(rooms: readonly R[], currentId: string | null, allClosed: boolean) {
  const open = rooms.filter(r => r.status !== 'closed');
  const closed = rooms.filter(r => r.status === 'closed').sort((a, b) => (Date.parse(b.closedAt ?? '') || 0) - (Date.parse(a.closedAt ?? '') || 0));
  const shown = allClosed ? closed : closed.filter((r, i) => i < ROOM_CLOSED_SHOWN || r.id === currentId);
  return { open, closed: shown, hiddenClosed: closed.length - shown.length, totalClosed: closed.length };
}

/* ───────────── Group controls (#220): speaking order, mute, needs you ───────────── */

/** `ids` with `id` moved to index `to` (clamped). The same array when nothing moves. */
export function reorderIds(ids: readonly string[], id: string, to: number): string[] {
  const from = ids.indexOf(id);
  if (from < 0) return [...ids];
  const rest = ids.filter(value => value !== id), at = Math.max(0, Math.min(rest.length, to));
  return [...rest.slice(0, at), id, ...rest.slice(at)];
}
export const moveIdBy = (ids: readonly string[], id: string, delta: number) => reorderIds(ids, id, ids.indexOf(id) + delta);

export type OrderTone = 'answered' | 'live' | 'you' | 'muted' | 'idle' | 'failed';
/** One state per member in the Speaking order list: what it does now, in plain words. */
export function orderRowState(member: {
  sessionId: string; joinState: 'preparing' | 'ready' | 'failed'; turn: 'idle' | 'thinking' | 'needs-input' | 'failed' | 'not-delivered'; muted: boolean; lastReplyAt: string | null;
  turnError?: string | null;
}, room: { needsYou: { sessionId: string } | null; speakingSessionId: string | null }, fr: boolean): { tone: OrderTone; label: string; at: string | null; detail?: string | null } {
  if (member.joinState === 'preparing') return { tone: 'idle', label: fr ? 'Arrive' : 'Joining', at: null };
  if (member.joinState === 'failed') return { tone: 'failed', label: fr ? 'N’a pas pu rejoindre' : 'Could not join', at: null };
  if (room.needsYou?.sessionId === member.sessionId || member.turn === 'needs-input') return { tone: 'you', label: fr ? 'Vous attend' : 'Needs you', at: null };
  if (member.muted) return { tone: 'muted', label: fr ? 'Muet · passé' : 'Muted · skipped', at: null };
  if (member.turn === 'thinking') return { tone: 'live', label: fr ? 'Répond' : 'Replying', at: null };
  if (member.turn === 'failed') return { tone: 'failed', label: fr ? 'Échec' : 'Failed', at: null };
  if (member.turn === 'not-delivered') return { tone: 'failed', label: fr ? 'Non remis' : 'Not delivered', at: null, detail: notDeliveredReason(member.turnError ?? null, fr) };
  if (room.speakingSessionId === member.sessionId) return { tone: 'idle', label: fr ? 'À son tour' : 'Has the turn', at: null };
  if (member.lastReplyAt) return { tone: 'answered', label: fr ? 'A répondu' : 'Answered', at: member.lastReplyAt };
  return { tone: 'idle', label: fr ? 'Attend' : 'Waiting', at: null };
}
/** How many agents wait for you: a hand-raise, plus members waiting for an approval in their own chat. */
export function needsYouCount(room: { needsYou: { sessionId: string } | null; members: readonly { sessionId: string; joinState: string; turn: string }[] }): number {
  const ids = new Set(room.members.filter(m => m.joinState === 'ready' && m.turn === 'needs-input').map(m => m.sessionId));
  if (room.needsYou) ids.add(room.needsYou.sessionId);
  return ids.size;
}
/** Consecutive chat messages of one author fold their name (5 minutes at most between them). */
export function continuesRun(previous: { kind: string; from: { kind: string; sessionId?: string }; createdAt: string; needsYou?: boolean } | undefined,
  message: { kind: string; from: { kind: string; sessionId?: string }; createdAt: string; needsYou?: boolean }): boolean {
  if (!previous || previous.kind !== 'chat' || message.kind !== 'chat' || previous.needsYou || message.needsYou) return false;
  if (previous.from.kind !== message.from.kind || previous.from.sessionId !== message.from.sessionId) return false;
  return Date.parse(message.createdAt) - Date.parse(previous.createdAt) < 5 * 60_000;
}
