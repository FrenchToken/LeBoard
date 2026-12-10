import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { BoardStore } from '../server/store';
import { PersonalAgentRuntime } from '../server/personal-agent-runtime';
import { PersonalReader } from '../server/personal-reader';
import { PersonalReaderJobs, readerExportSummary } from '../server/personal-reader-jobs';
import type { ReaderJobReceipt } from '../shared/personal-agents';
import { writeReaderPolicy } from './reader-policy-fixture';

const producer='fd885d96-1111-4111-8111-111111111111',batchId=producer+':1';
const source={provider:'claude' as const,sessionId:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',messageIndex:0,at:'2026-10-25T10:00:00Z'};
const packet={schema:'master-board.reader-batch/1',filterRevision:'76b8f4e542aedc66126c2a6c315605669297eec8',batch:{batchId,messages:[{...source,author:'owner',text:'Synthetic fixture: I could not explain the test.'}]}};
const observation={id:'synthetic-observation',nature:'difficulty',text:'Synthetic reported difficulty.',sources:[source]};
function fixture(interrupt=false){
  const root=mkdtempSync(join(tmpdir(),'reader-partial-')),data=join(root,'reader'),bin=join(root,'bin'),control=join(root,'control'),dbPath=join(root,'board.sqlite'),oldPath=process.env.PATH;
  mkdirSync(bin);writeFileSync(control,'legacy');
  const workPolicy=writeReaderPolicy(data,[{provider:source.provider,sessionId:source.sessionId,state:'allowed',reason:null}]);
  const program=`#!${process.execPath}\nconst fs=require('node:fs'),path=require('node:path');const args=process.argv.slice(2),data=args[args.indexOf('--data')+1],mode=fs.readFileSync(${JSON.stringify(control)},'utf8');fs.mkdirSync(path.join(data,'exports'),{recursive:true});const ack=path.join(data,'source-ack');let count=0;if(!fs.existsSync(ack)){fs.writeFileSync(path.join(data,'exports',${JSON.stringify(producer+'-1.json')}),JSON.stringify(${JSON.stringify(packet)}));fs.writeFileSync(ack,'batch 1 acknowledged');count=1;}if(mode==='fatal'){console.error(JSON.stringify({error:'READER_POLICY_UNVERIFIED'}));process.exit(2);}if(mode==='invalid'){console.log('invalid JSON');process.exit(1);}const summary={workPolicy:${JSON.stringify(workPolicy)},exportedBatches:count,deferredBatches:mode==='complete'?0:1,sourceErrors:mode==='complete'?0:1};console.log(JSON.stringify(summary));process.exit(mode==='legacy'?1:0);\n`;
  writeFileSync(join(bin,'python3'),program,{mode:0o700});process.env.PATH=bin;
  let db:BoardStore,agents:PersonalAgentRuntime,reader:PersonalReader,jobs:PersonalReaderJobs,calls=0;
  const config={enabled:false,sourceRoot:join(root,'pinned-fixture'),dataDirectory:data,since:'2026-10-25T00:00:00Z'};
  function open(fail=false){
    db=new BoardStore(dbPath);agents=new PersonalAgentRuntime(db.db,[{role:'tutor',directory:root}],async()=>{throw Error('no role model in this test');});
    reader=new PersonalReader(db.db,agents,async()=>{calls++;return {observations:[observation]};},fail?{afterObserved:()=>{throw Error('interrupt after observations');}}:{});
    jobs=new PersonalReaderJobs(db.db,reader,config);
  }
  open(interrupt);
  return {root,data,bin,config,control,get db(){return db;},get agents(){return agents;},get reader(){return reader;},get jobs(){return jobs;},calls:()=>calls,
    exportOnly:()=>spawnSync(join(bin,'python3'),['--data',data],{encoding:'utf8'}),mode:(mode:string)=>writeFileSync(control,mode),
    restart:async()=>{await jobs.shutdown();await agents.shutdown();db.close();open();},
    close:async()=>{await jobs.shutdown();await agents.shutdown();db.close();if(oldPath===undefined)delete process.env.PATH;else process.env.PATH=oldPath;rmSync(root,{recursive:true,force:true});}};
}

test('regression: export plus source acknowledgement plus exit 1 still consumes the valid batch',async()=>{
  const f=fixture();try{
    const receipt=await f.jobs.run('2026-10-25','wake') as ReaderJobReceipt;
    assert.equal(receipt.status,'partial');assert.equal(receipt.exported?.exportedBatches,1);assert.equal(receipt.exported?.sourceErrors,1);assert.equal(receipt.exported?.deferredBatches,1);
    assert.equal(receipt.exported?.sourceIssuesOmitted,1);assert.equal(receipt.exported?.deferredBatchIdsOmitted,1);
    assert.equal(receipt.deliveredBatches,1);assert.equal(receipt.pendingBatches,0);assert.equal(f.calls(),1);
    assert.equal(readFileSync(join(f.data,'source-ack'),'utf8'),'batch 1 acknowledged');assert.equal(f.agents.snapshot('tutor').events.length,1);
    assert.deepEqual(f.reader.progress(),{batches:1,exported:0,observed:0,delivered:1,pending:0,observations:1,tutorEvents:1,errors:0});
  }finally{await f.close();}
});

test('a batch acknowledged by the previous failed job is recovered without re-export or duplicate Tutor delivery',async()=>{
  const f=fixture();try{
    const old=f.exportOnly();assert.equal(old.status,1);assert.equal(JSON.parse(old.stdout).exportedBatches,1);
    f.db.db.prepare('INSERT INTO personal_reader_jobs VALUES(?,?,?,?)').run('2026-10-25',process.pid,'failed',JSON.stringify({id:'2026-10-25',status:'failed',error:'READER_EXPORT_FAILED'}));
    await f.restart();const receipt=await f.jobs.run('2026-10-26','wake') as ReaderJobReceipt;
    assert.equal(receipt.exported?.exportedBatches,0);assert.equal(receipt.recoveredBatches,1);assert.equal(receipt.deliveredBatches,1);assert.equal(f.calls(),1);
    await f.restart();const again=await f.jobs.run('2026-10-27','night') as ReaderJobReceipt;
    assert.equal(again.alreadyDeliveredBatches,1);assert.equal(again.deliveredBatches,0);assert.equal(f.calls(),1);assert.equal(f.agents.snapshot('tutor').events.length,1);
  }finally{await f.close();}
});

test('partial job preserves observed data across restart and completes delivery without calling Haiku again',async()=>{
  const f=fixture(true);try{
    const first=await f.jobs.run('2026-10-25','wake') as ReaderJobReceipt;
    assert.equal(first.status,'partial');assert.equal(first.pendingBatches,1);assert.equal(first.batchErrors?.length,1);assert.equal(f.reader.receipt(batchId).state,'observed');
    assert.equal(f.reader.progress().observations,1);assert.equal(f.agents.snapshot('tutor').events.length,0);
    await f.restart();const next=await f.jobs.run('2026-10-26','night') as ReaderJobReceipt;
    assert.equal(next.deliveredBatches,1);assert.equal(next.recoveredBatches,1);assert.equal(f.calls(),1);assert.equal(f.agents.snapshot('tutor').events.length,1);
  }finally{await f.close();}
});

test('fatal or malformed export results retain durable packets but never authorize a model call',async()=>{
  const f=fixture();try{
    f.mode('fatal');await assert.rejects(f.jobs.run('2026-10-25','wake'),/READER_POLICY_UNVERIFIED/);
    assert.deepEqual(f.jobs.snapshot()[0].exportFailure,{code:'READER_POLICY_UNVERIFIED',count:1,exitCode:2});
    assert.equal(f.jobs.snapshot()[0].status,'failed');assert.equal(f.jobs.snapshot()[0].pendingBatches,1);assert.equal(f.calls(),0);
    f.mode('invalid');await assert.rejects(f.jobs.run('2026-10-26','wake'),/READER_EXPORT_INVALID/);assert.equal(f.calls(),0);
    f.mode('complete');const recovered=await f.jobs.run('2026-10-27','night') as ReaderJobReceipt;
    assert.equal(recovered.status,'complete');assert.equal(recovered.recoveredBatches,1);assert.equal(f.calls(),1);
    assert.throws(()=>readerExportSummary(JSON.stringify({exportedBatches:0,deferredBatches:0,sourceErrors:0}),1),/READER_EXPORT_FAILED/);
  }finally{await f.close();}
});

test('historical successful exports keep their known counts and mark missing source coverage as unknown',async()=>{
  const f=fixture();try{
    f.db.db.prepare('INSERT INTO personal_reader_jobs VALUES(?,?,?,?)').run('2026-10-24',process.pid,'complete',JSON.stringify({id:'2026-10-24',status:'complete',exported:{exportedBatches:3,deferredBatches:0,sourceErrors:0}}));
    const old=f.jobs.snapshot()[0];assert.equal(old.exported?.exportedBatches,3);assert.equal(old.exported?.discoveredSources,null);
    assert.deepEqual(old.exported?.sourceIssues,[]);assert.equal(old.pendingBatches,undefined);assert.equal(f.calls(),0);
  }finally{await f.close();}
});

test('Python exporter returns a valid partial report, preserves deferred batches and exposes no raw paths',()=>{
  const root=mkdtempSync(join(tmpdir(),'reader-python-contract-'));
  const program=`import contextlib, hashlib, importlib.util, json, pathlib, sqlite3, sys, types
root=pathlib.Path(sys.argv[1]); source=root/'source'; source.mkdir(); data=root/'data'
spec=importlib.util.spec_from_file_location('exporter','scripts/reader-export-batches.py'); adapter=importlib.util.module_from_spec(spec); spec.loader.exec_module(adapter)
adapter._policy.work_reader=lambda module: module.Reader
adapter.subprocess.run=lambda args,**kw: types.SimpleNamespace(stdout=adapter.PIN if 'rev-parse' in args else '')
class Reader:
 def __init__(self,state_path,**kw):
  state_path.parent.mkdir(parents=True,exist_ok=True); self.db=sqlite3.connect(state_path); self.db.row_factory=sqlite3.Row; self._agora_policy_complete=True
  self.db.executescript("CREATE TABLE batches(id INTEGER,agent TEXT,session_id TEXT,status TEXT);CREATE TABLE batch_records(batch_id INTEGER,position INTEGER,timestamp TEXT,role TEXT,author TEXT,text TEXT,source_path TEXT,line_number INTEGER);CREATE TABLE files(path TEXT,byte_offset INTEGER,prefix_hash TEXT);")
  native=source/'native.jsonl'; payload=(json.dumps({'uuid':'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','timestamp':'2026-10-25T10:00:00Z','message':{'role':'user','content':'Synthetic filtered message'}})+'\\n').encode(); native.write_bytes(payload)
  self.db.execute('INSERT INTO files VALUES(?,?,?)',(str(native),len(payload),hashlib.sha256(payload).hexdigest()))
  for n in (1,2):
   self.db.execute('INSERT INTO batches VALUES(?,?,?,?)',(n,'claude','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','pending'))
   self.db.execute('INSERT INTO batch_records VALUES(?,?,?,?,?,?,?,?)',(n,0,'2026-10-25T10:00:00Z','user','owner','Synthetic filtered message',str(native),1))
  self.db.commit()
 def __enter__(self): return self
 def __exit__(self,*args): self.db.close()
 def state_lock(self): return contextlib.nullcontext()
 def _transaction(self): return contextlib.nullcontext()
 def _read_private_ids(self): return []
 def _recheck_pending_privacy(self,**kw): pass
 def read_work_pass(self): return types.SimpleNamespace(files=3,queued_records=2,errors=1),False
 def work_policy(self): return {'schema':'master-board.reader-work-policy/1','revision':'work-sessions/2','generatedAt':'2026-10-26T10:00:00Z','sessions':[{'provider':'claude','sessionId':'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','state':'allowed','reason':None}]}
 def exclusion_counts(self): return {'agora':0,'managed_role':0}
 def _open(self,path): return open(path,'rb')
 def _batch_exportable(self,n): return n==1
 def acknowledge_batch(self,n):
  self.db.execute("UPDATE batches SET status='done' WHERE id=?",(n,)); self.db.execute('DELETE FROM batch_records WHERE batch_id=?',(n,)); self.db.commit()
 def file_states(self): return [{'path':'/PRIVATE_RAW_SOURCE','agent':'claude','session_id':'PRIVATE_UNKNOWN_SESSION','status':'error','reason':'PermissionError'}]
sys.modules['conversation_reader']=types.SimpleNamespace(Reader=Reader,_envelope=lambda r:(r['timestamp'],r['message']['role'],r['message']['content'],r['uuid']))
sys.argv=['exporter','--source',str(source),'--data',str(data),'--since','2026-10-25T00:00:00Z']
assert adapter.main()==0
with sqlite3.connect(data/'source.sqlite3') as db:
 assert db.execute('SELECT status FROM batches WHERE id=1').fetchone()[0]=='done'
 assert db.execute('SELECT status FROM batches WHERE id=2').fetchone()[0]=='pending'
assert len(list((data/'exports'/'v2').glob('*.json')))==1
`;
  try{
    const run=spawnSync('python3',['-c',program,root],{encoding:'utf8',env:{...process.env,PYTHONDONTWRITEBYTECODE:'1'}});assert.equal(run.status,0,run.stderr);
    const report=readerExportSummary(run.stdout,run.status);assert.equal(report.status,'partial');assert.equal(report.exportedBatches,1);assert.equal(report.exportedMessages,1);assert.equal(report.discoveredSources,3);
    assert.equal(report.sourceErrors,1);assert.equal(report.sourceIssues[0].reason,'PermissionError');assert.equal(report.sourceIssues[0].sessionId,null);
    assert.equal(report.deferredBatches,1);assert.match(report.deferredBatchIds[0],/:2$/);assert.doesNotMatch(run.stdout,/PRIVATE_/);
  }finally{rmSync(root,{recursive:true,force:true});}
});
