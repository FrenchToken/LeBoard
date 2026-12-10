import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { NativeChatTurn, NativeSessionIntegration } from '../shared/native-chat';
import { NativeChatWork, ChangedFiles } from '../src/components/NativeChatWork';
import { api } from '../src/api';
import { nativeChatStore, outgoingMessages, readDraft, writeDraft } from '../src/lib/nativeChat';
import { projectHistoryWork } from '../src/lib/chatWhileWorking';
import './private-patterns';

const makeTurn=():NativeChatTurn=>({id:randomUUID(),requestId:randomUUID(),sessionId:`codex:${randomUUID()}`,nativeId:randomUUID(),provider:'codex',
  status:'completed',text:'Synthetic prompt',reply:'Synthetic reply',startedAt:'2026-01-01T00:00:00Z',finishedAt:'2026-01-01T00:02:05Z',error:null,
  activity:[{id:'read',kind:'tool',title:'Read synthetic source',detail:'Detailed output stays folded',status:'completed'},
    {id:'write',kind:'tool',title:'Edit synthetic source',detail:'Synthetic change',status:'completed',files:['src/sample.ts']}]});

test('finished work renders one quiet fold, and changed files stay below the answer',()=>{
  const turn=makeTurn();
  const html=renderToStaticMarkup(createElement(NativeChatWork,{turn}));
  assert.match(html,/Worked for 2m 05s · 2 tools · 1 file/);
  assert.match(html,/aria-expanded="false"/);assert.ok(!html.includes('Detailed output stays folded'));
  const files=renderToStaticMarkup(createElement(ChangedFiles,{turn}));
  assert.match(files,/<code>src\/sample.ts<\/code>/);
});

test('live work renders one current row and keeps older steps behind one disclosure',()=>{
  const turn=makeTurn();turn.status='running';turn.finishedAt=null;turn.activity[1].status='running';
  const html=renderToStaticMarkup(createElement(NativeChatWork,{turn}));
  assert.equal((html.match(/data-live-work/g)??[]).length,1);assert.match(html,/Edit synthetic source/);assert.match(html,/\+1 earlier step/);
  assert.ok(!html.includes('Detailed output stays folded'));
  turn.activity=[];turn.reply='';const thinking=renderToStaticMarkup(createElement(NativeChatWork,{turn}));
  assert.match(thinking,/nchat-work__thinking/);assert.match(thinking,/Thinking/);
});

test('the optimistic message survives a steer acknowledgement until its exact server copy arrives',()=>{
  const turn=makeTurn();turn.status='running';
  const id=randomUUID();
  const entry={...nativeChatStore.get(turn.sessionId),snapshot:{turn,queue:[]} as unknown as NativeSessionIntegration,
    send:{phase:'accepted' as const,requestId:id,turnId:turn.id,text:'Synthetic correction'}};
  assert.equal(outgoingMessages(entry).length,1,'An HTTP receipt alone must not remove the optimistic bubble');
  turn.steers=[{id,text:'Synthetic correction',createdAt:new Date().toISOString(),status:'accepted'}];
  assert.equal(outgoingMessages(entry).length,0,'The exact server copy replaces it in one render');
});

test('#321: loaded history keeps every agent message visible and folds only the tool rows between them',()=>{
  const rows=projectHistoryWork([
    {id:'user-a',role:'user',text:'Synthetic question',createdAt:'2026-01-01T00:00:00Z'},
    {id:'plan',role:'assistant',text:'I will inspect the source.',createdAt:'2026-01-01T00:00:01Z'},
    {id:'tool',role:'system',text:'Synthetic output',createdAt:'2026-01-01T00:00:02Z',activity:{type:'tool',title:'Read source'}},
    {id:'final',role:'assistant',text:'The final answer.',createdAt:'2026-01-01T00:02:05Z'},
    {id:'user-b',role:'user',text:'Next question',createdAt:'2026-01-01T00:03:00Z'},
    {id:'reply-b',role:'assistant',text:'Second answer',createdAt:'2026-01-01T00:03:01Z'},
  ]);
  assert.deepEqual(rows.map(row=>'kind' in row?'work':row.id),['user-a','plan','work','final','user-b','reply-b']);
  const work=rows[2];assert.ok('kind' in work);
  assert.deepEqual(work.events.map(event=>event.id),['tool']);
  assert.equal(work.startedAt,'2026-01-01T00:00:01Z');assert.equal(work.finishedAt,'2026-01-01T00:02:05Z');
});

test('queue strip actions wait for a safe withdrawal, preserve the draft, and use the selected item',async()=>{
  const originalWindow=Object.getOwnPropertyDescriptor(globalThis,'window');
  Object.defineProperty(globalThis,'window',{configurable:true,value:{clearTimeout,setTimeout}});
  const old={read:api.nativeChat,remove:api.nativeChatQueueRemove,send:api.nativeChatQueueSend};
  const turn=makeTurn(),item={id:randomUUID(),text:'Synthetic queued text',images:[]};
  let snapshot={sessionId:turn.sessionId,activated:true,turn,queue:[item],prompts:[]} as unknown as NativeSessionIntegration;
  const load=async()=>{nativeChatStore.load(turn.sessionId);for(let i=0;i<20&&nativeChatStore.get(turn.sessionId).loading;i++)await new Promise(resolve=>setTimeout(resolve,0));};
  api.nativeChat=async()=>snapshot;
  let selected='',editing:boolean|undefined,refuse=true;
  api.nativeChatQueueRemove=async(_session,id,edit)=>{
    selected=id;editing=edit;if(refuse)throw Error('Synthetic withdrawal unavailable');
    snapshot={...snapshot,queue:snapshot.queue.filter(item=>item.id!==id)};return snapshot;
  };
  api.nativeChatQueueSend=async(_session,id)=>{selected=id;return snapshot;};
  try{
    await load();writeDraft(turn.sessionId,'Existing synthetic draft');
    await nativeChatStore.editQueued(turn.sessionId,item.id);
    assert.equal(readDraft(turn.sessionId),'Existing synthetic draft','A failed withdrawal must not create an editable copy');
    refuse=false;await nativeChatStore.editQueued(turn.sessionId,item.id);
    assert.equal(selected,item.id);assert.equal(editing,true);
    assert.equal(readDraft(turn.sessionId),'Existing synthetic draft\nSynthetic queued text');
    snapshot={...snapshot,queue:[item]};await load();
    await nativeChatStore.sendQueued(turn.sessionId,item.id);assert.equal(selected,item.id);
    await nativeChatStore.removeQueued(turn.sessionId,item.id);assert.equal(nativeChatStore.get(turn.sessionId).snapshot?.queue.length,0);
  }finally{
    api.nativeChat=old.read;api.nativeChatQueueRemove=old.remove;api.nativeChatQueueSend=old.send;
    if(originalWindow)Object.defineProperty(globalThis,'window',originalWindow);else Reflect.deleteProperty(globalThis,'window');
  }
});

test('an opened compaction summary masks private text until his reveal',async()=>{
  const { ActivityRun, RowMemory } = await import('../src/components/ConversationReader');
  const { I18nProvider } = await import('../src/i18n');
  const wrap=(child:any)=>createElement(I18nProvider,null,child);
  const event={id:'c1',role:'system' as const,text:"Summary: zephyr zephyr on Monday.",createdAt:'2026-11-07T10:00:00Z',activity:{type:'system' as const,title:'Conversation compacted',compaction:true as const}};
  const open=new Map([['row:c1',true]]);
  const html=renderToStaticMarkup(wrap(createElement(RowMemory.Provider,{value:open},createElement(ActivityRun,{events:[event]}))));
  assert.match(html,/Conversation compacted/);assert.match(html,/aria-expanded="true"/);
  assert.ok(!html.includes("zephyr"),'private text never shows in the opened row');
  const plain=renderToStaticMarkup(wrap(createElement(RowMemory.Provider,{value:open},createElement(ActivityRun,{events:[{...event,text:'Summary: the build passed.'}]}))));
  assert.match(plain,/the build passed/);
});
