// Explicit native qualification. Synthetic data only; never part of the default test suite.
import { serve } from '@hono/node-server';
import { mkdir,mkdtemp,writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { join,resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { BoardStore } from '../server/store';
import { BoardService } from '../server/service';
import { createApi } from '../server/app';
if(!process.argv.includes('--run-native')){console.error('This qualification starts native Claude and Codex turns using your account. Run with --run-native to execute it.');process.exit(2);}
const root=fileURLToPath(new URL('..',import.meta.url));process.chdir(root);
await mkdir(join(root,'.local'),{recursive:true,mode:0o700});
const dir=await mkdtemp(join(root,'.local/native-coordination-')),dataDir=join(dir,'data');
await mkdir(dataDir,{recursive:true,mode:0o700});
const runtime={home:homedir(),dataDir,demo:false,port:0,config:{sessionRoots:[]}};
const store=new BoardStore(join(dataDir,'board.sqlite')),service=new BoardService(runtime,store);
let ready!:()=>void;const listening=new Promise<void>(resolve=>ready=resolve);
const server=serve({fetch:createApi(service).fetch,hostname:'127.0.0.1',port:0},info=>{runtime.port=info.port;ready();});await listening;service.channel.start();
try{
 const first=service.companion.create({requestId:randomUUID(),provider:'claude',context:null,text:'Synthetic qualification. Please launch exactly one native Codex analysis worker named Arithmetic reviewer. Ask it to calculate 7 + 4 and return the literal MB_EXECUTIVE_REPLY: 11. Use board_start_agent. Then end your turn so the automatic reply can return here. No files, no other agents, no web. When its reply arrives, summarize it as MB_EXECUTIVE_COMPLETE: 11.'});
 let last='';const deadline=Date.now()+8*60_000;
 while(Date.now()<deadline){
  const detail=service.companionStore.detail(first.conversation.id),state=service.coordination.snapshot(first.conversation.id);
  const summary=JSON.stringify({turns:detail.turns.map(t=>({origin:t.origin?.kind??'human',status:t.status,error:t.error})),agents:state.agents.map(a=>({provider:a.provider,status:a.status,error:a.error})),actions:state.actions.length});
  if(summary!==last){console.log(summary);last=summary;}
  const final=detail.turns.find(t=>t.origin?.kind==='agent-result'&&t.status==='completed');
  if(final){
   if(!final.reply.includes('11'))throw Error('Automatic coordinator result missing.');
   const report={ok:true,at:new Date().toISOString(),conversationId:first.conversation.id,turns:detail.turns.map(t=>({id:t.id,origin:t.origin??null,provider:t.provider,nativeId:t.nativeId,status:t.status,reply:t.reply})),coordination:state,automaticWake:true,happier:false};
   await writeFile(join(dir,'automatic-coordinator-result.json'),JSON.stringify(report,null,2),{mode:0o600});console.log('AUTOMATIC_COORDINATOR_QUALIFIED');
   const worker=state.agents[0],human=service.coordination.humanMessage(worker.id,{text:'Synthetic direct human follow-up: compute 8 + 4. Publish the exact reply HUMAN_REPLY_12: 12 to human with the original message correlation.',requestId:randomUUID()});
   const until=Date.now()+4*60_000;let humanReply;
   while(Date.now()<until){
    humanReply=service.coordination.snapshot(first.conversation.id).messages.find(m=>m.inReplyTo===human.id&&m.to.kind==='human');
    if(humanReply&&service.coordination.agent(worker.id).status==='idle')break;
    if(service.coordination.agent(worker.id).status==='failed')throw Error('Human reply worker failed.');
    await new Promise(r=>setTimeout(r,1500));
   }
   if(!humanReply?.text.includes('HUMAN_REPLY_12: 12')||service.channel.get(human.id)?.delivery?.state!=='replied'||service.coordination.agent(worker.id).status!=='idle')throw Error('No correlated direct human reply.');
   await writeFile(join(dir,'human-reply-result.json'),JSON.stringify({ok:true,at:new Date().toISOString(),nativeId:service.coordination.agent(worker.id).nativeId,request:human.id,reply:humanReply.id,state:service.channel.get(human.id)?.delivery?.state},null,2),{mode:0o600});
   console.log('HUMAN_DIRECT_REPLY_QUALIFIED');console.log('Qualification evidence: '+dir);break;
  }
  if(detail.turns.some(t=>t.status==='failed')||state.agents.some(a=>a.status==='failed')){await writeFile(join(dir,'automatic-coordinator-failure.json'),JSON.stringify({detail,state},null,2),{mode:0o600});throw Error('Native coordination failed; private report saved.');}
  await new Promise(r=>setTimeout(r,1500));
 }
 const final=service.companionStore.detail(first.conversation.id).turns.find(t=>t.origin&&t.status==='completed');
 if(!final)throw Error('Automatic result did not arrive within the qualification window.');
}catch(error){console.error(error);process.exitCode=1;}
finally{service.channel.stop();await Promise.allSettled([service.companion.shutdown(),service.coordination.shutdown()]);service.terminal.shutdown();await new Promise<void>(done=>server.close(()=>done()));store.close();}
