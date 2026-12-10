import test from 'node:test';
import assert from 'node:assert/strict';
import type {LearningSnapshot,PersonalSource,TrialSlot} from '../shared/personal';
import {coachRequest,openActions,shortSession,slotStatus,slotToShow} from '../src/lib/plan';

const slot=(over:Partial<TrialSlot>={}):TrialSlot=>({n:3,date:'2026-10-24',title:'Synthetic slot',dir:'/demo/slot',file:'test_x.py',check:'python3 check.py',reminders:0,declared:null,result:null,state:'prepared',...over});
const source=(id:string,path:string):PersonalSource=>({id,label:id,path,available:true,modifiedAt:null,readAt:'2026-10-24T17:00:00Z',warning:null});

test('a start after a failed check shows the start, not the old failure',()=>{
 const failed={at:'2026-10-24T19:00:00+02:00',exit:1,lastLine:'FAIL: synthetic'};
 const started=slotStatus(slot({state:'started',declared:{answer:'start',at:'2026-10-24T19:30:00+02:00',to:null},result:failed}));
 assert.equal(started.key,'started');assert.equal(started.at,'2026-10-24T19:30:00+02:00');
 assert.equal(slotStatus(slot({state:'result-recorded',result:failed})).key,'failed');
 assert.equal(slotStatus(slot({state:'result-recorded',result:{...failed,exit:0}})).key,'passed');
 assert.equal(slotStatus(slot({state:'unknown',result:failed})).key,'unknown');
 assert.equal(slotStatus(slot({state:'no-attempt-recorded',date:'2026-10-23'})).key,'noAttempt');
});

test('the Coach card keeps the Coach request when another session lists one first',()=>{
 const snapshot:Pick<LearningSnapshot,'checkpoints'|'sources'>={
  sources:[source('outside','/demo/learning/sessions/work-2026-10-24.md'),source('coach','/demo/learning/sessions/coach/coach-request.md')],
  checkpoints:[
   {id:'outside-request',skillId:'core:python',status:'awaiting_attempt',next:'Another session',sourceId:'outside',sessionIds:[]},
   {id:'coach-request',skillId:'core:agent-loop',status:'awaiting_attempt',next:'The Coach request',sourceId:'coach',sessionIds:[]},
  ]};
 assert.equal(coachRequest(snapshot)?.id,'coach-request');
 assert.equal(coachRequest({...snapshot,checkpoints:[snapshot.checkpoints[0]]}),null);
});

test('today shows its own slot, else the next one, and open actions by deadline',()=>{
 const trial={sourceId:'t',startHour:19,required:3,requiredPython:1,total:3,attempts:0,slots:[slot({n:1,date:'2026-10-23'}),slot({n:2,date:'2026-10-25'}),slot({n:3,date:'2026-10-26'})]};
 assert.equal(slotToShow(trial,'2026-10-24')?.n,2);assert.equal(slotToShow(trial,'2026-10-27'),null);
 const action=(id:string,due:string|null,state:'open'|'done'='open')=>({id,title:id,detail:null,date:'2026-10-24',due,state,link:null,source:'synthetic',sourceId:'s'});
 assert.deepEqual(openActions([action('later',null),action('done','2026-10-25T10:00:00Z','done'),action('soon','2026-10-28T13:00:00Z')]).map(a=>a.id),['soon','later']);
 assert.equal(shortSession('claude:a4949f5b-9335-47d4-8f1d-1ec6aa382e91'),'a4949f5b');
});
