/** Opt-in native qualification against an isolated Board. Never uses the installed role identity or store. */
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { once } from 'node:events';
import { serve } from '@hono/node-server';
import { BoardStore } from '../server/store';
import { BoardService } from '../server/service';
import { createApi } from '../server/app';

if(!process.argv.includes('--run-native'))throw Error('Pass --run-native for isolated synthetic native qualification.');
mkdirSync('.local',{recursive:true});const root=mkdtempSync(join(process.cwd(),'.local','managed-input-qualification-')),learning=join(root,'learning');
for(const role of ['coach','tutor']){
  const directory=join(learning,role);mkdirSync(directory,{recursive:true});
  writeFileSync(join(directory,'CLAUDE.md'),'This is an isolated transport qualification. Use only the four La Régie question tools. No real work, learner journal, or external communication. Do the single synthetic transport instruction and finish.');
  writeFileSync(join(directory,'settings.json'),JSON.stringify({disableAllHooks:true,autoMemoryEnabled:false,permissions:{defaultMode:'dontAsk',allow:['mcp__master_board__board_ask_human','mcp__master_board__board_await_answer','mcp__master_board__board_revise_question','mcp__master_board__board_cancel_question'],deny:['Read','Write','Edit','Bash','Agent','Task','WebFetch','WebSearch']}}));
}
const runtime={home:root,dataDir:root,demo:false,port:0,config:{sessionRoots:[],personal:{learningRoot:learning,memoryRoot:join(root,'memory'),agentsEnabled:true,agentSettings:{coach:{model:'claude-opus-5-5' as const,effort:'low' as const}}}}};
const store=new BoardStore(join(root,'board.sqlite')),service=new BoardService(runtime,store);
const coach=service.personalAgents.snapshot('coach');
// A fresh UUID is created only in this isolated store. The test does not adopt any discovered native session.
(service.personalAgents as unknown as {options:{assertUnowned:(id:string)=>Promise<void>}}).options.assertUnowned=async id=>{assert.equal(id,coach.nativeId);};
const server=serve({fetch:createApi(service).fetch,hostname:'127.0.0.1',port:0});
await once(server,'listening');
const address=server.address();if(!address||typeof address==='string')throw Error('Missing qualification port');runtime.port=address.port;
const base=`http://127.0.0.1:${runtime.port}`,requestId=randomUUID(),questionId='input:'+requestId;
const report:Record<string,unknown>={synthetic:true,startedAt:new Date().toISOString()};
try{
  service.inputCredential.initialize();const globalToken=JSON.parse(readFileSync(service.inputCredential.file,'utf8')).token;
  const forge=(toolUseId:string)=>fetch(base+'/input-api/ask',{method:'POST',headers:{Authorization:'Bearer '+globalToken,'Content-Type':'application/json','X-Master-Board-Input-Version':'2'},body:JSON.stringify({identity:{provider:'claude',parentSessionId:coach.nativeId,toolUseId},input:{requestId:randomUUID(),question:'Synthetic forged identity'}})});
  service.personalAgents.humanMessage('coach',{requestId:randomUUID(),text:`SYNTHETIC TRANSPORT CHECK. Call board_ask_human exactly once with requestId ${requestId}, question "Synthetic managed Coach transport qualification", waitSeconds 0. Do not call another tool or perform any work. After the tool receipt, reply only ACK.`});
  const deadline=Date.now()+180_000;let forged:{status:number;code:string}|null=null;
  while(Date.now()<deadline){
    // While the run holds the thread, only its own proof speaks for it.
    if(!forged&&store.db.prepare('SELECT 1 FROM managed_input_capabilities WHERE revoked=0').get()){const response=await forge('toolu_forged_during_run');forged={status:response.status,code:(await response.json() as {code:string}).code};}
    const state=service.personalAgents.snapshot('coach');if(state.lastRun&&state.lastRun.status!=='running')break;await new Promise(r=>setTimeout(r,100));
  }
  const run=service.personalAgents.snapshot('coach').lastRun!;assert.equal(run.status,'completed',run.error??'Native run did not complete');
  const question=service.attention.get(questionId);assert.equal(question.asker.sessionId,'claude:'+coach.nativeId);assert.equal(question.asker.runId,run.id);assert.equal(question.asker.attribution,'connection');
  assert.equal(store.db.prepare('SELECT revoked FROM managed_input_capabilities WHERE run_id=?').get(run.id)!.revoked,1);
  assert.equal(existsSync(join(root,'managed-input',run.id,'input-tool.json')),false);
  assert.deepEqual(forged,{status:403,code:'MANAGED_RUN_CAPABILITY_REQUIRED'});
  // After the run the thread is an ordinary native session: a declared identity with no transcript line gets no card.
  assert.equal((await (await forge('toolu_forged_after_run')).json() as {status:string}).status,'verifying');assert.equal(service.attention.list().length,1);
  await service.personalAgents.setMode('coach',{mode:'manual',requestId:randomUUID()});
  const answer=await fetch(base+'/api/requests/'+encodeURIComponent(questionId)+'/answer',{method:'POST',headers:{Origin:base,'X-Master-Board-Action':'local','Content-Type':'application/json'},body:JSON.stringify({requestId:randomUUID(),revision:question.revision,contentHash:question.contentHash,route:'tool-response',text:'Synthetic answer for transport qualification only.'})});
  assert.equal(answer.status,200);const events=service.personalAgents.snapshot('coach').events.filter(e=>e.type==='decision-answer');assert.equal(events.length,1);assert.deepEqual(events[0].payload,{questionId,revision:question.revision});
  report.status='passed';report.result={nativeRun:'completed',author:'coach',attribution:'connection',forgedCallerStatus:forged!.status,decisionAnswerEvents:events.length,capabilityRevoked:true};
  console.log(JSON.stringify(report.result));
}catch(error){report.status='failed';report.error=error instanceof Error?error.message:'unknown';process.exitCode=1;console.error(JSON.stringify({status:'failed',error:report.error}));}
finally{
  service.inputDelivery.stop();await Promise.all([service.personalAgents.shutdown(),service.personalReaderJobs.shutdown(),service.personalAgentInputs.shutdown(),service.nativeChat.shutdown(),service.companion.shutdown(),service.coordination.shutdown(),service.continuations.shutdown()]);
  await new Promise<void>(resolve=>server.close(()=>resolve()));store.close();report.finishedAt=new Date().toISOString();writeFileSync(join(root,'report.json'),JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify({report:join(root,'report.json'),status:report.status}));
}
