import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {BoardStore} from '../server/store';
import {BoardService} from '../server/service';
import {createApi} from '../server/app';

test('private assessment references stay out of general chat/history/export endpoints',async()=>{
 const root=mkdtempSync(join(tmpdir(),'board-private-review-')),bundle=join(root,'bundle');mkdirSync(bundle);writeFileSync(join(bundle,'index.html'),'<p>Synthetic question</p>');
 const db=new BoardStore(':memory:'),service=new BoardService({home:root,dataDir:root,port:47831,demo:true,config:{sessionRoots:[],personal:{learningRoot:root}}},db),app=createApi(service);
 try{
  const artifact=service.artifacts.register({schema:'master-board.artifact/1',id:'private-review',title:'Synthetic assessment',kind:'explanation',context:'study',summary:'Synthetic',entry:'index.html',creator:null,links:[],conceptIds:[],questions:[{id:'q',title:'Predict',prompt:'What survives?',purpose:'practice',intent:'understanding',taskId:'prediction-v1',revealPolicy:'review-only',reference:'HIDDEN_EXPECTED_VALUE'}]},bundle).artifact;
  const draft=service.artifacts.saveDraft(artifact.id,{questionId:'q',revision:artifact.revision,expectedVersion:0,text:'My synthetic answer',requestId:randomUUID()});
  const attempt=service.artifacts.submit(artifact.id,{questionId:'q',revision:artifact.revision,draftVersion:draft.version,text:draft.text,assistance:'unknown',requestId:randomUUID()});
  const review=service.artifactService.review(artifact.id,{attemptId:attempt.id,requestId:randomUUID()});
  assert.match(service.companionStore.turn(review.turnId).text,/HIDDEN_EXPECTED_VALUE/,'The internal grader still receives its basis');
  assert.equal(service.companionStore.isArtifactReviewTurn(review.turnId),true);
  const nativeId=randomUUID();service.companionStore.native(review.turnId,nativeId);
  const list=await(await app.request('/api/companion')).json() as any;assert.equal(list.conversations.some((c:any)=>c.id===review.conversationId),false);
  for(const path of ['/api/companion/conversations/'+review.conversationId,'/api/companion/turns/'+review.turnId,'/api/sessions/codex:'+nativeId]){
   const r=await app.request(path);assert.equal(r.status,404);assert.equal((await r.text()).includes('HIDDEN_EXPECTED_VALUE'),false);
  }
  const headers={'Content-Type':'application/json',Origin:'http://127.0.0.1:47831','X-Master-Board-Action':'local'};
  for(const suffix of ['messages','export'])assert.equal((await app.request('/api/companion/conversations/'+review.conversationId+'/'+suffix,{method:'POST',headers,body:JSON.stringify({requestId:randomUUID()})})).status,404);
  const stopped=await app.request('/api/companion/conversations/'+review.conversationId+'/stop',{method:'POST',headers,body:JSON.stringify({turnId:review.turnId})});assert.equal(stopped.status,200);assert.equal((await stopped.text()).includes('HIDDEN_EXPECTED_VALUE'),false);
  assert.equal(service.artifacts.detail(artifact.id).questions[0].prompt,'What survives?');
 }finally{await service.companion.shutdown();await service.coordination.shutdown();service.inputDelivery.stop();db.close();rmSync(root,{recursive:true,force:true});}
});
