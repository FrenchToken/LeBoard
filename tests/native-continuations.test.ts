import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { NativeContinuations } from '../server/native-continuations';
import { CompanionContexts } from '../server/companion-context';
import { CompanionError } from '../server/companion-store';
import { demoSnapshot } from '../server/demo';
import type { AgentSession } from '../shared/contracts';
import type { InputRequest } from '../shared/attention';
import type { CompanionDriver } from '../server/companion';
import type { NativeActionReceipt } from '../shared/native-actions';

const origin='11111111-1111-4111-8111-111111111111',target='22222222-2222-4222-8222-222222222222';
const until=async(check:()=>boolean)=>{for(let i=0;i<100;i++){if(check())return;await new Promise(r=>setTimeout(r,5));}assert.ok(check());};
function setup(child=false){
  const directory=mkdtempSync(join(tmpdir(),'board-continue-')),db=new DatabaseSync(':memory:');
  const session:AgentSession={...demoSnapshot().sessions[0],id:child?`claude:${origin}:agent:child`:`codex:${origin}`,nativeId:child?'child':origin,provider:child?'claude':'codex',directory,
    identity:undefined,spawnedBy:child?{parentSessionId:`claude:${origin}`,parentNativeId:origin,childRef:'child',address:'task-only',relation:'spawn',source:'Synthetic'}:null};
  const question={id:'q1',revision:1,text:'Explain the posted question.',context:'This wording exists only in the board question, not the transcript.',document:null,options:[],answer:null,closed:null,kind:'question',asker:{sessionId:session.id}} as unknown as InputRequest;
  const detail={session,messages:[{id:'one',role:'assistant' as const,text:'I posted a question on the board.',createdAt:'2026-10-21T10:00:00Z'}],truncated:false};
  const contexts=new CompanionContexts({snapshot:async()=>demoSnapshot(),session:async()=>detail,question:()=>question,thread:()=>null});
  return {directory,db,session,question,detail,contexts,clean(){db.close();rmSync(directory,{recursive:true,force:true});}};
}
const receipt=(provider:'codex'|'claude',id:string,requestId:string,action:'open'|'fork'):NativeActionReceipt=>({provider,nativeId:action==='fork'?null:id,parentNativeId:action==='fork'?id:null,requestId,action,outcome:'opened',code:'NATIVE_OPENED',terminal:'iterm-tmux',at:new Date().toISOString()});

test('cross-provider continuation seeds the displayed question and visible history into a new ID, exactly once',async()=>{
  const f=setup();let calls=0,prompt='',opened='';
  const driver:CompanionDriver=async input=>{calls++;prompt=input.prompt;assert.equal(input.sessionId,null);assert.equal(input.createDirectory,false);input.onSession(target);return {nativeId:target,text:'Ready'};};
  const service=new NativeContinuations(f.db,{home:'/unused',dataDir:f.directory,port:1,demo:false,config:{sessionRoots:[]}},f.contexts,{
    session:async()=>f.detail,created:async()=>({...f.session,id:`claude:${target}`,nativeId:target,provider:'claude'}),
    action:async(s,action,id)=>{opened=s.nativeId!;assert.equal(action,'open');return receipt('claude',target,id,action);},
  },driver);
  try{
    const input={requestId:randomUUID(),provider:'claude' as const,mode:'context-copy' as const,questionId:'q1'};
    service.start(f.session.id,input);service.start(f.session.id,input);
    await until(()=>service.get(input.requestId).status==='ready');
    const result=service.get(input.requestId);assert.equal(calls,1);assert.equal(opened,target);assert.equal(result.contextDelivered,true);
    assert.match(prompt,/Explain the posted question/);assert.match(prompt,/I posted a question/);assert.match(prompt,/NEW conversation/);
    assert.equal(f.question.answer,null);
    const targetSession={...f.session,id:`claude:${target}`,nativeId:target,provider:'claude' as const,nativeActions:{open:{kind:'resume-terminal' as const,enabled:true,reason:null},fork:{enabled:true,reason:null}}};
    assert.equal(service.decorate([targetSession])[0].nativeActions?.continuedFrom?.mode,'context-copy');
    assert.throws(()=>service.start(f.session.id,{...input,provider:'codex'}),/NATIVE_CONTINUE_CONFLICT/);
  }finally{await service.shutdown();f.clean();}
});

test('a task-only child can copy its own context, but never becomes a native fork or impersonates its parent',async()=>{
  const f=setup(true);let starts=0,actions=0;
  const service=new NativeContinuations(f.db,{home:'/unused',dataDir:f.directory,port:1,demo:false,config:{sessionRoots:[]}},f.contexts,{
    session:async()=>f.detail,created:async()=>({...f.session,id:`claude:${target}`,nativeId:target,spawnedBy:null}),
    action:async(_,action,id)=>{actions++;return receipt('claude',target,id,action);},
  },async input=>{starts++;assert.equal(input.sessionId,null);input.onSession(target);return {nativeId:target,text:'Ready'};});
  try{
    const bad={requestId:randomUUID(),provider:'claude' as const,mode:'native-fork' as const};service.start(f.session.id,bad);
    await until(()=>service.get(bad.requestId).status==='failed');assert.equal(starts,0);assert.equal(actions,0);
    const good={requestId:randomUUID(),provider:'claude' as const,mode:'context-copy' as const,questionId:'q1'};service.start(f.session.id,good);
    await until(()=>service.get(good.requestId).status==='ready');assert.equal(starts,1);assert.equal(actions,1);
    assert.equal(service.get(good.requestId).sourceSessionId,f.session.id);
  }finally{await service.shutdown();f.clean();}
});

test('an interrupted creation keeps its known ID without claiming context delivery or starting a duplicate',async()=>{
  const f=setup();let starts=0;
  const driver:CompanionDriver=input=>new Promise((_,reject)=>{starts++;input.onSession(target);input.signal.addEventListener('abort',()=>reject(new CompanionError('COMPANION_STOPPED')));});
  const deps={session:async()=>f.detail,created:async()=>null,action:async(_:AgentSession,action:'open'|'fork',id:string)=>receipt('claude',target,id,action)};
  const runtime={home:'/unused',dataDir:f.directory,port:1,demo:false,config:{sessionRoots:[]}};
  const service=new NativeContinuations(f.db,runtime,f.contexts,deps,driver);
  try{
    const input={requestId:randomUUID(),provider:'claude' as const,mode:'context-copy' as const};service.start(f.session.id,input);
    await until(()=>starts===1);await service.shutdown();
    assert.equal(service.get(input.requestId).nativeId,target);assert.equal(service.get(input.requestId).contextDelivered,false);
    const resumed=new NativeContinuations(f.db,runtime,f.contexts,deps,driver);
    assert.equal(resumed.start(f.session.id,input).status,'uncertain');assert.equal(starts,1);await resumed.shutdown();
  }finally{await service.shutdown();f.clean();}
});
