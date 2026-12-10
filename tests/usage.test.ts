import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeTokens, parseUsageLine, parisDay, type UsageParseState } from '../server/usage';
const state = (): UsageParseState => ({ model: null, totals: null, at: null, turn: null });
test('provider accounting normalizes disjoint input classes and keeps unknowns null', () => {
  assert.deepEqual(normalizeTokens('codex', { input_tokens: 100, cached_input_tokens: 60, output_tokens: 20, reasoning_output_tokens: 8 }), { inputTotal: 100, inputUncached: null, cacheRead: 60, cacheWrite: null, output: 20, reasoningIncludedInOutput: 8 });
  assert.deepEqual(normalizeTokens('claude', { input_tokens: 40, cache_read_input_tokens: 60, cache_creation_input_tokens: 5, output_tokens: 20 }), { inputTotal: 105, inputUncached: 40, cacheRead: 60, cacheWrite: 5, output: 20, reasoningIncludedInOutput: null });
  assert.equal(normalizeTokens('codex', { input_tokens: 100 }).inputUncached, null);
});
test('Codex inherited cumulative totals, duplicate observations and resets do not overcount', () => {
  const s = state();
  parseUsageLine('codex', { type:'turn_context', payload:{model:'gpt-test'} }, s);
  const line = (n:number, at:string) => ({ type:'event_msg', timestamp:at, payload:{type:'token_count',info:{ total_token_usage:{input_tokens:n*10,cached_input_tokens:0,output_tokens:n},last_token_usage:{input_tokens:50,cached_input_tokens:0,output_tokens:5} }} });
  assert.equal(parseUsageLine('codex', line(1000,'2026-10-12T12:00:00Z'),s).event?.tokens.output,5);
  assert.equal(parseUsageLine('codex', line(1000,'2026-10-12T12:00:01Z'),s).event,undefined);
  const next = parseUsageLine('codex',line(1020,'2026-10-12T12:00:10Z'),s).event!;
  assert.equal(next.tokens.output,20);assert.equal(next.seconds,10);
  const reset = parseUsageLine('codex',line(5,'2026-10-12T12:00:20Z'),s).event!;
  assert.equal(reset.tokens.output,5);assert.equal(reset.discontinuity,1);assert.equal(reset.seconds,null);
});
test('Claude streamed blocks have a stable usage identity; Paris determines the day', () => {
  const s = state();const r={type:'assistant',timestamp:'2026-10-12T23:00:00Z',message:{id:'msg-a',model:'claude-test',usage:{output_tokens:10}}};
  assert.equal(parseUsageLine('claude',r,s).event?.key,parseUsageLine('claude',{...r,message:{...r.message,usage:{output_tokens:20}}},s).event?.key);
  assert.equal(parisDay(r.timestamp),'2026-10-13');
});

test('Claude iterations replace top-level counters and include compaction without double counting', () => {
  const usage = normalizeTokens('claude',{input_tokens:23000,output_tokens:1000,iterations:[{type:'compaction',input_tokens:180000,output_tokens:3500},{type:'message',input_tokens:23000,output_tokens:1000}]});
  assert.equal(usage.inputUncached,203000);assert.equal(usage.output,4500);assert.equal(usage.cacheRead,null);
  assert.equal(normalizeTokens('claude',{output_tokens:0,iterations:[{type:'message',output_tokens:877}]}).output,877);
});

test('native model fallback attributes each attempt to its declared model', () => {
  const parsed=parseUsageLine('claude',{type:'assistant',timestamp:'2026-10-12T12:00:00Z',message:{id:'msg-fallback',model:'claude-primary',usage:{output_tokens:25,iterations:[{model:'claude-primary',type:'message',input_tokens:20,output_tokens:5},{model:'claude-fallback',type:'fallback_message',input_tokens:20,output_tokens:25}]}}},state());
  assert.deepEqual(parsed.events?.map(e=>[e.model,e.tokens.output]),[['claude-primary',5],['claude-fallback',25]]);
  const partial=parseUsageLine('claude',{type:'assistant',timestamp:'2026-10-12T12:00:00Z',message:{id:'msg-fallback',model:'claude-primary',usage:{output_tokens:2}}},state());
  assert.equal(partial.event?.key,parsed.events?.[0].key);
});

test('explicit Codex model reroute attributes subsequent usage to the reported target',()=>{
 const s=state();parseUsageLine('codex',{type:'turn_context',payload:{model:'requested'}},s);
 parseUsageLine('codex',{type:'event_msg',payload:{type:'model_reroute',from_model:'requested',to_model:'reported-target'}},s);
 const row={type:'event_msg',timestamp:'2026-10-13T10:00:00Z',payload:{type:'token_count',info:{total_token_usage:{input_tokens:10,cached_input_tokens:0,output_tokens:5},last_token_usage:{input_tokens:10,cached_input_tokens:0,output_tokens:5}}}};
 assert.equal(parseUsageLine('codex',row,s).event?.model,'reported-target');
});

test('synthetic Claude API errors do not appear as a declared model or a consuming response',()=>{
 const parsed=parseUsageLine('claude',{type:'assistant',timestamp:'2026-10-13T10:00:00Z',isApiErrorMessage:true,message:{id:'error-placeholder',model:'<synthetic>',usage:{input_tokens:0,output_tokens:0}}},state());
 assert.equal(parsed.event,undefined);assert.equal(parsed.events,undefined);
});
