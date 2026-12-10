import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BoardStore } from '../server/store';
import { WorkBriefStore } from '../server/work-brief-store';
import { prepareWorkBrief } from '../server/work-brief-pipeline';
import { workDate, workWindow } from '../server/work-brief-source';
import { workBriefFailureCode } from '../server/work-brief-errors';
import type { WorkBriefEdition } from '../shared/work-brief';

const root=dirname(dirname(fileURLToPath(import.meta.url)));
function fixture(){
  const directory=mkdtempSync(join(tmpdir(),'work-cli-')),home=join(directory,'home'),dataDir=join(directory,'data');
  for(const path of ['.claude/projects','.codex/sessions','.codex/archived_sessions'])mkdirSync(join(home,path),{recursive:true});
  mkdirSync(dataDir);writeFileSync(join(dataDir,'config.json'),JSON.stringify({sessionRoots:[]}));
  const board=new BoardStore(join(dataDir,'board.sqlite')),store=new WorkBriefStore(board.db);
  const today=workDate(),old=new Date(Date.parse(today)-3*86400_000).toISOString().slice(0,10);
  const failed:WorkBriefEdition={id:`work:${old}`,date:old,...workWindow(old),timezone:'Europe/Paris',status:'failed',stage:'finished',startedAt:`${old}T09:00:00Z`,finishedAt:`${old}T09:01:00Z`,
    model:'gpt-6.1-sol',effort:'medium',chunksDone:0,chunksTotal:0,nativeSessionIds:[],sessions:[],github:[],topics:[],summary:null,recall:[],priorityTopicIds:[],coverage:{filesScanned:0,messages:0,skippedRecords:0,excludedInternal:0,warnings:[]},error:'WORK_INVALID_REFERENCES'};
  store.save(failed);
  for(let i=1;i<=2;i++)store.archiveAttempt({...failed,startedAt:`${old}T0${i}:00:00Z`});
  const run=(args:string[],override=dataDir)=>spawnSync(process.execPath,['--import','tsx',join(root,'scripts/work-brief.ts'),...args],{
    cwd:root,env:{...process.env,HOME:home,MASTER_BOARD_DATA_DIR:override,MASTER_BOARD_DEMO:'0'},encoding:'utf8',timeout:30_000,
  });
  return {directory,home,dataDir,board,store,today,old,failed,run,close(){board.close();rmSync(directory,{recursive:true,force:true});}};
}

test('daily publishes the current morning before stopping at a capped historical failure',()=>{
  const f=fixture();try{
    const result=f.run(['daily']);assert.equal(result.status,0,result.stderr);
    const rows=result.stdout.trim().split('\n').map(row=>JSON.parse(row));
    assert.equal(rows[0].date,f.today);assert.equal(rows[0].status,'complete');
    assert.deepEqual(rows[1],{date:f.old,reason:'retry-limit'});
    assert.equal(f.store.get(f.today)?.status,'complete');
    assert.deepEqual(f.store.get(f.old),f.failed);assert.equal(f.store.failures(f.old),3);
    assert.equal(existsSync(join(f.dataDir,'work-brief/worker.lock')),false);
    const again=f.run(['daily']);assert.equal(again.status,0,again.stderr);
    // #418: the day's scheduled slot was admitted once; a second scheduled run of that day does nothing, and says why.
    assert.equal(JSON.parse(again.stdout).status,'slot-already-taken');
    assert.equal(f.store.failures(f.old),3);
  }finally{f.close();}
});

test('explicit historical dates keep their retry limit and paused preparation stays paused',()=>{
  const f=fixture();try{
    const old=f.run(['daily',f.old]);assert.equal(old.status,0,old.stderr);
    assert.deepEqual(JSON.parse(old.stdout),{date:f.old,reason:'retry-limit'});
    assert.equal(f.store.get(f.today),null);assert.equal(f.store.failures(f.old),3);
    f.store.settingsUpdate({enabled:false});
    const paused=f.run(['daily']);assert.equal(paused.status,0,paused.stderr);
    assert.match(paused.stdout,/paused/);assert.equal(f.store.get(f.today),null);
    assert.equal(existsSync(join(f.dataDir,'work-brief/worker.lock')),false);
  }finally{f.close();}
});

test('an unknown worker lock prevents current-day and historical preparation',()=>{
  const f=fixture();try{
    const directory=join(f.dataDir,'work-brief'),path=join(directory,'worker.lock');
    mkdirSync(directory);writeFileSync(path,'unknown worker ownership');
    const result=f.run(['daily']);assert.equal(result.status,0,result.stderr);
    assert.deepEqual(JSON.parse(result.stdout),{date:f.today,reason:'worker-already-running'});
    assert.equal(readFileSync(path,'utf8'),'unknown worker ownership');assert.equal(f.store.get(f.today),null);
    assert.deepEqual(f.store.get(f.old),f.failed);assert.equal(f.store.failures(f.old),3);
  }finally{f.close();}
});

test('startup storage errors return a safe actionable code instead of an exception or source path',()=>{
  const f=fixture();try{
    const blocked=join(f.directory,'private-source-name');writeFileSync(blocked,'private source text');
    const result=f.run(['daily'],blocked);assert.equal(result.status,1);
    assert.match(result.stderr,/WORK_STORAGE_UNAVAILABLE/);
    assert.ok(!result.stderr.includes('private-source-name'));assert.ok(!result.stderr.includes('private source text'));
    assert.equal(readFileSync(blocked,'utf8'),'private source text');assert.equal(f.store.get(f.today),null);
  }finally{f.close();}
});

test('permission failures in preparation remain explicit and do not advance processed markers',async()=>{
  const board=new BoardStore(':memory:'),store=new WorkBriefStore(board.db);
  try{
    const edition=await prepareWorkBrief({home:'/unused',dataDir:'/unused',config:{sessionRoots:[]},demo:true,port:47831},store,workDate(),{
      collect:async()=>{throw Object.assign(new Error('private exception text'),{code:'EPERM'});},model:async()=>{throw Error('unused');},github:async ref=>ref,
    });
    assert.equal(edition.status,'failed');assert.equal(edition.error,'WORK_STORAGE_PERMISSION_DENIED');
    assert.equal((board.db.prepare('SELECT count(*) n FROM work_brief_processed').get() as {n:number}).n,0);
    for(const code of ['EPERM','EACCES','EROFS'])assert.equal(workBriefFailureCode({code}),'WORK_STORAGE_PERMISSION_DENIED');
    assert.equal(workBriefFailureCode({code:'ENOSPC'}),'WORK_STORAGE_FULL');
    assert.equal(workBriefFailureCode(new Error('private exception text')),'WORK_JOB_FAILED');
    assert.equal(workBriefFailureCode(new Error('WORK_INVALID_REFERENCES')),'WORK_INVALID_REFERENCES');
  }finally{board.close();}
});
