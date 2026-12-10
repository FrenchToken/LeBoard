import test from 'node:test';
import assert from 'node:assert/strict';
import {demoSnapshot} from '../server/demo';
import {projectWork} from '../server/work-projection';
import type {AgentSession} from '../shared/contracts';
import type {WorkAssignment,WorkRuntimeObservation} from '../shared/work';
const at='2026-10-27T10:00:00.000Z',root='codex:11111111-1111-4111-8111-111111111111',child='codex:22222222-2222-4222-8222-222222222222';
const observation=(id:string,state:WorkRuntimeObservation['state']='working'):WorkRuntimeObservation=>({sessionId:id,state,since:at,evidence:{source:'Codex native writer and reconciled rollout',ref:id+':turn',observedAt:at},expiresAt:'2026-10-27T10:00:30.000Z',reason:null,
 native:{turnId:'turn',writerPid:1,writerStartedAt:'2026-10-27T09:00:00.000Z',reconciled:true,readBytes:10,totalBytes:10}});
function fixture(){
 const snapshot=demoSnapshot(),ticket=snapshot.tickets[0];snapshot.inputRequests=[];
 const s=(id:string):AgentSession=>({...snapshot.sessions[0],id,nativeId:id.slice(6),provider:'codex',spawnedBy:null,nativeSignal:null});
 snapshot.sessions=[s(root),{...s(child),spawnedBy:{parentSessionId:root,parentNativeId:root.slice(6),childRef:child,address:'conversation',relation:'spawn',source:'Codex thread_spawn_edges'}}];
 const a={id:'assignment',ticketId:ticket.id,ticket,sessionId:root,role:'coordinator',lifecycle:'active',source:{kind:'human'},declaration:null} as unknown as WorkAssignment;
 const view=(runtime:WorkRuntimeObservation[])=>projectWork(snapshot,[a],runtime,at);
 return {snapshot,a,view};
}
test('a coordinator works through an active native child even while its own turn is idle or unavailable',()=>{
 const f=fixture();
 for(const own of [[],[observation(root,'idle')],[observation(root,'unknown')]]){
  const view=f.view([...own,observation(child)]),agent=view.tickets[0].agents[0];
  assert.equal(agent.status,'working');assert.equal(agent.runtimeObservation?.children?.[0].sessionId,child);
  assert.equal(agent.runtimeObservation?.native,undefined,'A child turn is never presented as the coordinator native turn');
  assert.equal(view.sessions.find(s=>s.sessionId===root)?.runtimeObservation?.state,'working');
  if(own[0]?.state==='idle')assert.deepEqual(agent.signals.map(s=>s.status),['working','idle']);
 }
 f.a.role='implementer';assert.equal(f.view([observation(child)]).tickets[0].agents[0].status,'unknown');
});
test('stale, disconnected, unqualified or unreconciled children do not imply working',()=>{
 const f=fixture();
 for(const childSignal of [observation(child,'idle'),observation(child,'unknown'),{...observation(child),native:undefined},
  {...observation(child),expiresAt:at},{...observation(child),evidence:{source:'Codex native writer',ref:child,observedAt:'2026-10-27T08:00:00.000Z'}},
  {...observation(child),evidence:{source:'Codex native writer',ref:child,observedAt:'2026-10-27T10:01:00.000Z'}},
  {...observation(child),evidence:{source:'Declared working',ref:child,observedAt:at}}])assert.equal(f.view([childSignal]).tickets[0].agents[0].status,'unknown');
 f.snapshot.sessions[1].spawnedBy=null;
 assert.equal(f.view([observation(child)]).tickets[0].agents[0].status,'unknown','A shared folder or ticket is not a native edge');
});
test('own native and Board-owned turns establish work; explicit blockers retain priority over child activity',()=>{
 const f=fixture();
 assert.equal(f.view([observation(root)]).tickets[0].agents[0].status,'working');
 const own=f.view([{...observation(root),native:undefined,evidence:{source:'Board-owned native turn',ref:'board-run',observedAt:at}}]).tickets[0].agents[0];
 assert.equal(own.status,'working');assert.equal(own.runtimeObservation?.children,undefined);
 f.a.declaration={state:'blocked',since:at,reason:'Needs a verified input',waitingOn:null,evidence:{source:'Explicit work declaration',ref:'tool',observedAt:at}};
 assert.deepEqual(f.view([observation(child)]).tickets[0].agents[0].signals.map(s=>s.status),['blocked','working']);
});
test('native grandchildren contribute once and stop contributing after their turn ends',()=>{
 const f=fixture(),leaf='codex:33333333-3333-4333-8333-333333333333';
 f.snapshot.sessions.push({...f.snapshot.sessions[1],id:leaf,nativeId:leaf.slice(6),spawnedBy:{...f.snapshot.sessions[1].spawnedBy!,parentSessionId:child,parentNativeId:child.slice(6)}});
 let view=f.view([observation(leaf)]);
 assert.deepEqual(view.tickets[0].agents[0].runtimeObservation?.children?.map(c=>c.sessionId),[leaf]);
 assert.equal(view.sessions.find(s=>s.sessionId===child)?.runtimeObservation?.state,'working');
 view=f.view([observation(leaf,'idle'),observation(root,'idle')]);assert.equal(view.tickets[0].agents[0].status,'idle');
});
