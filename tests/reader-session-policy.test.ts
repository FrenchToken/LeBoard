import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { BoardStore } from '../server/store';
import { PersonalAgentRuntime } from '../server/personal-agent-runtime';
import { PersonalReader } from '../server/personal-reader';
import { PersonalReaderJobs, readerExportProblems, readerExportHeld } from '../server/personal-reader-jobs';
import type { ReaderJobReceipt } from '../shared/personal-agents';
import { writeReaderPolicy } from './reader-policy-fixture';

const source=process.env.MASTER_BOARD_TEST_READER_SOURCE??join(homedir(),'projects/memory-wt/reader-catchup');
test('pinned Reader: interactive provenance, automation exclusion, private identities and recovery (seventeen native fixture scenarios)', {skip: process.env.REGIE_EXTERNAL_TESTS !== '1' || (!existsSync(join(source,'bin/conversation_reader.py'))?'Pinned local Reader unavailable':false)}, ()=>{
  const run=spawnSync('python3',['tests/reader-work-policy.py',source,'-v'],{encoding:'utf8',timeout:60_000,env:{...process.env,PYTHONDONTWRITEBYTECODE:'1'}});
  assert.equal(run.status,0,run.stderr);assert.match(run.stderr,/Ran 17 tests/);
});

const sid='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',work='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const batch=(id:string,sessionId=sid)=>({batchId:id,messages:[{provider:'claude' as const,sessionId,messageIndex:0,at:'2026-10-22T10:00:00Z',author:'owner' as const,text:'SYNTHETIC_WORK_ONLY'}]});
const observation={id:'one',nature:'explanation',text:'Synthetic observation.',sources:[{provider:'claude',sessionId:sid,messageIndex:0,at:'2026-10-22T10:00:00Z'}]};
const noRole=async()=>{throw Error('No real model call');};

test('a new work policy blocks already observed Agora data before Tutor delivery and survives restart',async()=>{
  const root=mkdtempSync(join(tmpdir(),'reader-policy-restart-')),path=join(root,'board.sqlite');
  let db=new BoardStore(path),agents=new PersonalAgentRuntime(db.db,[{role:'tutor',directory:root}],noRole,{enabled:false}),calls=0;
  let reader=new PersonalReader(db.db,agents,async()=>{calls++;return {observations:[observation]};},{afterObserved:()=>{throw Error('interrupt');}});
  try{
    reader.register(batch('old-agora'));await assert.rejects(reader.consume('old-agora'),/interrupt/);assert.equal(reader.receipt('old-agora').state,'observed');
    await reader.shutdown();await agents.shutdown();db.close();
    db=new BoardStore(path);agents=new PersonalAgentRuntime(db.db,[{role:'tutor',directory:root}],noRole,{enabled:false});
    reader=new PersonalReader(db.db,agents,async()=>{calls++;return {observations:[]};});
    reader.setSessionPolicy([{provider:'claude',sessionId:sid,state:'excluded',reason:'agora'},{provider:'claude',sessionId:work,state:'allowed',reason:null}]);
    assert.equal(reader.receipt('old-agora').state,'excluded');assert.deepEqual(reader.pendingBatchIds(),[]);
    assert.equal((await reader.consume('old-agora')).state,'excluded');assert.equal(calls,1);assert.equal(agents.snapshot('tutor').events.length,0);
    reader.register(batch('work',work));assert.equal((await reader.consume('work')).state,'delivered');assert.equal(calls,2);
    reader.setSessionPolicy([{provider:'claude',sessionId:work,state:'excluded',reason:'managed_role'}]);
    assert.equal(reader.receipt('work').state,'delivered');assert.equal(reader.progress().excluded,1);
  }finally{await reader.shutdown();await agents.shutdown();db.close();rmSync(root,{recursive:true,force:true});}
});

test('jobs bind the current policy receipt, skip old excluded exports, and refuse unknown sessions or stale policy',async()=>{
  const root=mkdtempSync(join(tmpdir(),'reader-policy-jobs-')),data=join(root,'reader'),db=new BoardStore(':memory:');
  const agents=new PersonalAgentRuntime(db.db,[{role:'tutor',directory:root}],noRole,{enabled:false});let calls=0;
  const reader=new PersonalReader(db.db,agents,async()=>{calls++;return {observations:[]};});
  const jobs=new PersonalReaderJobs(db.db,reader,{enabled:false,sourceRoot:root,dataDirectory:data,since:'2026-09-26T00:00:00+02:00'});
  const sessions=[{provider:'claude' as const,sessionId:sid,state:'excluded' as const,reason:'agora' as const},{provider:'claude' as const,sessionId:work,state:'allowed' as const,reason:null}];
  const workPolicy=writeReaderPolicy(data,sessions);
  let summary:any={schema:'master-board.reader-export/1',status:'complete',exportedBatches:0,deferredBatches:0,sourceErrors:0,workPolicy,excluded:{agora:1,managed_role:0}};
  Object.defineProperty(jobs,'export',{value:async()=>summary});
  const exports=join(data,'exports');mkdirSync(exports);
  for(const [n,sessionId] of [[1,sid],[2,work]] as const)writeFileSync(join(exports,`${sid}-${n}.json`),JSON.stringify({schema:'master-board.reader-batch/1',filterRevision:'76b8f4e542aedc66126c2a6c315605669297eec8',batch:batch('batch-'+n,sessionId)}));
  try{
    reader.register(batch('pending-agora'));
    let receipt=await jobs.run('one','manual') as ReaderJobReceipt;
    assert.equal(receipt.excludedBatches,1);assert.equal(receipt.deliveredBatches,1);assert.equal(calls,1);
    assert.equal(reader.receipt('pending-agora').state,'excluded');assert.throws(()=>reader.receipt('batch-1'),/NOT_FOUND/);
    receipt=await jobs.run('two','manual') as ReaderJobReceipt;assert.equal(receipt.deliveredBatches,0);assert.equal(calls,1);
    reader.register(batch('unverified','cccccccc-cccc-4ccc-8ccc-cccccccccccc'));
    receipt=await jobs.run('three','manual') as ReaderJobReceipt;
    // Held by the privacy policy: never sent, still pending, and not a failure of the pass (2 Nov repair).
    assert.deepEqual(receipt.batchErrors,[]);assert.equal(receipt.heldBatches,1);assert.equal(receipt.pendingBatches,1);assert.equal(calls,1);
    assert.equal(receipt.status,'complete');assert.deepEqual(receipt.held,{batches:1,deferredBatches:0,unclassifiedSources:0});
    assert.equal(reader.receipt('unverified').state,'exported');
    writeReaderPolicy(data,[]);await assert.rejects(jobs.run('four','manual'),/READER_WORK_POLICY_UNVERIFIED/);assert.equal(calls,1);
    summary={...summary,workPolicy:undefined};await assert.rejects(jobs.run('five','manual'),/READER_WORK_POLICY_UNVERIFIED/);assert.equal(calls,1);
    summary={...summary,workPolicy:{...workPolicy,revision:'work-sessions/1'}};await assert.rejects(jobs.run('legacy-policy','manual'),/READER_WORK_POLICY_UNVERIFIED/);assert.equal(calls,1);
  }finally{await jobs.shutdown();await agents.shutdown();db.close();rmSync(root,{recursive:true,force:true});}
});

test('export privacy holds are not problems; source errors and other deferrals still are',()=>{
  const base={schema:'master-board.reader-export/1' as const,status:'partial' as const,discoveredSources:1,queuedRecords:0,exportedBatches:0,exportedMessages:0,deferredBatches:0,deferredBatchIds:[],deferredBatchIdsOmitted:0,sourceErrors:0,sourceIssues:[],sourceIssuesOmitted:0};
  const unclassified={sourceId:'a'.repeat(64),provider:'claude' as const,sessionId:null,status:'unclassified' as const,reason:'interactive_human_missing'};
  assert.equal(readerExportProblems({...base,deferredBatches:8,deferredCauses:[{code:'READER_SOURCE_UNVERIFIED',count:8}],sourceIssues:[unclassified]}),false);
  assert.deepEqual(readerExportHeld({...base,deferredBatches:8,deferredCauses:[{code:'READER_SOURCE_UNVERIFIED',count:8}],sourceIssues:[unclassified]}),{deferredBatches:8,unclassifiedSources:1});
  assert.equal(readerExportProblems({...base,deferredBatches:9,deferredCauses:[{code:'READER_SOURCE_UNVERIFIED',count:8},{code:'READER_MESSAGE_UNSUPPORTED',count:1}]}),true);
  assert.equal(readerExportProblems({...base,deferredBatches:3}),true,'deferrals without causes stay problems');
  assert.equal(readerExportProblems({...base,sourceErrors:1,sourceIssues:[{...unclassified,status:'error',reason:'json_error'}]}),true);
  // 17 Nov: a Codex thread whose rollout file is gone has nothing left to read; it is skipped, not a problem.
  assert.equal(readerExportProblems({...base,sourceErrors:1,sourceIssues:[{...unclassified,provider:'codex',status:'error',reason:'selected_rollout_unavailable'}]}),false);
  assert.equal(readerExportProblems({...base}),true,'an unexplained partial stays a problem');
  assert.equal(readerExportProblems({...base,status:'complete'}),false);
});
