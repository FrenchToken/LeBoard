import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { AddressInfo } from 'node:net';
import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { chromium, type Browser, type Page } from 'playwright-core';
import { BoardStore } from '../../server/store';
import { BoardService } from '../../server/service';
import { createApi } from '../../server/app';
import { NativeChat } from '../../server/native-chat';
import { NativeApps } from '../../server/native-apps';
import { demoSnapshot } from '../../server/demo';
import type { NativeDriverInput } from '../../server/native-chat-drivers';
import type { AgentSession, TranscriptMessage } from '../../shared/contracts';
import type { NativeChatAnswerInput } from '../../shared/native-chat';

/*
 * node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/chat-while-working.ts --no-write
 * Real UI and API, demo runtime, temporary HOME, in-memory fake native driver. No native process or real job.
 * The only demo guard relaxed below belongs to the single synthetic NativeChat fixture: its snapshot drops
 * NATIVE_DEMO, and the workspace says `demo: false` so that the page offers native chat for this one session.
 * Screenshots go to --shots <dir> when given, else output/playwright/chat-while-working.
 */
const home=process.env.CHAT_BENCH_HOME;
assert.ok(home&&process.env.HOME===home&&process.env.MASTER_BOARD_NO_JOBS==='1','Use the guarded chat bench');
const shotsAt=process.argv.indexOf('--shots');
const out=resolve(shotsAt>=0&&process.argv[shotsAt+1]?process.argv[shotsAt+1]:'output/playwright/chat-while-working');mkdirSync(out,{recursive:true});
const runtime={home,dataDir:home,config:{sessionRoots:[]},demo:true,port:0};
const store=new BoardStore(join(home,'board.sqlite'));
const service=new BoardService(runtime,store);
const nativeId=randomUUID(),id=`codex:${nativeId}`,path=join(home,'synthetic-chat.jsonl');
writeFileSync(path,'{"type":"user","text":"Synthetic chat"}\n');
const session:AgentSession={...demoSnapshot().sessions[0],id,nativeId,source:'codex',title:'Review the message flow',
  directory:home,branch:'demo/chat',controlReason:null,state:'idle',nativeSignal:null,observation:'history'};
const messages:TranscriptMessage[]=Array.from({length:28},(_,i)=>({id:`history-${i}`,role:i%2?'assistant':'user',
  text:i%2?'The message keeps its request identity from the composer to the native session. '.repeat(5):`Synthetic example ${i/2+1}: how does delivery stay reliable?`,
  createdAt:new Date(Date.UTC(2026,0,1,10,i)).toISOString()}));
service.sessions=async()=>[session];
service.session=async selected=>selected===id?{session,messages,truncated:false,history:{before:null,hasMore:false,limitation:null}}:null;
const realWorkspace=service.snapshot.bind(service);
// The client hides native chat in a demo workspace (Sessions.tsx `!snapshot?.demo`). Only this fixture's native chat is real.
service.snapshot=async(...args)=>({...await realWorkspace(...args),demo:false,sessions:[session]});
service.native.versionForView=async()=> 'synthetic-only';
let live:NativeDriverInput|null=null;
let endTurn:((value:{status:'completed'|'interrupted'})=>void)|null=null;
let steers=0;
const native=new NativeChat(store.db,runtime,new NativeApps(home,true),{
  reference:async selected=>selected===id?{session,path}:null,settings:async()=>({sandbox:'read-only',model:'gpt-6.1-sol'}),
  owner:async()=>({owner:'none',reason:null,pids:[]}),blocked:()=>false,retained:()=>{},
  openTerminal:async()=>{throw Error('The demo cannot open a native app');},
},async input=>{
  live=input;
  input.onSettings({model:'gpt-6.1-sol',effort:'max',permissions:'read-only'});
  input.onControl?.({turnId:`synthetic-${randomUUID()}`,steer:async()=>{steers++;return 'accepted';}});
  return new Promise(resolve=>{
    endTurn=resolve;
    input.signal.addEventListener('abort',()=>resolve({status:'interrupted'}),{once:true});
  });
});
const readNative=native.snapshot.bind(native);
native.snapshot=async selected=>{
  assert.equal(selected,id);
  const snapshot=await readNative(selected);
  const active=Boolean(snapshot.turn&&['starting','running','needs-input','stopping'].includes(snapshot.turn.status));
  return {...snapshot,reason:null,canActivate:!snapshot.activated&&!active,canSend:snapshot.activated&&!active,
    delivery:snapshot.turn?.status==='running'?'steer':'queue'};
};
Object.defineProperty(service,'nativeChat',{value:native});
const app=createApi(service);
const dist=resolve(process.env.CHAT_BENCH_DIST??'dist');
app.use('*',serveStatic({root:dist}));app.get('*',serveStatic({path:join(dist,'index.html')}));
const server=serve({hostname:'127.0.0.1',port:0,fetch:app.fetch});
server.on('error',error=>{console.error(error);process.exitCode=1;});
await once(server,'listening');
runtime.port=(server.address() as AddressInfo).port;assert.notEqual(runtime.port,47831);
const base=`http://127.0.0.1:${runtime.port}`;
let browser:Browser|undefined,current:Page|undefined;
const errors:string[]=[];
async function until(check:()=>boolean|Promise<boolean>){
  for(let i=0;i<200;i++){if(await check())return;await new Promise(resolve=>setTimeout(resolve,20));}
  assert.ok(await check(),'The synthetic state reached the expected result');
}
try{
  browser=await chromium.launch({executablePath:process.env.CHAT_BENCH_CHROMIUM,headless:true,
    args:['--use-mock-keychain','--password-store=basic','--no-first-run']});
  for(const theme of ['light','dark'])for(const width of [1440,390]){
    const context=await browser.newContext({viewport:{width,height:900},locale:'en-US'});
    await context.addInitScript(theme=>{
      localStorage.setItem('master-board.locale','en');localStorage.setItem('master-board.theme',theme);
      localStorage.setItem('master-board:companion',JSON.stringify({open:false,lastProvider:'codex'}));
    },theme);
    const page=await context.newPage();current=page;page.on('pageerror',error=>errors.push(error.message));
    await page.goto(`${base}/agents/${encodeURIComponent(id)}`);
    const composer=page.locator('.nchat-composer'),input=composer.locator('textarea');
    // The first visit continues the conversation here with the real start button; later visits find it activated.
    const start=page.locator('.nchat-start--ready .btn--primary');
    await input.or(start).first().waitFor();
    if(await start.isVisible()){await start.click();await input.waitFor();}
    // Before acknowledgement, the optimistic node already exists. Its DOM identity survives the server echo.
    let releaseSend!:()=>void;
    const held=new Promise<void>(resolve=>{releaseSend=resolve;});
    // Held once, then released: an unroute while the handler still waits would answer the request a second time.
    await page.route('**/native/send',async route=>{await held;await route.continue();},{times:1});
    await input.fill('Check the message flow and its queue.');await input.press('Enter');
    await page.locator('[data-user-request]').last().waitFor();
    const optimistic=await page.locator('[data-user-request]').last().elementHandle();
    // Sol review, PR 122: a second message while the first still waits for its receipt is queued once, never lost.
    await input.fill('A second message while the first is unconfirmed.');await input.press('Enter');
    await page.locator('[data-queue-item]').filter({hasText:'A second message'}).waitFor();
    assert.equal((await native.snapshot(id)).queue.length,0,'It waits in the tab until the first message has its receipt');
    releaseSend();
    await until(async()=>(await native.snapshot(id)).queue.some(item=>item.text==='A second message while the first is unconfirmed.'));
    await until(async()=>(await native.snapshot(id)).turn?.status==='running');
    assert.equal((await native.snapshot(id)).queue.filter(item=>item.text==='A second message while the first is unconfirmed.').length,1,'Queued exactly once');
    await page.locator('[data-queue-item]').filter({hasText:'A second message'}).locator('[data-queue-remove]').click();
    await until(async()=>(await native.snapshot(id)).queue.length===0);
    await page.locator('[data-primary-action="stop"]').waitFor();
    assert.equal(await optimistic!.evaluate(node=>node.isConnected),true,'Acknowledgement preserves the optimistic bubble');
    await page.waitForFunction(()=>{
      const reader=document.querySelector('.reader'),message=document.querySelectorAll('[data-user-request]');
      if(!reader||!message.length)return false;
      return Math.abs(message[message.length-1].getBoundingClientRect().top-reader.getBoundingClientRect().top-24)<6;
    });
    live!.onActivity({id:'read',kind:'tool',title:'Read server/native-chat.ts',detail:'Synthetic source read',status:'completed'});
    live!.onActivity({id:'test',kind:'tool',title:'Run the affected tests',detail:'Synthetic test process',status:'running'});
    await input.fill('Use the synthetic staging data.');
    await page.locator('[data-primary-action="steer"]').waitFor();
    await input.press('Control+Enter');
    await page.locator('[data-queue-item]').waitFor();
    assert.match(await page.locator('[data-queue-item]').innerText(),/Queued/);
    await page.reload();await input.waitFor();await page.locator('[data-queue-item]').waitFor();
    assert.equal((await native.snapshot(id)).queue.length,1,'The durable queue survives reload');
    await page.screenshot({path:join(out,`${theme}-${width}-working-queued.png`)});
    // Edit by the empty-composer shortcut, then requeue and remove using the strip.
    await input.press('ArrowUp');await until(async()=>(await input.inputValue())==='Use the synthetic staging data.');
    assert.equal((await native.snapshot(id)).queue.length,0);
    await input.fill('An edited synthetic follow-up.');await input.press('Control+Enter');
    await page.locator('[data-queue-item]').waitFor();
    await page.locator('[data-queue-send]').click();await until(()=>steers>0);
    await until(async()=>(await native.snapshot(id)).queue.length===0);
    await input.fill('A removable synthetic message.');await input.press('Control+Enter');
    await page.locator('[data-queue-remove]').click();await until(async()=>(await native.snapshot(id)).queue.length===0);
    // Any upward scroll releases following. The pill appears after the 150 ms debounce.
    const scroller=page.locator('.reader');await scroller.hover();await page.mouse.wheel(0,-400);
    await page.locator('.reader__follow.is-shown button').waitFor();
    // The wheel scroll can land over several frames: read the position once it holds still for 100 ms.
    let before=-1;
    await until(async()=>{const top=await scroller.evaluate(element=>element.scrollTop);await page.waitForTimeout(100);
      const settled=top===await scroller.evaluate(element=>element.scrollTop);before=top;return settled;});
    live!.onText('The synthetic reply starts here.');
    await page.waitForTimeout(250);
    assert.ok(Math.abs(await scroller.evaluate(element=>element.scrollTop)-before)<4,'Streaming leaves the reading position alone');
    await page.locator('.reader__follow.is-shown button').click();
    const approvalResponse:Promise<NativeChatAnswerInput>=live!.ask({kind:'approval',title:'Run the focused tests',detail:'Synthetic focused tests',command:'node --import tsx --test tests/sample.test.ts',toolName:'commandExecution',
      questions:[],schema:null,url:null,decisions:['allow','deny'],allowForSession:true});
    await composer.locator('[data-prompt]').waitFor();
    assert.equal(await page.locator('.nchat-live [data-prompt]').count(),0,'Permission is shown inside the composer once');
    assert.equal(await composer.locator('textarea').count(),0,'Unsupported typed redirects are unavailable');
    await page.screenshot({path:join(out,`${theme}-${width}-permission-waiting.png`)});
    await composer.getByRole('button',{name:'Approve',exact:true}).click();assert.equal((await approvalResponse).decision,'allow');
    live!.onActivity({id:'test',kind:'tool',title:'Run the affected tests',detail:'Synthetic tests passed',status:'completed'});
    live!.onActivity({id:'edit',kind:'tool',title:'Update the message flow',detail:'Synthetic change',status:'completed',files:['src/sample.ts']});
    live!.onText('The message flow is ready. The queue keeps its order, and each message keeps its identity.');
    endTurn!({status:'completed'});await until(async()=>(await native.snapshot(id)).turn?.status==='completed');
    await page.locator('[data-work-fold]').filter({hasText:/Worked for/}).waitFor();
    assert.equal(await page.locator('.nchat-work__steps').count(),0);
    await page.locator('.nchat-files code').waitFor();
    await page.screenshot({path:join(out,`${theme}-${width}-finished-folded.png`)});
    await page.locator('[data-work-fold]').click();await page.locator('.nchat-work__steps').waitFor();
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),true,'No page overflow');
    await context.close();steers=0;
  }
  assert.deepEqual(errors,[]);console.log('PASS: chat while working, 12 screenshots, light/dark, 1440/390');
}catch(error){
  // The screen at the failing step, beside the screenshots: a timeout alone never says what the page showed.
  await current?.screenshot({path:join(out,'failure.png')}).catch(()=>undefined);
  throw error;
}finally{
  await browser?.close();await native.shutdown();await service.workflowRepair.shutdown();
  if('closeAllConnections' in server)server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));store.close();
}
