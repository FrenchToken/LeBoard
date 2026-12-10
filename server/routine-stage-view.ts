import { configuredLearningRoot, configuredMemoryRoot } from './config';
import { isAbsolute, relative, resolve, join } from 'node:path';
import type { Runtime } from './config';
import type { RoutineDetail, RoutineStage, RoutineRead, RoutineRun, RoutineStageSettingsSnapshot, BriefSourceRecord, BriefSourceChange, BriefSourcesResult } from '../shared/workflow-details';
import { CLAUDE_MODELS, CODEX_MODELS, MODEL_EFFORTS } from '../shared/model-settings';
import { PIPELINE_IDS, RoutineStageSettings, NATIVE_SCHEDULE_REASON, NATIVE_TRIGGER_REASON } from './routine-stage-settings';
import { pipelinePromptPart } from './routine-prompts';
import { PRIVATE_ROUTINE, safeWorkflowText } from './workflow-safe';
import { sourceUrl } from './news-source-registry';

const array=(v:unknown):any[]=>Array.isArray(v)?v:[];
export const publicRoutineUrl=(value:unknown):string|null=>{try{
  if(typeof value!=='string')return null;const url=sourceUrl(value),u=new URL(url),host=u.hostname.replace(/^www\./,'');
  if(['mail.google.com','outlook.live.com'].includes(host)||
    ['x.com','twitter.com'].includes(host)&&/^\/(home|messages|settings|notifications)(\/|$)/.test(u.pathname)||
    host==='linkedin.com'&&/^\/(feed|messaging|mynetwork)(\/|$)/.test(u.pathname)||
    host==='youtube.com'&&(u.pathname==='/'||/^\/feed\/(subscriptions|history)/.test(u.pathname))||
    host==='chatgpt.com'&&/^\/c\//.test(u.pathname)||host==='claude.ai'&&/^\/chat\//.test(u.pathname))return null;
  return url;
}catch{return null;}};
const publicUrl=publicRoutineUrl;
const visible=(value:unknown):value is string=>typeof value==='string'&&!PRIVATE_ROUTINE.test(value)&&!safeWorkflowText(value).redacted;
const title=(value:unknown):string|null=>visible(value)?value.slice(0,500):null;
const publicSources=(rows:BriefSourceRecord[])=>rows.filter(s=>s.access!=='personal'&&visible(s.name)&&!PRIVATE_ROUTINE.test(s.note)).flatMap(s=>{
  const url=publicUrl(s.url);return url?[{...s,url,feedUrl:publicUrl(s.feedUrl)}]:[];
});
const publicChange=(c:BriefSourceChange):BriefSourceChange=>({...c,before:publicSources(c.before),after:publicSources(c.after)});
export const publicSourceResult=(r:BriefSourcesResult):BriefSourcesResult=>({...r,items:publicSources(r.items),change:publicChange(r.change)});
export const publicSourceHistory=(r:{changes:BriefSourceChange[]})=>({changes:r.changes.map(publicChange)});
export type Reading={read:RoutineRead|null;readReason:string|null};
const missing=(reason:string):Reading=>({read:null,readReason:reason});

/** Public reading receipts only. Titles are recorded item titles, never inferred from a URL. */
export function newsReading(e:any,configured:BriefSourceRecord[]|null):Reading{
  if(!e)return missing('Aucun reçu de lecture enregistré.');
  const catalog=new Map((configured??[]).map(s=>[s.id,s])),groups=new Map<string,Extract<RoutineRead,{kind:'sources'}>['sources'][number]>();
  const metadata=new Map<string,{id:string;title:string|null}>(),blockedUrls=new Set<string>();let hidden=false,legacy=false;
  const group=(id:string)=>{
    if(!visible(id))return null;const source=catalog.get(id);
    if(source&&(source.access==='personal'||!visible(source.name))||['x-following','x-for-you','youtube-home','youtube-subscriptions'].includes(id)){hidden=true;return null;}
    let current=groups.get(id);if(!current){const c=array(e.coverage).find(c=>c.sourceId===id);current={id,title:source?.name??id,url:source?publicUrl(source.url):null,state:visible(c?.state)?c.state:'unconfirmed',items:[]};groups.set(id,current);}return current;
  };
  for(const item of array(e.items)){
    const url=publicUrl(item.url);if(!url||!visible(item.title)||!visible(item.sourceId)){if(url)blockedUrls.add(url);hidden=true;continue;}
    const source=group(item.sourceId);if(!source){blockedUrls.add(url);continue;}metadata.set(url,{id:item.sourceId,title:title(item.title)});
    source.items.push({url,title:title(item.title),state:'retained'});
  }
  let opensRecorded=false;
  for(const run of array(e.runs)){
    if(!Array.isArray(run.openedUrls))continue;opensRecorded=true;
    for(const raw of run.openedUrls){const url=publicUrl(raw);if(!url||blockedUrls.has(url)){hidden=true;continue;}
      const known=metadata.get(url);let id=known?.id;
      if(!id){const u=new URL(url);id=(configured??[]).filter(s=>s.access!=='personal').find(s=>[s.url,s.feedUrl].some(raw=>{const parsed=publicUrl(raw);if(!parsed)return false;const root=new URL(parsed),prefix=root.pathname.replace(/\/$/,'');return root.origin===u.origin&&(u.pathname===prefix||u.pathname.startsWith(prefix+'/'));}))?.id;}
      const source=group(id??'other-opened-pages');if(!source)continue;
      if(!id){source.title='Autres pages ouvertes';source.state='opened';}
      const item=source.items.find(i=>i.url===url);if(item)item.state='opened';else source.items.push({url,title:known?.title??null,state:'opened'});
    }
    if(run.openedUrlsTruncated)legacy=true;
  }
  for(const c of array(e.coverage))if(c.checkedAt)group(c.sourceId);
  if(!groups.size&&!Array.isArray(e.coverage)&&!Array.isArray(e.items)&&!opensRecorded)return missing('Ce passage ne contient pas de reçu de lecture.');
  if(!opensRecorded)legacy=true;
  return {read:{kind:'sources',sources:[...groups.values()]},readReason:[legacy?'Ancien reçu ou liste bornée : seules les lectures conservées sont affichées.':null,hidden?'Certaines références ne sont pas affichables dans ce périmètre.':null].filter(Boolean).join(' ')||null};
}
function workScope(cwd:unknown,runtime:Runtime):boolean{
  if(typeof cwd!=='string'||!isAbsolute(cwd)||PRIVATE_ROUTINE.test(cwd))return false;
  const roots=[...runtime.config.sessionRoots,configuredLearningRoot(runtime),configuredMemoryRoot(runtime)].filter(r=>isAbsolute(r)&&!PRIVATE_ROUTINE.test(r));
  return runtime.config.sessionRoots.length===0||roots.some(root=>{const rel=relative(resolve(root),resolve(cwd));return rel===''||!rel.startsWith('..')&&!isAbsolute(rel);});
}
export function workReading(e:any,runtime:Runtime):Reading{
  if(!e||!Array.isArray(e.sessions))return missing('Les conversations lues ne sont pas enregistrées pour ce passage.');
  const conversations:Extract<RoutineRead,{kind:'conversations'}>['conversations']=[];let hidden=false;
  for(const s of e.sessions){
    if(!visible(s.title)||!workScope(s.cwd,runtime)||!['claude','codex'].includes(s.provider)||!/^([a-f0-9]{8}-)([a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(s.nativeId)||!['read','partial','failed'].includes(s.readState)){hidden=true;continue;}
    const sessionId=s.provider+':'+s.nativeId;conversations.push({sessionId,title:s.title.slice(0,500),href:'/agents/'+encodeURIComponent(sessionId),state:s.readState});
  }
  return {read:{kind:'conversations',conversations},readReason:hidden?'Certaines conversations sont privées ou sans périmètre professionnel confirmé.':null};
}
export function batchReading(run:any,batches:{id:string;state:string;observations:number|null;visible:boolean}[]):Reading{
  if(!run||!Array.isArray(run.batchIds))return missing('Cet ancien passage ne conserve pas les identifiants de ses lots.');
  const usable=batches.filter(b=>b.visible&&visible(b.id));
  const historical=new Map<string,any>(array(run.batchStates).map(s=>[s.id,s]));
  return {read:{kind:'batches',batches:usable.map(({id})=>({id,state:historical.get(id)?.state??'unknown',observations:historical.get(id)?.observations??null,href:'/routines/reader?document=batch-'+Buffer.from(id).toString('base64url')}))},
    readReason:[usable.length!==run.batchIds.length?'Certains lots sont absents ou hors du périmètre affichable.':null,usable.some(b=>!historical.has(b.id))?'État historique du lot non enregistré ; le lien ouvre son contenu actuel.':null].filter(Boolean).join(' ')||null};
}
export function documentReading(run:any):Reading{
  if(!run||!Array.isArray(run.readDocuments))return missing('Ce passage ne conserve pas la liste de ses documents d’entrée.');
  const documents=run.readDocuments.filter((d:any)=>visible(d.id)&&visible(d.title)&&/^[a-zA-Z0-9_-]{1,160}$/.test(d.id)).map((d:any)=>({id:d.id,title:d.title.slice(0,500),href:'/bibliotheque/'+encodeURIComponent(d.id)}));
  return {read:{kind:'documents',documents},readReason:documents.length!==run.readDocuments.length?'Certaines références ne sont pas affichables.':null};
}

export function pipelineSettingsView(detail:RoutineDetail,store:RoutineStageSettings):RoutineStageSettingsSnapshot|null{
  if(!(PIPELINE_IDS as readonly string[]).includes(detail.id))return null;
  const entry=store.get(detail.id);return {...entry,capabilities:[
    {stageId:'trigger',editable:false,provider:'codex',models:[],efforts:[],reason:NATIVE_TRIGGER_REASON},
    ...Object.entries(entry.stages).map(([stageId,s])=>({stageId,editable:true,provider:s.provider,models:[...CLAUDE_MODELS,...CODEX_MODELS],efforts:[...MODEL_EFFORTS],reason:null})),
  ],schedule:{editable:false,reason:NATIVE_SCHEDULE_REASON,current:detail.schedule}};
}
const count=(value:unknown)=>typeof value==='number'&&Number.isSafeInteger(value)&&value>=0?value:null;
export function routineStages(detail:RoutineDetail,last:any):RoutineStage[]{
  const rows:RoutineStage[]=[],latest=detail.runs[0]??null;
  const add=(id:string,heading:string,role:string,input:string,output:string,prompts:string[],modelStage:string|null=null,metrics:{key:string;label:string;value:number|null}[]=[])=>{
    const selected=modelStage?detail.stageSettings?.stages[modelStage]:null;
    const native=id==='trigger'?detail.execution.find(e=>e.stage==='Déclencheur Codex'):!modelStage?detail.execution.find(e=>e.stage!=='Déclencheur Codex')??detail.execution[0]:null;
    const values=metrics.filter((m):m is {key:string;label:string;value:number}=>m.value!==null);
    rows.push({id,title:heading,role,input,output,provider:selected?.provider??native?.provider??null,model:selected?.model??native?.model??null,effort:selected?.effort??native?.effort??null,
      promptPartIds:prompts.filter(id=>detail.prompt.parts.some(p=>p.id===id)),example:latest&&values.length?{runId:latest.id,metrics:values}:null,
      settings:{editable:Boolean(selected)||['reader','coach','tutor'].includes(detail.id)&&id==='execute',reason:selected?null:id==='trigger'?NATIVE_TRIGGER_REASON:'Cette étape ne possède pas de réglage de modèle modifiable.'}});
  };
  const metric=(key:string,label:string,value:number|null)=>({key,label,value});
  const attach=(id:Parameters<typeof pipelinePromptPart>[0],label:string)=>{const part=pipelinePromptPart(id,label);if(part&&!detail.prompt.parts.some(p=>p.id===id))detail.prompt.parts.push(part);return id;};
  if(detail.stageSettings){
    add('trigger','Déclencher','L’automation native lance le programme à l’heure prévue.','Instruction et horaire Codex.','Un appel du programme local.',['automation']);
    if(detail.id==='morning-brief'){
      const read=latest?.read?.kind==='sources'?latest.read:null;
      const items=read?.sources.flatMap(s=>s.items)??null;
      add('readers','Lire les sources','Le collecteur du Board lit chaque source par code (flux, API, pages) ; le petit modèle résume chaque article lu, sans navigation.','Catalogue de sources et préférences.','Fiches d’articles et couverture de chaque source.',[attach('news-cards','Instructions des fiches du brief')],'readers',[
        metric('sourcesConfirmed','Sources confirmées',Array.isArray(last?.coverage)?last.coverage.filter((c:any)=>c.checkedAt&&['read','empty','partial'].includes(c.state)&&read?.sources.some(s=>s.id===c.sourceId)).length:null),
        metric('articlesRetained','Articles retenus',items?new Set(items.filter(i=>i.title!==null).map(i=>i.url)).size:null)]);
      add('synthesis','Écrire le brief','La synthèse choisit les titres du jour et les sections, puis un appel borné explique chaque titre.','Fiches et couverture ; résumé préparé sous 16 000 caractères.','Édition du brief, explications longues et liens vers les articles.',[attach('news-synthesis','Instructions de la synthèse du brief'),attach('news-explain','Instructions des explications longues')],'synthesis',[
        metric('storiesWritten','Histoires écrites',Array.isArray(last?.brief?.stories)?last.brief.stories.length:null)]);
    }else if(detail.id==='work-recall'){
      const read=latest?.read?.kind==='conversations'?latest.read:null;
      add('collect','Recenser','Le collecteur local prépare les fragments de conversations.','Journaux locaux autorisés.','Fragments filtrés et métadonnées de conversation.',[],null,[metric('conversationsListed','Conversations affichables',read?read.conversations.length:null)]);
      add('readers','Lire les conversations','Les lecteurs résument les fragments et gardent leurs identités.','Fragments filtrés.','Notes par conversation.',[attach('work-readers','Instructions des lecteurs du Work recall')],'readers',[metric('conversationsRead','Conversations confirmées lues',read?read.conversations.filter(s=>s.state==='read').length:null)]);
      add('verify','Vérifier les références','Le programme vérifie les références GitHub retenues.','Références présentes dans les notes.','État vérifié ou explicitement indisponible.',[],null,[metric('referencesChecked','Références vérifiées',Array.isArray(last?.github)?last.github.filter((g:any)=>g.verification==='verified'&&!PRIVATE_ROUTINE.test(JSON.stringify([g.title,g.url]))).length:null)]);
      add('synthesis','Préparer la reprise','La synthèse relie les notes à des actions de reprise.','Notes de conversation et états GitHub.','Bilan enregistré et conversations à reprendre.',[attach('work-synthesis','Instructions de la synthèse du Work recall')],'synthesis',[metric('topicsWritten','Sujets écrits',Array.isArray(last?.topics)?last.topics.filter((t:any)=>!PRIVATE_ROUTINE.test(JSON.stringify(t.title))).length:null)]);
    }else{
      add('collect','Préparer les cours','Le programme rassemble les cours et preuves déjà enregistrés.','Cours, documents et journal pédagogique.','Contexte borné pour la consolidation.',[],null,[metric('coursesProvided','Cours fournis',count(last?.inputCounts?.courses)),metric('documentsProvided','Documents affichables fournis',latest?.read?.kind==='documents'?latest.read.documents.length:null)]);
      add('readers','Résumer le nouveau','Le petit lecteur résume les documents et preuves nouveaux quand ils dépassent le contexte borné.','Documents et preuves nouveaux ou modifiés depuis la dernière consolidation.','Résumé préparé sous 16 000 caractères ; omissions comptées.',[attach('course-readers','Instructions du lecteur du cours du soir')],'readers',[metric('documentsSummarized','Documents résumés',count(last?.material?.documents?.summarized)),metric('materialDeferred','Éléments reportés',Array.isArray(last?.material?.deferred)?last.material.deferred.length:null)]);
      add('consolidation','Consolider','Le modèle propose des changements bornés et une prochaine action.','Contexte enregistré ; objectifs et identités existants.','Proposition contrôlée de mise à jour et rappel.',[attach('course-consolidation','Instructions de consolidation')],'consolidation');
      add('save','Enregistrer','Le programme valide les propositions puis enregistre les changements.','Proposition du modèle et révisions attendues.','Cours mis à jour et reçu du passage.',[],null,[metric('coursesUpdated','Cours modifiés',Array.isArray(last?.changedCourses)?last.changedCourses.length:null)]);
    }
    // Deterministic stages are not additional model agents.
    for(const row of rows)if(['collect','verify','save'].includes(row.id)){row.provider=null;row.model=null;row.effort=null;}
  }else if(detail.id==='reader'){
    const observed=Array.isArray(last?.batchStates)?last.batchStates.map((b:any)=>count(b.observations)):null;
    const observations=observed?.every((n:number|null)=>n!==null)?observed.reduce((sum:number,n:number)=>sum+n,0):null;
    add('export','Filtrer les conversations','Le programme prépare des lots locaux déjà filtrés.','Journaux locaux et curseurs durables.','Lots exportés.',[],null,[metric('batchesExported','Lots exportés',count(last?.exported?.exportedBatches))]);
    add('execute','Extraire','Le lecteur extrait des observations et cite leurs sources.','Messages filtrés du lot.','Observations sourcées.',['reader-prompt'],null,[metric('observations','Observations des lots',observations)]);
    add('deliver','Remettre au Tuteur','Le programme remet chaque lot observé à la file du Tuteur.','Observations sauvegardées.','Accusé de remise durable.',[],null,[metric('batchesDelivered','Lots remis',count(last?.deliveredBatches))]);
    for(const row of rows)if(row.id!=='execute'){row.provider=null;row.model=null;row.effort=null;}
  }else{
    add('execute',detail.title,detail.purpose,'Entrées autorisées par les instructions.','Résultat ou journal du passage.',detail.prompt.parts.map(p=>p.id));
  }
  for(const row of rows)if(['reader','coach','tutor'].includes(detail.id)&&row.id==='execute')row.settings={editable:true,reason:null};
  detail.prompt.available=detail.prompt.parts.length>0;return rows;
}
