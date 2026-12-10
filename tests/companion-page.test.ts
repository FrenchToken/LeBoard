import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { CompanionPages, CompanionPageSchema } from '../server/companion-page';
import { demoLearning, demoWorkflows } from '../server/personal';

test('learning and workflow page context stays bounded and never attaches raw learner sources',async()=>{
  const learning=demoLearning(),workflows=demoWorkflows();
  const pages=new CompanionPages({snapshot:async()=>{throw Error('not needed');},session:async()=>null,question:()=>{throw Error('not needed');},thread:()=>null,
    learning:async()=>learning,workflows:async()=>workflows});
  const skill=await pages.capture({kind:'learning',skillId:'core:python'});
  assert.match(skill.path,/apprentissage\/core%3Apython/);assert.match(skill.text,/estimated/);assert.ok(skill.text.length<=3000);assert.doesNotMatch(skill.text,/demo\/learning/);
  const workflow=await pages.capture({kind:'workflows',workflowId:'learning-memory'});assert.match(workflow.path,/routines\/learning-memory/);assert.match(workflow.text,/waiting-human/);
  assert.equal((await pages.capture({kind:'learning',skillId:'missing'})).mismatch,'not-found');
  assert.equal(CompanionPageSchema.safeParse({kind:'learning',skillId:null,rawDocument:'not allowed'}).success,false);
});
import { CompanionContexts, type CompanionSources } from '../server/companion-context';
import { CompanionService } from '../server/companion';
import { CompanionStore } from '../server/companion-store';
import { BoardStore } from '../server/store';
import { BoardService } from '../server/service';
import { createApi } from '../server/app';
import { demoSnapshot, demoUsage } from '../server/demo';
import type { CompanionPageRef } from '../shared/companion-page';
import type { NewsEdition } from '../shared/news';
import type { WorkBriefEdition } from '../shared/work-brief';

const runtime={home:'/unused',dataDir:'/unused',port:47831,demo:true,config:{sessionRoots:[]}};
const nativeId='33333333-3333-4333-8333-333333333333';
const until=async(check:()=>boolean)=>{for(let i=0;i<200;i++){if(check())return;await new Promise(r=>setTimeout(r,5));}assert.ok(check());};
const tr=(en:string)=>({en,fr:en});
function sources(){
  const workspace=demoSnapshot();
  const news={id:'news:2026-10-19',date:'2026-10-19',status:'complete',attempt:1,finishedAt:'2026-10-19T08:00:00Z',items:[],coverage:[],
    brief:{lede:tr('Earlier edition'),stories:[{id:'story-old',headline:tr('Earlier headline'),takeaway:tr('Earlier takeaway'),itemIds:[]}],alsoNoted:[]}} as unknown as NewsEdition;
  const work={id:'work:2026-10-19',date:'2026-10-19',sourceDate:'2026-10-18',status:'complete',finishedAt:'2026-10-19T08:00:00Z',startedAt:'2026-10-19T07:00:00Z',
    sessions:[],github:[],topics:[{id:'topic-old',title:tr('Earlier topic'),summary:tr('Source-date summary'),nextStep:tr('Verify the change'),outcomes:[],decisions:[],sessionIds:[],githubIds:[]}]} as unknown as WorkBriefEdition;
  const source:CompanionSources={snapshot:async()=>workspace,session:async()=>null,question:()=>{throw Error('No question requested');},thread:()=>null,
    newsEdition:(id,attempt)=>id===news.id&&(attempt===undefined||attempt===1)?news:null,
    workEdition:id=>id===work.id?work:null,usage:async()=>demoUsage(),messages:()=>[],activity:()=>null};
  return {source,workspace,news,work};
}

test('page envelopes use canonical filtered rows, stay bounded, and never expand other chat histories',async()=>{
  const f=sources();let transcripts=0;f.source.session=async()=>{transcripts++;return null;};
  f.workspace.tickets[0].body='PRIVATE_BODY_NOT_ON_THE_LIST';
  const pages=new CompanionPages(f.source),ref:CompanionPageRef={kind:'tickets',project:null,ticketId:null,list:{ids:[f.workspace.tickets[0].id],total:1,filters:{search:'Only this row'}}};
  const context=await pages.capture(ref);
  assert.match(context.text,new RegExp(f.workspace.tickets[0].id));
  assert.doesNotMatch(context.text,/PRIVATE_BODY_NOT_ON_THE_LIST/);assert.equal(context.items,1);assert.equal(transcripts,0);
  const empty=await pages.capture({...ref,list:{ids:[],total:0}});assert.equal(empty.items,0);assert.doesNotMatch(empty.text,new RegExp(f.workspace.tickets[0].title));
  for(const t of f.workspace.tickets)t.title='x'.repeat(2000);
  const bounded=await pages.capture({...ref,list:{ids:f.workspace.tickets.map(t=>t.id).slice(0,10),total:100}});
  assert.ok(bounded.text.length<=3000);assert.equal(bounded.truncated,true);
  assert.equal(CompanionPageSchema.safeParse({...ref,list:{ids:Array(11).fill('x'),total:11}}).success,false);
  assert.equal(CompanionPageSchema.safeParse({kind:'today',draft:'NEVER_ATTACH'}).success,false);
});

test('dated pages and subjects retain the displayed edition and report missing or replaced versions',async()=>{
  const f=sources(),pages=new CompanionPages(f.source),contexts=new CompanionContexts(f.source);
  const ref:CompanionPageRef={kind:'briefing',requestedDate:'2026-10-21',editionId:f.news.id,editionAttempt:1,panel:'brief',storyId:'story-old'};
  const earlier=await pages.capture(ref);assert.equal(earlier.mismatch,null);assert.match(earlier.text,/2026-10-19/);assert.match(earlier.text,/displayedEarlierEdition/);
  assert.match(earlier.path,/\/matin\/2026-10-19/);
  const missing=await pages.capture({...ref,editionId:'news:missing'});assert.equal(missing.mismatch,'edition-replaced');assert.doesNotMatch(missing.text,/Earlier headline/);
  assert.equal((await pages.capture({...ref,editionId:null})).mismatch,'not-loaded');
  assert.equal((await pages.capture({...ref,editionAttempt:2})).mismatch,'edition-replaced');
  const story=await contexts.capture({kind:'story',id:'story-old',editionId:f.news.id,editionAttempt:1});assert.match(story.text,/Earlier headline/);
  const recall:CompanionPageRef={kind:'workBrief',panel:'recall',requestedDate:'2026-10-19',editionId:f.work.id,editionVersion:f.work.finishedAt!,topicId:'topic-old'};
  assert.equal((await pages.capture(recall)).mismatch,null);
  assert.match((await pages.capture({...recall,requestedDate:null})).path,/\/reprise\/2026-10-19/);
  assert.equal((await pages.capture({...recall,editionVersion:'a-new-version'})).mismatch,'edition-replaced');
  assert.equal((await pages.capture({...recall,topicId:'gone'})).mismatch,'not-found');
  const topic=await contexts.capture({kind:'topic',id:'topic-old',editionId:f.work.id,editionVersion:f.work.finishedAt!});assert.match(topic.text,/Source-date summary/);
});

test('every board route has a bounded page receipt, including unavailable and explicitly empty sources',async()=>{
  const f=sources(),pages=new CompanionPages(f.source);
  const refs:CompanionPageRef[]=[{kind:'today'},{kind:'briefing',requestedDate:null,editionId:null,panel:'sources',storyId:null},
    {kind:'workBrief',panel:'today'},{kind:'inbox',query:'?tab=answered',questionId:null,list:{ids:[],total:0}},
    {kind:'tickets',project:'none',ticketId:null,list:{ids:[],total:0}},
    {kind:'agents',query:'?view=graph',sessionId:null,list:{ids:[],total:0}},
    {kind:'threads',threadId:null},{kind:'exchanges',query:'?agent=none'},{kind:'usage',flow:null,filters:{days:7,provider:'codex'}}];
  for(const ref of refs){const r=await pages.capture(ref);assert.equal(r.ref.kind,ref.kind);assert.ok(r.path.startsWith('/'));assert.ok(r.text.length<=3000);}
  f.source.snapshot=async()=>{throw Error('PRIVATE_ERROR_PAYLOAD');};
  const failed=await pages.capture({kind:'today'});assert.equal(failed.mismatch,'source-unavailable');assert.doesNotMatch(failed.text,/PRIVATE_ERROR_PAYLOAD/);
});

test('an unlinked usage task stays empty and a legacy ticket alias keeps its actual linked scope',async()=>{
  const f=sources(),pages=new CompanionPages(f.source),task=f.workspace.tickets[0];task.aliases=['legacy-ticket'];
  f.workspace.threads=[];
  const empty=await pages.capture({kind:'usage',flow:`tache:${task.id}`});assert.equal(empty.items,0);assert.equal(empty.mismatch,null);
  f.workspace.threads=[{id:'work',title:'Scope',ticketIds:['legacy-ticket'],sessionIds:['demo:codex'],createdAt:'2026-10-21T00:00:00Z',updatedAt:'2026-10-21T00:00:00Z'}];
  const scoped=await pages.capture({kind:'usage',flow:`tache:${task.id}`});assert.equal(scoped.mismatch,null);assert.equal(scoped.items,1);
  assert.match(scoped.text,/gpt-demo/);assert.doesNotMatch(scoped.text,/claude-demo/);
});

test('page context is frozen per send, reused only within a completed native segment, and immutable across retries',async()=>{
  const db=new DatabaseSync(':memory:'),store=new CompanionStore(db),f=sources();const prompts:string[]=[];
  const service=new CompanionService({...runtime,demo:false},store,f.source,async()=>{},async input=>{
    prompts.push(input.prompt);input.onSession(input.sessionId??nativeId);return {nativeId:input.sessionId??nativeId,text:'A visible explanation.'};
  });
  try{
    const input={requestId:randomUUID(),provider:'codex' as const,text:'What is on this page?',context:null,page:{kind:'today' as const}};
    const first=service.create(input);await until(()=>store.turn(first.turn.id).status==='completed');
    const page=store.turn(first.turn.id).page!;assert.match(prompts[0],/^<board-page url="http:\/\/127\.0\.0\.1:\d+\/" /);
    assert.equal(service.create(input).created,false);assert.equal(prompts.length,1);
    assert.throws(()=>service.create({...input,page:{kind:'tickets',project:null,ticketId:null}}),/COMPANION_REQUEST_CONFLICT/);
    const next={requestId:randomUUID(),provider:'codex' as const,text:'Go on',context:null,page:{kind:'today' as const},expectedSegmentId:first.turn.segmentId};
    const second=service.send(first.conversation.id,next);await until(()=>store.turn(second.turn.id).status==='completed');
    assert.equal(store.turn(second.turn.id).page?.reused,true);
    f.workspace.tickets=[];
    const third=service.send(first.conversation.id,{...next,requestId:randomUUID(),expectedPageRevision:page.revision});
    await until(()=>store.turn(third.turn.id).status==='completed');
    assert.equal(store.turn(third.turn.id).page?.updatedSincePreview,true);assert.equal(store.turn(third.turn.id).page?.reused,false);
    assert.equal(store.turn(first.turn.id).page?.text,page.text);
    assert.ok(!('text' in store.update(first.turn.id,0).turn.page!));
    const omitted=service.send(first.conversation.id,{...next,requestId:randomUUID(),page:null});await until(()=>store.turn(omitted.turn.id).status==='completed');
    assert.equal(store.turn(omitted.turn.id).page,null);assert.match(prompts.at(-1)!,/No page was sent with this message/);
  }finally{await service.shutdown();db.close();}
});

test('page previews validate structured references, read only, and never create a model turn',async()=>{
  const db=new BoardStore(':memory:'),service=new BoardService(runtime,db),app=createApi(service);
  const headers={'Content-Type':'application/json',Origin:'http://127.0.0.1:47831','X-Master-Board-Action':'local'};
  try{
    const body=JSON.stringify({page:{kind:'today'}});
    const ok=await app.request('/api/companion/page-preview',{method:'POST',headers,body});assert.equal(ok.status,200);
    assert.equal((await ok.json() as any).ref.kind,'today');assert.equal(service.companionStore.list().length,0);
    assert.equal((await app.request('/api/companion/page-preview',{method:'POST',headers:{...headers,Origin:'https://other.example'},body})).status,403);
    assert.equal((await app.request('/api/companion/page-preview',{method:'POST',headers,body:JSON.stringify({page:{kind:'url',url:'file:///private'}})})).status,400);
    const news=service.news.snapshot([],new Date().toISOString(),true).edition!;
    const story=news.brief!.stories[0];
    const detail=await app.request(`/api/companion/context?kind=story&id=${encodeURIComponent(story.id)}&editionId=${encodeURIComponent(news.id)}&editionAttempt=${news.attempt}`);
    assert.equal(detail.status,200);assert.equal((await detail.json() as any).ref.id,story.id);
    const work=service.workBrief.snapshot().edition!;
    assert.equal(service.workBrief.contextEdition(work.id)?.date,work.date);
  }finally{await service.companion.shutdown();await service.continuations.shutdown();db.close();}
});
