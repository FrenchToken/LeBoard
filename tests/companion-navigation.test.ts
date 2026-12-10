import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sameSubject, listScope } from '../src/lib/pageContext';
import { chatPageStep, dockLayout, PANEL_MIN, PAGE_MIN } from '../src/lib/dockLayout';
import { CompanionPageSchema } from '../server/companion-page';

test('a pinned story or topic from an old edition version remains distinct from the current subject',()=>{
  const story={kind:'story' as const,id:'story',editionId:'edition',editionAttempt:1};
  assert.equal(sameSubject(story,{...story,editionAttempt:2}),false);
  assert.equal(sameSubject(story,{...story,editionAttempt:undefined}),false);
  assert.equal(sameSubject(story,{...story}),true);
  const topic={kind:'topic' as const,id:'topic',editionId:'work',editionVersion:'older'};
  assert.equal(sameSubject(topic,{...topic,editionVersion:'current'}),false);
  assert.equal(sameSubject(topic,{...topic,editionVersion:undefined}),false);
  assert.equal(sameSubject({...topic,editionVersion:undefined},{...topic,editionVersion:undefined}),true);
});

test('the open chat takes half of the central area until dragged, and the page keeps its minimum',()=>{
  assert.deepEqual(dockLayout(1440,true,null),{mode:'dock',compactNav:false,column:594,width:594,max:708});
  assert.equal(dockLayout(1280,true,null).width,514);
  assert.equal(dockLayout(1280,true,400).width,400,'your width');
  assert.equal(dockLayout(1280,true,5000).width,dockLayout(1280,true,5000).max,'never past the page minimum');
  assert.equal(dockLayout(1280,true,null,true).width,608,'a folded sidebar gives the central area more room');
  assert.equal(dockLayout(1280,false,400).column,0,'closed, no column');
  assert.equal(dockLayout(390,true,400).mode,'narrow');
  assert.equal(dockLayout(920,true,null).compactNav,true,'a small window folds the sidebar first');
});

test('the dock uses the chosen sidebar width and switches to compact navigation before squeezing the page',()=>{
  assert.equal(dockLayout(1440,true,null,false,360).width,540);
  assert.equal(dockLayout(1100,true,null,false,360).compactNav,true);
  assert.equal(dockLayout(1100,true,null,false,200).compactNav,false);
  for(const nav of [200,252,320,360]) for(const viewport of [900,1024,1280,1440]){
    const layout=dockLayout(viewport,true,10000,false,nav);
    assert.ok(viewport-(layout.compactNav?64:nav)-layout.width>=PAGE_MIN);
  }
});

test('the side chat leaves the Agents pages, stays when reopened there, and comes back after',()=>{
  const open={open:true,keptOnChatPage:false,reopenAfterChatPage:false};
  const there=chatPageStep(open,true);
  assert.deepEqual(there,{open:false,keptOnChatPage:false,reopenAfterChatPage:true},'arriving closes it');
  assert.deepEqual(chatPageStep(there,false),open,'leaving brings it back');
  assert.deepEqual(chatPageStep(there,true),there,'a repeat changes nothing');
  const kept={open:true,keptOnChatPage:true,reopenAfterChatPage:false};
  assert.deepEqual(chatPageStep(kept,true),kept,'reopened there, a reload keeps it open');
  assert.deepEqual(chatPageStep(kept,false),open,'and it stays open after');
  const closed={open:false,keptOnChatPage:false,reopenAfterChatPage:false};
  assert.deepEqual(chatPageStep(closed,true),closed);assert.deepEqual(chatPageStep(closed,false),closed,'closed by hand stays closed');
});

test('all dock widths fit the page and separator bounds, and long display filters remain valid API input',()=>{
  for(const viewport of [390,860,899,900,920,943,944,1024,1180,1280,1440,1920]){
    for(const preferred of [null,320,380,640,1400]){
      const layout=dockLayout(viewport,true,preferred);
      if(layout.mode!=='dock')continue;
      const sidebar=layout.compactNav?64:viewport<=1180?224:252;
      assert.ok(layout.width>=PANEL_MIN&&layout.width<=layout.max);
      assert.ok(viewport-sidebar-layout.width>=PAGE_MIN);
      assert.equal(layout.column,layout.width);
    }
  }
  const scope=listScope(['exact-id'],1,{search:'a'.repeat(2000)});
  assert.deepEqual(scope.ids,['exact-id']);assert.ok(scope.filters!.search.endsWith('…'));
  assert.equal(CompanionPageSchema.safeParse({kind:'tickets',project:null,ticketId:null,list:scope}).success,true);
});
