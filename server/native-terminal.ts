import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { AgentSession, WorkspaceSnapshot } from '../shared/contracts';
import type { TerminalCapability, TerminalEvent, TerminalView } from '../shared/terminal';
import { NativeActionError, NativeActions } from './native-actions';
import { descendant, matchingPane, MacTerminalHost, type TerminalHost, type TmuxPane } from './terminal-host';

type Fresh = { sessions: AgentSession[]; sources: NonNullable<WorkspaceSnapshot['presenceSources']> };
export class TerminalError extends Error { constructor(readonly code:string,readonly status:400|404|409=409){super(code);} }
export interface TerminalControl { start():Promise<void>; input(data:string):Promise<void>; resize(cols:number,rows:number):Promise<void>; close():void }
export type ControlFactory=(pane:TmuxPane,emit:(event:TerminalEvent)=>void)=>TerminalControl;
export function decodeTmuxOutput(value:string):Buffer {
  const chunks:number[]=[];
  for(let i=0;i<value.length;i++){
    if(value[i]==='\\'&&/^[0-7]{3}$/.test(value.slice(i+1,i+4))){chunks.push(parseInt(value.slice(i+1,i+4),8));i+=3;}
    else {const point=value.codePointAt(i)!;chunks.push(...Buffer.from(String.fromCodePoint(point)));if(point>0xffff)i++;}
  }
  return Buffer.from(chunks);
}
/** Control mode attaches a view to a pane; it does not spawn another provider. */
export class TmuxControl implements TerminalControl {
  private child:ChildProcessWithoutNullStreams|null=null;
  private buffer=''; private connected=false; private closed=false; private capturing=false;private inBlock=false;
  private queue:{command:string;resolve:(lines:string[])=>void;reject:(error:Error)=>void}[]=[];
  private current:typeof this.queue[number]|null=null; private lines:string[]=[];
  private readyResolve:(()=>void)|null=null; private readyReject:((error:Error)=>void)|null=null;
  constructor(private pane:TmuxPane,private emit:(event:TerminalEvent)=>void){}
  private command(command:string):Promise<string[]>{return new Promise((resolve,reject)=>{if(this.closed)return reject(new TerminalError('TERMINAL_CLOSED'));this.queue.push({command,resolve,reject});this.pump();});}
  private pump(){if(!this.connected||this.current||!this.child||this.closed)return;this.current=this.queue.shift()??null;if(this.current){this.lines=[];this.child.stdin.write(this.current.command+'\n');}}
  async start():Promise<void>{
    const attached=new Promise<void>((resolve,reject)=>{this.readyResolve=resolve;this.readyReject=reject;});
    this.child=spawn('tmux',[...(this.pane.socket?['-L',this.pane.socket]:[]),'-C','attach-session','-t',this.pane.session],{stdio:'pipe'});
    this.child.stdout.setEncoding('utf8');this.child.stderr.resume();
    this.child.stdout.on('data',(data:string)=>{this.buffer+=data;if(this.buffer.length>4*1024*1024){this.fail('TERMINAL_OUTPUT_LIMIT');return;}let i;while((i=this.buffer.indexOf('\n'))>=0){const line=this.buffer.slice(0,i).replace(/\r$/,'');this.buffer=this.buffer.slice(i+1);this.line(line);}});
    this.child.on('error',()=>this.fail('TERMINAL_UNAVAILABLE'));this.child.on('exit',()=>this.fail('TERMINAL_CLOSED'));
    const timer=setTimeout(()=>this.fail('TERMINAL_ATTACH_TIMEOUT'),8000);timer.unref();
    try{
      await attached;
      const meta=(await this.command(`display-message -p -t ${this.pane.pane} '#{pane_width}|#{pane_height}|#{cursor_x}|#{cursor_y}|#{alternate_on}'`))[0]?.split('|').map(Number);
      if(!meta||meta.length!==5||!meta.every(Number.isFinite))throw new TerminalError('TERMINAL_GEOMETRY_UNAVAILABLE');
      const [cols,rows,x,y,alternate]=meta;
      const lines=await this.command(`capture-pane -p -e -t ${this.pane.pane}`);
      let snapshot='\x1bc'+(alternate?'\x1b[?1049h':'');
      for(let i=0;i<Math.min(rows,lines.length);i++)snapshot+=`\x1b[${i+1};1H${lines[i]}`;
      snapshot+=`\x1b[0m\x1b[${y+1};${x+1}H`;
      this.emit({kind:'ready',cols,rows});this.emit({kind:'output',data:Buffer.from(snapshot).toString('base64')});this.capturing=true;
    }catch(error){this.close();throw error;}finally{clearTimeout(timer);}
  }
  private line(line:string){
    if(/^%begin \d+ \d+ [01]$/.test(line)&&!this.inBlock){this.inBlock=true;return;}
    if(this.inBlock&&!/^%(end|error) \d+ \d+ [01]$/.test(line)){if(this.current)this.lines.push(line);return;}
    if(line.startsWith('%output ')){
      const m=line.match(/^%output (%\d+) (.*)$/);
      if(this.capturing&&m?.[1]===this.pane.pane)this.emit({kind:'output',data:decodeTmuxOutput(m[2]).toString('base64')});return;
    }
    if(/^%(end|error) \d+ \d+ [01]$/.test(line)){
      this.inBlock=false;
      if(!this.connected){this.connected=true;this.readyResolve?.();this.readyResolve=null;this.pump();return;}
      const task=this.current;this.current=null;
      if(task){if(line.startsWith('%error '))task.reject(new TerminalError('TERMINAL_COMMAND_FAILED'));else task.resolve(this.lines);}
      this.pump();return;
    }
    if(line.startsWith('%exit')){this.fail('TERMINAL_CLOSED');return;}
    if(!line.startsWith('%')&&this.current)this.lines.push(line);
  }
  async input(data:string){
    const hex=Buffer.from(data).toString('hex').match(/../g)??[];
    // Only encoded bytes enter tmux's command parser; user text is never a command.
    for(let i=0;i<hex.length;i+=1024)await this.command(`send-keys -t ${this.pane.pane} -H ${hex.slice(i,i+1024).join(' ')}`);
  }
  async resize(cols:number,rows:number){await this.command(`refresh-client -C ${cols},${rows}`);}
  private fail(reason:string){if(this.closed)return;this.emit({kind:'closed',reason});this.close();}
  close(){if(this.closed)return;this.closed=true;this.readyReject?.(new TerminalError('TERMINAL_CLOSED'));this.readyReject=null;
    this.current?.reject(new TerminalError('TERMINAL_CLOSED'));for(const task of this.queue)task.reject(new TerminalError('TERMINAL_CLOSED'));this.queue=[];this.current=null;
    // This PID is our disposable control client, never the pane or provider PID.
    this.child?.kill('SIGTERM');this.child=null;
  }
}
interface ViewState { view:TerminalView; pane:TmuxPane; listeners:Set<(event:TerminalEvent)=>void>; control:TerminalControl|null; ready:Promise<void>|null; lastUsed:number; sequence:number; receipts:Map<number,{hash:string;pending:Promise<void>}>; closedReason:string|null; monitor:ReturnType<typeof setInterval>|null; checking:boolean }
export class NativeTerminal {
  private views=new Map<string,ViewState>();private requests=new Map<string,{sessionId:string;pending:Promise<TerminalView>}>();
  constructor(private db:DatabaseSync,private fresh:()=>Promise<Fresh>,private actions:NativeActions,private host:TerminalHost=new MacTerminalHost(),private factory:ControlFactory=(pane,emit)=>new TmuxControl(pane,emit),private demo=false,private checkEveryMs=2000){}
  private async pane(session:AgentSession):Promise<TmuxPane|null>{
    const fresh=await this.fresh();
    if(!fresh.sources.some(s=>s.provider===session.provider&&s.available))throw new TerminalError('NATIVE_PRESENCE_UNAVAILABLE');
    const inv=await this.host.inventory();
    const owners=fresh.sessions.filter(s=>s.provider===session.provider&&s.nativeId===session.nativeId&&s.presence?.status==='open');
    for(const owner of owners){
      if(owner.presence?.surface==='desktop')throw new TerminalError('TERMINAL_DESKTOP_OWNED');
      const pid=owner.presence?.pid;if(!pid)continue;
      if(new Set(fresh.sessions.filter(s=>s.presence?.status==='open'&&s.presence.pid===pid).map(s=>s.nativeId)).size!==1)throw new TerminalError('NATIVE_OWNER_UNAVAILABLE');
      const pane=matchingPane(inv,pid);if(pane)return pane;
    }
    if(owners.length)throw new TerminalError('TERMINAL_NOT_SHARED');
    const launches=this.db.prepare("SELECT name FROM native_terminal_launches WHERE provider=? AND parent_id=? AND mode='resume'").all(session.provider,session.nativeId) as {name:string}[];
    const startup=inv.panes.find(p=>p.socket==='master-board'&&!p.dead&&launches.some(l=>l.name===p.name)&&!fresh.sessions.some(s=>s.presence?.status==='open'&&s.presence.pid&&descendant(inv.processes,s.presence.pid,p.pid)));
    if(startup)return startup;
    if(fresh.sessions.some(s=>s.nativeId===session.nativeId&&s.presence?.status==='unconfirmed'))throw new TerminalError('NATIVE_PRESENCE_UNAVAILABLE');
    return null;
  }
  async capability(session:AgentSession):Promise<TerminalCapability>{
    const base={provider:session.provider==='claude'||session.provider==='codex'?session.provider:null,nativeId:session.nativeId};
    if(this.demo)return {...base,available:false,mode:'unavailable',reason:'TERMINAL_DEMO'};
    if(!base.provider||!base.nativeId||session.spawnedBy?.address==='task-only')return {...base,available:false,mode:'unavailable',reason:'NATIVE_ID_MISSING'};
    try{const pane=await this.pane(session);if(!pane&&session.source==='happier')return {...base,available:false,mode:'unavailable',reason:'NATIVE_OWNER_UNAVAILABLE'};return {...base,available:true,mode:pane?'attach':'resume',reason:null};}
    catch(error){return {...base,available:false,mode:'unavailable',reason:error instanceof TerminalError?error.code:'TERMINAL_UNAVAILABLE'};}
  }
  prepare(session:AgentSession,requestId:string):Promise<TerminalView>{
    this.prune();const previous=this.requests.get(requestId);
    if(previous){if(previous.sessionId!==session.id)throw new TerminalError('REQUEST_CONFLICT');return previous.pending;}
    if(this.views.size>=24){const idle=[...this.views.values()].filter(v=>!v.listeners.size).sort((a,b)=>a.lastUsed-b.lastUsed)[0];
      if(!idle)throw new TerminalError('TERMINAL_VIEW_LIMIT');idle.control?.close();this.views.delete(idle.view.id);
    }
    const pending=this.open(session,requestId);this.requests.set(requestId,{sessionId:session.id,pending});return pending;
  }
  private async open(session:AgentSession,requestId:string):Promise<TerminalView>{
    const capability=await this.capability(session);if(!capability.available)throw new TerminalError(capability.reason??'TERMINAL_UNAVAILABLE');
    let pane=await this.pane(session);
    if(!pane){
      const receipt=await this.actions.act(session,'open',requestId,true);
      if(!['opened','focused'].includes(receipt.outcome))throw new TerminalError(receipt.code);
      pane=await this.pane(session);
    }
    if(!pane)throw new TerminalError('TERMINAL_STARTING');
    const id=randomUUID(),at=new Date().toISOString();
    const view:TerminalView={id,sessionId:session.id,nativeId:session.nativeId!,provider:session.provider as 'codex'|'claude',eventsUrl:`/api/terminal/${id}/events`,inputUrl:`/api/terminal/${id}/input`,resizeUrl:`/api/terminal/${id}/resize`,cols:80,rows:24,createdAt:at};
    this.views.set(id,{view,pane,listeners:new Set(),control:null,ready:null,lastUsed:Date.now(),sequence:0,receipts:new Map(),closedReason:null,monitor:null,checking:false});return view;
  }
  private get(id:string){this.prune();const state=this.views.get(id);if(!state)throw new TerminalError('TERMINAL_VIEW_EXPIRED',404);state.lastUsed=Date.now();return state;}
  inspect(id:string){return this.get(id).view;}
  private ensure(state:ViewState){
    if(!state.control){state.closedReason=null;state.control=this.factory(state.pane,event=>{if(event.kind==='ready'){state.view.cols=event.cols;state.view.rows=event.rows;}if(event.kind==='closed')state.closedReason=event.reason;for(const listener of state.listeners)listener(event);});state.ready=state.control.start();state.ready.catch(()=>undefined);}
    return state.ready!;
  }
  subscribe(id:string,listener:(event:TerminalEvent)=>void):()=>void{
    const state=this.get(id);state.listeners.add(listener);
    void (async()=>{await this.validate(state);if(state.listeners.has(listener))await this.ensure(state);})().catch(error=>this.disconnect(state,error instanceof Error?error.message:'TERMINAL_UNAVAILABLE'));
    if(!state.monitor){state.monitor=setInterval(()=>{if(state.checking||!state.listeners.size)return;state.checking=true;
      void this.validate(state).catch(error=>this.disconnect(state,error instanceof Error?error.message:'TERMINAL_UNAVAILABLE')).finally(()=>{state.checking=false;});
    },this.checkEveryMs);state.monitor.unref();}
    return ()=>{state.listeners.delete(listener);if(!state.listeners.size){if(state.monitor)clearInterval(state.monitor);state.monitor=null;state.control?.close();state.control=null;state.ready=null;}};
  }
  private disconnect(state:ViewState,reason:string){state.closedReason=reason;if(state.monitor)clearInterval(state.monitor);state.monitor=null;
    for(const listener of state.listeners)listener({kind:'closed',reason});state.control?.close();state.control=null;state.ready=null;}
  private async validate(state:ViewState){
    const s={id:state.view.sessionId,nativeId:state.view.nativeId,provider:state.view.provider} as AgentSession;
    const pane=await this.pane(s);
    if(!pane||pane.socket!==state.pane.socket||pane.pane!==state.pane.pane||pane.pid!==state.pane.pid)throw new TerminalError('TERMINAL_OWNER_CHANGED');
  }
  async input(id:string,sequence:number,data:string){
    const state=this.get(id),hash=createHash('sha256').update(data).digest('hex'),previous=state.receipts.get(sequence);
    if(previous){if(previous.hash!==hash)throw new TerminalError('REQUEST_CONFLICT');await previous.pending;return {accepted:true as const,sequence};}
    if(sequence!==state.sequence+1)throw new TerminalError('TERMINAL_INPUT_ORDER');
    if(state.closedReason)throw new TerminalError(state.closedReason);
    state.sequence=sequence;
    const prior=state.receipts.get(sequence-1)?.pending;
    const pending=(async()=>{if(prior)await prior;await this.validate(state);await this.ensure(state);await state.control!.input(data);})();
    state.receipts.set(sequence,{hash,pending});while(state.receipts.size>256)state.receipts.delete(state.receipts.keys().next().value!);
    await pending;return {accepted:true as const,sequence};
  }
  async resize(id:string,cols:number,rows:number){const state=this.get(id);await this.validate(state);await this.ensure(state);await state.control!.resize(cols,rows);return {ok:true};}
  private prune(){for(const [id,s] of this.views)if(!s.listeners.size&&Date.now()-s.lastUsed>30*60_000){s.control?.close();this.views.delete(id);}if(this.requests.size>512)this.requests.clear();}
  shutdown(){for(const s of this.views.values())this.disconnect(s,'TERMINAL_CLOSED');this.views.clear();this.requests.clear();}
}
