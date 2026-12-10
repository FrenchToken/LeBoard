import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { BoardStore } from '../server/store';
import { ArtifactStore } from '../server/artifacts';
import { RoutineStageSettings } from '../server/routine-stage-settings';
import { randomUUID } from 'node:crypto';

test('course worker records its native identity before launch and keeps it after success or failure',()=>{
 const root=mkdtempSync(join(tmpdir(),'mb-course-launch-')),bin=join(root,'bin'),learning=join(root,'learning');
 try{
  mkdirSync(bin);mkdirSync(join(learning,'courses'),{recursive:true});
  writeFileSync(join(learning,'courses','synthetic.json'),JSON.stringify({schema:'master-board.course/1',id:'synthetic',title:'Synthetic course',goal:'A test goal',summary:'Synthetic data only.',concepts:[],sections:[{id:'s1',title:'Storage',summary:'Old storage summary.',conceptIds:[],artifactIds:['work-source']},{id:'s2',title:'Other',summary:'Untouched summary.',conceptIds:[],artifactIds:[]}],artifactIds:[],consolidation:null}));
  // A local fake CLI inspects the receipt at the native launch boundary. No model is called.
  writeFileSync(join(bin,'claude'),`#!${process.execPath}
const fs=require('node:fs');
const id=process.argv[process.argv.indexOf('--session-id')+1],model=process.argv[process.argv.indexOf('--model')+1],effort=process.argv[process.argv.indexOf('--effort')+1];
// The small reader (15/11): stream-json, a JSON schema, Haiku only. It answers for half the material and calls the rest unrelated.
if(process.argv[process.argv.indexOf('--output-format')+1]==='stream-json'){
 fs.appendFileSync(process.env.MASTER_BOARD_DATA_DIR+'/calls.log','reader\\n');
 if(model!=='claude-haiku-5-5'||!process.argv.includes('--json-schema')||['ANTHROPIC_API_KEY','ANTHROPIC_AUTH_TOKEN'].some(k=>process.env[k]))process.exit(22);
 let input='';process.stdin.on('data',b=>{input+=b;});process.stdin.on('end',()=>{
  const refs=JSON.parse(input.split('\\n').find(line=>line.startsWith('{"material":'))).material.map(m=>m.ref),half=Math.ceil(refs.length/2);
  const out={courses:[{courseId:'synthetic',digest:'Synthetic digest of the new material.',refs:refs.slice(0,half).map(ref=>({ref,conceptIds:[],sectionIds:[],note:'Adds a synthetic example.'}))}],unrelated:refs.slice(half)};
  console.log(JSON.stringify({type:'system',subtype:'init',session_id:id}));
  console.log(JSON.stringify({type:'result',is_error:false,session_id:id,modelUsage:{[model]:{outputTokens:10}},structured_output:out}));
 });
 return;
}
fs.appendFileSync(process.env.MASTER_BOARD_DATA_DIR+'/calls.log','claude\\n');
if(process.env.MB_FAKE_MODE==='configured'&&(model!=='claude-sonnet-5-5'||effort!=='low'))process.exit(16);
const file=fs.readdirSync('.').find(f=>/^\\d{4}-\\d{2}-\\d{2}\\.json$/.test(f));
const running=JSON.parse(fs.readFileSync(file,'utf8'));
if(!id||running.status!=='running'||running.nativeId!==id||running.stages?.consolidation?.promptChars!==undefined&&running.stages.consolidation.promptChars<=0)process.exit(15);
let prompt='';process.stdin.on('data',b=>{prompt+=b;});process.stdin.on('end',()=>{
 fs.writeFileSync(process.env.MASTER_BOARD_DATA_DIR+'/claude-prompt',prompt);
 const context=JSON.parse(prompt.split('\\n').find(line=>line.startsWith('{"courses":')));
 if(prompt.length>=16000)process.exit(23);
 if(context.material.mode==='direct'&&(context.material.documents.find(a=>a.ref==='artifact:work-source')?.origin!=='work'||context.material.documents.find(a=>a.ref==='artifact:external-source')?.origin!=='external'))process.exit(17);
 // The touched section's whole stored summary is sent; the untouched one is not.
 const stored=JSON.parse(fs.readFileSync(process.env.MB_COURSE_FILE,'utf8')).sections[0].summary;
 if(JSON.stringify(context.sectionTexts)!==JSON.stringify([{courseId:'synthetic',sectionId:'s1',summary:stored}]))process.exit(25);
 if(process.env.MB_FAKE_MODE==='reader'&&(context.material.mode!=='reader'||!context.material.courses[0]?.refs.length))process.exit(24);
 const mode=process.env.MB_FAKE_MODE;
 if(['limit-envelope','limit-exit','limit-message','limit-stderr','codex-failed'].includes(mode)){
   if(mode==='limit-stderr'){console.error('HTTP 429: private account detail');process.exitCode=1;return;}
   console.log(JSON.stringify({is_error:mode!=='limit-message',session_id:id,error:mode==='limit-envelope'?'rate_limit':undefined,result:"You've hit your weekly limit · resets 11pm (Europe/Paris)"}));
   if(mode==='limit-exit')process.exitCode=1;return;
 }
 if(mode==='provider-error'){console.error('HTTP 500: unavailable');process.exitCode=1;return;}
 const result={is_error:false,session_id:process.env.MB_FAKE_MODE==='mismatch'?'10000000-0000-4000-8000-000000000001':id,modelUsage:{[model]:{}},result:process.env.MB_FAKE_MODE==='invalid'?'bad-json':JSON.stringify({updates:mode==='patch'?[{courseId:'synthetic',links:[{artifactId:'external-source',conceptIds:[],sectionIds:[]}],newConcepts:[],evidence:[]}]:mode==='rewrite'||mode==='rewrite-refused'?[{courseId:'synthetic',links:[],newConcepts:[],evidence:[],replaceSummary:[{sectionId:mode==='rewrite'?'s1':'s2',summary:'Rewritten storage summary with the new work material.'}]}]:[],reminder:{courseId:'synthetic',artifactId:null,questionId:null,text:'Resume the synthetic course.'},notes:[]})};
 console.log(JSON.stringify(result));
});
`,{mode:0o700});
  writeFileSync(join(bin,'codex'),`#!${process.execPath}
const fs=require('node:fs'),path=require('node:path'),args=process.argv.slice(2),data=process.env.MASTER_BOARD_DATA_DIR;
fs.appendFileSync(data+'/calls.log','codex\\n');
if(args[args.indexOf('--model')+1]!=='gpt-6-luna'||!args.includes('model_reasoning_effort="medium"')||args[args.indexOf('--sandbox')+1]!=='read-only'||!args.includes('web_search="disabled"'))process.exit(18);
if(['OPENAI_API_KEY','CODEX_API_KEY','ANTHROPIC_API_KEY','ANTHROPIC_AUTH_TOKEN'].some(k=>process.env[k]))process.exit(19);
const file=fs.readdirSync(data+'/artifacts/evening').find(f=>/^\\d{4}-\\d{2}-\\d{2}\\.json$/.test(f)),running=JSON.parse(fs.readFileSync(data+'/artifacts/evening/'+file,'utf8'));
if(running.status!=='running'||running.provider!=='codex'||running.nativeId!==null||running.fallback?.reason!=='Claude limit reached'||!running.fallback?.nativeSessionId)process.exit(20);
let prompt='';process.stdin.on('data',b=>prompt+=b);process.stdin.on('end',()=>{
 if(prompt!=='[MASTER_BOARD_WORK_BRIEF]\\n'+fs.readFileSync(data+'/claude-prompt','utf8'))process.exit(21);
 if(process.env.MB_FAKE_MODE==='codex-failed'){console.log(JSON.stringify({type:'turn.failed',error:{message:'rate_limit'}}));process.exitCode=1;return;}
 fs.writeFileSync(args[args.indexOf('--output-last-message')+1],JSON.stringify({updates:[],reminder:{courseId:'synthetic',artifactId:null,questionId:null,text:'Resume the synthetic course.'},notes:[]}));
 console.log(JSON.stringify({type:'thread.started',thread_id:'20000000-0000-4000-8000-000000000002'}));
 console.log(JSON.stringify({type:'turn.completed'}));
});
`,{mode:0o700});
  // Since 15/11 a Claude limit is a recorded failure: no Codex fallback runs.
  const successes=['success','configured','reader','patch','rewrite'],limits=['limit-envelope','limit-exit','limit-message','limit-stderr'];
  for(const mode of [...successes,...limits,'invalid','mismatch','provider-error','rewrite-refused']){
   const dataDir=join(root,mode);mkdirSync(dataDir);
   writeFileSync(join(dataDir,'config.json'),JSON.stringify({sessionRoots:[],personal:{learningRoot:learning,memoryRoot:join(root,'memory')}}));
   const originBoard=new BoardStore(join(dataDir,'board.sqlite')),artifacts=new ArtifactStore(originBoard.db,{home:root,dataDir,demo:true,port:47831,config:{sessionRoots:[],personal:{learningRoot:learning}}});
   for(const kind of ['work','external'] as const)artifacts.register({schema:'master-board.artifact/1',id:kind+'-source',title:kind+' material',kind:'explanation',context:'study',origin:{kind},externalUrl:'https://example.org/'+kind,summary:'A synthetic consolidation candidate.',creator:null,links:[],conceptIds:['storage'],questions:[]});
   // Too much new material for one bounded pass: the small reader must prepare it first.
   if(mode==='reader')for(let i=0;i<60;i++)artifacts.register({schema:'master-board.artifact/1',id:'bulk-'+i,title:'Bulk material '+i,kind:'explanation',context:'study',origin:{kind:'external'},externalUrl:'https://example.org/bulk/'+i,summary:'Synthetic long summary. '.repeat(60),creator:null,links:[],conceptIds:[],questions:[]});
   originBoard.close();
   if(mode==='configured'){const board=new BoardStore(join(dataDir,'board.sqlite')),settings=new RoutineStageSettings(board.db),entry=settings.get('evening-course');settings.mutate('evening-course',{requestId:randomUUID(),expectedVersion:entry.version,stages:{...entry.stages,consolidation:{provider:'claude',model:'claude-sonnet-5-5',effort:'low'}},reason:'Synthetic selected course model'});board.close();}
   const result=spawnSync(process.execPath,['--import','tsx','scripts/course-evening.ts'],{env:{...process.env,HOME:root,PATH:bin,MASTER_BOARD_DATA_DIR:dataDir,MB_FAKE_MODE:mode,MB_COURSE_FILE:join(learning,'courses','synthetic.json')},encoding:'utf8',timeout:15000});
   assert.equal(result.status,successes.includes(mode)?0:1,result.stderr+'\n'+result.stdout);
   const dir=join(dataDir,'artifacts','evening'),file=readdirSync(dir).find(f=>/^\d{4}-\d{2}-\d{2}\.json$/.test(f))!;
   const receipt=JSON.parse(readFileSync(join(dir,file),'utf8'));
   assert.match(receipt.nativeId,/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
   assert.equal(receipt.status,successes.includes(mode)?'complete':'failed');
   assert.equal(readFileSync(join(dataDir,'calls.log'),'utf8'),mode==='reader'?'reader\nreader\nclaude\n':'claude\n','Codex is never called; the reader runs only for bulk material, in chunks');
   assert.equal(receipt.provider,'claude');assert.equal(receipt.fallback,undefined);
   if(limits.includes(mode)){assert.equal(receipt.code,'CLAUDE_PLAN_LIMIT_REACHED');assert.ok(!JSON.stringify(receipt).includes('resets 11pm'));}
   if(mode==='configured'){assert.equal(receipt.model,'claude-sonnet-5-5');assert.equal(receipt.effort,'low');assert.equal(receipt.stageSettingsVersion,2);assert.equal(receipt.inputCounts.courses,1);assert.equal(receipt.inputCounts.documents,2);assert.equal(receipt.readDocuments.length,2);}
   if(mode==='invalid'){assert.equal(receipt.code,'COURSE_INVALID_OUTPUT');assert.equal(receipt.reason,'The model returned an unreadable proposal.');}
   if(mode==='success'){assert.equal(receipt.material.mode,'direct');assert.equal(receipt.stages.reader,null);assert.equal(receipt.material.basis,'seven-days');assert.equal(receipt.material.documents.sent,2);assert.ok(receipt.stages.consolidation.promptChars>0&&receipt.stages.consolidation.promptChars<16000);}
   if(mode==='reader'){
    const m=receipt.material,r=receipt.stages.reader;
    assert.equal(m.mode,'reader');assert.equal(r.model,'claude-haiku-5-5');assert.equal(r.calls,2);assert.equal(r.nativeIds.length,2);assert.ok(r.inputChars>16000&&r.outputChars>0);
    assert.equal(m.documents.changed,62);assert.equal(m.documents.summarized+m.documents.omitted,62,'every changed document is summarized or listed as omitted');
    assert.ok(m.documents.summarized>0&&m.omitted.some((o:any)=>o.reason==='unrelated'));
    assert.ok(m.summaryChars>0&&m.promptChars<16000&&receipt.stages.consolidation.promptChars===m.promptChars);
   }
   if(mode==='rewrite'){
    const course=JSON.parse(readFileSync(join(learning,'courses','synthetic.json'),'utf8'));
    assert.equal(course.sections[0].summary,'Rewritten storage summary with the new work material.');assert.equal(course.sections[1].summary,'Untouched summary.');
    assert.deepEqual(receipt.material.sectionTexts,{touched:1,sent:['synthetic/s1'],deferred:[],chars:receipt.material.sectionTexts.chars,replaced:['synthetic/s1']});
   }
   if(mode==='rewrite-refused'){
    assert.equal(receipt.code,'COURSE_SUMMARY_NOT_SENT');assert.match(receipt.reason,/not given/);
    assert.equal(JSON.parse(readFileSync(join(learning,'courses','synthetic.json'),'utf8')).sections[1].summary,'Untouched summary.','an unsent section is never rewritten');
   }
   if(mode==='patch'){
    const course=JSON.parse(readFileSync(join(learning,'courses','synthetic.json'),'utf8'));
    assert.deepEqual(receipt.changedCourses,['synthetic']);
    assert.deepEqual(course.artifactIds,['external-source']);assert.equal(course.summary,'Synthetic data only.');assert.deepEqual(course.consolidation.sources,['artifact:external-source']);
   }
   if(mode==='mismatch')assert.equal(receipt.code,'COURSE_SESSION_MISMATCH');
   if(mode==='provider-error')assert.equal(receipt.code,'COURSE_MODEL_FAILED');
  }
 }finally{rmSync(root,{recursive:true,force:true});}
});
