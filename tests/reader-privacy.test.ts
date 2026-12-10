import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,writeFileSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {roleBuiltinTools,claudeTaskCommand,personalAgentPrompt} from '../server/personal-agent-native';
import { readerEventPolicy } from '../server/reader-policy';
import { writeReaderPolicy } from './reader-policy-fixture';
import { BoardStore } from '../server/store';
import { PersonalAgentRuntime } from '../server/personal-agent-runtime';
import type { PersonalEventInput } from '../shared/personal-agents';

test('privacy purge: scoped deletion, no prefix collisions, accounting retention and stopped-role requirement',()=>{
  const run=spawnSync('python3',['tests/reader-privacy-purge.py','-v'],{encoding:'utf8',env:{...process.env,PYTHONDONTWRITEBYTECODE:'1'},timeout:30_000});
  assert.equal(run.status,0,run.stderr);assert.match(run.stderr,/Ran 8 tests/);
});

test('previously delivered observations wait for current source proof without blocking human messages or verified work',async()=>{
  const root=mkdtempSync(join(tmpdir(),'tutor-source-admission-')),db=new BoardStore(join(root,'board.sqlite'));
  const bad='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',good='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const input=(id:string):PersonalEventInput=>({type:'reader-observations',source:'reader',key:id,payload:{batchId:id,observations:[{sources:[{provider:'codex',sessionId:id}],text:'Synthetic.'}]}});
  const calls:string[][]=[],eventPolicy=readerEventPolicy(root);
  const runtime=new PersonalAgentRuntime(db.db,[{role:'tutor',directory:root}],async turn=>{calls.push(turn.events.map(e=>e.key));return {nativeId:turn.nativeId,text:'done',cost:0};},{enabled:true,autoPump:false,eventPolicy});
  try{
    runtime.enqueue('tutor',input(bad));runtime.enqueue('tutor',input(good));
    await runtime.pump('tutor');assert.equal(calls.length,0);assert.equal(runtime.snapshot('tutor').events[0].sourcePolicyError,'READER_WORK_POLICY_UNVERIFIED');
    writeReaderPolicy(root,[{provider:'codex',sessionId:bad,state:'unverified',reason:null},{provider:'codex',sessionId:good,state:'allowed',reason:null}]);
    runtime.enqueue('tutor',{type:'human-message',source:'human',key:'human',payload:{text:'Synthetic question'}});
    await runtime.pump('tutor');assert.deepEqual(calls,[['human']]);
    await runtime.pump('tutor');assert.deepEqual(calls,[['human'],[good]]);assert.equal(runtime.snapshot('tutor').events[0].sourcePolicyError,'READER_SESSION_UNVERIFIED');
    writeReaderPolicy(root,[{provider:'codex',sessionId:bad,state:'excluded',reason:'automation'},{provider:'codex',sessionId:good,state:'allowed',reason:null}]);
    await runtime.pump('tutor');assert.equal(calls.length,2);assert.equal(runtime.snapshot('tutor').events[0].sourcePolicyError,'READER_SESSION_EXCLUDED');
    writeReaderPolicy(root,[{provider:'codex',sessionId:bad,state:'allowed',reason:null},{provider:'codex',sessionId:good,state:'allowed',reason:null}]);
    await runtime.pump('tutor');assert.deepEqual(calls,[['human'],[good],[bad]]);assert.equal(runtime.snapshot('tutor').pendingCount,0);
    const file=join(root,'work-policy.json');writeFileSync(file,readFileSync(file,'utf8').replace('work-sessions/2','work-sessions/1'));
    assert.equal(eventPolicy(input(good)),'READER_WORK_POLICY_UNVERIFIED');
  }finally{await runtime.shutdown();db.close();rmSync(root,{recursive:true,force:true});}
});

test('role tool exposure follows existing permissions without a generic Bash grant; resumed prompts refresh',async()=>{
  const root=mkdtempSync(join(tmpdir(),'role-shell-policy-')),path=join(root,'settings.json');
  const original=JSON.stringify({permissions:{defaultMode:'dontAsk',allow:['Bash(/synthetic/board-artifacts:*)','Read','Write(/synthetic/knowledge/**)','mcp__master_board__board_ask_human'],deny:['Bash(git push:*)','Read(/synthetic/private/**)']}});
  writeFileSync(path,original);
  try{
    const tools=await roleBuiltinTools(path);assert.deepEqual(tools,['Bash','Read','Write']);
    const input={directory:root,nativeId:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',resume:true,model:'claude-opus-5-5' as const,prompt:'Synthetic',signal:new AbortController().signal,maxTimeMs:1000,maxBudgetUsd:1,maxTurns:3,noTools:false,settingsPath:path,builtinTools:tools,mcpConfig:'/synthetic/mcp.json'};
    const args=claudeTaskCommand(input);assert.equal(args[args.indexOf('--tools')+1],'Bash,Read,Write');assert.equal(args[args.indexOf('--permission-mode')+1],'dontAsk');assert.equal(args[args.indexOf('--system-prompt-snapshot')+1],'off');
    assert.equal(args[args.indexOf('--allowedTools')+1],'mcp__master_board__calendar_propose,mcp__master_board__board_knowledge_write,mcp__master_board__board_knowledge_changes,mcp__master_board__board_library,mcp__master_board__board_page_notes,mcp__master_board__board_night_block,mcp__master_board__board_brief_link');assert.equal(readFileSync(path,'utf8'),original);
    const prompt=personalAgentPrompt({...input,role:'tutor',effort:null,events:[],onProcess:()=>{},onSession:()=>{}});
    assert.match(prompt,/reader-batch\.mjs/);assert.match(prompt,/board-artifacts/);assert.match(prompt,/denied command is not proof/);
  }finally{rmSync(root,{recursive:true,force:true});}
});
