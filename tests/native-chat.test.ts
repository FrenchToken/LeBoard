import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,appendFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {NativeApps} from '../server/native-apps';
import {NativeChat,historyRevision,type NativeChatDeps} from '../server/native-chat';
import type {NativeDriver} from '../server/native-chat-drivers';
import type {AgentSession} from '../shared/contracts';
import type {Ownership} from '../server/native-ownership';
import type {TerminalHost} from '../server/terminal-host';
import {CompanionStore} from '../server/companion-store';

const until=async(check:()=>boolean|Promise<boolean>)=>{for(let i=0;i<200;i++){if(await check())return;await new Promise(r=>setTimeout(r,10));}assert.ok(await check());};
async function fixture(driver:NativeDriver,extra:Partial<NativeChatDeps>={},host?:TerminalHost,provider:'claude'|'codex'='claude'){
  const root=await mkdtemp(join(tmpdir(),'native-chat-')),path=join(root,'session.jsonl'),nativeId=randomUUID(),id=provider+':'+nativeId,db=new DatabaseSync(':memory:');await writeFile(path,'{"type":"user","text":"Earlier native context"}\n');
  const session={id,nativeId,provider,directory:root,title:'Existing conversation',spawnedBy:null} as AgentSession;
  let owner:Ownership['owner']='none',opens=0;
  const runtime={home:root,dataDir:root,demo:false,port:47831,config:{sessionRoots:[]}};
  const chat=new NativeChat(db,runtime,new NativeApps(root),{
    reference:async selected=>selected===id?{session,path}:null,settings:async()=>({sandbox:'read-only',claudePermission:'default'}),
    owner:async(_provider,_native,pids)=>({owner:owner==='none'&&pids.size?'board':owner,reason:owner==='none'?null:'NATIVE_OWNED_ELSEWHERE',pids:[...pids]}),
    openTerminal:async()=>{opens++;return {outcome:'opened',code:'NATIVE_OPENED'};},retained:()=>{},blocked:()=>false,...extra,
  },driver,host);
  return {root,path,nativeId,id,session,chat,db,setOwner:(value:Ownership['owner'])=>{owner=value;},opens:()=>opens,close:async()=>{await chat.shutdown();db.close();await rm(root,{recursive:true,force:true});}};
}

test('an answer collected during async preparation never enters the native queue or starts a turn', async () => {
  let calls = 0, entered!: () => void, release!: () => void, wanted = true;
  const preparing = new Promise<void>(done => { entered = done; }), gate = new Promise<void>(done => { release = done; });
  const f = await fixture(async () => { calls++;return { status: 'completed' }; });
  try {
    (f.chat as any).attachments.resolve = async () => { entered();await gate;return []; };
    const requestId = randomUUID(), pending = f.chat.acceptAnswer(f.id, { requestId, text: 'Synthetic answer' }, null, () => wanted);
    await preparing;wanted = false;release();await pending;
    assert.equal(f.chat.knows(f.id, requestId), false);assert.equal(calls, 0);
    assert.equal(f.db.prepare('SELECT count(*) AS n FROM native_chat_turns').get()!.n, 0);
  } finally { release();await f.close(); }
});

for(const provider of ['claude','codex'] as const)test(`idle ${provider} assistant opens the original session while active turns and generic activation stay protected`,async()=>{
  let models=0;
  const f=await fixture(async()=>{models++;return {status:'completed'};},{blocked:()=>true,openBlockReason:()=>f.chat.execution.companionConflict(provider,f.nativeId)},undefined,provider);
  try{
    const store=new CompanionStore(f.db),first=store.create({requestId:randomUUID(),provider,text:'Synthetic assistant',context:null});store.native(first.turn.id,f.nativeId);
    assert.equal((await f.chat.snapshot(f.id)).destinations.iterm.enabled,false);
    await assert.rejects(f.chat.open(f.id,{requestId:randomUUID(),target:'iterm',when:'now'}),/NATIVE_BUSY/);
    store.finish(first.turn.id,'completed');
    const ready=await f.chat.snapshot(f.id);assert.equal(ready.destinations.iterm.enabled,true);assert.equal(ready.canActivate,false);
    const input={requestId:randomUUID(),target:'iterm',when:'now'};
    assert.equal((await f.chat.open(f.id,input)).outcome,'opened');assert.equal((await f.chat.open(f.id,input)).outcome,'opened');
    assert.equal(f.opens(),1);assert.equal(models,0);assert.equal(store.get(first.conversation.id).nativeId,f.nativeId);
    assert.equal(store.get(first.conversation.id).segments.length,1);
  }finally{await f.close();}
});

test('an assistant turn started after the opening snapshot wins admission before any launch',async()=>{
  let store:CompanionStore,conversationId:string,segmentId:string;
  const f=await fixture(async()=>({status:'completed'}),{
    blocked:()=>true,openBlockReason:()=>f.chat.execution.companionConflict('claude',f.nativeId),
    prepareOpen:async()=>{store.begin(conversationId,{requestId:randomUUID(),provider:'claude',text:'Concurrent request',context:null,expectedSegmentId:segmentId});},
  });
  try{
    store=new CompanionStore(f.db);const first=store.create({requestId:randomUUID(),provider:'claude',text:'Earlier request',context:null});conversationId=first.conversation.id;segmentId=first.turn.segmentId;store.native(first.turn.id,f.nativeId);store.finish(first.turn.id,'completed');
    const receipt=await f.chat.open(f.id,{requestId:randomUUID(),target:'iterm',when:'now'});
    assert.equal(receipt.outcome,'refused');assert.equal(receipt.code,'NATIVE_BUSY');assert.equal(f.opens(),0);
  }finally{await f.close();}
});

test('a pending native open blocks a competing assistant send and a lost acknowledgement stays blocked',async()=>{
  let entered=false,release!:()=>void;const gate=new Promise<void>(resolve=>{release=resolve;});
  const f=await fixture(async()=>({status:'completed'}),{blocked:()=>true,openBlockReason:()=>null,openTerminal:async()=>{entered=true;await gate;throw Error('Acknowledgement lost');}});
  try{
    const store=new CompanionStore(f.db),first=store.create({requestId:randomUUID(),provider:'claude',text:'Earlier request',context:null});store.native(first.turn.id,f.nativeId);store.finish(first.turn.id,'completed');
    const send={requestId:randomUUID(),provider:'claude' as const,text:'Concurrent request',context:null,expectedSegmentId:first.turn.segmentId};
    const opening=f.chat.open(f.id,{requestId:randomUUID(),target:'iterm',when:'now'});await until(()=>entered);
    assert.throws(()=>store.begin(first.conversation.id,send),/COMPANION_NATIVE_BUSY/);release();assert.equal((await opening).outcome,'uncertain');
    assert.throws(()=>store.begin(first.conversation.id,send),/COMPANION_NATIVE_BUSY/);assert.equal(store.detail(first.conversation.id).turns.length,1);
  }finally{release();await f.close();}
});

test('a missing directory disables idle resumes but does not prevent showing a known Desktop owner',async()=>{
  const f=await fixture(async()=>({status:'completed'}),{}, {showClaude:async()=>{}} as unknown as TerminalHost);
  try{
    await mkdir(join(f.root,'Applications/Claude.app'),{recursive:true});f.session.directory=join(f.root,'missing');
    const state=await f.chat.snapshot(f.id);assert.equal(state.destinations.iterm.enabled,false);assert.equal(state.destinations.desktop.enabled,false);assert.equal(state.destinations.desktop.reason,'NATIVE_DIRECTORY_MISSING');
    f.chat.apps.desktop=async()=>({id:f.id,provider:'claude',nativeId:f.nativeId,desktopId:'local_'+randomUUID(),title:'Fixture',directory:f.root,pinned:false,archived:false,local:true,model:null,effort:null,permissionMode:null,modifiedAt:1});f.setOwner('desktop');
    assert.equal((await f.chat.snapshot(f.id)).destinations.desktop.enabled,true);
    assert.equal((await f.chat.open(f.id,{requestId:randomUUID(),target:'desktop',when:'now'})).outcome,'shown');
  }finally{await f.close();}
});

test('regular native chat requires activation, keeps the ID, and deduplicates a lost send acknowledgement',async()=>{
  let calls=0,release!:()=>void;const gate=new Promise<void>(resolve=>{release=resolve;});
  const f=await fixture(async input=>{calls++;input.onPid(process.pid);assert.equal(input.nativeId,f.nativeId);input.onText('Visible native reply');await gate;await appendFile(f.path,'{"type":"assistant","text":"Visible native reply"}\n');return {status:'completed'};});
  try{
    const version=await historyRevision(f.path),input={requestId:randomUUID(),text:'Continue this conversation',expectedHistoryRevision:version};
    await assert.rejects(f.chat.send(f.id,input),/NATIVE_ACTIVATE_REQUIRED/);
    await f.chat.activate(f.id,randomUUID());
    const first=await f.chat.send(f.id,input);await until(()=>calls===1);
    assert.equal(f.chat.workObservations()[0].state,'working');assert.equal(f.chat.workObservations()[0].evidence.ref,first.id);
    assert.equal((await f.chat.send(f.id,input)).id,first.id);assert.equal(calls,1);
    await assert.rejects(f.chat.send(f.id,{...input,text:'Different message'}),/NATIVE_REQUEST_CONFLICT/);
    release();await until(async()=>!((await f.chat.snapshot(f.id)).canStop));
    const state=await f.chat.snapshot(f.id);assert.equal(state.turn?.status,'completed');assert.equal(state.turn?.reply,'Visible native reply');assert.notEqual(state.historyRevision,version);
    assert.deepEqual(f.chat.workObservations(),[]);
  }finally{release();await f.close();}
});

test('a Board role chat loads its role permission file and a regular chat does not',async()=>{
  const seen:(string|null|undefined)[]=[];
  for(const role of [true,false]){
    const f=await fixture(async input=>{seen.push(input.roleSettingsPath);input.onPid(process.pid);return {status:'completed'};},role?{roleSettings:()=>'/learning/coach/settings.json'}:{});
    try{
      const version=await historyRevision(f.path);await f.chat.activate(f.id,randomUUID());
      await f.chat.send(f.id,{requestId:randomUUID(),text:'Run git status',expectedHistoryRevision:version});
      await until(()=>seen.length===(role?1:2));await until(async()=>!((await f.chat.snapshot(f.id)).canStop));
    }finally{await f.close();}
  }
  assert.deepEqual(seen,['/learning/coach/settings.json',null]);
});

test('an external owner and changed native history block a resume without starting a model',async()=>{
  let calls=0;const f=await fixture(async()=>{calls++;return {status:'completed'};});
  try{
    f.setOwner('terminal');const state=await f.chat.snapshot(f.id);assert.equal(state.canActivate,false);await assert.rejects(f.chat.activate(f.id,randomUUID()),/NATIVE_OWNED_ELSEWHERE/);
    // Claude Desktop open is still this thread: you can write. A direct send closes nothing, and nothing starts.
    f.setOwner('desktop');const held=await f.chat.snapshot(f.id);assert.equal(held.canActivate,true);
    const open=await f.chat.activate(f.id,randomUUID());await assert.rejects(f.chat.send(f.id,{requestId:randomUUID(),text:'Hello',expectedHistoryRevision:open.historyRevision}),/NATIVE_HELD_IN_CLAUDE/);assert.equal(calls,0);
    f.setOwner('none');const ready=await f.chat.activate(f.id,randomUUID());await appendFile(f.path,'{"type":"user","text":"Outside edit"}\n');
    await assert.rejects(f.chat.send(f.id,{requestId:randomUUID(),text:'A stale send',expectedHistoryRevision:ready.historyRevision}),/NATIVE_HISTORY_CHANGED/);assert.equal(calls,0);
  }finally{await f.close();}
});

test('native approvals stay pending and only their exact turn and prompt can resolve them',async()=>{
  let answer:any;const f=await fixture(async input=>{input.onPid(process.pid);answer=await input.ask({kind:'approval',title:'Write the fixture',detail:'One local file',toolName:'Write',questions:[],schema:null,url:null,decisions:['allow','deny','cancel']},input.signal);return {status:input.signal.aborted?'interrupted':'completed'};});
  try{
    const ready=await f.chat.activate(f.id,randomUUID());const turn=await f.chat.send(f.id,{requestId:randomUUID(),text:'Run one step',expectedHistoryRevision:ready.historyRevision});
    await until(async()=>(await f.chat.snapshot(f.id)).prompts.length===1);const prompt=(await f.chat.snapshot(f.id)).prompts[0];assert.equal(answer,undefined);
    await assert.rejects(f.chat.answer(f.id,{requestId:randomUUID(),turnId:randomUUID(),promptId:prompt.id,decision:'allow'}),/NATIVE_PROMPT_EXPIRED/);
    const input={requestId:randomUUID(),turnId:turn.id,promptId:prompt.id,decision:'deny'};await f.chat.answer(f.id,input);await until(()=>answer!==undefined);const received=()=>answer;assert.equal(received().decision,'deny');
    await f.chat.answer(f.id,input);await until(async()=>(await f.chat.snapshot(f.id)).turn?.status==='completed');
    assert.equal((await f.chat.snapshot(f.id)).prompts.length,0);
  }finally{await f.close();}
});

test('handoff waits for the native turn to release; stopping affects only the owned turn',async()=>{
  let released=false;const f=await fixture(async input=>{input.onPid(process.pid);await new Promise<void>(resolve=>input.signal.addEventListener('abort',()=>resolve(),{once:true}));released=true;return {status:'interrupted'};});
  try{
    const ready=await f.chat.activate(f.id,randomUUID());await f.chat.send(f.id,{requestId:randomUUID(),text:'Wait',expectedHistoryRevision:ready.historyRevision});await until(async()=>(await f.chat.snapshot(f.id)).turn?.status==='running');
    const request={requestId:randomUUID(),target:'iterm',when:'after-turn'};assert.equal((await f.chat.open(f.id,request)).outcome,'queued');assert.equal(f.opens(),0);assert.equal(released,false);
    const state=await f.chat.snapshot(f.id);await f.chat.stop(f.id,state.turn!.id,randomUUID());await until(()=>f.opens()===1);assert.equal(released,true);assert.equal((await f.chat.snapshot(f.id)).activated,false);
    assert.equal((await f.chat.open(f.id,request)).outcome,'opened');assert.equal(f.opens(),1);
  }finally{await f.close();}
});

test('showing a Claude desktop owner uses its recorded desktop ID without starting another writer',async()=>{
  const shown:unknown[][]=[];let turns=0;
  const host={showClaude:async(...args:unknown[])=>{shown.push(args);}} as unknown as TerminalHost;
  const f=await fixture(async()=>{turns++;return {status:'completed'};},{},host);
  try{
    await mkdir(join(f.root,'Applications/Claude.app'),{recursive:true});
    const desktopId='local_'+randomUUID();
    f.chat.apps.desktop=async()=>({id:f.id,provider:'claude',nativeId:f.nativeId,desktopId,title:'Fixture',directory:f.root,pinned:false,archived:false,local:true,model:null,effort:null,permissionMode:null,modifiedAt:1});
    f.setOwner('desktop');
    const state=await f.chat.snapshot(f.id);assert.equal(state.canActivate,true);assert.equal(state.destinations.desktop.kind,'show');
    const input={requestId:randomUUID(),target:'desktop',when:'now'};
    assert.equal((await f.chat.open(f.id,input)).outcome,'shown');
    assert.equal((await f.chat.open(f.id,input)).outcome,'shown');
    assert.deepEqual(shown,[[f.nativeId,f.root,true]]);assert.equal(turns,0);
    f.chat.apps.desktop=async()=>null;
    assert.equal((await f.chat.snapshot(f.id)).destinations.desktop.enabled,false);
    await assert.rejects(f.chat.open(f.id,{...input,requestId:randomUUID()}),/NATIVE_ID_MISSING/);
    assert.equal(shown.length,1);
  }finally{await f.close();}
});

test('#279 (#335: only on "Send to Desktop"): a message for the open Desktop chat goes through its inbox, not to a second process',async()=>{
  let calls=0;const posted:{id:string;text:string}[]=[];let held=true;
  const f=await fixture(async()=>{calls++;return {status:'completed'};},{desktopInbox:{held:async()=>held,post:async(id,text)=>{posted.push({id,text});return {ok:true};}}});
  try{
    f.setOwner('desktop');
    assert.equal((await f.chat.snapshot(f.id)).canSendToDesktop,true,'the explicit choice is offered while Desktop holds the chat');
    const requestId=randomUUID();await f.chat.dispatch(f.id,{requestId,text:'Hello from the Board page',delivery:'desktop'});
    await until(()=>posted.length===1);
    assert.equal(posted[0].id,f.id);assert.match(posted[0].text,/^\[Master Board · Owner wrote this on the Board page of this chat\]\nHello from the Board page$/);
    const state=await f.chat.snapshot(f.id);assert.deepEqual(state.queue,[],'it left the queue: nothing waits for the chat to be free');assert.equal(calls,0,'no Board process ran');
    // A picture keeps the old way (text only through the inbox); a chat no longer open in Desktop runs as before.
    held=false;await f.chat.dispatch(f.id,{requestId:randomUUID(),text:'Second',delivery:'desktop'});
    await until(async()=>(await f.chat.snapshot(f.id)).queueHold==='NATIVE_DESKTOP_INBOX_FAILED');assert.equal(posted.length,1);assert.equal(calls,0,'an explicit Desktop send never becomes a Board turn by itself');
  }finally{await f.close();}
});

test('#321: a message handed to the Desktop inbox follows the transcript: delivered, then working, then replied',async()=>{
  const posted:string[]=[];
  const f=await fixture(async()=>({status:'completed'}),{desktopInbox:{held:async()=>true,post:async(_id,text)=>{posted.push(text);return {ok:true};}}});
  try{
    f.setOwner('desktop');
    const requestId=randomUUID();await f.chat.dispatch(f.id,{requestId,text:'Hello Coach',delivery:'desktop'});
    await until(()=>posted.length===1);
    let state=await f.chat.snapshot(f.id);
    assert.equal(state.turn,null);assert.deepEqual(state.queue,[]);
    assert.equal(state.deliveries?.length,1);assert.equal(state.deliveries![0].requestId,requestId);assert.equal(state.deliveries![0].state,'delivered');
    const at=new Date().toISOString();
    await appendFile(f.path,JSON.stringify({type:'user',isMeta:true,origin:{kind:'peer',from:'unknown'},promptSource:'system',timestamp:at,uuid:randomUUID(),message:{role:'user',content:`Another Claude session sent a message:\n${posted[0]}`}})+'\n');
    state=await f.chat.snapshot(f.id);assert.equal(state.deliveries![0].state,'working');
    await appendFile(f.path,JSON.stringify({type:'assistant',timestamp:at,uuid:randomUUID(),message:{role:'assistant',stop_reason:'tool_use',content:[{type:'tool_use',name:'Bash',input:{}}]}})+'\n');
    state=await f.chat.snapshot(f.id);assert.equal(state.deliveries![0].state,'working','a tool call does not end the turn');
    const end=new Date().toISOString();
    await appendFile(f.path,JSON.stringify({type:'assistant',timestamp:end,uuid:randomUUID(),message:{role:'assistant',stop_reason:'end_turn',content:[{type:'text',text:'Done.'}]}})+'\n');
    state=await f.chat.snapshot(f.id);assert.equal(state.deliveries![0].state,'replied');assert.equal(state.deliveries![0].replyAt,end);
  }finally{await f.close();}
});
