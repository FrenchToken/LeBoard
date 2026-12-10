import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdirSync,readFileSync,rmSync,writeFileSync,utimesSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {chromium,type Browser,type Page} from 'playwright-core';
import {mergeClaudePresence} from '../../server/presence';
import type {InputRequest} from '../../shared/attention';
import {Bench} from '../chat-bench/server';

// Synthetic fork, real outbox and native admission, fake engine. Never signals a Desktop process.
// Run with scripts/chat-bench/run.ts --script scripts/e2e/desktop-fork-answer.ts --no-write.
// --api-only avoids the listener and Chrome. --shots <directory> captures both themes and widths.
const home=process.env.CHAT_BENCH_HOME;
if(!home||process.env.HOME!==home||process.env.MASTER_BOARD_NO_JOBS!=='1')throw Error('Use the isolated chat bench.');
const apiOnly=process.argv.includes('--api-only'),shotAt=process.argv.indexOf('--shots');
const shots=shotAt<0?null:resolve(process.argv[shotAt+1]);
const bench=new Bench(home);await bench.start(process.env.CHAT_BENCH_DIST!);
const parent=bench.chat('parent','Synthetic parent conversation',2),fork=bench.chat('fork','Synthetic fork conversation',2);
fork.directory=join(home,'fork-work');mkdirSync(fork.directory);
const inherited=readFileSync(parent.path,'utf8').repeat(180);
const own=readFileSync(fork.path,'utf8').split('\n').filter(Boolean).map(line=>JSON.stringify({...JSON.parse(line),cwd:fork.directory})).join('\n')+'\n';
writeFileSync(fork.path,inherited+own);
// The fork is absent from Desktop's registry, as in a process-only presence observation.
rmSync(join(home,'Library/Application Support/Claude/claude-code-sessions'),{recursive:true,force:true});
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!),apiOnly);
const records=mergeClaudePresence([],[{pid:900001,sessionId:fork.nativeId,surface:'desktop',uncertain:false}],new Date().toISOString());
(bench.service.native as any).presence={read:async()=>({records,sources:[]}),codex:async()=>[]};
const poll=async(ok:()=>boolean|Promise<boolean>,what:string)=>{for(let i=0;i<160;i++){if(await ok())return;await new Promise(done=>setTimeout(done,25));}throw Error(`Timed out: ${what}`);};
let browser:Browser|undefined;
const answer=async(q:InputRequest,page?:Page)=>{
  if(page){
    await page.locator('.qform__text').fill('Keep the synthetic setting.');await page.locator('.qform__send').click();
  }else{
    const response=await bench.request(`/api/requests/${encodeURIComponent(q.id)}/answer`,{method:'POST',headers:{'Content-Type':'application/json',Origin:bench.base,'X-Master-Board-Action':'local'},
      body:JSON.stringify({requestId:randomUUID(),revision:q.revision,contentHash:q.contentHash,route:'tool-response',text:'Keep the synthetic setting.'})});
    assert.equal(response.status,200);
  }
};
const capture=async(page:Page|undefined,key:string,state:string)=>{if(page&&shots){mkdirSync(shots,{recursive:true});await page.screenshot({path:join(shots,`${key}-${state}.png`),fullPage:true});}};
/** #425: the folded receipt is not empty: open, it holds the exact saved answer. */
const savedInFold=async(page:Page)=>{await page.locator('.inbox-receipt > summary').click();assert.equal((await page.locator('.inbox-receipt .qreceipt pre').innerText()).trim(),'Keep the synthetic setting.');};
try{
  for(const newer of [parent,fork]){
    utimesSync(parent.path,new Date('2026-10-01'),new Date(newer===parent?'2026-10-03':'2026-10-01'));
    utimesSync(fork.path,new Date('2026-10-01'),new Date(newer===fork?'2026-10-03':'2026-10-01'));
    await bench.service.native.list(true);
    assert.equal(bench.service.native.known(parent.id)?.path,parent.path);
    assert.equal(bench.service.native.known(fork.id)?.path,fork.path);
    assert.equal(bench.service.native.known(fork.id)?.session.directory,fork.directory);
  }
  assert.equal((await bench.service.nativeChat.snapshot(fork.id)).reason,null);
  if(!apiOnly)browser=await chromium.launch({executablePath:process.env.CHAT_BENCH_CHROMIUM,args:['--use-mock-keychain','--password-store=basic','--no-first-run']});
  const modes=apiOnly?[{theme:'light' as const,width:1440}]:(['light','dark'] as const).flatMap(theme=>[1440,390].map(width=>({theme,width})));
  for(const {theme,width} of modes){
    const context=await browser?.newContext({viewport:{width,height:1000},colorScheme:theme}),page=await context?.newPage();
    const errors:string[]=[];page?.on('pageerror',error=>errors.push(error.message));
    await page?.addInitScript(value=>{ if (window !== window.top) return; localStorage.setItem('master-board.theme',value); },theme);
    const caller={sessionId:fork.id,parent:fork.nativeId,toolUseId:'toolu_'+randomUUID(),attribution:'confirmed-transcript' as const};
    for(const failsAgain of [false,true]){
      const q=bench.service.attention.ask(caller,{requestId:randomUUID(),question:'Keep the synthetic setting?'});
      const key=`${theme}-${width}-${failsAgain?'unresolved':'recovered'}`;
      if(page){await page.goto(`${bench.base}/inbox/${encodeURIComponent(q.id)}`);await page.locator('.qform__text').waitFor();}
      await capture(page,key,'before');
      // Reproduce a cached folder loss immediately before admission. Discovery must repair it before the retry.
      const native=bench.service.native,acceptAnswer=bench.service.nativeChat.acceptAnswer.bind(bench.service.nativeChat);
      let admissions=0,release!:()=>void,discoveryStarted=false;
      const gate=new Promise<void>(done=>release=done),discover=native.rediscover.bind(native);
      native.rediscover=async()=>{discoveryStarted=true;await gate;await discover();};
      bench.service.nativeChat.acceptAnswer=async(id,input,humanAt)=>{
        if(id===fork.id&&(admissions++===0||failsAgain))native.known(id)!.session.directory=null;
        return acceptAnswer(id,input,humanAt);
      };
      try{
        const before=bench.turns.length;await answer(q,page);await poll(()=>discoveryStarted,'discovery recovery');
        assert.equal(bench.service.questionAnswers.read(q.id)?.state,'pending');assert.equal(bench.turns.length,before);
        if(page){await page.goto(`${bench.base}/inbox/${encodeURIComponent(q.id)}?tab=answered`);await page.locator('.inbox-receipt').waitFor();assert.equal(await page.locator('[data-answer-not-delivered]').count(),0);await savedInFold(page);}
        await capture(page,key,'recovering');release();await bench.service.questionAnswers.deliver(q.id);
        const stored=bench.service.questionAnswers.read(q.id)!;assert.ok(stored.discoveryRetryAt);assert.equal(admissions,2);
        if(failsAgain){
          assert.equal(stored.state,'blocked');assert.equal(bench.turns.length,before);
          bench.service.questionAnswers.start();await bench.service.questionAnswers.deliver(q.id);assert.equal(admissions,2);
        }else{
          await poll(()=>bench.turns.length===before+1,'fork turn');const turn=bench.turns.at(-1)!;
          assert.equal(turn.input.nativeId,fork.nativeId);assert.equal(turn.input.directory,fork.directory);
          assert.ok(turn.input.text.includes(q.id));turn.finish();
          await poll(async()=>(await bench.service.nativeChat.snapshot(fork.id)).turn?.status==='completed','native turn completion');
        }
        if(page){
          await page.goto(`${bench.base}/inbox/${encodeURIComponent(q.id)}?tab=answered`);await page.locator('.inbox-receipt').waitFor();
          assert.equal(await page.locator('[data-answer-not-delivered]').count(),failsAgain?1:0);
          // #425: the Inbox card says where the answer went. Not delivered is visible without opening anything and never reads « Sent ».
          if(failsAgain){
            assert.equal(await page.locator('[data-answer-not-delivered]').isVisible(),true,'not delivered is shown, not folded');
            assert.equal(await page.locator('[data-answer-not-delivered]').getByRole('button',{name:'Copy answer'}).count(),1,'Copy answer beside it');
            assert.equal(await page.locator('.inbox-receipt > summary').innerText(),'Not delivered · see your saved answer','an undelivered answer never reads Sent');
          }else{
            assert.equal(await page.locator('.inbox-receipt__dest .qdest').isVisible(),true,'a delivered answer keeps its destination line');
            assert.equal(await page.locator('.inbox-receipt > summary').innerText(),'Sent · see what the agent received','Sent only with the proof of delivery');
          }
          await savedInFold(page);
          assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
        }
        await capture(page,key,failsAgain?'not-delivered':'delivered');
      }finally{release();native.rediscover=discover;bench.service.nativeChat.acceptAnswer=acceptAnswer;}
    }
    assert.deepEqual(errors,[]);await context?.close();
  }
  console.error('pass: fork and parent paths, missing presence cwd, one discovery recovery, exact fork turn, bounded failure and unchanged Desktop ownership rules.');
}finally{await browser?.close();await bench.service.questionAnswers.shutdown();await bench.stop();}
