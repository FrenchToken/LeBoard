import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { QuestionSchema, AttentionStore } from '../server/attention';
import { BoardStore } from '../server/store';
import { decisionFixture } from '../scripts/e2e/inbox-card-fixture';
import { ContentBlockSchema } from '../server/decision-card';

test('old cards and free blocks validate; comparisons cover each option', () => {
  assert.ok(QuestionSchema.safeParse(decisionFixture).success);
  assert.ok(QuestionSchema.safeParse({schema:'board.question/1',format:'open',purpose:'decision',title:'Review',ask:'Which review?',accepts:{text:true}}).success);
  const broken=structuredClone(decisionFixture); broken.decision!.lenses[0].cells[1].optionId='missing';
  assert.equal(QuestionSchema.safeParse(broken).success,false);
});
test('bars require real evidence, consistent scales and a bounded worst case', () => {
  assert.equal(ContentBlockSchema.safeParse({type:'bars',metric:'Time',unit:'s',max:10,rows:[{label:'A',value:2}]}).success,false);
  assert.equal(ContentBlockSchema.safeParse({type:'bars',metric:'Time',unit:'s',max:10,rows:[{label:'A',value:null}]}).success,true);
  const broken=structuredClone(decisionFixture); const block=broken.decision!.lenses[3].cells[1].blocks[0]; if(block.type==='bars')block.max=50;
  assert.equal(QuestionSchema.safeParse(broken).success,false);
  assert.equal(ContentBlockSchema.safeParse({type:'table',columns:['A'],rows:[['x','y']]}).success,false);
  assert.equal(ContentBlockSchema.safeParse({type:'prompt',text:'one',highlight:[2]}).success,false);
});
test('saved decision evidence uses the author pick and rejects invented lenses', () => {
  const db=new BoardStore(':memory:'), store=new AttentionStore(db.db);
  const caller={sessionId:'claude:synthetic',parent:'synthetic',toolUseId:'synthetic',attribution:'confirmed-transcript' as const};
  try {
    const q=store.ask(caller,{requestId:randomUUID(),document:decisionFixture});
    const input={requestId:randomUUID(),revision:q.revision,contentHash:q.contentHash,route:'tool-response' as const,choice:'b',text:'Keep earlier edits.',decision:{opened:['how','trade','risk'],openedBeforeChoice:['how'],pickedBeforeReveal:true,revealed:false}};
    assert.throws(()=>store.answer(q.id,{...input,decision:{...input.decision,opened:['invented']}}),/INVALID_ANSWER/);
    const saved=store.answer(q.id,input);
    assert.equal(saved.answer?.decision?.agentPick,'a'); assert.equal(saved.answer?.choice,'b');
    assert.equal(saved.answer?.decision?.pickedBeforeReveal,true);
    assert.deepEqual(store.answer(q.id,input).answer,saved.answer);
  } finally {db.close();}
});
