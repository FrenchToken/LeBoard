import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtemp,mkdir,writeFile,rm,utimes} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {NativeSessions} from '../server/native-sessions';
import {NativeApps} from '../server/native-apps';
import {NativeChat} from '../server/native-chat';
import {mergeClaudePresence,type LocalPresence} from '../server/presence';
import {BoardStore} from '../server/store';
import {BoardService} from '../server/service';
import type {NativeDriver,NativeDriverInput} from '../server/native-chat-drivers';
import type {AgentSession} from '../shared/contracts';

const at='2026-10-01T10:00:00.000Z';
async function fixture(roots=true){
  const home=await mkdtemp(join(tmpdir(),'desktop-fork-'));
  const folder=join(home,'.claude/projects/synthetic'),parent=randomUUID(),fork=randomUUID();
  const parentDirectory=join(home,'parent'),directory=join(home,'fork');
  await Promise.all([mkdir(folder,{recursive:true}),mkdir(parentDirectory),mkdir(directory)]);
  const parentPath=join(folder,parent+'.jsonl'),path=join(folder,fork+'.jsonl');
  const row=(sessionId:string,cwd:string,text:string,gitBranch:string)=>JSON.stringify({type:'user',sessionId,cwd,gitBranch,timestamp:at,message:{role:'user',content:text}})+'\n';
  // The fork's own metadata is beyond discovery's 96 KB head.
  const copied=row(parent,parentDirectory,'Synthetic parent history.','parent-branch').repeat(700);
  const own=row(fork,directory,'Synthetic fork turn.','fork-branch');
  await Promise.all([writeFile(parentPath,row(parent,parentDirectory,'Synthetic original parent.','parent-branch')),writeFile(path,copied+own)]);
  const records=mergeClaudePresence([],[{pid:900001,sessionId:fork,surface:'desktop',uncertain:false}],at);
  const presence={read:async()=>({records,sources:[]})} as unknown as LocalPresence;
  const runtime={home,dataDir:home,port:1,demo:false,config:{sessionRoots:roots?[home]:[]}};
  const native=new NativeSessions(runtime,presence),db=new DatabaseSync(':memory:');
  let turns=0;
  const chat=new NativeChat(db,runtime,new NativeApps(home),{
    reference:id=>native.reference(id),settings:async()=>({sandbox:'read-only',claudePermission:'default'}),
    owner:async()=>({owner:'none',reason:null,pids:[]}),blocked:()=>false,retained:()=>{},
    openTerminal:async()=>assert.fail('No terminal may open.'),
  },async input=>{
    turns++;assert.equal(input.nativeId,fork);assert.equal(input.directory,directory);
    return {status:'completed'};
  });
  return {home,runtime,presence,parent,fork,directory,parentDirectory,parentPath,path,copied,own,native,chat,turns:()=>turns,
    close:async()=>{await chat.shutdown();db.close();await rm(home,{recursive:true,force:true});}};
}

for(const configured of [true,false])test(`Desktop presence without cwd keeps the exact transcript folder (${configured?'configured':'on demand'})`,async()=>{
  const f=await fixture(configured);
  try{
    const session=(await f.native.list()).find(s=>s.id==='claude:'+f.fork)!;
    assert.equal(session.directory,f.directory);if(configured)assert.equal(session.branch,'fork-branch');
    assert.equal(session.historyAccess,configured?'configured-root':'on-demand');
    assert.equal(session.presence?.surface,'desktop');
    const snapshot=await f.chat.snapshot(session.id);
    assert.equal(snapshot.reason,null);assert.equal(snapshot.canActivate,true);
    await f.chat.acceptAnswer(session.id,{requestId:randomUUID(),text:'Synthetic saved answer.'},Date.now());
    for(let i=0;i<100&&!f.turns();i++)await new Promise(done=>setTimeout(done,10));
    assert.equal(f.turns(),1);
  }finally{await f.close();}
});

test('parent and fork discovery retain their own files and metadata in either modification order',async()=>{
  const f=await fixture();
  try{
    for(const newer of ['fork','parent']){
      await utimes(f.path,new Date('2026-10-01'),new Date(newer==='fork'?'2026-10-03':'2026-10-01'));
      await utimes(f.parentPath,new Date('2026-10-01'),new Date(newer==='parent'?'2026-10-03':'2026-10-01'));
      await f.native.list(true);
      assert.equal(f.native.known('claude:'+f.parent)?.path,f.parentPath);
      assert.equal(f.native.known('claude:'+f.parent)?.session.directory,f.parentDirectory);
      assert.equal(f.native.known('claude:'+f.parent)?.session.branch,'parent-branch');
      assert.equal(f.native.known('claude:'+f.fork)?.path,f.path);
      assert.equal(f.native.known('claude:'+f.fork)?.session.nativeId,f.fork);
      assert.equal(f.native.known('claude:'+f.fork)?.session.directory,f.directory);
    }
  }finally{await f.close();}
});

test('a fork with no own rows uses inherited cwd without inheriting the parent identity or branch',async()=>{
  const f=await fixture();
  try{
    await writeFile(f.path,f.copied);
    const session=(await f.native.list()).find(s=>s.id==='claude:'+f.fork)!;
    assert.equal(session.nativeId,f.fork);assert.equal(session.directory,f.parentDirectory);assert.equal(session.branch,null);
    assert.equal(f.native.known('claude:'+f.parent)?.path,f.parentPath);
    assert.equal(f.native.known('claude:'+f.fork)?.path,f.path);
  }finally{await f.close();}
});

test('an exact fork outside configured roots reads its own tail, or only inherited cwd before its first turn',async()=>{
  const f=await fixture(false);
  try{
    // Remove process presence too: only the explicit identity authorizes this read.
    (f.native as unknown as {presence:LocalPresence}).presence={read:async()=>({records:[],sources:[]})} as unknown as LocalPresence;
    let ref=await f.native.reference('claude:'+f.fork);
    assert.equal(ref?.path,f.path);assert.equal(ref?.session.directory,f.directory);assert.equal(ref?.session.branch,'fork-branch');
    await writeFile(f.path,f.copied);await f.native.list(true);
    ref=await f.native.reference('claude:'+f.fork);
    assert.equal(ref?.path,f.path);assert.equal(ref?.session.nativeId,f.fork);
    assert.equal(ref?.session.directory,f.parentDirectory);assert.equal(ref?.session.branch,null);
  }finally{await f.close();}
});

test('recovery starts a new discovery pass after an older in-flight pass ends',async()=>{
  const f=await fixture();
  let release!:()=>void,entered!:()=>void;
  const held=new Promise<void>(done=>release=done),started=new Promise<void>(done=>entered=done);
  let reads=0;
  (f.native as unknown as {presence:LocalPresence}).presence={read:async()=>{if(++reads===1){entered();await held;}return {records:[],sources:[]};}} as unknown as LocalPresence;
  try{
    const first=f.native.list();await started;
    const recovery=f.native.rediscover();assert.equal(reads,1);
    release();await Promise.all([first,recovery]);assert.equal(reads,2);
  }finally{release();await f.close();}
});

test('the service refreshes a lost fork folder and delivers the saved card answer to that exact fork',async t=>{
  const f=await fixture(),store=new BoardStore(':memory:');
  const service=new BoardService(f.runtime,store);
  service.inputDelivery.stop();service.workDelivery.stop();
  (service.native as unknown as {presence:LocalPresence}).presence=f.presence;
  t.mock.method(service.bridge,'list',async()=>[]);
  t.mock.method(service.nativeActions,'decorate',async(sessions:AgentSession[])=>sessions);
  const seen:NativeDriverInput[]=[];
  Object.assign((service.nativeChat as any).deps,{
    owner:async()=>({owner:'none',reason:null,pids:[]}),settings:async()=>({sandbox:'read-only',claudePermission:'default'}),
  });
  const driver:NativeDriver=async input=>{seen.push(input);return {status:'completed'};};
  Object.assign(service.nativeChat,{driver});
  let admissions=0,passes=0;
  const accept=service.nativeChat.acceptAnswer.bind(service.nativeChat),discover=service.native.rediscover.bind(service.native);
  t.mock.method(service.nativeChat,'acceptAnswer',async(id:string,input:{requestId:string;text:string},humanAt:number|null)=>{
    if(++admissions===1)service.native.known(id)!.session.directory=null;
    return accept(id,input,humanAt);
  });
  t.mock.method(service.native,'rediscover',async()=>{passes++;await discover();});
  try{
    const caller={sessionId:'claude:'+f.fork,parent:f.fork,toolUseId:'toolu_'+randomUUID(),attribution:'confirmed-transcript' as const};
    const q=service.attention.ask(caller,{requestId:randomUUID(),question:'Keep the synthetic setting?'});
    service.attention.answer(q.id,{requestId:randomUUID(),revision:q.revision,contentHash:q.contentHash,route:'tool-response',text:'Keep the synthetic setting.'});
    await service.questionAnswers.deliver(q.id);
    for(let i=0;i<100&&!seen.length;i++)await new Promise(done=>setTimeout(done,10));
    assert.equal(admissions,2);assert.equal(passes,1);assert.equal(seen.length,1);
    assert.equal(seen[0].nativeId,f.fork);assert.equal(seen[0].directory,f.directory);assert.ok(seen[0].text.includes(q.id));
    assert.ok(service.questionAnswers.read(q.id)?.discoveryRetryAt);
    assert.equal(service.questionAnswers.read(q.id)?.state,'queued');
    assert.equal(service.native.known('claude:'+f.parent)?.path,f.parentPath);
    assert.equal(service.native.known('claude:'+f.fork)?.path,f.path);
  }finally{
    await service.questionAnswers.shutdown();
    service.workflowSettings.stop();service.channel.stop();
    await Promise.all([service.personalAgents.shutdown(),service.personalReaderJobs.shutdown(),service.personalAgentInputs.shutdown(),service.nativeChat.shutdown(),service.companion.shutdown(),service.coordination.shutdown(),service.continuations.shutdown()]);
    store.close();await f.close();
  }
});
