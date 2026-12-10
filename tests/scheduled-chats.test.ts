import test from 'node:test';
import assert from 'node:assert/strict';
import type { AgentSession } from '../shared/contracts';
import { demoSnapshot } from '../server/demo';
import { buildChatModel, partitionScheduled, primaryRecent, SCHEDULED_KEY, type ChatNode } from '../src/lib/chats';
import { lineageOf, readRosterFilters } from '../src/lib/roster';
import { NO_PREFERENCES } from '../src/state/preferences';

const row=(id:string):AgentSession=>({...demoSnapshot().sessions[0],id,nativeId:id,title:id,nativeName:id,nativeTitle:null,identity:undefined,
 registration:null,preferences:{...NO_PREFERENCES},archived:null,spawnedBy:null,worker:undefined,nativeActions:undefined,
 directory:'/example/evening',project:{id:'evening',name:'evening',root:'/example/evening',source:'cwd'}});
const run=(id:string):AgentSession=>({...row(id),worker:{workflow:'course-consolidation',role:'Consolidation',observedAt:null}});
const child=(id:string,parent:AgentSession):AgentSession=>({...row(id),spawnedBy:{parentSessionId:parent.id,parentNativeId:parent.nativeId!,childRef:id,address:'conversation',relation:'spawn',source:'Synthetic launch'}});
const environment=(sessions:AgentSession[],needsOf=(s:AgentSession)=>0)=>({sessions,lineage:lineageOf(sessions,new Map(sessions.map(s=>[s.id,s]))),needsOf,providerLabel:(s:AgentSession)=>s.provider,keep:new Set<string>()});
const ids=(nodes:ChatNode[]):string[]=>nodes.flatMap(n=>[n.session.id,...ids(n.children)]);
const ordinary=(model:ReturnType<typeof buildChatModel>)=>ids([...model.pinned,...model.groups.flatMap(g=>g.nodes)]);

test('a native job receipt takes precedence over pin, promotion, fork label and selection',()=>{
 const job=run('scheduled');job.preferences={...NO_PREFERENCES,pinned:true,promoted:true};
 job.nativeActions={...(demoSnapshot().sessions[0].nativeActions!),forkedFrom:{provider:'claude',nativeId:'prior'}};
 const human=row('human in evening'),fork=child('human fork',job);fork.nativeActions={...job.nativeActions,forkedFrom:{provider:'claude',nativeId:job.nativeId!}};
 const e=environment([job,human,fork]);e.keep.add(job.id);
 const partition=partitionScheduled(e.sessions,e.lineage);
 assert.deepEqual([...partition.scheduled],[job.id]);assert.equal(partition.runOf.get(job.id),job.id);
 for(const group of ['none','project'] as const){
  const model=buildChatModel(e,{...readRosterFilters(''),group},new Map());
  assert.equal(model.pinned.length,0);assert.equal(model.scheduled?.key,SCHEDULED_KEY);assert.equal(model.scheduled?.runs,1);
  assert.deepEqual(ids(model.scheduled!.nodes),[job.id]);assert.deepEqual(new Set(ordinary(model)),new Set([human.id,fork.id]));
  const recent=primaryRecent(model,{keep:e.keep,sort:'interaction',dir:'desc',needsOf:e.needsOf}).model;
  assert.ok(!ordinary(recent).includes(job.id));assert.equal(recent.scheduled?.runs,1);
  assert.ok(recent.nodes.has(job.id),'Selected jobs keep their native row metadata');
 }
});

test('scheduled families stay apart while independent main forks stay main',()=>{
 const job=run('scheduled'),worker=child('child',job),grandchild=child('grandchild',worker),fork=child('fork',job);
 fork.nativeActions={...(demoSnapshot().sessions[0].nativeActions!),forkedFrom:{provider:'claude',nativeId:job.nativeId!}};
 const belowFork=child('fork child',fork),e=environment([job,worker,grandchild,fork,belowFork]);
 const partition=partitionScheduled(e.sessions,e.lineage);
 assert.deepEqual(new Set(partition.scheduled),new Set([job.id,worker.id,grandchild.id]));
 assert.equal(partition.runOf.get(grandchild.id),job.id);
 const model=buildChatModel(e,readRosterFilters(''),new Map());
 assert.deepEqual(new Set(ids(model.scheduled!.nodes)),new Set([job.id,worker.id,grandchild.id]));
 assert.deepEqual(new Set(ordinary(model)),new Set([fork.id,belowFork.id]));
});

test('search keeps run matches in Scheduled tasks without duplicating them in ordinary projects',()=>{
 const job=run('scheduled needle'),human=row('human'),e=environment([job,human]);
 for(const group of ['none','project'] as const){
  const model=buildChatModel(e,{...readRosterFilters(''),group,q:'needle'},new Map());
  assert.deepEqual(ordinary(model),[]);assert.deepEqual(ids(model.scheduled!.nodes),[job.id]);assert.equal(model.scheduled!.runs,1);
 }
});

test('archived scheduled runs follow the archive filter',()=>{
 const job=run('scheduled');job.archived={at:'2026-10-23T12:00:00Z'};
 const e=environment([job,row('human')]);
 assert.equal(buildChatModel(e,readRosterFilters(''),new Map()).scheduled,null);
 const archived=buildChatModel(e,{...readRosterFilters(''),archived:'archived'},new Map());
 assert.equal(archived.scheduled?.runs,1);assert.deepEqual(ordinary(archived),[]);
});

test('question counts do not cross from a scheduled family into an ordinary project',()=>{
 const human=row('human'),job={...child('scheduled',human),worker:run('unused').worker},worker=child('worker',job);
 const e=environment([human,job,worker],s=>s.id===job.id?2:s.id===worker.id?1:0);
 const model=buildChatModel(e,readRosterFilters(''),new Map());
 assert.equal(model.groups[0].needs,0);assert.equal(model.scheduled?.needs,3);
 assert.equal(ids([...model.pinned,...model.groups.flatMap(g=>g.nodes),...model.scheduled!.nodes]).length,3);
});
