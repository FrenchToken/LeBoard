import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright-core';
import { Bench } from '../chat-bench/server';
import { newUserConfig } from '../../server/config';

const home=process.env.CHAT_BENCH_HOME;
assert.ok(home&&home===process.env.HOME&&process.env.MASTER_BOARD_NO_JOBS,'Use the guarded chat-bench launcher.');
const learning=join(home,'learning'),path=join(learning,'coach/projects.json');
mkdirSync(join(learning,'coach'),{recursive:true});
const day=new Date().toISOString().slice(0,10);
const futureDay=`${new Date().getUTCFullYear()+1}-01-14`;
writeFileSync(path,JSON.stringify({v:1,projects:[{id:'sensor',title:'Synthetic sensor readings',horizon:'week',start:day,end:day,status:'active',
  steps:[{id:'check',title:'Check the readings',owner:'Sam',state:'open'}]}]}));
const bench=new Bench(home);
bench.config={...newUserConfig(),owner:'Sam',timezone:'UTC',personal:{learningRoot:learning,memoryRoot:join(home,'memory')}};
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
const entry=bench.service.workflowSettings.get('reader');
bench.service.workflowSettings.update('reader',{requestId:randomUUID(),expectedVersion:entry.version,reason:'Synthetic calendar check',
  settings:{...entry.settings,enabled:true,schedule:{kind:'daily',times:['08:30'],timezone:'America/New_York',onWake:false}}},{kind:'human',id:'Sam'});
const settings=bench.service.calendar.store.settings();
bench.service.calendar.settings({expectedVersion:settings.version,calendars:[{id:'routine',enabled:true,agentAccess:'titles'}]});
const shots=resolve('output/playwright/new-user-defaults/review/after');
mkdirSync(shots,{recursive:true});
const browser=await chromium.launch({executablePath:process.env.CHAT_BENCH_CHROMIUM});
const errors:string[]=[];
let checks=0;
try {
  for(const width of [1440,390]) for(const theme of ['dark','light'] as const){
    const context=await browser.newContext({viewport:{width,height:1000},colorScheme:theme,timezoneId:'UTC',locale:'en-GB'});
    await context.addInitScript(({theme})=>{ if (window !== window.top) return;localStorage.setItem('master-board.locale','en');localStorage.setItem('master-board.theme',theme);},{theme});
    const page=await context.newPage();page.on('pageerror',error=>errors.push(String(error)));
    await page.goto(bench.base+'/');
    const done=page.locator('[data-focus-project="sensor"]').getByRole('button',{name:'Done',exact:true});
    await done.waitFor();
    await page.screenshot({path:join(shots,`focus-open-${width}-${theme}.png`),fullPage:true});
    const saved=page.waitForResponse(response=>response.request().method()==='POST'&&response.url().includes('/api/focus/steps/check'));
    await done.click();assert.equal((await saved).status(),200);checks++;
    assert.equal(JSON.parse(readFileSync(path,'utf8')).projects[0].steps[0].state,'done');checks++;
    await page.screenshot({path:join(shots,`focus-after-click-${width}-${theme}.png`),fullPage:true});
    const reopened=page.waitForResponse(response=>response.request().method()==='POST'&&response.url().includes('/api/focus/steps/check'));
    await page.getByRole('button',{name:'Undo',exact:true}).click();assert.equal((await reopened).status(),200);checks++;
    assert.equal(JSON.parse(readFileSync(path,'utf8')).projects[0].steps[0].state,'open');checks++;
    const calendar=page.waitForResponse(response=>response.url().includes('/api/calendar?')&&response.request().method()==='GET');
    await page.goto(`${bench.base}/calendrier?vue=jour&date=${futureDay}`);
    const response=await (await calendar).json();
    const reader=response.events.find((event:{routine?:{routineId:string}})=>event.routine?.routineId==='reader');
    assert.ok(reader, 'the enabled future routine has a calendar event');
    assert.equal(reader.start,`${futureDay}T13:30:00.000Z`);checks++;
    const event=page.locator('.fc-event').filter({hasText:reader.title});
    await event.first().waitFor();
    assert.ok((await event.first().innerText()).includes('13:30'));checks++;
    await page.screenshot({path:join(shots,`calendar-${width}-${theme}.png`),fullPage:true});
    await context.close();
  }
  assert.deepEqual(errors,[]);checks++;
  writeFileSync(join(shots,'report.json'),JSON.stringify({checks,errors},null,2));
  console.log(`defaults review: ${checks} checks passed`);
} finally {await browser.close();await bench.stop();}
