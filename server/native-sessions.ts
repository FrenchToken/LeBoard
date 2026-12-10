import { SCAN_FLOOR_MS, scanGap } from './scan-pace';
import { readdir, open, stat, readFile, realpath } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import type { AgentSession, TranscriptMessage, SessionDetail } from '../shared/contracts';
import type { Runtime } from './config';
import { LocalPresence, type PresenceRead } from './presence';
import type {NativeLaunchSettings} from './terminal-host';
import type {RelationModelRecord} from '../shared/relations';
import { nativeTranscript, readTranscriptPage } from './transcript';
import { historyRevision } from './native-history-revision';
import { boundedRows, CHILD_ID, childMetadata, childSessionId, claudeMetadata, lastClaudeModel, codexMetadata, codexInteractionAt, NATIVE_UUID, ProjectCatalog, type NativeMetadata } from './native-catalog';
import { NativeApps } from './native-apps';
import { desktopCatalog, withDesktopMetadata, type DesktopCatalogEntry } from './desktop-catalog';
import { chainIndex } from './compaction-chain';
export { nativeTranscript, visibleText } from './transcript';

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const READ_LIMIT = 768 * 1024;
export function withinRoot(path: string, roots: string[]): boolean {
  const full = resolve(path);
  return roots.some(root => full === resolve(root) || full.startsWith(resolve(root) + sep));
}

async function walk(dir: string, depth: number): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  const children = await Promise.all(entries.map(async entry => {
    const path = join(dir, entry.name);
    if (entry.isFile() && entry.name.endsWith('.jsonl') && UUID.test(entry.name)) return [path];
    if (depth > 0 && entry.isDirectory() && !entry.name.startsWith('.')) return walk(path, depth - 1);
    return [];
  }));
  return children.flat();
}

async function readChunk(path: string, tail: boolean, limit = READ_LIMIT): Promise<{ lines: any[]; truncated: boolean }> {
  const handle = await open(path, 'r');
  try {
    const size = (await handle.stat()).size;
    const start = tail ? Math.max(0, size - limit) : 0;
    const buffer = Buffer.alloc(Math.min(size, limit));
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, start);
    let text = buffer.subarray(0, bytesRead).toString('utf8');
    if (start > 0) text = text.slice(text.indexOf('\n') + 1);
    const lines = text.split('\n').flatMap(line => { try { return [JSON.parse(line)]; } catch { return []; } });
    return { lines, truncated: size > limit };
  } finally { await handle.close(); }
}

export interface LocalReference { session: AgentSession; path: string }
/** Copied native tool blocks anywhere in the bounded history, including after large early turns. */
export async function cardCreatingCalls(path: string): Promise<Set<string>> {
  return new Set((await chainIndex(path))?.askCalls.keys());
}
/** Provider metadata only. Session titles and prose never identify a model. */
export function transcriptModelRecords(sessionId:string,provider:'codex'|'claude',rows:any[]):RelationModelRecord[]{
 return rows.flatMap(row=>{
  const model=provider==='codex'?(row.type==='turn_context'?row.payload?.model:row.type==='event_msg'&&row.payload?.type==='model_reroute'?row.payload.to_model:null):row.type==='assistant'?row.message?.model:null;
  return typeof model==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9._-]{1,99}$/.test(model)&&Number.isFinite(Date.parse(row.timestamp))?[{sessionId,at:row.timestamp,model,source:'transcript' as const}]:[];
 });
}
/** Only provider metadata, never text inferred from conversation messages. */
export function nativeLaunchSettings(provider:'codex'|'claude',lines:any[]):NativeLaunchSettings {
  const settings:NativeLaunchSettings={sandbox:'read-only',claudePermission:'default'};
  const model=(value:unknown)=>typeof value==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9._-]{1,99}$/.test(value)?value:undefined;
  const effort=(value:unknown)=>typeof value==='string'&&['none','minimal','low','medium','high','xhigh','max','ultra','ultracode'].includes(value)?value:undefined;
  for(const row of lines){
    if(provider==='codex'&&row.type==='turn_context'){
      const c=row.payload??{};
      if(model(c.model))settings.model=model(c.model);
      if(effort(c.effort??c.reasoning_effort))settings.effort=effort(c.effort??c.reasoning_effort);
      settings.sandbox=c.sandbox_policy?.type==='workspace-write'?'workspace-write':'read-only';
    }else if(provider==='claude'){
      if(row.type==='assistant'&&model(row.message?.model))settings.model=model(row.message.model);
      if(row.type==='user'&&['default','plan','dontAsk','acceptEdits','auto'].includes(row.permissionMode))settings.claudePermission=row.permissionMode;
      if(row.type==='system'&&effort(row.effortLevel))settings.effort=effort(row.effortLevel);
    }
  }
  return settings;
}
/** The row that names a Claude session's folder. Large first rows (file snapshots) can push it past the head we read, so the tail counts too. */
export function claudeSessionMeta(head:any[],tail:any[],id:string,agent?:string){
  const own=(r:any)=>r.sessionId===id&&(!agent||r.agentId===agent)&&typeof r.cwd==='string';
  return head.find(own)??[...tail].reverse().find(own);
}

export class NativeSessions {
  private refs = new Map<string, LocalReference>();
  private sessions = new Map<string, AgentSession>();
  sources: PresenceRead['sources'] = [];
  private lastRead = 0;
  private inflight: Promise<AgentSession[]> | null = null;
  private projects = new ProjectCatalog();
  private pinned = new Set<string>();
  private complete:AgentSession[]|null=null;
  private viewRetryAt=0;
  private desktop=new Map<string,DesktopCatalogEntry>();
  private claudePaths=new Map<string,string>();
  private apps:NativeApps;
  constructor(private runtime: Runtime, private presence = new LocalPresence(runtime.home)) {this.apps=new NativeApps(runtime.home,runtime.demo);}
  pinQuestions(ids:string[]) { const next=new Set(ids.filter(id=>/^(claude|codex):/.test(id)));if(next.size!==this.pinned.size||[...next].some(id=>!this.pinned.has(id)))this.lastRead=0;this.pinned=next; }
  async ownership(){const result=await this.presence.read();return {sessions:result.records.map(r=>({provider:r.provider,nativeId:r.id,presence:r.presence})),sources:result.sources};}
  async codexPresence(){
    const observedAt=new Date().toISOString();
    try{return {available:true,observedAt,records:await this.presence.codex(observedAt)};}
    catch{return {available:false,observedAt,records:[]};}
  }
  async references(): Promise<LocalReference[]> { await this.list(); return [...this.refs.values()].filter(r => r.session.spawnedBy?.address !== 'task-only' && (r.session.historyAccess !== 'on-demand' || r.session.presence?.status === 'open')); }
  async conversationReferences(): Promise<LocalReference[]> { await this.list(); return [...this.refs.values()]; }
  /** Already catalogued exact identities only; bounded reads, no discovery or provider execution. */
  async modelRecords(ids:string[]):Promise<RelationModelRecord[]>{
    const records:RelationModelRecord[]=[];
    for(const id of new Set(ids)){
      const ref=this.refs.get(id);if(!ref||!['codex','claude'].includes(ref.session.provider))continue;
      try{const [head,tail]=await Promise.all([readChunk(ref.path,false,96*1024),readChunk(ref.path,true)]);
        records.push(...transcriptModelRecords(id,ref.session.provider as 'codex'|'claude',[...head.lines,...tail.lines]));
      }catch{/* Missing or unreadable metadata leaves the model unknown. */}
    }
    return records;
  }
  async launchSettings(provider:'codex'|'claude',nativeId:string):Promise<NativeLaunchSettings>{
    await this.list();
    const ref=[...this.refs.values()].find(r=>r.session.provider===provider&&r.session.nativeId===nativeId);
    if(!ref)return {...nativeLaunchSettings(provider,[]),available:false};
    const chunk=await readChunk(ref.path,true);
    return {...nativeLaunchSettings(provider,chunk.lines),available:true};
  }
  async list(refresh = false): Promise<AgentSession[]> {
    if (!refresh && Date.now() - this.lastRead < SCAN_FLOOR_MS) return [...this.sessions.values()];
    if (this.inflight) return this.inflight;
    const started = Date.now();
    this.inflight = this.scan().finally(() => { this.inflight = null; this.scanMs = Date.now() - started; });
    return this.inflight;
  }
  /** A recovery needs a pass started after the failure, even if an older pass is still running. */
  async rediscover():Promise<void>{
    if(this.inflight)await this.inflight.catch(()=>undefined);
    await this.list(true);
  }
  private scanMs=0;
  get discoveryPending(){return this.complete===null;}
  /** A completed metadata catalogue only. It never supplies action-time ownership or expands readable roots. */
  forView(refresh=false):AgentSession[]{
    if(refresh||Date.now()>=this.viewRetryAt&&Date.now()-this.lastRead>=scanGap(this.scanMs))void this.list(refresh).catch(()=>{
      this.viewRetryAt=Date.now()+5000;
      const at=new Date().toISOString();
      this.sources=(['claude','codex'] as const).map(provider=>({provider,available:false,checkedAt:at,error:'Native discovery refresh failed. Previous metadata is retained.'}));
    });
    return this.complete??[];
  }
  private async scan(): Promise<AgentSession[]> {
    const home = this.runtime.home;
    const [codexFiles, claudeFiles, presence, codexMeta,desktop] = await Promise.all([walk(join(home, '.codex/sessions'), 3), walk(join(home, '.claude/projects'), 1), this.presence.read(), codexMetadata(home),this.apps.claude().catch(()=>null)]);
    if(desktop!==null)this.desktop=desktopCatalog(desktop);
    this.sources = presence.sources;
    const names = new Map<string, string>();
    try {
      const text = await readFile(join(home, '.codex/session_index.jsonl'), 'utf8');
      for (const line of text.slice(-3_000_000).split('\n')) {
        try { const value = JSON.parse(line); if (value.id && value.thread_name) names.set(value.id, value.thread_name); } catch { /* Partial first line. */ }
      }
    } catch { /* Optional index. */ }
    const candidates = await Promise.all([
      ...codexFiles.filter(path=>!codexMeta.get(path.match(UUID)?.[0]??'')?.internal).map(path => ({ path, provider: 'codex' as const })),
      ...claudeFiles.map(path => ({ path, provider: 'claude' as const })),
    ].map(async ref => ({ ...ref, modified: (await stat(ref.path).catch(() => ({ mtimeMs: 0 }))).mtimeMs })));
    const recent = candidates.sort((a, b) => b.modified - a.modified).slice(0, 400);
    this.claudePaths=new Map();
    for(const file of candidates)if(file.provider==='claude'){
      const id=file.path.match(/\/([a-f0-9-]{36})\.jsonl$/i)?.[1];if(id&&NATIVE_UUID.test(id)&&!this.claudePaths.has(id))this.claudePaths.set(id,file.path);
    }
    const next = new Map<string, LocalReference>();
    // Read in bounded batches. No transcript or provider reasoning is exposed by discovery.
    for (let start = 0; start < recent.length; start += 12) {
      const rows = await Promise.all(recent.slice(start, start + 12).map(async ref => {
        try {
          const [{ lines },tail] = await Promise.all([readChunk(ref.path, false, 96 * 1024),boundedRows(ref.path)]);
          // A fork starts with copied parent rows. Only its filename identifies this transcript.
          // Account copies remain linked separately by Desktop ID and declared priorCliSessionIds.
          const fileId=ref.path.match(/\/([a-f0-9-]{36})\.jsonl$/i)?.[1];
          const meta = ref.provider === 'codex' ? lines.find(row => row.type === 'session_meta')?.payload : claudeSessionMeta(lines,tail,fileId??'');
          if(ref.provider==='codex'&&meta?.source?.subagent?.other==='guardian')return null;
          // Before a fork writes its own row, inherited cwd is only a folder fallback.
          const cwd = meta?.cwd ?? (ref.provider==='claude'?[...lines,...tail].find(row=>typeof row.cwd==='string')?.cwd:undefined);
          if (typeof cwd !== 'string' || this.runtime.config.sessionRoots.length > 0 && !withinRoot(cwd, this.runtime.config.sessionRoots)) return null;
          const nativeId = ref.provider === 'codex' ? meta?.id ?? ref.path.match(UUID)?.[0] : fileId;
          if (typeof nativeId !== 'string' || !UUID.test(nativeId)) return null;
          const id = `${ref.provider}:${nativeId}`;
          const metaView = ref.provider === 'claude' ? claudeMetadata([...lines, ...tail]) : codexMeta.get(nativeId);
          if(ref.provider==='codex'&&metaView)metaView.at=codexInteractionAt(tail,metaView.at);
          const summary = lines.find(row => row.type === 'summary')?.summary;
          const firstUser = nativeTranscript(ref.provider, lines).find(row => row.role === 'user')?.text;
          const title = metaView?.name ?? names.get(nativeId) ?? metaView?.title ?? (typeof summary === 'string' ? summary : firstUser?.split('\n')[0]) ?? `${ref.provider === 'codex' ? 'Codex' : 'Claude'} · ${cwd.split(sep).at(-1)}`;
          const session: AgentSession = {
            id, nativeId, bridgeId: null, provider: ref.provider, title: title.slice(0, 180),
            state: 'unknown', observation: 'history', observedAt: new Date().toISOString(), lastActivityAt: new Date(ref.modified).toISOString(), directory: cwd,
            branch: meta?.git?.branch ?? meta?.gitBranch ?? null, source: ref.provider,
            controllable: false, controlReason: 'Historique local consultable. Cette session n’est pas pilotée par le pont ; son activité actuelle n’est pas confirmée.',
            capabilities: { send: false, attach: false, resume: false, switchProvider: false }, threadIds: [],
            nativeName: metaView?.name ?? names.get(nativeId) ?? null, nativeTitle: metaView?.title ?? null,
            lastInteractionAt: metaView?.at ? { at: metaView.at, source: ref.provider === 'codex' ? 'Codex recency' : 'Claude transcript' } : null,
            spawnedBy: metaView?.spawnedBy ?? null,
          };
          return { session, path: ref.path };
        } catch { return null; }
      }));
      for (const row of rows) if (row && !next.has(row.session.id)) next.set(row.session.id, row);
      if (next.size >= 80) break;
    }
    this.refs = new Map([...next].slice(0, 80));
    this.sessions = new Map([...this.refs].map(([id, ref]) => [id, { ...ref.session, historyAccess: 'configured-root' }]));
    // Global presence does not authorize recursively ingesting a new working directory.
    // Resolve only files belonging to the exact observed native identities.
    for (const row of presence.records) {
      const id = `${row.provider}:${row.id}`;
      const prior = this.sessions.get(id);
      const indexedPath=row.provider==='codex'?codexMeta.get(row.id)?.path:null;
      const safeIndexedPath=indexedPath&&codexFiles.includes(indexedPath)?indexedPath:null;
      const path = row.path ?? this.refs.get(id)?.path ?? safeIndexedPath ?? (row.provider === 'claude' ? claudeFiles.find(p => p.endsWith(`/${row.id}.jsonl`)) : codexFiles.find(p => p.endsWith(`-${row.id}.jsonl`))) ?? null;
      const metaView = row.provider === 'codex' ? codexMeta.get(row.id) : path ? claudeMetadata(await boundedRows(path).catch(() => [])) : null;
      if(row.provider==='codex'&&metaView&&path)metaView.at=codexInteractionAt(await boundedRows(path).catch(()=>[]),metaView.at);
      let directory=row.cwd??prior?.directory??null;
      if(!directory&&row.provider==='claude'&&path){
        const [head,tail]=await Promise.all([boundedRows(path,false,96*1024),boundedRows(path)]).catch(()=>[[],[]]);
        directory=claudeSessionMeta(head,tail,row.id)?.cwd??[...head,...tail].find(r=>typeof r.cwd==='string')?.cwd??null;
      }
      const session: AgentSession = {
        ...(prior ?? {}), id, nativeId: row.id, bridgeId: null, provider: row.provider,
        title: metaView?.name ?? prior?.nativeName ?? names.get(row.id) ?? metaView?.title ?? prior?.nativeTitle ?? row.title, state: 'unknown', observation: 'history', observedAt: row.presence.observedAt,
        nativeName: metaView?.name ?? prior?.nativeName ?? names.get(row.id) ?? null,
        nativeTitle: metaView?.title ?? prior?.nativeTitle ?? null,
        lastInteractionAt: metaView?.at ? { at: metaView.at, source: row.provider === 'codex' ? 'Codex recency' : 'Claude transcript' } : prior?.lastInteractionAt ?? null,
        spawnedBy: metaView?.spawnedBy ?? prior?.spawnedBy ?? null,
        lastActivityAt: prior?.lastActivityAt ?? null, directory, branch: row.branch ?? prior?.branch ?? null,
        source: row.provider, controllable: false, controlReason: 'Présence native visible. Les échanges nécessitent une route locale qualifiée.',
        capabilities: { send: false, attach: false, resume: false, switchProvider: false }, threadIds: [],
        presence: row.presence, kind: row.kind,
        nativeAttachId:row.nativeAttachId,
        nativeSignal: row.signal ? { value: row.signal, source: row.presence.source, observedAt: row.presence.observedAt } : null,
        historyAccess: directory && withinRoot(directory, this.runtime.config.sessionRoots) ? 'configured-root' : 'on-demand',
      };
      this.sessions.set(id, session);
      if (path) this.refs.set(id, { session, path });
    }
    // Retained chats and their exact ancestors stay reachable beyond the recent-file cap.
    // Resolve identities only; do not widen directory discovery.
    for(const id of this.pinned)if(!this.refs.has(id))await this.loadExact(id);
    await this.desktopFamily();
    let ancestors=[...this.sessions.values()];
    const visited=new Set(ancestors.map(s=>s.id));
    let loaded=0;
    for(let depth=0;depth<8&&ancestors.length&&loaded<160;depth++){
      const next:AgentSession[]=[];
      for(const session of ancestors){
        const id=session.spawnedBy?.parentSessionId;
        if(!id||visited.has(id))continue;
        visited.add(id);
        const parent=this.sessions.get(id)??(await this.loadExact(id))?.session;
        if(parent){next.push(parent);loaded++;}
        if(loaded>=160)break;
      }
      ancestors=next;
    }
    // A recent-file cap must not hide known children of a visible Codex conversation.
    // Follow native edges, including worktree children outside a configured folder.
    let added=0;
    for(let depth=0;depth<4&&added<120;depth++){
      let changed=false;
      for(const [nativeId,metadata] of codexMeta){
        const id=`codex:${nativeId}`;
        if(!metadata.spawnedBy||metadata.internal||!metadata.path||this.refs.has(id)||!this.sessions.has(metadata.spawnedBy.parentSessionId))continue;
        if(await this.loadExact(id,metadata)){changed=true;added++;}
        if(added>=120)break;
      }
      if(!changed)break;
    }
    // Discover children only under exact known parent identities. Never treat task IDs as resumable sessions.
    const children: { path: string; parent: LocalReference; modified: number; child: string }[] = [];
    const launchedBy=new Map<string,string>(), childLaunches:{session:AgentSession;key:string|null;depth:number|null}[]=[];
    for (const parent of this.refs.values()) {
      if (parent.session.provider !== 'claude' || !parent.session.nativeId || !NATIVE_UUID.test(parent.session.nativeId)) continue;
      const dir = join(parent.path.replace(/\.jsonl$/, ''), 'subagents');
      for (const file of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
        const child = file.name.match(/^agent-([a-z0-9_-]+)\.jsonl$/i)?.[1];
        if (!file.isFile() || !child || !CHILD_ID.test(child)) continue;
        const path = join(dir, file.name);
        children.push({ path, parent, child, modified: (await stat(path)).mtimeMs });
      }
    }
    for (const item of children.sort((a,b) => b.modified - a.modified).slice(0, 160)) {
      const { path, child, parent } = item;
      const [head, tail, sidecar] = await Promise.all([boundedRows(path, false, 32 * 1024), boundedRows(path, true, 128 * 1024), childMetadata(path)]).catch(() => [[], [], {title: null,toolUseId:null,depth:null,model:null}] as const);
      const rows = [...head, ...tail].filter(r => r.sessionId === parent.session.nativeId && r.agentId === child);
      if (!rows.length) continue;
      const metadata = claudeMetadata(rows.map(r => ({ ...r, isSidechain: false })));
      const id = childSessionId(parent.session.nativeId!, child);
      for(const row of rows)for(const b of Array.isArray(row.message?.content)?row.message.content:[]){
        if(b.type==='tool_use'&&['Agent','Task'].includes(b.name)&&typeof b.id==='string')launchedBy.set(`${parent.session.nativeId}:${b.id}`,id);
      }
      const session: AgentSession = {
        id, nativeId: child, bridgeId: null, provider: 'claude', title: sidecar.title ?? `Claude subagent · ${child}`,
        nativeTitle: sidecar.title, nativeName: null, model: sidecar.model ?? lastClaudeModel(rows), state: 'unknown', observation: 'history',
        observedAt: new Date().toISOString(), lastActivityAt: metadata.at, lastInteractionAt: metadata.at ? { at: metadata.at, source: 'Claude child transcript' } : null,
        directory: rows.find(r => typeof r.cwd === 'string')?.cwd ?? parent.session.directory, branch: rows.find(r => r.gitBranch)?.gitBranch ?? parent.session.branch,
        source: 'claude', controllable: false, controlReason: 'This subagent has its own history. Native control belongs to its parent.',
        capabilities: { send: false, attach: false, resume: false, switchProvider: false }, threadIds: [], kind: 'background',
        historyAccess: parent.session.historyAccess,
        spawnedBy: { parentSessionId: parent.session.id, parentNativeId: parent.session.nativeId!, childRef: child, address: 'task-only', source: 'Claude parent conversation',relation:'parent-conversation' },
      };
      childLaunches.push({session,key:sidecar.toolUseId?`${parent.session.nativeId}:${sidecar.toolUseId}`:null,depth:sidecar.depth});
      this.sessions.set(id, session); this.refs.set(id, { session, path });
    }
    for(const {session,key,depth} of childLaunches) {
      const launcher=key?launchedBy.get(key):null;
      if(launcher&&launcher!==session.id)session.spawnedBy={...session.spawnedBy!,parentSessionId:launcher,source:'Claude Agent tool_use and child sidecar',relation:'spawn'};
      else if(depth===1)session.spawnedBy={...session.spawnedBy!,source:'Claude child sidecar, spawnDepth 1',relation:'spawn'};
    }
    await Promise.all([...this.sessions.values()].map(async s => {
      s.project = await this.projects.get(s.directory);
      const ref = this.refs.get(s.id); if (ref) ref.session = s;
    }));
    this.lastRead = Date.now();
    this.complete=[...this.sessions.values()];this.viewRetryAt=0;
    return [...this.sessions.values()];
  }
  /** Discover only exact current runs and relatives of already visible/retained conversations. */
  private async desktopFamily(){
    const current=[...new Map([...this.desktop.values()].map(entry=>[entry.conversation.currentSessionId,entry])).values()];
    const wanted=new Set<string>();
    for(const entry of current)if([entry.conversation.currentSessionId,...entry.conversation.previousSessionIds].some(id=>this.sessions.has(id)||this.pinned.has(id)))wanted.add(entry.conversation.currentSessionId);
    for(let depth=0;depth<8;depth++){
      let changed=false;
      for(const entry of current){const c=entry.conversation,p=c.parent?.sessionId;
        if(wanted.has(c.currentSessionId)&&p&&!wanted.has(p)){wanted.add(p);changed=true;}
        if(p&&wanted.has(p)&&!wanted.has(c.currentSessionId)){wanted.add(c.currentSessionId);changed=true;}
      }
      if(!changed)break;
    }
    let loaded=0;
    for(const id of wanted)if(!this.sessions.has(id)&&loaded<160){if(await this.loadExact(id))loaded++;}
    for(const [id,session] of this.sessions){const enriched=withDesktopMetadata(session,this.desktop);this.sessions.set(id,enriched);const ref=this.refs.get(id);if(ref)ref.session=enriched;}
  }
  async detail(id: string, before?: string, readOnlyView=false): Promise<SessionDetail | null> {
    if(readOnlyView)this.forView();else await this.list();
    const ref = this.refs.get(id) ?? await this.loadExact(id);
    if (!ref) { const session = this.sessions.get(id); return session ? { session, messages: [], truncated: false } : null; }
    const parent = ref.session.spawnedBy;
    const revision=await historyRevision(ref.path);
    const page=await readTranscriptPage(ref.path, ref.session.provider as 'codex' | 'claude', id, before, parent?.address === 'task-only' ? { parent: parent.parentNativeId, agent: parent.childRef } : undefined);
    return {session:ref.session,...page,history:{before:null,hasMore:false,limitation:null,...page.history,revision}};
  }
  /** A conversation already read: its file and identity stay, so a send waits for no scan (up to 7 s on the real Mac, 2/11). */
  known(id:string):LocalReference|null{return this.refs.get(id)??null;}
  /** Cheap cache version: no transcript body is read or parsed. Exact history still validates its own cursor. */
  async versionForView(id:string):Promise<string>{
    const ref=this.refs.get(id);if(!ref)return 'undiscovered';
    const info=await stat(ref.path).catch(()=>null);
    return JSON.stringify([ref.path,info?.dev,info?.ino,info?.size,info?.mtimeMs]);
  }
  async reference(id:string):Promise<LocalReference|null>{
    await this.list();return this.refs.get(id)??await this.loadExact(id);
  }
  /** An exact read keeps the discovery interval and never queues behind an unrelated catalogue scan. */
  async referenceForView(id:string):Promise<LocalReference|null>{
    this.forView();return this.refs.get(id)??await this.loadExact(id);
  }
  /** A clicked or question-linked native identity authorizes one exact history, not a folder scan. */
  private async loadExact(id:string,hint?:NativeMetadata):Promise<LocalReference|null> {
    const m=id.match(/^(claude|codex):([a-f0-9-]{36})(?::agent:([a-z0-9_-]{1,80}))?$/i);
    if(!m||!NATIVE_UUID.test(m[2])||m[1]==='codex'&&m[3])return null;
    const provider=m[1] as 'claude'|'codex',nativeId=m[3]??m[2];
    const indexed=provider==='codex'?hint??(await codexMetadata(this.runtime.home)).get(m[2]):undefined;
    let main:string|undefined;
    if(provider==='codex'&&indexed?.path){
      const root=await realpath(join(this.runtime.home,'.codex/sessions')).catch(()=>null);
      const canonical=await realpath(indexed.path).catch(()=>null);
      if(!root||!canonical?.startsWith(root+sep)||!canonical.endsWith('.jsonl'))return null;
      main=canonical;
    }
    else if(provider==='claude'&&this.claudePaths.has(m[2]))main=this.claudePaths.get(m[2]);
    else{
      const files=await walk(join(this.runtime.home,provider==='claude'?'.claude/projects':'.codex/sessions'),provider==='claude'?1:3);
      main=files.find(p=>provider==='claude'?p.endsWith(`/${m[2]}.jsonl`):p.endsWith(`-${m[2]}.jsonl`));
    }
    if(!main)return null;
    const path=m[3]?join(main.replace(/\.jsonl$/,''),'subagents',`agent-${m[3]}.jsonl`):main;
    try{
      const [head,tail]=await Promise.all([boundedRows(path,false,96*1024),boundedRows(path,true,128*1024)]);
      const rows=[...head,...tail];
      const meta=provider==='codex'?head.find(r=>r.type==='session_meta')?.payload:claudeSessionMeta(head,tail,m[2],m[3]);
      // Exact main transcripts may contain only inherited rows before their first fork turn.
      const cwd=meta?.cwd??(provider==='claude'&&!m[3]?rows.find(r=>typeof r.cwd==='string')?.cwd:undefined);
      if(typeof cwd!=='string')return null;
      if(provider==='codex'&&meta?.id!==m[2]||m[3]&&!meta)return null;
      if(provider==='codex'&&meta?.source?.subagent?.other==='guardian')return null;
      const titleMeta=provider==='codex'?indexed:claudeMetadata(rows.map(r=>m[3]?{...r,isSidechain:false}:r));
      if(provider==='codex'&&titleMeta)titleMeta.at=codexInteractionAt(tail,titleMeta.at);
      if(titleMeta?.internal)return null;
      const sidecar=m[3]?await childMetadata(path):null,childTitle=sidecar?.title??null;
      const title=childTitle??titleMeta?.name??titleMeta?.title??`${provider==='claude'?'Claude Code':'Codex'} · ${nativeId}`;
      let session:AgentSession={
        id,nativeId,bridgeId:null,provider,title,nativeName:m[3]?null:titleMeta?.name??null,nativeTitle:childTitle??titleMeta?.title??null,
        state:'unknown',observation:'history',observedAt:new Date().toISOString(),lastActivityAt:titleMeta?.at??null,
        lastInteractionAt:titleMeta?.at?{at:titleMeta.at,source:`${provider} native record`}:null,
        directory:cwd,branch:meta?.git?.branch??meta?.gitBranch??null,source:provider,controllable:false,controlReason:'Only a qualified native route can control this conversation.',
        capabilities:{send:false,attach:false,resume:false,switchProvider:false},threadIds:[],historyAccess:'on-demand',
        ...(m[3]?{model:sidecar?.model??lastClaudeModel(rows.filter(r=>r.sessionId===m[2]&&r.agentId===m[3]))}:{}),
        spawnedBy:m[3]?{parentSessionId:`claude:${m[2]}`,parentNativeId:m[2],childRef:m[3],address:'task-only',source:'Claude parent conversation',relation:'parent-conversation'}:titleMeta?.spawnedBy??null,
      };
      session=withDesktopMetadata(session,this.desktop);
      session.project=await this.projects.get(session.directory);
      const ref={session,path};this.sessions.set(id,session);this.refs.set(id,ref);return ref;
    }catch{return null;}
  }
}
