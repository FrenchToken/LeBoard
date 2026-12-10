import { boardTimezone } from '../shared/board-settings';
/** One bounded consolidation run through the user's native subscriptions. */
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync, existsSync, unlinkSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { boardJobDirectory } from '../server/board-jobs';
import { admitWorker, finishWorker } from '../server/install-hold';
import { z } from 'zod';
import { loadRuntime } from '../server/config';
import { BoardStore } from '../server/store';
import { ArtifactStore, CourseSchema, hashArtifact } from '../server/artifacts';
import { PageStore } from '../server/page-store';
import { PersonalProjection } from '../server/personal';
import { PIPELINE_DEFAULTS, RoutineStageSettings } from '../server/routine-stage-settings';
import { WORK_MODEL_TIMEOUT_MS, workModel } from '../server/work-brief-native';
import { claudeLimitResponse, claudeStageError, runRoutineStage, subscriptionStageEnv } from '../server/routine-stage-runner';
import type { RoutineStageFallback, RoutineStageModel } from '../shared/workflow-details';
import type { CourseDocument } from '../shared/artifacts';
import { admitScheduledInput } from '../server/scheduled-reader-policy';
import { loadSkillStage } from '../server/skill-stage';
import { ClaudeStageError, claudeStageArgs, claudeStageEnv, runClaudeStage } from '../server/claude-stage';
import { WorkflowSupervisor, defaultProcessAlive } from '../server/workflow-supervisor';
import {
  applyCoursePatch, compactCourses, consolidationBaseline, consolidationPrompt, ConsolidationOutputSchema, CourseReaderSchema, courseFailureReason,
  materialBudget, materialReceipt, parseReaderOutput, SECTION_TEXT_BUDGET, planConsolidation, prepareSummary, readerPrompts, sectionKey, selectDelta, selectSectionTexts, touchedSections,
  type CourseReaderOutput, type MaterialDocument, type MaterialEvidence, type PreparedSummary, type TouchedSection,
} from '../server/course-consolidation-input';

const runtime=loadRuntime(),db=new BoardStore(join(runtime.dataDir,'board.sqlite')),store=new ArtifactStore(db.db,runtime);
// #418: the day comes from the slot (`--slot`, the Board's catch-up) or from now, once; never read again from the clock.
const args=process.argv.slice(2),slotAt=args.indexOf('--slot'),date=slotAt>=0?args[slotAt+1]:new Intl.DateTimeFormat('en-CA',{timeZone:boardTimezone()}).format(new Date());
const dir=boardJobDirectory(runtime.dataDir,'course-evening'),receipt=join(dir,date+'.json'),lock=join(dir,'.run.lock');
const stamp=()=>new Date().toISOString();
const persist=(value:unknown)=>{const temp=receipt+'.pending';writeFileSync(temp,JSON.stringify(value,null,2)+'\n',{mode:0o600});renameSync(temp,receipt);};
class ReaderError extends Error{}

/** One small-model reader call. No tools, no settings, no memory; the subscription login only. */
async function readMaterial(selected:RoutineStageModel,prompt:string,index:number,onSession:(id:string)=>void):Promise<CourseReaderOutput>{
  try{
    if(selected.provider==='codex')return parseReaderOutput(await workModel(join(dir,'runs',date,'reader-'+index),prompt,CourseReaderSchema,onSession,undefined,selected,'bulk-reader'));
    const sessionId=randomUUID(),json=z.toJSONSchema(CourseReaderSchema);delete json.$schema;onSession(sessionId);
    const result=await runClaudeStage({args:claudeStageArgs({model:selected.model,effort:selected.effort,sessionId,jsonSchema:JSON.stringify(json)}),prompt,cwd:dir,model:selected.model,timeoutMs:300_000,env:claudeStageEnv()});
    return parseReaderOutput(result.value);
  }catch(error){
    if(error instanceof ClaudeStageError)throw new ReaderError(error.code==='CLAUDE_PLAN_LIMIT_REACHED'?error.code:error.code==='CLAUDE_TIMEOUT'?'COURSE_READER_TIMEOUT':'COURSE_READER_FAILED');
    if(error instanceof z.ZodError||error instanceof SyntaxError)throw new ReaderError('COURSE_READER_INVALID_OUTPUT');
    if(error instanceof Error&&['ROUTINE_BULK_MODEL_REFUSED','CLAUDE_PLAN_LIMIT_REACHED'].includes(error.message))throw error;
    throw new ReaderError('COURSE_READER_FAILED');
  }
}

async function run(){
  mkdirSync(dir,{recursive:true,mode:0o700});
  // #418: the first act of a run: admitted in one transaction with the install hold (server/install-hold.ts), once per
  // slot. Held, taken or expired: nothing else runs. A held slot stays untaken; the Board runs it later (worker-slots.ts).
  if(!args.includes('status')&&!args.includes('--preview')){
    const admission=admitWorker(db.db,{routine:'evening-course',day:date,explicit:args.includes('--retry'),timezone:boardTimezone()});
    if(admission!=='admitted'){console.log(JSON.stringify({kind:'course-consolidation',date,status:admission==='held'?'held-by-install':admission==='taken'?'slot-already-taken':'slot-expired'}));return;}
  }
  if(existsSync(receipt)&&!args.includes('--retry')&&!args.includes('--preview')&&!args.includes('status')){const old=JSON.parse(readFileSync(receipt,'utf8'));if(old.kind==='course-consolidation'){console.log(JSON.stringify(old));return;}}
  if(args.includes('status')){console.log(JSON.stringify(existsSync(receipt)?JSON.parse(readFileSync(receipt,'utf8')):{date,status:'not-started'}));return;}
  const snapshot=store.courses(),artifacts=store.list();
  // A course may cite a published Artifacts page, not only a registered document (Tutor, 05/11: kubernetes-llm-serving).
  // The pages it cites are known sources too; before this, a plain rerun failed with COURSE_UNKNOWN_SOURCE.
  const cited=new Set(snapshot.courses.flatMap(c=>[...c.artifactIds,...c.sections.flatMap(s=>s.artifactIds),...c.concepts.flatMap(k=>k.artifactIds)]));
  const pages=new PageStore(runtime.dataDir).list().filter(p=>cited.has(p.id)&&!artifacts.some(a=>a.id===p.id));
  if(!snapshot.courses.length){const value={kind:'course-consolidation',date,status:'not-started',reason:'No consolidated course is registered.'};console.log(JSON.stringify(value));return;}
  const stageSettings=new RoutineStageSettings(db.db).get('evening-course'),selection=stageSettings.stages.consolidation;
  const readerSelection=stageSettings.stages.readers??PIPELINE_DEFAULTS['evening-course'].readers;
  const selected=snapshot.courses.slice(0,8);
  // Reuse the existing bounded learning reader, including work learned outside the Board.
  const learning=await new PersonalProjection({...runtime,demo:false},db.db).learning();
  const allDocuments:MaterialDocument[]=[
    ...artifacts.map(a=>({ref:'artifact:'+a.id,id:a.id,title:a.title,page:false,origin:a.origin?.kind??null,courseId:a.courseId,conceptIds:a.conceptIds,summary:a.summary,changedAt:a.registeredAt,href:'/bibliotheque/'+encodeURIComponent(a.id)})),
    ...pages.map(p=>({ref:'artifact:'+p.id,id:p.id,title:p.title,page:true,origin:(p.origin as {kind?:string}|null)?.kind??null,courseId:null,conceptIds:[],summary:p.summary??'',changedAt:p.updatedAt,href:'/artifacts/'+encodeURIComponent(p.id)})),
  ];
  const allEvidence:MaterialEvidence[]=learning.evidence.map(e=>({ref:'evidence:'+e.id,id:e.id,at:e.at,title:e.title,skillIds:e.skillIds,result:e.result??null,assistance:e.assistance??null}));
  // Only what is new or changed since the last successful consolidation, plus what it deferred; the last 7 days without one.
  const baseline=consolidationBaseline(dir),delta=selectDelta(allDocuments,allEvidence,baseline);
  // The stored documents, not the accepted-path projection: patches and summary rewrites apply to these.
  // A source that cannot be read again sends no section text; its patch fails the revision check later.
  const storedCourses=new Map(selected.map(c=>{try{const doc=CourseSchema.parse(JSON.parse(readFileSync(c.source,'utf8'))) as CourseDocument;return [c.id,hashArtifact(doc)===c.revision?doc:null] as const;}catch{return [c.id,null] as const;}}));
  const storedDocs=[...storedCourses.values()].filter((d):d is CourseDocument=>d!==null);
  const courses=compactCourses(selected.map(c=>{const doc=storedCourses.get(c.id);return doc?{...c,concepts:doc.concepts,sections:doc.sections}:c;}));
  const deferredSections:TouchedSection[]=baseline.deferredSections.map(key=>{const [courseId,sectionId]=key.split('/');return {courseId,sectionId,at:''};});
  let sections=selectSectionTexts(storedDocs,touchedSections(storedDocs,delta.documents,deferredSections));
  const skill=await loadSkillStage(runtime,'cours');
  const plan=planConsolidation(courses,delta.documents,delta.evidence,sections.texts,skill);
  const coverage={scope:'Registered courses (compact), documents and learning-journal evidence metadata new or changed since the last successful consolidation. No raw conversation collection.',problems:snapshot.problems,limitedCourses:snapshot.courses.length>selected.length,
    hiddenCourseNodes:courses.reduce((n,c)=>n+(c.hidden?.concepts??0)+(c.hidden?.sections??0),0),
    journal:{changed:delta.evidence.length,total:learning.evidence.length,unavailableSources:learning.sources.filter(s=>!s.available).map(s=>({label:s.label,reason:s.warning}))}};
  if(args.includes('--preview')){console.log(JSON.stringify({baseline:{since:baseline.since,basis:baseline.basis,deferred:baseline.deferred.length},mode:plan.mode,skill:skill.receipt,courses,sectionTexts:{sent:sections.texts.length,deferred:sections.deferred.length,chars:sections.chars},documents:delta.documents.length,evidence:delta.evidence.length,promptChars:plan.mode==='direct'?plan.prompt.length:null,coverage},null,2));return;}
  // Clean up any legacy static `.run.lock` left behind by an older process that crashed.
  if(existsSync(lock)){
    try{const legacy=JSON.parse(readFileSync(lock,'utf8'));if(!Number.isSafeInteger(legacy.pid)||!defaultProcessAlive(legacy.pid))unlinkSync(lock);}catch{try{unlinkSync(lock);}catch{}}
  }
  const supervisor=new WorkflowSupervisor(db.db);
  const lease=supervisor.leases.acquire('workflow:evening-course','evening-course',{ttlMs:15*60_000,meta:{date}});
  if(!lease.acquired)throw new Error('COURSE_RUN_BUSY');
  const stopHeartbeat=supervisor.leases.startHeartbeat('workflow:evening-course',lease.lease.holderId,15*60_000);
  const reapedStaleLock=lease.reapedStale;
  const inputCounts={courses:courses.length,documents:delta.documents.length,evidence:delta.evidence.length};
  const readDocuments=delta.documents.map(d=>({id:d.id,title:d.title,href:d.href}));
  const registered={documents:allDocuments.length,evidence:allEvidence.length};
  const startedAt=stamp();let nativeId:string|null=randomUUID();const actualSelection=selection,fallback:RoutineStageFallback|undefined=undefined;
  let prepared:PreparedSummary|null=null,promptChars=0;
  const reader={...readerSelection,calls:0,nativeIds:[] as string[],inputChars:0,outputChars:0};
  const replaced:string[]=[];
  const material=()=>materialReceipt({baseline,mode:plan.mode,registered,documents:delta.documents,evidence:delta.evidence,prepared,promptChars,sections,replaced});
  const stages=()=>({reader:plan.mode==='reader'?reader:null,consolidation:{...selection,nativeId,promptChars,skill:skill.receipt}});
  const running=()=>persist({kind:'course-consolidation',date,status:'running',startedAt,nativeId,...actualSelection,fallback,stageSettingsVersion:stageSettings.version,skill:skill.receipt,inputCounts,readDocuments,material:material(),stages:stages(),coverage});
  running();
  const changed:string[]=[];
  try{
    let prompt:string;
    if(plan.mode==='direct')prompt=plan.prompt;
    else{
      // Too much new material for one bounded pass: the small model condenses it first. Never escalated to a strong reader.
      admitScheduledInput(readerSelection,'bulk-reader','');
      const readerInputs=readerPrompts(courses,delta.documents,delta.evidence,materialBudget(courses,undefined,skill)-SECTION_TEXT_BUDGET),outputs:CourseReaderOutput[]=[];
      for(const [i,input] of readerInputs.entries()){
        reader.calls++;reader.inputChars+=input.length;
        const output=await readMaterial(readerSelection,input,i,id=>{reader.nativeIds.push(id);running();});
        reader.outputChars+=JSON.stringify(output).length;outputs.push(output);running();
      }
      // Sections the reader proposes are touched too; their summaries are chosen before the material is packed.
      const at=new Map([...delta.documents.map(d=>[d.ref,d.changedAt] as const),...delta.evidence.map(e=>[e.ref,e.at] as const)]);
      const proposed=outputs.flatMap(o=>o.courses.flatMap(c=>c.refs.flatMap(r=>r.sectionIds.map(sectionId=>({courseId:c.courseId,sectionId,at:at.get(r.ref)??''})))));
      sections=selectSectionTexts(storedDocs,touchedSections(storedDocs,delta.documents,[...deferredSections,...proposed]));
      prepared=prepareSummary(outputs,courses,[...delta.documents.map(d=>d.ref),...delta.evidence.map(e=>e.ref)],materialBudget(courses,sections.texts,skill));
      prompt=consolidationPrompt(courses,prepared.material,sections.texts,skill);
    }
    promptChars=prompt.length;running();
    admitScheduledInput(selection,'prepared-summary',prompt,skill.chars);
    const proposal=await runRoutineStage(selection,async selected=>{
      if(selected.provider==='codex')return workModel(join(dir,'runs',date,'codex'),prompt,ConsolidationOutputSchema,id=>{nativeId=id;running();},undefined,selected,'prepared-summary',WORK_MODEL_TIMEOUT_MS,{receipt:skill.receipt,chars:skill.chars});
      const env:NodeJS.ProcessEnv={...subscriptionStageEnv(),CLAUDE_CODE_DISABLE_CLAUDE_MDS:'1',CLAUDE_CODE_DISABLE_AUTO_MEMORY:'1',CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC:'1'};
      delete env.CLAUDE_CODE_SIMPLE;
      const output=await new Promise<string>((resolve,reject)=>{
        const child=spawn('claude',['-p','--session-id',nativeId!,'--model',selected.model,'--effort',selected.effort,'--restricted','--safe-mode','--strict-mcp-config','--mcp-config','{"mcpServers":{}}','--setting-sources','','--tools','','--allowedTools','','--settings','{"disableAllHooks":true,"autoMemoryEnabled":false,"permissions":{"defaultMode":"dontAsk"}}','--output-format','json'],{cwd:dir,env,stdio:['pipe','pipe','pipe']});
        let text='',stderr='';const timer=setTimeout(()=>{child.kill('SIGTERM');reject(new Error('COURSE_MODEL_TIMEOUT'));},240000);
        child.stdout.on('data',b=>{text+=b;if(text.length>2_000_000){clearTimeout(timer);child.kill('SIGTERM');reject(new Error('COURSE_RESULT_TOO_LARGE'));}});
        child.stderr.on('data',b=>{stderr=(stderr+b.toString()).slice(-16000);});
        child.on('error',()=>{clearTimeout(timer);reject(new Error('COURSE_PROVIDER_UNAVAILABLE'));});child.on('close',code=>{clearTimeout(timer);code===0?resolve(text):reject(claudeStageError('COURSE_MODEL_FAILED',[text,stderr]));});child.stdin.on('error',()=>{});child.stdin.end(prompt);
      });
      const native=JSON.parse(output);
      if(claudeLimitResponse(native))throw new Error('CLAUDE_PLAN_LIMIT_REACHED');
      if(native.is_error||!native.modelUsage?.[selected.model])throw new Error('COURSE_MODEL_UNCONFIRMED');
      if(native.session_id!==nativeId)throw new Error('COURSE_SESSION_MISMATCH');
      return ConsolidationOutputSchema.parse(JSON.parse(native.result.trim().replace(/^```(?:json)?\s*/,'').replace(/\s*```$/,'')));
    });
    if(new Set(proposal.updates.map(c=>c.courseId)).size!==proposal.updates.length)throw new Error('COURSE_DUPLICATE_UPDATE');
    const known={artifacts:new Set([...artifacts.map(a=>a.id),...pages.map(p=>p.id)]),
      sources:new Set([...artifacts.map(a=>'artifact:'+a.id),...pages.map(p=>'artifact:'+p.id),...allEvidence.map(e=>e.ref),...selected.flatMap(c=>c.consolidation?.sources??[])]),
      sentSections:new Set(sections.texts.map(t=>sectionKey(t.courseId,t.sectionId)))};
    const at=stamp(),note=proposal.notes.join('\n').slice(0,3000)||'Reviewed existing course connections.',writes:{doc:CourseDocument;revision:string}[]=[];
    // Every patch is checked on the stored document before any write; the model never rewrites what it was not given.
    for(const patch of proposal.updates){
      const prior=selected.find(c=>c.id===patch.courseId);if(!prior)throw new Error('COURSE_UNKNOWN_UPDATE');
      const stored=CourseSchema.parse(JSON.parse(readFileSync(prior.source,'utf8'))) as CourseDocument; // Read again: the course may have changed during the run.
      if(hashArtifact(stored)!==prior.revision||store.course(prior.id).revision!==prior.revision)throw new Error('COURSE_REVISION_CONFLICT');
      const doc=applyCoursePatch(stored,patch,known,{at,note});
      if(doc){writes.push({doc:CourseSchema.parse(doc) as CourseDocument,revision:prior.revision});for(const edit of patch.replaceSummary)if(stored.sections.find(s=>s.id===edit.sectionId)?.summary!==edit.summary)replaced.push(sectionKey(prior.id,edit.sectionId));}
    }
    const reminder=proposal.reminder,c=selected.find(c=>c.id===reminder.courseId);if(!c)throw new Error('COURSE_UNKNOWN_REMINDER');
    if(reminder.questionId&&!c.next.some(n=>n.artifactId===reminder.artifactId&&n.questionId===reminder.questionId))throw new Error('COURSE_UNKNOWN_QUESTION');
    if(reminder.artifactId&&!c.artifacts.some(a=>a.id===reminder.artifactId))throw new Error('COURSE_UNKNOWN_ARTIFACT');
    for(const write of writes){store.putCourse(write.doc,write.revision);changed.push(write.doc.id);}
    const result={kind:'course-consolidation',date,status:snapshot.problems.length?'partial':'complete',startedAt,finishedAt:stamp(),...actualSelection,fallback,stageSettingsVersion:stageSettings.version,skill:skill.receipt,inputCounts,readDocuments,nativeId,
      changedCourses:changed,reminder:{...reminder,url:`http://127.0.0.1:${runtime.port}/${reminder.artifactId?'bibliotheque/'+reminder.artifactId:'cours/'+reminder.courseId}`},notes:proposal.notes,material:material(),stages:stages(),coverage};
    persist(result);writeFileSync(join(runtime.dataDir,'artifacts','evening.json'),JSON.stringify({...snapshot.evening,lastRun:result.finishedAt})+'\n',{mode:0o600});
    supervisor.recordExternalRun({workflowId:'evening-course',runKey:`evening-course:${date}`,status:reapedStaleLock?'recovered':'ok',provider:actualSelection.provider,model:actualSelection.model,startedAt,finishedAt:result.finishedAt,reapedStaleLock});
    console.log(JSON.stringify(result,null,2));
  }catch(error){
    const code=error instanceof ReaderError?error.message:error instanceof z.ZodError||error instanceof SyntaxError?'COURSE_INVALID_OUTPUT':error instanceof Error?error.message:'COURSE_FAILED';
    const finishedAt=stamp();
    const result={kind:'course-consolidation',date,status:changed.length?'partial':'failed',changedCourses:changed,startedAt,finishedAt,nativeId,...actualSelection,fallback,stageSettingsVersion:stageSettings.version,skill:skill.receipt,inputCounts,readDocuments,code,reason:courseFailureReason(code),material:material(),stages:stages(),coverage};
    persist(result);
    supervisor.recordExternalRun({workflowId:'evening-course',runKey:`evening-course:${date}`,status:'failed',provider:actualSelection.provider,model:actualSelection.model,startedAt,finishedAt,reapedStaleLock,stage:'consolidation',command:'scripts/course-evening.ts',error});
    console.log(JSON.stringify(result));process.exitCode=1;
  }
  finally{stopHeartbeat();supervisor.leases.release('workflow:evening-course',lease.lease.holderId);}
}
run().catch(e=>{console.error(e.message);process.exitCode=1;}).finally(()=>{finishWorker(db.db);db.close();});
