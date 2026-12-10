import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { resolve, join } from 'node:path';
import { chromium } from 'playwright-core';
import type { CalendarEvent, RoutineCalendarOutcome } from '../../shared/calendar';
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Use the guarded chat-bench launcher.');
const baseline = process.argv.includes('--baseline');
const out = resolve('.local/e2e/routines-fix', baseline ? 'before' : 'after');
mkdirSync(out, { recursive: true });
const { Bench } = await import('../chat-bench/server');
const bench = new Bench();
const dist = baseline ? '.local/routines-before-dist' : process.env.CHAT_BENCH_DIST!;
await bench.start(dist);
const author = bench.chat('routine-author', 'Sample author', 2);
for(let i=0;i<5;i++) bench.chat(`hidden-${i}`, `HiddenFixture ${i}`, 3);
await bench.listen(resolve(dist));
for(let i=0;i<5;i++) {
  bench.service.attention.ask({ sessionId: author.id, parent: author.nativeId, toolUseId: `fixture-${i}`, attribution: 'confirmed-transcript' }, {requestId:randomUUID(),document:{schema:'board.question/1',format:'choose',purpose:'decision',accepts:{text:true},title:`HiddenFixture ${i}`,ask:`HiddenFixture ${i}?`,options:[{id:'yes',label:'Yes'},{id:'no',label:'No'}]}} as never);
  bench.service.pages.publish({id:`hidden-page-${i}`,title:`HiddenFixture ${i}`,html:'<p>Only synthetic fixture text.</p>',project:'master-board',purpose:'explain',origin:'work',topics:['board']} as never,{provider:'claude',sessionId:author.nativeId,path:null});
}
const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Paris' }).format(new Date());
const at = (h: number, m = 0) => `${day}T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00+01:00`;
const event = (id: string, title: string, start: string, end: string | null, outcome?: RoutineCalendarOutcome): CalendarEvent => ({
  id, title, start, end, calendarId: outcome ? 'routine' : 'board', source: outcome ? 'routine' : 'board', allDay: false, due: null, type: null,
  state: outcome === 'partial' || outcome === 'done' ? 'done' : 'planned', sourceState: outcome ?? null,
  createdBy: outcome ? 'system' : 'owner', provenance: { sourceId: id, label: 'Synthetic fixture', observedAt: start, conversationId: null, messageId: null, commandId: null },
  link: null, revision: '1', editableBy: [], editableFields: [], reminders: [], externalLink: null,
  ...(outcome ? { routine: { routineId: 'reader', name: title, scheduledAt: start, startedAt: start, finishedAt: end, outcome, outputUrl: null, cause: null } } : {}),
});
const events = Array.from({ length: 20 }, (_, i) => event(`reader-${i}`, 'Reader', at(8, i), at(9, i), i === 19 ? 'failed' : 'partial'));
events.push(event('meeting', 'Project meeting', at(8), at(9)), event('walk', 'Morning walk', at(8, 15), at(9, 15)), event('review', 'Review the sample', at(8, 30), at(9, 30)), { ...event('done', 'Finished sample task', at(7), at(7, 30)), state: 'done' });
events.push(...Array.from({length:5},(_,i)=>event(`hidden-event-${i}`,`HiddenFixture ${i}`,at(10,i),at(11,i))));
for(const [id,title,outcome,hour] of [['expected','Earlier check','unknown',6],['upcoming','Evening review','scheduled',23]] as const) {
  const row=event(id,title,at(hour,59),null,outcome); row.routine={...row.routine!,routineId:id,startedAt:null};events.push(row);
}
const errors: string[] = [], checks: string[] = [];
const browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM });
try {
  for (const theme of ['light', 'dark'] as const) for (const width of [1440, 390]) {
    const context = await browser.newContext({ viewport: { width, height: 1000 }, colorScheme: theme });
    await context.addInitScript(({ theme }) => { localStorage.setItem('master-board.theme', theme); localStorage.setItem('master-board.locale', 'en'); localStorage.setItem('master-board:inbox-view', 'list'); }, { theme });
    const page = await context.newPage();
    await page.route('**/api/private-words', route => route.fulfill({json:{rules:{words:['HiddenFixture'],phrases:[],allow:[]},error:false,path:'synthetic'}}));
    await page.route(/\/api\/work-brief(?:\?|$)/, async route => {
      const response=await route.fetch(), body=await response.json();
      const sessions=Array.from({length:5},(_,i)=>({id:`hidden-session-${i}`,nativeId:randomUUID(),provider:'claude',title:`HiddenFixture ${i}`,cwd:null,parentId:null,lastInteractionAt:at(10),messages:4,readState:'read',summary:{en:'Synthetic summary.',fr:'Résumé synthétique.'}}));
      const edition={id:'synthetic-recall',date:day,sourceDate:day,from:at(0),to:at(23),timezone:'Europe/Paris',status:'complete',startedAt:at(8),finishedAt:at(8,30),model:'gpt-6.1-sol',effort:'max',stage:'finished',chunksDone:1,chunksTotal:1,nativeSessionIds:[],sessions,github:[],topics:[],summary:null,recall:[],priorityTopicIds:[],coverage:{filesScanned:5,messages:20,skippedRecords:0,excludedInternal:0,warnings:[]},error:null};
      await route.fulfill({response,json:{...body,today:day,edition,lastGood:null,archive:[],catchUpDue:false,running:false,activityToday:null}});
    });
    page.on('pageerror', e => errors.push(String(e)));
    await page.route('**/api/calendar?*', async route => {
      const response = await route.fetch(), body = await response.json();
      const calendars = [{ id: 'board', source: 'board', title: 'My calendar', account: null, enabled: true, agentAccess: 'titles', color: '#888888' }, { id: 'routine', source: 'routine', title: 'Routines', account: null, enabled: true, agentAccess: 'busy', color: '#888888' }, {id:'google:sample',source:'google',title:'Sample external calendar',account:null,enabled:true,agentAccess:'busy',color:'#888888'}];
      await route.fulfill({ response, json: { ...body, events, settings: { ...body.settings, calendars } } });
    });
    await page.route('**/api/today', async route => {
      const response = await route.fetch(), body = await response.json();
      await route.fulfill({ response, json: { ...body, today: { ...body.today, day, available: true, events } } });
    });
    await page.goto(`${bench.base}/calendrier?vue=jour&date=${day}&observer=1`);
    await page.locator('.fc-timegrid').waitFor();
    await page.getByText('Project meeting', { exact: true }).first().waitFor();
    await page.waitForTimeout(350);
    await page.screenshot({ path: join(out, `calendar-${theme}-${width}.png`), fullPage: true });
    if (!baseline) {
      const rows = page.locator('.cal-routine-row').filter({hasText:'Reader'});
      assert.equal(await rows.count(), 1, '20 Reader runs collapse into one rail row');
      assert.match(await rows.innerText(), /20.*19.*partial/i);
      assert.equal(await page.locator('.cal-routine-row').count(),3);
      await page.locator('.cal-routine-row').getByText('No record',{exact:true}).waitFor();
      await page.locator('.cal-routine-row').getByText('Scheduled',{exact:true}).waitFor();
      assert.equal(await page.locator('.fc-event.cal-ev--routine').count(), 0, 'routine runs never occupy timed blocks');
      await rows.click();
      assert.equal(await page.locator('.cal-night-runs > li').count(), 20, 'the docked pane opens all runs');
      await page.screenshot({ path: join(out, `calendar-dock-${theme}-${width}.png`), fullPage: true });
      await page.keyboard.press('Escape');
      assert.equal(await page.locator('.cal__main > .private-group', {hasText:'5 private'}).count(),1);
      const done=page.locator('.cal-ev--done .cal-ev__title').filter({hasText:'Finished sample task'});
      assert.equal(await done.count(),1);assert.match(await done.evaluate(el=>getComputedStyle(el).textDecorationLine),/line-through/);
      if(width===390) await page.getByRole('button',{name:'Calendars',exact:true}).click();
      const access=page.getByRole('combobox',{name:'What agents see',exact:true});
      await access.click(); await page.getByRole('option',{name:'Agents see: busy',exact:true}).waitFor();
      await page.keyboard.press('Escape');
      if(width===390) await page.getByRole('button',{name:'Calendars',exact:true}).click();
      const boxes=await page.locator('.cal-routine-row').evaluateAll(rows=>rows.map(row=>{const b=row.getBoundingClientRect();return {left:b.left,right:b.right,top:b.top,bottom:b.bottom};}));
      assert.ok(boxes.every((b,i)=>boxes.slice(i+1).every(a=>a.left>=b.right||a.right<=b.left||a.top>=b.bottom||a.bottom<=b.top)),'rail rows never overlap');
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'no page overflow');
      await page.getByRole('radio',{name:'One Night event',exact:true}).click();
      await page.locator('.cal-ev--night').first().waitFor();
      await page.getByRole('radio',{name:'Each run',exact:true}).click();
      await page.locator('.cal-routine-row').first().waitFor();
      assert.equal(await page.locator('.cal-routine-row').count(),3);
      checks.push(`calendar ${theme} ${width}: rail, 20 docked runs, privacy group, strike-through, access select, no overflow`);
    }
    await page.goto(`${bench.base}/?observer=1`);
    // #478 part 2: the day is one list; the second « Today » zone and its routines line left (the Calendar holds the runs).
    await page.locator('[data-day-list]').waitFor();
    // A past block sits under « Earlier », folded: it is in the list, not on screen.
    await page.locator('section.today-day').getByText('Project meeting', { exact: true }).first().waitFor({ state: 'attached' });
    await page.locator('[data-day-list]').scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(out, `today-${theme}-${width}.png`), fullPage: true });
    if (!baseline) {
      const day = page.locator('section.today-day');
      assert.equal(await day.locator('.work-request').getByText('Reader', { exact: true }).count(), 0, 'no routine is a row');
      assert.equal(await page.locator('.today-routines').count(), 0, 'no routines line on Today');
      assert.ok(await day.locator('.private-group', { hasText: /private/ }).count() >= 1, 'private blocks fold for an observer');
      checks.push(`today ${theme} ${width}: no routine row, private blocks folded`);
    }
    for(const [name,path,ready] of [['recall','/reprise','.wsess-list'],['inbox','/inbox','.qrows'],['agents','/agents','.crail__list'],['library','/bibliotheque','.ltree-folder']] as const) {
      console.log(`privacy ${name} ${theme} ${width}`);
      await page.goto(`${bench.base}${path}?observer=1`);
      // #443: the Library opens on its tree; on a phone, Recent lists the pages on the next screen.
      if(name==='library'&&width<=860) await page.locator('[role="treeitem"]',{hasText:'Recent'}).first().click();
      await page.locator('.private-group').first().waitFor({timeout:10000}).catch(async error=>{await page.screenshot({path:join(out,`failed-${name}-${theme}-${width}.png`)});throw error;});
      if(!baseline) {
        const list=page.locator(ready).first();
        await list.waitFor();
        assert.equal(await list.locator('.private-group').count(),1,`${name}: consecutive masked rows merge`);
        assert.doesNotMatch(await list.innerHTML(),/HiddenFixture/);
        checks.push(`${name} ${theme} ${width}: one private group, no hidden text or links`);
      }
      await page.screenshot({path:join(out,`${name}-${theme}-${width}.png`),fullPage:true});
    }
    await context.close();
  }
  assert.deepEqual(errors, []);
  writeFileSync(join(out, 'result.json'), JSON.stringify({ checks, errors }, null, 2));
  console.log(`${checks.length} browser checks passed; screenshots: ${out}`);
} finally { await browser.close(); await bench.stop(); }
