import test from 'node:test';
import assert from 'node:assert/strict';
import {sessionAliases,threadFlow,taskFlow,resolveFlow,flowKey,sharedSessions} from '../src/lib/flows';
import {demoSnapshot} from '../server/demo';
import type {AgentSession,Ticket,WorkThread} from '../shared/contracts';
import type {WorkspaceIndex} from '../src/state/workspace';

function fixture(){
 const one={id:'happier:one',nativeId:'native-one',bridgeId:'one',identity:{aliases:['codex:native-one']},provider:'codex'} as AgentSession;
 const two={id:'claude:two',nativeId:'two',provider:'claude'} as AgentSession;
 const tasks=['github:issue','local:second','local:empty'].map((id,i)=>({...demoSnapshot().tickets[i],id,threadIds:[],aliases:i===0?['github:old-item']:[]} as Ticket));
 const a={id:'a',title:'Implementation',ticketIds:['github:old-item','local:second'],sessionIds:['happier:one','codex:native-one'],createdAt:'',updatedAt:''} as WorkThread;
 const b={id:'b',title:'Review',ticketIds:['github:issue'],sessionIds:['happier:one','claude:two'],createdAt:'',updatedAt:''} as WorkThread;
 const snapshot={...demoSnapshot(),sessions:[one,two],tickets:tasks,threads:[a,b]};
 const index:WorkspaceIndex={sessions:new Map([[one.id,one],[two.id,two]]),threads:new Map([[a.id,a],[b.id,b]]),tickets:new Map(tasks.map(t=>[t.id,t]))};
 index.tickets.set('github:old-item',tasks[0]);
 const known=sessionAliases(snapshot.sessions),canon=(id:string)=>known.get(id)?.id??id;
 return {snapshot,index,known,canon,tasks,a,b};
}

test('flow scope canonicalizes bridge/native aliases and gathers each linked session once',()=>{
 const {snapshot,index,known,canon,tasks,a}=fixture();
 assert.equal(threadFlow(a,canon,known).sessions.size,1);
 const task=taskFlow(tasks[0],snapshot,index,canon,known);
 assert.deepEqual([...task.sessions].sort(),['claude:two','happier:one']);assert.deepEqual(task.threadIds.sort(),['a','b']);
 const empty=resolveFlow(flowKey('task','local:empty'),snapshot,index,canon,known);assert.equal(empty.state,'unthreaded');assert.equal('flow' in empty?empty.flow.sessions.size:-1,0);
 assert.equal(resolveFlow('fil:missing',snapshot,index,canon,known).state,'missing');
});
test('task flows expose overlap even when two tasks share the same work thread',()=>{
 const {snapshot,index,known,canon,tasks}=fixture();
 snapshot.threads=snapshot.threads.filter(t=>t.id==='a');index.threads.delete('b');
 const second=taskFlow(tasks[1],snapshot,index,canon,known);
 assert.equal(sharedSessions(second,snapshot,canon),1);
});
