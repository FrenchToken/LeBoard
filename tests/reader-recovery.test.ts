import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { BoardStore } from '../server/store';
import { PersonalAgentRuntime } from '../server/personal-agent-runtime';
import { PersonalReader } from '../server/personal-reader';
import { PersonalReaderJobs, readerExportSummary, ReaderExportError } from '../server/personal-reader-jobs';
import { writeReaderPolicy } from './reader-policy-fixture';
import { readFilteredReaderBatch } from '../server/reader-batch-view';
import { ArtifactStore } from '../server/artifacts';
import type { ReaderJobReceipt } from '../shared/personal-agents';

const sid='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',producer='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const at='2026-10-26T10:00:00Z';
const message={provider:'claude' as const,sessionId:sid,messageIndex:0,messageId:'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
  messageIdKind:'native' as const,sourcePosition:20,at,author:'owner' as const,role:'user' as const,text:'Filtered explanation. [private passage removed]'};
const noRole=async()=>{throw Error('No native Tutor in synthetic tests');};

test('partial export resumes 120 saved packets once, after a second trigger and restart',async()=>{
  const root=mkdtempSync(join(tmpdir(),'reader-recovery-')),data=join(root,'personal-reader'),path=join(root,'board.sqlite');
  mkdirSync(join(data,'exports/v2'),{recursive:true});
  const workPolicy=writeReaderPolicy(data,[{provider:'claude',sessionId:sid,state:'allowed',reason:null}]);
  for(let i=1;i<=120;i++)writeFileSync(join(data,'exports/v2',`${producer}-${i}.json`),JSON.stringify({schema:'master-board.reader-batch/2',filterRevision:'76b8f4e542aedc66126c2a6c315605669297eec8',batch:{batchId:`${producer}:v2:${i}`,messages:[{...message,messageId:'native-'+i}]}}));
  let calls=0,db:BoardStore,agents:PersonalAgentRuntime,reader:PersonalReader,jobs:PersonalReaderJobs;
  const open=()=>{
    db=new BoardStore(path);agents=new PersonalAgentRuntime(db.db,[{role:'tutor',directory:root}],noRole,{enabled:false});
    reader=new PersonalReader(db.db,agents,async input=>{calls++;const {text:_t,role:_r,author:_a,...source}=input.batch.messages[0];return {observations:[{id:'one',nature:'explanation',text:'Synthetic observation.',sources:[source]}]};},{maxCallsPerDay:200});
    jobs=new PersonalReaderJobs(db.db,reader,{enabled:false,dataDirectory:data,sourceRoot:root,since:at});
    Object.defineProperty(jobs,'export',{value:async()=>readerExportSummary(JSON.stringify({exportedBatches:0,deferredBatches:48,sourceErrors:0,workPolicy,deferredCauses:[{code:'READER_NATIVE_PROOF_MISSING',count:48}]}),0)});
  };
  const close=async()=>{await jobs.shutdown();await agents.shutdown();db.close();};
  open();
  try{
    const night=jobs!.run('night','night'),wake=jobs!.run('wake','wake');assert.equal(night,wake);
    const receipt=await night as ReaderJobReceipt;
    assert.equal(receipt.status,'partial');assert.equal(receipt.deliveredBatches,120);assert.equal(receipt.recoveredBatches,120);assert.equal(calls,120);
    assert.deepEqual(receipt.exported?.deferredCauses,[{code:'READER_NATIVE_PROOF_MISSING',count:48}]);assert.equal(agents!.snapshot('tutor').events.length,100); // snapshot is bounded
    assert.equal(db!.db.prepare('SELECT count(*) n FROM personal_agent_events').get()?.n,120);
    await close();open();const replay=await jobs!.run('restart','wake') as ReaderJobReceipt;
    assert.equal(replay.alreadyDeliveredBatches,120);assert.equal(replay.deliveredBatches,0);assert.equal(calls,120);
    assert.equal(db!.db.prepare('SELECT count(*) n FROM personal_agent_events').get()?.n,120);
  }finally{await close();rmSync(root,{recursive:true,force:true});}
});

test('fatal export diagnostics keep only the structured code, count and exit status',()=>{
  for(const stream of ['stdout','stderr'])for(const exitCode of [1,2]){
    const diagnostic=JSON.stringify({error:'READER_NATIVE_PROOF_MISSING',count:7});
    assert.throws(()=>readerExportSummary(stream==='stdout'?diagnostic:'',exitCode,stream==='stderr'?diagnostic:''),(error:unknown)=>{
      assert.ok(error instanceof ReaderExportError);assert.deepEqual(error.exportFailure,{code:'READER_NATIVE_PROOF_MISSING',count:7,exitCode});return true;
    });
  }
  for(const raw of ['PRIVATE_TRANSCRIPT_TEXT',JSON.stringify({error:'READER_NATIVE_PROOF_MISSING /private/raw',count:1}),JSON.stringify({error:'READER_NATIVE_PROOF_MISSING',text:'PRIVATE_TRANSCRIPT_TEXT'})]){
    assert.throws(()=>readerExportSummary('',2,raw),(error:unknown)=>{assert.ok(error instanceof ReaderExportError);assert.equal(error.code,'READER_EXPORT_FAILED');assert.ok(!JSON.stringify(error).includes('PRIVATE_TRANSCRIPT_TEXT'));return true;});
  }
});

test('Tutor batch CLI reads selected filtered messages from another cwd without a native read or a database write',async()=>{
  const root=mkdtempSync(join(tmpdir(),'reader-view-')),data=join(root,'personal-reader'),tutor=join(root,'projects/learning/tutor');mkdirSync(tutor,{recursive:true});
  const db=new BoardStore(join(root,'board.sqlite')),agents=new PersonalAgentRuntime(db.db,[{role:'tutor',directory:tutor}],noRole,{enabled:false});
  const reader=new PersonalReader(db.db,agents,noRole),id='view-batch';
  writeReaderPolicy(data,[{provider:'claude',sessionId:sid,state:'allowed',reason:null}]);
  reader.register({batchId:id,messages:[message,{...message,messageId:'second',messageIndex:1,text:'Another filtered message.'}]});
  const entry=resolve('scripts/reader-batch.mjs'),env={...process.env,MASTER_BOARD_DATA_DIR:root};
  try{
    // A raw transcript canary exists, but neither selector nor reader opens it.
    const native=join(root,'.claude/projects/raw');mkdirSync(native,{recursive:true});writeFileSync(join(native,'source.jsonl'),'PRIVATE_RAW_CANARY');
    const before=db.db.prepare('SELECT payload FROM personal_reader_batches WHERE id=?').get(id)?.payload;
    const run=spawnSync(process.execPath,[entry,'show',id,'--message',message.messageId],{cwd:tutor,env,encoding:'utf8'});
    assert.equal(run.status,0,run.stderr);const value=JSON.parse(run.stdout);assert.equal(value.messages.length,1);assert.equal(value.messages[0].text,message.text);
    assert.equal(value.messages[0].role,'user');assert.equal(value.messages[0].at,at);assert.equal(value.filtered,true);assert.ok(!run.stdout.includes('PRIVATE_RAW_CANARY'));
    assert.equal(db.db.prepare('SELECT payload FROM personal_reader_batches WHERE id=?').get(id)?.payload,before);assert.equal(db.db.prepare('SELECT count(*) n FROM reader_invocations').get()?.n,0);
    await assert.rejects(readFilteredReaderBatch(root,id,['missing']),/READER_MESSAGE_NOT_FOUND/);
    const demo=spawnSync(process.execPath,[entry,'show',id],{cwd:tutor,env:{...env,MASTER_BOARD_DEMO:'1'},encoding:'utf8'});assert.equal(demo.status,1);assert.equal(demo.stdout,'');assert.match(demo.stderr,/READER_DEMO/);
    writeReaderPolicy(data,[{provider:'claude',sessionId:sid,state:'excluded',reason:'agora'}]);await assert.rejects(readFilteredReaderBatch(root,id),/READER_SESSION_EXCLUDED/);
    writeReaderPolicy(data,[]);await assert.rejects(readFilteredReaderBatch(root,id),/READER_SESSION_UNVERIFIED/);
  }finally{await reader.shutdown();await agents.shutdown();db.close();rmSync(root,{recursive:true,force:true});}
});

test('artifacts get reads a native Savoir page and course while keeping the hidden reference private',()=>{
  const root=mkdtempSync(join(tmpdir(),'tutor-artifacts-get-')),bundle=join(root,'bundle'),learning=join(root,'learning');mkdirSync(bundle);mkdirSync(learning);
  const db=new BoardStore(join(root,'board.sqlite')),runtime={home:root,dataDir:root,port:47831,demo:false,config:{sessionRoots:[],personal:{learningRoot:learning}}},store=new ArtifactStore(db.db,runtime);
  writeFileSync(join(root,'config.json'),JSON.stringify(runtime.config));
  writeFileSync(join(bundle,'document.json'),JSON.stringify({schema:'master-board.document/1',lang:'en',blocks:[{id:'idea',type:'text',markdown:'SYNTHETIC_PAGE_CONTENT'},{id:'question',type:'question',questionId:'q1'}]}));
  store.register({schema:'master-board.artifact/1',id:'savoir-synthetic',title:'Synthetic Savoir',summary:'A synthetic concept.',kind:'explanation',document:'document.json',creator:null,links:[],conceptIds:[],questions:[{id:'q1',title:'One question',prompt:'Explain the synthetic state.',purpose:'practice',intent:'understanding',taskId:'synthetic-task',revealPolicy:'review-only',reference:'HIDDEN_REFERENCE_CANARY'}]},bundle);
  store.putCourse({schema:'master-board.course/1',id:'synthetic-course',title:'Synthetic course',goal:'Read a concept.',summary:'An existing course.',concepts:[],sections:[],artifactIds:['savoir-synthetic'],consolidation:null},null);
  try{
    for(const args of [['get','savoir-synthetic'],['get','synthetic-course','--course']]){
      const run=spawnSync(process.execPath,['--import','tsx','scripts/artifacts.ts',...args],{env:{...process.env,MASTER_BOARD_DATA_DIR:root},encoding:'utf8'});
      assert.equal(run.status,0,run.stderr);assert.ok(!run.stdout.includes('HIDDEN_REFERENCE_CANARY'));
      assert.ok(run.stdout.includes(args.includes('--course')?'Synthetic course':'SYNTHETIC_PAGE_CONTENT'));
    }
  }finally{db.close();rmSync(root,{recursive:true,force:true});}
});
