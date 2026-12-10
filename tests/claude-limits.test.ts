import test from 'node:test';
import assert from 'node:assert/strict';
import {ClaudeAccountLimits,mapClaudeLimits,readClaudeLimits} from '../server/claude-limits';
import {QuotaReadError} from '../server/account-limits';

test('Claude quota windows map utilization directly and omit absent model or extra-spend windows',()=>{
 const rows=mapClaudeLimits({five_hour:{utilization:28,resets_at:'2026-10-13T15:29:59.721433+00:00'},seven_day:{utilization:20,resets_at:null},seven_day_opus:null,seven_day_fable:{utilization:0,resets_at:'invalid'},extra_usage:{is_enabled:true,utilization:12}},'2026-10-13T14:00:00Z');
 assert.deepEqual(rows.map(l=>[l.window,l.usedPercent]),[['claude · 300 min',28],['claude · 10080 min',20],['fable · 10080 min',0]]);
 assert.equal(rows[0].resetsAt,'2026-10-13T15:29:59.721Z');assert.equal(rows[2].resetsAt,null);assert.ok(rows.every(l=>l.source==='account'&&l.refreshEveryMs===300000));
});
test('quota authentication is sent only to Anthropic and redirects are refused',async()=>{
 let calls=0;
 const data=await readClaudeLimits({token:async()=>'synthetic-token',fetch:async(url,options)=>{
  calls++;assert.equal(url,'https://api.anthropic.com/api/oauth/usage');assert.equal(options?.method,'GET');assert.equal(options?.redirect,'error');assert.equal((options?.headers as Record<string,string>).Authorization,'Bearer synthetic-token');
  return new Response(JSON.stringify({five_hour:{utilization:28}}),{headers:{'content-type':'application/json'}});
 }});
 assert.deepEqual(data,{five_hour:{utilization:28}});assert.equal(calls,1);
 await assert.rejects(readClaudeLimits({token:async()=>'synthetic-token',fetch:async()=>new Response('private provider body',{status:401})}),/Connexion Claude Code à actualiser/);
});
test('Claude refresh caching and Retry-After retain the last dated values without repeated calls',async()=>{
 let now=Date.parse('2026-10-13T14:00:00Z'),calls=0,fail=false;
 const source=new ClaudeAccountLimits(async()=>{calls++;if(fail)throw new QuotaReadError('Rate limited',600000);return {five_hour:{utilization:28}};},()=>now);
 const first=await source.get();assert.equal(first[0].usedPercent,28);await source.get();assert.equal(calls,1);
 now+=300001;fail=true;const stale=await source.get();assert.equal(calls,2);assert.equal(stale[0].usedPercent,28);assert.equal(stale[0].observedAt,first[0].observedAt);assert.equal(stale[0].refreshError,'Rate limited');
 now+=300001;await source.get();assert.equal(calls,2);
 now+=300001;fail=false;const fresh=await source.get();assert.equal(calls,3);assert.equal(fresh[0].refreshError,null);assert.notEqual(fresh[0].observedAt,first[0].observedAt);
});
