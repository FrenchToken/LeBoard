import test from 'node:test';
import assert from 'node:assert/strict';
import {AccountLimits,mapAccountLimits} from '../server/account-limits';
import {ClaudeAccountLimits} from '../server/claude-limits';
import {BoardStore} from '../server/store';
import {UsageSource} from '../server/usage';
import type {NativeSessions} from '../server/native-sessions';

test('account quotas use live used percent, prefer named buckets, and do not invent absent windows',()=>{
 const rows=mapAccountLimits({rateLimits:{primary:{usedPercent:25}},rateLimitsByLimitId:{codex:{limitId:'codex',primary:{usedPercent:36,windowDurationMins:10080,resetsAt:10000},secondary:null}}},'2026-10-13T10:00:00Z');
 assert.equal(rows.length,1);assert.equal(rows[0].usedPercent,36);assert.equal(100-rows[0].usedPercent!,64);assert.equal(rows[0].source,'account');
 assert.deepEqual(mapAccountLimits({},'2026-10-13T10:00:00Z'),[]);
});
test('fresh account limits replace an old journal quota and source failure is never a fabricated zero',async()=>{
 const store=new BoardStore(':memory:');const native={references:async()=>[]} as unknown as NativeSessions;
 try{
  const source=new UsageSource(store,native,new AccountLimits(async()=>({rateLimits:{limitId:'codex',primary:{usedPercent:36,windowDurationMins:10080}}})),new ClaudeAccountLimits(async()=>({five_hour:{utilization:28,resets_at:'2026-10-13T15:00:00Z'},seven_day:{utilization:20,resets_at:'2026-10-18T07:00:00Z'}})));
  const old={provider:'codex',window:'codex · 10080 min',usedPercent:25,observedAt:new Date().toISOString(),availability:'observed'};
  store.db.prepare('INSERT INTO usage_limits VALUES(?,?,?)').run('old',JSON.stringify(old),old.observedAt);
  const live=await source.snapshot();assert.equal(live.limits.find(l=>l.provider==='codex')?.usedPercent,36);assert.deepEqual(live.limits.filter(l=>l.provider==='claude').map(l=>l.usedPercent),[28,20]);assert.equal(live.limitHistory.filter(l=>l.provider==='claude').length,2);
  const failed=new AccountLimits(async()=>{throw Error('offline')});const result=await failed.get();assert.equal(result[0].usedPercent,null);assert.equal(result[0].availability,'unavailable');
 }finally{store.close()}
});
