import test from 'node:test';
import assert from 'node:assert/strict';
import {demoSnapshot} from '../server/demo';
import {demoLearning} from '../server/personal';
import {buildChatModel,hideWorkerGroups} from '../src/lib/chats';
import {lineageOf,readRosterFilters} from '../src/lib/roster';
import {planActions,isClosedStatus,knownLevel,layoutStages} from '../src/lib/personal';
import {batchOf,clampSize,reasonKey} from '../src/lib/terminal';
import {demoWorkflows} from '../server/personal';
test('worker-only projects hide by provenance while ordinary reader-named projects remain visible',()=>{
 const base=demoSnapshot().sessions[0];const rows=[{...base,id:'reader-worker',nativeId:'worker',spawnedBy:{parentSessionId:'absent',parentNativeId:'absent',childRef:'worker',address:'conversation' as const,relation:'spawn' as const,source:'Synthetic launcher'},project:{id:'workers',name:'reader-17',root:'/demo/reader-17',source:'cwd' as const}},
  {...base,id:'scheduled-run',nativeId:'job',spawnedBy:null,worker:{workflow:'work-recall' as const,role:'reader',observedAt:null},project:{id:'scheduled',name:'reader-19',root:'/demo/reader-19',source:'cwd' as const}},
  {...base,id:'human-chat',nativeId:'human',worker:undefined,spawnedBy:null,project:{id:'ordinary',name:'reader-18',root:'/demo/reader-18',source:'cwd' as const}}];
 const env={sessions:rows,lineage:lineageOf(rows,new Map(rows.map(s=>[s.id,s]))),needsOf:()=>0,providerLabel:()=>'',keep:new Set<string>()};
 const model=buildChatModel(env,readRosterFilters('?group=project'),new Map()),options={show:false,grouped:true,keep:new Set<string>(),needsOf:()=>0};
 const result=hideWorkerGroups(model,options);assert.equal(result.hidden.groups,1);assert.equal(result.model.groups[0].name,'reader-18');
 assert.deepEqual(result.model.scheduled?.nodes.map(node=>node.session.id),['scheduled-run']);
 assert.equal(hideWorkerGroups(model,{...options,show:true}).hidden.groups,0);
 assert.equal(hideWorkerGroups(model,{...options,keep:new Set(['reader-worker'])}).hidden.groups,0);
 assert.equal(hideWorkerGroups({...model,filtering:true},options).hidden.groups,0);
});
test('today and upcoming work are distinct from an unresolved old backlog',()=>{
 const action=demoLearning().actions[0];const plan=planActions([{...action,id:'old',date:'2026-09-29'},{...action,id:'future',date:'2026-10-24'},{...action,id:'today',date:'2026-10-22'},{...action,id:'closed',date:'2026-10-22',status:'Remplacée par le nouveau test'},{...action,id:'undated',date:null}],'2026-10-21T23:30:00Z');
 assert.equal(plan.sourceDay,'2026-10-22');assert.equal(plan.today[0].id,'today');assert.equal(plan.upcoming[0].id,'future');assert.equal(plan.overdue[0].id,'old');assert.equal(plan.undated[0].id,'undated');
 assert.equal(isClosedStatus('pas faite'),false);assert.equal(isClosedStatus('reportée'),false);assert.equal(isClosedStatus('annulée'),true);assert.equal(knownLevel(demoLearning().skills[2]),null);
});
test('terminal batches preserve emoji boundaries and resize values fit the actual server schema',()=>{
 const value='x'.repeat(4095)+'🙂'+'z';const first=batchOf(value);assert.equal(first.length,4095);assert.equal(first+batchOf(value.slice(first.length)),value);
 assert.deepEqual(clampSize(600,3),{cols:400,rows:6});assert.equal(clampSize(NaN,20),null);assert.equal(reasonKey('TERMINAL_NOT_SHARED'),'not-shared');assert.equal(reasonKey('NATIVE_ID_MISSING'),'native-id-missing');
});
test('workflow diagrams follow only supplied edges and keep unknown stages unknown',()=>{
 const w=demoWorkflows().workflows[0],layout=layoutStages(w);assert.equal(layout.edges.length,w.edges.length);assert.equal(layout.nodes.at(-1)?.stage.state,'unknown');
 const disconnected=layoutStages({...w,edges:[]});assert.equal(disconnected.edges.length,0);assert.equal(disconnected.nodes.length,w.stages.length);
});
