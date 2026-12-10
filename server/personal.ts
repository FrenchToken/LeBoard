import { tagBoardJobs } from './board-jobs';
import { configuredLearningRoot, configuredMemoryRoot } from './config';
import { boardTimezone } from '../shared/board-settings';
import { readFile, readdir, realpath, stat, open } from 'node:fs/promises';
import { constants } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, resolve, relative, isAbsolute, dirname } from 'node:path';
import { parse } from 'smol-toml';
import type { DatabaseSync } from 'node:sqlite';
import type { Runtime } from './config';
import type { AgentSession } from '../shared/contracts';
import type { LearningAction, LearningEvidence, LearningSkill, LearningSnapshot, PersonalSource, PersonalText, TodayAction, WorkflowDefinition, WorkflowStage, WorkflowsSnapshot } from '../shared/personal';
import { COACH_LAUNCH_LABEL, readToday, launchDailySchedule, nextDailySchedule, projectToday } from './personal-today';
import { TodayActionError, TodayActionUpdateSchema, updateTodayAction } from './today-action';
import { FocusProjection } from './focus';

const t=(en:string,fr:string):PersonalText=>({en,fr});
const text=(v:unknown,max=1000)=>typeof v==='string'?v.slice(0,max):'';
const list=(v:unknown):any[]=>Array.isArray(v)?v:[];
const date=(v:unknown):string|null=>typeof v==='string'&&Number.isFinite(Date.parse(v))?v:null;
const keys=(v:unknown):any[]=>v&&typeof v==='object'?Object.values(v):[];
const safeName=(name:string)=>!name.startsWith('.')&&!name.includes('/')&&!name.includes('\\');
export class PersonalError extends Error {constructor(readonly code:string,readonly status:404|409=404){super(code);}}
interface SourceFile {source:PersonalSource;text:string;root:string}
function blocks(content:string,kind:string):any[]{
  const out:any[]=[];const expression=new RegExp('```'+kind+'[ \\t]*\\r?\\n([\\s\\S]*?)\\r?\\n```','g');
  for(const match of content.matchAll(expression))for(const line of match[1].split('\n')){try{const v=JSON.parse(line);if(v&&typeof v==='object')out.push(v);}catch{/* Invalid lines are reported by the canonical validator, never graded here. */}}
  return out;
}
export function parseSkills(content:string,sourceId:string):LearningSkill[]{
  const skills:LearningSkill[]=[];
  // The registry declares its unmeasured values as estimates. An evidence event does not override it.
  const estimates=/estimations?.{0,100}(pas des mesures|non confirm|not measured)|niveaux.{0,100}estimations?/is.test(content);
  for(const line of content.split('\n')){
    if(!line.trim().startsWith('|'))continue;const cells=line.split('|').slice(1,-1).map(v=>v.trim());
    const id=cells[0]?.match(/`([a-z][\w-]*:[a-z][\w-]*)`/)?.[1];if(!id||skills.some(s=>s.id===id))continue;
    const levelCell=cells[2]??'',unknown=/non évalu|unassessed|not assessed|inconnu/i.test(levelCell);
    const value=unknown?null:levelCell.match(/^([0-4])(?:\s|$)/)?.[1];const level=value===null||value===undefined?null:Number(value);
    const explicitlyAssessed=/(?:^|\s)(?:mesuré|évalué|assessed|verified)(?:\s|$|\()/i.test(levelCell)&&!/non évalu|not assessed|estimated/i.test(levelCell);
    skills.push({id,label:(cells[1]??id).replace(/\*\*/g,''),category:id.split(':')[0],level,
      assessment:level===null?'unassessed':explicitlyAssessed?'assessed':estimates||!/évalu|assess/i.test(levelCell)?'estimated':'unassessed',sourceId,evidenceIds:[],note:levelCell||null});
  }
  return skills;
}
export function evidenceFrom(content:string,sourceId:string):LearningEvidence[]{
  return blocks(content,'evidence').filter(v=>v.v===1&&text(v.id)&&date(v.at)&&text(v.item)&&['none','docs','hint','solution','unknown'].includes(v.assistance)&&['pass','partial','fail'].includes(v.result)).map(v=>({
    id:v.id,at:v.at,skillIds:[...new Set([...(typeof v.item==='string'&&v.item.startsWith('skill:')?[v.item.slice(6)]:[]),...list(v.skills).filter(x=>typeof x==='string')])],
    title:text(v.titre||v.title||v.item,300),kind:text(v.kind,80),result:text(v.result,100),assistance:text(v.assistance,100),sourceId,proof:typeof v.proof==='string'?v.proof.slice(0,700):null,
  }));
}
/** The supported scheduler subset is explicit; an unsupported rule has no invented next time. */
export function nextScheduled(rule:string,now:Date,zone:string):string|null{
  const attrs=Object.fromEntries(rule.replace(/^RRULE:/,'').split(';').map(s=>s.split('=')));
  if(!['DAILY','WEEKLY'].includes(attrs.FREQ)||attrs.INTERVAL&&attrs.INTERVAL!=='1'||Object.keys(attrs).some(k=>!['FREQ','INTERVAL','BYHOUR','BYMINUTE','BYSECOND','BYDAY','UNTIL'].includes(k)))return null;
  const hour=Number(attrs.BYHOUR),minute=Number(attrs.BYMINUTE??0),second=Number(attrs.BYSECOND??0);
  if(!Number.isInteger(hour)||hour<0||hour>23||!Number.isInteger(minute)||minute<0||minute>59||second!==0)return null;
  const wanted=attrs.BYDAY?.split(',');if(attrs.FREQ==='WEEKLY'&&!wanted)return null;
  const dayNames:Record<string,string>={Mon:'MO',Tue:'TU',Wed:'WE',Thu:'TH',Fri:'FR',Sat:'SA',Sun:'SU'};
  const formatter = new Intl.DateTimeFormat('en-GB',{timeZone:zone,hourCycle:'h23',weekday:'short',hour:'2-digit',minute:'2-digit'});
  const until=attrs.UNTIL?.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/);
  const upper=until?Date.parse(`${until[1]}-${until[2]}-${until[3]}T${until[4]}:${until[5]}:${until[6]}Z`):Infinity;
  for(let ms=Math.ceil((now.getTime()+1)/60_000)*60_000;ms<=Math.min(upper,now.getTime()+8*86400_000);ms+=60_000){
    const parts=Object.fromEntries(formatter.formatToParts(ms).map(p=>[p.type,p.value]));
    if(Number(parts.hour)===hour&&Number(parts.minute)===minute&&(!wanted||wanted.includes(dayNames[parts.weekday])))return new Date(ms).toISOString();
  }
  return null;
}
export class PersonalProjection {
  private workflowReader:(()=>Promise<WorkflowsSnapshot>)|null=null;
  setWorkflowReader(reader:()=>Promise<WorkflowsSnapshot>){this.workflowReader=reader;}
  private files=new Map<string,SourceFile>();private learningCache:{at:number;value:Promise<LearningSnapshot>}|null=null;
  private workflowsCache:{at:number;value:Promise<WorkflowsSnapshot>}|null=null;
  private learningRoot:string;private memoryRoot:string;
  /** The Coach's projects.json next to today.json (Focus, #156): the same safe read, lock and kept marks. */
  readonly focus:FocusProjection;
  constructor(private runtime:Runtime,private db:DatabaseSync){
    db.exec('CREATE TABLE IF NOT EXISTS today_action_marks(id TEXT PRIMARY KEY,at TEXT NOT NULL)');
    this.learningRoot=resolve(configuredLearningRoot(runtime));
    this.memoryRoot=resolve(configuredMemoryRoot(runtime));
    this.focus=new FocusProjection(this.learningRoot,db,(path,label,root)=>this.file(path,label,root),runtime.demo);
  }
  private async file(path:string,label:string,root=dirname(path),limit=2*1024*1024):Promise<SourceFile>{
    const id=createHash('sha256').update(path).digest('hex').slice(0,24),readAt=new Date().toISOString();
    const source:PersonalSource={id,label,path,available:false,modifiedAt:null,readAt,warning:null};let body='';
    try{
      const [canonicalRoot,canonicalFile]=await Promise.all([realpath(root),realpath(path)]),rel=relative(canonicalRoot,canonicalFile);
      if(rel.startsWith('..')||isAbsolute(rel))throw Error('SOURCE_OUTSIDE_ROOT');
      const info=await stat(canonicalFile);if(!info.isFile()||info.size>limit)throw Error('SOURCE_SIZE_LIMIT');
      body=await readFile(canonicalFile,'utf8');source.available=true;source.modifiedAt=info.mtime.toISOString();
    }catch(error){source.warning=(error as NodeJS.ErrnoException).code==='ENOENT'?'SOURCE_MISSING':error instanceof Error&&error.message.startsWith('SOURCE_')?error.message:'SOURCE_UNAVAILABLE';}
    const record={source,text:body,root};this.files.set(id,record);return record;
  }
  async source(id:string){if(!/^[a-f0-9]{24}$/.test(id))throw new PersonalError('SOURCE_NOT_FOUND');
    if(this.runtime.demo&&id==='a'.repeat(24))return {source:demoLearning().sources[0],text:'# Synthetic learning source\n\nThis is demo data.\n\nPython: level 2/4, estimated. One practice attempt with a hint.\nAgent systems: level 2/4, assessed.\nEvaluation: not assessed.\n\nNo real learner record or native conversation is included.',truncated:false};
    const previous=this.files.get(id);if(!previous)throw new PersonalError('SOURCE_NOT_FOUND');
    const record=await this.file(previous.source.path,previous.source.label,previous.root);if(!record.source.available)throw new PersonalError('SOURCE_UNAVAILABLE');
    return {source:record.source,text:record.text.slice(0,100_000),truncated:record.text.length>100_000};
  }
  learning():Promise<LearningSnapshot>{if(!this.learningCache||Date.now()-this.learningCache.at>15_000)this.learningCache={at:Date.now(),value:this.readLearning()};return this.learningCache.value;}
  async setTodayAction(id:string,raw:unknown){
    const input=TodayActionUpdateSchema.parse(raw);
    if(!id||id.length>160)throw new TodayActionError('TODAY_ACTION_NOT_FOUND',404);
    if(this.runtime.demo)throw new TodayActionError('TODAY_ACTION_UNAVAILABLE',503);
    const file=await this.file(join(this.learningRoot,'coach','today.json'),'Coach dated actions',this.learningRoot);
    if(!file.source.available)throw new TodayActionError('TODAY_ACTION_UNAVAILABLE',503);
    const action=projectToday(file).find(item=>item.id===id);
    if(file.source.warning)throw new TodayActionError('TODAY_ACTION_UNAVAILABLE',503);
    if(!action)throw new TodayActionError('TODAY_ACTION_NOT_FOUND',404);
    const result=await updateTodayAction(this.learningRoot,id,input);
    if(input.state==='done')this.db.prepare('INSERT OR REPLACE INTO today_action_marks VALUES (?,?)').run(id,new Date().toISOString());
    else this.db.prepare('DELETE FROM today_action_marks WHERE id=?').run(id);
    this.learningCache=null;this.workflowsCache=null;
    return result;
  }
  /**
   * Owner's `done` outlives a stale write. A Coach turn that read today.json before his click can write the action back to
   * `open` (Astra's replay, 1/11). Only he reopens an action: the mark is kept here, the file is repaired through the same
   * locked helper, and if the helper is busy the view still shows his answer and the next read tries again.
   */
  private async keepMarks(actions:TodayAction[]):Promise<TodayAction[]>{
    const marks=new Set((this.db.prepare('SELECT id FROM today_action_marks').all() as {id:string}[]).map(row=>row.id));
    if(!marks.size)return actions;
    let revision=actions[0]?.revision;
    const kept:TodayAction[]=[];
    for(const action of actions){
      if(!marks.has(action.id)||action.state==='done'){kept.push(action);continue;}
      try{revision=(await updateTodayAction(this.learningRoot,action.id,{state:'done',expectedRevision:revision!})).revision;}catch{/* The next read repairs it. */}
      kept.push({...action,state:'done'});
    }
    return kept.map(action=>({...action,revision}));
  }
  private async readLearning():Promise<LearningSnapshot>{
    if(this.runtime.demo)return demoLearning();
    const now=new Date().toISOString(),sources:PersonalSource[]=[];
    const read=async(path:string,label:string,root=this.learningRoot,limit?:number)=>{const r=await this.file(path,label,root,limit);sources.push(r.source);return r;};
    const [plan,parcours,competences,trial]=await Promise.all([
      read(join(this.learningRoot,'PLAN.md'),'Learning plan'),read(join(this.learningRoot,'parcours.toml'),'Prepared learning actions'),
      read(join(this.learningRoot,'competences.md'),'Skill registry'),read(join(this.learningRoot,'trial','slots.json'),'Current learning trial')]);
    let p:any={};try{p=parse(parcours.text);}catch{parcours.source.warning='INVALID_TOML';}
    const skills=parseSkills(competences.text,competences.source.id),evidence:LearningEvidence[]=[],checkpoints:LearningSnapshot['checkpoints']=[],actions:LearningAction[]=[];
    const notices:LearningSnapshot['notices']=[];
    const sessionRoot=join(this.learningRoot,'sessions');const discovered:string[]=[];const directories=[{path:sessionRoot,depth:0}];
    while(directories.length&&discovered.length<1000){const directory=directories.shift()!;
      try{for(const entry of await readdir(directory.path,{withFileTypes:true})){
        if(!safeName(entry.name))continue;const path=join(directory.path,entry.name);
        if(entry.isDirectory()&&directory.depth<4)directories.push({path,depth:directory.depth+1});
        else if(entry.isFile()&&entry.name.endsWith('.md'))discovered.push(path);
        if(discovered.length>=1000)break;
      }}catch{/* Missing is a source limitation, not an empty learning history. */}
    }
    const dated=await Promise.all(discovered.map(async path=>({path,modified:await stat(path).then(s=>s.mtimeMs,()=>0)})));
    const names=dated.sort((a,b)=>b.modified-a.modified||a.path.localeCompare(b.path)).map(f=>f.path);
    if(names.length>300)notices.push({code:'LEARNING_HISTORY_BOUNDED',text:t('The latest 300 session files are included.','Les 300 derniers journaux de séance sont inclus.'),sourceIds:[]});
    const records=await Promise.all(names.slice(0,300).map(path=>read(path,`Session · ${relative(sessionRoot,path)}`)));
    const unique=new Set<string>(),slices=new Map<string,any>();
    for(const record of records){
      for(const e of evidenceFrom(record.text,record.source.id))if(!unique.has(e.id)){unique.add(e.id);evidence.push(e);}
      for(const s of blocks(record.text,'learning-slice'))if(s.v===1&&text(s.id)&&text(s.skill)&&date(s.at)){
        const previous=slices.get(s.id);if(!previous||Date.parse(s.at)>Date.parse(previous.at))slices.set(s.id,{...s,sourceId:record.source.id});
      }
    }
    evidence.sort((a,b)=>b.at.localeCompare(a.at));
    for(const skill of skills)skill.evidenceIds=evidence.filter(e=>e.skillIds.includes(skill.id)).map(e=>e.id);
    for(const s of slices.values())if(['awaiting_attempt','awaiting_variant'].includes(s.status))checkpoints.push({id:s.id,skillId:s.skill,status:s.status,next:text(s.next,500),sourceId:s.sourceId,
      sessionIds:list(s.sources).flatMap(r=>['codex','claude'].includes(r.provider)&&/^[a-f0-9-]{36}$/i.test(r.session_id)?[`${r.provider}:${r.session_id}`]:[])});
    try{
      const slots=JSON.parse(trial.text)?.slots??{};
      for(const [day,value] of Object.entries(slots)){
        const v=value as any;if(!/^\d{4}-\d{2}-\d{2}$/.test(day)||!text(v.title))continue;
        actions.push({id:`trial-${day}`,title:text(v.title,500),date:day,status:v.to_prepare?'to-prepare':'prepared',detail:text(v.file)||null,sourceId:trial.source.id,skillIds:[],sessionIds:[]});
      }
    }catch{/* A missing trial is distinct from completed work. */}
    for(const session of list(p.seances))for(const a of list(session.actions))if(text(a.titre))actions.push({id:text(a.id)||`action-${actions.length}`,title:text(a.titre,500),detail:text(a.detail)||null,date:date(a.reportee_au)||date(a.date),status:text(a.statut)||'unknown',sourceId:parcours.source.id,skillIds:list(a.skills).filter(x=>typeof x==='string'),sessionIds:[]});
    const daily=new Map<string,LearningSnapshot['daily'][number]>();
    const parisDay = () => new Intl.DateTimeFormat('en-CA',{timeZone:boardTimezone()});
    for(const e of evidence){const day=parisDay().format(new Date(e.at)),row=daily.get(day)??{date:day,attempts:0,independentAttempts:0,skillIds:[]};row.attempts++;if(e.assistance==='none')row.independentAttempts++;row.skillIds=[...new Set([...row.skillIds,...e.skillIds])];daily.set(day,row);}
    let memoryMap:LearningSnapshot['memoryMap']={available:false,concepts:0,learned:0,seen:0,difficulties:0,staging:false,sourceId:null};
    const mapPath=this.runtime.config.personal?.learningMap;
    if(mapPath){const map=await read(resolve(mapPath),'Conversation learning map',dirname(resolve(mapPath)));memoryMap.sourceId=map.source.id;
      try{const d=JSON.parse(map.text),totals=d.totaux??{},statuses=totals.statuts??{};memoryMap={available:true,concepts:Number(totals.concepts??keys(d.concepts).length),learned:Number(statuses.appris??0),seen:Number(statuses.vu??0),difficulties:Number(statuses.difficulte??0),staging:!resolve(mapPath).startsWith(this.learningRoot+'/'),sourceId:map.source.id};}catch{/* Unavailable maps are never treated as measured skill levels. */}
    }
    if(!plan.source.available||!competences.source.available)notices.push({code:'LEARNING_SOURCES_MISSING',text:t('Some canonical learning sources are unavailable.','Certaines sources canoniques du learning sont indisponibles.'),sourceIds:[plan.source.id,competences.source.id]});
    // Newer goal notes remain proposals/facts to compare, not an automatic replacement plan.
    try{const candidates=(await Promise.all(['inbox','notes'].map(async dir=>(await readdir(join(this.memoryRoot,dir)).catch(()=>[])).filter(n=>safeName(n)&&/(?:goal|objectif).*\.md$/i.test(n)).map(n=>({path:join(this.memoryRoot,dir,n),name:n}))))).flat();
      const notes=candidates.sort((a,b)=>b.name.localeCompare(a.name)).slice(0,4);
      if(notes.length){const notesSources=await Promise.all(notes.map(n=>read(n.path,'Dated goal note',this.memoryRoot)));
        notices.push({code:'GOAL_RECONCILIATION',text:t('Dated goal notes exist beside the canonical plan. Compare their decisions and dates before treating them as one agreed target.','Des notes d’objectif datées existent à côté du plan canonique. Compare leurs décisions et leurs dates avant de les présenter comme un objectif unique.'),sourceIds:[parcours.source.id,...notesSources.map(s=>s.source.id)]});}
    }catch{/* The inbox is optional. */}
    const planned=await readToday(read,this.learningRoot,this.runtime.home,new Date(now),nextScheduled,trial);
    const today={...planned,today:await this.keepMarks(planned.today)};
    const partial=sources.filter(s=>s.warning&&s.warning!=='SOURCE_MISSING');
    if(partial.length)notices.push({code:'PERSONAL_SOURCES_PARTIAL',text:t('Some source records could not be read. Recorded counts may be incomplete.','Certaines sources sont illisibles. Les comptes enregistrés peuvent être incomplets.'),sourceIds:partial.map(s=>s.id)});
    return {observedAt:now,demo:false,levelScale:4,...today,sources,goal:text(p.objectif)?{title:text(p.objectif),detail:text(p.objectif_detail)||null,sourceId:parcours.source.id}:null,notices,skills,evidence,actions:actions.sort((a,b)=>(a.date??'').localeCompare(b.date??'')),checkpoints,daily:[...daily.values()].sort((a,b)=>a.date.localeCompare(b.date)),memoryMap};
  }
  workflows():Promise<WorkflowsSnapshot>{if(this.workflowReader)return this.workflowReader();if(!this.workflowsCache||Date.now()-this.workflowsCache.at>15_000)this.workflowsCache={at:Date.now(),value:this.readWorkflows()};return this.workflowsCache.value;}
  private async readWorkflows():Promise<WorkflowsSnapshot>{
    if(this.runtime.demo)return demoWorkflows();
    const now=new Date(),learning=await this.learning(),sources=[...learning.sources],workflows:WorkflowDefinition[]=[];
    const read=async(path:string,label:string,root=dirname(path),limit?:number)=>{const r=await this.file(path,label,root,limit);sources.push(r.source);return r;};
    const zone=Intl.DateTimeFormat().resolvedOptions().timeZone;
    const unknown={at:null,outcome:'unknown' as const,detail:t('No verified run receipt is connected.','Aucun résultat d’exécution vérifié n’est relié.')};
    const automationRoot=join(this.runtime.home,'.codex','automations');let dirs:string[]=[];
    try{dirs=(await readdir(automationRoot)).filter(safeName).slice(0,150);}catch{/* Coverage is explicit below. */}
    await Promise.all(dirs.map(async dir=>{
      const f=await read(join(automationRoot,dir,'automation.toml'),'Codex · '+dir,automationRoot);if(!f.source.available)return;
      try{const a=parse(f.text) as any,rule=text(a.rrule),enabled=a.status==='ACTIVE';
        const purpose=text(a.prompt,650).split(/\n\s*\n/)[0];
        workflows.push({id:'codex-'+dir,title:t(text(a.name)||dir,text(a.name)||dir),purpose:purpose?t(purpose,purpose):t('Native scheduled task. Its definition is separate from actual execution.','Tâche native planifiée. Sa définition est distincte de son exécution réelle.'),scheduler:'Codex',enabled,schedule:rule||null,nextAt:enabled&&rule?nextScheduled(rule,now,zone):null,lastRun:unknown,
          prerequisites:t('The configured execution host and native application must be available.','L’hôte d’exécution configuré et l’application native doivent être disponibles.'),sourceIds:[f.source.id],stages:[{id:'run',title:t('Native task','Tâche native'),owner:text(a.model)||'Codex',input:t('Saved task prompt','Instruction enregistrée'),output:t('Native run result','Résultat natif'),state:'unknown',observedAt:null,sourceIds:[f.source.id],sessionIds:[],detail:t('A schedule is not evidence of a running agent.','Un horaire ne prouve pas qu’un agent travaille.')}],edges:[]});
      }catch{f.source.warning='INVALID_TOML';}
    }));
    const launchRoot=join(this.runtime.home,'Library','LaunchAgents');let launchNames:string[]=[];
    try{launchNames=(await readdir(launchRoot)).filter(n=>safeName(n)&&n.endsWith('.plist')).slice(0,150);}catch{/* macOS source unavailable on other hosts. */}
    const xmlValue=(xml:string,key:string)=>xml.match(new RegExp('<key>'+key+'</key>\\s*<(string|integer)>([^<]*)</\\1>'))?.[2]??null;
    const unxml=(s:string)=>s.replace(/&amp;/g,'&').replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&quot;/g,'"').replace(/&apos;/g,"'");
    await Promise.all(launchNames.map(async name=>{
      const f=await read(join(launchRoot,name),'launchd · '+name,launchRoot);if(!f.source.available)return;
      const label=xmlValue(f.text,'Label');if(!label)return;
      const interval=xmlValue(f.text,'StartInterval'),daily=launchDailySchedule(f.text),coach=label===COACH_LAUNCH_LABEL?learning.coach:null;
      const schedule=interval?`Every ${interval} seconds`:daily.length?`${daily.join(', ')} · ${boardTimezone()}`:/<key>RunAtLoad<\/key>\s*<true/.test(f.text)?'On host login':null;
      const lastRun:WorkflowDefinition['lastRun']=coach?.lastRun?{at:coach.lastRun.at,outcome:coach.lastRun.exit===0?'complete':'failed',detail:t(`Recorded process exit ${coach.lastRun.exit}; this does not prove a question was delivered.`,`Code de sortie enregistré : ${coach.lastRun.exit} ; cela ne prouve pas la livraison d’une question.`)}:unknown;
      workflows.push({id:'launchd-'+label,title:t(unxml(label),unxml(label)),purpose:t('Local macOS job definition. Loaded state and run outcome are not inferred from this file.','Définition d’une tâche macOS locale. L’activation et le résultat ne sont pas déduits de ce fichier.'),scheduler:'launchd',enabled:/<key>Disabled<\/key>\s*<true/.test(f.text)?false:null,schedule,nextAt:/<key>Disabled<\/key>\s*<true/.test(f.text)?null:nextDailySchedule(daily,now,nextScheduled),lastRun,prerequisites:t('This Mac must be awake; launchd must have loaded this definition.','Ce Mac doit être éveillé ; launchd doit avoir chargé cette définition.'),sourceIds:[...new Set([f.source.id,...(coach?.sourceIds??[])])],stages:[],edges:[]});
    }));
    const script=await read(join(this.memoryRoot,'bin','consolidate.sh'),'Memory consolidation definition',this.memoryRoot);
    const makeStage=(id:string,en:string,fr:string,owner:string,input:PersonalText,output:PersonalText,refs:string[],state:WorkflowStage['state']='unknown'):WorkflowStage=>({id,title:t(en,fr),owner,input,output,state,observedAt:null,sourceIds:refs,sessionIds:[],detail:t('Defined behavior; no current model activity is inferred.','Comportement défini ; aucune activité actuelle du modèle n’est déduite.')});
    const map=learning.memoryMap.sourceId,skills=learning.sources.find(s=>s.label==='Skill registry'),trial=learning.sources.find(s=>s.label==='Current learning trial');
    const stages:WorkflowStage[]=[
      makeStage('read','Read conversations','Lire les conversations','Native reader',t('Selected human conversations','Conversations humaines sélectionnées'),t('Source-linked learning notes','Notes d’apprentissage sourcées'),map?[map]:[]),
      makeStage('map','Learning map','Carte d’apprentissage','Existing map builder',t('Extracted notes','Notes extraites'),t('Concepts, questions and difficulties','Concepts, questions et difficultés'),map?[map]:[]),
      makeStage('human','Review what to retain','Choisir ce qui est retenu','You',t('Candidate learning notes','Notes candidates'),t('Accepted observations','Observations retenues'),map?[map]:[]),
      makeStage('memory','Consolidate shared memory','Consolider la mémoire partagée',script.text.match(/--model\s+([\w.-]+)/)?.[1]??'Configured native model',t('Memory inbox and approved sources','Inbox mémoire et sources autorisées'),t('Shared memory and dated notes','Mémoire partagée et notes datées'),[script.source.id]),
      makeStage('prepare','Prepare learning work','Préparer le travail','Existing learning coordinator',t('Current plan and evidence','Plan courant et preuves'),t('Your next prepared action','Ta prochaine action préparée'),trial?[trial.id]:[]),
      makeStage('attempt','Your attempt','Ta tentative','You',t('A prepared exercise or project contribution','Un exercice ou une contribution préparés'),t('Your answer or code and recorded evidence','Ta réponse ou ton code et la preuve enregistrée'),learning.checkpoints.map(c=>c.sourceId),learning.checkpoints.length?'waiting-human':'unknown'),
      makeStage('progress','Display progress','Afficher la progression','La Régie · read only',t('Canonical skills and dated evidence','Compétences canoniques et preuves datées'),t('Radar and attempt timeline','Radar et frise des tentatives'),skills?[skills.id]:[]),
    ];
    if(learning.memoryMap.available){const mapSource=sources.find(s=>s.id===map);stages[1].state='observed';stages[1].observedAt=mapSource?.readAt??now.toISOString();stages[1].detail=t('The map artifact exists. This does not prove a reader is running or that staging notes were consolidated.','La carte existe. Cela ne prouve ni qu’un lecteur travaille, ni que les notes provisoires ont été consolidées.');}
    // The diagram is an explanation, not a second execution engine.
    workflows.unshift({id:'learning-memory',title:t('From conversations to learning','Des conversations à l’apprentissage'),purpose:t('Reference path connecting readers, shared memory and your practice. Not every hand-off is implemented or observed.','Parcours de référence entre lecteurs, mémoire et pratique. Toutes les transmissions ne sont pas implémentées ou observées.'),scheduler:'Existing native schedulers',enabled:null,schedule:null,nextAt:null,lastRun:unknown,prerequisites:t('Reader stages may be manual or not yet scheduled. A provisional map does not establish an automatic hand-off to memory. Consult the real job definitions below.','Des étapes de lecture peuvent être manuelles ou non planifiées. Une carte provisoire ne prouve pas une transmission automatique vers la mémoire. Consulte les définitions réelles des tâches ci-dessous.'),sourceIds:[...new Set(stages.flatMap(s=>s.sourceIds))],stages,
      edges:[['read','map'],['map','human'],['human','memory'],['memory','prepare'],['prepare','attempt'],['attempt','progress']].map(([from,to])=>({from,to,basis:'definition',sourceIds:stages.find(s=>s.id===from)!.sourceIds}))});
    for(const [table,id] of [['work_brief_editions','codex-morning-work-recall'],['news_editions','codex-morning-intelligence-daily-edition']]){
      const workflow=workflows.find(w=>w.id===id);if(!workflow)continue;
      try{const row=this.db.prepare(`SELECT payload FROM ${table} ORDER BY date DESC LIMIT 1`).get() as {payload:string}|undefined;if(row){const d=JSON.parse(row.payload),outcome=['complete','partial','failed','running'].includes(d.status)?d.status:'unknown';workflow.lastRun={at:date(d.finishedAt)||date(d.startedAt),outcome,detail:t('Latest persisted native job receipt.','Dernier résultat natif enregistré.')};workflow.stages[0].state=outcome==='failed'?'failed':['complete','partial'].includes(outcome)?'observed':'unknown';workflow.stages[0].observedAt=workflow.lastRun.at;workflow.stages[0].sessionIds=list(d.nativeSessionIds).map(v=>'codex:'+v);}}catch{/* Different schema or absent receipt is unknown. */}
    }
    const courseConfig=await read(join(this.runtime.dataDir,'artifacts','evening.json'),'Course reminder configuration',this.runtime.dataDir);
    if(courseConfig.source.available){
      let config:any={};try{config=JSON.parse(courseConfig.text);}catch{/* Invalid source stays unavailable. */}
      const receipts=await readdir(join(this.runtime.dataDir,'artifacts','evening')).catch(()=>[]);
      const last=receipts.filter(n=>/^\d{4}-\d{2}-\d{2}\.json$/.test(n)).sort().at(-1);
      const receipt=last?await read(join(this.runtime.dataDir,'artifacts','evening',last),'Course consolidation run',this.runtime.dataDir):null;
      let run:any={};try{run=JSON.parse(receipt?.text??'{}');}catch{/* A malformed receipt is not a completed run. */}
      const refs=[courseConfig.source.id,...(receipt?[receipt.source.id]:[])];
      const outcome:WorkflowDefinition['lastRun']['outcome']=run.kind==='course-consolidation'&&['complete','partial','failed'].includes(run.status)?run.status:'unknown';
      const stages=[makeStage('course-read','Read registered learning','Lire les cours enregistrés','Local reader',t('Courses, documents and saved responses','Cours, documents et réponses enregistrées'),t('Bounded source context','Contexte sourcé borné'),refs),
        makeStage('course-consolidate','Consolidate the course','Consolider le cours','Opus 5.5',t('Existing concepts and explicit sources','Concepts existants et sources explicites'),t('Connected sections without duplicate concepts','Sections reliées sans doublons de concepts'),refs),
        makeStage('course-remind','Propose one next action','Proposer une prochaine action','Learning coordinator',t('Current course and attempts','Cours courant et tentatives'),t('One evening reminder','Un rappel du soir'),refs)];
      if(outcome!=='unknown')for(const stage of stages){stage.state=outcome==='failed'?'failed':'observed';stage.observedAt=date(run.finishedAt);stage.detail=t('Recorded course-consolidation outcome; no current model activity inferred.','Résultat de consolidation enregistré ; aucune activité actuelle du modèle déduite.');}
      if(typeof run.nativeId==='string'&&/^[a-f0-9-]{36}$/.test(run.nativeId))stages[1].sessionIds=['claude:'+run.nativeId];
      const courseWorkflow:WorkflowDefinition={id:'course-consolidation',title:t('Courses and evening recall','Cours et rappel du soir'),purpose:t('Consolidate registered course material and propose one next action. No mastery changes.','Consolider les cours enregistrés et proposer une action. Aucun niveau modifié.'),scheduler:'Codex automation → native Opus',enabled:config.enabled===true,schedule:`${String(config.hour??18).padStart(2,'0')}:${String(config.minute??30).padStart(2,'0')} · ${boardTimezone()}`,nextAt:null,
        lastRun:{at:date(run.finishedAt)||date(run.startedAt),outcome,detail:t(run.code??'Latest persisted consolidation receipt.',run.code??'Dernier résultat de consolidation enregistré.')},
        prerequisites:t('Local host and native Claude access. Only registered material is read; raw conversation collection is separate.','Hôte local et accès Claude natif. Seuls les contenus enregistrés sont lus ; la collecte des conversations reste séparée.'),sourceIds:refs,stages,
        edges:[{from:'course-read',to:'course-consolidate',basis:'definition',sourceIds:refs},{from:'course-consolidate',to:'course-remind',basis:'definition',sourceIds:refs}]};
      const existing=workflows.findIndex(w=>w.id==='codex-'+config.automationId);
      if(existing>=0){const definition=workflows[existing];workflows[existing]={...courseWorkflow,id:definition.id,scheduler:definition.scheduler,enabled:definition.enabled,schedule:definition.schedule,nextAt:definition.nextAt,sourceIds:[...definition.sourceIds,...refs]};}
      else workflows.push(courseWorkflow);
    }
    workflows.sort((a,b)=>a.id==='learning-memory'?-1:b.id==='learning-memory'?1:a.title.en.localeCompare(b.title.en));
    return {observedAt:now.toISOString(),demo:false,sources,workflows,coverage:[t('Local Codex automation definitions and macOS LaunchAgents are included. Cloud-only schedules are not connected.','Les définitions locales Codex et LaunchAgents macOS sont incluses. Les horaires uniquement cloud ne sont pas connectés.'),t('Planned times are separate from observed runs. Unsupported recurrence rules have no calculated next time.','Les horaires prévus sont séparés des exécutions observées. Les règles non prises en charge n’ont pas de prochaine heure calculée.')]};
  }
}
type WorkerMap=Map<string,NonNullable<AgentSession['worker']>>;
const workerReceipts=new WeakMap<DatabaseSync,{version:string;workers:WorkerMap}>();
function receiptList(value:unknown):any[]{
  if(typeof value!=='string')return [];
  try{return list(JSON.parse(value));}catch{return [];}
}
function savedWorkers(db:DatabaseSync):WorkerMap{
  const version=JSON.stringify([db.prepare('SELECT total_changes() n').get()!.n,db.prepare('PRAGMA data_version').get()!.data_version]);
  const cached=workerReceipts.get(db);if(cached?.version===version)return cached.workers;
  const workers:WorkerMap=new Map();
  // A worker label needs IDs and timestamps, never all the prose in 180 editions.
  for(const table of ['work_brief_editions','work_brief_attempts'])try{
    const rows=db.prepare(`SELECT json_extract(payload,'$.nativeSessionIds') ids,json_extract(payload,'$.finishedAt') finished,
      json_extract(payload,'$.startedAt') started FROM ${table} ORDER BY date DESC LIMIT 180`).all() as {ids:string|null;finished:unknown;started:unknown}[];
    for(const row of rows)for(const id of receiptList(row.ids))if(typeof id==='string'&&!workers.has('codex:'+id))workers.set('codex:'+id,{workflow:'work-recall',role:'Recall stage',observedAt:date(row.finished)||date(row.started)});
  }catch{/* A missing receipt is never replaced by a folder-name guess. */}
  for(const table of ['news_editions','news_edition_attempts'])try{
    const rows=db.prepare(`SELECT json_extract(payload,'$.runs') runs FROM ${table} ORDER BY json_extract(payload,'$.date') DESC LIMIT 180`).all() as {runs:string|null}[];
    for(const row of rows)for(const run of receiptList(row.runs))if(['claude','codex'].includes(run.provider)&&run.nativeSessionId&&!workers.has(run.provider+':'+run.nativeSessionId))workers.set(run.provider+':'+run.nativeSessionId,{workflow:'morning-news',role:text(run.role),observedAt:date(run.finishedAt)||date(run.startedAt)});
  }catch{/* Unavailable jobs keep ordinary native sessions visible. */}
  workerReceipts.set(db,{version,workers});return workers;
}
export async function decorateWorkers(db:DatabaseSync,sessions:AgentSession[],dataDir?:string):Promise<AgentSession[]>{
  const workers=new Map(savedWorkers(db));
  if(dataDir)try{
    const root=await realpath(dataDir),dir=join(root,'artifacts','evening');
    // Read only owned daily receipts, never transcripts or a similarly named project.
    if(await realpath(dir)===dir){
      const files=(await readdir(dir,{withFileTypes:true})).filter(f=>f.isFile()&&/^\d{4}-\d{2}-\d{2}\.json$/.test(f.name)).sort((a,b)=>b.name.localeCompare(a.name)).slice(0,180);
      for(const file of files)try{
        const handle=await open(join(dir,file.name),constants.O_RDONLY|constants.O_NOFOLLOW);
        try{
          const info=await handle.stat();if(!info.isFile()||info.size>262144)continue;
          const buffer=Buffer.alloc(262145),{bytesRead}=await handle.read(buffer,0,buffer.length,0);
          if(bytesRead>262144)continue;
          const receipt=JSON.parse(buffer.toString('utf8',0,bytesRead));
          if(receipt.kind!=='course-consolidation'||receipt.date!==file.name.slice(0,-5)||!['running','complete','partial','failed'].includes(receipt.status)||!date(receipt.startedAt)||typeof receipt.nativeId!=='string'||! /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(receipt.nativeId))continue;
          const key='claude:'+receipt.nativeId;
          if(!workers.has(key))workers.set(key,{workflow:'course-consolidation',role:'Course consolidation',observedAt:date(receipt.finishedAt)||date(receipt.startedAt)});
        }finally{await handle.close();}
      }catch{/* One malformed or replaced receipt cannot hide the other jobs. */}
    }
  }catch{/* Missing receipts do not imply that a session is scheduled. */}
  const tagged=sessions.map(s=>{const worker=workers.get(`${s.provider}:${s.nativeId}`);return worker?{...s,worker}:s;});
  // A run without its own receipt (a retry, a reader, mail triage…) is still a Board job by the folder it ran in (#278).
  if(!dataDir)return tagged;
  const roots=[dataDir];try{const real=await realpath(dataDir);if(real!==dataDir)roots.push(real);}catch{/* The data folder alone. */}
  return tagBoardJobs(tagged,roots);
}
export function demoLearning():LearningSnapshot{
  const at='2026-10-22T08:30:00+02:00',source:PersonalSource={id:'a'.repeat(24),label:'Synthetic learning evidence',path:'demo/learning',available:true,modifiedAt:at,readAt:at,warning:null};
  const evidence:LearningEvidence[]=[{id:'practice-1',at:'2026-10-21T18:30:00+02:00',skillIds:['core:python'],title:'Implement a task dispatcher',kind:'practice',result:'partial',assistance:'hint',sourceId:source.id,proof:null}];
  return {observedAt:at,demo:true,levelScale:4,trial:{sourceId:source.id,startHour:19,required:3,requiredPython:1,total:1,attempts:0,slots:[{n:1,date:'2026-10-22',title:'Write one regression assertion',dir:'/demo/practice',file:'test_dispatcher.py',check:'python3 test_dispatcher.py',reminders:2,declared:null,result:null,state:'prepared'}]},coach:{schedule:['09:00','18:30'],nextAt:'2026-10-22T16:30:00Z',lastRun:null,journal:null,sourceIds:[source.id]},today:[{id:'demo-action',title:'Prepare a public example',detail:'Synthetic dated action.',date:'2026-10-22',due:null,state:'open',link:null,source:'Synthetic Coach',sourceId:source.id},{id:'demo-timed-action',title:'Choose a synthetic example',detail:'Synthetic context for a timed action.\nA second line, kept as written.',date:'2026-10-22',due:'2026-10-23T18:00:00+02:00',state:'open',link:"https://zephyr/synthetic-role",source:'Synthetic Coach, checked on the demo day',sourceId:source.id,start:'2026-10-22T10:00:00+02:00',end:'2026-10-22T10:30:00+02:00',revision:'0'.repeat(64)}],sources:[source],goal:{title:'Build independent applied AI engineering skills',detail:'Synthetic demonstration, not a readiness assessment.',sourceId:source.id},notices:[],skills:[{id:'core:python',label:'Python',category:'core',level:2,assessment:'estimated',sourceId:source.id,evidenceIds:['practice-1'],note:null},{id:'core:agents',label:'Agent systems',category:'core',level:2,assessment:'assessed',sourceId:source.id,evidenceIds:[],note:null},{id:'core:evals',label:'Evaluation',category:'core',level:null,assessment:'unassessed',sourceId:source.id,evidenceIds:[],note:null},{id:'core:infra',label:'Infrastructure',category:'core',level:1,assessment:'estimated',sourceId:source.id,evidenceIds:[],note:null}],evidence,actions:[{id:'practice-2',title:'Write one dispatcher regression test',date:'2026-10-22',status:'prepared',detail:'A bounded contribution you write yourself.',sourceId:source.id,skillIds:['core:python'],sessionIds:[]}],checkpoints:[{id:'dispatcher-check',skillId:'core:python',status:'awaiting_attempt',next:'Write the decisive assertion.',sourceId:source.id,sessionIds:[]}],daily:[{date:'2026-10-21',attempts:1,independentAttempts:0,skillIds:['core:python']}],memoryMap:{available:true,concepts:12,learned:2,seen:7,difficulties:3,staging:true,sourceId:source.id}};
}
export function demoWorkflows():WorkflowsSnapshot{
  const l=demoLearning(),s=l.sources[0],stage=(id:string,en:string,owner:string,state:WorkflowStage['state']):WorkflowStage=>({id,title:t(en,en),owner,input:t('Existing source','Source existante'),output:t('Source-linked result','Résultat sourcé'),state,observedAt:null,sourceIds:[s.id],sessionIds:[],detail:t('Synthetic workflow demonstration.','Démonstration synthétique du workflow.')});
  return {observedAt:l.observedAt,demo:true,sources:l.sources,coverage:[t('Synthetic data. No scheduled task is launched.','Données synthétiques. Aucune tâche planifiée n’est lancée.')],workflows:[{id:'learning-memory',title:t('Learning and memory','Apprentissage et mémoire'),purpose:t('See what feeds your next personal contribution.','Voir ce qui prépare ta prochaine contribution.'),scheduler:'Native schedules',enabled:true,schedule:'Daily · 08:00',nextAt:'2026-10-23T06:00:00Z',lastRun:{at:l.observedAt,outcome:'partial',detail:t('Waiting for your contribution.','Ta contribution est attendue.')},prerequisites:t('Local execution host available.','Hôte local disponible.'),sourceIds:[s.id],stages:[stage('read','Read conversations','Reader','observed'),stage('prepare','Prepare practice','Coordinator','observed'),stage('you','Your contribution','You','waiting-human'),stage('progress','Record evidence','Learning system','unknown')],edges:[{from:'read',to:'prepare',basis:'observation',sourceIds:[s.id]},{from:'prepare',to:'you',basis:'definition',sourceIds:[s.id]},{from:'you',to:'progress',basis:'definition',sourceIds:[s.id]}]}]};
}
