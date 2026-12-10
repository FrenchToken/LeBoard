import type { QuestionDocument } from '../../shared/attention';
import type { CardContentBlock } from '../../shared/decision-card';
const prose = (text: string): CardContentBlock[] => [{ type:'text', text }];
export const decisionFixture: QuestionDocument = {
  schema:'board.question/1', format:'choose', purpose:'decision', title:'Launch review storage', ask:'Where should the launch review save its draft?',
  comesFrom:'The launch review saves one draft after each edit.', standsNow:'Choose how a repeated save behaves.', accepts:{ text:true },
  options:[{ id:'a',label:'Replace the draft',consequence:'Keep one current copy.' },{ id:'b',label:'Keep each version',consequence:'Keep earlier edits too.' }],
  decision:{ scenario:'Save the same review twice after a brief connection loss.', lenses:[
    { id:'how', title:'How it works', kind:'mechanism', cells:['a','b'].map(optionId => ({ optionId, summary:'1 diagram', blocks:[{ type:'diagram' as const, nodes:[{ id:'edit',label:'Edit' },{ id:'save',label:'Save' },{ id:'store',label:optionId==='a'?'Current draft':'Draft versions',state:'new' as const }], edges:[{ from:'edit',to:'save' },{ from:'save',to:'store' },{ from:'store',to:'save',maxLoops:3 }] }] })) },
    { id:'trade', title:'Trade-off', kind:'tradeoff', cells:[{ optionId:'a',summary:'1 trade-off',blocks:prose('Less storage; earlier edits are replaced.') },{ optionId:'b',summary:'1 trade-off',blocks:prose('Earlier edits stay available; storage grows.') }] },
    { id:'risk', title:'Risk and undo', kind:'risk', cells:['a','b'].map(optionId=>({ optionId,summary:'2 details',blocks:prose('Risk: a stale edit. Undo: restore the previous draft before saving.') })) },
    { id:'bench', title:'Bench', kind:'bench', cells:['a','b'].map((optionId,i)=>({ optionId,summary:'1 number measured',blocks:[{ type:'bars' as const,metric:'Save time',unit:'ms',max:40,rows:[{ label:'Save',value:10+i*10 }],evidence:{ command:'synthetic-fixture (illustration only)',date:'2026-11-14' } }] })) },
  ], agentView:{ pick:'a',reason:'One current draft is sufficient for this synthetic review.',options:[{ optionId:'a',text:'Best for small storage.' },{ optionId:'b',text:'Best for retaining earlier edits.' }] } },
  content:[{ type:'prompt',text:'Keep the current draft.\nPreserve the review title.',highlight:[2] },{ type:'samples',samples:[{ title:'Before',text:'Draft: first' },{ title:'After',text:'Draft: revised',highlight:[1] }] },{ type:'table',columns:['Draft','Version'],rows:[['Launch review','1']] },{ type:'html',html:'<div>Launch review figure</div>',caption:'Synthetic inline figure' }],
};
