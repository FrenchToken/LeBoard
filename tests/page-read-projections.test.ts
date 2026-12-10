import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BoardStore } from '../server/store';
import { BoardService } from '../server/service';
import { createApi } from '../server/app';
import { shellAgent } from '../server/shell-agents';
import { seedDemoWorkBrief } from '../server/work-brief-demo';
import { WorkBriefStore } from '../server/work-brief-store';
import type { WorkTopic } from '../shared/work-brief';
import { latestReply, roleProblem, roleUnseen, waitingMessages } from '../src/lib/personalAgents';
import { hasText, orderedTopics } from '../src/lib/workBrief';
import { privateRow } from '../src/lib/todayPage';
import { api } from '../src/api';
import { RECALL_PRIVACY_ROUTE } from '../scripts/e2e/today-privacy-routes';
import './private-patterns';

test('small agent reads keep visible replies, failures and exact human send receipts', async () => {
  const home=mkdtempSync(join(tmpdir(),'mb-page-read-')),store=new BoardStore(':memory:');
  const service=new BoardService({home,dataDir:home,demo:true,port:1,config:{sessionRoots:[]}},store),app=createApi(service);
  const base=service.personalAgents.snapshot('coach'),run={id:'synthetic-run',role:'coach',nativeId:base.nativeId,status:'completed',startedAt:'2026-11-03T08:00:00Z',finishedAt:'2026-11-03T08:01:00Z',reply:'Synthetic history. '.repeat(5000),error:null} as any;
  const queued={id:'queued',role:'coach',source:'human',type:'human-message',key:'exact-request',state:'queued',createdAt:'2026-11-03T08:00:00Z',runId:null,payload:{text:'Synthetic waiting message',requestId:'exact-request'}} as any;
  const agent={...base,runs:[run],lastRun:run,events:[queued,{...queued,id:'done',key:'completed-request',state:'completed'},{...queued,id:'automatic',type:'evidence'}],
    inbox:{unseenCount:2,seenAt:null,latestReply:{runId:run.id,nativeId:run.nativeId,at:run.finishedAt,text:'Synthetic current reply'}}};
  try{
    const small=shellAgent(agent);
    assert.deepEqual(latestReply(small),latestReply(agent));assert.equal(roleUnseen(small),roleUnseen(agent));
    assert.deepEqual(roleProblem(small),roleProblem(agent));assert.deepEqual(waitingMessages(small),waitingMessages(agent));
    assert.ok(small.events.some(event=>event.key==='completed-request'&&event.payload.requestId==='exact-request'));
    assert.ok(JSON.stringify(small).length<JSON.stringify(agent).length/10);
    service.personalAgents.all=()=>[agent];
    const full=await (await app.request('/api/personal-agents')).json(),shell=await (await app.request('/api/personal-agents?view=shell')).json();
    assert.equal(full.agents[0].runs[0].reply,run.reply);assert.equal(shell.agents[0].runs[0].reply,'');
    assert.equal('batches' in shell.reader,false);assert.deepEqual(latestReply(shell.agents[0]),latestReply(agent));
  }finally{store.close();rmSync(home,{recursive:true,force:true});}
});

test('Today preview preserves the three displayed topics and all their privacy inputs without fetching full editions', () => {
  const store=new BoardStore(':memory:');
  const home=mkdtempSync(join(tmpdir(),'mb-preview-'));
  const service=new BoardService({home,dataDir:home,demo:true,port:1,config:{sessionRoots:[]}},store);
  try{
    seedDemoWorkBrief(service.workBrief);
    const snapshot=service.workBrief.snapshot(new Date(),undefined,true),edition=snapshot.edition!;
    edition.topics=[0,1,2,3,4].map(i=>({...edition.topics[0],id:`topic-${i}`}));
    edition.priorityTopicIds=['topic-4','topic-2'];edition.summary={en:'Synthetic large summary. '.repeat(10000),fr:''};
    service.workBrief.save(edition);
    const full=service.workBrief.snapshot(new Date(),undefined,true);
    assert.equal(full.edition,full.lastGood,'the current edition is decoded once');
    const expected=orderedTopics(full.edition!).map(entry=>entry.topic).slice(0,3);
    service.workBrief.get=()=>{throw Error('A small read fetched a full edition');};
    const status=service.workBrief.wakeStatus(new Date(),true),preview=service.workBrief.preview(new Date(),true);
    assert.deepEqual(status,{today:full.today,enabled:full.enabled,running:full.running,catchUpDue:full.catchUpDue,demo:true});
    assert.deepEqual(orderedTopics(preview.edition!).map(entry=>entry.topic),expected);
    assert.equal('summary' in preview.edition!,false);assert.ok(JSON.stringify(preview).length<10000);
  }finally{store.close();rmSync(home,{recursive:true,force:true});}
});

test('the shared browser reads request the shell, wake status and Today preview projections', async t => {
  const paths:string[]=[];
  t.mock.method(globalThis,'fetch',async(path:string)=>{paths.push(path);return new Response('{}',{headers:{'content-type':'application/json'}});});
  await api.personalAgents(undefined,'agents:known');await api.workBriefStatus();await api.workBriefPreview();
  assert.deepEqual(paths,['/api/personal-agents?view=shell&known=agents%3Aknown','/api/work-brief/status','/api/work-brief/preview']);
});

test('Today preview retains private topics, their full privacy inputs and their link identities', async t => {
  const board = new BoardStore(':memory:'), store = new WorkBriefStore(board.db);
  const now = new Date('2026-11-04T10:00:00Z');
  const text = (en: string, fr = en) => ({ en, fr });
  const neutral: WorkTopic = {
    id: 'synthetic-topic', title: text('Synthetic topic'), summary: text('Synthetic summary.'),
    outcomes: [text('The synthetic check passed.')], decisions: [], nextStep: text('Read the synthetic report.'),
    sessionIds: [], githubIds: [],
  };
  const cases: Record<string, Partial<WorkTopic>> = {
    title: { title: text("Synthetic zephyr topic") },
    summary: { summary: text('Synthetic summary.', "zephyr fictive envoyée.") },
    outcomes: { outcomes: [text("The synthetic zephyr replied.")] },
    decisions: { decisions: [text("Keep the synthetic zephyr private.")] },
    nextStep: { nextStep: text('Read the synthetic report.', "Lire la zephyr fictive.") },
    id: { id: "synthetic-zephyr-topic" },
  };
  try {
    seedDemoWorkBrief(store, now);
    const edition = store.get(store.wakeStatus(now, true).today)!;
    for (const [field, changes] of Object.entries(cases)) await t.test(field, () => {
      const topic = { ...neutral, ...changes };
      edition.topics = [
        { ...neutral, id: 'blank', title: text('  ') },
        { ...neutral, id: 'public-first' }, { ...neutral, id: 'public-second' },
        topic, { ...neutral, id: 'public-last' },
      ];
      edition.priorityTopicIds = ['blank', topic.id, 'public-second'];
      store.save(edition);
      const displayed = orderedTopics(edition).map(entry => entry.topic).filter(entry => hasText(entry.title)).slice(0, 3);
      const preview = store.preview(now, true).edition!;
      assert.deepEqual(orderedTopics(preview).map(entry => entry.topic), displayed);
      assert.deepEqual(preview.topics[0], topic, `${field}: the reveal keeps the original text and topic ID`);
      const projected = preview.topics[0];
      assert.equal(privateRow([projected.title, projected.summary, projected.outcomes, projected.nextStep, projected.decisions, projected.id]), true,
        `${field}: Today still recognises the private row`);
      assert.equal('sessions' in preview, false);
      assert.equal('summary' in preview, false);
    });
  } finally { board.close(); }
});

test('the privacy browser fixture intercepts the full recall and Today preview requests', async t => {
  const requests: string[] = [];
  t.mock.method(globalThis, 'fetch', async (path: string) => {
    requests.push(path);
    return new Response('{}', { headers: { 'content-type': 'application/json' } });
  });
  await api.workBrief(null);
  await api.workBriefPreview();
  for (const path of requests) assert.ok(RECALL_PRIVACY_ROUTE.test(new URL(path, 'http://fixture.invalid').href),
    `${path} must receive the synthetic privacy fixture`);
  assert.equal(RECALL_PRIVACY_ROUTE.test('http://fixture.invalid/api/work-brief/status'), false);
});
