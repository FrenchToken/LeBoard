import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { BoardStore } from '../server/store';
import { BoardService } from '../server/service';
import { createApi } from '../server/app';
import { CompanionStore } from '../server/companion-store';
import { CompanionService } from '../server/companion';
import { runCompanionNative } from '../server/companion-native';
import { runPersonalAgent } from '../server/personal-agent-native';
import { PersonalAgentRuntime, type PersonalTurnInput } from '../server/personal-agent-runtime';
import { defaultModelSettings, personalDefaultEffort } from '../server/model-settings';
import { CLAUDE_MODELS, CODEX_MODELS, MODEL_EFFORTS, type ModelSettings } from '../shared/model-settings';

const deferred=()=>{let resolve!:()=>void;const promise=new Promise<void>(done=>{resolve=done;});return {promise,resolve};};
async function until(check:()=>boolean){for(let i=0;i<200;i++){if(check())return;await new Promise(r=>setTimeout(r,10));}assert.ok(check());}
const root=()=>mkdtempSync(join(tmpdir(),'board-models-'));
const request=()=>({requestId:randomUUID(),provider:'codex' as const,text:'Synthetic model selection',context:null});

test('provider defaults reflect explicit launch settings; Codex remains Astra/max independently of CLI preferences',()=>{
  const home=root(),oldEffort=process.env.CLAUDE_CODE_EFFORT_LEVEL;
  try{
    delete process.env.CLAUDE_CODE_EFFORT_LEVEL;
    mkdirSync(join(home,'.codex'));writeFileSync(join(home,'.codex','config.toml'),'model = "gpt-6-luna"\nmodel_reasoning_effort = "low"\n');
    mkdirSync(join(home,'.claude'));writeFileSync(join(home,'.claude','settings.json'),JSON.stringify({model:'sonnet',effortLevel:'high'}));
    assert.deepEqual(defaultModelSettings(home,'codex'),{model:'gpt-6.1-sol',effort:'xhigh'});
    assert.deepEqual(defaultModelSettings(home,'claude'),{model:'claude-sonnet-5-5',effort:'high'});
    const role=join(home,'coach');mkdirSync(role);writeFileSync(join(role,'settings.json'),JSON.stringify({effortLevel:'medium'}));
    assert.equal(personalDefaultEffort(home,role),'medium');
    writeFileSync(join(home,'.claude','settings.json'),JSON.stringify({model:'opus[1m]'}));writeFileSync(join(role,'settings.json'),'{}');
    assert.deepEqual(defaultModelSettings(home,'claude'),{model:'claude-opus-5-5',effort:null});assert.equal(personalDefaultEffort(home,role),null);
    writeFileSync(join(home,'.claude','settings.json'),'null');assert.deepEqual(defaultModelSettings(home,'claude'),{model:'claude-opus-5-5',effort:null});
  }finally{if(oldEffort===undefined)delete process.env.CLAUDE_CODE_EFFORT_LEVEL;else process.env.CLAUDE_CODE_EFFORT_LEVEL=oldEffort;rmSync(home,{recursive:true,force:true});}
});

test('conversation selections persist by provider across restart; changed selection invalidates a retry',()=>{
  const home=root(),path=join(home,'board.sqlite');let db=new BoardStore(path),store=new CompanionStore(db.db);
  try{
    const input={...request(),model:'gpt-6-luna' as const,effort:'low' as const},first=store.create(input);
    assert.deepEqual(first.turn.execution,{model:'gpt-6-luna',effort:'low',reportedModel:null});
    store.finish(first.turn.id,'completed');assert.equal(store.create(input).created,false);
    assert.throws(()=>store.create({...input,model:'gpt-6-astra'}),/COMPANION_REQUEST_CONFLICT/);
    db.close();db=new BoardStore(path);store=new CompanionStore(db.db);
    const next=store.begin(first.conversation.id,{...request(),expectedSegmentId:first.turn.segmentId});
    assert.equal(next.turn.execution?.model,'gpt-6-luna');assert.equal(next.turn.execution?.effort,'low');store.finish(next.turn.id,'completed');
    const switched=store.begin(first.conversation.id,{...request(),provider:'claude',model:'claude-sonnet-5-5',effort:'high',expectedSegmentId:next.turn.segmentId});store.finish(switched.turn.id,'completed');
    const returned=store.begin(first.conversation.id,{...request(),expectedSegmentId:switched.turn.segmentId});
    assert.equal(returned.turn.execution?.model,'gpt-6-luna');assert.equal(returned.turn.execution?.effort,'low');
    assert.deepEqual(store.get(first.conversation.id).modelSettings,{codex:{model:'gpt-6-luna',effort:'low'},claude:{model:'claude-sonnet-5-5',effort:'high'}});
    assert.equal(store.turn(first.turn.id).execution?.model,'gpt-6-luna');
  }finally{db.close();rmSync(home,{recursive:true,force:true});}
});

test('legacy receipts retain their hashes and unknown historical model; new sends use the explicit default',()=>{
  const db=new BoardStore(':memory:'),store=new CompanionStore(db.db),input=request();
  try{
    const made=store.create(input),chat={...made.conversation},turn={...made.turn};delete chat.modelSettings;delete turn.execution;
    store.finish(turn.id,'completed');turn.status='completed';chat.activeTurnId=null;
    db.db.prepare('UPDATE companion_conversations SET payload=? WHERE id=?').run(JSON.stringify(chat),chat.id);
    db.db.prepare('UPDATE companion_turns SET payload=? WHERE id=?').run(JSON.stringify(turn),turn.id);
    const expected=createHash('sha256').update(JSON.stringify([input.provider,input.text,input.context,null])).digest('hex');
    assert.equal(db.db.prepare('SELECT input_hash FROM companion_conversations WHERE id=?').get(chat.id)!.input_hash,expected);
    assert.equal(store.create(input).turn.execution,undefined);assert.equal(store.detail(chat.id).turns[0].execution,undefined);
    const next=store.begin(chat.id,{...request(),expectedSegmentId:turn.segmentId});assert.deepEqual(next.turn.execution,{model:'gpt-6.1-sol',effort:'xhigh',reportedModel:null});
  }finally{db.close();}
});

test('assistant driver receives admission-time choices and stores only provider-reported model evidence',async()=>{
  const home=root(),db=new BoardStore(':memory:');let defaults:ModelSettings={model:'claude-opus-5-5',effort:null};
  const store=new CompanionStore(db.db,()=>defaults),calls:{model:unknown;effort:unknown}[]=[];
  const runtime={home,dataDir:home,demo:false,port:47831,config:{sessionRoots:[]}};
  const service=new CompanionService(runtime,store,{} as any,async()=>{},async input=>{
    const nativeId=input.sessionId??randomUUID();calls.push({model:input.model,effort:input.effort});input.onSession(nativeId);input.onModel?.('claude-sonnet-5-5');return {nativeId,text:'Synthetic response'};
  });
  try{
    const made=service.create({...request(),provider:'claude',model:'claude-sonnet-5-5',effort:'low'});
    defaults={model:'claude-haiku-5-5',effort:'max'};
    await until(()=>store.turn(made.turn.id).status==='completed');
    assert.deepEqual(calls,[{model:'claude-sonnet-5-5',effort:'low'}]);
    assert.deepEqual(store.turn(made.turn.id).execution,{model:'claude-sonnet-5-5',effort:'low',reportedModel:'claude-sonnet-5-5'});
    assert.equal(store.update(made.turn.id,0).turn.execution?.reportedModel,'claude-sonnet-5-5');
  }finally{await service.shutdown();db.close();rmSync(home,{recursive:true,force:true});}
});

test('role settings change only the next turn, survive restart, and do not replay or interrupt the current turn',async()=>{
  const home=root(),path=join(home,'board.sqlite');let db=new BoardStore(path);
  const entered=deferred(),release=deferred(),calls:PersonalTurnInput[]=[];
  const config=[{role:'coach' as const,directory:home,model:'claude-opus-5-5' as const,effort:null}];
  const driver=async(input:PersonalTurnInput)=>{calls.push(input);if(calls.length===1){entered.resolve();await release.promise;}input.onSession(input.nativeId);input.onModel?.(input.model);return {nativeId:input.nativeId,text:'Synthetic result'};};
  let runtime=new PersonalAgentRuntime(db.db,config,driver,{enabled:true,autoPump:false});
  try{
    runtime.humanMessage('coach',{requestId:randomUUID(),text:'First synthetic request'});const first=runtime.pump('coach');await entered.promise;
    const input={requestId:randomUUID(),model:'claude-haiku-5-5',effort:'high'};
    let snapshot=runtime.settings('coach',input);assert.equal(snapshot.status,'running');assert.equal(snapshot.model,'claude-haiku-5-5');
    assert.equal(snapshot.lastRun?.execution?.model,'claude-opus-5-5');assert.equal(snapshot.lastRun?.execution?.effort,null);assert.equal(calls[0].signal.aborted,false);
    assert.equal(runtime.settings('coach',input).runs.length,1);
    assert.throws(()=>runtime.settings('coach',{...input,effort:'low'}),/PERSONAL_OPERATION_CONFLICT/);
    runtime.humanMessage('coach',{requestId:randomUUID(),text:'Next synthetic request'});release.resolve();await first;
    await runtime.shutdown();db.close();db=new BoardStore(path);runtime=new PersonalAgentRuntime(db.db,config,driver,{enabled:true,autoPump:false});
    assert.equal(runtime.snapshot('coach').model,'claude-haiku-5-5');await runtime.pump('coach');assert.equal(calls.length,2);
    assert.equal(calls[1].model,'claude-haiku-5-5');assert.equal(calls[1].effort,'high');
    snapshot=runtime.snapshot('coach');assert.equal(snapshot.runs[1].execution?.model,'claude-opus-5-5');assert.equal(snapshot.runs[0].execution?.reportedModel,'claude-haiku-5-5');
    runtime.settings('coach',{requestId:randomUUID(),model:'claude-fable-5-1',effort:'medium'});
    assert.equal(runtime.settings('coach',input).model,'claude-fable-5-1','old request replay must not restore the old setting');
  }finally{release.resolve();await runtime.shutdown();db.close();rmSync(home,{recursive:true,force:true});}
});

test('HTTP exposes exact catalogs, validates provider/model/effort, and preserves local-origin protection for role settings',async()=>{
  const home=root(),db=new BoardStore(':memory:'),runtime={home,dataDir:home,demo:true,port:47831,config:{sessionRoots:[],personal:{learningRoot:join(home,'learning'),agentSettings:{tutor:{model:'claude-sonnet-5-5' as const,effort:'high' as const}}}}};
  const service=new BoardService(runtime,db),api=createApi(service),headers={'Content-Type':'application/json',Origin:'http://127.0.0.1:47831','X-Master-Board-Action':'local'};
  const post=(path:string,body:unknown,extra={})=>api.request('http://127.0.0.1:47831'+path,{method:'POST',headers:{...headers,...extra},body:JSON.stringify(body)});
  try{
    const providers=(await (await api.request('/api/companion')).json()).providers;
    assert.deepEqual(providers.find((p:any)=>p.provider==='codex'),{provider:'codex',available:true,reason:null,model:'gpt-6.1-sol',effort:'xhigh',models:[...CODEX_MODELS],efforts:[...MODEL_EFFORTS]});
    assert.deepEqual(providers.find((p:any)=>p.provider==='claude').models,[...CLAUDE_MODELS]);assert.equal(service.companionStore.list().length,0);
    for(const change of [{model:'unknown'},{effort:'ultra'},{effort:null},{model:'claude-haiku-5-5'}]){
      assert.equal((await post('/api/companion/conversations',{...request(),...change})).status,400);
    }
    assert.equal(service.companionStore.list().length,0);
    const input={requestId:randomUUID(),expectedVersion:service.personalAgents.snapshot('tutor').settingsVersion,model:'claude-fable-5-1',effort:'xhigh'},path='/api/personal-agents/tutor/settings';
    assert.equal((await post(path,input,{Origin:'https://foreign.example'})).status,403);
    assert.equal(service.personalAgents.snapshot('tutor').model,'claude-sonnet-5-5');
    for(const change of [{model:'gpt-6-astra'},{effort:'ultra'},{model:'claude-sonnet-5'}])assert.equal((await post(path,{...input,...change})).status,400);
    const changed=await post(path,input);assert.equal(changed.status,200);assert.equal((await changed.json()).model,'claude-fable-5-1');
    assert.equal((await post(path,{...input,effort:'low'})).status,409);assert.equal(service.personalAgents.snapshot('tutor').runs.length,0);
    const nativeEffort=await post(path,{requestId:randomUUID(),expectedVersion:service.personalAgents.snapshot('tutor').settingsVersion,model:'claude-haiku-5-5',effort:null});assert.equal(nativeEffort.status,200);assert.equal((await nativeEffort.json()).effort,null);
    const made=await post('/api/companion/conversations',{...request(),model:'gpt-6.1-sol',effort:'medium'});assert.equal(made.status,202);
    const result=await made.json();assert.equal(result.turn.execution.model,'gpt-6.1-sol');assert.equal(result.turn.execution.effort,'medium');
  }finally{await Promise.all([service.companion.shutdown(),service.personalAgents.shutdown(),service.personalReaderJobs.shutdown(),service.coordination.shutdown(),service.continuations.shutdown(),service.nativeChat.shutdown()]);db.close();rmSync(home,{recursive:true,force:true});}
});

test('native transports pass the frozen model and effort to each CLI and capture native model metadata',async()=>{
  const home=root(),bin=join(home,'bin'),capture=join(home,'calls.jsonl'),oldPath=process.env.PATH;
  try{
    mkdirSync(bin);mkdirSync(join(home,'.claude'));writeFileSync(join(home,'.claude','settings.json'),JSON.stringify({model:'claude-opus-5-5',effortLevel:'max'}));
    const script=(provider:string)=>`#!${process.execPath}\nconst fs=require('node:fs');const args=process.argv.slice(2);const model=args[args.indexOf('--model')+1];const resumed=args.includes('--resume')?args[args.indexOf('--resume')+1]:args.includes('resume')?args[args.indexOf('resume')+1]:null;const id=resumed||(args.includes('--session-id')?args[args.indexOf('--session-id')+1]:'11111111-1111-4111-8111-111111111111');process.stdin.resume();process.stdin.on('end',()=>{fs.appendFileSync(${JSON.stringify(capture)},JSON.stringify({provider:${JSON.stringify(provider)},args})+'\\n');const out=x=>console.log(JSON.stringify(x));if(${JSON.stringify(provider)}==='claude'){out({type:'system',subtype:'init',session_id:id,model});out({type:'assistant',message:{model,content:[{type:'text',text:'Synthetic native response'}]}});out({type:'result',is_error:false,result:'Synthetic native response',total_cost_usd:0.001,modelUsage:{[model]:{}}});}else{out({type:'thread.started',thread_id:id,model});out({type:'item.completed',item:{id:'answer',type:'agent_message',text:'Synthetic native response'}});out({type:'turn.completed'});}});\n`;
    for(const provider of ['claude','codex'])writeFileSync(join(bin,provider),script(provider),{mode:0o700});
    process.env.PATH=bin;
    for(const selection of [{provider:'claude' as const,model:'claude-sonnet-5-5' as const,effort:'low' as const},{provider:'codex' as const,model:'gpt-6.1-sol' as const,effort:'medium' as const}]){
      const reported:string[]=[];await runCompanionNative({...selection,home,directory:join(home,'companion'),prompt:'Synthetic test',sessionId:null,title:'Synthetic',signal:new AbortController().signal,onSession:()=>{},onText:()=>{},onModel:model=>reported.push(model)});
      assert.ok(reported.length);assert.ok(reported.every(model=>model===selection.model));
    }
    const role=join(home,'role');mkdirSync(role);writeFileSync(join(role,'CLAUDE.md'),'Synthetic role for a transport test.');writeFileSync(join(role,'settings.json'),'{}');
    const reported:string[]=[];await runPersonalAgent({role:'tutor',directory:role,model:'claude-fable-5-1',effort:'xhigh',nativeId:randomUUID(),resume:false,events:[],signal:new AbortController().signal,maxTimeMs:5000,maxBudgetUsd:1,maxTurns:3,onProcess:()=>{},onSession:()=>{},onModel:model=>reported.push(model)});
    assert.ok(reported.every(model=>model==='claude-fable-5-1'));
    const calls=readFileSync(capture,'utf8').trim().split('\n').map(line=>JSON.parse(line));assert.equal(calls.length,3);
    assert.equal(calls[0].args[calls[0].args.indexOf('--model')+1],'claude-sonnet-5-5');assert.equal(calls[0].args[calls[0].args.indexOf('--effort')+1],'low');
    assert.equal(calls[1].args[calls[1].args.indexOf('--model')+1],'gpt-6.1-sol');assert.ok(calls[1].args.includes('model_reasoning_effort="medium"'));
    assert.equal(calls[2].args[calls[2].args.indexOf('--model')+1],'claude-fable-5-1');assert.equal(calls[2].args[calls[2].args.indexOf('--effort')+1],'xhigh');
  }finally{if(oldPath===undefined)delete process.env.PATH;else process.env.PATH=oldPath;rmSync(home,{recursive:true,force:true});}
});
