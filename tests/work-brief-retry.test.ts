import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { BoardStore } from '../server/store';
import { WorkBriefStore } from '../server/work-brief-store';
import { WorkBriefJobs } from '../server/work-brief-jobs';
import { workDate, workWindow } from '../server/work-brief-source';
import { BoardService } from '../server/service';
import { createApi } from '../server/app';
import type { WorkBriefEdition } from '../shared/work-brief';

function setup(){
  // The launcher below is an EventEmitter stub. Enable only this isolated unit fixture.
  const noJobs=process.env.MASTER_BOARD_NO_JOBS;delete process.env.MASTER_BOARD_NO_JOBS;
  const dataDir=mkdtempSync(join(tmpdir(),'work-retry-')),board=new BoardStore(':memory:'),store=new WorkBriefStore(board.db),date=workDate();
  const runtime={home:dataDir,dataDir,config:{sessionRoots:[]},demo:false,port:47831};
  const failed:WorkBriefEdition={id:`work:${date}`,date,...workWindow(date),timezone:'Europe/Paris',status:'failed',stage:'finished',startedAt:new Date().toISOString(),finishedAt:new Date().toISOString(),
    model:'gpt-6.1-sol',effort:'medium',chunksDone:3,chunksTotal:30,nativeSessionIds:[],sessions:[],github:[],topics:[],summary:null,recall:[],priorityTopicIds:[],coverage:{filesScanned:0,messages:0,skippedRecords:0,excludedInternal:0,warnings:[]},error:'WORK_INVALID_REFERENCES'};
  store.save(failed);store.settingsUpdate({enabled:true});const calls:string[][]=[],children:EventEmitter[]=[];
  const start=((_command:string,args:string[])=>{calls.push(args);const child=Object.assign(new EventEmitter(),{unref(){}});children.push(child);return child;}) as any;
  return {runtime,board,store,date,failed,calls,children,start,jobs:new WorkBriefJobs(runtime,store,start),close(){board.close();rmSync(dataDir,{recursive:true,force:true});if(noJobs===undefined)delete process.env.MASTER_BOARD_NO_JOBS;else process.env.MASTER_BOARD_NO_JOBS=noJobs;}};
}

test('manual retry bypasses automatic cooldown, targets the shown day, and replays its request without another launch',()=>{
  const f=setup();try{
    assert.equal(f.jobs.launch({requestId:randomUUID(),trigger:'catch-up'}).reason,'cooldown');
    const input={requestId:randomUUID(),trigger:'manual' as const};assert.equal(f.jobs.launch(input).reason,'started');
    assert.deepEqual(f.calls[0].slice(-3),['daily',f.date,'--retry-failed']);
    assert.equal(f.jobs.launch({requestId:randomUUID(),trigger:'manual'}).reason,'running');
    f.children[0].emit('exit',0);
    assert.equal(new WorkBriefJobs(f.runtime,f.store,f.start).launch(input).reason,'started');assert.equal(f.calls.length,1);
    assert.throws(()=>f.jobs.launch({...input,trigger:'catch-up'}),/different preparation request/);
  }finally{f.close();}
});

test('the automatic cap remains bounded while a fresh human retry can proceed',()=>{
  const f=setup();try{
    for(let i=1;i<=2;i++)f.store.archiveAttempt({...f.failed,startedAt:new Date(Date.now()-i*3600_000).toISOString()});
    assert.equal(f.store.failures(f.date),3);
    assert.equal(f.jobs.launch({requestId:randomUUID(),trigger:'catch-up'}).reason,'retry-limit');
    assert.equal(f.jobs.launch({requestId:randomUUID(),trigger:'manual'}).reason,'started');assert.equal(f.calls.length,1);
  }finally{f.close();}
});

test('manual retry respects pause, completed editions and unknown worker ownership',()=>{
  const f=setup();try{
    f.store.settingsUpdate({enabled:false});assert.equal(f.jobs.launch({requestId:randomUUID(),trigger:'manual'}).reason,'disabled');
    f.store.settingsUpdate({enabled:true});
    mkdirSync(join(f.runtime.dataDir,'work-brief'));writeFileSync(join(f.runtime.dataDir,'work-brief/worker.lock'),'unreadable owner');
    assert.equal(f.jobs.launch({requestId:randomUUID(),trigger:'manual'}).reason,'locked');assert.equal(f.calls.length,0);
    f.store.save({...f.failed,status:'complete'});assert.equal(f.jobs.launch({requestId:randomUUID(),trigger:'manual'}).reason,'complete');
  }finally{f.close();}
});

test('failed launch receipts remain replayable and an old exit cannot release a newer launch',()=>{
  const f=setup();try{
    const first={requestId:randomUUID(),trigger:'manual' as const};f.jobs.launch(first);
    f.children[0].emit('error',new Error('synthetic spawn failure'));
    assert.equal(f.jobs.launch(first).reason,'failed');assert.equal(f.calls.length,1);
    assert.equal(f.jobs.launch({requestId:randomUUID(),trigger:'manual'}).reason,'started');
    f.children[0].emit('exit',1);
    assert.equal(f.jobs.launch({requestId:randomUUID(),trigger:'manual'}).reason,'running');assert.equal(f.calls.length,2);
  }finally{f.close();}
});

test('the HTTP endpoint passes manual intent and request identity instead of discarding them',async()=>{
  const board=new BoardStore(':memory:'),service=new BoardService({home:'/unused',dataDir:'/unused',config:{sessionRoots:[]},demo:true,port:47831},board),app=createApi(service);
  const headers={'Content-Type':'application/json','Origin':'http://127.0.0.1:47831','X-Master-Board-Action':'local'},requestId=randomUUID();
  try{
    const first=await app.request('/api/work-brief/run',{method:'POST',headers,body:JSON.stringify({requestId,trigger:'manual'})});assert.equal(first.status,200);
    const row=board.db.prepare('SELECT trigger FROM work_brief_launch_requests WHERE id=?').get(requestId) as {trigger:string};assert.equal(row.trigger,'manual');
    const conflict=await app.request('/api/work-brief/run',{method:'POST',headers,body:JSON.stringify({requestId,trigger:'catch-up'})});assert.equal(conflict.status,409);
  }finally{board.close();}
});
