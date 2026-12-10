import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {NativeApps} from '../server/native-apps';
import {NativeChat} from '../server/native-chat';
import {decideOwnership} from '../server/native-ownership';
import {mergeClaudePresence} from '../server/presence';
import {MacTerminalHost} from '../server/terminal-host';
import type {AgentSession} from '../shared/contracts';

const nativeId='11111111-1111-4111-8111-111111111111';
const argvId='22222222-2222-4222-8222-222222222222';
const desktopId='local_33333333-3333-4333-8333-333333333333';

async function fixture(entry=true){
 const root=await mkdtemp(join(tmpdir(),'native-desktop-open-')),path=join(root,'history.jsonl'),id='claude:'+nativeId;
 const folder=join(root,'Library/Application Support/Claude/claude-code-sessions','44444444-4444-4444-8444-444444444444','55555555-5555-4555-8555-555555555555');
 await mkdir(folder,{recursive:true});await mkdir(join(root,'Applications/Claude.app'),{recursive:true});
 await writeFile(path,'{"type":"user","text":"Synthetic history"}\n');
 if(entry)await writeFile(join(folder,desktopId+'.json'),JSON.stringify({cliSessionId:nativeId,sessionId:desktopId,cwd:root,backend:{kind:'local'}}));
 const db=new DatabaseSync(':memory:'),apps=new NativeApps(root),commands:{binary:string;args:string[]}[]=[];
 let owner:'desktop'|'terminal'|'none'|'unknown'='desktop',models=0,terminals=0,failOpen=false;
 const host=new MacTerminalHost(apps,async(binary,args,_timeout,cwd)=>{commands.push({binary,args});if(failOpen)throw Error('Open acknowledgement lost');if(binary==='python3'){assert.equal(cwd,root);return `Opening session ${nativeId} in Claude Desktop`;}return '';});
 const session={id,nativeId,provider:'claude',directory:root,spawnedBy:null} as AgentSession;
 const chat=new NativeChat(db,{home:root,dataDir:root,demo:false,port:47831,config:{sessionRoots:[]}},apps,{
  reference:async selected=>selected===id?{session,path}:null,settings:async()=>({}),retained:()=>{},blocked:()=>false,
  owner:async(provider,selected,owned)=>{
   const processes=owner==='none'||owner==='unknown'?[]:[{pid:process.pid,sessionId:argvId,surface:owner,uncertain:false}];
   const records=mergeClaudePresence(owner==='none'||owner==='unknown'?[]:[{sessionId:nativeId,kind:'interactive',pid:process.pid}],processes,new Date().toISOString());
   return decideOwnership(provider,selected,records.map(r=>({provider:r.provider,nativeId:r.id,presence:r.presence})),owner!=='unknown',{available:owner!=='unknown',processes},owned);
  },
  openTerminal:async()=>{terminals++;throw Error('Unexpected terminal fallback');},
 },async()=>{models++;throw Error('Unexpected model writer');},host);
 return {id,root,folder,chat,commands,setOwner:(value:typeof owner)=>{owner=value;},failOpen:()=>{failOpen=true;},
  assertNoWriter:()=>{assert.equal(models,0);assert.equal(terminals,0);},
  close:async()=>{await chat.shutdown();db.close();await rm(root,{recursive:true,force:true});}};
}

test('a Desktop continuation resolves its provider-recorded prior CLI identity without changing the source history',async()=>{
 const f=await fixture();
 try{
  await writeFile(join(f.folder,desktopId+'.json'),JSON.stringify({cliSessionId:argvId,priorCliSessionIds:[nativeId],sessionId:desktopId,cwd:f.root,backend:{kind:'local'}}));
  const mapped=await f.chat.apps.desktop(nativeId);assert.equal(mapped?.nativeId,argvId);assert.equal(mapped?.desktopId,desktopId);
  const state=await f.chat.snapshot(f.id);assert.equal(state.nativeId,nativeId);assert.equal(state.destinations.desktop.enabled,true);
  assert.equal((await f.chat.open(f.id,{requestId:randomUUID(),target:'desktop',when:'now'})).outcome,'shown');
  assert.deepEqual(f.commands,[{binary:'/usr/bin/open',args:['claude://code/continue?session='+desktopId]}]);f.assertNoWriter();
 }finally{await f.close();}
});

test('two Desktop continuations of the same prior identity remain ambiguous and never launch a guessed session',async()=>{
 const f=await fixture();
 try{
  for(const id of [desktopId,'local_'+randomUUID()])await writeFile(join(f.folder,id+'.json'),JSON.stringify({cliSessionId:randomUUID(),priorCliSessionIds:[nativeId],sessionId:id,cwd:f.root,backend:{kind:'local'}}));
  assert.equal(await f.chat.apps.desktop(nativeId),null);assert.equal((await f.chat.snapshot(f.id)).destinations.desktop.enabled,false);
  await assert.rejects(f.chat.open(f.id,{requestId:randomUUID(),target:'desktop',when:'now'}),/NATIVE_ID_MISSING/);assert.deepEqual(f.commands,[]);f.assertNoWriter();
 }finally{await f.close();}
});

test('an import without the exact native acknowledgement is unconfirmed',async()=>{
 const host=new MacTerminalHost({claude:async()=>[]},async()=> 'Desktop started');
 await assert.rejects(host.showClaude(nativeId,'/synthetic-project'),/NATIVE_OPEN_UNCONFIRMED/);
});

test('divergent registry and argv IDs open the selected Desktop conversation exactly once without a second writer',async()=>{
 const f=await fixture();
 try{
  const state=await f.chat.snapshot(f.id);assert.equal(state.owner,'desktop');assert.equal(state.destinations.desktop.enabled,true);assert.equal(state.destinations.desktop.kind,'show');assert.equal(state.canActivate,true);
  const input={requestId:randomUUID(),target:'desktop',when:'now'};
  const receipt=await f.chat.open(f.id,input);assert.equal(receipt.outcome,'shown');
  assert.deepEqual(f.commands,[{binary:'/usr/bin/open',args:['claude://code/continue?session='+desktopId]}]);
  assert.deepEqual(await f.chat.open(f.id,input),receipt);assert.equal(f.commands.length,1);f.assertNoWriter();
 }finally{await f.close();}
});

test('a stopped session without a Desktop entry imports only after ownership is confirmed absent',async()=>{
 const f=await fixture(false);
 try{
  for(const owner of ['terminal','unknown'] as const){
   f.setOwner(owner);assert.equal((await f.chat.snapshot(f.id)).destinations.desktop.enabled,false);
   await assert.rejects(f.chat.open(f.id,{requestId:randomUUID(),target:'desktop',when:'now'}),/NATIVE_(OWNED_ELSEWHERE|PRESENCE_UNAVAILABLE)/);
   assert.deepEqual(f.commands,[]);
  }
  f.setOwner('none');const receipt=await f.chat.open(f.id,{requestId:randomUUID(),target:'desktop',when:'now'});
  assert.equal(receipt.outcome,'opened');assert.equal(f.commands.length,1);assert.equal(f.commands[0].binary,'python3');assert.match(f.commands[0].args[0],/scripts\/native-desktop\.py$/);assert.equal(f.commands[0].args[1],nativeId);f.assertNoWriter();
 }finally{await f.close();}
});

test('an existing Desktop owner without an exact entry cannot fall back to import or a terminal',async()=>{
 const f=await fixture(false);
 try{
  assert.equal((await f.chat.snapshot(f.id)).destinations.desktop.enabled,false);
  await assert.rejects(f.chat.open(f.id,{requestId:randomUUID(),target:'desktop',when:'now'}),/NATIVE_ID_MISSING/);
  assert.deepEqual(f.commands,[]);f.assertNoWriter();
 }finally{await f.close();}
});

test('a lost Desktop open acknowledgement never retries the request or falls back to a terminal',async()=>{
 const f=await fixture();f.failOpen();
 try{
  const input={requestId:randomUUID(),target:'desktop',when:'now'},receipt=await f.chat.open(f.id,input);
  assert.equal(receipt.outcome,'uncertain');assert.deepEqual(await f.chat.open(f.id,input),receipt);
  assert.equal(f.commands.length,1);assert.equal(f.commands[0].binary,'/usr/bin/open');f.assertNoWriter();
 }finally{await f.close();}
});

test('showing an existing native owner does not change role mode or acknowledge an interrupted role run',async()=>{
 const f=await fixture();
 try{
  const db=f.chat.db;
  db.exec('CREATE TABLE personal_agents(role TEXT PRIMARY KEY,native_id TEXT,payload TEXT);CREATE TABLE personal_agent_runs(id TEXT,role TEXT,status TEXT,payload TEXT)');
  db.prepare('INSERT INTO personal_agents VALUES(?,?,?)').run('coach',nativeId,JSON.stringify({mode:'managed'}));
  db.prepare('INSERT INTO personal_agent_runs VALUES(?,?,?,?)').run(randomUUID(),'coach','uncertain',JSON.stringify({childPid:null}));
  const before=db.prepare('SELECT * FROM personal_agents').get(),run=db.prepare('SELECT * FROM personal_agent_runs').get();
  assert.equal((await f.chat.snapshot(f.id)).destinations.desktop.kind,'show');
  assert.equal((await f.chat.open(f.id,{requestId:randomUUID(),target:'desktop',when:'now'})).outcome,'shown');
  assert.deepEqual(db.prepare('SELECT * FROM personal_agents').get(),before);assert.deepEqual(db.prepare('SELECT * FROM personal_agent_runs').get(),run);
  f.assertNoWriter();
 }finally{await f.close();}
});
