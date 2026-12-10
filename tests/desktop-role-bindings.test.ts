import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { BoardStore } from '../server/store';
import { PersonalAgentRuntime } from '../server/personal-agent-runtime';
import { bindExistingRoleConversation } from '../server/personal-agent-binding';
import { DesktopRoleBindings } from '../server/desktop-role-bindings';
import type { DesktopSession } from '../server/native-apps';

test('a selected Desktop conversation follows verified native continuations without launching another engine',async()=>{
  const store=new BoardStore(':memory:');let calls=0;
  const roles=new PersonalAgentRuntime(store.db,[{role:'coach',directory:'/synthetic'}],async turn=>{calls++;return {nativeId:turn.nativeId,text:'unexpected'};},{enabled:true,autoPump:false});
  try{
    const first=roles.snapshot('coach').nativeId,second=randomUUID(),third=randomUUID(),desktopId='local_'+randomUUID();
    await roles.setMode('coach',{requestId:randomUUID(),mode:'manual'});
    bindExistingRoleConversation(store.db,{requestId:randomUUID(),role:'coach',expectedNativeId:first,nativeId:second,desktopId});
    let rows=[{desktopId,nativeId:second,local:true,archived:false,priorNativeIds:[first]} as DesktopSession];
    const bindings=new DesktopRoleBindings(roles,async()=>rows);
    await bindings.sync(true);assert.equal(bindings.failure('coach'),null);
    rows=[{...rows[0],nativeId:third,priorNativeIds:[first,second]}];
    await bindings.sync(true);
    assert.equal(roles.snapshot('coach').nativeId,third);assert.equal(roles.snapshot('coach').desktopId,desktopId);
    assert.equal(roles.snapshot('coach').mode,'manual');assert.equal(roles.isRetiredConversation(second),true);assert.equal(calls,0);
    rows=[{...rows[0],nativeId:randomUUID(),priorNativeIds:[]}];await bindings.sync(true);
    assert.equal(bindings.failure('coach'),'PERSONAL_DESKTOP_IDENTITY_CHANGED');assert.equal(roles.snapshot('coach').nativeId,third);
    rows=[{...rows[0],nativeId:third},{...rows[0],nativeId:third}];await bindings.sync(true);
    assert.equal(bindings.failure('coach'),null);assert.equal(calls,0);
    rows=rows.slice(0,1);await bindings.sync(true);assert.equal(bindings.failure('coach'),null);
  }finally{await roles.shutdown();store.close();}
});

test('unavailable Desktop metadata never substitutes a chat with a similar title',async()=>{
  const store=new BoardStore(':memory:');const roles=new PersonalAgentRuntime(store.db,[{role:'coach',directory:'/synthetic'}],async t=>({nativeId:t.nativeId,text:'unused'}),{enabled:false,autoPump:false});
  try{
    const id=roles.snapshot('coach').nativeId;await roles.setMode('coach',{requestId:randomUUID(),mode:'manual'});
    bindExistingRoleConversation(store.db,{requestId:randomUUID(),role:'coach',expectedNativeId:id,nativeId:id,desktopId:'local_'+randomUUID()});
    const missing=new DesktopRoleBindings(roles,async()=>{throw Error('unavailable');});await missing.sync(true);
    assert.equal(missing.failure('coach'),'PERSONAL_DESKTOP_UNAVAILABLE');assert.equal(roles.snapshot('coach').nativeId,id);
    const wrong=new DesktopRoleBindings(roles,async()=>[{desktopId:'local_'+randomUUID(),nativeId:randomUUID(),title:'Coach',local:true,archived:false} as DesktopSession]);await wrong.sync(true);
    assert.equal(wrong.failure('coach'),'PERSONAL_DESKTOP_UNAVAILABLE');assert.equal(roles.snapshot('coach').nativeId,id);
  }finally{await roles.shutdown();store.close();}
});

test('an exact manual Tutor identity gains its stable Desktop reference without discarding earlier history',async()=>{
  const store=new BoardStore(':memory:');const roles=new PersonalAgentRuntime(store.db,[{role:'tutor',directory:'/synthetic'}],async t=>({nativeId:t.nativeId,text:'unused'}),{enabled:false,autoPump:false});
  try{
    const id=roles.snapshot('tutor').nativeId,oldId=randomUUID(),desktopId='local_'+randomUUID();
    store.db.prepare('INSERT INTO personal_agent_sessions VALUES(?,?,?,?,?,?)').run(oldId,'tutor','2026-10-25T10:00:00Z','2026-10-26T10:00:00Z',null,'context-limit');
    await roles.setMode('tutor',{requestId:randomUUID(),mode:'manual'});
    const bindings=new DesktopRoleBindings(roles,async()=>[{desktopId,nativeId:id,local:true,archived:false} as DesktopSession]);await bindings.sync(true);
    const after=roles.snapshot('tutor');assert.equal(after.desktopId,desktopId);assert.equal(after.nativeId,id);assert.equal(after.historyScope,'all');assert.equal(after.sessions?.length,2);
    assert.equal(after.runs.length,0);assert.equal(roles.isRetiredConversation(oldId),true);assert.equal(roles.isRetiredConversation(id),false);
  }finally{await roles.shutdown();store.close();}
});
