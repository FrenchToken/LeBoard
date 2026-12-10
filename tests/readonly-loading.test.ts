import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp,mkdir,writeFile,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { NativeSessions } from '../server/native-sessions';
import { NativeActions } from '../server/native-actions';
import type { TerminalHost,TerminalInventory } from '../server/terminal-host';
import type { LocalPresence } from '../server/presence';
import { BoardService } from '../server/service';
import { BoardStore } from '../server/store';
import { createApi } from '../server/app';
import { demoSnapshot } from '../server/demo';

const deferred=<T>()=>{let resolve!:(v:T)=>void;const promise=new Promise<T>(r=>resolve=r);return {promise,resolve};};

test('native render data waits for a complete catalogue but does not block on later source checks', {timeout:5000},async()=>{
 const home=await mkdtemp(join(tmpdir(),'mb-readonly-catalog-')),project=join(home,'project'),folder=join(home,'.claude/projects/p'),id=randomUUID();
 let gate:ReturnType<typeof deferred<void>>|null=deferred<void>();
 const presence={read:async()=>{await gate?.promise;return {records:[],sources:[]};}} as unknown as LocalPresence;
 const native=new NativeSessions({home,dataDir:home,demo:false,port:1,config:{sessionRoots:[project]}},presence);
 try{
  await mkdir(folder,{recursive:true});await mkdir(project);
  const file=join(folder,id+'.jsonl');await writeFile(file,JSON.stringify({type:'user',sessionId:id,cwd:project,timestamp:'2026-10-27T12:00:00Z',message:{role:'user',content:'Synthetic saved conversation'}})+'\n');
  assert.deepEqual(native.forView(),[]);assert.equal(native.discoveryPending,true);gate!.resolve();await native.list();
  const cached=native.forView();assert.equal(cached.length,1);assert.equal(native.discoveryPending,false);
  await rm(file);gate=deferred<void>();const fresh=native.list(true);let done=false;void fresh.then(()=>{done=true;});
  assert.equal(native.forView().length,1,'Retain the completed catalogue during a blocked refresh');await Promise.resolve();assert.equal(done,false);
  gate.resolve();await fresh;assert.equal(native.forView().length,0);assert.equal(native.discoveryPending,false,'An observed empty catalogue is not still loading');
 }finally{gate?.resolve();await rm(home,{recursive:true,force:true});}
});

test('readonly terminal decoration is nonblocking while ordinary checks still wait for fresh inventory', {timeout:3000},async()=>{
 const db=new DatabaseSync(':memory:'),gate=deferred<TerminalInventory>();let inventories=0,actions=0,freshChecks=0;
 const host={inventory:()=>{inventories++;return gate.promise;},focus:async()=>{actions++;},launch:async()=>{actions++;throw Error('Unexpected launch');},showCodex:async()=>{actions++;},showClaude:async()=>{actions++;}} as unknown as TerminalHost;
 const s={...demoSnapshot().sessions[0],id:'claude:'+randomUUID(),nativeId:randomUUID(),provider:'claude' as const,presence:{status:'open' as const,pid:987654,surface:'terminal' as const,source:'Synthetic presence',observedAt:new Date().toISOString(),startedAt:null}};
 const native=new NativeActions(db,async()=>{freshChecks++;return {sessions:[s],sources:[{provider:'claude',available:true,checkedAt:new Date().toISOString(),error:null}]};},host);
 try{
  const shown=await native.decorate([s],true);assert.equal(shown.length,1);assert.equal(inventories,1);
  let fullDone=false;const full=native.decorate([s]).then(v=>{fullDone=true;return v;});await Promise.resolve();assert.equal(fullDone,false);assert.equal(inventories,2);
  gate.resolve({processes:[],panes:[],clients:[]});await full;
  try{await native.act(s,'open',randomUUID());}catch{/* A missing real owner may be refused. */}
  assert.equal(freshChecks,1,'An action must re-check its native source');assert.ok(inventories>=3,'An action must not use the render inventory');assert.equal(actions,0);
 }finally{gate.resolve({processes:[],panes:[],clients:[]});db.close();}
});

test('workspace and work HTTP reads do not await unrelated source discovery; full source reads keep fresh semantics', {timeout:5000},async()=>{
 const home=await mkdtemp(join(tmpdir(),'mb-readonly-service-')),store=new BoardStore(':memory:'),service=new BoardService({home,dataDir:home,demo:false,port:47831,config:{sessionRoots:[]}},store),gate=deferred<void>();
 const demo=demoSnapshot(),data={project:demo.project,tickets:demo.tickets,statuses:demo.statuses,fetchedAt:'2026-10-27T12:00:00Z',stale:false,projects:demo.projects};let oldReads=0,viewReads=0;
 service.github.get=async()=>{oldReads++;await gate.promise;return data;};service.github.forView=async()=>{viewReads++;return data;};
 service.bridge.list=async()=>{await gate.promise;return [];};service.bridge.forView=()=>[];
 service.native.list=async()=>{await gate.promise;return [];};service.native.forView=()=>[];
 service.nativeInputs.read=async()=>{await gate.promise;return [];};service.nativeInputs.forView=()=>[];
 service.nativeActions.decorate=async sessions=>sessions;
 service.codexActivity.forView=()=>({observations:[],pending:true});
 try{
  const api=createApi(service),response=await api.request('/api/workspace');assert.equal(response.status,200);
  const workspace=await response.json();assert.equal(workspace.tickets.length,demo.tickets.length);assert.equal(workspace.discoveryPending,true);assert.equal(oldReads,0);assert.equal(viewReads,1);
  const work=await (await api.request('/api/work')).json();assert.equal(work.discoveryPending,true);assert.equal(work.tickets.length,demo.tickets.length);assert.equal(oldReads,0);
  let settled=false;const full=service.snapshot().then(()=>{settled=true;});await Promise.resolve();assert.equal(settled,false);assert.equal(oldReads,1);gate.resolve();await full;
 }finally{gate.resolve();store.close();await rm(home,{recursive:true,force:true});}
});
