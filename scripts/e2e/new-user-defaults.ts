import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright-core';
import { Bench } from '../chat-bench/server';
import { loadRuntime } from '../../server/config';

const home = process.env.CHAT_BENCH_HOME;
assert.ok(home && home === process.env.HOME && process.env.MASTER_BOARD_NO_JOBS, 'Use the chat-bench launcher.');
const baseline = process.argv.includes('--baseline');
const shots = resolve('output/playwright/new-user-defaults', baseline ? 'before' : 'after');
mkdirSync(shots, {recursive:true});
const bench = new Bench(home);
// loadRuntime reads no config file and has no side effects outside this launcher's temporary data folder.
(bench as Bench & {config:ReturnType<typeof loadRuntime>['config']}).config = loadRuntime().config;
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
const browser = await chromium.launch({executablePath:process.env.CHAT_BENCH_CHROMIUM});
const pages = ['/', '/agents', '/tickets', '/inbox', '/work-board', '/notes', '/calendrier', '/artifacts', '/bibliotheque', '/apprentissage', '/apprendre', '/apprendre/sources', '/apprendre/savoir', '/apprendre/progres', '/workflows', '/workflows?tab=map', '/roles/coach', '/roles/tutor', '/matin', '/matin/sources', '/reprise', '/reprise/aujourdhui', '/usage', '/fils', '/echanges'];
const results: {path:string;width:number;theme:string;errors:string[];french:string[];owner:boolean;step:boolean;overflow:boolean}[] = [];
const writes: string[] = [];
try {
  for (const width of [1440,390]) for (const theme of ['dark','light'] as const) {
    const context = await browser.newContext({viewport:{width,height:1000},colorScheme:theme,locale:'en-GB'});
    await context.addInitScript(({theme}) => { localStorage.setItem('master-board.locale','en'); localStorage.setItem('master-board.theme',theme); }, {theme});
    const page = await context.newPage();
    page.on('request', request => { if (request.method() === 'POST' && /\/(?:briefing|work-brief)\/run/.test(request.url())) writes.push(request.url()); });
    let errors: string[] = [];
    page.on('pageerror', error => errors.push(String(error)));
    for (const path of pages) {
      errors = [];
      await page.goto(bench.base+path);
      await page.locator('#main').waitFor();
      await page.waitForTimeout(path === '/' ? 1300 : 500);
      const text = await page.locator('body').innerText();
      const french = text.match(/\b(?:Aucun|Aucune|Chargement|Données|Réessayer|Tuteur|Lecteur|Compétences|Mon espace)\b/g) ?? [];
      const owner = /\bOwner\b/i.test(text);
      const step = /\b(?:add|connect|create|start|ask|open|select|choose|register|set up|new|send|run|write|pick)\b/i.test(text);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth+1);
      if (!baseline && path === '/calendrier') assert.ok(text.includes('Select a time on the calendar to add an event.'),'The calendar needs a visible next step.');
      results.push({path,width,theme,errors:[...errors],french,owner,step,overflow});
      await page.screenshot({path:join(shots,`${path.replaceAll('/','-').replaceAll('?','-')||'home'}-${width}-${theme}.png`),fullPage:true});
    }
    await context.close();
  }
  const counts = (table:string) => Number((bench.store.db.prepare(`SELECT count(*) n FROM ${table}`).get() as {n:number}).n);
  const jobs = {news:counts('news_editions'),recall:counts('work_brief_editions'),roles:counts('personal_agent_runs'),reader:counts('personal_reader_jobs')};
  writeFileSync(join(shots,'report.json'),JSON.stringify({results,writes,jobs},null,2));
  console.log(JSON.stringify({screens:results.length,errors:results.filter(r=>r.errors.length),french:results.filter(r=>r.french.length),owner:results.filter(r=>r.owner),noStep:results.filter(r=>!r.step),overflow:results.filter(r=>r.overflow),writes,jobs},null,2));
  if (!baseline) {
    const graph = await (await fetch(bench.base+'/api/workflow-graph')).json();
    assert.deepEqual(graph.registryErrors,[],'An absent default registry is an empty state.');
    assert.equal(writes.length,0,'Navigation must never request a routine on a fresh install.');
    assert.deepEqual(jobs,{news:0,recall:0,roles:0,reader:0});
    assert.ok(results.every(r=>!r.errors.length && !r.french.length && !r.owner && r.step),'Every empty page needs an English next step without an error.');
  }
} finally { await browser.close(); await bench.stop(); }
