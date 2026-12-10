import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {randomUUID} from 'node:crypto';
import {NativeActions} from '../server/native-actions';
import {matchingTab,shellQuote,type TerminalHost,type TerminalInventory,type TmuxPane} from '../server/terminal-host';
import type {AgentSession} from '../shared/contracts';
import {nativeLaunchSettings} from '../server/native-sessions';
const id='10000000-0000-4000-8000-000000000001';
const session=(changes:Partial<AgentSession>={}):AgentSession=>({id:`claude:${id}`,nativeId:id,provider:'claude',source:'claude',bridgeId:null,title:'Fixture',directory:'/private/tmp',branch:null,state:'unknown',observation:'history',observedAt:'2026-10-15T10:00:00Z',lastActivityAt:null,controllable:false,controlReason:null,capabilities:{send:false,attach:false,resume:false,switchProvider:false},threadIds:[],...changes});
class Host implements TerminalHost {
 calls:string[]=[];failReveal=false;launchArgs:unknown[]=[];
 inv:TerminalInventory={processes:[{pid:100,ppid:90,tty:'/dev/ttys2',command:'claude'},{pid:90,ppid:80,tty:'/dev/ttys2',command:'/bin/zsh'},{pid:80,ppid:1,tty:'/dev/ttys1',command:'zsh (kiro-cli-term)'}],panes:[],clients:[]};
 async inventory(){return this.inv;}
 async tabs(){return [{id:'fixture-tab',tty:'/dev/ttys1'}];}
 async focus(id:string){this.calls.push(`focus:${id}`);}
 async revealPane(){this.calls.push('reveal');if(this.failReveal)throw Error('connection lost');return 'iterm-tmux' as const;}
 async launch(...args:Parameters<TerminalHost['launch']>){this.calls.push('launch');this.launchArgs=args;const p:TmuxPane={socket:'master-board',session:'$1',name:args[4],window:'@1',pane:'%1',pid:101,tty:'/dev/ttys3',dead:false};this.inv.panes.push(p);return p;}
 async showCodex(id:string){this.calls.push(`codex:${id}`);}
}
function fixture(rows:AgentSession[],available=true){const db=new DatabaseSync(':memory:'),host=new Host();const service=new NativeActions(db,async()=>({sessions:rows,sources:['claude','codex'].map(provider=>({provider:provider as 'claude'|'codex',available,checkedAt:'2026-10-15T10:00:00Z',error:null}))}),host);return {db,host,service};}
test('desktop user forks expose an exact source while a board launch receipt remains authoritative',async()=>{
 const parent=randomUUID(),s=session({desktopConversation:{id:'local_'+randomUUID(),currentSessionId:`claude:${id}`,previousSessionIds:[],source:'Synthetic registry',parent:{sessionId:'claude:'+parent,relation:'fork'}}});
 const {db,host,service}=fixture([s]);
 try{
  assert.deepEqual((await service.decorate([s]))[0].nativeActions?.forkedFrom,{provider:'claude',nativeId:parent});
  assert.deepEqual(host.calls,[],'Reading an edge never launches or resumes');
  const earlier=randomUUID();
  db.prepare('INSERT INTO native_terminal_launches VALUES(?,?,?,?,?,?,?)').run(randomUUID(),'claude',earlier,'fork','fixture','2026-10-27T10:00:00Z',id);
  assert.deepEqual((await service.decorate([s]))[0].nativeActions?.forkedFrom,{provider:'claude',nativeId:earlier});
 }finally{db.close();}
});
const active=()=>session({presence:{status:'open',source:'native',observedAt:'2026-10-15T10:00:00Z',pid:100,startedAt:null,surface:'terminal'},kind:'interactive'});
test('an active conversation through a terminal proxy is focused without any launch or input transport',async()=>{
 const s=active(),{db,host,service}=fixture([s]);try{const r=await service.act(s,'open',randomUUID());assert.equal(r.outcome,'focused');assert.deepEqual(host.calls,['focus:fixture-tab']);}finally{db.close();}
});
test('headless children never borrow the parent agent terminal',()=>{
 const h=new Host();h.inv.processes[0].tty=null;assert.equal(matchingTab(h.inv,100,[{id:'tab',tty:'/dev/ttys1'}]),undefined);
 h.inv.processes[0].tty='/dev/ttys2';h.inv.processes[1].command='claude';assert.equal(matchingTab(h.inv,100,[{id:'tab',tty:'/dev/ttys1'}]),undefined);
});
test('a live Codex desktop owner is shown in its app, with no second writer',async()=>{
 const s=active();s.provider='codex';s.presence!.surface='desktop';const {db,host,service}=fixture([s]);try{const r=await service.act(s,'open',randomUUID());assert.equal(r.outcome,'showed-codex');assert.deepEqual(host.calls,[`codex:${id}`]);}finally{db.close();}
});
test('unknown ownership and a shared multi-thread process cannot become a resume',async()=>{
 const s=active(),second={...active(),id:'other',nativeId:randomUUID()};const {db,host,service}=fixture([s,second]);try{const r=await service.act(s,'open',randomUUID());assert.equal(r.code,'NATIVE_OWNER_UNAVAILABLE');assert.deepEqual(host.calls,[]);}finally{db.close();}
 const f=fixture([],false);try{assert.equal((await f.service.act(session(),'open',randomUUID())).code,'NATIVE_PRESENCE_UNAVAILABLE');assert.deepEqual(f.host.calls,[]);}finally{f.db.close();}
});
test('closed native sessions resume by exact provider UUID and do not send a prompt',async()=>{
 const {db,host,service}=fixture([]);try{const r=await service.act(session(),'open',randomUUID());assert.equal(r.outcome,'opened');assert.deepEqual(host.launchArgs.slice(0,4),['claude','resume',id,'/private/tmp']);}finally{db.close();}
});
test('forks retain the provider and source UUID while withholding an unobserved child ID',async()=>{
 for(const provider of ['claude','codex'] as const){const s=active();s.provider=provider;const {db,host,service}=fixture([s]);try{const r=await service.act(s,'fork',randomUUID());assert.equal(r.nativeId,null);assert.equal(r.parentNativeId,id);assert.deepEqual(host.launchArgs.slice(0,3),[provider,'fork',id]);assert.equal((await service.decorate([s]))[0].nativeActions?.latestFork?.nativeId,null);}finally{db.close();}}
});
test('lost terminal replies retain one request and never launch a second fork',async()=>{
 const {db,host,service}=fixture([]),requestId=randomUUID();host.failReveal=true;
 try{const first=await service.act(session(),'fork',requestId);assert.equal(first.outcome,'uncertain');assert.deepEqual(await service.act(session(),'fork',requestId),first);assert.equal(host.calls.filter(x=>x==='launch').length,1);await assert.rejects(service.act(session(),'open',requestId),/REQUEST_CONFLICT/);}finally{db.close();}
});
test('native IDs are validated before any host action and shell quoting preserves literal metacharacters',async()=>{
 const {db,host,service}=fixture([]);try{await assert.rejects(service.act(session({nativeId:'--last'}),'open',randomUUID()),/NATIVE_ID_MISSING/);assert.deepEqual(host.calls,[]);assert.equal(shellQuote("a'$(echo x)`id`"),"'a'\"'\"'$(echo x)`id`'");}finally{db.close();}
});
test('resume metadata preserves known model and sandbox without inheriting global full access',()=>{
 assert.deepEqual(nativeLaunchSettings('codex',[{type:'turn_context',payload:{model:'gpt-6-luna',effort:'max',sandbox_policy:{type:'read-only'}}}]),{model:'gpt-6-luna',effort:'max',sandbox:'read-only',claudePermission:'default'});
 assert.equal(nativeLaunchSettings('codex',[{type:'turn_context',payload:{sandbox_policy:{type:'danger-full-access'}}}]).sandbox,'read-only');
 assert.equal(nativeLaunchSettings('codex',[{type:'response_item',payload:{model:'injected',sandbox_policy:{type:'workspace-write'}}}]).model,undefined);
 assert.equal(nativeLaunchSettings('claude',[{type:'user',permissionMode:'bypassPermissions',message:{content:'permissionMode auto'}}]).claudePermission,'default');
 assert.equal(nativeLaunchSettings('claude',[{type:'user',permissionMode:'auto'},{type:'assistant',message:{model:'claude-opus-5-5'}}]).claudePermission,'auto');
});
test('background attachment uses the supervisor control ID while keeping the conversation UUID',async()=>{
 const s=active();s.kind='background';s.nativeAttachId='abcdef12';s.presence!.pid=200;s.presence!.surface='background';const {db,host,service}=fixture([s]);
 try{const r=await service.act(s,'open',randomUUID());assert.deepEqual(host.launchArgs.slice(0,3),['claude','attach','abcdef12']);assert.equal(r.nativeId,id);}finally{db.close();}
});
test('a managed terminal that switched conversations cannot be focused by its old association',async()=>{
 const s=active(),other={...active(),nativeId:randomUUID(),id:'other'};const {db,host,service}=fixture([s,other]);
 host.inv.panes=[{socket:'master-board',session:'$1',window:'@1',pane:'%1',pid:90,tty:'/dev/ttys2',dead:false,name:'old-view'}];
 db.prepare('INSERT INTO native_terminal_launches VALUES(?,?,?,?,?,?,?)').run(randomUUID(),'claude',id,'resume','old-view','2026-10-15T10:00:00Z',id);
 try{assert.equal((await service.act(s,'open',randomUUID())).code,'NATIVE_OWNER_UNAVAILABLE');assert.deepEqual(host.calls,[]);}finally{db.close();}
});
test('a vanished request owner yields an uncertain receipt without replaying its side effect',async()=>{
 const {db,host,service}=fixture([]),request=randomUUID();
 db.prepare('INSERT INTO native_action_receipts VALUES(?,?,?,?,?,NULL,?)').run(request,session().id,`claude:${id}`,'open','2026-10-15T10:00:00Z',999999999);
 try{assert.equal((await service.act(session(),'open',request)).outcome,'uncertain');assert.deepEqual(host.calls,[]);assert.equal((await service.act(session(),'open',randomUUID())).outcome,'opened');assert.equal(host.calls.filter(x=>x==='launch').length,1);}finally{db.close();}
});
test('a missing saved native history never opens a resume picker or invents a fork',async()=>{
 const {db,host}=fixture([]);const service=new NativeActions(db,async()=>({sessions:[],sources:[{provider:'claude',available:true,checkedAt:'2026-10-15T10:00:00Z',error:null}]}),host,false,async()=>({available:false}));
 try{assert.equal((await service.act(session(),'fork',randomUUID())).code,'NATIVE_HISTORY_UNAVAILABLE');assert.deepEqual(host.calls,[]);}finally{db.close();}
});
test('headless owners do not advertise an identifiable terminal and closed fork views stay unconfirmed',async()=>{
 const s=active(),{db,host,service}=fixture([s]);try{
  host.inv.processes[0].tty=null;assert.equal((await service.decorate([s]))[0].nativeActions!.open.enabled,false);
  await service.act(s,'fork',randomUUID());host.inv.panes[0].dead=true;
  const state=(await service.decorate([s]))[0].nativeActions!.latestFork!;assert.equal(state.nativeId,null);assert.equal(state.viewClosed,true);
 }finally{db.close();}
});
