import { boardTimezone } from '../shared/board-settings';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { CompanionPageContext, CompanionPageRef } from '../shared/companion-page';
import type { AgentSession, Ticket } from '../shared/contracts';
import type { InputRequest } from '../shared/attention';
import { redactCompanionText, type CompanionSources } from './companion-context';
import { nativeDocumentExcerpt, nativeReviewedQuestions } from './native-documents';

const id=z.string().min(1).max(250),nullableId=id.nullable();
const date=z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable();
const query=z.string().max(2000);
const list=z.object({ids:z.array(id).max(10),total:z.number().int().min(0).max(1_000_000),
  filters:z.record(z.string().max(60),z.string().max(250)).refine(v=>Object.keys(v).length<=12).optional()}).strict();
export const CompanionPageSchema=z.union([
  z.object({kind:z.literal('today')}).strict(),
  z.object({kind:z.literal('learning'),skillId:nullableId}).strict(),
  z.object({kind:z.literal('workflows'),workflowId:nullableId}).strict(),
  z.object({kind:z.literal('library'),query,artifactId:nullableId,revision:nullableId,questionId:nullableId,list:list.optional()}).strict(),
  z.object({kind:z.literal('courses'),query,courseId:nullableId,artifactId:nullableId,revision:nullableId,questionId:nullableId,list:list.optional()}).strict(),
  z.object({kind:z.literal('briefing'),requestedDate:date,editionId:nullableId,editionAttempt:z.number().int().min(1).nullable().optional(),panel:z.enum(['brief','sources']),storyId:nullableId}).strict(),
  z.object({kind:z.literal('workBrief'),panel:z.literal('recall'),requestedDate:date,editionId:nullableId,editionVersion:z.string().max(100).nullable().optional(),topicId:nullableId}).strict(),
  z.object({kind:z.literal('workBrief'),panel:z.literal('today')}).strict(),
  z.object({kind:z.literal('inbox'),query,questionId:nullableId,list:list.optional()}).strict(),
  z.object({kind:z.literal('tickets'),project:nullableId,ticketId:nullableId,list:list.optional()}).strict(),
  z.object({kind:z.literal('agents'),query,sessionId:nullableId,list:list.optional()}).strict(),
  z.object({kind:z.literal('threads'),threadId:nullableId,list:list.optional()}).strict(),
  z.object({kind:z.literal('exchanges'),query,list:list.optional()}).strict(),
  z.object({kind:z.literal('usage'),flow:nullableId,filters:z.object({provider:z.string().max(40).optional(),model:z.string().max(150).optional(),days:z.number().int().min(1).max(30).optional(),metric:z.string().max(80).optional(),grouping:z.string().max(40).optional(),mode:z.string().max(40).optional()}).strict().optional()}).strict(),
]);

const enc=encodeURIComponent;
const title=(s:AgentSession)=>s.preferences?.titleOverride||s.nativeName||s.nativeTitle||s.title;
const question=(q:InputRequest)=>({id:q.id,title:q.document?.title??q.text.slice(0,180),kind:q.kind,purpose:q.document?.purpose??null,
  asker:q.asker.sessionId,status:q.answer?'answered':q.closed?'closed':'waiting'});
const chat=(s:AgentSession)=>({id:s.id,title:title(s),provider:s.provider,project:s.project?.name??null,
  lastInteraction:s.lastInteractionAt?.at??s.lastActivityAt,presence:s.presence?.status??'unknown'});
const ticket=(t:Ticket)=>({id:t.id,title:t.title,number:t.number,status:t.status,issueState:t.issueState??null,projects:t.projects??[]});
const text=(value:{en:string;fr:string}|null|undefined)=>value?.en||value?.fr||null;
const params=(raw:string)=>Object.fromEntries(new URLSearchParams(raw));
const safeQuery=(raw:string,keys:string[])=>{const out=new URLSearchParams();for(const [k,v] of new URLSearchParams(raw))if(keys.includes(k))out.set(k,v);return out.size?'?'+out.toString():'';};

export function companionPagePath(ref:CompanionPageRef):string {
  switch(ref.kind){
    case 'today':return '/';
    case 'learning':return '/apprentissage'+(ref.skillId?'/'+enc(ref.skillId):'');
    case 'workflows':return '/routines'+(ref.workflowId?'/'+enc(ref.workflowId):'');
    case 'library': case 'courses': {
      const base=ref.kind==='library'?'/bibliotheque'+(ref.artifactId?'/'+enc(ref.artifactId):'')
        :'/cours'+(ref.courseId||ref.artifactId?'/'+enc(ref.courseId??'-'):'')+(ref.artifactId?'/'+enc(ref.artifactId):'');
      const values=new URLSearchParams(safeQuery(ref.query,['q','kind','project','creator','revision','question','view','at']));
      if(ref.revision)values.set('revision',ref.revision);if(ref.questionId)values.set('question',ref.questionId);
      return base+(values.size?'?'+values.toString():'');
    }
    case 'briefing':return `/matin${ref.requestedDate?'/'+enc(ref.requestedDate):''}${ref.panel==='sources'?'/sources':''}${ref.storyId?'?story='+enc(ref.storyId):''}`;
    case 'workBrief':return ref.panel==='today'?'/reprise/aujourdhui':`/reprise${ref.requestedDate?'/'+enc(ref.requestedDate):''}${ref.topicId?'#topic-'+enc(ref.topicId):''}`;
    case 'inbox':return `/inbox${ref.questionId?'/'+enc(ref.questionId):''}${safeQuery(ref.query,['tab','q','provider','project','kind','route'])}`;
    case 'tickets':return `/tickets${ref.ticketId?'/'+enc(ref.ticketId):''}${ref.project?'?projet='+enc(ref.project):''}`;
    case 'agents':return `/agents${ref.sessionId?'/'+enc(ref.sessionId):''}${safeQuery(ref.query,['q','provider','project','input','live','archived','sort','dir','group','view','linked','family','workers'])}`;
    case 'threads':return '/fils'+(ref.threadId?'/'+enc(ref.threadId):'');
    case 'exchanges':return '/echanges'+safeQuery(ref.query,['agent','ticket','chain']);
    case 'usage':return '/usage'+(ref.flow?'?flux='+enc(ref.flow):'');
  }
}

/** A small current-page envelope. No model call, DOM scrape, draft or automatic transcript expansion. */
export class CompanionPages {
  constructor(private sources:CompanionSources){}
  async capture(ref:CompanionPageRef):Promise<CompanionPageContext>{
    let path=companionPagePath(ref);
    const today=new Date().toLocaleDateString('en-CA',{timeZone:boardTimezone()});
    let data:Record<string,unknown>={page:ref.kind},items=0,truncated=false,mismatch:CompanionPageContext['mismatch']=null;
    const rows=<T extends {id:string}>(all:T[],selected:string[]|undefined,project:(v:T)=>unknown,total?:number)=>{
      if(selected===undefined)return {selection:'No visible list supplied; no rows assumed.'};
      const unique=[...new Set(selected)].slice(0,10),found=unique.flatMap(id=>{const value=all.find(v=>v.id===id);return value?[project(value)]:[];});
      items+=found.length;truncated ||= (total??selected.length)>found.length;
      if(found.length<unique.length)mismatch='not-found';
      return {matchingRowsReportedByView:total??selected.length,rows:found};
    };
    try{
      if(ref.kind==='briefing'){
        data={...data,requestedDate:ref.requestedDate,panel:ref.panel,selectedStory:ref.storyId,editionId:ref.editionId};
        if(!ref.editionId)mismatch='not-loaded';
        else{
          const edition=this.sources.newsEdition?.(ref.editionId,ref.editionAttempt??undefined);
          if(!edition)mismatch='edition-replaced';
          else{
            path=companionPagePath({...ref,requestedDate:edition.date});
            const stories=edition.brief?.stories??[],selected=ref.storyId?stories.find(s=>s.id===ref.storyId):null;
            if(ref.storyId&&!selected&&!edition.items.some(i=>i.id===ref.storyId))mismatch='not-found';
            const shown=ref.storyId?(selected?[selected]:[]):stories.slice(0,10);
            items=shown.length;truncated=shown.length<stories.length;
            data={...data,date:edition.date,attempt:edition.attempt,status:edition.status,finishedAt:edition.finishedAt,
              stories:shown.map(s=>({id:s.id,headline:text(s.headline),takeaway:text(s.takeaway)})),
              ...(ref.panel==='sources'?{coverage:edition.coverage.slice(0,10),coverageTotal:edition.coverage.length}:{}),
              ...((ref.requestedDate??today)!==edition.date?{displayedEarlierEdition:true}:{})};
            if(ref.panel==='sources'){items=edition.coverage.slice(0,10).length;truncated ||= edition.coverage.length>10;}
          }
        }
      }else if(ref.kind==='workBrief'){
        if(ref.panel==='today'){
          const activity=this.sources.activity?.();
          if(!activity)mismatch='not-loaded';
          else{items=Math.min(10,activity.sessions.length);truncated=activity.sessions.length>10;
            data={...data,panel:'today',date:activity.date,observedAt:activity.observedAt,total:activity.sessions.length,
              sessions:activity.sessions.slice(0,10).map(s=>({id:s.id,title:s.title,provider:s.provider,lastInteractionAt:s.lastInteractionAt})),warnings:activity.warnings.slice(0,3)};}
        }else{
          data={...data,panel:'recall',requestedDate:ref.requestedDate,editionId:ref.editionId,selectedTopic:ref.topicId};
          const edition=ref.editionId?this.sources.workEdition?.(ref.editionId):null;
          if(!ref.editionId)mismatch='not-loaded';
          else if(!edition||ref.editionVersion&&(edition.finishedAt??edition.startedAt)!==ref.editionVersion)mismatch='edition-replaced';
          else{
            path=companionPagePath({...ref,requestedDate:edition.date});
            const selected=ref.topicId?edition.topics.find(t=>t.id===ref.topicId):null;
            if(ref.topicId&&!selected)mismatch='not-found';
            const shown=ref.topicId?(selected?[selected]:[]):edition.topics.slice(0,10);
            items=shown.length;truncated=shown.length<edition.topics.length;
            data={...data,date:edition.date,sourceDate:edition.sourceDate,status:edition.status,displayedEarlierEdition:(ref.requestedDate??today)!==edition.date,
              topics:shown.map(t=>({id:t.id,title:text(t.title),nextStep:text(t.nextStep)}))};
          }
        }
      }else if(ref.kind==='library'||ref.kind==='courses'){
        data={...data,filters:ref.list?.filters??params(ref.query),selectedDocument:ref.artifactId,questionId:ref.questionId};
        if(ref.artifactId){
          if(!ref.revision)mismatch='not-loaded';
          else{
            const doc=this.sources.artifact?.(ref.artifactId,ref.revision);
            if(!doc)mismatch='not-found';
            else{
              const selected=ref.questionId?doc.questions.find(q=>q.id===ref.questionId):null;
              if(ref.questionId&&!selected)mismatch='not-found';
              items=1;
              const excerpt=nativeDocumentExcerpt(doc.document,1800,nativeReviewedQuestions(doc));
              data={...data,title:doc.artifact.title,kind:doc.artifact.kind,revision:doc.artifact.revision,summary:doc.artifact.summary,
                courseId:ref.kind==='courses'?ref.courseId:null,creator:doc.artifact.creator,links:doc.artifact.links,
                question:selected?{id:selected.id,title:selected.title,prompt:selected.prompt,context:selected.context,purpose:selected.purpose,intent:selected.intent}:null,
                document:excerpt,limitation:'Private drafts, hidden references, and locked worked material are omitted.'};
              truncated=Boolean(excerpt?.endsWith('[Document excerpt truncated]'));
            }
          }
        }else if(ref.kind==='courses'&&ref.courseId){
          if(!ref.revision)mismatch='not-loaded';
          else{
            const course=this.sources.course?.(ref.courseId);
            if(!course)mismatch='not-found';
            else if(course.revision!==ref.revision){mismatch='source-unavailable';data={...data,displayedCourseChanged:true};}
            else{items=1;data={...data,id:course.id,title:course.title,goal:course.goal,summary:course.summary,sections:course.sections.slice(0,8).map(s=>({id:s.id,title:s.title,summary:s.summary})),revision:course.revision};truncated=course.sections.length>8;}
          }
        }else if(ref.list){
          const selected=[];
          for(const id of [...new Set(ref.list.ids)].slice(0,10)){
            try{
              if(ref.kind==='courses'){
                const course=this.sources.course?.(id);if(course)selected.push({id:course.id,title:course.title,goal:course.goal});else mismatch='not-found';
              }else{
                const doc=this.sources.artifact?.(id);if(doc)selected.push({id:doc.artifact.id,title:doc.artifact.title,kind:doc.artifact.kind,summary:doc.artifact.summary.slice(0,400)});else mismatch='not-found';
              }
            }catch{mismatch='not-found';}
          }
          items=selected.length;truncated=ref.list.total>selected.length;data={...data,matchingRowsReportedByView:ref.list.total,rows:selected};
        }else data={...data,selection:'No visible list supplied; no rows assumed.'};
      }else if(ref.kind==='learning'){
        const learning=await this.sources.learning?.();
        if(!learning)mismatch='source-unavailable';
        else{
          const selected=ref.skillId?learning.skills.filter(s=>s.id===ref.skillId):learning.skills.slice(0,6);
          if(ref.skillId&&!selected.length)mismatch='not-found';
          items=selected.length;truncated=learning.skills.length>selected.length;
          data={...data,observedAt:learning.observedAt,goal:learning.goal,notices:learning.notices.map(n=>({code:n.code,text:n.text.en})),
            skills:selected.map(s=>({id:s.id,label:s.label,level:s.level,assessment:s.assessment,evidenceCount:s.evidenceIds.length})),
            nextActions:learning.actions.slice(0,3).map(a=>({id:a.id,title:a.title,date:a.date,status:a.status})),
            pending:learning.checkpoints.slice(0,3).map(c=>({id:c.id,skill:c.skillId,status:c.status,next:c.next}))};
        }
      }else if(ref.kind==='workflows'){
        const workflows=await this.sources.workflows?.();
        if(!workflows)mismatch='source-unavailable';
        else{
          const selected=ref.workflowId?workflows.workflows.filter(w=>w.id===ref.workflowId):workflows.workflows.slice(0,6);
          if(ref.workflowId&&!selected.length)mismatch='not-found';items=selected.length;truncated=workflows.workflows.length>selected.length;
          data={...data,observedAt:workflows.observedAt,workflows:selected.map(w=>({id:w.id,title:w.title.en,enabled:w.enabled,nextPlannedAt:w.nextAt,lastRun:w.lastRun,
            stages:ref.workflowId?w.stages.slice(0,7).map(s=>({id:s.id,title:s.title.en,owner:s.owner,state:s.state})):undefined}))};
        }
      }else if(ref.kind==='usage'){
        const usage=await this.sources.usage?.();
        data={...data,flow:ref.flow,filters:ref.filters??{}};
        if(!usage)mismatch='source-unavailable';
        else{
          const workspace=ref.flow?await this.sources.snapshot():null;
          let allowed:Set<string>|null=null;
          if(ref.flow&&workspace){
            const [kind,...rest]=ref.flow.split(':'),id=rest.join(':');
            const task=kind==='tache'?workspace.tickets.find(t=>t.id===id||t.aliases?.includes(id)):null;
            const taskIds=new Set(task?[task.id,...task.aliases??[]]:[]);
            const threads=kind==='fil'?workspace.threads.filter(t=>t.id===id):task?workspace.threads.filter(t=>t.ticketIds.some(key=>taskIds.has(key))):[];
            allowed=new Set(threads.flatMap(t=>t.sessionIds));
            // Current flow links describe whole sessions, not per-task token attribution.
            if(kind==='fil'?!threads.length:!task)mismatch='not-found';
          }
          const canonical=(id:string)=>workspace?.sessions.find(s=>s.id===id||s.identity?.aliases.includes(id))?.id??id;
          if(allowed)allowed=new Set([...allowed].map(canonical));
          const days=ref.filters?.days??14,cutoff=new Date(Date.now()-(days-1)*86_400_000).toLocaleDateString('en-CA',{timeZone:boardTimezone()});
          const selected=usage.agents.filter(a=>(!allowed||allowed.has(canonical(a.sessionId)))&&a.date>=cutoff&&(!ref.filters?.provider||ref.filters.provider==='all'||a.provider===ref.filters.provider)&&(!ref.filters?.model||ref.filters.model==='all'||(a.model??'')===ref.filters.model));
          const totals=new Map<string,{provider:string;model:string|null;output:number|null;input:number|null;sessions:Set<string>}>();
          for(const a of selected){const key=JSON.stringify([a.provider,a.model]),v=totals.get(key)??{provider:a.provider,model:a.model,output:0,input:0,sessions:new Set<string>()};
            v.output=v.output===null||a.tokens.output===null?null:v.output+a.tokens.output;
            v.input=v.input===null||a.tokens.inputTotal==null?null:v.input+a.tokens.inputTotal;
            v.sessions.add(canonical(a.sessionId));totals.set(key,v);}
          const groups=[...totals.values()];items=Math.min(10,groups.length);truncated=groups.length>10;
          data={...data,generatedAt:usage.generatedAt,models:groups.slice(0,10).map(g=>({...g,sessions:g.sessions.size})),
            accountLimitsOutsideFlow:usage.limits.map(l=>({provider:l.provider,window:l.window,usedPercent:l.usedPercent,observedAt:l.observedAt,availability:l.availability})),
            caveat:'Reported usage, not model quality or decoding speed. Flow totals cover linked sessions; chart samples are not attached.'};
        }
      }else{
        const snapshot=await this.sources.snapshot(),questions=snapshot.inputRequests??[];
        if(ref.kind==='today'){
          const waiting=questions.filter(q=>!q.answer&&!q.closed),recent=[...snapshot.sessions].filter(s=>!s.archived).sort((a,b)=>(b.lastInteractionAt?.at??b.lastActivityAt??'').localeCompare(a.lastInteractionAt?.at??a.lastActivityAt??''));
          items=Math.min(5,waiting.length)+Math.min(5,recent.length);truncated=waiting.length>5||recent.length>5;
          data={...data,date:today,workspace:snapshot.project.title,questions:waiting.slice(0,5).map(question),recentChats:recent.slice(0,5).map(chat),
            totals:{unansweredQuestions:waiting.length,knownChats:snapshot.sessions.length,openProcesses:snapshot.sessions.filter(s=>s.presence?.status==='open').length,tickets:snapshot.tickets.length},
            sourceWarnings:snapshot.warnings.slice(0,3)};
        }else if(ref.kind==='inbox'){
          const selected=ref.questionId?questions.find(q=>q.id===ref.questionId):null;
          if(ref.questionId&&!selected)mismatch='not-found';
          if(selected)items=1;
          data={...data,query:params(ref.query),filters:ref.list?.filters??{},
            ...(selected?{selected:{...question(selected),ask:selected.document?.ask??selected.text.slice(0,500)}}:rows(questions,ref.list?.ids,question,ref.list?.total))};
        }else if(ref.kind==='tickets'){
          const selected=ref.ticketId?snapshot.tickets.find(t=>t.id===ref.ticketId||t.aliases?.includes(ref.ticketId!)):null;
          if(ref.ticketId&&!selected)mismatch='not-found';
          if(selected)items=1;
          data={...data,project:ref.project,filters:ref.list?.filters??{},...(selected?{selected:ticket(selected)}:rows(snapshot.tickets,ref.list?.ids,ticket,ref.list?.total))};
        }else if(ref.kind==='agents'){
          const selected=ref.sessionId?snapshot.sessions.find(s=>s.id===ref.sessionId||s.identity?.aliases.includes(ref.sessionId!)):null;
          if(ref.sessionId&&!selected)mismatch='not-found';
          if(selected)items=1;
          data={...data,query:params(ref.query),filters:ref.list?.filters??{},...(selected?{selected:chat(selected)}:rows(snapshot.sessions,ref.list?.ids,chat,ref.list?.total))};
        }else if(ref.kind==='threads'){
          const selected=ref.threadId?snapshot.threads.find(t=>t.id===ref.threadId):null;
          if(ref.threadId&&!selected)mismatch='not-found';
          const project=(t:typeof snapshot.threads[number])=>({id:t.id,title:t.title,tickets:t.ticketIds.length,chats:t.sessionIds.length});
          if(selected)items=1;
          data={...data,...(selected?{selected:project(selected)}:rows(snapshot.threads,ref.list?.ids,project,ref.list?.total))};
        }else if(ref.kind==='exchanges'){
          const messages=this.sources.messages?.()??[];
          data={...data,query:params(ref.query),filters:ref.list?.filters??{},...rows(messages,ref.list?.ids,m=>({id:m.id,from:m.from,to:m.to,delivery:m.delivery?.state??null,text:m.text.slice(0,160)}),ref.list?.total)};
        }
      }
    }catch{mismatch='source-unavailable';data={page:ref.kind,limitation:'The page source could not be read. No substitute content was attached.'};}
    const full=redactCompanionText(`CURRENT PAGE\n${JSON.stringify({path,...data,mismatch},null,2)}`);
    truncated ||= full.length>3000;
    const body=full.length>3000?full.slice(0,2940)+'\n[Page summary truncated; attach a subject for detail.]':full;
    return {ref,path,capturedAt:new Date().toISOString(),revision:createHash('sha256').update(JSON.stringify([ref,body,mismatch])).digest('hex'),
      reused:false,updatedSincePreview:false,items,truncated,mismatch,text:body};
  }
}
