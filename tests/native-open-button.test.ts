import test from 'node:test';
import assert from 'node:assert/strict';
import {primaryDestination,resumeCommand} from '../src/lib/nativeChat';
import {TERMINAL_TAB} from '../src/lib/features';
import type {NativeSessionIntegration} from '../shared/native-chat';
import type {AgentSession} from '../shared/contracts';

const id='11111111-1111-4111-8111-111111111111';
type Place=NativeSessionIntegration['destinations']['desktop'];
const place=(kind:Place['kind'],enabled=true,reason:string|null=null):Place=>({kind,enabled,reason});
const snapshot=(desktop:Place,iterm:Place,status?:string)=>({destinations:{desktop,iterm},turn:status?{status}:null}) as unknown as NativeSessionIntegration;
const known={provider:'claude',desktopConversation:{}} as unknown as AgentSession;
const cliOnly={provider:'claude'} as unknown as AgentSession;
const codex={provider:'codex'} as unknown as AgentSession;

test('the Terminal tab stays retired behind its one flag',()=>assert.equal(TERMINAL_TAB,false));

test('before the snapshot, the click goes to the place that last held the conversation and never waits',()=>{
  assert.deepEqual(primaryDestination(null,known),{target:'desktop',kind:'open',when:'now',enabled:true,reason:null});
  assert.equal(primaryDestination(null,cliOnly).target,'iterm','A terminal conversation is not imported into Claude desktop by a default click');
  assert.equal(primaryDestination(null,codex).target,'desktop');
});

test('the place that holds the conversation is shown, whatever the last-held default says',()=>{
  const inTerminal=primaryDestination(snapshot(place('open',false,'NATIVE_OWNED_ELSEWHERE'),place('show')),known);
  assert.deepEqual([inTerminal.target,inTerminal.kind],['iterm','show']);
  const inDesktop=primaryDestination(snapshot(place('show'),place('open',false,'NATIVE_OWNED_ELSEWHERE')),cliOnly);
  assert.deepEqual([inDesktop.target,inDesktop.kind],['desktop','show']);
});

test('an unavailable place falls back to the other one; none available stays off with its reason',()=>{
  assert.equal(primaryDestination(snapshot(place('open',false,'NATIVE_APP_MISSING'),place('open')),known).target,'iterm');
  const none=primaryDestination(snapshot(place('open',false,'NATIVE_APP_MISSING'),place('open',false,'NATIVE_OWNED_ELSEWHERE')),known);
  assert.deepEqual([none.target,none.enabled,none.reason],['desktop',false,'NATIVE_APP_MISSING']);
});

test('a reply running here is moved after it ends, never interrupted by the one click',()=>{
  assert.equal(primaryDestination(snapshot(place('handoff'),place('handoff'),'running'),known).when,'after-turn');
  assert.equal(primaryDestination(snapshot(place('handoff'),place('handoff'),'completed'),known).when,'now');
  assert.equal(primaryDestination(snapshot(place('open'),place('open')),known).when,'now');
});

test('the resume command names the exact conversation and quotes its folder',()=>{
  assert.equal(resumeCommand({provider:'claude',nativeId:id,directory:'/tmp/regie-home/a/project'}),`cd /tmp/regie-home/a/project && claude --resume ${id}`);
  assert.equal(resumeCommand({provider:'codex',nativeId:id,directory:'/tmp/regie-home/a/New project 6'}),`cd '/tmp/regie-home/a/New project 6' && codex resume ${id}`);
  assert.equal(resumeCommand({provider:'claude',nativeId:id,directory:"/tmp/it's"}),`cd '/tmp/it'"'"'s' && claude --resume ${id}`);
  assert.equal(resumeCommand({provider:'claude',nativeId:id,directory:null}),`claude --resume ${id}`);
  assert.equal(resumeCommand({provider:'claude',nativeId:'task-only; rm -rf /',directory:null}),null);
  assert.equal(resumeCommand({provider:'claude',nativeId:null,directory:'/tmp'}),null);
  assert.equal(resumeCommand({provider:'happier' as AgentSession['provider'],nativeId:id,directory:null}),null);
});
