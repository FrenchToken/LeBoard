import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { MainAgents } from '../server/main-agents';
import type { AgentSession } from '../shared/contracts';
import type { DesktopSession } from '../server/native-apps';

function fixture(){
  const db=new DatabaseSync(':memory:');
  const roles=[{role:'coach' as const,nativeId:randomUUID()},{role:'tutor' as const,nativeId:randomUUID()}];
  return {db,roles,directory:new MainAgents(db,()=>roles)};
}
const session=(provider:'claude'|'codex'='claude'):AgentSession=>{
  const nativeId=randomUUID();return {id:`${provider}:${nativeId}`,nativeId,provider,title:'Existing manager',source:provider,bridgeId:null,
    state:'unknown',observation:'history',observedAt:new Date().toISOString(),lastActivityAt:null,directory:'/synthetic',branch:null,controllable:false,controlReason:null,
    capabilities:{send:false,attach:false,resume:true,switchProvider:false},threadIds:[]};
};

test('main directory keeps exactly one entry per native identity and never creates a native session',()=>{
  const f=fixture();try{
    assert.equal(f.directory.snapshot().entries.length,2);
    for(const provider of ['claude','codex'] as const){
      const s=session(provider),before=JSON.stringify(s),input={requestId:randomUUID(),sessionId:s.id,label:'Manager'};
      const first=f.directory.add(input,s),entry=first.entries.find(e=>e.sessionId===s.id)!;
      assert(entry);assert.equal(entry.provider,provider);assert.equal(entry.backing.kind,'session');assert.equal(entry.label,'Manager');
      assert.equal(f.directory.add(input,s).entries.find(e=>e.sessionId===s.id)?.id,entry.id);
      assert.equal(f.directory.add({...input,requestId:randomUUID()},s).version,first.version);
      assert.equal(JSON.stringify(s),before);
      assert.throws(()=>f.directory.add({...input,label:'Changed request'},s),/MAIN_AGENT_REQUEST_CONFLICT/);
    }
    assert.equal(f.directory.snapshot().entries.length,4);
    assert.equal(new MainAgents(f.db,()=>f.roles).snapshot().entries.length,4);
  }finally{f.db.close();}
});

test('roles keep stable directory identities and cannot be duplicated or removed',()=>{
  const f=fixture();try{
    const old=f.directory.snapshot(),coach=old.entries[0],s=session();s.nativeId=f.roles[0].nativeId;s.id=`claude:${s.nativeId}`;
    const input={requestId:randomUUID(),sessionId:s.id};
    assert.equal(f.directory.add(input,s).entries.length,2);
    assert.throws(()=>f.directory.add(input,session()),/MAIN_AGENT_REQUEST_CONFLICT/);
    assert.throws(()=>f.directory.remove(coach.id,{requestId:randomUUID(),expectedVersion:old.version}),/MAIN_AGENT_ROLE_REQUIRED/);
    // Reading the directory never allocates a replacement native identity, including across restarts/days.
    for(let i=0;i<3;i++)assert.deepEqual(new MainAgents(f.db,()=>f.roles).snapshot(),old);
    assert.deepEqual(f.directory.retainedIds(),[]);
  }finally{f.db.close();}
});

test('directory order and removal reject stale writes and retry without replaying removed registrations',()=>{
  const f=fixture();try{
    const s=session(),add={requestId:randomUUID(),sessionId:s.id};let current=f.directory.add(add,s);
    const added=current.entries.find(e=>e.removable)!;
    const ordering={requestId:randomUUID(),expectedVersion:current.version,ids:[added.id,'role:tutor','role:coach']};
    current=f.directory.order(ordering);assert.deepEqual(current.entries.map(e=>e.id),ordering.ids);
    assert.deepEqual(f.directory.order(ordering),current);
    assert.throws(()=>f.directory.order({...ordering,requestId:randomUUID()}),/MAIN_AGENT_VERSION_CONFLICT/);
    assert.throws(()=>f.directory.order({...ordering,requestId:randomUUID(),expectedVersion:current.version,ids:['role:coach','role:coach',added.id]}),/MAIN_AGENT_ORDER_INVALID/);
    const remove={requestId:randomUUID(),expectedVersion:current.version};current=f.directory.remove(added.id,remove);
    assert.equal(current.entries.length,2);assert.deepEqual(f.directory.remove(added.id,remove),current);
    assert.equal(f.directory.add(add,s).entries.length,2,'a lost add acknowledgment must not resurrect a later removal');
    assert.deepEqual(f.directory.retainedIds(),[]);
    assert.equal(s.nativeId,s.id.split(':')[1],'removal only changes designation');
  }finally{f.db.close();}
});

test('a task-only child or a session without native identity cannot become a main agent',()=>{
  const f=fixture();try{
    const child=session();child.spawnedBy={address:'task-only',parentSessionId:'claude:parent',parentNativeId:'parent',childRef:'worker',source:'fixture'};
    assert.throws(()=>f.directory.add({requestId:randomUUID(),sessionId:child.id},child),/MAIN_AGENT_NATIVE_SESSION_REQUIRED/);
    const missing=session();missing.nativeId=null;
    assert.throws(()=>f.directory.add({requestId:randomUUID(),sessionId:missing.id},missing),/MAIN_AGENT_NATIVE_SESSION_REQUIRED/);
    assert.equal(f.directory.snapshot().entries.length,2);
  }finally{f.db.close();}
});

test('a main-agent label survives native continuation without renaming or replacing its chat',()=>{
  const f=fixture();try{
    const s=session(),desktopId='local_'+randomUUID();
    s.desktopConversation={id:desktopId,currentSessionId:s.id,previousSessionIds:[],source:'synthetic provider registry'};
    let current=f.directory.add({requestId:randomUUID(),sessionId:s.id},s);
    const entry=current.entries.find(e=>e.removable)!;
    const input={requestId:randomUUID(),expectedVersion:current.version,label:'Boardmanager'};
    current=f.directory.rename(entry.id,input);
    assert.equal(current.entries.find(e=>e.id===entry.id)?.label,'Boardmanager');
    assert.equal(current.entries.find(e=>e.id===entry.id)?.customLabel,true);
    assert.deepEqual(f.directory.rename(entry.id,input),current);
    assert.throws(()=>f.directory.rename(entry.id,{...input,label:'Other'}),/MAIN_AGENT_REQUEST_CONFLICT/);
    assert.throws(()=>f.directory.rename(entry.id,{...input,requestId:randomUUID()}),/MAIN_AGENT_VERSION_CONFLICT/);
    assert.equal(s.title,'Existing manager');
    const next=randomUUID();
    f.directory.followDesktop([{desktopId,nativeId:next,local:true,archived:false,priorNativeIds:[s.nativeId!]} as DesktopSession]);
    const renamed=f.directory.snapshot().entries.find(e=>e.id===entry.id)!;
    assert.equal(renamed.sessionId,'claude:'+next);assert.equal(renamed.label,'Boardmanager');assert.equal(renamed.customLabel,true);
    assert.equal(new MainAgents(f.db,()=>f.roles).snapshot().entries.find(e=>e.id===entry.id)?.label,'Boardmanager');
  }finally{f.db.close();}
});

test('custom main agents keep their directory identity when Desktop changes the native runtime ID',()=>{
  const f=fixture();try{
    const s=session(),desktopId='local_'+randomUUID();
    s.desktopConversation={id:desktopId,currentSessionId:s.id,previousSessionIds:[],source:'synthetic provider registry'};
    const initial=f.directory.add({requestId:randomUUID(),sessionId:s.id},s),entry=initial.entries.find(e=>e.removable)!;
    assert.equal(entry.unavailableReason,null);assert.equal(entry.customLabel,false);
    const next=randomUUID(),rows=[{desktopId,nativeId:next,local:true,archived:false,priorNativeIds:[s.nativeId!]} as DesktopSession];
    f.directory.followDesktop(rows);const current=f.directory.snapshot().entries.find(e=>e.id===entry.id)!;
    assert.equal(current.sessionId,'claude:'+next);assert.equal(current.unavailableReason,null);
    assert.equal(f.directory.retired(s.id),true);assert.equal(f.directory.unverified(current.sessionId),false);
    const same={...s,id:'claude:'+next,nativeId:next,desktopConversation:{...s.desktopConversation,currentSessionId:'claude:'+next}};
    assert.equal(f.directory.add({requestId:randomUUID(),sessionId:same.id},same).entries.length,3);
    f.directory.followDesktop([]);assert.equal(f.directory.unverified(current.sessionId),true);assert.equal(f.directory.snapshot().entries.find(e=>e.id===entry.id)?.sessionId,current.sessionId);
    f.directory.followDesktop([{...rows[0],nativeId:randomUUID(),priorNativeIds:[]}]);assert.equal(f.directory.unverified(current.sessionId),true);
    f.directory.followDesktop(rows);assert.equal(f.directory.unverified(current.sessionId),false);
    f.directory.remove(entry.id,{requestId:randomUUID(),expectedVersion:f.directory.snapshot().version});assert.equal(f.directory.retired(s.id),false);
  }finally{f.db.close();}
});
