import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {NativeApps,desktopConversations,desktopSessionForOpen,type DesktopSession} from '../server/native-apps';
import {desktopCatalog} from '../server/desktop-catalog';
import {BoardStore} from '../server/store';
import {PersonalAgentRuntime} from '../server/personal-agent-runtime';
import {bindExistingRoleConversation} from '../server/personal-agent-binding';
import {DesktopRoleBindings} from '../server/desktop-role-bindings';
import {MainAgents} from '../server/main-agents';
import {demoSnapshot} from '../server/demo';

const row=(nativeId=randomUUID(),desktopId='local_'+randomUUID(),extra:Partial<DesktopSession>={}):DesktopSession=>({
  id:'claude:'+nativeId,nativeId,desktopId,provider:'claude',title:'Synthetic agent',directory:'/synthetic',
  pinned:true,archived:false,local:true,model:null,effort:null,permissionMode:null,modifiedAt:1,...extra,
});

test('copies across Claude accounts resolve to one conversation and keep exact native navigation',()=>{
  const current=row(),copies=['account-one/org-one','account-one/org-two','account-two/org-three'].map((scope,i)=>({...current,scope,modifiedAt:i+1}));
  const resolved=desktopConversations(copies);
  assert.equal(resolved.length,1);assert.equal(resolved[0].nativeId,current.nativeId);
  assert.equal(desktopSessionForOpen(copies,current.nativeId)?.desktopId,current.desktopId);
  assert.equal(desktopCatalog(copies).get(current.id)?.conversation.currentSessionId,current.id);
});

test('an old account copy cannot override a proven native continuation, even with a later file clock',()=>{
  const first=row(),second=row(undefined,first.desktopId!,{priorNativeIds:[first.nativeId],scope:'new/org',modifiedAt:1});
  const third=row(undefined,first.desktopId!,{priorNativeIds:[second.nativeId],scope:'newer/org',modifiedAt:2});
  const copies=[{...first,scope:'old/org',modifiedAt:9999},second,third];
  const [resolved]=desktopConversations(copies);assert.equal(desktopConversations(copies).length,1);
  assert.equal(resolved.nativeId,third.nativeId);assert.deepEqual(new Set(resolved.priorNativeIds),new Set([first.nativeId,second.nativeId]));
  assert.equal(desktopSessionForOpen(copies,first.nativeId)?.nativeId,third.nativeId);
  assert.equal(desktopCatalog(copies).get(first.id)?.conversation.currentSessionId,third.id);
});

test('unrelated native claims and cycles stay ambiguous after account copies are collapsed',()=>{
  const first=row(),other=row(undefined,first.desktopId!,{scope:'other/org',modifiedAt:9999,title:first.title});
  assert.equal(desktopConversations([first,other]).length,2);
  assert.throws(()=>desktopSessionForOpen([first,other],first.nativeId),/NATIVE_DESKTOP_ID_AMBIGUOUS/);
  assert.equal(desktopCatalog([first,other]).size,0);
  const cycle=[{...first,priorNativeIds:[other.nativeId]},{...other,priorNativeIds:[first.nativeId]}];
  assert.equal(desktopConversations(cycle).length,2);assert.equal(desktopCatalog(cycle).size,0);
  assert.throws(()=>desktopSessionForOpen([first,{...first,desktopId:'local_'+randomUUID()}],first.nativeId),/NATIVE_DESKTOP_ID_AMBIGUOUS/);
});

test('the native metadata reader reconnects a selected role and custom agent after account migration without starting a turn',async()=>{
  const home=await mkdtemp(join(tmpdir(),'desktop-account-migration-')),store=new BoardStore(':memory:');let turns=0;
  const roles=new PersonalAgentRuntime(store.db,[{role:'coach',directory:'/synthetic'}],async t=>{turns++;return {nativeId:t.nativeId,text:'must not run'};},{enabled:false,autoPump:false});
  try{
    const nativeId=roles.snapshot('coach').nativeId,desktopId='local_'+randomUUID();
    await roles.setMode('coach',{requestId:randomUUID(),mode:'manual'});
    bindExistingRoleConversation(store.db,{requestId:randomUUID(),role:'coach',expectedNativeId:nativeId,nativeId,desktopId});
    const custom=row(),directory=new MainAgents(store.db,()=>[]);
    const agent={...demoSnapshot().sessions[0],id:custom.id,provider:'claude' as const,nativeId:custom.nativeId,title:'Boardmanager',desktopConversation:{id:custom.desktopId!,currentSessionId:custom.id,previousSessionIds:[],source:'synthetic provider metadata'}};
    const registered=directory.add({requestId:randomUUID(),sessionId:custom.id,label:'Boardmanager'},agent).entries[0];
    for(let i=0;i<3;i++){
      const folder=join(home,'Library/Application Support/Claude/claude-code-sessions',randomUUID(),randomUUID());await mkdir(folder,{recursive:true});
      for(const item of [{nativeId,desktopId},custom])await writeFile(join(folder,item.desktopId+'.json'),JSON.stringify({sessionId:item.desktopId,cliSessionId:item.nativeId,cwd:home,isStarred:true,title:'Same conversation',privatePayload:'PRIVATE_CANARY'}));
    }
    const apps=new NativeApps(home),rows=await apps.claude();assert.equal(rows.length,2);assert.doesNotMatch(JSON.stringify(rows),/PRIVATE_CANARY/);
    const bindings=new DesktopRoleBindings(roles,()=>apps.claude());await bindings.sync(true);
    directory.followDesktop(rows);
    assert.equal(bindings.failure('coach'),null);assert.equal(roles.snapshot('coach').nativeId,nativeId);assert.equal(roles.snapshot('coach').mode,'manual');
    const recovered=directory.snapshot().entries[0];assert.equal(recovered.id,registered.id);assert.equal(recovered.label,'Boardmanager');assert.equal(recovered.unavailableReason,null);
    assert.equal(directory.unverified(custom.id),false);assert.equal((await apps.desktop(nativeId))?.desktopId,desktopId);assert.equal(turns,0);
  }finally{await roles.shutdown();store.close();await rm(home,{recursive:true,force:true});}
});
