
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {BoardStore} from '../server/store';
import {BoardService} from '../server/service';
import {createApi} from '../server/app';
test('local role control must not submit a human answer',async()=>{
 const root=mkdtempSync(join(tmpdir(),'review-local-api-')),store=new BoardStore(':memory:');
 const service=new BoardService({config:{sessionRoots:[]},dataDir:root,home:root,demo:true,port:47831},store),api=createApi(service);
 try {
  const parent=randomUUID(),caller={sessionId:`claude:${parent}`,parent,toolUseId:'toolu_synthetic',attribution:'confirmed-transcript' as const};
  const doc={schema:'board.question/1',format:'choose',purpose:'decision',title:'Retain failed uploads?',ask:'Keep failed upload records for seven days?',why:'Support needs to diagnose yesterday.',context:[{type:'steps',steps:[{id:'s1',actor:'Uploader',text:'Upload u-12 fails.',mark:'fork'}]}],options:[{id:'keep',label:'Seven days',consequence:'Support can inspect the failure.'},{id:'remove',label:'Remove immediately',consequence:'No failure history remains.'}],accepts:{text:true,code:true,step:true}};
  const q=service.attention.ask(caller,{requestId:randomUUID(),document:doc});
  const response=await api.request(`http://127.0.0.1:47831/api/requests/${q.id}/answer`,{method:'POST',headers:{'Content-Type':'application/json','x-master-board-action':'local'},body:JSON.stringify({requestId:randomUUID(),revision:q.revision,contentHash:q.contentHash,route:'tool-response',choice:'keep'})});
  console.log('REPRO human answer',JSON.stringify({status:response.status,answerRecorded:service.attention.get(q.id).answer!==null}));
  assert.equal(response.status,403,'opening role control must not open human decision submission');
 }finally{await Promise.all([service.personalAgents.shutdown(),service.personalReaderJobs.shutdown(),service.companion.shutdown(),service.coordination.shutdown(),service.continuations.shutdown()]);store.close();rmSync(root,{recursive:true,force:true});}
});
