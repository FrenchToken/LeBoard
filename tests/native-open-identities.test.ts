import test from 'node:test';
import assert from 'node:assert/strict';
import {nativeRef,refOfSession} from '../src/lib/nativeChat';
import type {AgentSession} from '../shared/contracts';

const id='11111111-1111-4111-8111-111111111111';
test('opening uses the selected provider and recorded UUID without inventing a child identity',()=>{
  assert.deepEqual(nativeRef('claude',id),{id:`claude:${id}`,provider:'claude'});
  assert.deepEqual(nativeRef('codex',`codex:${id}`),{id:`codex:${id}`,provider:'codex'});
  for(const [provider,native] of [['claude',null],['claude','task-only-child'],['claude',`codex:${id}`],['unknown',id]])assert.equal(nativeRef(provider,native),null);
  const session={id:`claude:${id}`,nativeId:id,provider:'claude',source:'claude',spawnedBy:null} as unknown as AgentSession;
  assert.deepEqual(refOfSession(session),{id:`claude:${id}`,provider:'claude'});
  assert.equal(refOfSession({...session,spawnedBy:{address:'task-only'} as AgentSession['spawnedBy']}),null);
});
