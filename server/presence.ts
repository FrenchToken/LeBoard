import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { DatabaseSync } from 'node:sqlite';
import { readdir } from 'node:fs/promises';
import { basename, join } from 'node:path';
import type { AgentSession, WorkspaceSnapshot } from '../shared/contracts';
import { runJson } from './commands';
import { readNativeProcesses, type NativeProcess } from './native-ownership';

const exec = promisify(execFile);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export interface PresenceRecord { id: string; provider: 'claude' | 'codex'; cwd: string | null; title: string; path: string | null; branch: string | null; kind: 'interactive' | 'background'; signal: string | null; nativeAttachId?:string|null; presence: NonNullable<AgentSession['presence']> }
export interface PresenceRead { records: PresenceRecord[]; sources: NonNullable<WorkspaceSnapshot['presenceSources']> }
export interface ProcessSession { id: string; pid: number; cwd: string | null; path: string | null; desktop: boolean }

/** ps is invoked in UTC, independently of the Board process timezone. PID plus start time identifies a writer generation. */
export function codexProcessIdentities(output:string):Map<number,{command:string;startedAt:string|null}>{
  const rows=new Map<number,{command:string;startedAt:string|null}>();
  for(const line of output.split('\n')){
    const m=line.trim().match(/^(\d+)\s+(\w{3}\s+\w{3}\s+\d{1,2}\s+\d{2}:\d{2}:\d{2}\s+\d{4})\s+(.+)$/);
    if(!m||basename(m[3])!=='codex')continue;
    const started=Date.parse(m[2]+' UTC');rows.set(Number(m[1]),{command:m[3],startedAt:Number.isFinite(started)?new Date(started).toISOString():null});
  }
  return rows;
}

/** Only descriptors held by a currently observed Codex process establish presence. */
export function codexDescriptors(text: string, home: string, processIds: Set<number>): ProcessSession[] {
  const result = new Map<string, ProcessSession>();
  let pid = 0, field = '', cwd: string | null = null;
  const pending: { id: string; path: string | null }[] = [];
  const flush = () => {
    if (processIds.has(pid)) for (const row of pending) {
      const key=`${row.id}:${pid}`,prior = result.get(key);
      result.set(key, { ...row, path: row.path ?? prior?.path ?? null, pid, cwd, desktop: false });
    }
    pending.length = 0;
  };
  for (const line of text.split('\n')) {
    if (line.startsWith('p')) { flush(); pid = Number(line.slice(1)); cwd = null; }
    else if (line.startsWith('f')) field = line.slice(1);
    else if (line.startsWith('n')) {
      const path = line.slice(1);
      if (field === 'cwd') cwd = path;
      const prefix = join(home, '.codex/thread-writer-locks') + '/';
      if (path.startsWith(prefix) && path.endsWith('.lock')) {
        const id = path.slice(prefix.length, -5);
        if (UUID.test(id)) pending.push({ id, path: null });
      }
    }
  }
  flush(); return [...result.values()];
}

export function claudePresence(rows: unknown, at: string): PresenceRecord[] {
  if (!Array.isArray(rows)) throw Error('Liste de présence Claude invalide.');
  return rows.flatMap(row => {
    if (!UUID.test(row?.sessionId) || !['interactive', 'background'].includes(row.kind)) return [];
    return [{ id: row.sessionId, provider: 'claude', cwd: typeof row.cwd === 'string' ? row.cwd : null,
      title: typeof row.name === 'string' && row.name ? row.name : `Claude Code · ${typeof row.cwd === 'string' ? basename(row.cwd) : row.sessionId.slice(0, 8)}`,
      path: null, branch: null, kind: row.kind, signal: typeof row.status === 'string' ? row.status : typeof row.state === 'string' ? row.state : null,
      nativeAttachId:row.kind==='background'&&typeof row.id==='string'&&/^[0-9a-f]{8}$/i.test(row.id)?row.id:null,
      presence: { status: 'open', source: 'claude agents', observedAt: at, pid: Number.isSafeInteger(row.pid) ? row.pid : null,
        startedAt: typeof row.startedAt === 'number' && Number.isFinite(row.startedAt) ? new Date(row.startedAt).toISOString() : null,
        surface: row.kind === 'background' ? 'background' : 'terminal' },
    } satisfies PresenceRecord];
  });
}

/** A process establishes its host surface, not an alias between its conversation IDs. */
export function mergeClaudePresence(rows: unknown, processes: NativeProcess[], at: string): PresenceRecord[] {
  const records = claudePresence(rows, at);
  for (const process of processes) {
    // A desktop engine can switch conversations after startup. Its argv ID can
    // differ from the registry ID, or be absent when the native picker was used.
    for (const record of records.filter(r => r.presence.pid === process.pid)) {
      if (process.surface !== 'unknown') record.presence.surface = process.surface;
    }
    if (!process.sessionId || records.some(r => r.id === process.sessionId && r.presence.pid === process.pid)) continue;
    records.push({ id: process.sessionId, provider: 'claude', cwd: null, title: `Claude Code · ${process.sessionId.slice(0, 8)}`,
      path: null, branch: null, kind: 'interactive', signal: null,
      presence: { status: 'open', source: 'Claude native process identity', observedAt: at, pid: process.pid, startedAt: null,
        surface: process.surface === 'unknown' ? 'background' : process.surface } });
  }
  return records;
}

export class LocalPresence {
  private last = new Map<string, PresenceRecord>();
  constructor(private home: string) {}
  async codex(at=new Date().toISOString()): Promise<PresenceRecord[]> {
    const { stdout: processes } = await exec('ps', ['-axo', 'pid=,lstart=,comm='], { timeout: 5000,env:{...process.env,LC_ALL:'C',TZ:'UTC'} });
    const pids = codexProcessIdentities(processes);
    if (!pids.size) return [];
    const { stdout } = await exec('/usr/sbin/lsof', ['-nP', '-a', '-p', [...pids.keys()].join(','), '-Fpcfn'], { timeout: 7000, maxBuffer: 8 * 1024 * 1024 });
    const refs = codexDescriptors(stdout, this.home, new Set(pids.keys()));
    const files = (await readdir(join(this.home, '.codex'))).filter(n => /^state_\d+\.sqlite$/.test(n)).sort((a, b) => Number(b.match(/\d+/)![0]) - Number(a.match(/\d+/)![0]));
    let db: DatabaseSync | null = null;
    try {
      if (files[0]) db = new DatabaseSync(join(this.home, '.codex', files[0]), { readOnly: true });
      return refs.map(ref => {
        let meta: any;
        try { meta = db?.prepare('SELECT cwd,title,git_branch,source,rollout_path FROM threads WHERE id=?').get(ref.id); } catch { /* Older schema: retain the verified descriptor, without fabricating metadata. */ }
        const background = typeof meta?.source === 'string' && meta.source.includes('subagent');
        const desktop = (pids.get(ref.pid)?.command ?? '').includes('/Applications/');
        return { id: ref.id, provider: 'codex', cwd: meta?.cwd ?? ref.cwd, title: meta?.title || `Codex · ${ref.id.slice(0, 8)}`, path: typeof meta?.rollout_path === 'string' && meta.rollout_path.startsWith(join(this.home, '.codex/sessions') + '/') ? meta.rollout_path : null,
          branch: meta?.git_branch ?? null, kind: background ? 'background' : 'interactive', signal: null,
          presence: { status: 'open', source: 'Codex · descripteur natif ouvert', observedAt: at, pid: ref.pid, startedAt: pids.get(ref.pid)?.startedAt??null, surface: background ? 'background' : desktop ? 'desktop' : 'terminal' },
        } satisfies PresenceRecord;
      }).filter(r => {
        let meta:any;try{meta=db?.prepare('SELECT source FROM threads WHERE id=?').get(r.id);}catch{return true;}
        try{return JSON.parse(meta?.source)?.subagent?.other!=='guardian';}catch{return true;}
      });
    } finally { db?.close(); }
  }
  async read(): Promise<PresenceRead> {
    const at = new Date().toISOString();
    const results = await Promise.allSettled([Promise.all([runJson('claude', ['agents', '--json'], { timeout: 7000 }),readNativeProcesses()]).then(([rows,processes])=>{
      if(!processes.available)throw Error('Native process identity unavailable');
      return mergeClaudePresence(rows,processes.processes,at);
    }), this.codex(at)]);
    const records: PresenceRecord[] = [], sources: PresenceRead['sources'] = [];
    for (const [i, provider] of (['claude', 'codex'] as const).entries()) {
      const result = results[i];
      sources.push({ provider, available: result.status === 'fulfilled', checkedAt: at, error: result.status === 'fulfilled' ? null : `Présence ${provider === 'claude' ? 'Claude Code' : 'Codex'} indisponible. Dernier relevé conservé.` });
      const current = result.status === 'fulfilled' ? result.value : [];
      const ids = new Set(current.map(r => r.id));
      for (const prior of this.last.values()) if (prior.provider === provider && !ids.has(prior.id)) records.push({ ...prior, signal: null, presence: { ...prior.presence, status: 'unconfirmed' } });
      records.push(...current);
    }
    // Bound metadata retained after disappearance, but never cap the currently open sessions.
    const retained = [...records.filter(r => r.presence.status === 'open'), ...records.filter(r => r.presence.status !== 'open').sort((a,b) => b.presence.observedAt.localeCompare(a.presence.observedAt)).slice(0,80)];
    this.last = new Map(retained.map(r => [`${r.provider}:${r.id}`, r]));
    return { records: retained, sources };
  }
}
