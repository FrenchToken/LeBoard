import { boardTimezone } from '../shared/board-settings';
import { join } from 'node:path';
import { boardJobDirectory } from './board-jobs';
import { extractCompletedSessionsForDay, harvestKickoffCandidates } from './kickoff-harvester';
import { KickoffStore } from './kickoff-store';
import { z } from 'zod';
import { createHash } from 'node:crypto';
import type { Runtime } from './config';
import type { WorkBriefEdition, WorkGithub } from '../shared/work-brief';
import { collectWork, workChunks, workWindow, type WorkPacket, type WorkSource } from './work-brief-source';
import { WorkBriefStore } from './work-brief-store';
import { WORK_MODEL_TIMEOUT_MS, workModel } from './work-brief-native';
import { runJson } from './commands';
import { ownedCompanionIds } from './companion-store';
import { RoutineStageSettings } from './routine-stage-settings';
import { renderPipelinePrompt } from './routine-prompts';
import { workBriefFailureCode } from './work-brief-errors';
import { admitScheduledInput, allowedSkillChars, PREPARED_SUMMARY_LIMIT } from './scheduled-reader-policy';
import { loadSkillStage, skillPromptValues } from './skill-stage';
import { mergeWorkTerms, workTopicTerms } from './work-brief-terms';
import { CLAUDE_SUBSCRIPTION_BLOCKED } from './routine-stage-runner';

const EXTRACTIVE_FALLBACK_ERRORS = new Set([
  CLAUDE_SUBSCRIPTION_BLOCKED,
  'PROVIDER_AUTH_FAILED',
]);

function folderProjectName(cwd: string | null): string {
  if (!cwd) return 'General workspace';
  const parts = cwd.replace(/\\/g, '/').split('/').filter(Boolean);
  const tail = parts.at(-1) ?? 'General workspace';
  return tail.length > 60 ? tail.slice(0, 60) : tail;
}

function slugifyTopicId(raw: string, index: number): string {
  const base = raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return base ? `${base}-${index + 1}` : `topic-${index + 1}`;
}

function cleanSnippet(raw: string, maxLen = 200): string {
  const normalized = raw.replace(/\s+/g, ' ').trim();
  if (!normalized) return '';
  return normalized.length <= maxLen ? normalized : `${normalized.slice(0, maxLen - 1).trimEnd()}…`;
}

/**
 * Deterministic extractive fallback when the configured LLM provider is blocked (e.g. Claude OAuth/billing 403).
 * Produces a grounded bilingual WorkBrief payload from collected local conversations and verified GitHub references
 * so Today & WorkBrief always display yesterday's real work rather than failing silently.
 */
export function buildDeterministicWorkBriefFallback(
  packet: WorkPacket,
  github: WorkGithub[],
  sourceDate: string,
): {
  summary: { en: string; fr: string };
  topics: WorkBriefEdition['topics'];
  recall: { en: string; fr: string }[];
  priorityTopicIds: string[];
  sessionSummaries: Map<string, { en: string; fr: string }>;
} {
  const sessionSummaries = new Map<string, { en: string; fr: string }>();
  const groups = new Map<string, WorkSource[]>();

  for (const source of packet.sources) {
    const project = folderProjectName(source.session.cwd);
    const list = groups.get(project) ?? [];
    list.push(source);
    groups.set(project, list);

    const userMsg = source.messages.find(m => m.role === 'user')?.text ?? '';
    const lastAssistant = [...source.messages].reverse().find(m => m.role === 'assistant')?.text ?? '';
    const headline = cleanSnippet(source.session.title || userMsg || 'Work session', 140);
    const detail = cleanSnippet(lastAssistant || userMsg, 220);
    const en = detail && detail !== headline ? `${headline} — ${detail}` : headline;
    sessionSummaries.set(source.session.id, { en, fr: en });
  }

  const githubBySession = new Map<string, WorkGithub[]>();
  for (const ref of github) {
    for (const sid of ref.sessionIds) {
      const list = githubBySession.get(sid) ?? [];
      list.push(ref);
      githubBySession.set(sid, list);
    }
  }

  const sortedGroups = [...groups.entries()].sort((a, b) => b[1].length - a[1].length);
  const topics: WorkBriefEdition['topics'] = sortedGroups.slice(0, 8).map(([project, sources], idx) => {
    const ordered = [...sources].sort((a, b) => b.session.lastInteractionAt.localeCompare(a.session.lastInteractionAt));
    const sessionIds = ordered.map(s => s.session.id);
    const refMap = new Map<string, WorkGithub>();
    for (const sid of sessionIds) {
      for (const ref of githubBySession.get(sid) ?? []) refMap.set(ref.id, ref);
    }
    const topicRefs = [...refMap.values()];
    const outcomes = ordered.slice(0, 4).map(s => {
      const text = cleanSnippet(s.session.title || s.messages.find(m => m.role === 'user')?.text || 'Session activity', 160);
      return { en: text, fr: text };
    });
    const nextFocus = cleanSnippet(ordered[0]?.session.title || `Resume ${project}`, 160);
    const refSummary = topicRefs.length ? ` (${topicRefs.length} GitHub ref${topicRefs.length === 1 ? '' : 's'})` : '';
    return {
      id: slugifyTopicId(project, idx),
      title: { en: project, fr: project },
      summary: {
        en: `${ordered.length} session${ordered.length === 1 ? '' : 's'} on ${project}${refSummary}. Latest: ${nextFocus}.`,
        fr: `${ordered.length} session${ordered.length === 1 ? '' : 's'} sur ${project}${refSummary}. Dernier sujet : ${nextFocus}.`,
      },
      outcomes,
      decisions: [],
      nextStep: {
        en: `Resume latest thread in ${project}: ${nextFocus}`,
        fr: `Reprendre le dernier fil dans ${project} : ${nextFocus}`,
      },
      sessionIds,
      githubIds: topicRefs.map(r => r.id),
      resumeSessionId: ordered[0]?.session.id ?? null,
    };
  });

  const priorityTopicIds = topics.slice(0, 3).map(t => t.id);
  const totalSessions = packet.sources.length;
  const totalTopics = topics.length;
  const summary = totalSessions
    ? {
        en: `Work recall for ${sourceDate} (extractive summary): ${totalSessions} conversation${totalSessions === 1 ? '' : 's'} across ${totalTopics} workspace${totalTopics === 1 ? '' : 's'}.`,
        fr: `Récapitulatif du ${sourceDate} (résumé extractif) : ${totalSessions} conversation${totalSessions === 1 ? '' : 's'} sur ${totalTopics} espace${totalTopics === 1 ? '' : 's'}.`,
      }
    : {
        en: `No visible conversations were recorded for ${sourceDate}.`,
        fr: `Aucune conversation visible enregistrée pour le ${sourceDate}.`,
      };
  const recall = topics.slice(0, 4).map(t => ({
    en: `${t.title.en}: ${t.nextStep.en}`,
    fr: `${t.title.fr} : ${t.nextStep.fr}`,
  }));

  return { summary, topics, recall, priorityTopicIds, sessionSummaries };
}

const text=z.object({en:z.string(),fr:z.string()}).strict();
export const WorkTermSchema=z.object({term:z.string().trim().min(1).max(100),weight:z.number().int().min(1).max(5),kind:z.enum(['concept','tool','file','person','ticket'])}).strict();
export const WorkReadSchema=z.object({sessions:z.array(z.object({sessionId:z.string(),summary:text,outcomes:z.array(text),decisions:z.array(text),nextStep:text,recall:z.array(text),githubIds:z.array(z.string()),terms:z.array(WorkTermSchema).max(15).optional()}).strict())}).strict();
export const WorkSynthesisSchema=z.object({summary:text,topics:z.array(z.object({id:z.string(),title:text,summary:text,outcomes:z.array(text),decisions:z.array(text),nextStep:text,sessionIds:z.array(z.string()),githubIds:z.array(z.string()),resumeSessionId:z.string().nullable()}).strict()),recall:z.array(text),priorityTopicIds:z.array(z.string())}).strict();
type ReadResult=z.infer<typeof WorkReadSchema>;

export function validateWorkSynthesis(value:unknown,packet:WorkPacket,github:WorkGithub[]){
  const v=WorkSynthesisSchema.parse(value),sessions=new Set(packet.sources.map(s=>s.session.id)),refs=new Set(github.map(g=>g.id));
  const ids=new Set<string>();
  for(const topic of v.topics){if(!topic.id||ids.has(topic.id)||!topic.sessionIds.length||topic.sessionIds.some(id=>!sessions.has(id))||topic.githubIds.some(id=>!refs.has(id))||topic.resumeSessionId!==null&&!topic.sessionIds.includes(topic.resumeSessionId))throw new Error('WORK_INVALID_REFERENCES');ids.add(topic.id);}
  if(v.priorityTopicIds.some(id=>!ids.has(id)))throw new Error('WORK_INVALID_PRIORITIES');
  return v;
}
/**
 * Short session labels (S1, S2…) for model input. On 6 and 7 Nov the models copied
 * 40-character session IDs with one to three wrong characters, and each wrong copy
 * failed the whole recall. A model copies a label like S12 reliably; the board maps
 * it back to the real ID. An exact real ID is still accepted.
 */
export interface WorkLabels{label:Map<string,string>;session:Map<string,string>}
export function workLabels(ids:readonly string[]):WorkLabels{
  const label=new Map<string,string>(),session=new Map<string,string>();
  for(const id of ids)if(!label.has(id)){const name=`S${label.size+1}`;label.set(id,name);session.set(name,id);}
  return {label,session};
}
export function resolveWorkLabel(labels:WorkLabels|undefined,value:string):string{return labels?.session.get(value.trim().toUpperCase())??value;}
/** What a reader sees of one batch: no session UUID to copy, only its label. */
export function labelWorkChunk(chunk:WorkSource[],labels:WorkLabels){
  return chunk.map(({session:{id,nativeId:_native,parentId,summary:_summary,...session},...source})=>({...source,session:{id:labels.label.get(id)!,...session,parentId:parentId?labels.label.get(parentId)??null:null}}));
}
/**
 * What the synthesis sees: the reader notes and GitHub states, with session labels.
 * Topic words stay out: a deterministic step groups them after the synthesis, so they
 * add nothing to the prepared summary that a strong model may read (16,000 characters).
 */
export function labelWorkNotes(notes:ReadResult['sessions'],github:WorkGithub[],labels:WorkLabels){
  return {notes:notes.map(({terms:_terms,...n})=>({...n,sessionId:labels.label.get(n.sessionId)!})),github:github.map(g=>({...g,sessionIds:g.sessionIds.flatMap(id=>labels.label.has(id)?[labels.label.get(id)!]:[])}))};
}
/** One conversation as the writer sees it: English only, merged across its fragments. */
interface SynthesisNote{sessionId:string;summary:string;outcomes:string[];decisions:string[];nextStep:string;githubIds:string[]}
const clip=(value:string,max:number)=>value.length<=max?value:value.slice(0,Math.max(0,max-1)).trimEnd()+'…';
/** From the longest to the shortest digest. `items` 0 drops outcomes, decisions and the next step. */
const SYNTHESIS_LEVELS=[{text:900,items:4,item:200,title:100},{text:500,items:3,item:140,title:80},{text:300,items:2,item:100,title:60},
  {text:200,items:1,item:80,title:40},{text:120,items:0,item:0,title:0},{text:70,items:0,item:0,title:0},{text:40,items:0,item:0,title:0}] as const;
/**
 * The writer's whole request, always under 16,000 characters (Owner's rule for a model that reads a prepared summary).
 * Before 17 Nov the synthesis read every reader note in both languages: about 1,700 characters for each of
 * 50 to 250 conversations, so 90,000 characters or more. The readers (Haiku) already did the bulk reading; here the
 * notes are merged per conversation, kept in English, and shortened level by level until the request fits.
 * Only when the shortest level is still too long are the conversations with the least content left out; the
 * edition is then partial with WORK_SYNTHESIS_SESSIONS_OMITTED. Every conversation keeps its own summary in the UI.
 */
export function workSynthesisPrompt(header:string,notes:ReadResult['sessions'],github:WorkGithub[],labels:WorkLabels,limit=PREPARED_SUMMARY_LIMIT):{prompt:string;omittedSessions:number}{
  const merged=new Map<string,SynthesisNote>();
  for(const note of notes){
    const sessionId=labels.label.get(note.sessionId)!,current=merged.get(sessionId)??{sessionId,summary:'',outcomes:[],decisions:[],nextStep:'',githubIds:[]};
    current.summary=[current.summary,note.summary.en].filter(Boolean).join(' ');
    current.outcomes.push(...note.outcomes.map(t=>t.en));current.decisions.push(...note.decisions.map(t=>t.en));
    if(note.nextStep.en.trim())current.nextStep=note.nextStep.en;
    current.githubIds=[...new Set([...current.githubIds,...note.githubIds])];merged.set(sessionId,current);
  }
  const all=[...merged.values()];
  const build=(level:typeof SYNTHESIS_LEVELS[number],kept:SynthesisNote[])=>header+JSON.stringify({
    notes:kept.map(n=>({sessionId:n.sessionId,summary:clip(n.summary,level.text),
      ...(level.items?{outcomes:n.outcomes.slice(0,level.items).map(t=>clip(t,level.item)),decisions:n.decisions.slice(0,level.items).map(t=>clip(t,level.item)),nextStep:clip(n.nextStep,level.item)}:{}),
      githubIds:n.githubIds})),
    github:github.map(g=>({id:g.id,kind:g.kind,state:g.state,draft:g.draft,verification:g.verification,checkedAt:g.checkedAt,...(level.title&&g.title?{title:clip(g.title,level.title)}:{}),
      sessionIds:g.sessionIds.flatMap(id=>labels.label.has(id)?[labels.label.get(id)!]:[])})),
  });
  for(const level of SYNTHESIS_LEVELS){const prompt=build(level,all);if(prompt.length<limit)return {prompt,omittedSessions:0};}
  // Last resort: leave out the conversations with the shortest notes, keeping the reading order for the rest.
  const shortest=SYNTHESIS_LEVELS.at(-1)!,rank=[...all].sort((a,b)=>b.summary.length-a.summary.length);
  for(let n=rank.length-1;n>=0;n--){
    const keep=new Set(rank.slice(0,n)),prompt=build(shortest,all.filter(note=>keep.has(note)));
    if(prompt.length<limit)return {prompt,omittedSessions:all.length-n};
  }
  throw new Error('ROUTINE_PREPARED_SUMMARY_TOO_LARGE');
}
/** Optional ticket links can be omitted; missing or invented conversation coverage cannot. */
export function qualifyWorkRead(value:unknown,chunk:WorkSource[],labels?:WorkLabels){
  const parsed=WorkReadSchema.parse(value),result={sessions:parsed.sessions.map(note=>({...note,sessionId:resolveWorkLabel(labels,note.sessionId)}))};
  const expected=new Set(chunk.map(s=>s.session.id)),actual=new Set(result.sessions.map(s=>s.sessionId));
  if(actual.size!==expected.size||result.sessions.length!==expected.size||[...expected].some(id=>!actual.has(id)))throw new Error('WORK_READER_COVERAGE');
  let omitted=0;
  const sessions=result.sessions.map(note=>{
    const allowed=new Set(chunk.find(s=>s.session.id===note.sessionId)!.githubIds);
    const githubIds=note.githubIds.filter(id=>{if(allowed.has(id))return true;omitted++;return false;});
    return {...note,githubIds:[...new Set(githubIds)]};
  });
  return {value:{sessions},omitted};
}
export function qualifyWorkSynthesis(value:unknown,packet:WorkPacket,github:WorkGithub[],labels?:WorkLabels){
  const result=WorkSynthesisSchema.parse(value),allowed=new Set(github.map(g=>g.id)),sessions=new Map(packet.sources.map(s=>[s.session.id,s.session]));let omitted=0,unlinkedResumes=0,unknownSessions=0;
  const topics=result.topics.map(topic=>{
    let sessionIds=[...new Set(topic.sessionIds.map(id=>resolveWorkLabel(labels,id)))];let resume=topic.resumeSessionId===null?null:resolveWorkLabel(labels,topic.resumeSessionId);
    // A topic link to a conversation that is not in this recall is a wrong link, not
    // lost coverage: every source was read and keeps its own summary. Drop the link and
    // warn (6 Nov: one to three such links discarded a read of 244 conversations, three times). A topic
    // with no real conversation left keeps its links and still fails validation.
    const known=sessionIds.filter(id=>sessions.has(id));
    if(known.length&&known.length<sessionIds.length){unknownSessions+=sessionIds.length-known.length;sessionIds=known;}
    if(known.length&&resume!==null&&!sessions.has(resume)){resume=null;unknownSessions++;}
    // A task-only child resumes through its containing conversation. Include that
    // exact known parent when the model selected it; never add an unrelated ID.
    if(resume&&!sessionIds.includes(resume)&&sessions.has(resume)&&sessionIds.some(id=>sessions.get(id)?.parentId===resume))sessionIds.push(resume);
    // A known conversation that belongs to another topic is an optional resume
    // link, not coverage: drop the link instead of failing the whole brief. It is
    // not a coverage warning, because every source was still read.
    else if(resume&&!sessionIds.includes(resume)&&sessions.has(resume)){resume=null;unlinkedResumes++;}
    return {...topic,sessionIds,resumeSessionId:resume,githubIds:topic.githubIds.filter(id=>{if(allowed.has(id))return true;omitted++;return false;})};
  });
  return {value:validateWorkSynthesis({...result,topics},packet,github),omitted,unlinkedResumes,unknownSessions};
}
export async function verifyWorkGithub(ref:WorkGithub):Promise<WorkGithub>{
  const checkedAt=new Date().toISOString();
  try{
    const data=await runJson('gh',['api',`repos/${ref.repository}/issues/${ref.number}`,'--jq','{title,state,html_url,pull_request,updated_at}'],{timeout:15000});
    let state=data.state,kind:WorkGithub['kind']=data.pull_request?'pull':'issue',draft:boolean|null=null;
    if(kind==='pull'){const pr=await runJson('gh',['api',`repos/${ref.repository}/pulls/${ref.number}`,'--jq','{merged,state,draft}'],{timeout:15000});state=pr.merged?'merged':pr.state;draft=pr.draft;}
    return {...ref,url:`https://github.com/${ref.repository}/${kind==='pull'?'pull':'issues'}/${ref.number}`,kind,title:typeof data.title==='string'?data.title:null,state,draft,checkedAt,verification:'verified'};
  }catch{return {...ref,checkedAt,verification:'unavailable'};}
}
export async function prepareWorkBrief(runtime:Runtime,store:WorkBriefStore,date:string,dependencies={collect:collectWork,model:workModel,github:verifyWorkGithub}):Promise<WorkBriefEdition>{
  const settings=new RoutineStageSettings(store.db);
  let stages!:ReturnType<RoutineStageSettings['get']>,edition!:WorkBriefEdition;
  store.db.exec('BEGIN IMMEDIATE');
  try{
    const prior=store.get(date);if(prior&&['complete','partial','running'].includes(prior.status)){store.db.exec('COMMIT');return prior;}
    if(prior)store.archiveAttempt(prior);
    stages=settings.get('work-recall');
    edition={id:`work:${date}`,date,...workWindow(date),timezone:boardTimezone(),status:'running',startedAt:new Date().toISOString(),finishedAt:null,
    model:stages.stages.synthesis.model as WorkBriefEdition['model'],effort:stages.stages.synthesis.effort,stageSettingsVersion:stages.version,stageModels:stages.stages,stage:'collecting',chunksDone:0,chunksTotal:0,nativeSessionIds:[],sessions:[],github:[],topics:[],summary:null,recall:[],priorityTopicIds:[],
    coverage:{filesScanned:0,messages:0,skippedRecords:0,excludedInternal:0,warnings:[]},error:null};
    store.save(edition);store.db.exec('COMMIT');
  }catch(error){store.db.exec('ROLLBACK');throw error;}
  const save=()=>store.save(edition);
  let packet:WorkPacket|null=null;
  const onSession=(id:string)=>{if(!edition.nativeSessionIds.includes(id)){edition.nativeSessionIds.push(id);save();}};
  try{
    packet=await dependencies.collect(runtime.home,date,ownedCompanionIds(store.db));edition.sessions=packet.sources.map(s=>({...s.session,readState:'partial'}));edition.coverage=packet.coverage;
    try{const harvested=harvestKickoffCandidates(packet,edition.sourceDate,{dataDirs:[runtime.dataDir]});const completed=extractCompletedSessionsForDay(packet,{dataDirs:[runtime.dataDir]});new KickoffStore({db:store.db}).ingestExtracted(edition.sourceDate,harvested,completed,{demo:runtime.demo});}catch{/* Harvester never blocks Work Brief edition. */}
    const chunks=workChunks(packet);edition.chunksTotal=chunks.length;edition.stage='reading';save();
    const notes:ReadResult['sessions']=[];
    admitScheduledInput(stages.stages.readers,'bulk-reader','');
    for(let i=0;i<chunks.length;i++){
      if(!store.settings().enabled)throw new Error('WORK_PAUSED');
      const chunk=chunks[i],labels=workLabels(chunk.map(s=>s.session.id));
      const raw=await dependencies.model(boardJobDirectory(runtime.dataDir,'work-brief-runs',date,`reader-${i}`),renderPipelinePrompt('work-readers',{sessions:String(packet.sources.length),sourceDate:edition.sourceDate,chunk:String(i+1),chunks:String(chunks.length)})+JSON.stringify(labelWorkChunk(chunk,labels)),WorkReadSchema,onSession,value=>{qualifyWorkRead(value,chunk,labels);},stages.stages.readers);
      const qualified=qualifyWorkRead(raw,chunk,labels),result=qualified.value;
      if(qualified.omitted&&!edition.coverage.warnings.includes('WORK_UNQUALIFIED_GITHUB_REFERENCES'))edition.coverage.warnings.push('WORK_UNQUALIFIED_GITHUB_REFERENCES');
      notes.push(...result.sessions);edition.chunksDone=i+1;
      for(const note of result.sessions){
        const session=edition.sessions.find(s=>s.id===note.sessionId)!;const parts=notes.filter(n=>n.sessionId===session.id);
        session.summary={en:parts.map(p=>p.summary.en).join('\n\n'),fr:parts.map(p=>p.summary.fr).join('\n\n')};
        session.terms=mergeWorkTerms(parts).map(({sessionIds:_,...term})=>term);
        session.readState=chunks.slice(i+1).some(c=>c.some(s=>s.session.id===session.id))?'partial':packet.sources.find(s=>s.session.id===session.id)!.session.readState;
      }
      save();
    }
    const selected=new Set(notes.flatMap(n=>n.githubIds));
    const refs=packet.github.filter(g=>selected.has(g.id));
    for(let i=0;i<refs.length;i+=4)edition.github.push(...await Promise.all(refs.slice(i,i+4).map(dependencies.github)));
    for(const s of edition.sessions){const parts=notes.filter(n=>n.sessionId===s.id);s.summary={en:parts.map(p=>p.summary.en).join('\n\n'),fr:parts.map(p=>p.summary.fr).join('\n\n')};}
    edition.stage='synthesizing';save();
    if(!store.settings().enabled)throw new Error('WORK_PAUSED');
    if(notes.length){
      const skill=await loadSkillStage(runtime,'voix',{format:'json'});
      edition.skill=skill.receipt;save();
      const labels=workLabels(packet.sources.map(s=>s.session.id));
      const {prompt,omittedSessions}=workSynthesisPrompt(renderPipelinePrompt('work-synthesis',{date,sourceDate:edition.sourceDate,...skillPromptValues(skill)}),notes,edition.github,labels,PREPARED_SUMMARY_LIMIT+allowedSkillChars(skill.chars));
      if(omittedSessions&&!edition.coverage.warnings.includes('WORK_SYNTHESIS_SESSIONS_OMITTED'))edition.coverage.warnings.push('WORK_SYNTHESIS_SESSIONS_OMITTED');
      admitScheduledInput(stages.stages.synthesis,'prepared-summary',prompt,skill.chars);
      const value=await dependencies.model(boardJobDirectory(runtime.dataDir,'work-brief-runs',date,'synthesis'),prompt,WorkSynthesisSchema,onSession,value=>{qualifyWorkSynthesis(value,packet!,edition.github,labels);},stages.stages.synthesis,'prepared-summary',WORK_MODEL_TIMEOUT_MS,{receipt:skill.receipt,chars:skill.chars});
      const qualified=qualifyWorkSynthesis(value,packet,edition.github,labels);
      if(qualified.omitted&&!edition.coverage.warnings.includes('WORK_UNQUALIFIED_GITHUB_REFERENCES'))edition.coverage.warnings.push('WORK_UNQUALIFIED_GITHUB_REFERENCES');
      if(qualified.unknownSessions&&!edition.coverage.warnings.includes('WORK_UNQUALIFIED_SESSION_REFERENCES'))edition.coverage.warnings.push('WORK_UNQUALIFIED_SESSION_REFERENCES');
      Object.assign(edition,qualified.value);
      edition.topics=workTopicTerms(edition.topics,edition.sessions);
    }else edition.summary=packet.coverage.warnings.length?{en:'No readable session evidence was found. Check the coverage before concluding there was no work.',fr:'Aucune session lisible trouvée. Vérifie la couverture avant de conclure à une journée sans activité.'}:{en:'No visible conversations were recorded for this day.',fr:'Aucune conversation visible enregistrée pour cette journée.'};
    edition.status=edition.coverage.warnings.length||edition.github.some(g=>g.verification==='unavailable')?'partial':'complete';
  }catch(error){
    const rawCode=error instanceof Error?error.message:'';
    const code=EXTRACTIVE_FALLBACK_ERRORS.has(rawCode)?rawCode:workBriefFailureCode(error,'WORK_PREPARATION_FAILED');
    if(packet&&EXTRACTIVE_FALLBACK_ERRORS.has(code)){
      const refs=packet.github.slice(0,12);
      if(!edition.github.length&&refs.length){
        for(let i=0;i<refs.length;i+=4)edition.github.push(...await Promise.all(refs.slice(i,i+4).map(dependencies.github)));
      }
      const fallback=buildDeterministicWorkBriefFallback(packet,edition.github,edition.sourceDate);
      for(const s of edition.sessions){
        const built=fallback.sessionSummaries.get(s.id);
        if(built&&!s.summary)s.summary=built;
        s.readState=packet.sources.find(src=>src.session.id===s.id)?.session.readState??'partial';
      }
      edition.summary=fallback.summary;
      edition.topics=fallback.topics;
      edition.recall=fallback.recall;
      edition.priorityTopicIds=fallback.priorityTopicIds;
      if(!edition.coverage.warnings.includes('WORK_FALLBACK_EXTRACTIVE'))edition.coverage.warnings.push('WORK_FALLBACK_EXTRACTIVE');
      if(!edition.coverage.warnings.includes(code))edition.coverage.warnings.push(code);
      edition.error=null;
      edition.status='partial';
    }else{
      edition.status='failed';edition.error=code;for(const s of edition.sessions)if(!s.summary)s.readState='failed';
    }
  }
  edition.stage='finished';edition.finishedAt=new Date().toISOString();
  if(packet&&['complete','partial'].includes(edition.status))store.publish(edition,packet.sources.filter(s=>edition.sessions.find(e=>e.id===s.session.id)?.readState==='read').map(s=>({sessionId:s.session.id,lastMessageId:s.messages.at(-1)!.id,lastMessageAt:s.messages.at(-1)!.at,messageHash:createHash('sha256').update(JSON.stringify(s.messages)).digest('hex')})));
  else save();return edition;
}
