import { legacyDisplayDefaults } from './board-display-settings';
import { configuredLearningRoot, configuredMemoryRoot } from './config';
import { wallTimeInstants } from '../shared/zoned-time';
import { routinesEn } from '../src/i18n/routines.en';
import { routinesFr } from '../src/i18n/routines.fr';
import { boardTimezone } from '../shared/board-settings';
import { newsJobOutcome } from './news-health';
import { workBriefJobOutcome } from './work-brief-health';
import { routineFallbackNotice } from './routine-stage-runner';
import { createHash } from 'node:crypto';
import { readdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'smol-toml';
import type { DatabaseSync } from 'node:sqlite';
import type { Runtime } from './config';
import type { PersonalAgentRuntime } from './personal-agent-runtime';
import type { WorkflowSettingsRegistry } from './workflow-settings';
import type { NewsStore } from './news-store';
import type { WorkBriefStore } from './work-brief-store';
import { nextScheduled } from './personal';
import { launchDailySchedule, nextDailySchedule } from './personal-today';
import { nextScheduledAt } from './workflow-schedule';
import { readerProblemReason, readerReceiptStatus } from './personal-reader-jobs';
import { sourceUrl } from './news-source-registry';
import { PRIVATE_ROUTINE, readWorkflowFile, readerBatchVisible, safeWorkflowText } from './workflow-safe';
import { ROUTINE_IDS, routinePagePath, type RoutineId, type RoutineDetail, type RoutineList, type RoutineRun, type RoutineExecution, type RoutineSource, type RoutineDocument, type RoutinePromptPart, type RoutineOutputLink } from '../shared/workflow-details';
import type { NewsEdition } from '../shared/news';
import type { WorkBriefEdition } from '../shared/work-brief';
import { RoutineStageSettings } from './routine-stage-settings';
import type { RoutineRunRecord, RoutineSchedule } from './calendar';
import type { RoutineCalendarOutcome } from '../shared/calendar';
import { newsReading, workReading, batchReading, documentReading, pipelineSettingsView, routineStages, publicRoutineUrl } from './routine-stage-view';

export class WorkflowDetailError extends Error {constructor(readonly code:string,readonly status:404|409=404){super(code);}}
export const ROUTINE_AUTOMATIONS={
  'morning-brief':'morning-intelligence-daily-edition','work-recall':'morning-work-recall',
  'evening-course':'master-board-cours-du-soir','teaching-review':'learning-revue-p-dagogique',
} as const;
const catalog:Record<RoutineId,{title:string;purpose:string}>={
  'morning-brief':{title:'Brief du matin',purpose:'Lire les sources IA choisies et préparer une édition sourcée pour le matin.'},
  'work-recall':{title:'Work recall',purpose:'Résumer le travail récent et retrouver les conversations à reprendre.'},
  'evening-course':{title:'Cours du soir',purpose:'Relier les cours enregistrés et préparer une prochaine action pédagogique.'},
  'teaching-review':{title:'Revue pédagogique',purpose:'Examiner les preuves de la semaine et corriger la méthode des assistants.'},
  'memory-consolidation':{title:'Consolidateur mémoire',purpose:'Consolider les nouvelles notes autorisées dans la mémoire partagée.'},
  watch:{title:'Veille',purpose:'Sélectionner les nouveautés techniques utiles au programme d’apprentissage.'},
  reader:{title:'Lecteur',purpose:'Extraire des observations sourcées des conversations filtrées et les remettre au Tuteur.'},
  coach:{title:'Coach',purpose:'Choisir les priorités et suivre les actions utiles aux objectifs professionnels d’Owner.'},
  tutor:{title:'Tuteur',purpose:'Organiser les cours, relire les tentatives et préparer les variantes de rétention.'},
  'feedback-review':{title:'Revue des retours',purpose:'Chaque soir, l’éditeur des skills lit les retours d’Owner, les groupe par cause et agit.'},
};
const date=(v:unknown)=>typeof v==='string'&&Number.isFinite(Date.parse(v))?v:null;
const str=(v:unknown,max=1000)=>typeof v==='string'?safeWorkflowText(v,max).markdown:null;
const hash=(v:string)=>createHash('sha256').update(v).digest('hex').slice(0,20);
const day=(at:string)=>new Intl.DateTimeFormat('en-CA',{timeZone:boardTimezone(),year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(at));
const list=(v:unknown):any[]=>Array.isArray(v)?v:[];
/** The Calendar's words for a run's outcome (#158). */
export const calendarOutcome=(v:RoutineRun['outcome']):RoutineCalendarOutcome=>v==='running'||v==='retrying'?'running':v==='complete'?'done':v==='partial'?'partial':v==='interrupted'?'stopped':v==='failed'?'failed':'unknown';
const outcome=(v:unknown):RoutineRun['outcome']=>v==='completed'?'complete':v==='resolved'?'unknown':['running','retrying','complete','partial','failed','interrupted','superseded'].includes(String(v))?v as RoutineRun['outcome']:'unknown';
const decodeXml=(v:string)=>v.replace(/&amp;/g,'&').replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&quot;/g,'"').replace(/&apos;/g,"'");
const appRoot=dirname(dirname(fileURLToPath(import.meta.url)));
function calendarText(rule:string|null):string|null{
  if(!rule)return null;const fields:Record<string,string>=Object.fromEntries(rule.replace(/^RRULE:/,'').split(';').map(p=>p.split('=')));
  const hour=Number(fields.BYHOUR),minute=Number(fields.BYMINUTE??0);
  if(Object.keys(fields).some(k=>!['FREQ','INTERVAL','BYHOUR','BYMINUTE','BYSECOND','BYDAY'].includes(k))||fields.BYSECOND&&fields.BYSECOND!=='0'||!['DAILY','WEEKLY'].includes(fields.FREQ)||!Number.isInteger(hour)||hour<0||hour>23||!Number.isInteger(minute)||minute<0||minute>59||fields.INTERVAL&&fields.INTERVAL!=='1')return 'Horaire natif non interprété.';
  const days:Record<string,string>={MO:'lundi',TU:'mardi',WE:'mercredi',TH:'jeudi',FR:'vendredi',SA:'samedi',SU:'dimanche'};
  const selected=fields.BYDAY?.split(',').map(d=>days[d]);if(selected?.some(d=>!d)||fields.FREQ==='WEEKLY'&&!selected)return 'Horaire natif non interprété.';
  return (selected?'Chaque '+selected.join(', '):'Chaque jour')+' à '+String(hour).padStart(2,'0')+':'+String(minute).padStart(2,'0');
}
function modelFromScript(text:string,provider:'codex'|'claude',stage:string):RoutineExecution{
  const models=[...text.matchAll(/['"]--model['"]\s*,\s*['"]([^'"]+)['"]|--model\s+([\w.-]+)/g)].map(m=>m[1]??m[2]);
  const model=models.find(m=>provider==='claude'?m.startsWith('claude-'):m.startsWith('gpt-'))??null;
  const effort=provider==='claude'?text.match(/['"]--effort['"]\s*,\s*['"]([^'"]+)['"]|--effort\s+(low|medium|high|xhigh|max)/)?.slice(1).find(Boolean)??null:text.match(/model_reasoning_effort=[\\'"]*([a-z]+)/)?.[1]??null;
  return {stage,provider,model,effort,basis:model?'script':'unknown'};
}
function literalPrompt(script:string){
  const shell=script.match(/(?:^|\n)prompt="((?:\\.|[^"\\])*)"/);if(shell)return shell[1].replace(/\\"/g,'"');
  const js=script.match(/const prompt='((?:\\.|[^'\\])*)';?\s*\+/);return js?js[1].replace(/\\(n|t|r|'|\\)/g,(_,c)=>({n:'\n',t:'\t',r:'\r',"'":"'",'\\':'\\'} as Record<string,string>)[c]):null;
}
function localStamp(value:string):string|null{
  if(!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value))return null;
  const matches = wallTimeInstants(value.slice(0,10), value.slice(11), boardTimezone());
  return matches.length === 1 ? matches[0] : null;
}
function journalSection(text:string,run:any){
  const clock = new Intl.DateTimeFormat('en-GB',{timeZone:boardTimezone(),hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(new Date(run.startedAt));
  const sections=text.split(/(?=^## )/m);
  const explicit=sections.filter(s=>s.includes(run.id)),timed=sections.filter(s=>new RegExp('^## '+clock+'\\b').test(s));
  return explicit.length===1?explicit[0]:timed.length===1?timed[0]:null;
}

/** Nine explicit routine adapters. Never enumerate arbitrary automation prompts or launchd jobs. */
export class WorkflowDetails {
  private learningRoot:string;private memoryRoot:string;
  /** #607: the evening review of his feedback, owned by the service (server/feedback-review.ts). */
  private feedbackReview:{enabled:()=>boolean;time:()=>string;runs:()=>RoutineRun[]}|null=null;
  setFeedbackReview(source:{enabled:()=>boolean;time:()=>string;runs:()=>RoutineRun[]}){this.feedbackReview=source;}
  constructor(private runtime:Runtime,private db:DatabaseSync,private settings:WorkflowSettingsRegistry,
    private agents:PersonalAgentRuntime,private news:NewsStore,private work:WorkBriefStore,private pipelineSettings=new RoutineStageSettings(db)){
    this.learningRoot=configuredLearningRoot(runtime);
    this.memoryRoot=configuredMemoryRoot(runtime);
  }
  private id(raw:string):RoutineId{if(!(ROUTINE_IDS as readonly string[]).includes(raw))throw new WorkflowDetailError('WORKFLOW_NOT_FOUND');return raw as RoutineId;}
  private rows(table:string,where='',args:(string|number)[]=[],limit=120):any[]{
    try{return this.db.prepare(`SELECT payload FROM ${table} ${where?'WHERE '+where:''} ORDER BY rowid DESC LIMIT ?`).all(...args,limit).flatMap(r=>{try{return [JSON.parse(r.payload as string)];}catch{return [];}});}catch{return [];}
  }
  private link(id:RoutineId,key:string,label:string,kind:RoutineOutputLink['kind']='document'):RoutineOutputLink{
    return {label,kind,href:`${routinePagePath(id)}?document=${encodeURIComponent(key)}`};
  }
  private async part(id:string,title:string,path:string,root:string,transform?:(s:string)=>string|null):Promise<RoutinePromptPart|null>{
    const file=await readWorkflowFile(path,root);if(!file)return null;const raw=transform?transform(file.text):file.text;if(raw===null)return null;
    return {id,title,sourceLabel:title,...safeWorkflowText(raw),truncated:file.truncated||raw.length>100000};
  }
  private editions(id:RoutineId){
    const news=id==='morning-brief',rows=news?[...this.rows('news_edition_attempts'),...this.rows('news_editions')]:[...this.rows('work_brief_attempts'),...this.rows('work_brief_editions')];
    const unique=new Map<string,any>();for(const e of rows)if(/^\d{4}-\d{2}-\d{2}$/.test(e.date)&&date(e.startedAt))unique.set(this.editionKey(e,news),e);
    return [...unique.entries()].sort((a,b)=>b[1].startedAt.localeCompare(a[1].startedAt));
  }
  private editionKey(e:any,news:boolean){return `edition-${e.date}-${news?e.attempt:hash(e.startedAt)}`;}
  private editionRuns(id:RoutineId):RoutineRun[]{
    return this.editions(id).slice(0,20).map(([key,e])=>({id:key,startedAt:date(e.startedAt),finishedAt:date(e.finishedAt),outcome:outcome(id==='morning-brief'?newsJobOutcome(e):workBriefJobOutcome(e)),cause:str(e.error)??list(e.runs).map(r=>routineFallbackNotice(r.fallback)).find(Boolean)??null,
      output:(id==='morning-brief'?e.brief:e.summary)?this.link(id,key,`Édition du ${e.date}`,id==='morning-brief'?'brief':'work-recall'):null,
      execution:id==='morning-brief'?list(e.runs).map(r=>({stage:str(r.role)??'Étape',provider:['codex','claude'].includes(r.provider)?r.provider:null,model:str(r.model),effort:str(r.effort),basis:'receipt' as const})):e.stageModels?Object.entries(e.stageModels).map(([id,s]:[string,any])=>({stage:id==='readers'?'Lecture':'Synthèse',provider:'codex' as const,model:str(s.model),effort:str(s.effort),basis:'receipt' as const})):[{stage:'Lecture et synthèse',provider:'codex',model:str(e.model),effort:str(e.effort),basis:'receipt'}]}));
  }
  private async datedFiles(dir:string,extension:string){
    try{return (await readdir(dir,{withFileTypes:true})).filter(e=>e.isFile()&&new RegExp('^\\d{4}-\\d{2}-\\d{2}(?:-[a-z0-9-]+)?\\.'+extension+'$').test(e.name)).map(e=>e.name).sort().reverse().slice(0,20);}catch{return [];}
  }
  private async fileRuns(id:RoutineId):Promise<RoutineRun[]>{
    if(id==='evening-course'){
      const dir=join(this.runtime.dataDir,'artifacts','evening'),runs:RoutineRun[]=[];
      for(const name of await this.datedFiles(dir,'json')){
        const f=await readWorkflowFile(join(dir,name),this.runtime.dataDir);if(!f)continue;let r:any;try{r=JSON.parse(f.text);}catch{continue;}
        if(r.kind!=='course-consolidation'||r.date!==name.slice(0,10))continue;
        runs.push({id:'course-'+r.date,startedAt:date(r.startedAt),finishedAt:date(r.finishedAt),outcome:outcome(r.status),cause:str(r.code??r.reason)??routineFallbackNotice(r.fallback),
          output:r.reminder||r.notes?.length?this.link(id,'course-'+r.date,'Consolidation du '+r.date):null,execution:[{stage:'Consolidation',provider:r.provider==='codex'?'codex':'claude',model:str(r.model),effort:str(r.effort),basis:'receipt'}]});
      }return runs;
    }
    const dir=join(this.learningRoot,id==='watch'?'veille':'reviews/teaching'),runs:RoutineRun[]=[];
    for(const name of await this.datedFiles(dir,'md')){const f=await readWorkflowFile(join(dir,name),this.learningRoot);if(!f)continue;
      const key='report-'+name.slice(0,-3);runs.push({id:key,startedAt:null,finishedAt:null,outcome:'unknown',cause:'Document disponible ; heures et résultat du processus non enregistrés.',output:this.link(id,key,`${id==='watch'?'Veille':'Revue'} du ${name.slice(0,10)}`),execution:[]});}
    if(id==='watch'){
      const log=await readWorkflowFile(join(this.runtime.home,'Library/Logs/learning-veille.log'),join(this.runtime.home,'Library/Logs'),{tail:true});
      if(log)for(const line of log.text.split('\n').reverse()){
        const m=line.match(/^(.*?) fin, code (\d+)$/);if(!m)continue;const at=date(m[1]);
        runs.unshift({id:'process-'+hash(line),startedAt:null,finishedAt:at,outcome:Number(m[2])===0?'complete':'failed',cause:Number(m[2])===0?null:'VEILLE_EXIT_'+m[2],output:null,execution:[]});if(runs.filter(r=>r.id.startsWith('process-')).length>=20)break;
      }
    }
    const order=(r:RoutineRun)=>r.finishedAt??(r.id.startsWith('report-')?r.id.slice(7,17)+'T00:00:00Z':'');
    return runs.sort((a,b)=>order(b).localeCompare(order(a))).slice(0,20);
  }
  private async memoryRuns():Promise<RoutineRun[]>{
    const file=await readWorkflowFile(join(this.memoryRoot,'.state/consolidate.log'),this.memoryRoot,{tail:true,limit:2000000});if(!file)return [];
    const runs:RoutineRun[]=[];let run:RoutineRun|null=null;
    for(const line of file.text.split('\n')){
      const m=line.match(/^(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}) (.*)$/);if(!m)continue;const at=localStamp(m[1]),message=m[2];
      if(/^(?:changed: \d+ file\(s\)|no change|abort:)/.test(message)){
        run={id:'memory-'+hash(m[1]+message.split(':')[0]),startedAt:at,finishedAt:null,outcome:'unknown',cause:null,output:null,execution:[]};runs.push(run);
        if(message==='no change'){run.outcome='complete';run.finishedAt=at;}
        if(message.startsWith('abort:')){run.outcome='failed';run.finishedAt=at;run.cause='MEMORY_PREPARATION_ABORTED';}
      }
      if(!run)continue;
      const exit=message.match(/^claude -p exit (\d+)$/);if(exit){run.finishedAt=at;if(Number(exit[1])){run.outcome='failed';run.cause='CLAUDE_EXIT_'+exit[1];}}
      if(message==='done'||message==='published'){run.outcome='complete';run.finishedAt=at;}
      if(/^publish FAILED|^done, publication pending/.test(message)){run.outcome='partial';run.finishedAt=at;run.cause='MEMORY_PUBLICATION_PENDING';}
    }return runs.reverse().slice(0,20);
  }
  async detail(raw:string):Promise<RoutineDetail>{
    const id=this.id(raw),now=new Date(),detail:RoutineDetail={id,...catalog[id],detailHref:routinePagePath(id),observedAt:now.toISOString(),
      schedule:{text:null,nextAt:null,timezone:boardTimezone(),basis:'unknown'},enabled:null,state:'unknown',execution:[],lastRun:null,
      prompt:{format:'markdown',available:false,parts:[]},runs:[],sources:{version:null,editable:false,reason:'Sources en lecture seule.',items:[]},
      settings:{editable:false,registryId:null,entry:null,reason:'Définition externe ; modification depuis le Board non qualifiée.'},warnings:[]};
    const parts:(RoutinePromptPart|null)[]=[];
    if(id==='feedback-review'){
      // #607: the Board queues one event to the Skills editor at 23:30; the editor's own session does the work.
      const source=this.feedbackReview,on=source?.enabled()??false,time=source?.time()??'23:30';
      detail.enabled=on;detail.state=on?'idle':'disabled';
      detail.schedule={text:time,nextAt:on?nextScheduledAt({kind:'daily',times:[time],timezone:boardTimezone(),onWake:false},now.getTime()):null,timezone:boardTimezone(),basis:'registry'};
      detail.execution=[{stage:'Éditeur des skills',provider:'claude',model:null,effort:null,basis:'registry'}];
      detail.runs=source?.runs()??[];
      if(detail.runs[0]?.outcome==='running')detail.state='running';
      parts.push(await this.part('role','Instructions de l’éditeur',join(this.learningRoot,'editor','CLAUDE.md'),this.learningRoot));
    }else if(id==='reader'||id==='coach'||id==='tutor'){
      const entry=this.settings.get(id);detail.settings={editable:true,registryId:id,entry,reason:null};detail.enabled=entry.settings.enabled;
      const s=entry.settings.schedule;detail.schedule={text:s.kind==='manual'?'À la demande':s.kind==='interval'?`Toutes les ${s.minutes} minutes${s.onWake?' ; rattrapage au réveil':''}`:s.times.join(', ')+(s.onWake?' ; rattrapage au réveil':''),nextAt:entry.settings.enabled?nextScheduledAt(s,now.getTime()):null,timezone:s.kind==='daily'?s.timezone:boardTimezone(),basis:'registry'};
      detail.execution=[{stage:catalog[id].title,provider:entry.settings.provider,model:entry.settings.model,effort:entry.settings.effort,basis:'registry'}];
      if(id==='reader'){
        const current=this.rows('personal_reader_jobs'),currentRuns=new Set(current.filter(r=>r.status==='running').map(r=>r.id+'@'+r.startedAt));
        const unique=new Map<string,any>();for(const r of [...this.rows('personal_reader_job_attempts'),...current])unique.set(r.id+'@'+r.startedAt,r);
        // Historical attempts are receipts, not current activity. Preserve them without inventing a live run.
        const jobs=[...unique.values()].sort((a,b)=>b.startedAt.localeCompare(a.startedAt)).slice(0,20).map(r=>r.status==='running'&&!currentRuns.has(r.id+'@'+r.startedAt)?{...r,status:'unknown'}:r);
        detail.state=!detail.enabled?'disabled':currentRuns.size?'running':'idle';
        detail.runs=jobs.map(r=>({id:r.id+'@'+r.startedAt,startedAt:date(r.startedAt),finishedAt:date(r.finishedAt),outcome:outcome(readerReceiptStatus(r)),cause:str(readerProblemReason(r)),output:this.link(id,'pass-'+Buffer.from(r.id+'@'+r.startedAt).toString('base64url'),'Bilan du passage'),execution:r.execution?[{stage:'Extraction',provider:'codex',model:str(r.execution.model),effort:str(r.execution.effort),basis:'receipt'}]:[]}));
        parts.push(await this.part('reader-prompt','Instructions de l’extracteur',join(appRoot,'server/reader-native.ts'),appRoot,literalPrompt));
        const inputRoots=['.claude/projects','.codex/sessions','.codex/archived_sessions'];
        detail.sources.items=inputRoots.map((path,i)=>({id:'reader-root-'+i,label:i?'Conversations Codex'+(i===2?' archivées':''):'Conversations Claude',kind:'folder',path:join(this.runtime.home,path),url:null,state:'configured',checkedAt:null,removable:false,note:'Recensement local ; seules les conversations autorisées et filtrées sont transmises au modèle.'}));
      }else{
        const snapshot=this.agents.snapshot(id);detail.state=snapshot.status==='manual'?'unknown':snapshot.status==='unavailable'?'unknown':snapshot.status;detail.enabled=snapshot.enabled;
        if(snapshot.retry&&snapshot.status==='idle')detail.state='retrying';
        detail.waitsForClaude=snapshot.waitsForClaude??null;
        detail.hold=snapshot.hold??null;
        detail.runs=snapshot.runs.slice(0,20).map(r=>({id:r.id,startedAt:r.startedAt,finishedAt:r.finishedAt,outcome:r.resolution==='heartbeat-replaced'?'superseded':outcome(r.status),cause:str(r.notice?.message??r.error),
          output:r.reply?this.link(id,'run-'+r.id,'Réponse et journal du passage'):null,execution:r.execution?[{stage:catalog[id].title,provider:'claude',model:r.execution.model,effort:r.execution.effort,basis:'receipt'}]:[]}));
        parts.push(await this.part('role','Instructions du rôle',join(this.learningRoot,id,'CLAUDE.md'),this.learningRoot));
      }
    }else if(id in ROUTINE_AUTOMATIONS){
      const automationId=ROUTINE_AUTOMATIONS[id as keyof typeof ROUTINE_AUTOMATIONS],root=join(this.runtime.home,'.codex','automations',automationId);
      const file=await readWorkflowFile(join(root,'automation.toml'),dirname(root),{direct:true});let config:any=null;
      if(file)try{config=parse(file.text);}catch{detail.warnings.push('Définition TOML illisible.');}
      if(config&&config.id===automationId){
        detail.enabled=config.status==='ACTIVE'?true:config.status==='PAUSED'?false:null;
        const rule=typeof config.rrule==='string'?config.rrule:null;detail.schedule={text:calendarText(rule),nextAt:detail.enabled&&rule?nextScheduled(rule,now,boardTimezone()):null,timezone:boardTimezone(),basis:'automation'};
        detail.execution.push({stage:'Déclencheur Codex',provider:'codex',model:str(config.model),effort:str(config.reasoning_effort),basis:'automation'});
        if(typeof config.prompt==='string')parts.push({id:'automation',title:'Instructions de l’automation',sourceLabel:'Automation Codex',...safeWorkflowText(config.prompt)});
      }else detail.warnings.push('Définition native absente ou identité non confirmée.');
      detail.state=detail.enabled===false?'disabled':'unknown';
      if(id==='teaching-review'){
        detail.settings.reason='Codex possède cette automation ; aucun adaptateur de modification conditionnelle et de retour arrière natif n’est qualifié.';
        parts.push(await this.part('method','Méthode de revue',join(this.learningRoot,'skills/review-learning-system/SKILL.md'),this.learningRoot));
      }else{
        detail.settings.reason='Le TOML déclenche un programme dont les modèles sont fixés séparément ; modifier le seul TOML ne modifierait pas ces modèles.';
        const path=id==='morning-brief'?'server/news-native.ts':id==='work-recall'?'server/work-brief-native.ts':'scripts/course-evening.ts';
        const source=await readWorkflowFile(join(appRoot,path),appRoot);
        if(source)detail.execution.push(...(id==='morning-brief'?[modelFromScript(source.text,'codex','Lecteurs'),modelFromScript(source.text,'claude','Synthèse')]:[modelFromScript(source.text,id==='work-recall'?'codex':'claude',id==='work-recall'?'Lecture et synthèse':'Consolidation')]));
      }
      detail.runs=id==='morning-brief'||id==='work-recall'?this.editionRuns(id):await this.fileRuns(id);
      if(detail.runs.some(r=>r.outcome==='running'))detail.state='running';
      if(id==='morning-brief'){
        detail.enabled=detail.enabled===false?false:this.news.preferences().enabled?detail.enabled:false;
        const config=this.news.sources.current(),latest=this.editions(id)[0]?.[1];detail.sources={version:config.version,editable:true,reason:null,items:config.items.map(s=>{
          const c=list(latest?.coverage).find(c=>c.sourceId===s.id);return {id:s.id,label:s.name,kind:s.feedUrl?'feed':'url',url:s.url,feedUrl:s.feedUrl,path:null,state:s.suspended?'suspended':c?.state??'not-read',checkedAt:date(c?.checkedAt),note:str(c?.reason??c?.note??s.note),removable:true,...(s.suspended?{suspended:s.suspended}:{})};
        })};
      }
      if(id==='work-recall'&&!this.work.settings().enabled){detail.enabled=false;detail.state='disabled';}
      if(id==='work-recall')detail.sources.items=['.claude/projects','.codex/sessions','.codex/archived_sessions'].map((path,i)=>({id:'work-root-'+i,label:i?'Conversations Codex'+(i===2?' archivées':''):'Conversations Claude',kind:'folder',url:null,path:join(this.runtime.home,path),state:'configured',checkedAt:null,note:'Racine du collecteur local ; aucune liste de conversations privées n’est exposée ici.',removable:false}));
      if(id==='evening-course'||id==='teaching-review')detail.sources.items=(id==='evening-course'?['courses','sessions']:['sessions','reviews/teaching']).map(path=>({id:'learning-'+hash(path),label:path==='courses'?'Cours enregistrés':path==='sessions'?'Preuves d’apprentissage':'Revues précédentes',kind:'folder',url:null,path:join(this.learningRoot,path),state:'configured',checkedAt:null,note:'Source déclarée dans les instructions du traitement.',removable:false}));
    }else{
      const watch=id==='watch',label=watch?'com.owner.veille':'com.owner.memory-consolidate',root=join(this.runtime.home,'Library/LaunchAgents');
      const plist=await readWorkflowFile(join(root,label+'.plist'),root,{direct:true}),scriptPath=watch?join(this.learningRoot,'bin/veille-local.sh'):join(this.memoryRoot,'bin/consolidate.sh'),scriptRoot=watch?this.learningRoot:this.memoryRoot;
      let script=await readWorkflowFile(scriptPath,scriptRoot);
      if(plist){const args=plist.text.match(/<key>ProgramArguments<\/key>\s*<array>([\s\S]*?)<\/array>/)?.[1]??'';
        if(![...args.matchAll(/<string>([^<]*)<\/string>/g)].some(m=>decodeXml(m[1])===scriptPath)){script=null;detail.warnings.push('Le plist ne pointe pas vers le programme autorisé ; instructions non exposées.');}}
      if(plist){const daily=launchDailySchedule(plist.text),seconds=plist.text.match(/<key>StartInterval<\/key>\s*<integer>(\d+)<\/integer>/)?.[1];
        detail.schedule={text:seconds?`Toutes les ${seconds} secondes`:daily.length?daily.join(', '):null,nextAt:daily.length?nextDailySchedule(daily,now,nextScheduled):null,timezone:boardTimezone(),basis:'launchd'};
        detail.enabled=/<key>Disabled<\/key>\s*<true/.test(plist.text)?false:null;
        detail.warnings.push('Le plist décrit l’horaire ; son chargement par launchd n’est pas attesté par ce fichier.');
      }
      if(script)detail.execution=[modelFromScript(script.text,'claude','Traitement natif')];
      if(watch){
        if(script)parts.push(await this.part('watch-prompt','Instructions de la veille',scriptPath,scriptRoot,literalPrompt));
        if(script?.text.includes('.claude/skills/veille/SKILL.md'))parts.push(await this.part('watch-method','Procédure et sources de veille',join(this.learningRoot,'.claude/skills/veille/SKILL.md'),this.learningRoot));
        const sourcesText=parts.filter(Boolean).map(p=>p!.markdown).join('\n'),urls=new Set<string>();
        for(const line of sourcesText.split('\n'))if(!PRIVATE_ROUTINE.test(line))for(const m of line.matchAll(/https:\/\/[^\s`"'<>()[\]{}]+/g))try{urls.add(sourceUrl(m[0].replace(/[.,;]$/,'')));}catch{/* A templated URL is not an observed source address. */}
        detail.sources.items=[...urls].map(url=>({id:'watch-'+hash(url),label:new URL(url).hostname,kind:/rss|feed|atom/.test(url)?'feed':'url',url,path:null,state:'defined',checkedAt:null,note:'Source citée dans la procédure réellement appelée ; état de lecture non qualifié.',removable:false}));
        detail.runs=await this.fileRuns(id);
      }else{
        if(script?.text.includes('bin/prompt.md'))parts.push(await this.part('consolidation','Instructions de consolidation',join(this.memoryRoot,'bin/prompt.md'),this.memoryRoot));
        detail.runs=await this.memoryRuns();
      }
    }
    detail.prompt.parts=parts.filter((p):p is RoutinePromptPart=>p!==null);detail.prompt.available=detail.prompt.parts.length>0;
    if(detail.enabled===false&&detail.state!=='running')detail.state='disabled';
    let latest:any=null;
    const editions=id==='morning-brief'||id==='work-recall'?new Map(this.editions(id)):null;
    const readerRuns=id==='reader'?new Map([...this.rows('personal_reader_job_attempts'),...this.rows('personal_reader_jobs')].map(r=>[r.id+'@'+r.startedAt,r])):null;
    for(const run of detail.runs){
      let raw:any=null,reading:{read:import('../shared/workflow-details').RoutineRead|null;readReason:string|null}={read:null,readReason:'Ce passage ne conserve pas de liste structurée de ses lectures.'};
      if(editions){raw=editions.get(run.id);
        if(id==='morning-brief'){let sources=null;try{if(raw?.sourcesVersion)sources=this.news.sources.at(raw.sourcesVersion);}catch{}
          reading=newsReading(raw,sources);
        }else reading=workReading(raw,this.runtime);
      }else if(readerRuns){raw=readerRuns.get(run.id);const batches=[];
        for(const batchId of list(raw?.batchIds).slice(0,200))if(typeof batchId==='string'){
          const b=this.db.prepare("SELECT id,state,json_array_length(payload,'$.observations') observations,json_extract(payload,'$.observations') metadata FROM personal_reader_batches WHERE id=?").get(batchId) as any;
          if(b)batches.push({id:b.id,state:b.state,observations:b.observations,visible:readerBatchVisible(b.id,b.metadata)});
        }reading=batchReading(raw,batches);
      }else if(id==='evening-course'){
        const f=await readWorkflowFile(join(this.runtime.dataDir,'artifacts/evening',run.id.slice(7)+'.json'),this.runtime.dataDir);
        if(f)try{raw=JSON.parse(f.text);}catch{}
        reading=documentReading(raw);
      }
      Object.assign(run,reading);if(run===detail.runs[0])latest=raw;
    }
    detail.stageSettings=pipelineSettingsView(detail,this.pipelineSettings);
    detail.stages=routineStages(detail,latest);
    if(!detail.prompt.available)detail.warnings.push('Instructions indisponibles ; aucune instruction de remplacement n’est inventée.');
    if(detail.stageSettings){
      detail.settings.reason='Les modèles des exécuteurs se règlent par étape ; le déclencheur TOML conserve son réglage natif.';
      const labels:Record<string,string>=id==='morning-brief'?{readers:'Lecteurs',synthesis:'Synthèse'}:id==='work-recall'?{readers:'Lecture',synthesis:'Lecture et synthèse'}:{readers:'Lecture',consolidation:'Consolidation'};
      detail.execution=[...detail.execution.filter(s=>s.stage==='Déclencheur Codex'),...Object.entries(detail.stageSettings.stages).map(([stage,s])=>({stage:labels[stage],provider:s.provider,model:s.model,effort:s.effort,basis:'registry' as const}))];
    }
    detail.sources.items=detail.sources.items.filter(s=>!PRIVATE_ROUTINE.test(JSON.stringify([s.label,s.path,s.url,s.feedUrl]))).flatMap(s=>{
      if(s.kind==='folder')return [s];const url=publicRoutineUrl(s.url),feedUrl=publicRoutineUrl(s.feedUrl);return url||feedUrl?[{...s,url:url??feedUrl,feedUrl}]:[];
    });
    const keys = {'morning-brief':'brief','work-recall':'recall','evening-course':'evening','teaching-review':'review','memory-consolidation':'memory',watch:'watch',reader:'reader',coach:'coach',tutor:'tutor','feedback-review':'feedback'} as const;
    const key = keys[id];
    detail.text = {en:{title:routinesEn.name[key],purpose:routinesEn.what[key]},fr:{title:routinesFr.name[key],purpose:routinesFr.what[key]}};
    detail.lastRun=detail.runs[0]??null;
    return detail;
  }
  private async defined(id: RoutineId): Promise<boolean> {
    if (legacyDisplayDefaults(this.runtime.config)) return true;
    // #607: listed once the Skills editor role exists (a new installation has none, so it shows no routine).
    if (id === 'feedback-review') return this.feedbackReview !== null && this.agents.hasRole('editor');
    if (id === 'reader' || id === 'coach' || id === 'tutor') {
      const entry = this.settings.get(id);
      if (entry.settings.enabled || entry.version > 1) return true;
      if (id === 'reader') return this.runtime.config.personal?.reader !== undefined;
      return Boolean(await readWorkflowFile(join(this.learningRoot, id, 'CLAUDE.md'), this.learningRoot));
    }
    if (id in ROUTINE_AUTOMATIONS) {
      const name = ROUTINE_AUTOMATIONS[id as keyof typeof ROUTINE_AUTOMATIONS], root = join(this.runtime.home, '.codex', 'automations');
      const file = await readWorkflowFile(join(root, name, 'automation.toml'), root, {direct:true});
      if (!file) return false;
      try { return parse(file.text).id === name; } catch { return false; }
    }
    const root = join(this.runtime.home, 'Library/LaunchAgents'), label = id === 'watch' ? 'com.owner.veille' : 'com.owner.memory-consolidate';
    return Boolean(await readWorkflowFile(join(root, label + '.plist'), root, {direct:true}));
  }
  private listCache:{at:number;promise:Promise<RoutineList>}|null=null;
  invalidateList(){this.listCache=null;}
  list():Promise<RoutineList>{
    const now=Date.now();
    if(this.listCache&&now-this.listCache.at<15_000)return this.listCache.promise;
    const entry:{at:number;promise:Promise<RoutineList>}={at:now,promise:null as unknown as Promise<RoutineList>};
    entry.promise=this.buildList().catch(err=>{if(this.listCache===entry)this.listCache=null;throw err;});
    this.listCache=entry;
    return entry.promise;
  }
  private async buildList():Promise<RoutineList>{
    const defined = await Promise.all(ROUTINE_IDS.map(async id => await this.defined(id) ? id : null));
    const details=await Promise.all(defined.filter((id):id is RoutineId=>id!==null).map(id=>this.detail(id)));
    const routines=details.map(({prompt,runs,sources,settings,warnings,observedAt,...summary})=>({...summary,
      recentRuns:runs.slice(0,7).map(r=>({id:r.id,startedAt:r.startedAt,at:r.finishedAt??r.startedAt??r.id.match(/\d{4}-\d{2}-\d{2}/)?.[0]??null,outcome:r.outcome,document:r.output!==null}))}));
    const text=(value:string)=>({en:value,fr:value});
    return {observedAt:new Date().toISOString(),demo:this.runtime.demo,sources:[],routines,coverage:[{en:'Only defined routines are listed. Schedules and observed runs are separate.',fr:'Seules les routines définies sont listées. Les horaires et les passages observés sont distincts.'}],
      workflows:routines.map(r=>({id:r.id,title:{en:r.text?.en.title??r.title,fr:r.text?.fr.title??r.title},purpose:{en:r.text?.en.purpose??r.purpose,fr:r.text?.fr.purpose??r.purpose},scheduler:r.schedule.basis,enabled:r.enabled,schedule:r.schedule.text,nextAt:r.schedule.nextAt,
        lastRun:{at:r.lastRun?.finishedAt??r.lastRun?.startedAt??null,outcome:r.lastRun&&['complete','partial','failed','running'].includes(r.lastRun.outcome)?r.lastRun.outcome as 'complete'|'partial'|'failed'|'running':'unknown',detail:text(r.lastRun?.cause??'')},prerequisites:text('Consulter le détail de cette routine.'),sourceIds:[],stages:[],edges:[]}))};
  }
  /** Calendar projection reads the same allowlisted definitions, without loading prompts or run logs. */
  async calendarSchedules(): Promise<RoutineSchedule[]> {
    const schedules: RoutineSchedule[] = [];
    for (const [id, name] of Object.entries(ROUTINE_AUTOMATIONS)) {
      if (id === 'morning-brief' && !this.news.preferences().enabled || id === 'work-recall' && !this.work.settings().enabled) continue;
      const root = join(this.runtime.home, '.codex', 'automations');
      const file = await readWorkflowFile(join(root, name, 'automation.toml'), root, { direct: true });
      if (!file) continue;
      try {
        const config = parse(file.text);
        if (config.id === name && config.status === 'ACTIVE' && typeof config.rrule === 'string') schedules.push({ id, title: catalog[id as RoutineId].title, rules: [config.rrule], timezone: boardTimezone(), ...(typeof config.created_at==='number'?{activeSince:new Date(config.created_at).toISOString()}:{}) });
      } catch { /* Invalid definitions never acquire an invented time. */ }
    }
    for (const id of ['reader', 'coach', 'tutor'] as const) {
      const entry = this.settings.get(id), schedule = entry.settings.schedule;
      if (entry.settings.enabled && schedule.kind === 'daily') schedules.push({ id, title: catalog[id].title, timezone: schedule.timezone, activeSince:this.settings.history(id).changes.at(-1)?.at??entry.updatedAt,
        rules: schedule.times.map(time => `FREQ=DAILY;BYHOUR=${Number(time.slice(0, 2))};BYMINUTE=${Number(time.slice(3))}`) });
    }
    // The two launchd jobs of the night (#158): their plist's daily times, never an interval or a guessed time.
    for (const [id, label] of [['watch', 'com.owner.veille'], ['memory-consolidation', 'com.owner.memory-consolidate']] as const) {
      const root = join(this.runtime.home, 'Library/LaunchAgents'), plist = await readWorkflowFile(join(root, label + '.plist'), root, { direct: true });
      if (!plist || /<key>Disabled<\/key>\s*<true/.test(plist.text)) continue;
      const times = launchDailySchedule(plist.text).filter(time => /^\d{2}:\d{2}$/.test(time));
      if (times.length) schedules.push({ id, title: catalog[id].title, timezone: boardTimezone(), rules: times.map(time => `FREQ=DAILY;BYHOUR=${Number(time.slice(0, 2))};BYMINUTE=${Number(time.slice(3))}`) });
    }
    return schedules;
  }
  private runsCache: { at: number; value: Promise<RoutineRunRecord[]> } | null = null;
  /**
   * Run records for the Calendar (#158), from the same adapters as the routine pages, cached for a minute: the
   * Calendar and Today read often, the receipts change rarely. A Coach or Tutor run counts only when it answers
   * a scheduled daily slot (its heartbeat event); a conversation turn is not a routine run.
   */
  calendarRuns(now = Date.now()): Promise<RoutineRunRecord[]> {
    if (this.runsCache && now - this.runsCache.at < 60_000) return this.runsCache.value;
    const value = this.readCalendarRuns().catch(() => { this.runsCache = null; return [] as RoutineRunRecord[]; });
    this.runsCache = { at: now, value };
    return value;
  }
  private async readCalendarRuns(): Promise<RoutineRunRecord[]> {
    const records: RoutineRunRecord[] = [];
    for (const id of ['morning-brief', 'work-recall', 'evening-course', 'teaching-review', 'memory-consolidation', 'watch', 'reader'] as const) {
      let detail: RoutineDetail;
      try { detail = await this.detail(id); } catch { continue; }
      for (const run of detail.runs) records.push({ routineId: id, name: catalog[id].title, runId: run.id, startedAt: run.startedAt, finishedAt: run.finishedAt,
        day: run.id.match(/\d{4}-\d{2}-\d{2}/)?.[0] ?? null, outcome: calendarOutcome(run.outcome), outputUrl: run.output?.href ?? detail.detailHref, cause: run.cause });
    }
    for (const role of ['coach', 'tutor'] as const) {
      const rows = this.db.prepare(`SELECT r.payload FROM personal_agent_runs r WHERE r.role=? AND EXISTS(SELECT 1 FROM personal_agent_events e WHERE e.run_id=r.id AND e.type='heartbeat' AND e.dedupe_key LIKE 'daily:%') ORDER BY r.rowid DESC LIMIT 60`).all(role) as { payload: string }[];
      for (const row of rows) {
        const run = JSON.parse(row.payload);
        records.push({ routineId: role, name: catalog[role].title, runId: run.id, startedAt: date(run.startedAt), finishedAt: date(run.finishedAt), outcome: calendarOutcome(run.status === 'completed' ? 'complete' : outcome(run.status)),
          outputUrl: run.reply ? `${routinePagePath(role)}?document=run-${run.id}` : routinePagePath(role), cause: str(run.error), showUnmatched: false });
      }
    }
    return records;
  }
  async document(raw:string,key:string):Promise<RoutineDocument>{
    const id=this.id(raw);if(key.length>400||!/^[a-zA-Z0-9_-]+$/.test(key))throw new WorkflowDetailError('WORKFLOW_DOCUMENT_NOT_FOUND');
    let markdown:string|null=null,title=catalog[id].title;
    if((id==='morning-brief'||id==='work-recall')&&key.startsWith('edition-')){
      const e=this.editions(id).find(([k])=>k===key)?.[1];if(e&&(id==='morning-brief'?e.brief:e.summary)){title+=` · ${e.date}`;
        if(id==='morning-brief'){const n=e as NewsEdition,notice=list(n.runs).map(r=>routineFallbackNotice(r.fallback)).find(Boolean);markdown='# '+title+'\n\n'+(notice?notice+'\n\n':'')+(n.brief?.lede.fr??'')+'\n\n'+list(n.brief?.stories).map(s=>'## '+s.headline.fr+'\n\n'+s.whatChanged.fr+'\n\n'+s.whyItMatters.fr+'\n\n'+s.nextStep.fr).join('\n\n');}
        else{const w=e as WorkBriefEdition;markdown='# '+title+'\n\n'+(w.summary?.fr??'')+'\n\n'+list(w.topics).map(t=>'## '+t.title.fr+'\n\n'+list(t.outcomes).map(o=>'- '+o.fr).join('\n')+'\n\n'+t.nextStep.fr).join('\n\n');}
      }
    }else if((id==='coach'||id==='tutor')&&/^run-[a-f0-9-]{36}$/.test(key)){
      const run=this.rows('personal_agent_runs','role=? AND id=?',[id,key.slice(4)],1)[0];if(run?.reply){
        markdown=run.reply;title+=' · '+run.startedAt;
        const d=date(run.startedAt);if(d){const f=await readWorkflowFile(join(this.learningRoot,id,'journal',day(d)+'.md'),this.learningRoot);const section=f?journalSection(f.text,run):null;if(section)markdown+='\n\n'+section;}
      }
    }else if((id==='watch'||id==='teaching-review')&&/^report-\d{4}-\d{2}-\d{2}(?:-[a-z0-9-]+)?$/.test(key)){
      const path=join(this.learningRoot,id==='watch'?'veille':'reviews/teaching',key.slice(7)+'.md');markdown=(await readWorkflowFile(path,this.learningRoot))?.text??null;title+=' · '+key.slice(7,17);
    }else if(id==='evening-course'&&/^course-\d{4}-\d{2}-\d{2}$/.test(key)){
      const file=await readWorkflowFile(join(this.runtime.dataDir,'artifacts/evening',key.slice(7)+'.json'),this.runtime.dataDir);
      if(file)try{const r=JSON.parse(file.text);if(r.kind==='course-consolidation'&&r.date===key.slice(7)){title+=' · '+r.date;const notice=routineFallbackNotice(r.fallback);markdown='# '+title+'\n\n'+(notice?notice+'\n\n':'')+(r.reminder?.text??'')+'\n\n'+list(r.notes).map(n=>'- '+n).join('\n');}}catch{/* Not a qualified receipt. */}
    }else if(id==='reader'&&key.startsWith('pass-')){
      const identity=Buffer.from(key.slice(5),'base64url').toString('utf8'),sep=identity.lastIndexOf('@'),runId=identity.slice(0,sep),at=identity.slice(sep+1);
      const run=[...this.rows('personal_reader_jobs','id=?',[runId],1),...this.rows('personal_reader_job_attempts','id=? AND started_at=?',[runId,at],1)].find(r=>r.startedAt===at);
      if(run){markdown=`# Bilan du Lecteur\n\n- Résultat : ${run.status}\n- Lots remis : ${run.deliveredBatches??'inconnu'}\n- Lots en attente : ${run.pendingBatches??'inconnu'}\n- Observations : ${run.observations??'inconnu'}\n- Cause : ${run.error??run.batchErrors?.[0]?.error??'aucune enregistrée'}\n`;
        // Old receipts have no batch identities; never assign unrelated batches by date or proximity.
        for(const batchId of list(run.batchIds))if(typeof batchId==='string'){const b=this.rows('personal_reader_batches','id=?',[batchId],1)[0];if(b?.observations?.length)markdown+=`\n[Observations du lot](/workflows/reader?document=batch-${Buffer.from(batchId).toString('base64url')})\n`;}
      }
    }else if(id==='reader'&&key.startsWith('batch-')){
      const batchId=Buffer.from(key.slice(6),'base64url').toString('utf8'),batch=this.rows('personal_reader_batches','id=?',[batchId],1)[0];
      // A private or hidden batch is not found, as in the run's own list of batches.
      if(batch?.observations&&readerBatchVisible(batchId,JSON.stringify(batch.observations))){title='Observations du Lecteur';markdown='# '+title+'\n\n'+list(batch.observations).map(o=>'## '+o.nature+'\n\n'+o.text+'\n\n'+list(o.sources).map(s=>`- ${s.provider} · message ${s.messageIndex} · ${s.at}`).join('\n')).join('\n\n');}
    }
    if(markdown===null)throw new WorkflowDetailError('WORKFLOW_DOCUMENT_NOT_FOUND');
    return {routineId:id,id:key,title,format:'markdown',...safeWorkflowText(markdown)};
  }
}
