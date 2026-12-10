import { boardTimezone } from '../shared/board-settings';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { boardJobDirectory } from './board-jobs';
import { createHash, randomUUID } from 'node:crypto';
import type { Runtime } from './config';
import type { NewsAgentRun, NewsBrief, NewsCoverage, NewsEdition, NewsGroup, NewsItem, NewsPreferences, NewsSourceView, NewsWeeklyReview } from '../shared/news';
import { configuredLearningRoot } from './config';
import { enqueuePersonalEventInTransaction } from './personal-agent-runtime';
import { PREPARED_TARGET, coverageLine, learnLinksFor, loadLearnCatalog, prepareSummary, repeatKey, sectionCapsLine, shownHistory, type LearnCatalog, type ShownItem } from './news-brief';
import { collectSources, isPermanentError, mergeRaw, type RawNewsItem, type SourceCollection } from './news-collect';
import { loadIntelItemsForMorningBrief } from './intel-radar';
import { CARD_CALL_MS, CardSchema, EXPLAIN_CALL_MS, ExplainSchema, cardBatches, cardPrompt, cardSelection, cardsToItems, explainPrompt, fallbackItem, readerProfile, shortlist, validExplanation } from './news-cards';
import { NewsStore } from './news-store';
import { nativeNewsCall } from './news-native';
import { EditorialSchema, WeeklySchema, publicSources, validateEditorial, validateReader, mergeNewsItems } from './news-validation';
import { collectNewsTraceSignals } from './news-traces';
import { RoutineStageSettings, PIPELINE_DEFAULTS } from './routine-stage-settings';
import { renderPipelinePrompt } from './routine-prompts';
import type { RoutineStageModel, RoutineStageSettingsEntry } from '../shared/workflow-details';
import { runRoutineStage } from './routine-stage-runner';
import { admitScheduledInput, allowedSkillChars, PREPARED_SUMMARY_LIMIT } from './scheduled-reader-policy';
import { loadSkillStage, skillPromptValues, type LoadedSkill } from './skill-stage';

export const newsDate=(now=new Date())=>new Intl.DateTimeFormat('en-CA',{timeZone:boardTimezone(),year:'numeric',month:'2-digit',day:'2-digit'}).format(now);
const timestamp=()=>new Date().toISOString();
export const safeFailure=(error:unknown)=>error instanceof Error && (/^NEWS_[A-Z_]+$/.test(error.message)||['ROUTINE_BULK_MODEL_REFUSED','ROUTINE_PREPARED_SUMMARY_TOO_LARGE','CLAUDE_PLAN_LIMIT_REACHED'].includes(error.message))?error.message:'NEWS_INVALID_OUTPUT';
const sourceGroups=(sources:NewsSourceView[],group:NewsGroup)=>sources.filter(s=>s.group===group);
/** A quiet edition must not erase the memory of links already covered earlier in the fortnight. */
export function previousNewsUrls(store:NewsStore,date:string):string[] {
  const cutoff=new Date(Date.parse(date+'T12:00:00Z')-14*86400_000).toISOString().slice(0,10);
  return (store.db.prepare("SELECT DISTINCT json_extract(item.value,'$.url') AS url FROM news_editions AS edition, json_each(edition.payload,'$.items') AS item WHERE edition.date>=? AND edition.date<? AND json_extract(edition.payload,'$.brief') IS NOT NULL").all(cutoff,date) as {url:string}[]).map(row=>row.url).filter(url=>typeof url==='string');
}
/** The full coordinator request, built around the prepared cards and bounded below the strong-model limit. */
export function coordinatorPrompt(edition:NewsEdition,preferences:NewsPreferences,sources:NewsSourceView[],history:ShownItem[],profile='',skill?:LoadedSkill):{text:string;cards:number;cardIds:Set<string>;repeats:number;dropped:number}{
  const coverage=coverageLine(edition.coverage,sources);
  const extra=allowedSkillChars(skill?.loaded?skill.chars:0);
  const prepared=prepareSummary({items:edition.items,sources,history,date:edition.date,weights:preferences.topics,
    target:PREPARED_TARGET+extra,limit:PREPARED_SUMMARY_LIMIT+extra,
    render:cards=>renderPipelinePrompt('news-synthesis',{...skillPromptValues(skill),profile:profile||'not given.',caps:sectionCapsLine(),date:edition.date,coverage,cards})});
  return {text:prepared.text,cards:prepared.cards.length,cardIds:new Set(prepared.cards.map(c=>c.id)),repeats:prepared.repeats,dropped:prepared.dropped};
}
function newRun(role:NewsAgentRun['role'],group:NewsGroup|null,selection=PIPELINE_DEFAULTS['morning-brief'][role==='reader'?'readers':'synthesis']):NewsAgentRun {
  return {id:randomUUID(),role,group,provider:selection.provider,model:selection.model,effort:selection.effort,nativeSessionId:null,startedAt:timestamp(),finishedAt:null,outcome:'running',error:null,items:0,inputTokens:null,outputTokens:null};
}
/** A Claude limit fails the stage with CLAUDE_PLAN_LIMIT_REACHED: no Codex fallback since 15/11. */
async function newsStageCall(options:Parameters<typeof nativeNewsCall>[0],call:typeof nativeNewsCall):ReturnType<typeof nativeNewsCall>{
  const selection=options.selection??PIPELINE_DEFAULTS['morning-brief'][options.provider==='codex'?'readers':'synthesis'];
  admitScheduledInput(selection,'prepared-summary',options.prompt,options.skillChars??0);
  return runRoutineStage(selection,selected=>call({...options,input:'prepared-summary',provider:selected.provider,selection:selected}));
}
/** Runs tasks with at most `limit` at once. */
async function pool<T>(tasks:T[],limit:number,run:(task:T)=>Promise<void>){
  let next=0;await Promise.all(Array.from({length:Math.min(limit,tasks.length)},async()=>{while(next<tasks.length)await run(tasks[next++]);}));
}
const learningRootOf=(runtime:Runtime)=>{const root=configuredLearningRoot(runtime);return existsSync(root)?root:null;};
/** Links each published entry to a course topic or skill by a plain local match. The Tutor's answer wins on the page. */
export function fillLearnLinks(brief:NewsBrief,items:NewsItem[],catalog:LearnCatalog):void{
  for(const story of brief.stories){const item=items.find(i=>i.id===story.itemIds[0]);story.learnLinks=item?learnLinksFor({title:item.title,note:`${item.note} ${story.whatChanged.en}`},catalog):[];}
}
/** Readers as a whole: card calls stop starting after this budget; the rest get plain cards made by code. */
export const CARDS_BUDGET_MS=25*60_000;
export const CARD_PARALLEL=4;
export const EXPLAIN_PARALLEL=3;
/** An explain call that times out is tried once more only in the first 24 minutes of the explain stage: the retry (6 minutes at most) then ends within 30 minutes. */
export const EXPLAIN_RETRY_WINDOW_MS=24*60_000;
/** Since the last edition began, and never less than 36 hours: a weekend gap is read whole, repeats are removed later. */
export function collectSince(store:NewsStore,date:string,now:number):string{
  const row=store.db.prepare("SELECT payload FROM news_editions WHERE date<? ORDER BY date DESC LIMIT 1").get(date) as {payload:string}|undefined;
  const floor=now-36*3600_000,last=row?Date.parse((JSON.parse(row.payload) as NewsEdition).startedAt):NaN;
  // A gap of more than a week is not caught up: the 7-day repeat rule could not tell what he already saw.
  return new Date(Number.isFinite(last)?Math.max(Math.min(last,floor),now-7*86400_000):floor).toISOString();
}
/** Editions in a row that a permanent failure must span before the Board suspends a source itself (#523). */
export const AUTO_SUSPEND_AFTER=3;
/** The code of a failed fetch in a coverage row; older rows keep it only in their note (`Not fetched: HTTP_404.`). */
const failureCode=(c:NewsCoverage|undefined):string|null=>c?.state!=='failed'?null:c.error??(/^Redirected to a sign-in page/.test(c.note??'')?'REDIRECTED_AWAY':null)??/^Not fetched: ([A-Z0-9_]+)\./.exec(c.note??'')?.[1]??(c.httpStatus?`HTTP_${c.httpStatus}`:null);
/**
 * Public sources whose last three stored editions (three different days, the latest attempt of each) all failed at fetch
 * with a permanent answer: HTTP 404, HTTP 410, not a feed or a redirect to a sign-in page (REDIRECTED_AWAY). A timeout, a 429 or a 5xx never counts, and an edition in
 * which the source was suspended or not fetched at all breaks the streak, so a resumed source is not suspended again at once.
 */
export function sourcesToSuspend(store:NewsStore,date:string):{id:string;reason:string}[]{
  const editions=(store.db.prepare('SELECT payload FROM news_editions WHERE date<? ORDER BY date DESC LIMIT ?').all(date,AUTO_SUSPEND_AFTER) as {payload:string}[]).map(r=>JSON.parse(r.payload) as NewsEdition);
  if(editions.length<AUTO_SUSPEND_AFTER)return [];
  return store.sources.current().items.flatMap(s=>{
    if(s.access==='personal'||s.suspended)return [];
    const codes=editions.map(e=>failureCode(e.coverage.find(c=>c.sourceId===s.id)));
    if(!codes.every(code=>isPermanentError(code)))return [];
    return [{id:s.id,reason:`Fetch failed with a permanent answer (${[...new Set(codes)].join(', ')}) in the last ${AUTO_SUSPEND_AFTER} editions: ${editions.map(e=>e.date).reverse().join(', ')}.`}];
  });
}
/** Coverage from the code collector: what each source gave, or why it failed. Personal feeds keep their own rows. */
export function collectionCoverage(collections:SourceCollection[],at:string):NewsCoverage[]{
  return collections.map(c=>c.state==='failed'
    ?{sourceId:c.sourceId,state:'failed',checkedAt:null,items:0,note:c.error==='REDIRECTED_AWAY'?'Redirected to a sign-in page (not a dead feed).':`Not fetched: ${c.error}.`,reason:'collect-error',httpStatus:c.httpStatus,error:c.error}
    :{sourceId:c.sourceId,state:c.state,checkedAt:at,items:c.items.length,note:c.state==='empty'?'Fetched by code: nothing new in the window.':`Fetched by code: ${c.items.length} new item(s)${c.inWindow>c.items.length?` of ${c.inWindow} in the window`:''}.`,reason:null,httpStatus:c.httpStatus});
}
/** Turns the raw items into item cards with the small model, a few at a time. A failed batch keeps plain cards. */
async function readCards(edition:NewsEdition,store:NewsStore,raw:RawNewsItem[],sources:NewsSourceView[],profile:string,directory:string,readers:RoutineStageModel,call:typeof nativeNewsCall,clock:()=>number):Promise<{items:NewsItem[];fallbacks:number}>{
  const selection=cardSelection(readers),deadline=clock()+CARDS_BUDGET_MS,out:NewsItem[]=[];let fallbacks=0;
  const batches=cardBatches(shortlist(raw,sources)).map((batch,i)=>({key:`cards-${i+1}`,batch}));
  await pool(batches,CARD_PARALLEL,async({key,batch})=>{
    const run=newRun('reader',null,selection);run.batch=key;edition.runs.push(run);store.saveEdition(edition);
    try{
      if(!store.preferences().enabled)throw new Error('NEWS_PAUSED');
      if(deadline-clock()<30_000)throw new Error('NEWS_READER_BUDGET');
      const result=await call({provider:selection.provider,selection,directory:join(directory,key),timeoutMs:CARD_CALL_MS,input:'bulk-reader',
        prompt:cardPrompt(batch,sources,edition.date,profile),schema:CardSchema,onSession:id=>{run.nativeSessionId=id;store.saveEdition(edition);}});
      const cards=cardsToItems(batch,result.value,sources,result.observedAt);
      out.push(...cards.items);fallbacks+=cards.fallbacks;
      run.items=cards.items.length-cards.fallbacks;run.inputTokens=result.inputTokens;run.outputTokens=result.outputTokens;run.reused=result.reused;
      run.outcome=cards.fallbacks?'partial':'complete';
    }catch(error){
      run.outcome='failed';run.error=safeFailure(error);
      // The fetched items stay: a model failure never loses a source.
      out.push(...batch.map(item=>fallbackItem(item,sources,timestamp())));fallbacks+=batch.length;
    }finally{run.finishedAt=timestamp();store.saveEdition(edition);}
  });
  return {items:out,fallbacks};
}
/** One long explanation per headline, each a bounded strong-model call. A failed one leaves the short entry. */
async function explainHeadlines(edition:NewsEdition,store:NewsStore,texts:Map<string,string>,sources:NewsSourceView[],profile:string,directory:string,synthesis:RoutineStageModel,call:typeof nativeNewsCall,save:(e:NewsEdition)=>void):Promise<number[]>{
  const brief=edition.brief;if(!brief?.headlines?.length)return [];
  const began=Date.now(),stories=new Map(brief.stories.map(s=>[s.id,s])),items=new Map(edition.items.map(i=>[i.id,i])),sizes:number[]=[];
  await pool(brief.headlines.map((id,i)=>({id,key:`explain-${i+1}`})),EXPLAIN_PARALLEL,async({id,key})=>{
    const story=stories.get(id),item=story&&items.get(story.itemIds[0]);if(!story||!item)return;
    const run=newRun('coordinator',null,synthesis);run.batch=key;edition.runs.push(run);
    try{
      if(!store.preferences().enabled)throw new Error('NEWS_PAUSED');
      const text=[...story.itemIds.map(i=>texts.get(i)??items.get(i)?.note??'')].join('\n\n');
      const prompt=explainPrompt({story,item,text,profile,source:sources.find(s=>s.id===item.sourceId)?.name??item.sourceId});sizes.push(prompt.length);
      const ask=(dir:string)=>newsStageCall({provider:'claude',selection:synthesis,directory:join(directory,dir),timeoutMs:EXPLAIN_CALL_MS,prompt,schema:ExplainSchema,onSession:sid=>{run.nativeSessionId=sid;}},call);
      // #523: one more try after NEWS_MODEL_TIMEOUT, in the same run record, and only while the explain stage is young enough that the retry ends inside its budget.
      const result=await ask(key).catch(error=>{
        if(!(error instanceof Error&&error.message==='NEWS_MODEL_TIMEOUT')||Date.now()-began>EXPLAIN_RETRY_WINDOW_MS)throw error;
        return ask(`${key}-r1`);
      });
      const explanation=validExplanation(result.value);if(!explanation)throw new Error('NEWS_INVALID_OUTPUT');
      story.explanation=explanation;run.items=1;run.inputTokens=result.inputTokens;run.outputTokens=result.outputTokens;run.outcome='complete';
    }catch(error){run.outcome='failed';run.error=safeFailure(error);}
    finally{run.finishedAt=timestamp();save(edition);}
  });
  return sizes;
}
/** #523: `complete` when every ACTIVE public source was read or was empty. A suspended source is outside the rule; a real gap of the day stays `partial`. */
export const publicDone=(edition:NewsEdition,sources:NewsSourceView[])=>edition.coverage.filter(c=>{const s=sources.find(x=>x.id===c.sourceId);return s?.access!=='personal'&&!s?.suspended&&c.state!=='suspended';}).every(c=>['read','empty'].includes(c.state));
/**
 * After publication, ONE `morning-brief-items` event goes to the Tutor and one to the Coach. The Tutor gets each entry
 * it has not linked in the last 7 days (board_brief_link write) and the headlines; the Coach gets the headlines. Both
 * answer with board_brief_link action note: importance for him and one line on how it fits his projects or learning.
 */
export function sendBriefToRole(store:NewsStore,edition:NewsEdition,role:'tutor'|'coach'):NonNullable<NewsEdition['tutorEvent']>{
  // Explicit: only the Tutor and the Coach get a brief. Any other role (the Skills editor) is skipped, never treated as the Coach.
  if(role!=='tutor'&&role!=='coach')return {state:'skipped',eventId:null,items:0,reason:'role-has-no-brief'};
  const brief=edition.brief;if(!brief?.stories.length)return {state:'skipped',eventId:null,items:0,reason:'no-entries'};
  const items=new Map(edition.items.map(i=>[i.id,i])),stories=new Map(brief.stories.map(s=>[s.id,s]));
  const headlines=(brief.headlines??[]).flatMap((id,i)=>{const story=stories.get(id),item=story&&items.get(story.itemIds[0]);if(!story||!item)return [];
    return [{itemId:id,rank:i+1,section:story.section??null,date:item.publishedAt?.slice(0,10)??null,url:item.url,title:item.title.slice(0,200),whatChanged:story.whatChanged.en,whyItMatters:story.whyItMatters.en}];});
  let entries:unknown[]=[];
  if(role==='tutor'){
    const linked=new Set(store.linkedUrls(edition.date));
    entries=brief.stories.flatMap(story=>{const item=items.get(story.itemIds[0]);if(!item||linked.has(`${repeatKey(item.url)}|${item.title}`))return [];
      return [{itemId:story.id,section:story.section??null,date:item.publishedAt?.slice(0,10)??null,url:item.url,title:item.title.slice(0,200),whatChanged:story.whatChanged.en,learnLinks:story.learnLinks??[]}];});
  }
  if(!entries.length&&!headlines.length)return {state:'skipped',eventId:null,items:0,reason:role==='tutor'?'already-linked':'no-headlines'};
  const count=role==='tutor'?entries.length+headlines.length:headlines.length;
  try{
    store.db.exec('BEGIN IMMEDIATE');
    try{
      const payload=role==='tutor'?{date:edition.date,editionId:edition.id,attempt:edition.attempt,tool:'board_brief_link',items:entries,headlines,note:'For each headline, write board_brief_link action note: importance for him and how it fits his learning.'}
        :{date:edition.date,editionId:edition.id,attempt:edition.attempt,tool:'board_brief_link',headlines,note:'For each headline, write board_brief_link action note: importance for him and how it fits his projects.'};
      const event=enqueuePersonalEventInTransaction(store.db,role,{type:'morning-brief-items',source:'newsroom',key:role==='tutor'?`morning-brief:${edition.date}:${edition.attempt}`:`morning-brief-coach:${edition.date}:${edition.attempt}`,payload});
      store.db.exec('COMMIT');return {state:'queued',eventId:event.id,items:count};
    }catch(error){store.db.exec('ROLLBACK');throw error;}
  }catch(error){const code=(error as {code?:string}).code;return {state:code==='PERSONAL_ROLE_NOT_FOUND'?'skipped':'failed',eventId:null,items:count,reason:code??'ROLE_EVENT_FAILED'};}
}
/** Kept for callers of #266: the Tutor's event. */
export const sendBriefToTutor=(store:NewsStore,edition:NewsEdition)=>sendBriefToRole(store,edition,'tutor');
async function writeRaw(directory:string,raw:RawNewsItem[]){await writeFile(join(directory,'collected.json'),JSON.stringify(raw),{mode:0o600});}
async function readRaw(directory:string):Promise<Map<string,string>>{
  try{const raw=JSON.parse(await readFile(join(directory,'collected.json'),'utf8')) as RawNewsItem[];return new Map(raw.map(r=>[r.id,r.text]));}catch{return new Map();}
}
/** `save` stores progress; a revision passes none, because it publishes once, atomically, at the end. */
async function writeEditorial(edition:NewsEdition,store:NewsStore,runtime:Runtime,sources:NewsSourceView[],history:ShownItem[],preferences:NewsPreferences,profile:string,directory:string,stages:RoutineStageSettingsEntry,texts:Map<string,string>,call:typeof nativeNewsCall,save:(e:NewsEdition)=>void){
  const run=newRun('coordinator',null,stages.stages.synthesis);run.batch='edition';edition.runs.push(run);save(edition);
  const learningRoot=learningRootOf(runtime);
  try{
    if (!store.preferences().enabled) throw new Error('NEWS_PAUSED');
    const skill=await loadSkillStage(runtime,'voix',{format:'json'});
    run.skill=skill.receipt;save(edition);
    const prompt=coordinatorPrompt(edition,preferences,sources,history,profile,skill);
    edition.preparedChars=prompt.text.length;
    const result=await newsStageCall({provider:'claude',selection:stages.stages.synthesis,directory:join(directory,'coordinator'),prompt:prompt.text,schema:EditorialSchema,onSession:id=>{run.nativeSessionId=id;save(edition);},skill:skill.receipt,skillChars:skill.chars},call);
    edition.brief=validateEditorial(result.value,edition.items.filter(i=>prompt.cardIds.has(i.id)));fillLearnLinks(edition.brief,edition.items,loadLearnCatalog(store.db,learningRoot));
    run.items=edition.brief.stories.length;run.inputTokens=result.inputTokens;run.outputTokens=result.outputTokens;run.outcome='complete';
  }catch(error){run.outcome='failed';run.error=safeFailure(error);throw error;}
  finally{run.finishedAt=timestamp();}
  const sizes=await explainHeadlines(edition,store,texts,sources,profile,directory,stages.stages.synthesis,call,save);
  if(edition.collection)edition.collection.explainChars=sizes;
}
/**
 * Morning brief v3 (#276): collect by code, card with the small model, write with the strong model from a prepared
 * summary, explain each headline in a bounded call, then send the headlines to the Coach and the Tutor.
 */
export async function prepareNewsEdition(runtime:Runtime,store:NewsStore,date:string,trigger:NewsEdition['trigger'],call:typeof nativeNewsCall=nativeNewsCall,clock:()=>number=Date.now,collect:typeof collectSources=collectSources):Promise<NewsEdition|null> {
  const settingsStore=new RoutineStageSettings(store.db);let stageSettings!:RoutineStageSettingsEntry,sourceConfig!:ReturnType<NewsStore['sources']['current']>;
  const begun=store.begin(date,trigger,timestamp(),()=>{
    stageSettings=settingsStore.get('morning-brief');sourceConfig=store.sources.current();
    return {stageSettingsVersion:stageSettings.version,sourcesVersion:sourceConfig.version};
  });
  if(!begun.receipt.accepted || !begun.edition)return begun.edition;
  // #523: a source that failed with a permanent answer in the last three editions is suspended before this run reads anything.
  const autoSuspended=new Map<string,string>();
  try{const due=sourcesToSuspend(store,date);if(due.length&&store.sources.suspendByBoard(due)){for(const e of due)autoSuspended.set(e.id,e.reason);sourceConfig=store.sources.current();}}catch{/* A failed suspension leaves the source active: the run goes on. */}
  const edition=begun.edition,sources=sourceConfig.items,directory=boardJobDirectory(runtime.dataDir,'newsroom-runs',edition.id,String(edition.attempt));
  await mkdir(directory,{recursive:true,mode:0o700});
  const preferences=store.preferences(),history=shownHistory(store.db,date);
  edition.sourcesVersion=sourceConfig.version;edition.stageSettingsVersion=stageSettings.version;
  edition.coverage=sources.map(s=>s.suspended&&s.access!=='personal'
    ?{sourceId:s.id,state:'suspended',checkedAt:null,items:0,note:autoSuspended.has(s.id)?`Suspended by the Board at the start of this run: ${s.suspended.reason}`:`Suspended${s.suspended.by==='board'?' by the Board':s.suspended.by==='agent'?' by an agent':' by the owner'} since ${s.suspended.since.slice(0,10)}: ${s.suspended.reason}`,reason:s.suspended.reason}
    :{sourceId:s.id,state:s.access==='personal'?'not-qualified':'partial',checkedAt:null,items:0,note:s.access==='personal'?'Personal feeds await a qualified browser reading.':'The collector has not finished.'});
  store.saveEdition(edition);
  try {
    const since=collectSince(store,date,clock()),collections=await collect(sources.filter(s=>!s.suspended),{since,now:new Date(clock()).toISOString(),cacheDir:join(runtime.dataDir,'newsroom','http-cache')});
    const at=timestamp(),collected=collectionCoverage(collections,at);
    for(const c of collected){const i=edition.coverage.findIndex(x=>x.sourceId===c.sourceId);if(i>=0)edition.coverage[i]=c;}
    const collectedRaw=mergeRaw(collections);
    const seenRawUrls=new Set(collectedRaw.map(r=>repeatKey(r.url)));
    const tenantId=runtime.tenant?createHash('sha256').update(runtime.dataDir).digest('hex').slice(0,16):'local';
    const radarRaw=loadIntelItemsForMorningBrief(store.db,since,20,tenantId)
      .filter(r=>!seenRawUrls.has(repeatKey(r.url)));
    const raw:RawNewsItem[]=[...collectedRaw,...radarRaw];
    await writeRaw(directory,raw);
    edition.collection={since,at,sources:collections.length,read:collections.filter(c=>c.state==='read').length,empty:collections.filter(c=>c.state==='empty').length,failed:collections.filter(c=>c.state==='failed').length,raw:raw.length,cards:0,cardFallbacks:0,explainChars:[]};
    store.saveEdition(edition);
    const learningRoot=learningRootOf(runtime),profile=readerProfile(store.db,learningRoot,preferences.mainProject);
    const cards=await readCards(edition,store,raw,sources,profile,directory,stageSettings.stages.readers,call,clock);
    edition.collection.cards=cards.items.length;edition.collection.cardFallbacks=cards.fallbacks;
    const results:NewsItem[]=[...cards.items];
    // A personal feed can only enter from a dated browser-reader packet. No cookies are imported.
    try{
      const packet=JSON.parse(await readFile(join(runtime.dataDir,'newsroom','personal',`${date}.json`),'utf8'));
      if(packet.date===date && Date.now()-Date.parse(packet.observedAt)<36*3600_000){
        const report=validateReader(packet.report,sourceGroups(sources,'personal'),new Set<string>(packet.receipts),packet.observedAt);
        results.push(...report.items);for(const c of report.coverage){edition.coverage[edition.coverage.findIndex(s=>s.sourceId===c.sourceId)]=c;}
        if(packet.run)edition.runs.push(packet.run);
      }
    }catch{/* No qualified packet remains not-qualified, rather than fabricated account coverage. */}
    edition.items=mergeNewsItems(results);store.saveEdition(edition);
    if(!edition.items.length && !edition.coverage.some(c=>['read','empty'].includes(c.state)))throw new Error('NEWS_NO_COVERAGE');
    await writeEditorial(edition,store,runtime,sources,history,preferences,profile,directory,stageSettings,new Map(raw.map(r=>[r.id,r.text])),call,e=>store.saveEdition(e));
    edition.status=publicDone(edition,sources)?'complete':'partial';
  }catch(error){edition.status='failed';edition.error=safeFailure(error);}
  edition.finishedAt=timestamp();store.saveEdition(edition);
  if(edition.brief&&edition.status!=='failed'){edition.tutorEvent=sendBriefToRole(store,edition,'tutor');edition.coachEvent=sendBriefToRole(store,edition,'coach');store.saveEdition(edition);}
  return edition;
}
/**
 * Explicit editorial repair: the collected items and their cards stay as they were read (with their observation time);
 * only the editorial step and the explanations run again, then the result is published atomically.
 */
export async function reviseNewsEdition(runtime:Runtime,store:NewsStore,date:string,call:typeof nativeNewsCall=nativeNewsCall):Promise<NewsEdition>{
  const previous=store.edition(date);
  if(!previous?.brief||!previous.finishedAt||!['complete','partial'].includes(previous.status)||previous.attempt>=3||!previous.collection)throw Error('NEWS_REVISION_UNAVAILABLE');
  if(Date.now()-Date.parse(previous.collection.at)>24*3600_000)throw Error('NEWS_REVISION_UNAVAILABLE');
  const edition:NewsEdition={...structuredClone(previous),attempt:previous.attempt+1,trigger:'manual',startedAt:timestamp(),finishedAt:null,runs:[],brief:null,error:null,tutorLinks:previous.tutorLinks,roleNotes:previous.roleNotes,tutorEvent:undefined,coachEvent:undefined};
  const stages=new RoutineStageSettings(store.db).get('morning-brief');edition.stageSettingsVersion=stages.version;
  const sources=previous.sourcesVersion?store.sources.at(previous.sourcesVersion):publicSources();
  const directory=boardJobDirectory(runtime.dataDir,'newsroom-runs',edition.id,String(edition.attempt));await mkdir(directory,{recursive:true,mode:0o700});
  let texts=new Map<string,string>();
  for(let attempt=previous.attempt;attempt>=1&&!texts.size;attempt--)texts=await readRaw(boardJobDirectory(runtime.dataDir,'newsroom-runs',edition.id,String(attempt)));
  const preferences=store.preferences(),profile=readerProfile(store.db,learningRootOf(runtime),preferences.mainProject);
  await writeEditorial(edition,store,runtime,sources,shownHistory(store.db,date),preferences,profile,directory,stages,texts,call,()=>undefined);
  edition.status=publicDone(edition,sources)?'complete':'partial';edition.finishedAt=timestamp();
  if(!store.preferences().enabled)throw Error('NEWS_PAUSED');
  store.reviseCompleted(edition,previous.finishedAt);return edition;
}
export function mondayOf(date:string):string {const d=new Date(date+'T12:00:00Z');d.setUTCDate(d.getUTCDate()-(d.getUTCDay()+6)%7);return d.toISOString().slice(0,10);}
/**
 * `day`: the day of the slot this run was admitted for (#418); its week is the one reviewed, whatever the clock says now.
 * `trigger`: how it was started, written on the review and on its failure receipt (#418: only `schedule` takes the weekly
 * slot). A caller that does not say is not a proven scheduled run: `manual`.
 */
export async function reviewNewsWeek(runtime:Runtime,store:NewsStore,call:typeof nativeNewsCall=nativeNewsCall,day:string=newsDate(),trigger:'schedule'|'catch-up'|'manual'='manual'):Promise<NewsWeeklyReview|null> {
  if(!store.preferences().enabled)return null;
  const now=timestamp(),weekOf=mondayOf(day),last=store.latestWeekly();
  if(last?.weekOf===weekOf)return last;
  const from=new Date(Date.now()-7*86400_000).toISOString(),preferences=store.preferences();
  const traces=await collectNewsTraceSignals(runtime.home,from,now,preferences.includeConversations,[join(runtime.dataDir,'newsroom'),join(process.cwd(),'.local','opus-newsroom')]);
  const feedback=store.feedback(from,now),run=newRun('weekly',null);
  const prompt=`You coordinate a weekly personalization review for an AI news board. Use the supplied aggregate evidence only, not raw conversations. It is not a learning assessment. Do not alter curriculum, skill scores, global memory or user goals. The user authorized technical topic counts derived locally from their Codex/Claude requests. No code, secrets, private reasoning or sensitive personal content is supplied. Unopened items are NOT dislikes. Expanded/opened events do NOT prove reading. Weights stay [0.5,2] and change at most 25% weekly. Explicit more/less is strongest; saved/done is useful; technical-request counts are weak context. Suggest at most 5 modest adjustments. A decrease needs explicit less feedback. A trace-only increase needs at least 3 technical requests. No change is a valid result. Explain every change in English and French, briefly. Do not add URLs or invent evidence. Feedback=${JSON.stringify(feedback)}; traces=${JSON.stringify(traces)}; current=${JSON.stringify(preferences.topics)}. Return the structured summary and directions.`;
  try{
    const result=await newsStageCall({provider:'claude',directory:boardJobDirectory(runtime.dataDir,'newsroom-weekly',weekOf),prompt,schema:WeeklySchema,onSession:id=>{run.nativeSessionId=id;}},call);
    const proposal=WeeklySchema.parse(result.value);
    const changes=proposal.changes.flatMap(change=>{
      const f=feedback.find(f=>f.topic===change.topic)??{topic:change.topic,more:0,less:0,saved:0,done:0};
      const requests=traces.topics.find(t=>t.topic===change.topic)?.count??0;
      if(change.direction==='less' && !f.less || change.direction==='more' && !f.more && !f.saved && !f.done && requests<3)return [];
      const before=preferences.topics.find(t=>t.topic===change.topic)!.weight,after=Math.max(.5,Math.min(2,before*(change.direction==='more'?1.15:.85)));
      return before===after?[]:[{topic:change.topic,before,after,reason:change.reason,evidence:{more:f.more,less:f.less,saved:f.saved,done:f.done,requests}}];
    });
    run.outcome='complete';run.finishedAt=timestamp();run.inputTokens=result.inputTokens;run.outputTokens=result.outputTokens;run.items=changes.length;
    const review:NewsWeeklyReview={id:randomUUID(),weekOf,createdAt:timestamp(),summary:proposal.summary,changes,traces,run,revertedAt:null,trigger};
    store.applyWeekly(review,day);return review;
  }catch(error){run.outcome='failed';run.finishedAt=timestamp();run.error=safeFailure(error);await mkdir(join(runtime.dataDir,'newsroom','weekly'),{recursive:true,mode:0o700});await writeFile(join(runtime.dataDir,'newsroom','weekly','last-failure.json'),JSON.stringify({...run,trigger}),{mode:0o600});throw error;}
}
