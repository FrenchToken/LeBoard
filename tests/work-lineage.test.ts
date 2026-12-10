import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {demoSnapshot} from '../server/demo';
import {projectWork} from '../server/work-projection';
import {workLineage} from '../server/work-lineage';
import {codexMetadata} from '../server/native-catalog';
import type {AgentSession} from '../shared/contracts';
import type {WorkAssignment} from '../shared/work';

const root='codex:11111111-1111-4111-8111-111111111111',child='codex:22222222-2222-4222-8222-222222222222',leaf='claude:33333333-3333-4333-8333-333333333333';
const session=(id:string,parent?:string):AgentSession=>({...demoSnapshot().sessions[0],id,nativeId:id.split(':')[1],provider:id.startsWith('codex:')?'codex':'claude',title:id===root?'Coordinator':id===child?'Worker':'Reviewer',
 nativeName:null,spawnedBy:parent?{parentSessionId:parent,parentNativeId:parent.split(':')[1],childRef:id,address:'conversation',relation:'spawn',source:id===leaf?'La Régie native launch receipt':'Codex thread_spawn_edges'}:null});

test('native parent and root are identical on ticket, session and historical assignment projections',()=>{
 const snapshot=demoSnapshot();snapshot.sessions=[session(root),session(child,root),session(leaf,child)];
 const ticket=snapshot.tickets[0];
 const assignments=['human','native-tool','delegation'].map((kind,i)=>({id:`a${i}`,ticketId:ticket.id,ticket,sessionId:leaf,role:'reviewer',lifecycle:i===2?'ended':'active',source:{kind,actorSessionId:'codex:not-the-parent'},declaration:null} as unknown as WorkAssignment));
 const view=projectWork(snapshot,assignments),agents=[...view.tickets[0].agents,...view.tickets[0].endedAgents];
 for(const agent of agents){assert.deepEqual(agent.parent,{sessionId:child,name:'Worker',provider:'codex'});assert.deepEqual(agent.root,{sessionId:root,name:'Coordinator',provider:'codex'});}
 for(const ticket of view.sessions.find(s=>s.sessionId===leaf)!.tickets){assert.deepEqual(ticket.parent,agents[0].parent);assert.deepEqual(ticket.root,agents[0].root);}
 assert.equal(view.sessions.find(s=>s.sessionId===root)!.parent,null);
 assert.equal(view.sessions.find(s=>s.sessionId===root)!.root.sessionId,root);
});

test('native containing conversations count for Claude children; assignments and names do not establish a parent',()=>{
 const s=session(leaf,root);s.spawnedBy!.source='Claude parent conversation';s.spawnedBy!.relation='parent-conversation';
 const index=workLineage([s,session(root)]);
 assert.equal(index.get(leaf).parent?.sessionId,root);
 const unknown=session(child);unknown.title='H2 · child of Coordinator';unknown.branch='coordinator/work';
 const snapshot=demoSnapshot();snapshot.sessions=[unknown,session(root)];
 const ticket=snapshot.tickets[0],assignment={id:'a',ticketId:ticket.id,ticket,sessionId:child,role:'implementer',lifecycle:'active',source:{kind:'delegation',actorSessionId:root}} as unknown as WorkAssignment;
 const agent=projectWork(snapshot,[assignment]).tickets[0].agents[0];
 assert.equal(agent.parent,null);assert.equal(agent.coordinator,null);assert.equal(agent.root.sessionId,child);
 unknown.spawnedBy={...s.spawnedBy!,source:'Shared thread hint'};
 assert.equal(workLineage([unknown]).get(child).parent,null);
});

test('missing parents retain their proven ID; cycles fail closed and names use native aliases',()=>{
 const missing=workLineage([session(child,root)]).get(child);
 // #209: the proven ID stays in sessionId; the shown name is never an id.
 assert.deepEqual(missing.root,{sessionId:root,name:'Codex conversation',provider:'codex'});
 const renamed=session(root);renamed.id='registered-root';renamed.identity={nativeId:root.slice(6),nativeIdSource:'provider',bridgeId:null,aliases:[root]};
 assert.equal(workLineage([renamed,session(child,root)]).get(child).root.name,'Coordinator');
 const cycles=workLineage([session(root,child),session(child,root),session(leaf,child)]);
 for(const id of [root,child,leaf])assert.deepEqual(cycles.get(id),{parent:null,root:{sessionId:id,name:id===root?'Coordinator':id===child?'Worker':'Reviewer',provider:id===leaf?'claude':'codex'}});
 assert.equal(cycles.warnings.size,3);
});

test('Codex native edge and source metadata agree or expose no parent',async()=>{
 const home=await mkdtemp(join(tmpdir(),'work-lineage-'));await mkdir(join(home,'.codex'));
 const db=new DatabaseSync(join(home,'.codex/state_1.sqlite'));
 try{
  db.exec('CREATE TABLE threads(id TEXT,source TEXT,updated_at INTEGER);CREATE TABLE thread_spawn_edges(parent_thread_id TEXT,child_thread_id TEXT)');
  const r=root.slice(6),c=child.slice(6),other=leaf.slice(7),source=JSON.stringify({subagent:{thread_spawn:{parent_thread_id:r}}});
  db.prepare('INSERT INTO threads VALUES(?,?,?)').run(c,source,1);
  let metadata=(await codexMetadata(home)).get(c)!;
  assert.equal(metadata.spawnedBy?.parentSessionId,root);assert.equal(metadata.spawnedBy?.source,'Codex threads.source.subagent.thread_spawn');
  db.prepare('INSERT INTO thread_spawn_edges VALUES(?,?)').run(r,c);
  metadata=(await codexMetadata(home)).get(c)!;assert.equal(metadata.spawnedBy?.source,'Codex thread_spawn_edges');
  db.prepare('INSERT INTO thread_spawn_edges VALUES(?,?)').run(other,c);
  assert.equal((await codexMetadata(home)).get(c)?.spawnedBy,null);
  db.exec('DELETE FROM thread_spawn_edges');db.prepare('INSERT INTO thread_spawn_edges VALUES(?,?)').run(other,c);
  assert.equal((await codexMetadata(home)).get(c)?.spawnedBy,null);
 }finally{db.close();await rm(home,{recursive:true,force:true});}
});
