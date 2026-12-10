import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {BoardService} from '../server/service';
import {BoardStore} from '../server/store';
import {createApi} from '../server/app';
import {demoSnapshot} from '../server/demo';

test('the HTTP ticket, session, artifact, course and index views share canonical relations without private learning payloads',async()=>{
 const home=await mkdtemp(join(tmpdir(),'work-api-')),store=new BoardStore(':memory:'),service=new BoardService({home,dataDir:home,port:47831,demo:true,config:{sessionRoots:[]}},store);
 const workspace=demoSnapshot(),nativeId=randomUUID(),sessionId='claude:'+nativeId,task={...workspace.tickets[0],id:'github:A',aliases:['github:item-A'],repository:'org/repo',number:1,url:'https://github.com/org/repo/issues/1'};
 workspace.tickets=[task];workspace.sessions=[{...workspace.sessions[0],id:sessionId,nativeId,provider:'claude'}];workspace.inputRequests=[];workspace.threads=[];
 service.snapshot=async()=>workspace;
 service.artifacts.listForView=async()=>[{id:'retry-note',title:'Retry',kind:'explanation',format:'document',summary:'The mechanism',revision:'artifact-v1',creator:{provider:'claude',nativeId},links:[{kind:'ticket',id:'org/repo#1',label:'Task'}],courseId:'recovery',conceptIds:[],registeredAt:new Date().toISOString(),questions:[{guidance:{solution:'PRIVATE_API_CANARY'}}]} as any];
 service.artifacts.coursesForWork=async()=>[{id:'recovery',title:'Recovery',revision:'course-v1',artifactIds:['retry-note'],sections:[],concepts:[],consolidation:null,attempts:[{text:'PRIVATE_COURSE_CANARY'}]} as any];
 const app=createApi(service);
 try{
  const get=async(path:string)=>{const r=await app.request('http://127.0.0.1:47831'+path);assert.equal(r.status,200);const text=await r.text();assert.doesNotMatch(text,/PRIVATE_API_CANARY|PRIVATE_COURSE_CANARY/);return JSON.parse(text);};
  const work=await get('/api/work');assert.equal(work.tickets[0].artifacts[0].id,'retry-note');assert.equal(work.tickets[0].courses[0].id,'recovery');
  const ticket=await get('/api/tickets/github%3Aitem-A/work');assert.equal(ticket.ticket.id,'github:A');
  const session=await get('/api/sessions/'+encodeURIComponent(sessionId)+'/work');assert.equal(session.artifacts[0].id,'retry-note');assert.deepEqual(session.tickets,[]);
  const artifact=await get('/api/artifacts/retry-note/work');assert.equal(artifact.tickets[0].ticket.id,'github:A');
  const course=await get('/api/courses/recovery/work');assert.deepEqual(course.tickets[0].viaArtifactIds,['retry-note']);
  const index=await get('/api/work/index');assert.equal(index.relations.length,3);assert.ok(index.entities.some((e:any)=>e.kind==='project'&&e.id==='repository:org/repo'));
  assert.equal((await app.request('http://127.0.0.1:47831/api/artifacts/missing/work')).status,404);
 }finally{service.workDelivery.stop();service.inputDelivery.stop();service.channel.stop();store.close();await rm(home,{recursive:true,force:true});}
});
