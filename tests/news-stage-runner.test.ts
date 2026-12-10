import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { nativeNewsCall } from '../server/news-native';
import { runRoutineStage } from '../server/routine-stage-runner';
import type { RoutineStageModel } from '../shared/workflow-details';

test('native news detects limit messages on either output, records the limit and never calls Codex',async()=>{
  const root=mkdtempSync(join(tmpdir(),'news-stage-cli-')),bin=join(root,'bin'),capture=join(root,'calls.jsonl');mkdirSync(bin);
  const keys=['PATH','MB_NEWS_FAKE_MODE','OPENAI_API_KEY','CODEX_API_KEY','ANTHROPIC_API_KEY','ANTHROPIC_AUTH_TOKEN'];
  const saved=new Map(keys.map(key=>[key,process.env[key]]));
  const script=`#!${process.execPath}
const fs=require('node:fs'),args=process.argv.slice(2),provider=args[0]==='exec'?'codex':'claude',mode=process.env.MB_NEWS_FAKE_MODE;
if(['OPENAI_API_KEY','CODEX_API_KEY','ANTHROPIC_API_KEY','ANTHROPIC_AUTH_TOKEN'].some(k=>process.env[k]))process.exit(19);
fs.appendFileSync(${JSON.stringify(capture)},JSON.stringify({provider,args})+'\\n');
process.stdin.resume();process.stdin.on('end',()=>{
 if(provider==='codex'){
   fs.writeFileSync(args[args.indexOf('--output-last-message')+1],JSON.stringify({ready:true}));
   console.log(JSON.stringify({type:'thread.started',thread_id:'10000000-0000-4000-8000-000000000001'}));return;
 }
 if(mode==='stderr'){console.error('HTTP 429: private native account detail');process.exitCode=1;return;}
 if(mode==='ordinary'){console.error('HTTP 500: private native account detail');process.exitCode=1;return;}
 if(mode==='auth'){console.log(JSON.stringify({is_error:true,error:{type:'authentication_error',status:401},result:'Not logged in'}));return;}
 const result={is_error:mode!=='message',error:mode==='rate_limit'?'rate_limit':undefined,result:"You've hit your weekly limit · resets 11pm (Europe/Paris)"};
 console.log(JSON.stringify(result));if(mode==='exit')process.exitCode=1;
});
`;
  for(const provider of ['claude','codex'])writeFileSync(join(bin,provider),script,{mode:0o700});
  process.env.PATH=bin;
  for(const key of keys.slice(2))process.env[key]='synthetic-api-credential-must-not-be-used';
  const selection:RoutineStageModel={provider:'claude',model:'claude-opus-5-5',effort:'high'},schema=z.object({ready:z.boolean()});
  try{
    for(const mode of ['stderr','rate_limit','message','exit','ordinary','auth']){
      process.env.MB_NEWS_FAKE_MODE=mode;
      // Since 15/11 a Claude limit is a recorded failure: no Codex call follows it.
      const call=runRoutineStage(selection,selected=>nativeNewsCall({provider:selected.provider,selection:selected,directory:join(root,mode,selected.provider),input:'prepared-summary',prompt:'Synthetic stage input.',schema,onSession:()=>{}}));
      if(['ordinary','auth'].includes(mode))await assert.rejects(call,/NEWS_MODEL_FAILED/);
      else await assert.rejects(call,/CLAUDE_PLAN_LIMIT_REACHED/);
    }
    const calls=readFileSync(capture,'utf8').trim().split('\n').map(line=>JSON.parse(line));
    assert.deepEqual(calls.map(call=>call.provider),['claude','claude','claude','claude','claude','claude'],'no Codex call after a Claude limit');
  }finally{
    for(const [key,value] of saved){if(value===undefined)delete process.env[key];else process.env[key]=value;}
    rmSync(root,{recursive:true,force:true});
  }
});
