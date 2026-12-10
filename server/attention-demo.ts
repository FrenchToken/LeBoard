import type { AgentSession } from '../shared/contracts';
import type { QuestionDocument } from '../shared/attention';
import type { AttentionStore, Caller } from './attention';

export function demoRoster(sessions:AgentSession[]):AgentSession[] {
  const at=new Date().toISOString();
  const parents=sessions.map((s,i)=>({...s,nativeName:s.title,nativeTitle:s.title,
    lastInteractionAt:{at:new Date(Date.now()-i*5*60_000).toISOString(),source:'Synthetic fixture'},
    project:s.directory?.includes('other-project')
      ? {id:'demo-research',name:'Research notes',root:'/demo/other-project',source:'cwd' as const}
      : {id:'demo-project',name:'Example app',root:'/demo/workspace',source:'cwd' as const}}));
  const parent=parents.find(s=>s.provider==='claude')??parents[0];
  return [...parents,{...parent,id:'demo:claude-child',nativeId:'a51c25e97d',bridgeId:null,
    title:'Review upload retention',nativeName:null,nativeTitle:'Review upload retention',state:'unknown',
    directory:'/example/app',branch:'review/upload-retention',lastActivityAt:at,lastInteractionAt:{at,source:'Synthetic child event'},
    observation:'history',presence:undefined,nativeSignal:null,registration:null,identity:undefined,
    source:'claude',provider:'claude',capabilities:{send:false,attach:false,resume:false,switchProvider:false},
    controllable:false,kind:'background',controlReason:'This task belongs to its parent conversation.',
    spawnedBy:{parentSessionId:parent.id,parentNativeId:parent.nativeId??'example-parent',childRef:'a51c25e97d',address:'task-only',source:'Synthetic spawn',relation:'spawn'},
  }];
}
export function seedAttentionDemo(store:AttentionStore) {
  const caller:Caller={sessionId:'demo:claude-child',parent:'example-parent',toolUseId:'synthetic-question',attribution:'confirmed-transcript'};
  const doc:QuestionDocument={
    schema:'board.question/1',format:'choose',purpose:'decision',title:'How long should failed uploads stay?',
    ask:'Keep failed upload records for seven days?',why:'Support needs the error history when a user reports a failure the next day.',
    terms:[{term:'Upload record',meaning:'A timestamp and error category. It does not contain the uploaded document.'},
      {term:'deleteOlderRecords',meaning:'Deletes records older than the number of days passed to it.'}],
    context:[{type:'steps',title:'One failed upload',steps:[
      {id:'receive',actor:'Uploader',text:'Upload u-12 reaches the server.'},
      {id:'write',actor:'Storage',text:'The storage write fails. The error is saved.',mark:'fork'},
      {id:'report',actor:'Support',text:'The user asks for help the next morning.'},
    ]},{type:'code',lang:'typescript',source:'const retentionDays = 7;\nawait deleteOlderRecords(retentionDays);',highlight:[1],ref:{path:'server/uploads.ts'}}],
    options:[{id:'seven',label:'Seven days',consequence:'Support can inspect delayed reports.',recommended:{reason:'A week covers most delayed reports.'}},
      {id:'zero',label:'Remove immediately',consequence:'The error history disappears.'}],accepts:{text:true,code:true,step:false},
  };
  const rows=[
    {requestId:'97185ec9-954b-49c4-bac4-7796e222e501',document:doc},
    {requestId:'97185ec9-954b-49c4-bac4-7796e222e502',question:'Which browser should the preview open in?',context:'The preview is ready. This only selects the browser.'},
    {requestId:'97185ec9-954b-49c4-bac4-7796e222e503',document:{schema:'board.question/1',format:'predict',purpose:'practice',title:'Predict the list slice',ask:'What value does selected contain? Explain your reasoning.',why:'This is a practice question before using list slices in pagination.',context:[{type:'code',lang:'python',source:'items = [10, 20, 30, 40]\nselected = items[1:3]'}],accepts:{text:true,code:true}}},
  ];
  for(const input of rows)if(!store.db.prepare('SELECT id FROM input_requests WHERE id=?').get(`input:${input.requestId}`))store.ask(caller,input);
  const reported=store.ask(caller,{requestId:'97185ec9-954b-49c4-bac4-7796e222e504',question:'Review the naming before the next migration.'});
  if(reported.origin==='board-tool') {
    reported.origin='reported';reported.routes=[{kind:'native-only',target:caller.sessionId,available:false,reason:'Historical marker. Open the conversation to check its status.'}];
    store.db.prepare('UPDATE input_requests SET payload=? WHERE id=?').run(JSON.stringify(reported),reported.id);
  }
}
