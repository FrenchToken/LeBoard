import { constants } from 'node:fs';
import { open, readdir, stat } from 'node:fs/promises';
import { join, isAbsolute } from 'node:path';
import type { NativePin, NativePinsSnapshot, NativeProvider } from '../shared/native-chat';

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const name = (v: unknown) => typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 180) : '';
export interface DesktopSession extends NativePin {
  pinned: boolean; archived: boolean; local: boolean; model: string | null; effort: string | null;
  permissionMode: string | null; modifiedAt: number;
  scope?:string; priorNativeIds?:string[]; parentDesktopId?:string|null; parentRelation?:'spawn'|'fork'|null;
  interactionAt?:string|null; activityAt?:string|null;
  titleDeclared?:boolean;
}
/** Account folders can contain migrated copies of one provider-owned conversation.
 * Collapse exact identities and follow only provider-declared native ancestry. */
export function desktopConversations(rows: DesktopSession[]): DesktopSession[] {
  const conversations = new Map<string | null, DesktopSession[]>();
  for (const row of rows) {
    const copies = conversations.get(row.desktopId) ?? [];
    copies.push(row); conversations.set(row.desktopId, copies);
  }
  const result: DesktopSession[] = [];
  for (const copies of conversations.values()) {
    const identities = new Map<string, DesktopSession>();
    for (const row of copies) {
      const prior = identities.get(row.nativeId);
      const newest = !prior || row.modifiedAt > prior.modifiedAt ? row : prior;
      identities.set(row.nativeId, { ...newest, priorNativeIds: [...new Set([...(prior?.priorNativeIds ?? []), ...(row.priorNativeIds ?? [])])] });
    }
    const ancestors = (row: DesktopSession) => {
      const seen = new Set<string>(), pending = [...row.priorNativeIds ?? []];
      while (pending.length) {
        const id = pending.pop()!;
        if (seen.has(id)) continue;
        seen.add(id); pending.push(...identities.get(id)?.priorNativeIds ?? []);
      }
      return seen;
    };
    const candidates = [...identities.values()].filter(row => {
      const prior = ancestors(row);
      return [...identities.keys()].every(id => id === row.nativeId || prior.has(id));
    });
    if (candidates.length === 1) {
      const row = candidates[0];
      result.push({ ...row, priorNativeIds: [...ancestors(row)].filter(id => id !== row.nativeId) });
    } else result.push(...identities.values()); // Conflicting native claims remain ambiguous.
  }
  return result;
}
/** Resolve a provider-recorded Desktop continuation without changing the source history's identity. */
export function desktopSessionForOpen(rows: DesktopSession[], nativeId: string): DesktopSession | null {
  const live=desktopConversations(rows).filter(row=>!row.archived);
  const exact=live.filter(row=>row.nativeId===nativeId);
  const matches=exact.length?exact:live.filter(row=>row.priorNativeIds?.includes(nativeId));
  const ids=new Set(matches.map(row=>row.desktopId));
  if(new Set(matches.map(row=>`${row.desktopId}:${row.nativeId}`)).size>1||[...ids].some(id=>new Set(live.filter(row=>row.desktopId===id).map(row=>row.nativeId)).size>1))throw Error('NATIVE_DESKTOP_ID_AMBIGUOUS');
  return matches.sort((a,b)=>b.modifiedAt-a.modifiedAt)[0]??null;
}
const timestamp=(v:unknown):string|null=>{const n=typeof v==='number'?v:typeof v==='string'?Date.parse(v):NaN;return Number.isFinite(n)&&n>0?new Date(n).toISOString():null;};
const latest=(...v:unknown[])=>v.map(timestamp).filter((t):t is string=>t!==null).sort().at(-1)??null;
export async function readMetadata(path: string, limit = 2 * 1024 * 1024): Promise<any> {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try { const info = await file.stat(); if (!info.isFile() || info.size > limit) throw Error('METADATA_SIZE'); return JSON.parse(await file.readFile('utf8')); }
  finally { await file.close(); }
}
/** Bounded metadata only. Nothing reads account cookies, tokens, prompts or transcript bodies. */
export class NativeApps {
  /** Rows by session file, kept while the file's size and modification time stay the same: most of 2,000 files never change. */
  private rowCache = new Map<string, { mtimeMs: number; size: number; row: DesktopSession | null }>();
  private recent: { at: number; rows: Promise<DesktopSession[]> } | null = null;
  private scanning: Promise<DesktopSession[]> | null = null;
  private ownershipComplete = false;
  constructor(readonly home: string, private readonly demo = false) {}
  async claude(): Promise<DesktopSession[]> {
    if (this.demo) return [];
    if (this.scanning) return this.scanning;
    const promise=this.readClaude().finally(()=>{if(this.scanning===promise)this.scanning=null;});
    this.scanning=promise;return promise;
  }
  /** A security decision needs every claim. A partial or bounded registry scan cannot prove unique ownership or absence. */
  async claudeForOwnership(): Promise<DesktopSession[]> {
    const rows = await this.claude();
    if (!this.ownershipComplete) throw Error('DESKTOP_REGISTRY_INCOMPLETE');
    return rows;
  }
  private async readClaude():Promise<DesktopSession[]> {
    this.ownershipComplete = false;
    let complete = true;
    const root = join(this.home, 'Library/Application Support/Claude/claude-code-sessions');
    const rows: DesktopSession[] = [], seen: typeof this.rowCache = new Map();
    // A terminal-only installation has no Desktop registry. Absence is an empty
    // registry; unreadable or malformed existing records still fail closed.
    const accounts = (await readdir(root, { withFileTypes: true }).catch(error => {
      if (error.code === 'ENOENT') return [];
      throw error;
    })).filter(e => e.isDirectory() && uuid.test(e.name));
    if (accounts.length > 20) complete = false;
    for (const account of accounts.slice(0, 20)) {
      const accountPath = join(root, account.name);
      const orgs = (await readdir(accountPath, { withFileTypes: true })).filter(e => e.isDirectory() && uuid.test(e.name));
      if (orgs.length > 20) complete = false;
      for (const org of orgs.slice(0, 20)) {
        const folder = join(accountPath, org.name);
        const entries=(await readdir(folder, { withFileTypes: true })).filter(e => /^local_[a-f0-9-]{36}\.json$/i.test(e.name));
        if (entries.length > 2000 || entries.some(e => !e.isFile())) complete = false;
        const files=entries.filter(e => e.isFile()).slice(0,2000);
        // Bound the parallel reads. Serial stat/open/read/close for 2,000 files held even tiny chat reads for seconds.
        for(let at=0;at<files.length;at+=16){
          const batch=await Promise.all(files.slice(at,at+16).map(async file=>{
            const path=join(folder,file.name);
            try{
              const info=await stat(path),cached=this.rowCache.get(path);
              const value=cached&&cached.mtimeMs===info.mtimeMs&&cached.size===info.size?cached:
                {mtimeMs:info.mtimeMs,size:info.size,row:await this.desktopRow(path,file.name,account.name+'/'+org.name,info.mtimeMs)};
              return {path,value};
            }catch{return null;}
          }));
          for(const entry of batch)if(entry){seen.set(entry.path,entry.value);if(entry.value.row)rows.push(entry.value.row);else complete=false;}else complete=false;
        }
      }
    }
    this.rowCache = seen;
    this.ownershipComplete = complete;
    return desktopConversations(rows);
  }
  /** One Desktop session file as a row, or null when it is not a valid local session entry. */
  private async desktopRow(path: string, fileName: string, scope: string, modifiedAt: number): Promise<DesktopSession | null> {
    const data = await readMetadata(path);
    if (!uuid.test(data.cliSessionId) || typeof data.sessionId !== 'string' || !/^local_[a-f0-9-]{36}$/i.test(data.sessionId)||fileName!==data.sessionId+'.json') return null;
    const cwd = data.worktreePath ?? data.cwd;
    const title=name(data.title)||name(data.spawnedFrom?.title);
    return { id: `claude:${data.cliSessionId}`, provider: 'claude', nativeId: data.cliSessionId, desktopId: data.sessionId,
      title: title || `Claude Code · ${data.cliSessionId.slice(0, 8)}`,titleDeclared:!!title, directory: typeof cwd === 'string' && isAbsolute(cwd) ? cwd : null,
      pinned: data.isStarred === true, archived: data.isArchived === true, local: !data.sshConfig && (!data.backend || data.backend.kind === 'local'),
      model: name(data.model) || null, effort: name(data.effort) || null, permissionMode: name(data.permissionMode) || null,
      modifiedAt,scope,
      priorNativeIds:Array.isArray(data.priorCliSessionIds)?[...new Set<string>((data.priorCliSessionIds as unknown[]).filter((id):id is string=>typeof id==='string'&&uuid.test(id)&&id!==data.cliSessionId))].slice(0,200):[],
      parentDesktopId:typeof data.spawnedFrom?.sessionId==='string'&&/^local_[a-f0-9-]{36}$/i.test(data.spawnedFrom.sessionId)?data.spawnedFrom.sessionId:null,
      parentRelation:data.spawnedFrom?data.spawnedFrom.userFork===true?'fork':'spawn':null,
      interactionAt:timestamp(data.latestUserFrameAt),activityAt:latest(data.lastActivityAt,data.lastTurnEdgeAt,data.latestUserFrameAt) };
  }
  async codex(): Promise<NativePin[]> {
    if (this.demo) return [];
    const data = await readMetadata(join(this.home, '.codex/.codex-global-state.json'), 10 * 1024 * 1024);
    if (!Array.isArray(data['pinned-thread-ids'])) throw Error('PIN_FORMAT');
    const titles = data['thread-titles']?.titles ?? {}, roots = data['thread-workspace-root-hints'] ?? {};
    return [...new Set(data['pinned-thread-ids'].filter((id: unknown): id is string => typeof id === 'string' && uuid.test(id)))].slice(0, 1000).map(id => {
      const directory = roots[id];
      return { id: `codex:${id}`, provider: 'codex', nativeId: id, desktopId: id, title: name(titles[id]) || `Codex · ${id.slice(0, 8)}`,
        directory: typeof directory === 'string' && isAbsolute(directory) ? directory : null };
    });
  }
  async pins(): Promise<NativePinsSnapshot> {
    if (this.demo) return { observedAt: new Date().toISOString(), pins: [],
      sources: (['codex', 'claude'] as const).map(provider => ({ provider, available: false, count: 0, reason: 'NATIVE_DEMO' })) };
    const results = await Promise.allSettled([this.codex(), this.claude()]);
    const pins: NativePin[] = [], sources: NativePinsSnapshot['sources'] = [];
    for (const [i, provider] of (['codex', 'claude'] as NativeProvider[]).entries()) {
      const result = results[i];
      const rows = result.status === 'fulfilled' ? result.value.filter(row => !('pinned' in row) || (row as DesktopSession).pinned && !(row as DesktopSession).archived && (row as DesktopSession).local) : [];
      const seen = new Set<string>();
      for (const row of rows) if (!seen.has(row.id)) { const { id, provider, nativeId, desktopId, title, directory } = row; pins.push({ id, provider, nativeId, desktopId, title, directory }); seen.add(row.id); }
      sources.push({ provider, available: result.status === 'fulfilled', count: seen.size, reason: result.status === 'fulfilled' ? null : 'NATIVE_PINS_UNAVAILABLE' });
    }
    return { observedAt: new Date().toISOString(), pins, sources };
  }
  async desktop(nativeId: string): Promise<DesktopSession | null> {
    if (this.demo) return null;
    try {
      // A chat asks this up to 12 times a second during a reply: one read of 2,000 files serves a second of them.
      if(!this.recent||Date.now()-this.recent.at>1000)this.recent={at:Date.now(),rows:this.claude()};
      const row=desktopSessionForOpen(await this.recent.rows,nativeId);
      return row?.local?row:null;
    } catch { return null; }
  }
}
