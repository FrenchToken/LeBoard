import { basename, isAbsolute, sep } from 'node:path';
import { realpathSync } from 'node:fs';
import type { Caller } from './attention';
import { desktopCatalog } from './desktop-catalog';
import { desktopConversations, type DesktopSession } from './native-apps';
import type { InputRequest } from '../shared/attention';
import type { PersonalRole } from '../shared/personal-agents';
import { cardCreatingCalls, type LocalReference } from './native-sessions';
import { compactedCardCalls } from './compaction-chain';

type CardCaller = Pick<Caller, 'sessionId' | 'priorSessionIds' | 'cardProofs' | 'role' | 'releasedSessionIds'>;
interface Continuations {
  cards: () => InputRequest[];
  transcript: (id: string) => Promise<LocalReference | null>;
  indexed: () => Promise<LocalReference[]>;
}
/** #464: the Board's native role bindings and configured personal-agent directories. */
export interface RoleBinding {
  /** Every native session a role ever had: the current one, retired ones and Board lanes. */
  sessions: () => { nativeId: string; role: PersonalRole }[];
  /** The role this native session holds now, or null. */
  holderOf: (nativeId: string) => PersonalRole | null;
  historicalRoleOf?: (nativeId: string) => PersonalRole | null;
  directories?: readonly { role: PersonalRole; directory: string }[];
}

function realDirectory(path: string): string | null {
  if (!isAbsolute(path)) return null;
  try { return realpathSync(path); } catch { return null; }
}

export function roleInDirectory(cwd: string, directories: NonNullable<RoleBinding['directories']>): PersonalRole | null {
  const path = realDirectory(cwd);
  if (!path) return null;
  const matches = directories.filter(({ directory }) => {
    const root = realDirectory(directory);
    return root && (path === root || path.startsWith(root.endsWith(sep) ? root : root + sep));
  });
  return matches.length === 1 ? matches[0].role : null;
}

/**
 * Aliases come from fresh provider records or bounded native proof, never tool arguments or stored capabilities.
 * #464: a role-owned card follows that role across proved main conversations.
 */
export function ownsCard(caller: CardCaller, askerId: string, questionId?: string, ownerRole?: PersonalRole): boolean {
  if (caller.releasedSessionIds?.includes(askerId)) return false;
  return caller.sessionId === askerId || caller.priorSessionIds?.includes(askerId) === true
    || questionId !== undefined && caller.cardProofs?.some(proof => proof.questionId === questionId && proof.askerId === askerId) === true
    || roleTakeover(caller, askerId, ownerRole) !== null;
}
/** #464: the caller owns this card only because it holds the role that asked it. The move is then logged on the card. */
export function roleTakeover(caller: CardCaller, askerId: string, ownerRole?: PersonalRole): PersonalRole | null {
  return caller.role && askerId !== caller.sessionId && (ownerRole ? ownerRole === caller.role.name : caller.role.sessionIds.includes(askerId)) && !caller.releasedSessionIds?.includes(askerId) ? caller.role.name : null;
}

/** Card identity follows native conversation evidence. Only a proved main conversation can gain a directory role. */
export class CardOwners {
  private recent: { at: number; rows: Promise<DesktopSession[] | null> } | null = null;
  constructor(private read: () => Promise<DesktopSession[]>, private roleAlive: (nativeId: string) => boolean = () => false,
    private continuations?: Continuations, private roles?: RoleBinding) {}

  /** #464: what the role binding grants or takes from a main thread. A role session that no longer holds its role keeps none of its cards. */
  roleGrant(nativeId: string, resolved?: PersonalRole | null): Pick<Caller, 'role' | 'releasedSessionIds'> {
    if (!this.roles) return {};
    let sessions: { nativeId: string; role: PersonalRole }[], holds: PersonalRole | null;
    try { sessions = this.roles.sessions(); holds = resolved === undefined ? this.roles.holderOf(nativeId) : resolved; } catch { return {}; }
    const id = (row: { nativeId: string }) => `claude:${row.nativeId}`;
    const own = holds ? [...new Set(sessions.filter(row => row.role === holds).map(id).concat(`claude:${nativeId}`))] : [];
    const released = [...new Set(sessions.filter(row => row.role !== holds).map(id))];
    return { ...(holds ? { role: { name: holds, sessionIds: own } } : {}), ...(released.length ? { releasedSessionIds: released } : {}) };
  }

  private rows(cached = false): Promise<DesktopSession[] | null> {
    if (!cached || !this.recent || Date.now() - this.recent.at >= 1000) {
      this.recent = { at: Date.now(), rows: this.read().then(desktopConversations).catch(() => null) };
    }
    return this.recent.rows;
  }
  private live(rows: DesktopSession[]) { return rows.filter(r => r.provider === 'claude' && r.local && !r.archived); }

  private permitsTranscript(live: DesktopSession[], catalog: ReturnType<typeof desktopCatalog>, current: string, old: string) {
    const entry = catalog.get(current);
    if (entry && (entry.conversation.currentSessionId !== current || entry.row.parentRelation)) return false;
    const native = old.slice(7);
    // Ambiguous claims, a registered fork, or a different live conversation override copied history.
    if (live.some(row => row.id === current && row.parentRelation)) return false;
    const claims = live.filter(row => row.nativeId === native || row.priorNativeIds?.includes(native));
    return claims.every(row => entry && row.desktopId === entry.row.desktopId && catalog.get(old) === entry);
  }

  private async transcriptProofs(sessionId: string, rows: DesktopSession[], ref?: LocalReference, cards = this.continuations?.cards() ?? []): Promise<NonNullable<Caller['cardProofs']>> {
    if (!this.continuations) return [];
    // Archived forks retain their provenance even when their parent record no longer exists.
    if (rows.some(row => row.provider === 'claude' && row.local && row.id === sessionId && row.parentRelation)) return [];
    const live = this.live(rows), catalog = desktopCatalog(live);
    const eligible = cards.filter(card => card.origin === 'board-tool' && /^claude:[^:]+$/.test(card.asker.sessionId)
      && card.asker.sessionId !== sessionId && this.permitsTranscript(live, catalog, sessionId, card.asker.sessionId));
    if (!eligible.length) return [];
    const source = ref ?? await this.continuations.transcript(sessionId);
    if (!source || source.session.provider !== 'claude' || source.session.id !== sessionId || source.session.spawnedBy
      || source.session.nativeActions?.forkedFrom || source.session.desktopConversation?.parent) return [];
    const calls = await cardCreatingCalls(source.path).catch(() => new Set<string>());
    // A compacted continuation carries no copy of the creating call; its first row names the boundary it continues from.
    const missing = new Set(eligible.map(card => card.evidence.ref).filter(ref => !calls.has(ref)));
    const compacted = missing.size ? await compactedCardCalls(source.path, missing, path => this.chainLink(path, rows)).catch(() => new Set<string>()) : new Set<string>();
    return eligible.filter(card => calls.has(card.evidence.ref) || compacted.has(card.evidence.ref)).map(card => ({questionId:card.id,askerId:card.asker.sessionId}));
  }

  /**
   * An earlier file of a compaction chain passes the same fork vetoes as the caller: no registered Desktop fork
   * (archived or not), no Board fork or spawned agent, no Desktop parent. A file the Board cannot resolve is refused.
   */
  private async chainLink(path: string, rows: DesktopSession[]): Promise<boolean> {
    const native = basename(path, '.jsonl');
    if (!/^[0-9a-f-]{36}$/i.test(native)) return false;
    const id = `claude:${native}`;
    if (rows.some(row => row.provider === 'claude' && (row.id === id || row.nativeId === native || row.priorNativeIds?.includes(native)) && row.parentRelation)) return false;
    const ref = await this.continuations?.transcript(id);
    if (!ref || ref.path !== path || ref.session.provider !== 'claude' || ref.session.spawnedBy
      || ref.session.nativeActions?.forkedFrom || ref.session.desktopConversation?.parent) return false;
    return true;
  }

  async qualify(caller: Caller, cached = false): Promise<Caller> {
    const { priorSessionIds: _prior, cardProofs: _proofs, role: _role, releasedSessionIds: _released, ...exact } = caller;
    // A child has its own exact identity. Its parent thread's restarts and roles grant it no cards.
    const provider = /^(claude|codex|gemini):/.exec(caller.sessionId)?.[1];
    if (!provider || caller.sessionId !== `${provider}:${caller.parent}`) return exact;
    const proved = caller.attribution === 'confirmed-transcript' || !!caller.runId;
    const historical = proved ? this.roles?.historicalRoleOf?.(caller.parent) : null;
    const directoryRole = proved && !historical && caller.cwd && this.roles?.directories
      ? roleInDirectory(caller.cwd, this.roles.directories) : null;
    // A retired Claude binding does not regain edit access from its old directory.
    const role = provider === 'claude'
      ? this.roles?.holderOf(caller.parent) ?? directoryRole
      : historical ?? directoryRole;
    const proven = { ...exact, ...(proved ? this.roleGrant(caller.parent, role) : {}) };
    if (provider !== 'claude') return proven;
    const rows = await this.rows(cached);
    const entry = rows && desktopCatalog(this.live(rows)).get(caller.sessionId);
    if (!rows) return proven;
    const aliases = entry?.conversation.currentSessionId === caller.sessionId ? entry.conversation.previousSessionIds : [];
    const inherited = await this.transcriptProofs(caller.sessionId, rows);
    return { ...proven, ...(aliases.length?{priorSessionIds:aliases}:{}), ...(inherited.length?{cardProofs:inherited}:{}) };
  }

  async currentSessionId(askerId: string, previousTarget = askerId, questionId?: string): Promise<string | null> {
    const exact = previousTarget === askerId ? askerId : null;
    if (!/^claude:[^:]+$/.test(askerId)) return exact;
    const rows = await this.rows();
    // Exact terminal identities still work without Desktop metadata. No alias is granted on a failed read.
    if (!rows) return exact;
    const live = this.live(rows), entry = desktopCatalog(live).get(askerId);
    if (entry) return ownsCard({ sessionId: entry.conversation.currentSessionId, priorSessionIds: entry.conversation.previousSessionIds }, previousTarget)
      ? entry.conversation.currentSessionId : null;
    const nativeId = askerId.slice(7);
    if (live.some(r => r.nativeId === nativeId || r.priorNativeIds?.includes(nativeId))) return null;
    const cards = this.continuations?.cards().filter(card => card.asker.sessionId === askerId && card.id === questionId) ?? [];
    if (!cards.length) return exact;
    const candidates: string[] = [];
    for (const ref of await this.continuations?.indexed().catch(() => []) ?? []) {
      if (ref.session.id === askerId || !/^claude:[^:]+$/.test(ref.session.id)) continue;
      if ((await this.transcriptProofs(ref.session.id, rows, ref, cards)).length) candidates.push(ref.session.id);
    }
    const unique = [...new Set(candidates)];
    if (unique.length > 1) return null;
    if (!unique.length) return exact;
    if (previousTarget === askerId || previousTarget === unique[0]) return unique[0];
    return (await this.transcriptProofs(previousTarget, rows, undefined, cards)).length ? unique[0] : null;
  }

  async isGone(askerId: string): Promise<boolean> {
    const nativeId = /^claude:([^:]+)(?::agent:[^:]+)?$/.exec(askerId)?.[1];
    if (!nativeId || this.roleAlive(nativeId)) return false;
    const rows = await this.rows();
    if (!rows) return false;
    const claims = rows.filter(r => r.provider === 'claude' && r.local && (r.nativeId === nativeId || r.priorNativeIds?.includes(nativeId)));
    // No Desktop record can also mean a terminal session. Its absence alone never authorizes a manager close.
    return claims.length > 0 && claims.every(r => r.archived);
  }
}
