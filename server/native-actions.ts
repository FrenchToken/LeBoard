import { stat } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { AgentSession, WorkspaceSnapshot } from '../shared/contracts';
import type { NativeActionReceipt, NativeSessionActions } from '../shared/native-actions';
import { descendant, MacTerminalHost, matchingPane, matchingTab, type TerminalHost, type NativeLaunchSettings, type TerminalInventory } from './terminal-host';

const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
type FreshPresence={sessions:AgentSession[];sources:NonNullable<WorkspaceSnapshot['presenceSources']>};
type Launch={request_id:string;provider:'claude'|'codex';parent_id:string;mode:string;name:string;created_at:string;native_id:string|null};
export class NativeActionError extends Error {constructor(readonly code:string,readonly status:400|404|409=409){super(code);}}
function alive(pid:number|null|undefined):boolean {if(!pid||!Number.isSafeInteger(pid)||pid<1)return false;try{process.kill(pid,0);return true;}catch(error){return (error as NodeJS.ErrnoException).code!=='ESRCH';}}
export class NativeActions {
  private viewInventory:TerminalInventory|null=null;
  private viewInventoryAt=0;
  private inventoryRead:Promise<void>|null=null;
  constructor(private db:DatabaseSync,private fresh:()=>Promise<FreshPresence>,private host:TerminalHost=new MacTerminalHost(),private demo=false,private settings:(provider:'codex'|'claude',id:string)=>Promise<NativeLaunchSettings>=async()=>({sandbox:'read-only',claudePermission:'default'})){
    db.exec(`CREATE TABLE IF NOT EXISTS native_action_receipts(request_id TEXT PRIMARY KEY,session_id TEXT NOT NULL,target TEXT NOT NULL,action TEXT NOT NULL,created_at TEXT NOT NULL,result TEXT,owner_pid INTEGER);
      CREATE TABLE IF NOT EXISTS native_terminal_launches(request_id TEXT PRIMARY KEY,provider TEXT NOT NULL,parent_id TEXT NOT NULL,mode TEXT NOT NULL,name TEXT NOT NULL UNIQUE,created_at TEXT NOT NULL,native_id TEXT);
      CREATE INDEX IF NOT EXISTS native_launch_parent ON native_terminal_launches(provider,parent_id,created_at);`);
    if(!(db.prepare('PRAGMA table_info(native_action_receipts)').all() as {name:string}[]).some(c=>c.name==='owner_pid'))db.exec('ALTER TABLE native_action_receipts ADD COLUMN owner_pid INTEGER');
    db.exec("CREATE UNIQUE INDEX IF NOT EXISTS native_shared_open_pending ON native_action_receipts(target) WHERE action IN ('open','terminal') AND result IS NULL");
  }
  /** User-opened terminals stay discoverable after their process or iTerm exits. */
  retainedIds(): string[] {
    const launches = this.db.prepare('SELECT provider,native_id FROM native_terminal_launches WHERE native_id IS NOT NULL ORDER BY created_at DESC LIMIT 200').all() as { provider: string; native_id: string }[];
    return [...new Set(launches.filter(row => ['claude', 'codex'].includes(row.provider) && UUID.test(row.native_id)).map(row => `${row.provider}:${row.native_id}`))];
  }
  async decorate(sessions:AgentSession[],readOnlyView=false):Promise<AgentSession[]>{
    const launches=this.db.prepare('SELECT * FROM native_terminal_launches ORDER BY created_at DESC LIMIT 200').all() as unknown as Launch[];
    let inventory:TerminalInventory|null=null;
    if(!this.demo&&(sessions.some(s=>s.presence?.status==='open')||launches.some(l=>l.mode==='fork'&&!l.native_id))){
      if(readOnlyView){
        inventory=this.viewInventory;
        if(!this.inventoryRead&&Date.now()-this.viewInventoryAt>=10000)this.inventoryRead=this.host.inventory().then(value=>{this.viewInventory=value;this.viewInventoryAt=Date.now();},()=>{this.viewInventoryAt=Date.now();}).finally(()=>{this.inventoryRead=null;});
      }else try{inventory=await this.host.inventory();}catch{/* Capability remains subject to an action-time check. */}
    }
    if(inventory)try{
      for(const launch of launches.filter(l=>l.mode==='fork'&&!l.native_id)){
        const pane=inventory.panes.find(p=>p.socket==='master-board'&&p.name===launch.name&&!p.dead);if(!pane)continue;
        const matches=sessions.filter(s=>s.provider===launch.provider&&s.nativeId!==launch.parent_id&&s.presence?.status==='open'&&s.presence.pid&&descendant(inventory.processes,s.presence.pid,pane.pid));
        const ids=[...new Set(matches.map(s=>s.nativeId).filter(Boolean))];
        if(ids.length===1){launch.native_id=ids[0]!;this.db.prepare('UPDATE native_terminal_launches SET native_id=? WHERE request_id=?').run(launch.native_id,launch.request_id);}
      }
    }catch{/* Missing lineage stays unknown. */}
    return sessions.map(session=>{
      const valid=session.spawnedBy?.address!=='task-only'&&['claude','codex'].includes(session.provider)&&!!session.nativeId&&(this.demo||UUID.test(session.nativeId));
      const p=session.presence;
      let open:NativeSessionActions['open']=!valid?{kind:'unavailable',enabled:false,reason:'NATIVE_ID_MISSING'}
        :p?.status==='open'?(session.provider==='codex'&&p.surface==='desktop'?{kind:'show-codex',enabled:true,reason:null}
          :session.provider==='claude'&&session.kind==='background'&&session.nativeAttachId?{kind:'attach-background',enabled:true,reason:null}
          :p.surface==='background'?{kind:'unavailable',enabled:false,reason:'NATIVE_OWNER_UNAVAILABLE'}:{kind:'focus-terminal',enabled:true,reason:null})
        :p?.status==='unconfirmed'&&(p.pid===null||alive(p.pid))?{kind:'check-presence',enabled:true,reason:'NATIVE_PRESENCE_UNAVAILABLE'}
        :{kind:'resume-terminal',enabled:true,reason:null};
      if(open.kind==='focus-terminal'&&inventory){
        const process=inventory.processes.find(row=>row.pid===p?.pid);
        if(!process)open={kind:'check-presence',enabled:true,reason:'NATIVE_PRESENCE_UNAVAILABLE'};
        else if(!process.tty)open={kind:'unavailable',enabled:false,reason:'NATIVE_TERMINAL_NOT_FOUND'};
        else if(new Set(sessions.filter(s=>s.provider===session.provider&&s.presence?.status==='open'&&s.presence.pid===p?.pid).map(s=>s.nativeId)).size>1)open={kind:'unavailable',enabled:false,reason:'NATIVE_OWNER_UNAVAILABLE'};
      }
      const latest=launches.find(l=>l.provider===session.provider&&l.parent_id===session.nativeId&&l.mode==='fork');
      const parent=launches.find(l=>l.provider===session.provider&&l.native_id===session.nativeId&&l.mode==='fork');
      const desktopParent=session.desktopConversation?.currentSessionId===session.id&&session.desktopConversation.parent?.relation==='fork'?session.desktopConversation.parent.sessionId:null;
      const forkedFrom=parent?{provider:parent.provider,nativeId:parent.parent_id}:desktopParent?.startsWith('claude:')?{provider:'claude' as const,nativeId:desktopParent.slice('claude:'.length)}:null;
      return {...session,nativeActions:{open,fork:{enabled:valid,reason:valid?null:'NATIVE_ID_MISSING'},...(latest?{latestFork:{requestId:latest.request_id,openedAt:latest.created_at,nativeId:latest.native_id,viewClosed:!latest.native_id&&inventory?.panes.some(p=>p.socket==='master-board'&&p.name===latest.name&&p.dead)}}:{}),...(forkedFrom?{forkedFrom}:{})}};
    });
  }
  async act(session:AgentSession,action:'open'|'fork',requestId:string,embedded=false):Promise<NativeActionReceipt>{
    if(!UUID.test(requestId))throw new NativeActionError('INVALID_INPUT',400);
    if(session.spawnedBy?.address==='task-only')throw new NativeActionError('SUBAGENT_PARENT_ONLY');
    if(!['claude','codex'].includes(session.provider)||!session.nativeId||!this.demo&&!UUID.test(session.nativeId))throw new NativeActionError('NATIVE_ID_MISSING');
    const provider=session.provider as 'claude'|'codex',nativeId=session.nativeId,operation=embedded?'terminal':action;
    // A vanished server PID is evidence of an interrupted request. Age alone is not.
    const pending=this.db.prepare('SELECT request_id,action,owner_pid FROM native_action_receipts WHERE target=? AND result IS NULL').all(`${provider}:${nativeId}`) as {request_id:string;action:'open'|'fork';owner_pid:number|null}[];
    for(const row of pending)if(row.owner_pid&&!alive(row.owner_pid))this.db.prepare('UPDATE native_action_receipts SET result=? WHERE request_id=? AND result IS NULL').run(JSON.stringify(this.receipt(provider,row.action==='fork'?'fork':'open',row.request_id,nativeId,'uncertain','NATIVE_LAUNCH_UNCERTAIN')),row.request_id);
    const old=this.db.prepare('SELECT session_id,action,result FROM native_action_receipts WHERE request_id=?').get(requestId) as {session_id:string;action:string;result:string|null}|undefined;
    if(old){if(old.session_id!==session.id||old.action!==operation)throw new NativeActionError('REQUEST_CONFLICT');if(old.result)return JSON.parse(old.result);return this.receipt(provider,action,requestId,nativeId,'uncertain','NATIVE_ACTION_PENDING');}
    if(action==='open'&&this.db.prepare("SELECT 1 FROM native_action_receipts WHERE target=? AND action IN ('open','terminal') AND result IS NULL").get(`${provider}:${nativeId}`))return this.receipt(provider,action,requestId,nativeId,'uncertain','NATIVE_ACTION_PENDING');
    this.db.prepare('INSERT INTO native_action_receipts(request_id,session_id,target,action,created_at,result,owner_pid) VALUES(?,?,?,?,?,NULL,?)').run(requestId,session.id,`${provider}:${nativeId}`,operation,new Date().toISOString(),process.pid);
    let receipt:NativeActionReceipt;
    try {receipt=this.demo?this.receipt(provider,action,requestId,nativeId,'simulated','NATIVE_SIMULATED'):await this.perform(session,action,requestId,embedded);}
    catch(error){receipt=this.receipt(provider,action,requestId,nativeId,error instanceof NativeActionError?'refused':'uncertain',error instanceof NativeActionError?error.code:'NATIVE_LAUNCH_UNCERTAIN');}
    this.db.prepare('UPDATE native_action_receipts SET result=? WHERE request_id=?').run(JSON.stringify(receipt),requestId);
    return receipt;
  }
  private receipt(provider:'claude'|'codex',action:'open'|'fork',requestId:string,id:string,outcome:NativeActionReceipt['outcome'],code:string,terminal:NativeActionReceipt['terminal']=null):NativeActionReceipt{
    return {requestId,action,outcome,code,provider,nativeId:action==='fork'?null:id,parentNativeId:action==='fork'?id:null,terminal,at:new Date().toISOString()};
  }
  private async perform(session:AgentSession,action:'open'|'fork',requestId:string,embedded=false):Promise<NativeActionReceipt>{
    const provider=session.provider as 'claude'|'codex',id=session.nativeId!;
    const receipt=(outcome:NativeActionReceipt['outcome'],code:string,terminal:NativeActionReceipt['terminal']=null)=>this.receipt(provider,action,requestId,id,outcome,code,terminal);
    const fresh=await this.fresh();
    if(!fresh.sources.some(s=>s.provider===provider&&s.available))throw new NativeActionError('NATIVE_PRESENCE_UNAVAILABLE');
    const owners=fresh.sessions.filter(s=>s.provider===provider&&s.nativeId===id&&s.presence?.status==='open');
    const owner=owners[0];
    if(action==='open'&&owner?.presence?.surface==='desktop'&&provider==='codex'){
      if(embedded)throw new NativeActionError('TERMINAL_DESKTOP_OWNED');
      await this.host.showCodex(id,owner.presence.pid);return receipt('showed-codex','NATIVE_CODEX_SHOWN','codex');
    }
    const inv=await this.host.inventory();
    const tabs=embedded?[]:await this.host.tabs();
    if(action==='open'){
      if(owner?.presence?.pid){
        const pid=owner.presence.pid;
        const samePid=fresh.sessions.filter(s=>s.provider===provider&&s.presence?.status==='open'&&s.presence.pid===pid);
        if(new Set(samePid.map(s=>s.nativeId)).size===1){
          const pane=matchingPane(inv,pid);
          if(pane){const terminal=embedded?'iterm-tmux':await this.host.revealPane(pane,inv,tabs);return receipt('focused','NATIVE_FOCUSED',terminal);}
          const tab=matchingTab(inv,pid,tabs);
          if(tab&&!embedded){await this.host.focus(tab.id);return receipt('focused','NATIVE_FOCUSED','iterm');}
        }
      }
      // A managed terminal may have switched conversations inside the native UI.
      // Reuse only an unclaimed startup view; an actual owner is matched above by identity.
      if(!owner){
        const managed=this.db.prepare("SELECT * FROM native_terminal_launches WHERE provider=? AND parent_id=? AND mode='resume' ORDER BY created_at DESC LIMIT 10").all(provider,id) as unknown as Launch[];
        const pane=inv.panes.find(p=>p.socket==='master-board'&&!p.dead&&managed.some(l=>l.name===p.name)
          &&!fresh.sessions.some(s=>s.presence?.status==='open'&&s.presence.pid&&descendant(inv.processes,s.presence.pid,p.pid)));
        if(pane){const terminal=embedded?'iterm-tmux':await this.host.revealPane(pane,inv,tabs);return receipt('opened','NATIVE_OPENED',terminal);}
      }
      // The Claude supervisor exposes the job ID, but not which job an existing
      // attach client currently displays. A fresh native attachment is exact and
      // preserves the worker; a stale saved tab association would not be exact.
      if(embedded&&owner)throw new NativeActionError('TERMINAL_NOT_SHARED');
      if(owner&&!(provider==='claude'&&owner.kind==='background'&&owner.nativeAttachId))throw new NativeActionError('NATIVE_OWNER_UNAVAILABLE');
      if(!owner&&session.presence?.status==='unconfirmed'&&(session.presence.pid===null||inv.processes.some(p=>p.pid===session.presence!.pid)))throw new NativeActionError('NATIVE_PRESENCE_UNAVAILABLE');
    }
    if(!session.directory||!isAbsolute(session.directory)||!await stat(session.directory).then(s=>s.isDirectory(),()=>false))throw new NativeActionError('NATIVE_DIRECTORY_MISSING');
    const mode=action==='fork'?'fork':owner?'attach':'resume';
    const settings=mode==='attach'?{}:await this.settings(provider,id);
    if(settings.available===false)throw new NativeActionError('NATIVE_HISTORY_UNAVAILABLE');
    const name=`mb-${provider}-${requestId}`;
    this.db.prepare('INSERT INTO native_terminal_launches VALUES(?,?,?,?,?,?,?)').run(requestId,provider,id,mode,name,new Date().toISOString(),mode==='fork'?null:id);
    const target=mode==='attach'?owner!.nativeAttachId!:id;
    const pane=await this.host.launch(provider,mode,target,session.directory,name,settings);
    const after=await this.host.inventory();
    if(!embedded)await this.host.revealPane(pane,after,await this.host.tabs());
    return receipt('opened',action==='fork'?'NATIVE_FORK_OPENED':'NATIVE_OPENED','iterm-tmux');
  }
}
