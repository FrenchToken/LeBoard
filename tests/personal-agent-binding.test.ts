import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { BoardStore } from '../server/store';
import { PersonalAgentRuntime } from '../server/personal-agent-runtime';
import { bindExistingRoleConversation } from '../server/personal-agent-binding';
import { roleHistory } from '../server/role-history';
import type { AgentSession } from '../shared/contracts';

test('explicit Desktop selection reuses its native ID and excludes the old Board history without deleting it',async()=>{
  const store=new BoardStore(':memory:');let calls=0;
  let runtime=new PersonalAgentRuntime(store.db,[{role:'coach',directory:'/synthetic'}],async turn=>{calls++;return {nativeId:turn.nativeId,text:'Old Board reply'};},{enabled:true,autoPump:false});
  try{
    runtime.humanMessage('coach',{requestId:randomUUID(),text:'Old Board question'});await runtime.pump('coach');
    const old=runtime.snapshot('coach'),nativeId=randomUUID(),input={requestId:randomUUID(),role:'coach',expectedNativeId:old.nativeId,nativeId};
    assert.throws(()=>bindExistingRoleConversation(store.db,input),/PERSONAL_MANUAL_OWNER/);
    await runtime.setMode('coach',{mode:'manual',requestId:randomUUID()});
    const result=bindExistingRoleConversation(store.db,input);assert.equal(result.nativeId,nativeId);
    assert.deepEqual(bindExistingRoleConversation(store.db,input),result);
    const current=runtime.snapshot('coach');assert.equal(current.nativeId,nativeId);assert.equal(current.mode,'manual');assert.equal(current.historyScope,'current');
    assert.equal(runtime.isRetiredConversation(old.nativeId),true);assert.equal(runtime.isRetiredConversation(nativeId),false);
    assert.equal(current.lastRun,null);assert.equal(current.inbox?.unseenCount,0);assert.deepEqual(current.sessions?.map(s=>s.nativeId),[nativeId]);
    assert.equal(store.db.prepare('SELECT count(*) n FROM personal_agent_runs').get()?.n,1,'old records remain recoverable');
    const reads:string[]=[];
    const page=await roleHistory({...current,sessions:[...(old.sessions??[]),...(current.sessions??[])]},async id=>{reads.push(id);return {session:{id,nativeId,provider:'claude'} as AgentSession,messages:[{id:'desktop-message',role:'user',text:'Existing Desktop question',createdAt:null}],truncated:false};});
    assert.deepEqual(reads,['claude:'+nativeId]);assert.equal(page.messages[0].text,'Existing Desktop question');assert.equal(page.history?.hasMore,false);
    await runtime.shutdown();runtime=new PersonalAgentRuntime(store.db,[{role:'coach',directory:'/synthetic',nativeId:old.nativeId}],async()=>{throw Error('must not launch');},{enabled:true,autoPump:false});
    assert.equal(runtime.snapshot('coach').nativeId,nativeId,'restart does not restore the former identity');
    assert.equal(runtime.snapshot('coach').historyScope,'current');await runtime.pump('coach');assert.equal(calls,1);
    assert.throws(()=>bindExistingRoleConversation(store.db,{...input,nativeId:randomUUID()}),/PERSONAL_OPERATION_CONFLICT/);
  }finally{await runtime.shutdown();store.close();}
});

test('rebind refuses a changed source, another role identity, or a running turn',async()=>{
  const store=new BoardStore(':memory:');const runtime=new PersonalAgentRuntime(store.db,[{role:'coach',directory:'/synthetic'},{role:'tutor',directory:'/synthetic'}],async t=>({nativeId:t.nativeId,text:'unused'}),{enabled:false,autoPump:false});
  try{
    await runtime.setMode('coach',{mode:'manual',requestId:randomUUID()});
    const before=runtime.snapshot('coach'),input={requestId:randomUUID(),role:'coach',expectedNativeId:before.nativeId,nativeId:randomUUID()};
    assert.throws(()=>bindExistingRoleConversation(store.db,{...input,expectedNativeId:randomUUID()}),/PERSONAL_NATIVE_ID_CHANGED/);
    assert.throws(()=>bindExistingRoleConversation(store.db,{...input,nativeId:runtime.snapshot('tutor').nativeId}),/PERSONAL_NATIVE_ID_ASSIGNED/);
    store.db.prepare('INSERT INTO personal_agent_runs VALUES(?,?,?,?)').run(randomUUID(),'coach','running','{}');
    assert.throws(()=>bindExistingRoleConversation(store.db,input),/PERSONAL_RUN_BUSY/);
    assert.equal((store.db.prepare("SELECT native_id FROM personal_agents WHERE role='coach'").get() as any).native_id,before.nativeId);
  }finally{await runtime.shutdown();store.close();}
});
