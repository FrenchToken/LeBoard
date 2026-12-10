import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { BoardStore } from '../server/store';
import { AgentChannel } from '../server/channel';
import type { HappierBridge } from '../server/bridge';
const runtime = { config:{sessionRoots:[],bridge:{command:'unused',serverUrl:'http://127.0.0.1:3005',writesEnabled:true}},home:'/unused',dataDir:'/unused',demo:false,port:1234 };
function register(store:BoardStore,id:string) { store.db.prepare('INSERT INTO agent_connections VALUES(?,?,?,?,0,?)').run(id,id,id,new Date().toISOString(),'hash-'+id); }

test('scoped asynchronous messages, replies and broadcasts never become automatic loops',async()=>{
 const store=new BoardStore(':memory:');const sent:string[]=[];
 const bridge={route:async(_id:string,_text:string,requestId:string)=>{sent.push(requestId);return 'queued';}} as unknown as HappierBridge;
 const channel=new AgentChannel(store,runtime,bridge);register(store,'a');register(store,'b');
 try {
  const input={to:{kind:'agent' as const,sessionId:'b'},text:'Question',requestId:randomUUID()};
  const q=channel.publish(input,'a');await channel.drain();
  channel.publish(input,'a');await channel.drain();assert.equal(sent.length,1);
  assert.throws(()=>channel.publish({...input,text:'Another'},'a'),/autre message/);
  const reply=channel.publish({to:{kind:'agent',sessionId:'a'},text:'Clarification',inReplyTo:q.id,requestId:randomUUID()},'b');await channel.drain();
  assert.equal(channel.get(q.id)?.delivery?.state,'replied');assert.equal(reply.rootId,q.id);assert.equal(reply.depth,1);
  channel.publish({to:{kind:'broadcast'},text:'Announcement',requestId:randomUUID()},'a');await channel.drain();assert.equal(sent.length,2);
  assert.throws(()=>channel.publish({to:{kind:'agent',sessionId:'other-project'},text:'No',requestId:randomUUID()},'a'),/non connecté/);
  assert.throws(()=>channel.publish({to:{kind:'agent',sessionId:'a'},text:'No',requestId:randomUUID()},'a'),/lui-même/);
 }finally{channel.stop();store.close();}
});

test('lost acknowledgement and router restart never resubmit an uncertain native message',async()=>{
 const store=new BoardStore(':memory:');let calls=0;
 const bridge={route:async()=>{calls++;throw Error('accepted then lost response');}} as unknown as HappierBridge;
 let channel=new AgentChannel(store,runtime,bridge);register(store,'a');register(store,'b');
 try {
  const input={to:{kind:'agent' as const,sessionId:'b'},text:'Once',requestId:randomUUID()};
  channel.publish(input,'a');await channel.drain();assert.equal(channel.get(input.requestId)?.delivery?.state,'uncertain');
  channel=new AgentChannel(store,runtime,bridge);channel.publish(input,'a');await channel.drain();assert.equal(calls,1);
  store.db.prepare("UPDATE agent_messages SET sending=1,payload=json_set(payload,'$.delivery.state','published') WHERE id=?").run(input.requestId);
  channel=new AgentChannel(store,runtime,bridge);await channel.drain();assert.equal(calls,1);assert.equal(channel.get(input.requestId)?.delivery?.state,'uncertain');
 }finally{channel.stop();store.close();}
});

test('pause, DND, causal depth and hourly bounds hold before transport',async()=>{
 const store=new BoardStore(':memory:');let calls=0;
 const bridge={route:async()=>{calls++;return 'queued';}} as unknown as HappierBridge;
 const channel=new AgentChannel(store,runtime,bridge);register(store,'a');register(store,'b');
 try {
  channel.configure({paused:true,bounds:{maxDepth:1,perHour:3}});
  const q=channel.publish({to:{kind:'agent',sessionId:'b'},text:'hold',requestId:randomUUID()},'a');await channel.drain();assert.equal(calls,0);
  channel.setDnd('b',true);channel.configure({paused:false});await channel.drain();assert.equal(calls,0);
  channel.setDnd('b',false);await channel.drain();assert.equal(calls,1);
  const r=channel.publish({to:{kind:'agent',sessionId:'a'},text:'reply',inReplyTo:q.id,requestId:randomUUID()},'b');await channel.drain();
  assert.throws(()=>channel.publish({to:{kind:'agent',sessionId:'b'},text:'loop',inReplyTo:r.id,requestId:randomUUID()},'a'),/chaîne/);
 }finally{channel.stop();store.close();}
});


test('the bridge write switch also gates the project message router',async()=>{
 const store=new BoardStore(':memory:');let calls=0;
 const bridge={route:async()=>{calls++;return 'queued';}} as unknown as HappierBridge;
 const disabled={...runtime,config:{...runtime.config,bridge:{...runtime.config.bridge,writesEnabled:false}}};
 const channel=new AgentChannel(store,disabled,bridge);register(store,'a');register(store,'b');
 try {const m=channel.publish({to:{kind:'agent',sessionId:'b'},text:'Hold',requestId:randomUUID()},'a');await channel.drain();assert.equal(calls,0);assert.equal(channel.get(m.id)?.delivery?.state,'paused');}
 finally{channel.stop();store.close();}
});

test('explicit enrollment sends one native onboarding message and keeps credentials private',async()=>{
 const {mkdtemp,readFile,rm}=await import('node:fs/promises');const {tmpdir}=await import('node:os');const {join}=await import('node:path');
 const dir=await mkdtemp(join(tmpdir(),'board-enroll-'));const store=new BoardStore(':memory:');let calls=0;
 const bridge={identity:async()=> '11111111-1111-4111-8111-111111111111',route:async()=>{calls++;return 'queued';}} as unknown as HappierBridge;
 const channel=new AgentChannel(store,{...runtime,dataDir:dir},bridge);
 const session={id:'happier:pilot001',bridgeId:'pilot001',nativeId:null,provider:'claude',title:'Pilot',observation:'history',nativeSignal:{value:'bridge-active',source:'bridge',observedAt:new Date().toISOString()}} as any;
 try {
  const result=await channel.connect(session);await channel.drain();
  const saved=JSON.parse(await readFile(join(dir,'agents/pilot001.json'),'utf8'));
  assert.equal(channel.authenticate(saved.token),session.id);assert.equal(result.instructions.includes(saved.token),false);assert.equal(calls,1);
  await channel.connect(session);await channel.drain();assert.equal(calls,1);assert.equal(channel.board().messages.length,1);
 }finally{channel.stop();store.close();await rm(dir,{recursive:true,force:true});}
});

test('pausing one message chain preserves other pauses and rejects unknown messages',async()=>{
 const store=new BoardStore(':memory:');const channel=new AgentChannel(store,{...runtime,demo:true},{} as HappierBridge);
 try {
  const a=channel.publish({to:{kind:'broadcast'},text:'A',requestId:randomUUID()});
  const b=channel.publish({to:{kind:'broadcast'},text:'B',requestId:randomUUID()});
  channel.pauseChain(a.id,true);channel.pauseChain(b.id,true);
  assert.deepEqual(new Set(channel.state().pausedRootIds),new Set([a.id,b.id]));
  channel.pauseChain(a.id,false);assert.deepEqual(channel.state().pausedRootIds,[b.id]);
  assert.throws(()=>channel.pauseChain(randomUUID(),true),/introuvable/);
 }finally{store.close();}
});

test('many held messages for one agent do not starve another recipient',async()=>{
 const store=new BoardStore(':memory:');const rt={...runtime,demo:true};const reached:string[]=[];
 const bridge={route:async(id:string)=>{reached.push(id);return 'queued';}} as unknown as HappierBridge;
 const channel=new AgentChannel(store,rt,bridge);for(const id of ['sender','quiet','ready'])register(store,id);
 try {
  channel.setDnd('quiet',true);
  for(let i=0;i<31;i++)channel.publish({to:{kind:'agent',sessionId:'quiet'},text:`Hold ${i}`,requestId:randomUUID()},'sender');
  channel.publish({to:{kind:'agent',sessionId:'ready'},text:'Please deliver',requestId:randomUUID()},'sender');
  await channel.drain();rt.demo=false;await channel.drain();assert.deepEqual(reached,['ready']);
 }finally{channel.stop();store.close();}
});

test('a paused chain leaves independent work for the same recipient free to proceed',async()=>{
 const store=new BoardStore(':memory:');const rt={...runtime,demo:true};const delivered:string[]=[];
 const bridge={route:async(_id:string,_text:string,messageId:string)=>{delivered.push(messageId);return 'queued';}} as unknown as HappierBridge;
 const channel=new AgentChannel(store,rt,bridge);register(store,'sender');register(store,'worker');
 try {
  const a=channel.publish({to:{kind:'agent',sessionId:'worker'},text:'Pause this discussion',requestId:randomUUID()},'sender');
  const b=channel.publish({to:{kind:'agent',sessionId:'worker'},text:'Independent discussion',requestId:randomUUID()},'sender');
  await channel.drain();channel.pauseChain(a.id,true);await channel.drain();rt.demo=false;
  await channel.drain();assert.deepEqual(delivered,[b.id]);
  channel.pauseChain(a.id,false);await channel.drain();assert.deepEqual(delivered,[b.id,a.id]);
 }finally{channel.stop();store.close();}
});

test('#425 a native session that joined a group as the real agent stays listed; a bridge duplicate is still replaced', () => {
  const store = new BoardStore(':memory:'), channel = new AgentChannel(store, runtime, {} as HappierBridge);
  const nativeId = randomUUID(), coach = { id: `claude:${nativeId}`, provider: 'claude', nativeId, title: 'Coach' } as never;
  // A group's « real agent » join registers the native session under its own id (server/room-native.ts).
  channel.roomToolToken(`claude:${nativeId}`, 'Room member');
  assert.deepEqual(channel.decorate([coach]).map(s => s.id), [`claude:${nativeId}`], 'the Coach stays in the list after its first group');
  // A real bridge session bound to a native id still replaces the native entry, as before.
  const otherNative = randomUUID();
  register(store, 'bridge-1'); store.db.prepare('UPDATE agent_connections SET native_id=? WHERE id=?').run(otherNative, 'bridge-1');
  const bridge = { id: 'bridge-1', bridgeId: 'bridge-1', provider: 'claude', title: 'Bridge' } as never, native = { id: `claude:${otherNative}`, provider: 'claude', nativeId: otherNative, title: 'Native' } as never;
  assert.deepEqual(channel.decorate([bridge, native]).map(s => s.id), ['bridge-1']);
});
