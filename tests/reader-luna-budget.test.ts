import { writeReaderPolicy } from './reader-policy-fixture';
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BoardStore } from '../server/store';
import { PersonalAgentRuntime } from '../server/personal-agent-runtime';
import { PersonalReader, type ReaderModelInput } from '../server/personal-reader';
import { PersonalReaderJobs } from '../server/personal-reader-jobs';
import { lunaReaderModel, readerUsage } from '../server/reader-native';
import { AttentionStore } from '../server/attention';
import { WorkflowSettingsRegistry } from '../server/workflow-settings';
import { workflowDefaults } from '../server/workflow-defaults';
import type { ReaderJobReceipt } from '../shared/personal-agents';

const source={provider:'claude' as const,sessionId:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',messageIndex:0,at:'2026-10-25T10:00:00Z'};
const batch=(id:string)=>({batchId:id,messages:[{...source,author:'owner' as const,text:'Synthetic reported difficulty with a test.'}]});
const deferred=()=>{let resolve!:()=>void;const promise=new Promise<void>(r=>{resolve=r;});return {promise,resolve};};
const noRole=async()=>{throw Error('No real role call in this test');};

test('daily accounting uses native token reports and blocks following calls; cache tokens are not counted twice',async()=>{
  const db=new BoardStore(':memory:'),agents=new PersonalAgentRuntime(db.db,[{role:'tutor',directory:'/synthetic'}],noRole);let calls=0;
  const reader=new PersonalReader(db.db,agents,async input=>{calls++;input.onUsage({inputTokens:100,outputTokens:20,cachedInputTokens:80,totalTokens:120});return {observations:[]};},{maxCallsPerDay:8,maxTokensPerDay:200});
  try{
    for(const id of ['a','b','c'])reader.register(batch(id));await reader.consume('a');await reader.consume('b');await assert.rejects(reader.consume('c'),/DAILY_TOKEN_BUDGET/);
    const budget=reader.budget();assert.equal(calls,2);assert.equal(budget.calls,2);assert.equal(budget.reportedTokens,240);assert.equal(budget.inputTokens,200);assert.equal(budget.outputTokens,40);assert.equal(budget.unknownTokenCalls,0);assert.equal(budget.tokenLimitEnforcement,'reported-after-call');
    assert.deepEqual(readerUsage({input_tokens:100,output_tokens:20,cached_input_tokens:80}),{inputTokens:100,outputTokens:20,cachedInputTokens:80,totalTokens:120});assert.equal(readerUsage({input_tokens:-1,output_tokens:20}),null);
  }finally{await reader.shutdown();await agents.shutdown();db.close();}
});

test('missing usage remains unknown and failed attempts retain their daily call reservation',async()=>{
  const db=new BoardStore(':memory:'),agents=new PersonalAgentRuntime(db.db,[{role:'tutor',directory:'/synthetic'}],noRole);let calls=0;
  const reader=new PersonalReader(db.db,agents,async()=>{calls++;throw Error('synthetic process failure');},{maxCallsPerDay:1,maxTokensPerDay:100000});
  try{
    reader.register(batch('failed'));await assert.rejects(reader.consume('failed'),/synthetic process failure/);
    assert.equal(reader.budget().calls,1);assert.equal(reader.budget().unknownTokenCalls,1);assert.equal(reader.budget().pendingCalls,0);
    await assert.rejects(reader.consume('failed'),/DAILY_CALL_BUDGET/);assert.equal(calls,1);
  }finally{await reader.shutdown();await agents.shutdown();db.close();}
});

test('all batches of a Reader pass keep one settings version; the next pass uses the new model and daily ceiling',async()=>{
  const root=mkdtempSync(join(tmpdir(),'reader-pass-settings-')),bin=join(root,'bin'),data=join(root,'reader'),exports=join(data,'exports'),oldPath=process.env.PATH;
  const workPolicy=writeReaderPolicy(data,[{provider:source.provider,sessionId:source.sessionId,state:'allowed',reason:null}]);
  mkdirSync(bin);mkdirSync(exports,{recursive:true});writeFileSync(join(bin,'python3'),`#!${process.execPath}\nconsole.log(JSON.stringify({workPolicy:${JSON.stringify(workPolicy)},exportedBatches:0,deferredBatches:0,sourceErrors:0}));\n`,{mode:0o700});process.env.PATH=bin;
  const db=new BoardStore(':memory:'),roles=[{role:'tutor' as const,directory:root},{role:'coach' as const,directory:root}],agents=new PersonalAgentRuntime(db.db,roles,noRole),attention=new AttentionStore(db.db);
  const defaults=workflowDefaults(db.db,{home:root,dataDir:root,port:47831,demo:false,config:{sessionRoots:[],personal:{reader:{enabled:true}}}},roles),registry=new WorkflowSettingsRegistry(db.db,defaults,attention);
  let at=Date.parse('2026-10-25T12:00:00Z');const entered=deferred(),release=deferred(),calls:ReaderModelInput[]=[];
  const reader=new PersonalReader(db.db,agents,async input=>{calls.push(input);if(calls.length===1){entered.resolve();await release.promise;}input.onUsage({inputTokens:10,outputTokens:5,cachedInputTokens:null,totalTokens:15});return {observations:[]};},{now:()=>at,settings:()=>registry.get('reader')});
  const jobs=new PersonalReaderJobs(db.db,reader,{enabled:true,sourceRoot:root,dataDirectory:data,since:'2026-10-25T00:00:00Z'},()=>registry.get('reader'));
  const add=(n:number)=>writeFileSync(join(exports,`aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa-${n}.json`),JSON.stringify({schema:'master-board.reader-batch/1',filterRevision:'76b8f4e542aedc66126c2a6c315605669297eec8',batch:batch('pass-'+n)}));
  try{
    add(1);add(2);const first=jobs.run('first','manual');await entered.promise;
    const old=registry.get('reader');registry.update('reader',{requestId:randomUUID(),expectedVersion:old.version,reason:'Synthetic next-pass change',settings:{...old.settings,provider:'codex',model:'gpt-6-luna',effort:'low',limits:{kind:'codex',maxCallsPerDay:1,maxTokensPerDay:100000,maxTimeMs:120000}}},{kind:'human',id:'Owner'});
    release.resolve();const done=await first as ReaderJobReceipt;assert.equal(done.settingsVersion,1);assert.equal(done.deliveredBatches,2);assert.deepEqual(calls.map(c=>[c.provider,c.model,c.effort]),[['claude','claude-haiku-5-5','medium'],['claude','claude-haiku-5-5','medium']]);
    add(3);const limited=await jobs.run('second','manual') as ReaderJobReceipt;assert.equal(limited.settingsVersion,2);assert.equal(limited.batchErrors?.[0].error,'READER_DAILY_CALL_BUDGET');assert.equal(calls.length,2);
    at+=24*3600000;const next=await jobs.run('third','manual') as ReaderJobReceipt;assert.equal(next.deliveredBatches,1);assert.equal(calls[2].provider,'codex');assert.equal(calls[2].model,'gpt-6-luna');assert.equal(calls[2].effort,'low');assert.equal(reader.budget().calls,1);
  }finally{release.resolve();await jobs.shutdown();await agents.shutdown();registry.stop();db.close();if(oldPath===undefined)delete process.env.PATH;else process.env.PATH=oldPath;rmSync(root,{recursive:true,force:true});}
});

test('native Luna transport uses ChatGPT login, stdin, no action tools and native token usage; API login is rejected',async()=>{
  const root=mkdtempSync(join(tmpdir(),'luna-native-')),bin=join(root,'bin'),capture=join(root,'capture.json'),mode=join(root,'mode'),oldPath=process.env.PATH,oldKey=process.env.OPENAI_API_KEY;
  mkdirSync(bin);writeFileSync(mode,'chatgpt');
  const script=`#!${process.execPath}\nconst fs=require('node:fs');const args=process.argv.slice(2),mode=fs.readFileSync(${JSON.stringify(mode)},'utf8');if(args[0]==='login'){console.error(mode==='api'?'Logged in using an API key':'Logged in using ChatGPT');process.exit(0);}let stdin='';process.stdin.on('data',b=>stdin+=b);process.stdin.on('end',()=>{fs.writeFileSync(${JSON.stringify(capture)},JSON.stringify({args,stdin,apiKeyPresent:!!process.env.OPENAI_API_KEY}));const out=x=>console.log(JSON.stringify(x));out({type:'thread.started',thread_id:'11111111-1111-4111-8111-111111111111'});out({type:'item.completed',item:{type:'error',message:'Synthetic diagnostic, not a tool'}});if(mode==='tool')out({type:'item.started',item:{type:'command_execution'}});fs.writeFileSync(args[args.indexOf('--output-last-message')+1],JSON.stringify({observations:[]}));out({type:'item.completed',item:{type:'agent_message',text:'{"observations":[]}'}});out({type:'turn.completed',usage:{input_tokens:100,cached_input_tokens:20,output_tokens:10}});});\n`;
  writeFileSync(join(bin,'codex'),script,{mode:0o700});process.env.PATH=bin;process.env.OPENAI_API_KEY='synthetic-must-not-leave-parent';
  const model=lunaReaderModel(root),usage:any[]=[];const input=():ReaderModelInput=>({batch:batch('native'),signal:new AbortController().signal,invocationId:randomUUID(),provider:'codex',model:'gpt-6-luna',effort:'max',maxTimeMs:5000,onProcess:()=>{},onUsage:u=>usage.push(u)});
  try{
    assert.deepEqual(await model(input()),{observations:[]});const sent=JSON.parse(readFileSync(capture,'utf8'));
    assert.equal(sent.apiKeyPresent,false);assert.equal(sent.args[sent.args.indexOf('-m')+1],'gpt-6-luna');assert.ok(sent.args.includes('model_reasoning_effort="max"'));assert.ok(sent.args.includes('--ignore-user-config'));assert.ok(sent.args.includes('--ephemeral'));assert.ok(sent.args.includes('read-only'));assert.equal(sent.args.at(-1),'-');assert.match(sent.stdin,/Synthetic reported difficulty/);
    assert.deepEqual(usage.at(-1),{inputTokens:100,outputTokens:10,cachedInputTokens:20,totalTokens:110});
    writeFileSync(mode,'tool');await assert.rejects(model(input()),/READER_TOOL_ATTEMPT/);
    rmSync(capture);writeFileSync(mode,'api');await assert.rejects(model(input()),/READER_CHATGPT_AUTH_REQUIRED/);assert.equal(existsSync(capture),false);
  }finally{if(oldPath===undefined)delete process.env.PATH;else process.env.PATH=oldPath;if(oldKey===undefined)delete process.env.OPENAI_API_KEY;else process.env.OPENAI_API_KEY=oldKey;rmSync(root,{recursive:true,force:true});}
});
