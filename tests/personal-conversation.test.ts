import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { BoardStore } from '../server/store';
import { PersonalAgentRuntime } from '../server/personal-agent-runtime';
import { machinePrompt,personalAgentPrompt } from '../server/personal-agent-native';
import type { TranscriptMessage } from '../shared/contracts';

test('role replies remain unseen across rotation/restart; an older tab cannot hide a later reply',async()=>{
 const store=new BoardStore(':memory:');let n=0;
 let roles=new PersonalAgentRuntime(store.db,[{role:'coach',directory:'/synthetic'}],async input=>({nativeId:input.nativeId,text:'Reply '+(++n),cost:0.1}),{enabled:true,autoPump:false});
 try{
  const send=async()=>{roles.humanMessage('coach',{requestId:randomUUID(),text:'Synthetic request'});await roles.pump('coach');return roles.snapshot('coach').lastRun!;};
  const first=await send();assert.equal(roles.snapshot('coach').inbox?.unseenCount,1);
  roles.seen('coach',{runId:first.id});assert.equal(roles.snapshot('coach').inbox?.unseenCount,0);
  const second=await send();roles.seen('coach',{runId:first.id});assert.equal(roles.snapshot('coach').inbox?.unseenCount,1);
  assert.equal(roles.snapshot('coach').inbox?.latestReply?.runId,second.id);
  await roles.shutdown();roles=new PersonalAgentRuntime(store.db,[{role:'coach',directory:'/synthetic'}],async input=>({nativeId:input.nativeId,text:'unused'}),{enabled:true,autoPump:false});
  assert.equal(roles.snapshot('coach').inbox?.unseenCount,1);roles.seen('coach',{runId:second.id});roles.seen('coach',{runId:first.id});assert.equal(roles.snapshot('coach').inbox?.unseenCount,0);
  assert.throws(()=>roles.seen('coach',{runId:randomUUID()}),/PERSONAL_REPLY_NOT_FOUND/);
 }finally{await roles.shutdown();store.close();}
});

test('an uncertain send can recover its exact receipt after app handoff, without admitting a new manual-mode message',async()=>{
 const store=new BoardStore(':memory:');let calls=0;
 const roles=new PersonalAgentRuntime(store.db,[{role:'coach',directory:'/synthetic'}],async input=>{calls++;return {nativeId:input.nativeId,text:'Reply'};},{enabled:true,autoPump:false,assertUnowned:async()=>{}});
 try{
  const message={requestId:randomUUID(),text:'One original request'};
  const first=roles.humanMessage('coach',message);await roles.pump('coach');
  await roles.setMode('coach',{mode:'manual',requestId:randomUUID()});
  assert.equal(roles.humanMessage('coach',message).id,first.id);
  assert.throws(()=>roles.humanMessage('coach',{...message,text:'Changed request'}),/PERSONAL_EVENT_CONFLICT/);
  assert.throws(()=>roles.humanMessage('coach',{requestId:randomUUID(),text:'New request'}),/PERSONAL_MANUAL_OWNER/);
  await roles.pump('coach');assert.equal(calls,1);
 }finally{await roles.shutdown();store.close();}
});

test('only an exact persisted human-envelope receipt is rendered as a human message',async()=>{
 const store=new BoardStore(':memory:');let prompt='',nativeId='';
 const roles=new PersonalAgentRuntime(store.db,[{role:'coach',directory:'/synthetic'}],async input=>{
  nativeId=input.nativeId;prompt=machinePrompt(personalAgentPrompt(input)+'\nSynthetic rotation handoff');
  roles.recordHumanPrompt('coach',input.events[0].id,input.nativeId,prompt);
  return {nativeId:input.nativeId,text:'Native reply'};
 },{enabled:true,autoPump:false});
 try{
  roles.humanMessage('coach',{requestId:randomUUID(),text:'Where is my next action?'});await roles.pump('coach');
  const message:TranscriptMessage={id:'native-message-1',role:'user',text:prompt,createdAt:'2026-10-26T10:00:00Z'};
  assert.deepEqual(roles.projectMessages(nativeId,[message])[0],{...message,text:'Where is my next action?',activity:undefined});
  const altered=roles.projectMessages(nativeId,[{...message,text:prompt+' changed'}])[0];assert.equal(altered.role,'system');assert.notEqual(altered.text,'Where is my next action?');
  assert.deepEqual(roles.projectMessages(randomUUID(),[message]),[message]);
  const assistant={...message,role:'assistant' as const};assert.deepEqual(roles.projectMessages(nativeId,[assistant]),[assistant]);
  assert.throws(()=>roles.recordHumanPrompt('coach',randomUUID(),nativeId,prompt),/PERSONAL_PROMPT_SOURCE_INVALID/);
 }finally{await roles.shutdown();store.close();}
});

test('privacy-purged role segments never return as conversation history, unseen replies or retained IDs',async()=>{
 const store=new BoardStore(':memory:');const roles=new PersonalAgentRuntime(store.db,[{role:'tutor',directory:'/synthetic'}],async input=>({nativeId:input.nativeId,text:'Removed material'}),{enabled:true,autoPump:false});
 try{
  roles.humanMessage('tutor',{requestId:randomUUID(),text:'Synthetic old input'});await roles.pump('tutor');
  const before=roles.snapshot('tutor'),id=before.nativeId;
  store.db.prepare("UPDATE personal_agent_sessions SET reason='privacy-purge',retired_at=? WHERE native_id=?").run('2026-10-26T11:00:00Z',id);
  assert.equal(roles.snapshot('tutor').inbox?.latestReply,null);assert.equal(roles.snapshot('tutor').inbox?.unseenCount,0);
  assert.equal(roles.snapshot('tutor').sessions?.length,0);assert.ok(!roles.nativeIds().includes(id));
  assert.deepEqual(roles.projectMessages(id,[{id:'old',role:'assistant',text:'Removed material',createdAt:null}]),[]);
  assert.throws(()=>roles.seen('tutor',{runId:before.lastRun!.id}),/PERSONAL_REPLY_NOT_FOUND/);
 }finally{await roles.shutdown();store.close();}
});
