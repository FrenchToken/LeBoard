import type { AgentPreferences, AgentPreferencesPatch, AgentSession, WorkspaceSnapshot } from '../../shared/contracts';

/*
 * Board display changes (name, pin, promotion), as a pure state machine the
 * workspace store drives and tests can drive directly.
 *
 * Each change you make is its own layer, shown at once and removed only by
 * its own request's outcome. Under the layers sits the newest confirmed
 * state: a server response replaces it only when its revision is higher, and a
 * snapshot only when it reports a revision at least as high. So:
 * - an older response arriving late never reverts a newer change;
 * - a refused change removes its own layer only, never a later one;
 * - independent fields (pin, then rename) never overwrite each other.
 * Requests for one chat are also sent one after another by the store, so the
 * server applies them in the order you made them.
 */

export const NO_PREFERENCES: AgentPreferences = { titleOverride: null, pinned: false, pinnedAt: null, promoted: false, updatedAt: null, revision: 0 };

export type PreferenceFields = Pick<AgentPreferences, 'titleOverride' | 'pinned' | 'pinnedAt' | 'promoted'>;

/** One local change, shown until its own request settles. `seq` orders changes as you made them. */
export interface PreferenceOp { seq: number; fields: Partial<PreferenceFields> }

export interface PreferenceEntry {
  /** The board ID first asked for, other IDs asked for since, and the canonical IDs the server returned. */
  keys: string[];
  /** Changes not yet settled, oldest first. */
  ops: PreferenceOp[];
  /** The highest-revision preferences any response confirmed. */
  confirmed: AgentPreferences | null;
}

export type PreferenceState = Readonly<Record<string, PreferenceEntry>>;
export const NO_PENDING: PreferenceState = {};

export type PreferenceEvent =
  /** A change made locally: `key` names its entry, `id` the chat ID the request is sent for. */
  | { type: 'change'; key: string; id: string; seq: number; fields: Partial<PreferenceFields> }
  | { type: 'confirm'; key: string; seq: number; canonicalId: string; preferences: AgentPreferences }
  /** Refused, failed or lost: the server's state is read again from the next snapshot. */
  | { type: 'refuse'; key: string; seq: number }
  | { type: 'snapshot'; sessions: AgentSession[] };

/** Verified identity only: the board ID, the native ID, or an alias the source reported. Never a title or folder. */
export function sameChat(session: AgentSession, keys: readonly string[]): boolean {
  return keys.includes(session.id) || (session.nativeId !== null && keys.includes(session.nativeId))
    || (session.identity?.aliases ?? []).some(alias => keys.includes(alias));
}

/** The fields a change shows at once. Pinning an already pinned chat keeps its pin time. */
export function changeFields(current: AgentPreferences, change: AgentPreferencesPatch, now: string): Partial<PreferenceFields> {
  const fields: Partial<PreferenceFields> = {};
  if (change.titleOverride !== undefined) fields.titleOverride = change.titleOverride;
  if (change.promoted !== undefined) fields.promoted = change.promoted;
  if (change.pinned !== undefined) {
    fields.pinned = change.pinned;
    fields.pinnedAt = change.pinned ? (current.pinned ? current.pinnedAt : now) : null;
  }
  return fields;
}

const unique = (values: string[]) => [...new Set(values.filter(Boolean))];

export function reducePreferences(state: PreferenceState, event: PreferenceEvent): PreferenceState {
  switch (event.type) {
    case 'change': {
      const entry = state[event.key] ?? { keys: [], ops: [], confirmed: null };
      return {
        ...state,
        [event.key]: { ...entry, keys: unique([...entry.keys, event.key, event.id]), ops: [...entry.ops, { seq: event.seq, fields: event.fields }] },
      };
    }
    case 'confirm': {
      const entry = state[event.key];
      if (!entry) return state;
      const newer = !entry.confirmed || event.preferences.revision > entry.confirmed.revision;
      return {
        ...state,
        [event.key]: {
          keys: unique([...entry.keys, event.canonicalId]),
          ops: entry.ops.filter(op => op.seq !== event.seq),
          confirmed: newer ? event.preferences : entry.confirmed,
        },
      };
    }
    case 'refuse': {
      const entry = state[event.key];
      if (!entry) return state;
      const ops = entry.ops.filter(op => op.seq !== event.seq);
      if (!ops.length && !entry.confirmed) {
        const { [event.key]: _gone, ...rest } = state;
        return rest;
      }
      return { ...state, [event.key]: { ...entry, ops } };
    }
    case 'snapshot': {
      // An entry is released once nothing is pending and the source reports at least what was confirmed.
      let next: Record<string, PreferenceEntry> | null = null;
      for (const [key, entry] of Object.entries(state)) {
        if (entry.ops.length) continue;
        const session = event.sessions.find(item => sameChat(item, entry.keys));
        const reported = session?.preferences?.revision ?? 0;
        if (!entry.confirmed || (session && reported >= entry.confirmed.revision)) {
          next ??= { ...state };
          delete next[key];
        }
      }
      return next ?? state;
    }
  }
}

export function entryFor(state: PreferenceState, session: AgentSession): PreferenceEntry | undefined {
  return Object.values(state).find(entry => sameChat(session, entry.keys));
}

/** The entry a new change for `id` joins: an existing one for the same chat, else a new one named by the board ID. */
export function entryKey(state: PreferenceState, id: string, session: AgentSession | undefined): string {
  const found = Object.entries(state).find(([, entry]) => entry.keys.includes(id) || (session !== undefined && sameChat(session, entry.keys)));
  return found?.[0] ?? session?.id ?? id;
}

/** What a chat shows: the newer of the reported and the confirmed state, then every pending change in the order made. */
export function effectivePreferences(session: AgentSession, entry: PreferenceEntry | undefined): AgentPreferences {
  const reported: AgentPreferences = { ...NO_PREFERENCES, ...session.preferences };
  if (!entry) return reported;
  const base = entry.confirmed && entry.confirmed.revision > reported.revision ? { ...reported, ...entry.confirmed } : reported;
  return entry.ops.reduce<AgentPreferences>((current, op) => ({ ...current, ...op.fields }), base);
}

/** The snapshot as shown: chats without local state keep their identity, so memoised views do not recompute. */
export function overlayPreferences(state: PreferenceState, snapshot: WorkspaceSnapshot): WorkspaceSnapshot {
  if (!Object.keys(state).length) return snapshot;
  let changed = false;
  const sessions = snapshot.sessions.map(session => {
    const entry = entryFor(state, session);
    if (!entry) return session;
    changed = true;
    return { ...session, preferences: effectivePreferences(session, entry) };
  });
  return changed ? { ...snapshot, sessions } : snapshot;
}
