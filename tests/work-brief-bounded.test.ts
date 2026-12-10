import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { BoardStore } from '../server/store';
import { WorkBriefStore } from '../server/work-brief-store';
import type { WorkPacket, WorkSource } from '../server/work-brief-source';
import { prepareWorkBrief, workLabels, workSynthesisPrompt } from '../server/work-brief-pipeline';
import { workModel } from '../server/work-brief-native';
import { RoutineStageSettings, WORK_RECALL_EFFORT_MIGRATION } from '../server/routine-stage-settings';
import { PREPARED_SUMMARY_LIMIT } from '../server/scheduled-reader-policy';
import type { Runtime } from '../server/config';

// Synthetic notes with the size of a real day: about 1,700 characters per conversation in two languages.
const long=(n:number,lang:string)=>({en:`${lang==='en'?'English':'x'} note ${n}. `+'e'.repeat(400),fr:`Note française ${n}. `+'f'.repeat(400)});
const note=(id:string,n:number)=>({sessionId:id,summary:long(n,'en'),outcomes:[long(n,'en'),long(n,'en')],decisions:[long(n,'en')],nextStep:long(n,'en'),recall:[long(n,'en')],githubIds:[]});
const ids=(count:number)=>Array.from({length:count},(_,i)=>`claude:${randomUUID()}`);

test('17 Nov: the synthesis request stays under 16,000 characters for 50 and for 250 conversations',()=>{
  for(const count of [50,250]){
    const sessions=ids(count),labels=workLabels(sessions),notes=sessions.map((id,i)=>note(id,i+1));
    const {prompt,omittedSessions}=workSynthesisPrompt('HEADER\nDATA:\n',notes,[],labels);
    assert.ok(prompt.length<PREPARED_SUMMARY_LIMIT,`${count} conversations: ${prompt.length} characters`);
    assert.ok(!prompt.includes('française'),'English only; the writer translates');
    for(const id of sessions)assert.ok(!prompt.includes(id),'labels, never conversation IDs');
    const data=JSON.parse(prompt.slice(prompt.indexOf('DATA:\n')+6));
    assert.equal(data.notes.length+omittedSessions,count);
    if(count===50)assert.equal(omittedSessions,0,'a normal day keeps every conversation');
  }
});

test('the synthesis merges the fragments of one conversation into one digest',()=>{
  const [id]=ids(1),labels=workLabels([id]);
  const {prompt}=workSynthesisPrompt('DATA:\n',[{...note(id,1),summary:{en:'First part.',fr:'x'}},{...note(id,1),summary:{en:'Second part.',fr:'y'},nextStep:{en:'Resume S1.',fr:'z'}}],[],labels);
  const data=JSON.parse(prompt.slice(6));
  assert.deepEqual(data.notes.map((n:any)=>[n.sessionId,n.summary,n.nextStep]),[['S1','First part. Second part.','Resume S1.']]);
});

const runtime:Runtime={config:{sessionRoots:[]},dataDir:'/unused',home:'/unused',demo:true,port:47831};
function packet(count:number):WorkPacket{
  const sources:WorkSource[]=ids(count).map((id,n)=>({session:{id,nativeId:id.slice(7),provider:'claude',title:`Task ${n}`,cwd:null,parentId:null,lastInteractionAt:'2026-11-16T10:00:00Z',messages:1,readState:'read',summary:null},
    messages:[{id:`m${n}`,at:'2026-11-16T10:00:00Z',role:'user',text:`Work item ${n}. `+'x'.repeat(200)}],githubIds:[]}));
  return {sources,github:[],coverage:{filesScanned:count,messages:count,skippedRecords:0,excludedInternal:0,warnings:[]}};
}

test('the whole recall sends the writer a prepared summary under 16,000 characters, even when the writer is Haiku',async()=>{
  const board=new BoardStore(':memory:'),store=new WorkBriefStore(board.db),input=packet(120);
  const prompts:{input:string;prompt:string}[]=[];
  const model=async(_dir:string,prompt:string,_schema:unknown,_onSession:unknown,validate?:(value:any)=>void,_selected?:unknown,kind='bulk-reader')=>{
    prompts.push({input:kind,prompt});
    const data=JSON.parse(prompt.slice(prompt.lastIndexOf('DATA:\n')+6));let value:any;
    if(Array.isArray(data))value={sessions:data.map((s:any)=>note(s.session.id,1))};
    else value={summary:long(0,'en'),topics:[{id:'work',title:long(0,'en'),summary:long(0,'en'),outcomes:[],decisions:[],nextStep:long(0,'en'),sessionIds:[data.notes[0].sessionId],githubIds:[],resumeSessionId:null}],recall:[],priorityTopicIds:['work']};
    validate?.(value);return value;
  };
  try{
    const edition=await prepareWorkBrief(runtime,store,'2026-11-17',{collect:async()=>structuredClone(input),github:async ref=>ref,model:model as any});
    assert.equal(edition.error,null);assert.equal(edition.status,'complete');
    const synthesis=prompts.filter(p=>p.input==='prepared-summary');
    assert.equal(synthesis.length,1);assert.ok(synthesis[0].prompt.length<PREPARED_SUMMARY_LIMIT,`${synthesis[0].prompt.length} characters`);
    // Smaller reader batches: at most 12 conversations per call.
    for(const p of prompts.filter(p=>p.input==='bulk-reader'))assert.ok(JSON.parse(p.prompt.slice(p.prompt.lastIndexOf('DATA:\n')+6)).length<=12);
  }finally{board.close();}
});

test('a model call that never answers stops at its time limit with WORK_MODEL_TIMEOUT',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'work-timeout-')),bin=join(dir,'bin'),oldPath=process.env.PATH;
  try{
    await mkdir(bin);
    // Thinks forever, as Haiku at effort max did on 15-17 Nov.
    await writeFile(join(bin,'claude'),`#!${process.execPath}\nprocess.stdin.resume();setInterval(()=>{},1000);\n`,{mode:0o700});
    process.env.PATH=bin;
    const started=Date.now(),selected={provider:'claude' as const,model:'claude-haiku-5-5' as const,effort:'medium' as const};
    await assert.rejects(workModel(join(dir,'run'),'input',z.object({ready:z.boolean()}).strict(),()=>{},undefined,selected,'bulk-reader',300),/WORK_MODEL_TIMEOUT/);
    assert.ok(Date.now()-started<10_000);
  }finally{process.env.PATH=oldPath;await rm(dir,{recursive:true,force:true});}
});

test('17 Nov migration: a work recall left on Haiku at effort max moves once to medium readers and a high synthesis',()=>{
  const board=new BoardStore(':memory:');
  try{
    let settings=new RoutineStageSettings(board.db);const entry=settings.get('work-recall');
    assert.deepEqual(entry.stages.readers,{provider:'claude',model:'claude-haiku-5-5',effort:'medium'},'a new Board starts bounded');
    // The state left by the 15/11 migration: Luna max became Haiku max.
    const haikuMax={provider:'claude' as const,model:'claude-haiku-5-5' as const,effort:'max' as const};
    settings.mutate('work-recall',{requestId:randomUUID(),expectedVersion:entry.version,stages:{readers:haikuMax,synthesis:haikuMax},reason:'Synthetic 15/11 state'});
    board.db.prepare('DELETE FROM workflow_settings_migrations WHERE id=?').run(WORK_RECALL_EFFORT_MIGRATION);
    settings=new RoutineStageSettings(board.db);
    const migrated=settings.get('work-recall');
    assert.equal(migrated.stages.readers.effort,'medium');assert.equal(migrated.stages.synthesis.effort,'high');
    assert.equal(migrated.stages.readers.model,'claude-haiku-5-5');assert.equal(settings.history('work-recall').changes[0].actor,'system');
    // Once only: a later choice of max is his and is kept.
    settings.mutate('work-recall',{requestId:randomUUID(),expectedVersion:migrated.version,stages:{readers:haikuMax,synthesis:haikuMax},reason:'His later choice'});
    assert.equal(new RoutineStageSettings(board.db).get('work-recall').stages.readers.effort,'max');
  }finally{board.close();}
});
