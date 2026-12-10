import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtempSync,mkdirSync,writeFileSync,rmSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {BoardStore} from '../server/store';
import {ArtifactStore} from '../server/artifacts';
import {enqueueSourceTutorEvent} from '../server/artifact-tutor-event';
import {PersonalAgentRuntime} from '../server/personal-agent-runtime';
import type {PersonalEvent} from '../shared/personal-agents';
const exec=promisify(execFile);

function fixture(withTutor=true){
  const root=mkdtempSync(join(tmpdir(),'source-event-')),config={sessionRoots:[],personal:{learningRoot:join(root,'learning')}};
  writeFileSync(join(root,'config.json'),JSON.stringify(config));
  const db=new BoardStore(join(root,'board.sqlite')),runtime={home:root,dataDir:root,port:47831,demo:true,config},store=new ArtifactStore(db.db,runtime);
  const calls:PersonalEvent[][]=[];
  const agents=withTutor?new PersonalAgentRuntime(db.db,[{role:'tutor',directory:join(root,'learning','tutor')}],async input=>{
    calls.push(input.events);return {nativeId:input.nativeId,text:'Synthetic receipt.',cost:0};
  },{enabled:true,autoPump:false}):null;
  async function cli(...args:string[]){
    const result=await exec(process.execPath,['--import','tsx',resolve('scripts/artifacts.ts'),...args],
      {env:{...process.env,MASTER_BOARD_DATA_DIR:root,MASTER_BOARD_DEMO:'1'}});
    return JSON.parse(result.stdout);
  }
  function input(text:string){
    const sha256=createHash('sha256').update(text).digest('hex'),bundle=join(root,'input',sha256);mkdirSync(join(bundle,'versions'),{recursive:true});
    const file=`versions/${sha256}.txt`;writeFileSync(join(bundle,file),text);
    const manifest={schema:'master-board.artifact/1',id:'policy',title:'Policy',kind:'research',summary:'Synthetic.',creator:null,links:[],conceptIds:[],questions:[],
      externalUrl:'https://example.test/policy',origin:{kind:'external',url:'https://example.test/policy'},project:'learning',purpose:'teach',source:{key:'policy-key',sha256,file}};
    const path=join(root,sha256+'.json');writeFileSync(path,JSON.stringify(manifest));return {manifest,bundle,path};
  }
  return {root,db,store,agents,calls,cli,input,async close(){await agents?.shutdown();db.close();rmSync(root,{recursive:true,force:true});}};
}

test('the real CLI queues one event per artifact revision across concurrent retries and completed delivery',async()=>{
  const f=fixture();try{
    const a=f.input('Keep for 7 days.'),b=f.input('Keep for 30 days.');
    const first=await f.cli('register',a.path,'--bundle',a.bundle,'--original');
    assert.equal(f.agents!.snapshot('tutor').events.length,0,'Register does not implicitly enqueue');
    const args=['tutor-event','--kind','source-added','--artifact','policy','--source-key','policy-key'];
    const [one,two]=await Promise.all([f.cli(...args),f.cli(...args)]);
    assert.equal(one.event.id,two.event.id);assert.equal(one.event.type,'source-added');assert.equal(one.event.role,'tutor');
    assert.equal(one.event.payload.revision,first.artifact.revision);assert.equal(one.event.payload.sha256,a.manifest.source.sha256);
    assert.equal(f.agents!.snapshot('tutor').events.length,1);assert.equal(f.calls.length,0,'CLI only queues; it cannot start a provider');
    await f.agents!.pump('tutor');assert.equal(f.calls.length,1);assert.equal(f.calls[0][0].id,one.event.id);
    const retry=await f.cli(...args);assert.equal(retry.event.id,one.event.id);assert.equal(retry.event.state,'completed');
    await f.agents!.pump('tutor');assert.equal(f.calls.length,1);
    const second=await f.cli('register',b.path,'--bundle',b.bundle,'--original','--expected',first.artifact.revision);
    const updated=await f.cli(...args);assert.notEqual(updated.event.id,one.event.id);assert.equal(updated.event.payload.revision,second.artifact.revision);
    assert.equal(f.agents!.snapshot('tutor').events.length,2);
  }finally{await f.close();}
});

test('invalid source identity, missing originals and unsupported event kinds never enqueue',async()=>{
  const f=fixture();try{
    const a=f.input('A'),registered=f.store.register(a.manifest,a.bundle).artifact;
    await assert.rejects(f.cli('tutor-event','--kind','source-added','--artifact','policy','--source-key','wrong'),/ARTIFACT_EVENT_SOURCE_MISMATCH/);
    await assert.rejects(f.cli('tutor-event','--kind','evidence','--artifact','policy','--source-key','policy-key'),/Use tutor-event/);
    await assert.rejects(f.cli('tutor-event','--kind','source-added','--artifact','missing','--source-key','policy-key'),/ARTIFACT_NOT_FOUND/);
    rmSync(join(f.root,'artifacts','bundles','policy',registered.revision,a.manifest.source.file));
    assert.throws(()=>enqueueSourceTutorEvent(f.store,'policy','policy-key'),/ARTIFACT_CITATION_CONTENT_UNAVAILABLE/);
    assert.equal(f.agents!.snapshot('tutor').events.length,0);
  }finally{await f.close();}
});

test('an unavailable Tutor queue is reported without creating a role or a second queue',async()=>{
  const f=fixture(false);try{
    const a=f.input('A');f.store.register(a.manifest,a.bundle);
    assert.throws(()=>enqueueSourceTutorEvent(f.store,'policy','policy-key'),/TUTOR_EVENT_QUEUE_UNAVAILABLE/);
    assert.equal(f.db.db.prepare("SELECT name FROM sqlite_master WHERE name='personal_agent_events'").get(),undefined);
    assert.equal(f.store.summary('policy').source?.sha256,a.manifest.source.sha256);
  }finally{await f.close();}
});
