import { test } from 'node:test';
import assert from 'node:assert/strict';
import { demoSnapshot } from '../server/demo';
import type { AgentSession, AgentPreferences } from '../shared/contracts';
import { buildChatModel, chatComparator, disambiguate, primaryRecent, isPrimary } from '../src/lib/chats';
import { nativeActionsOf } from '../src/lib/native';
import { buildGraph } from '../src/lib/chatGraph';
import { lineageOf, folderTails, readRosterFilters } from '../src/lib/roster';
import { NO_PREFERENCES, reducePreferences, effectivePreferences, type PreferenceState } from '../src/state/preferences';

const row=(id:string,hour:string,project='p'):AgentSession=>({...demoSnapshot().sessions[0],id,nativeId:id,title:id,nativeName:id,nativeTitle:null,identity:undefined,registration:null,
  preferences:{...NO_PREFERENCES},archived:null,spawnedBy:null,lastInteractionAt:{at:`2026-10-21T${hour}:00:00Z`,source:'Synthetic interaction'},project:{id:project,name:project,root:`/example/${project}`,source:'cwd'}});
const family=()=>{
  const parent=row('parent','10'),recent=row('recent','11'),other=row('other','09','q');
  const child:AgentSession={...row('child','12'),spawnedBy:{parentSessionId:'parent',parentNativeId:'parent',childRef:'child',address:'conversation',source:'Synthetic spawn',relation:'spawn'}};
  return {parent,recent,child,other};
};
const env=(sessions:AgentSession[])=>({sessions,lineage:lineageOf(sessions,new Map(sessions.map(s=>[s.id,s]))),needsOf:(s:AgentSession)=>s.id==='child'?1:0,providerLabel:(s:AgentSession)=>s.provider,keep:new Set<string>()});
const filters=readRosterFilters('?group=project');

test('projects follow recency, child activity does not move the parent, and a child search retains parent context',()=>{
  const {parent,recent,child,other}=family(),e=env([parent,recent,child,other]);
  const model=buildChatModel(e,filters,folderTails(e.sessions.map(s=>s.directory)));
  assert.deepEqual(model.groups.map(g=>g.key),['p','q']);
  assert.deepEqual(model.groups[0].nodes.map(n=>n.session.id),['recent','parent']);
  assert.equal(model.nodes.get('parent')?.children[0].session.id,'child');
  assert.equal(model.nodes.get('parent')?.descendantNeeds,1);
  const found=buildChatModel(e,{...filters,q:'child'},new Map());
  assert.equal(found.nodes.get('parent')?.context,true);
  assert.equal(found.nodes.get('parent')?.children[0].context,false);
});

test('pinning or promoting a child gives one full row and preserves its real graph relationship',()=>{
  const {parent,recent,child,other}=family();
  child.preferences={...NO_PREFERENCES,pinned:true,pinnedAt:'2026-10-21T10:00:00Z'};
  let e=env([parent,recent,child,other]),model=buildChatModel(e,filters,new Map());
  assert.deepEqual(model.pinned.map(n=>n.session.id),['child']);
  assert.equal(model.nodes.get('parent')?.children.length,0);
  assert.deepEqual(model.nodes.get('parent')?.stubs.map(s=>s.id),['child']);
  assert.equal(model.nodes.size,4);
  assert.equal(model.groups[0].needs,1);
  child.preferences={...NO_PREFERENCES,promoted:true};e=env([parent,recent,child,other]);model=buildChatModel(e,filters,new Map());
  assert.equal(model.groups[0].nodes[0].session.id,'child');
  assert.equal(model.groups[0].needs,1,'A promoted child must not double its project question count');
  const graph=buildGraph(e,{...filters,view:'graph'},null,new Set());
  assert.equal(graph.unlinked,2);
  assert.equal(graph.bands.flatMap(b=>b.edges).find(edge=>edge.to==='child')?.kind,'spawn');
});

test('explicitly opening a standalone chat in the graph reveals it under the linked-only default',()=>{
  const solo=row('solo','11'),graph=buildGraph(env([solo]),{...filters,view:'graph'},solo.id,new Set());
  assert.ok(graph.bands.flatMap(b=>b.nodes).some(n=>n.session.id===solo.id));
  assert.equal(graph.bands.flatMap(b=>b.edges).length,0);
});

test('unknown interaction times stay last in both directions and identical UUID prefixes remain distinguishable',()=>{
  const known=row('known','10'),unknown={...row('unknown','08'),lastInteractionAt:null,lastActivityAt:null};
  for(const dir of ['asc','desc'] as const)assert.equal([unknown,known].sort(chatComparator('interaction',dir,()=>0))[1].id,'unknown');
  const a={...known,id:'codex:a',nativeId:'01a15e00-1111-4111-8111-000000000001',nativeName:'Review'},b={...a,id:'codex:b',nativeId:'01a15e00-2222-4222-8222-000000000002'};
  const names=disambiguate([a,b],new Map(),()=> 'Codex');
  assert.notEqual(names.get(a.id),names.get(b.id));
});

test('a late older pin response cannot undo a newer rename, nor can a refusal undo another successful change',()=>{
  const session=row('chat','10');
  const revision=(n:number,patch:Partial<AgentPreferences>):AgentPreferences=>({...NO_PREFERENCES,...patch,revision:n,updatedAt:`2026-10-21T10:00:0${n}Z`});
  let state:PreferenceState={};
  state=reducePreferences(state,{type:'change',key:'chat',id:'chat',seq:1,fields:{pinned:true}});
  state=reducePreferences(state,{type:'change',key:'chat',id:'chat',seq:2,fields:{titleOverride:'Release review'}});
  state=reducePreferences(state,{type:'confirm',key:'chat',seq:2,canonicalId:'chat',preferences:revision(2,{pinned:true,titleOverride:'Release review'})});
  state=reducePreferences(state,{type:'confirm',key:'chat',seq:1,canonicalId:'chat',preferences:revision(1,{pinned:true})});
  assert.equal(effectivePreferences(session,state.chat).titleOverride,'Release review');
  assert.equal(effectivePreferences(session,state.chat).pinned,true);
  state=reducePreferences(state,{type:'change',key:'chat',id:'chat',seq:3,fields:{titleOverride:'Refused name'}});
  state=reducePreferences(state,{type:'change',key:'chat',id:'chat',seq:4,fields:{promoted:true}});
  state=reducePreferences(state,{type:'confirm',key:'chat',seq:4,canonicalId:'chat',preferences:revision(3,{pinned:true,titleOverride:'Release review',promoted:true})});
  state=reducePreferences(state,{type:'refuse',key:'chat',seq:3});
  assert.equal(effectivePreferences(session,state.chat).titleOverride,'Release review');
  assert.equal(effectivePreferences(session,state.chat).promoted,true);
  state=reducePreferences(state,{type:'snapshot',sessions:[session]});
  assert.equal(effectivePreferences(session,state.chat).titleOverride,'Release review');
});


test('Recent keeps main forks and promoted chats while hiding nested, orphan, pinned and waiting workers', () => {
  const {parent,recent,child,other}=family();
  child.preferences={...NO_PREFERENCES,pinned:true};
  const orphan={...row('orphan','15'),spawnedBy:{...child.spawnedBy!,parentSessionId:'absent',parentNativeId:'absent'}};
  const fork={...row('main-fork','16'),spawnedBy:child.spawnedBy,nativeActions:{...nativeActionsOf(child),forkedFrom:{provider:'codex' as const,nativeId:'parent'}}};
  const worker={...row('job','14'),worker:{workflow:'morning-news' as const,role:'reader',observedAt:null}};
  const promoted={...row('promoted','13'),spawnedBy:child.spawnedBy,preferences:{...NO_PREFERENCES,promoted:true}};
  const e=env([parent,recent,child,other,orphan,fork,worker,promoted]);
  const flat={...filters,group:'none' as const};
  const built=buildChatModel(e,flat,new Map());
  const primary=primaryRecent(built,{keep:new Set(),sort:'interaction',dir:'desc',needsOf:e.needsOf});
  const rows=[...primary.model.pinned,...primary.model.groups.flatMap(group=>group.nodes)];
  assert.deepEqual(rows.map(node=>node.session.id),['main-fork','promoted','recent','parent','other']);
  assert.ok(rows.every(node=>node.children.length===0&&node.stubs.length===0));
  assert.equal(primary.model.total,6,'Five main conversations and one separately listed scheduled run.');
  assert.deepEqual(primary.model.scheduled?.nodes.map(node=>node.session.id),['job']);
  assert.equal(primary.hidden.chats,2,'Scheduled runs are listed in their category, not counted as hidden.');
  assert.ok(built.nodes.has('child')&&built.nodes.has('orphan'),'Hidden workers remain available to explicit search.');
  assert.ok(primaryRecent(built,{keep:new Set(['child']),sort:'interaction',dir:'desc',needsOf:e.needsOf}).model.nodes.has('child'));
  assert.equal(isPrimary({...fork,worker:worker.worker}),false,'A real worker receipt wins over a fork label.');
  assert.equal(isPrimary({...row('native-background','17'),kind:'background'}),false);
});

test('the list opens by project; By state stays a choice, with no project section',()=>{
  const {parent,recent,child,other}=family(),e=env([parent,recent,child,other]);
  assert.equal(readRosterFilters('').group,'project');
  assert.equal(readRosterFilters('?group=state').group,'state');
  assert.equal(readRosterFilters('?group=none').group,'none');
  const model=buildChatModel(e,readRosterFilters('?group=state'),new Map());
  assert.deepEqual(model.groups.map(g=>g.key),['*']);
});
