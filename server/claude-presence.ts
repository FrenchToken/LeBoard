import { readdir, readFile } from 'node:fs/promises';
import { watch, type FSWatcher } from 'node:fs';
import { join } from 'node:path';
import type { WorkRuntimeObservation } from '../shared/work';

/*
 * The truth about a Claude conversation. Claude Code writes one presence file per running process, and updates its
 * state as it changes: busy, idle, or waiting for a permission or an answer. So the Board needs no agent to declare
 * anything and no transcript to guess from: a process that is gone has no file, or a dead pid.
 */
export interface ClaudePresence { sessionId: string; pid: number; status: string; waitingFor: string | null; since: string | null; surface: string | null;
  /** The session's cross-session inbox (`messagingSocketPath`), when Claude Code bound one. */
  socket?: string | null }

const rank = (p: ClaudePresence) => (p.status === 'busy' || p.status === 'shell' ? 2 : p.status === 'waiting' ? 1 : 0);
let lastDesktopBusy = new Set<string>();
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code !== 'ESRCH'; } };

export async function readClaudePresence(home: string, isAlive = alive): Promise<Map<string, ClaudePresence> | null> {
  const root = join(home, '.claude', 'sessions');
  let names: string[];
  try { names = await readdir(root); } catch { return null; }
  const found = new Map<string, ClaudePresence>(), desktopBusy = new Set<string>();
  await Promise.all(names.filter(name => /^\d+\.json$/.test(name)).map(async name => {
    try {
      const file = JSON.parse(await readFile(join(root, name), 'utf8'));
      if (typeof file.sessionId !== 'string' || typeof file.pid !== 'number' || !isAlive(file.pid)) return;
      const at = typeof file.statusUpdatedAt === 'number' ? new Date(file.statusUpdatedAt).toISOString() : null;
      const seen: ClaudePresence = { sessionId: file.sessionId, pid: file.pid, status: String(file.status ?? 'unknown'), waitingFor: typeof file.waitingFor === 'string' ? file.waitingFor : null, since: at, surface: typeof file.entrypoint === 'string' ? file.entrypoint : null,
        socket: typeof file.messagingSocketPath === 'string' ? file.messagingSocketPath : null };
      // Two processes can name one thread for a moment (a Board turn and a Desktop window). The most active one says its state.
      const key = `claude:${file.sessionId}`, held = found.get(key);
      if (!held || rank(seen) > rank(held)) found.set(key, seen);
      if (seen.surface === 'claude-desktop' && seen.status === 'busy') desktopBusy.add(file.sessionId);
    } catch { /* A file in the middle of a write is read again at the next change. */ }
  }));
  lastDesktopBusy = desktopBusy;
  return found;
}

/** Whether Desktop is running a turn on this thread, as of a fresh read: he typed there, and he wins over a Board turn. */
export async function desktopTurnRunning(home: string, nativeId: string): Promise<boolean> {
  await readClaudePresence(home);
  return lastDesktopBusy.has(nativeId);
}

/** One observation per plain Claude conversation. No process means not running: that is a fact, not an unknown. */
export function presenceObservations(presence: Map<string, ClaudePresence> | null, sessionIds: string[], at: Date, maxAgeMs: number): WorkRuntimeObservation[] {
  if (!presence) return [];
  const observedAt = at.toISOString(), expiresAt = new Date(at.getTime() + maxAgeMs).toISOString();
  return sessionIds.filter(id => /^claude:[a-f0-9-]{36}$/i.test(id)).map(id => {
    const seen = presence.get(id);
    const evidence = { source: 'Claude Code presence', ref: seen ? `pid ${seen.pid}` : 'no process', observedAt };
    if (!seen) return { sessionId: id, state: 'idle' as const, since: null, evidence, expiresAt, reason: 'not-running' };
    const working = seen.status === 'busy' || seen.status === 'shell';
    return { sessionId: id, state: working ? 'working' as const : 'idle' as const, since: seen.since, evidence, expiresAt, reason: seen.status === 'waiting' ? seen.waitingFor ?? 'input needed' : null, ...(seen.status === 'waiting' ? { waitingForOwner: true } : {}) };
  });
}

/** Calls back only when some conversation's state really changed; the files' timestamps change far more often. */
export function watchClaudePresence(home: string, changed: () => void, read = () => readClaudePresence(home)): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null, last = '', watcher: FSWatcher | null = null;
  const check = async () => {
    const now = await read();
    const key = now ? [...now.values()].map(p => `${p.sessionId}:${p.status}`).sort().join('|') : '';
    if (key !== last) { last = key; changed(); }
  };
  try { watcher = watch(join(home, '.claude', 'sessions'), () => { if (timer) clearTimeout(timer); timer = setTimeout(() => void check(), 200); }); watcher.on('error', () => undefined); } catch { /* No such folder: the regular reads still work. */ }
  void check();
  return () => { if (timer) clearTimeout(timer); watcher?.close(); };
}
