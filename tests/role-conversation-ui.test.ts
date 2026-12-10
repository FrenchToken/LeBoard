import test from 'node:test';
import assert from 'node:assert/strict';
import type {PersonalAgentSnapshot} from '../shared/personal-agents';
import type {NativeSessionIntegration} from '../shared/native-chat';
import type {TranscriptMessage} from '../shared/contracts';
import {canonicalRoleLocation,roleHistoryKey,segmentStart,replyShownInSegment,roleOpenChoices,roleProvider} from '../src/lib/roleHistory';
import {mergeOlder,mergeLatest} from '../src/lib/history';
const agent=(status='idle')=>({role:'coach',nativeId:'current',mode:'managed',status,runs:status==='uncertain'?[{status:'uncertain'}]:[]} as PersonalAgentSnapshot);
const snapshot=(changes:Partial<NativeSessionIntegration>={})=>({provider:'claude',destinations:{desktop:{enabled:true,kind:'open',reason:null},iterm:{enabled:true,kind:'open',reason:null}},...changes} as NativeSessionIntegration);
const message=(id:string,provider:'claude'|'codex'='claude'):TranscriptMessage=>({id:provider+':'+id+':record:1',role:'assistant',text:'Repeated answer',createdAt:null,segment:{sessionId:provider+':'+id,nativeId:id,provider,startedAt:null,retiredAt:null,reason:null}});
test('role open choices offer manual recovery only when the server permits it, with truthful failure and provider labels',()=>{
 const ready={state:'ready' as const,snapshot:snapshot()};
 assert.ok(roleOpenChoices(agent('uncertain'),ready,false).every(c=>c.enabled&&c.unconfirmed&&c.handsOver));
 assert.ok(roleOpenChoices(agent('running'),ready,false).every(c=>!c.enabled&&c.block==='role-running'));
 const show=snapshot({provider:'codex',destinations:{desktop:{kind:'show',enabled:true,reason:null},iterm:{kind:'open',enabled:false,reason:'NATIVE_OWNED_ELSEWHERE'}}});
 assert.equal(roleProvider(show),'codex');assert.equal(roleOpenChoices(agent('running'),{state:'ready',snapshot:show},false)[0].enabled,true);
 for(const state of ['checking','unsupported','unreadable'] as const){const choices=roleOpenChoices(agent(),{state},false);assert.equal(choices.length,2);assert.ok(choices.every(c=>!c.enabled&&c.block===state));}
});
test('history boundaries and seen receipts distinguish both native IDs and providers',()=>{
 const a=message('one'),b=message('two'),c=message('two','codex');
 assert.ok(segmentStart(a,b));assert.ok(segmentStart(b,c));assert.equal(segmentStart(a,a),null);
 assert.equal(replyShownInSegment([a],{provider:'claude',nativeId:'two',text:a.text},null),false);
 assert.equal(replyShownInSegment([c],{provider:'claude',nativeId:'two',text:a.text},null),false);
 assert.equal(replyShownInSegment([b],{provider:'claude',nativeId:'two',text:a.text},null),true);
 const direct={...a,segment:undefined};assert.equal(replyShownInSegment([direct],{provider:'claude',nativeId:'one',text:a.text},'claude:one'),true);
});
test('role history uses the selected conversation consistently and keeps distinct fallback records',()=>{
 assert.equal(roleHistoryKey('coach','claude:current'),'role-history:coach:claude:current');
 assert.notEqual(roleHistoryKey('coach','claude:old'),roleHistoryKey('coach','claude:current'));
 assert.equal(roleHistoryKey('coach','claude:current'),roleHistoryKey('coach','claude:current'));
 const canonical=canonicalRoleLocation('/roles/tutor?segment=old&foo=bar#reply');
 assert.equal(canonical,'/roles/tutor?foo=bar#reply');assert.equal(canonicalRoleLocation(canonical),canonical);
 const a=message('one'),b=message('two');assert.deepEqual(mergeOlder([b],[a]),[a,b]);
 const held=[a],updated=mergeLatest(held,[b]);assert.equal(updated.gap,true);assert.equal(updated.messages,held);
});
