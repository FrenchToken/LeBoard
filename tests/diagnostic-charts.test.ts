import test from 'node:test';
import assert from 'node:assert/strict';
import {buildDiagGrid,mergeDiagCells,percentile,diagValue} from '../src/lib/diagnostics';
import type {UsageDiagnosticDay} from '../shared/contracts';
const row=(date:string,n:number,value:number,sessionId='one'):UsageDiagnosticDay=>({date,sessionId,provider:'codex',model:'model',finishedTurns:n,reportedErrors:0,retries:0,interruptions:0,turnDurationsMs:Array(n).fill(value),durationSamples:n,intervalRates:[],intervalSamples:0,errorCategories:{rateLimit:0,authentication:0,network:0,provider:0,other:0},lastObservedAt:date+'T12:00:00Z'});

test('model percentiles pool observations rather than averaging per-day medians and withhold sparse p90',()=>{
 const grid=buildDiagGrid([row('2026-10-01',5,1000),row('2026-10-02',20,10000)],'model',id=>id).get('codex|model')!;
 assert.equal(percentile(grid.get('2026-10-01'),'durationP90').value,null);
 const pooled=mergeDiagCells([...grid.values()]);assert.equal(percentile(pooled,'durationP50').value,10000);assert.equal(percentile(pooled,'durationP50').n,25);
 assert.equal(diagValue(undefined,'errors'),null);assert.equal(diagValue(grid.get('2026-10-01'),'errors')?.value,0);
});
test('compressed sample pools are marked approximate even if each underlying cell is complete',()=>{
 const rows=Array.from({length:10},(_,i)=>row('2026-10-01',300,1000+i,'agent-'+i));
 const grid=buildDiagGrid(rows,'provider',id=>id).get('codex')!;
 assert.equal(diagValue(grid.get('2026-10-01'),'durationP50')?.sampled,true);
});

test('native first-token percentiles keep missing sources and sparse samples separate from measured zero',()=>{
 const missing=row('2026-10-01',30,10000),zero={...row('2026-10-02',5,10000),firstTokenMs:[0,0,0,0,0],firstTokenSamples:5};
 const large={...row('2026-10-03',20,10000),firstTokenMs:Array(20).fill(1200),firstTokenSamples:20};
 const grid=buildDiagGrid([missing,zero,large],'model',id=>id).get('codex|model')!;
 assert.equal(diagValue(grid.get(missing.date),'firstTokenP50'),null);
 assert.equal(diagValue(undefined,'firstTokenP50'),null);
 assert.equal(diagValue(grid.get(zero.date),'firstTokenP50')?.value,0);
 assert.equal(diagValue(grid.get(zero.date),'firstTokenP90'),null);
 const pooled=percentile(mergeDiagCells([...grid.values()]),'firstTokenP50');
 assert.equal(pooled.value,1200);assert.equal(pooled.n,25);
});
