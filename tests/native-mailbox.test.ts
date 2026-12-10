import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { BoardStore } from '../server/store';
import { AgentChannel } from '../server/channel';
import type { HappierBridge } from '../server/bridge';
const runtime={config:{sessionRoots:[]},home:'/unused',dataDir:'/unused',demo:false,port:1234};

test('native mailboxes exchange correlated replies without Happier and acknowledge only their recipient',async()=>{
 const store=new BoardStore(':memory:');let bridgeCalls=0;
 const c=new AgentChannel(store,runtime,{route:async()=>{bridgeCalls++;throw Error('No Happier transport');}} as unknown as HappierBridge);
 try{
  const token=c.enrollNative('managed:a','Analyst','claude','team');c.enrollNative('managed:b','Reviewer','codex','team');
  c.enrollNative('managed:c','Unrelated','claude','other');
  assert.equal(c.authenticate(token),'managed:a');
  c.bindNative('managed:a',randomUUID());assert.throws(()=>c.bindNative('managed:a',randomUUID()),/identity changed/);
  const q=c.publish({to:{kind:'agent',sessionId:'managed:b'},text:'Review the synthetic proposal',requestId:randomUUID()},'managed:a');
  await c.drain();assert.equal(bridgeCalls,0);assert.equal(c.get(q.id)?.delivery?.state,'published');
  assert.throws(()=>c.publish({to:{kind:'agent',sessionId:'managed:a'},text:'Unretrieved reply',inReplyTo:q.id,requestId:randomUUID()},'managed:b'),/Retrieve the incoming envelope/);
  assert.deepEqual(c.retrieve('managed:c',[q.id]),[]);assert.equal(c.get(q.id)?.delivery?.state,'published');
  assert.equal(c.retrieve('managed:b',[q.id])[0].delivery?.state,'retrieved');
  c.retrieve('managed:b',[q.id]);assert.equal((store.db.prepare('SELECT COUNT(*) n FROM agent_retrievals').get() as any).n,1);
  const input={to:{kind:'agent' as const,sessionId:'managed:a'},text:'Reviewed',inReplyTo:q.id,requestId:randomUUID()};
  const reply=c.publish(input,'managed:b');c.publish(input,'managed:b');await c.drain();
  assert.equal(c.get(q.id)?.delivery?.state,'replied');assert.equal(c.board().messages.length,2);
  assert.equal(c.retrieve('managed:a',[reply.id])[0].inReplyTo,q.id);
  assert.throws(()=>c.publish({to:{kind:'agent',sessionId:'managed:c'},text:'No',requestId:randomUUID()},'managed:a'),/enrolled team/);
  assert.throws(()=>c.publish({to:{kind:'broadcast'},text:'No',requestId:randomUUID()},'managed:a'),/enrolled team/);
 }finally{c.stop();store.close();}
});

test('a native worker replies privately to its human sender with the original request correlation',async()=>{
 const store=new BoardStore(':memory:');const c=new AgentChannel(store,{...runtime,demo:true},{} as HappierBridge);
 try{
  c.enrollNative('managed:a','Worker','claude','team');
  const q=c.publish({to:{kind:'agent',sessionId:'managed:a'},text:'Clarify the result',requestId:randomUUID()});
  c.retrieve('managed:a',[q.id]);
  const reply=c.publish({to:{kind:'human'},text:'Here is the clarification',inReplyTo:q.id,requestId:randomUUID()},'managed:a');
  assert.equal(reply.to.kind,'human');assert.equal(reply.delivery,null);assert.equal(c.get(q.id)?.delivery?.state,'replied');
  assert.throws(()=>c.publish({to:{kind:'human'},text:'No unrelated attribution',requestId:randomUUID()},'managed:a'),/enrolled team/);
 }finally{store.close();}
});

test('native mailbox pause, DND and uncertain delivery prevent retrieval and unsolicited wake',async()=>{
 const store=new BoardStore(':memory:');const c=new AgentChannel(store,runtime,{} as HappierBridge);let wakes=0;
 try{
  c.enrollNative('managed:a','A','claude','team');c.enrollNative('managed:b','B','codex','team');
  c.setNativeWake(async()=>{wakes++;});c.configure({paused:true});
  const q=c.publish({to:{kind:'agent',sessionId:'managed:b'},text:'Wait',requestId:randomUUID()},'managed:a');
  await c.drain();assert.equal(wakes,0);assert.deepEqual(c.retrieve('managed:b'),[]);
  c.setDnd('managed:b',true);c.configure({paused:false});await c.drain();assert.equal(wakes,0);assert.deepEqual(c.retrieve('managed:b'),[]);
  c.setDnd('managed:b',false);await c.drain();assert.ok(wakes>0);
  store.db.prepare("UPDATE agent_messages SET payload=json_set(payload,'$.delivery.state','uncertain') WHERE id=?").run(q.id);
  const before=wakes;await c.drain();assert.equal(wakes,before);assert.deepEqual(c.retrieve('managed:b'),[]);
 }finally{c.stop();store.close();}
});
