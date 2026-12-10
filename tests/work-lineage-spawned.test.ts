import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {demoSnapshot} from '../server/demo';
import {desktopCatalog,withDesktopMetadata} from '../server/desktop-catalog';
import {workLineage} from '../server/work-lineage';
import {projectWork} from '../server/work-projection';
import type {AgentSession} from '../shared/contracts';
import type {DesktopSession} from '../server/native-apps';
import type {WorkAssignment} from '../shared/work';

const session=():AgentSession=>{const id=randomUUID();return {...demoSnapshot().sessions[0],id:'claude:'+id,nativeId:id,provider:'claude',title:'Synthetic worker',preferences:undefined,identity:undefined,spawnedBy:null};};
const desktop=(s:AgentSession,extra:Partial<DesktopSession>={}):DesktopSession=>({id:s.id,nativeId:s.nativeId!,provider:'claude',desktopId:'local_'+randomUUID(),scope:'synthetic',title:s.title,titleDeclared:true,directory:'/example',local:true,pinned:false,archived:false,model:null,effort:null,permissionMode:null,modifiedAt:0,...extra});

test('Claude Desktop spawnedFrom metadata proves the /api/work parent and coordinator',()=>{
 const parent=session(),child=session(),p=desktop(parent),c=desktop(child,{parentDesktopId:p.desktopId,parentRelation:'spawn'});
 const recorded=withDesktopMetadata(child,desktopCatalog([p,c]));
 assert.equal(recorded.spawnedBy?.source,'Claude Desktop spawnedFrom');
 const workspace=demoSnapshot();workspace.sessions=[parent,recorded];workspace.inputRequests=[];
 const ticket=workspace.tickets[0];
 const assignment:WorkAssignment={id:randomUUID(),sessionId:child.id,ticketId:ticket.id,ticket,role:'implementer',revision:1,lifecycle:'active',source:{kind:'native-tool',actorSessionId:child.id,ref:'synthetic-call'},createdAt:'2026-11-02T09:00:00Z',updatedAt:'2026-11-02T09:00:00Z',endedAt:null,endReason:null,nextAssignmentId:null,declaration:null};
 const work=projectWork(workspace,[assignment],[],'2026-11-02T10:00:00Z'),agent=work.tickets.find(t=>t.ticket.id===ticket.id)!.agents[0];
 assert.equal(agent.parent?.sessionId,parent.id);assert.equal(agent.coordinator?.sessionId,parent.id);
 assert.equal(work.sessions.find(s=>s.sessionId===child.id)?.parent?.sessionId,parent.id);
});

test('Desktop forks and unrecorded name hints do not become spawned parentage',()=>{
 const parent=session(),child=session(),p=desktop(parent),c=desktop(child,{parentDesktopId:p.desktopId,parentRelation:'fork'});
 const fork=withDesktopMetadata(child,desktopCatalog([p,c]));
 assert.equal(workLineage([parent,fork]).get(child.id).parent,null);
 fork.title='Child of synthetic coordinator';
 fork.spawnedBy={parentSessionId:parent.id,parentNativeId:parent.nativeId!,childRef:child.nativeId!,address:'conversation',source:'Shared thread hint'};
 assert.equal(workLineage([parent,fork]).get(child.id).parent,null);
});

test('Desktop spawnedBy still rejects cycles and preserves a missing parent ID',()=>{
 const a=session(),b=session(),childOf=(s:AgentSession,p:AgentSession)=>({...s,spawnedBy:{parentSessionId:p.id,parentNativeId:p.nativeId!,childRef:s.nativeId!,address:'conversation' as const,source:'Claude Desktop spawnedFrom'}});
 assert.equal(workLineage([childOf(b,a)]).get(b.id).parent?.sessionId,a.id);
 const cycle=workLineage([childOf(a,b),childOf(b,a)]);
 assert.equal(cycle.get(a.id).parent,null);assert.equal(cycle.get(b.id).parent,null);assert.equal(cycle.warnings.size,2);
});
