import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { BoardStore } from '../server/store';
import { BoardService } from '../server/service';
import { createApi } from '../server/app';
import { newUserConfig } from '../server/config';
import { nextScheduledAt } from '../server/workflow-schedule';
import { projectRoutines } from '../server/calendar';
import { workWindow } from '../server/work-brief-source';
import { boardSettings, setBoardSettings } from '../shared/board-settings';
import { firstInstantOfDay } from '../shared/zoned-time';

const headers = {'Content-Type':'application/json',Origin:'http://127.0.0.1:47909','X-Master-Board-Action':'local'};
async function fixture() {
  const previous = boardSettings(), home = await mkdtemp(join(tmpdir(),'board-review-defaults-'));
  const learning = join(home,'learning');
  await mkdir(join(learning,'coach'),{recursive:true});
  const store = new BoardStore(join(home,'board.sqlite'));
  const service = new BoardService({home,dataDir:home,port:47909,demo:false,
    config:{...newUserConfig(),owner:'Sam',timezone:'UTC',personal:{learningRoot:learning,memoryRoot:join(home,'memory')}}},store);
  return {service,api:createApi(service),path:join(learning,'coach/projects.json'),async close() {
    await service.rooms.stop();await service.workflowRepair.shutdown();await service.nativeChat.shutdown();
    await service.personalAgents.shutdown();await service.personalReaderJobs.shutdown();
    store.close();setBoardSettings(previous);await rm(home,{recursive:true,force:true});
  }};
}

test('Sam can complete and reopen a Focus step through the locked Python writer; other owners stay protected',async()=>{
  const f=await fixture();
  try {
    const source={v:1,projects:[{id:'garden',title:'Synthetic garden sensor',horizon:'week',start:'2026-11-09',end:'2026-11-15',status:'active',
      steps:[{id:'human',title:'Check the readings',owner:' Sam ',state:'open'},{id:'agent',title:'Prepare readings',owner:'Tutor',state:'open'}]}]};
    await writeFile(f.path,JSON.stringify(source));
    const snapshot=await f.service.personal.focus.snapshot(new Date('2026-11-09T12:00:00Z'));
    assert.equal(snapshot.projects[0].steps[0].mine,true,'the displayed controls recognise the configured owner');
    const post=(id:string,action:string,expectedRevision:string)=>f.api.request('/api/focus/steps/'+id,
      {method:'POST',headers,body:JSON.stringify({projectId:'garden',action,expectedRevision})});
    const response=await post('human','done',snapshot.revision!);
    assert.equal(response.status,200,await response.clone().text());
    const done=await response.json();
    assert.equal(JSON.parse(await readFile(f.path,'utf8')).projects[0].steps[0].state,'done');
    const protectedStep=await post('agent','done',done.revision);
    assert.equal(protectedStep.status,409);assert.equal((await protectedStep.json()).code,'FOCUS_STEP_NOT_YOURS');
    const forged=await f.api.request('/api/focus/steps/agent',{method:'POST',headers,
      body:JSON.stringify({projectId:'garden',action:'done',expectedRevision:done.revision,owner:'Tutor'})});
    assert.equal(forged.status,400,'a caller cannot override the trusted owner passed to Python');
    // Repair a stale Coach write through the same helper, then exercise Undo.
    await writeFile(f.path,JSON.stringify(source));
    const repaired=await f.service.personal.focus.snapshot();
    assert.equal(repaired.projects[0].steps[0].state,'done');
    assert.equal(JSON.parse(await readFile(f.path,'utf8')).projects[0].steps[0].state,'done');
    assert.equal((await post('human','reopen',repaired.revision!)).status,200);
    const final=JSON.parse(await readFile(f.path,'utf8'));
    assert.deepEqual(final.projects[0].steps.map((s:{state:string})=>s.state),['open','open']);
  } finally {await f.close();}
});

test('a UTC Board projects the Reader at 08:30 New York at the same instant as its scheduler',async()=>{
  const f=await fixture();
  try {
    const schedule={kind:'daily' as const,times:['08:30'],timezone:'America/New_York',onWake:false};
    const entry=f.service.workflowSettings.get('reader');
    f.service.workflowSettings.update('reader',{requestId:randomUUID(),expectedVersion:entry.version,reason:'Synthetic schedule',
      settings:{...entry.settings,enabled:true,schedule}},{kind:'human',id:'Sam'});
    // The calendar shows a routine only from the day its settings changed, so ask for the next UTC day.
    const day=Math.floor(Date.now()/86_400_000+1)*86_400_000;
    const expected=nextScheduledAt(schedule,day)!;
    const local=new Intl.DateTimeFormat('en-CA',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(new Date(expected));
    assert.equal(local,new Date(day).toISOString().slice(0,10)+', 08:30','08:30 New York on that day');
    const settings=f.service.calendar.store.settings();
    f.service.calendar.settings({expectedVersion:settings.version,calendars:[{id:'routine',enabled:true,agentAccess:'titles'}]});
    const range={from:new Date(day).toISOString(),to:new Date(day+86_400_000).toISOString()};
    const response=await f.api.request('/api/calendar?'+new URLSearchParams(range));
    assert.equal(response.status,200);
    const snapshot=await response.json();
    assert.equal(snapshot.settings.timeZone,'UTC');
    const events=snapshot.events.filter((event:{source:string;routine?:{routineId:string}})=>event.source==='routine'&&event.routine?.routineId==='reader');
    assert.equal(events.length,1);assert.equal(events[0].start,expected);
    assert.equal((await f.service.workflows.detail('reader')).schedule.timezone,schedule.timezone);
  } finally {await f.close();}
});

test('date-only routine receipts use the routine day when its occurrence crosses UTC midnight',()=>{
  const previous=boardSettings();setBoardSettings({...previous,timezone:'UTC'});
  try {
    const events=projectRoutines([{id:'reader',title:'Reader',timezone:'America/New_York',rules:['FREQ=DAILY;BYHOUR=23;BYMINUTE=30']}],
      [{routineId:'reader',name:'Reader',runId:'day-receipt',day:'2026-11-08',startedAt:null,finishedAt:null,outcome:'done',outputUrl:null,cause:null}],
      {from:'2026-11-09T00:00:00Z',to:'2026-11-10T00:00:00Z'},new Date('2026-11-09T12:00:00Z'));
    assert.equal(events.length,1);assert.equal(events[0].start,'2026-11-09T04:30:00.000Z');
    assert.equal(events[0].routine?.outcome,'done');
  } finally {setBoardSettings(previous);}
});

test('Santiago recall windows use the first instant of a day whose midnight is skipped',()=>{
  const previous=boardSettings();setBoardSettings({...previous,timezone:'America/Santiago'});
  try {
    const window=workWindow('2026-09-07');
    assert.deepEqual(window,{sourceDate:'2026-09-06',from:'2026-09-06T04:00:00.000Z',to:'2026-09-07T03:00:00.000Z'});
    assert.equal(Date.parse(window.to)-Date.parse(window.from),23*3_600_000);
    assert.equal(workWindow('2026-09-06').to,window.from,'adjacent recall windows meet without a gap');
    const day=new Intl.DateTimeFormat('en-CA',{timeZone:'America/Santiago'});
    assert.equal(day.format(Date.parse(window.from)-1),'2026-09-05');
    assert.equal(day.format(Date.parse(window.from)),'2026-09-06');
  } finally {setBoardSettings(previous);}
});

test('a day start preserves the earliest occurrence and never invents an invalid or skipped date',()=>{
  assert.equal(firstInstantOfDay('2026-11-01','America/New_York'),'2026-11-01T04:00:00.000Z');
  assert.equal(firstInstantOfDay('2026-02-30','UTC'),null);
  assert.equal(firstInstantOfDay('2011-12-30','Pacific/Apia'),null);
});
