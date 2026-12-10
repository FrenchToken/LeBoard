import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { chromium } from 'playwright-core';
import { demoSnapshot } from '../../server/demo';
import { projectWork } from '../../server/work-projection';
import type { WorkSnapshot } from '../../shared/work';

// The existing launcher isolates HOME, stubs native tools, disables jobs and owns every process.
// node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/work-agents.ts --no-write --shots output/playwright/work-agents/after
const home=process.env.CHAT_BENCH_HOME;
if(!home||process.env.HOME!==home||process.env.MASTER_BOARD_DATA_DIR!==home||process.env.MASTER_BOARD_NO_JOBS!=='1')throw Error('Use scripts/chat-bench/run.ts.');
const {Bench}=await import('../chat-bench/server');
const bench=new Bench();await bench.start(process.env.CHAT_BENCH_DIST!);await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
const before=process.argv.includes('--before'),shotIndex=process.argv.indexOf('--shots'),shots=shotIndex<0?null:resolve(process.argv[shotIndex+1]);
if(shots)mkdirSync(shots,{recursive:true});
const snapshot=demoSnapshot(),worker=bench.chat('synthetic-work-agent','Synthetic worker',2),at=new Date().toISOString();
const ticket={...snapshot.tickets[0],id:'github:synthetic-work',title:'Synthetic export recovery',source:'github' as const,repository:'sample/board',number:12,
 url:'https://github.com/sample/board/issues/12',body:'## Problem\nAn export needs safe recovery.\n\n## Unknowns\n- learned: run-export-1 — retry identity\n- open: provider response limits\n- answered: card-recovery — retention window\n- open: interrupted export recovery\n',projects:[],threadIds:[],assignees:[],labels:[]};
snapshot.tickets=[ticket];snapshot.sessions=[{...snapshot.sessions[0],id:worker.id,nativeId:worker.nativeId,provider:'claude',title:'Synthetic worker'}];snapshot.threads=[];snapshot.inputRequests=[];
snapshot.demo=false;snapshot.stale=false;snapshot.warnings=[];
const actor={kind:'agent' as const,sessionId:worker.id,ref:'synthetic-work-call'};
let assignment=bench.service.work.mutate({action:'start',requestId:randomUUID(),assignmentId:randomUUID(),expectedRevision:0,ticket:ticket.id,role:'implementer'},actor,ticket).assignment;
for(let i=1;i<=3;i++)assignment=bench.service.work.mutate({action:'deviate',requestId:randomUUID(),assignmentId:assignment.id,expectedRevision:assignment.revision,
 fact:`Provider constraint ${i} appeared during the export.`,choice:`Preserve the completed batch ${i}.`,undo:`Retry batch ${i} after the provider correction.`,important:i===2},actor,undefined,[],d=>{
 return bench.service.attention.askInTransaction({sessionId:worker.id,parent:worker.nativeId,toolUseId:d.id,attribution:'confirmed-transcript'},{requestId:d.id,document:{schema:'board.question/1',format:'choose',purpose:'decision',title:'Synthetic recovery choice',ask:'Keep the completed batch?',comesFrom:'Recover the export.',standsNow:'A provider limit appeared.',options:[{id:'keep',label:'Keep it'},{id:'retry',label:'Retry'}],accepts:{text:true}}}).id;
}).assignment;
bench.service.work.noteTools(worker.id,'0.4.0');
const view=():WorkSnapshot=>{
 const work=projectWork(snapshot,bench.service.work.list(),[],at),row=work.tickets[0];
 row.deviations=bench.service.work.deviations(ticket.id).map(d=>({...d,...(d.cardId?{cardState:'open' as const}:{})}));
 row.agents[0].tools=bench.service.work.tools(worker.id,'0.5.0');return work;
};
const errors:string[]=[];let browser:Awaited<ReturnType<typeof chromium.launch>>|undefined,checks=0;
try{
 browser=await chromium.launch({executablePath:process.env.CHAT_BENCH_CHROMIUM,args:['--use-mock-keychain','--password-store=basic']});
 for(const theme of ['light','dark'] as const)for(const width of [1440,390]){
  const context=await browser.newContext({viewport:{width,height:1100},colorScheme:theme});
  await context.addInitScript(theme=>{localStorage.setItem('master-board.locale','en');localStorage.setItem('master-board.theme',theme);},theme);
  await context.route(/\/api\/workspace(?:\?|$)/,r=>r.fulfill({json:snapshot}));
  await context.route(/\/api\/work(?:\?|$)/,r=>r.fulfill({json:view()}));
  const page=await context.newPage();page.on('pageerror',e=>errors.push(e.message));
  await page.goto(`${bench.base}/tickets/${encodeURIComponent(ticket.id)}`);
  await page.locator('.sheet__title').waitFor();await page.locator('.sheet .wcard__name').filter({hasText:'Synthetic worker'}).waitFor();
  if(!before){
   const unknowns=page.locator('[data-work-unknowns] li');assert.equal(await unknowns.count(),4);
   assert.match((await unknowns.allTextContents())[0],/provider response limits/);assert.match((await unknowns.allTextContents())[1],/interrupted export recovery/);
   assert.equal(await page.locator('[data-work-deviations] > li').count(),3);
   assert.match(await page.locator('[data-work-deviations]').innerText(),/Open/);
   assert.equal(await page.locator('[data-work-deviations] a[href^="/inbox/"]').count(),1);
   await page.locator('.sheet .work-tools-hint').getByText('Board tools out of date: reconnect',{exact:true}).waitFor();
   // Every section must fit the sheet; long content wraps inside it.
   for(const selector of ['[data-work-unknowns]','[data-work-deviations]'])assert.equal(await page.locator(selector).evaluate(el=>el.scrollWidth>el.clientWidth+1),false);
   checks+=7;
  }
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false);checks++;
  if(shots){
   await page.screenshot({path:join(shots,`ticket-${width}-${theme}.png`),fullPage:true});
   if(!before){await page.locator('[data-work-deviations]').scrollIntoViewIfNeeded();await page.screenshot({path:join(shots,`deviations-${width}-${theme}.png`),fullPage:true});}
  }
  if(!before){
   const body=ticket.body;ticket.body='## Problem\nNo unknowns were declared.';
   await page.reload();await page.locator('.sheet .wcard__name').waitFor();
   assert.equal(await page.locator('[data-work-unknowns]').count(),0);checks++;
   ticket.body=body;
  }
  await context.close();
 }
 assert.deepEqual(errors,[]);console.log(`PASS: ${checks} checks, four ${before?'before':'after'} scenes, no browser errors.`);
}finally{await browser?.close();await bench.stop();}
