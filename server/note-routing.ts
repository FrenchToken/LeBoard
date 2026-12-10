import { isProjectManager, projectForRepository } from '../shared/project-settings';
import { boardSettings } from '../shared/board-settings';
import { normalTicketRef, type Space } from '../shared/catalogue';
import type { NoteOwner, NoteDelivery } from '../shared/page-notes';
import type { AgentSession } from '../shared/contracts';

 

/** What routing needs to know of a page or a document. */
export interface NoteTarget {
  /** The maker's Board id (`claude:<uuid>`), or null when nobody is recorded. */
  creator: string | null;
  /** Built-in stores can name their keeper without a configured project. */
  fallbackOwner?: 'learning' | 'board';
  project: string | null;
  space: Space | null;
  /** Its primary ticket (`atlas_app#946`), when it names one. */
  ticketRef: string | null;
}

/** The owner of a page's project. Null: nobody owns it, or it is private. */
export function ownerOf(target: Pick<NoteTarget, 'project' | 'space' | 'ticketRef' | 'fallbackOwner'>): NoteOwner | null {
  const projects = boardSettings().projects ?? [];
  const project = target.project ? projects.find(item => item.id === target.project)
    : projectForRepository(target.ticketRef ? normalTicketRef(target.ticketRef).split('#')[0] : null)
      ?? projects.find(item => item.noteSpaces?.includes(target.space ?? ''));
  return target.space === 'private' || project?.private ? null : project?.noteOwner ?? target.fallbackOwner ?? null;
}

export interface RoutingDeps {
  /** The session behind a Board id, or null when this machine has no such conversation. */
  session: (id: string) => Promise<AgentSession | null>;
  /** The owner's session (Board id), or null when none is found by its name. */
  owner: (owner: NoteOwner) => Promise<string | null>;
}

export type NoteRoute =
  | { to: string; via: NonNullable<NoteDelivery['via']>; owner: NoteOwner | null }
  | { to: null; code: string; owner: NoteOwner | null };

/** A session that can take a message: a conversation of its own, not a task inside another. */
const addressable = (session: AgentSession | null): session is AgentSession => Boolean(session && session.spawnedBy?.address !== 'task-only');

/** The current session of a creator's Desktop conversation, when it went on under a newer one this machine has. */
async function current(session: AgentSession, deps: RoutingDeps): Promise<string | null> {
  const conversation = session.desktopConversation;
  if (!conversation || conversation.currentSessionId === session.id) return null;
  const next = await deps.session(conversation.currentSessionId).catch(() => null);
  return addressable(next) ? next.id : null;
}

/**
 * The first route. A creator this machine does not list is still tried: the send itself says whether its conversation
 * exists, and the caller then falls back to the owner (BoardService.sendNoteMessage). A task inside another session is
 * never addressable: its owner answers at once.
 */
export async function routeNote(target: NoteTarget, deps: RoutingDeps): Promise<NoteRoute> {
  const owner = ownerOf(target);
  let creatorGone = false;
  if (target.creator) {
    const session = await deps.session(target.creator).catch(() => null);
    if (!session) return { to: target.creator, via: 'creator', owner };
    if (addressable(session)) {
      const continued = await current(session, deps);
      return continued ? { to: continued, via: 'continued', owner } : { to: session.id, via: 'creator', owner };
    }
    creatorGone = true;
  }
  if (owner) {
    const to = await deps.owner(owner).catch(() => null);
    if (to) return { to, via: 'owner', owner };
    return { to: null, code: 'NOTE_OWNER_NOT_FOUND', owner };
  }
  return { to: null, code: creatorGone ? 'PAGE_CREATOR_GONE' : 'PAGE_CREATOR_UNKNOWN', owner: null };
}

/** Find the configured owner's current, most recently active conversation. */
export function projectManagerAmong(sessions: AgentSession[], owner: string): string | null {
  const named = sessions.filter(session => addressable(session) && !session.archived
    && isProjectManager(session.registration?.name ?? session.nativeName ?? session.title ?? '', owner)
    && (!session.desktopConversation || session.desktopConversation.currentSessionId === session.id));
  const time = (session: AgentSession) => Date.parse(session.lastActivityAt ?? '');
  // An unknown activity time sorts last.
  named.sort((a, b) => (Number.isFinite(time(b)) ? time(b) : -Infinity) - (Number.isFinite(time(a)) ? time(a) : -Infinity) || (a.id < b.id ? -1 : 1));
  return named[0]?.id ?? null;
}
