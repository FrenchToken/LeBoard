import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,symlink,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {NativeApps} from '../server/native-apps';
import {AttentionStore} from '../server/attention';
import {decideOwnership,ownedProcessTree} from '../server/native-ownership';
import {parseProcesses} from '../server/terminal-host';
import {BoardStore} from '../server/store';
import {BoardService} from '../server/service';
import {createApi} from '../server/app';

test('pin metadata uses the exact Claude CLI mapping and excludes archived, remote and symlinked entries',async()=>{
  const home=await mkdtemp(join(tmpdir(),'native-pins-')),a=randomUUID(),b=randomUUID(),c=randomUUID();
  try{
    await mkdir(join(home,'.codex'));await writeFile(join(home,'.codex/.codex-global-state.json'),JSON.stringify({'pinned-thread-ids':[a,a,'not-a-thread'],'thread-titles':{titles:{[a]:'Codex example'}}}));
    const folder=join(home,'Library/Application Support/Claude/claude-code-sessions',randomUUID(),randomUUID());await mkdir(folder,{recursive:true});
    const desktop=randomUUID();await writeFile(join(folder,`local_${desktop}.json`),JSON.stringify({sessionId:'local_'+desktop,cliSessionId:b,title:'Claude example',cwd:'/synthetic',isStarred:true,remoteMcpServersConfig:{private:'must not leave'}}));
    for(const extra of [{isArchived:true},{sshConfig:{host:'remote'}},{cliSessionId:'invalid'}])await writeFile(join(folder,`local_${randomUUID()}.json`),JSON.stringify({sessionId:'local_'+randomUUID(),cliSessionId:c,title:'Excluded',isStarred:true,...extra}));
    const outside=join(home,'outside.json');await writeFile(outside,JSON.stringify({sessionId:'local_'+c,cliSessionId:c,isStarred:true}));await symlink(outside,join(folder,`local_${c}.json`));
    const apps=new NativeApps(home),snapshot=await apps.pins();
    assert.deepEqual(snapshot.pins.map(p=>p.id),['codex:'+a,'claude:'+b]);
    assert.equal(snapshot.pins[1].desktopId,'local_'+desktop);assert.notEqual(snapshot.pins[1].desktopId,'local_'+b);
    assert.doesNotMatch(JSON.stringify(snapshot),/must not leave|remoteMcpServersConfig/);
    assert.equal((await apps.desktop(b))?.nativeId,b);
    await rm(join(home,'.codex/.codex-global-state.json'));assert.equal((await apps.pins()).sources.find(s=>s.provider==='codex')?.available,false);
  }finally{await rm(home,{recursive:true,force:true});}
});

test('pin import is idempotent and preserves Board names, promotion, archive and unrelated pins',()=>{
  const db=new DatabaseSync(':memory:'),store=new AttentionStore(db),ids=Array.from({length:4},()=>`claude:${randomUUID()}`);
  try{
    db.prepare('INSERT INTO agent_preferences(id,archived_at,title_override,pinned,promoted,revision) VALUES(?,NULL,?,0,1,1)').run(ids[0],'Personal name');
    db.prepare('INSERT INTO agent_preferences(id,archived_at,pinned,revision) VALUES(?,?,0,1)').run(ids[1],new Date().toISOString());
    db.prepare('INSERT INTO agent_preferences(id,archived_at,pinned,revision) VALUES(?,NULL,1,1)').run(ids[2]);
    const snapshot={observedAt:new Date().toISOString(),sources:[{provider:'claude' as const,available:true,count:3,reason:null}],pins:[ids[0],ids[1],ids[3]].map(id=>({id,provider:'claude' as const,nativeId:id.slice(7),desktopId:null,title:'Native name',directory:null}))};
    const request=randomUUID(),result=store.importPins(snapshot,request);assert.deepEqual(result.imported,[ids[0],ids[3]]);assert.deepEqual(result.skippedArchived,[ids[1]]);
    const row=db.prepare('SELECT * FROM agent_preferences WHERE id=?').get(ids[0]) as any;assert.equal(row.title_override,'Personal name');assert.equal(row.promoted,1);
    assert.equal((db.prepare('SELECT pinned FROM agent_preferences WHERE id=?').get(ids[2]) as any).pinned,1);
    db.prepare('UPDATE agent_preferences SET pinned=0 WHERE id=?').run(ids[0]);
    assert.deepEqual(store.importPins(snapshot,request),result);assert.equal((db.prepare('SELECT pinned FROM agent_preferences WHERE id=?').get(ids[0]) as any).pinned,0,'Retry cannot override a later explicit unpin');
  }finally{db.close();}
});

test('a desktop SDK process blocks competing writers even when the native CLI registry is empty',()=>{
  const id=randomUUID(),pid=process.pid;
  const processes={available:true,processes:[{pid,sessionId:id,surface:'desktop' as const,uncertain:false}]};
  assert.equal(decideOwnership('claude',id,[],true,processes,new Set()).owner,'desktop');
  assert.equal(decideOwnership('claude',id,[],true,processes,new Set([pid])).owner,'board');
  assert.equal(decideOwnership('claude',id,[],true,{available:false,processes:[]},new Set()).owner,'unknown');
  assert.equal(decideOwnership('claude',id,[],true,{available:true,processes:[{pid,sessionId:null,surface:'terminal',uncertain:true}]},new Set()).owner,'unknown');
  assert.equal(decideOwnership('codex',id,[{provider:'codex',nativeId:id,presence:{status:'open',pid,source:'Native writer lock',observedAt:new Date().toISOString(),startedAt:null,surface:'desktop'}}],true,{available:true,processes:[]},new Set()).owner,'desktop');
});

test('a native writer below the owned npm launcher is owned, but a sibling app is not',()=>{
  const processes=parseProcesses('100 1 ?? board\n101 100 ?? node\n102 101 ?? codex\n103 102 ?? tool\n200 1 ?? Desktop\n201 200 ?? codex\n');
  const owned=ownedProcessTree(processes,new Set([101]));
  assert.deepEqual([...owned],[101,102,103]);
  const id=randomUUID();
  const session=(pid:number)=>({provider:'codex' as const,nativeId:id,presence:{status:'open' as const,pid,source:'Native writer lock',observedAt:new Date().toISOString(),startedAt:null,surface:'desktop' as const}});
  assert.equal(decideOwnership('codex',id,[session(102)],true,{available:true,processes:[]},owned).owner,'board');
  assert.equal(decideOwnership('codex',id,[session(102),session(201)],true,{available:true,processes:[]},owned).owner,'desktop');
  assert.deepEqual([...ownedProcessTree(processes,new Set([999]))],[],'An exited launcher cannot claim orphan processes');
});


test('demo app metadata stops before resolving a home path or invoking provider readers',async t=>{
  const apps=new NativeApps('/unused',true);let homeReads=0;
  Object.defineProperty(apps,'home',{get:()=>{homeReads++;throw Error('Demo must not access the native home');}});
  assert.deepEqual(await apps.codex(),[]);assert.deepEqual(await apps.claude(),[]);assert.equal(await apps.desktop(randomUUID()),null);
  const codex=t.mock.method(apps,'codex'),claude=t.mock.method(apps,'claude');
  const snapshot=await apps.pins();assert.deepEqual(snapshot.pins,[]);
  assert.deepEqual(snapshot.sources,[{provider:'codex',available:false,count:0,reason:'NATIVE_DEMO'},{provider:'claude',available:false,count:0,reason:'NATIVE_DEMO'}]);
  assert.equal(homeReads,0);assert.equal(codex.mock.callCount(),0);assert.equal(claude.mock.callCount(),0);
});

test('HTTP preview and import exclude app canaries in demo; the same fixture remains readable outside demo',async t=>{
  const home=await mkdtemp(join(tmpdir(),'native-pins-demo-')),codexId=randomUUID(),claudeId=randomUUID(),desktopId=randomUUID();
  const folder=join(home,'Library/Application Support/Claude/claude-code-sessions',randomUUID(),randomUUID());
  await mkdir(folder,{recursive:true});await mkdir(join(home,'.codex'));
  await writeFile(join(home,'.codex/.codex-global-state.json'),JSON.stringify({'pinned-thread-ids':[codexId],'thread-titles':{titles:{[codexId]:'PRIVATE_CODEX_PIN_CANARY'}}}));
  await writeFile(join(folder,'local_'+desktopId+'.json'),JSON.stringify({sessionId:'local_'+desktopId,cliSessionId:claudeId,title:'PRIVATE_CLAUDE_STAR_CANARY',cwd:home,isStarred:true}));
  try{for(const demo of [true,false]){
    const dataDir=join(home,demo?'demo-data':'local-data');await mkdir(dataDir);
    const store=new BoardStore(join(dataDir,'board.sqlite')),service=new BoardService({home,dataDir,demo,port:47831,config:{sessionRoots:[]}},store),api=createApi(service);
    const codex=t.mock.method(service.nativeApps,'codex'),claude=t.mock.method(service.nativeApps,'claude'),preview=t.mock.method(service.nativeApps,'pins');
    const scan=t.mock.method(service.native,'list',async()=>[]);
    try{
      const before=store.db.prepare('SELECT * FROM agent_preferences').all();
      const response=await api.request('/api/native/pins');assert.equal(response.status,200);const snapshot=await response.json();
      const result=await api.request('/api/native/pins/import',{method:'POST',headers:{Origin:'http://127.0.0.1:47831','X-Master-Board-Action':'local','Content-Type':'application/json'},body:JSON.stringify({requestId:randomUUID(),providers:['codex','claude']})});
      if(demo){
        assert.deepEqual(snapshot.pins,[]);assert.ok(snapshot.sources.every((s:any)=>!s.available&&s.count===0&&s.reason==='NATIVE_DEMO'));
        assert.ok(!JSON.stringify(snapshot).includes('CANARY'));assert.equal(result.status,409);assert.equal((await result.json()).code,'NATIVE_DEMO');
        assert.equal(preview.mock.callCount(),1,'the import guard runs before a second preview');
        assert.equal(codex.mock.callCount(),0);assert.equal(claude.mock.callCount(),0);assert.equal(scan.mock.callCount(),0);
        assert.deepEqual(store.db.prepare('SELECT * FROM agent_preferences').all(),before);
        assert.equal(store.db.prepare("SELECT count(*) n FROM sqlite_master WHERE name='native_pin_imports'").get()!.n,0);
      }else{
        assert.deepEqual(snapshot.pins.map((p:any)=>p.id),['codex:'+codexId,'claude:'+claudeId]);assert.ok(JSON.stringify(snapshot).includes('PRIVATE_CODEX_PIN_CANARY'));
        assert.equal(result.status,200);assert.deepEqual((await result.json()).imported,['codex:'+codexId,'claude:'+claudeId]);
        assert.equal(codex.mock.callCount(),2);assert.equal(claude.mock.callCount(),2);assert.equal(scan.mock.callCount(),1);
      }
    }finally{
      service.inputDelivery.stop();service.workflowSettings.stop();await Promise.allSettled([service.personalAgents.shutdown(),service.personalReaderJobs.shutdown(),service.personalAgentInputs.shutdown(),service.nativeChat.shutdown(),service.companion.shutdown(),service.coordination.shutdown(),service.continuations.shutdown()]);store.close();
    }
  }}finally{await rm(home,{recursive:true,force:true});}
});
