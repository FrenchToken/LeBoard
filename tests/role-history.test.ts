import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {BoardStore} from '../server/store';
import {PersonalAgentRuntime} from '../server/personal-agent-runtime';
import {roleHistory} from '../server/role-history';
import {demoSnapshot} from '../server/demo';
import type {SessionDetail} from '../shared/contracts';

function fixture(){
 const store=new BoardStore(':memory:'),roles=new PersonalAgentRuntime(store.db,[{role:'coach',directory:'/synthetic'}],async i=>({nativeId:i.nativeId,text:'Unused'}),{enabled:false,autoPump:false});
 const current=roles.snapshot('coach').nativeId,old=randomUUID(),purged=randomUUID();
 store.db.prepare('INSERT INTO personal_agent_sessions VALUES(?,?,?,?,?,?)').run(old,'coach','2026-10-25T10:00:00Z','2026-10-26T10:00:00Z',null,'context-limit');
 store.db.prepare('INSERT INTO personal_agent_sessions VALUES(?,?,?,?,?,?)').run(purged,'coach','2026-10-24T10:00:00Z','2026-10-25T10:00:00Z',null,'privacy-purge');
 const page=(id:string,text:string,next:string|null=null):SessionDetail=>({session:{...demoSnapshot().sessions[0],id:'claude:'+id,nativeId:id,provider:'claude'},messages:[{id:'message:'+id+':'+text,role:'user',text,createdAt:'2026-10-26T10:00:00Z'}],truncated:!!next,history:{before:next,hasMore:!!next,limitation:null}});
 return {store,roles,current,old,purged,page};
}
test('role history pages within a native transcript, then crosses only registered visible segments',async()=>{
 const f=fixture(),reads:string[]=[];
 const read=async(id:string,before?:string)=>{reads.push(id+':'+(before??'latest'));return id==='claude:'+f.current?f.page(f.current,before?'First current message':'Latest message',before?null:'native-cursor'):f.page(f.old,'Old conversation');};
 try{
  const snapshot=f.roles.snapshot('coach');assert.ok(!snapshot.sessions!.some(s=>s.nativeId===f.purged));
  const a=await roleHistory(snapshot,read),b=await roleHistory(snapshot,read,a.history!.before!),c=await roleHistory(snapshot,read,b.history!.before!);
  assert.equal(a.messages[0].text,'Latest message');assert.equal(b.messages[0].text,'First current message');assert.equal(c.messages[0].text,'Old conversation');
  assert.equal(c.history?.hasMore,false);assert.equal(c.messages[0].segment?.nativeId,f.old);
  assert.equal(a.messages[0].segment?.nativeId,f.current);
  assert.equal(a.messages[0].segment?.nativeMessageId, 'message:'+f.current+':Latest message');
  assert.ok(a.messages[0].id.startsWith('claude:'+f.current+':'));
  assert.deepEqual(reads,[`claude:${f.current}:latest`,`claude:${f.current}:native-cursor`,`claude:${f.old}:latest`]);
  assert.equal(f.roles.snapshot('coach').mode,'managed');assert.equal(f.roles.snapshot('coach').runs.length,0);
 }finally{await f.roles.shutdown();f.store.close();}
});
test('role cursors cannot cross roles, access purged segments, or forge a native session',async()=>{
 const f=fixture();let reads=0;const read=async()=>{reads++;return f.page(f.current,'latest');};
 const cursor=(extra:object)=>Buffer.from(JSON.stringify({v:1,role:'coach',nativeId:f.current,before:null,...extra})).toString('base64url');
 try{
  for(const before of ['invalid',cursor({role:'tutor'}),cursor({nativeId:f.purged}),cursor({nativeId:randomUUID()}),cursor({extra:'invalid'})])await assert.rejects(roleHistory(f.roles.snapshot('coach'),read,before),/position/);
  assert.equal(reads,0);
  const a=await roleHistory(f.roles.snapshot('coach'),read);
  f.store.db.prepare("UPDATE personal_agent_sessions SET reason='privacy-purge' WHERE native_id=?").run(f.old);
  await assert.rejects(roleHistory(f.roles.snapshot('coach'),read,a.history!.before!),/position/);
 }finally{await f.roles.shutdown();f.store.close();}
});
test('missing native history is an explicit gap and still permits earlier readable messages',async()=>{
 const f=fixture();const read=async(id:string)=>id==='claude:'+f.current?null:f.page(f.old,'Retained earlier message');
 try{
  const a=await roleHistory(f.roles.snapshot('coach'),read);assert.equal(a.messages[0].activity?.title,'Native history unavailable');assert.equal(a.history?.hasMore,true);
  const b=await roleHistory(f.roles.snapshot('coach'),read,a.history!.before!);assert.equal(b.messages[0].text,'Retained earlier message');assert.equal(b.history?.hasMore,false);
 }finally{await f.roles.shutdown();f.store.close();}
});
test('a native cursor error remains an error instead of skipping unread history',async()=>{
 const f=fixture();try{await assert.rejects(roleHistory(f.roles.snapshot('coach'),async()=>{throw Error('HISTORY_CHANGED');}),/HISTORY_CHANGED/);}finally{await f.roles.shutdown();f.store.close();}
});
