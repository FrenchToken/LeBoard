import { useSyncExternalStore } from 'react';
import type { TeamNode } from '../../../shared/agents-team';
import type { RoomJoin } from '../../../shared/rooms';
import { api, ApiFailure } from '../../api';
import { isObserver } from '../../lib/uiTelemetry';

/**
 * Drag a character onto a docked chat (#220). On a group chat (a Room) the agent joins it, through the same
 * route Rooms uses to add a member. On a one-agent chat the Board offers "Start a group with X and Y".
 */
export type ChatTarget = { kind: 'room'; id: string } | { kind: 'agent'; id: string };
export const targetKey = (target: ChatTarget) => `${target.kind}:${target.id}`;

/** The docked chat under a screen point, if any. */
export function chatTargetAt(x: number, y: number): ChatTarget | null {
  for (const element of document.elementsFromPoint(x, y)) {
    const panel = element.closest<HTMLElement>('.chat-panel');
    if (!panel) continue;
    if (panel.dataset.room) return { kind: 'room', id: panel.dataset.room };
    if (panel.dataset.chat) return { kind: 'agent', id: panel.dataset.chat };
  }
  return null;
}
export const hasDockedChat = () => typeof document !== 'undefined' && Boolean(document.querySelector('.chat-panel'));

/**
 * Every member joins as the real agent by default (owner, 15 Nov 2026), busy or not. A copy (fork) is a choice
 * made per member. A busy real agent reads the group after its current turn.
 */
export function defaultJoin(_node?: Pick<TeamNode, 'mainId' | 'presence'>): RoomJoin { return 'direct'; }

/** A main agent that is working, waiting or open elsewhere: its row says it reads the group after its current turn. */
export function busyNow(node: Pick<TeamNode, 'mainId' | 'presence'>): boolean {
  return Boolean(node.mainId) && ['working', 'waiting', 'elsewhere'].includes(node.presence.state);
}

export interface DropState {
  /** The chat under the dragged character: it shows a drop highlight. */
  hover: string | null;
  /** A one-agent chat received another agent: offer a group with both. */
  offer: { chatId: string; members: string[] } | null;
  /** A short result line on the chat that received the drop. */
  note: { key: string; text: string; error: boolean; action?: { label: string; run: () => void } } | null;
}
let state: DropState = { hover: null, offer: null, note: null };
const listeners = new Set<() => void>();
const set = (next: Partial<DropState>) => { state = { ...state, ...next }; for (const listener of listeners) listener(); };
let noteTimer: ReturnType<typeof setTimeout> | null = null;

export const chatDrop = {
  hover(target: ChatTarget | null) { const key = target ? targetKey(target) : null; if (key !== state.hover) set({ hover: key }); },
  offer(chatId: string, members: string[]) { set({ offer: { chatId, members } }); },
  clearOffer() { set({ offer: null }); },
  note(key: string, text: string, error = false, action?: { label: string; run: () => void }) {
    if (noteTimer) clearTimeout(noteTimer);
    set({ note: { key, text, error, ...(action ? { action } : {}) } });
    // A line with an option stays longer, so there is time to choose it.
    noteTimer = setTimeout(() => set({ note: null }), action ? 10_000 : 5000);
  },
  clearNote() { if (noteTimer) clearTimeout(noteTimer); noteTimer = null; set({ note: null }); },
  get: () => state,
  subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
};
export const useChatDrop = () => useSyncExternalStore(chatDrop.subscribe, chatDrop.get, chatDrop.get);

/** Drop `node` on `target`. The group chat then polls its thread and shows the "joined" line. */
export async function dropOnChat(node: TeamNode, target: ChatTarget, name: string, fr: boolean) {
  chatDrop.hover(null);
  const key = targetKey(target);
  if (target.kind === 'agent') {
    if (target.id !== node.sessionId) chatDrop.offer(target.id, [target.id, node.sessionId]);
    return;
  }
  const join = defaultJoin(node);
  try {
    const before = Date.now(), room = await api.addRoomMember(target.id, node.sessionId, join);
    const already = !room.members.some(m => (m.mainSessionId ?? m.sessionId) === node.sessionId && Date.parse(m.joinedAt) >= before - 60_000);
    if (already) { chatDrop.note(key, fr ? `${name} est déjà dans ce groupe.` : `${name} is already in this group.`); return; }
    const busy = busyNow(node) ? (fr ? ' Occupé : il lira le groupe après son tour en cours.' : ' Busy now: it reads the group after its current turn.') : '';
    chatDrop.note(key, (fr ? `${name} rejoint le groupe.` : `${name} joins the group.`) + busy, false,
      isObserver() ? undefined : { label: fr ? 'En faire une copie' : 'Make it a copy', run: () => void makeCopy(node, target.id, key, name, fr) });
  } catch (failure) {
    // #279: the Board cannot reach or hear this session as the real agent. Say why, and offer the copy in one click.
    if (failure instanceof ApiFailure && failure.code === 'ROOM_MEMBER_UNREACHABLE' && join === 'direct') {
      chatDrop.note(key, fr ? `${name} ne peut pas rejoindre comme agent réel : le Board ne peut pas lui envoyer les messages du groupe.` : failure.message, true,
        isObserver() ? undefined : { label: fr ? 'Rejoindre comme copie' : 'Join as a copy', run: () => void makeCopy(node, target.id, key, name, fr) });
      return;
    }
    chatDrop.note(key, fr ? `${name} n’a pas pu rejoindre. Réessayez.` : `${name} could not join. Try again.`, true);
  }
}

/** The option on the "joined" line: the real agent leaves the group and a copy of it joins instead. */
export async function makeCopy(node: Pick<TeamNode, 'sessionId'>, roomId: string, key: string, name: string, fr: boolean) {
  chatDrop.clearNote();
  try {
    const room = await api.room(roomId), real = room.members.find(m => m.joinMode === 'direct' && (m.mainSessionId ?? m.sessionId) === node.sessionId);
    if (real) await api.removeRoomMember(roomId, real.sessionId);
    await api.addRoomMember(roomId, node.sessionId, 'fork');
    chatDrop.note(key, fr ? `${name} rejoint comme copie.` : `${name} joins as a copy.`);
  } catch {
    chatDrop.note(key, fr ? `La copie de ${name} n’a pas pu rejoindre. Réessayez.` : `The copy of ${name} could not join. Try again.`, true);
  }
}
