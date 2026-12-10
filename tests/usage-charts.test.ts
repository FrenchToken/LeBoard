import test from 'node:test';
import assert from 'node:assert/strict';
import {addInto,emptyTotals,inputTotal,cacheShare,grandTotal,buildGrid,series,remainingPercent,formatLimitWindow,limitState} from '../src/lib/usage';
import type {TokenCounts,UsageDay,UsageAgent,UsageLimit} from '../shared/contracts';
const tokens:TokenCounts={inputTotal:100,inputUncached:null,cacheRead:80,cacheWrite:null,output:20,reasoningIncludedInOutput:10};

test('cache share uses the reported input total without inventing its missing write split or double counting reasoning',()=>{
 const sums=addInto(emptyTotals(),tokens);
 assert.equal(inputTotal(sums).value,100);assert.equal(inputTotal(sums).partial,false);assert.equal(cacheShare(sums),.8);assert.equal(grandTotal(sums),120);
 const incomplete=addInto(emptyTotals(),{...tokens,missing:['cacheRead']});assert.equal(cacheShare(incomplete),null);
 const invalid=addInto(emptyTotals(),{...tokens,cacheRead:120});assert.equal(cacheShare(invalid),null);
});
test('curves leave unknown days empty, average measured days explicitly, and deduplicate multi-model sessions by provider',()=>{
 const dates=Array.from({length:7},(_,i)=>`2026-10-${String(i+1).padStart(2,'0')}`);
 const days:UsageDay[]=[{date:dates[0],provider:'codex',model:'a',tokens:{...tokens,output:10},discontinuities:0},{date:dates[6],provider:'codex',model:'b',tokens:{...tokens,output:30},discontinuities:0}];
 const agents:UsageAgent[]=['a','b'].map(model=>({sessionId:'same',date:dates[6],provider:'codex',model,tokens,lastObservedAt:'2026-10-07T12:00:00Z',outputPerSecond:null,windowSeconds:null}));
 const grid=buildGrid(days,agents,'provider',id=>id).get('codex');
 const raw=series(grid,dates,'output','raw');assert.equal(raw[1],null);assert.equal(raw[6]?.value,30);
 const avg=series(grid,dates,'output','avg');assert.equal(avg[0],null);assert.equal(avg[6]?.value,20);assert.equal(avg[6]?.observed,2);
 assert.equal(series(grid,dates,'sessions','raw')[6]?.value,1);
});
test('quota distinguishes remaining from used, renders a seven-day bucket, and never marks failed refreshes live',()=>{
 const now=Date.now();const limit:UsageLimit={provider:'codex',window:'codex · 10080 min',source:'account',usedPercent:36,observedAt:new Date(now).toISOString(),resetsAt:null,availability:'observed',reason:null};
 assert.equal(remainingPercent(36),64);assert.match(formatLimitWindow(limit.window),/7 jours/);assert.equal(limitState(limit,now),'live');assert.equal(limitState({...limit,refreshError:'offline'},now),'error');
});
