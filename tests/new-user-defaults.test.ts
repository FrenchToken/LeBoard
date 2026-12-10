import { workWindow } from '../server/work-brief-source';
import { parisDateTime } from '../shared/work-board';
import { NewsStore } from '../server/news-store';
import { WorkBriefStore } from '../server/work-brief-store';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ConfigSchema, newUserConfig } from '../server/config';
import { publicBoardSettings } from '../server/board-display-settings';
import { BoardService } from '../server/service';
import { BoardStore } from '../server/store';
import { createApi } from '../server/app';
import { PageStore } from '../server/page-store';
import { boardSettings, setBoardSettings } from '../shared/board-settings';
import { wallTimeInstants } from '../shared/zoned-time';
import { projectOfPath, projectOfRepository, projectRows } from '../src/lib/todayPage';
import { ownerOf } from '../server/note-routing';
import { parisDay, parisTime } from '../server/calendar-validation';
import { currentScheduleSlot } from '../server/workflow-schedule';
import { parisIso } from '../shared/projects';

test('configuration accepts project IDs, display names and IANA zones, and refuses invalid values', () => {
  const value = ConfigSchema.parse({owner:'Sam',timezone:'Asia/Kolkata',projects:['garden',{id:'atlas',label:'Atlas',paths:['/work/atlas'],repositories:['example/atlas']}]});
  assert.deepEqual(value.projects?.map(p=>p.id),['garden','atlas']);
  assert.equal(value.owner,'Sam');
  assert.equal(ConfigSchema.safeParse({timezone:'Moon/Sea'}).success,false);
  assert.equal(ConfigSchema.safeParse({owner:''}).success,false);
  assert.equal(ConfigSchema.safeParse(newUserConfig()).success,true);
  assert.equal(ConfigSchema.safeParse({projects:['atlas','atlas']}).success,false);
  assert.equal(ConfigSchema.safeParse({projects:[{id:'not a slug'}]}).success,false);
});

test('fresh projects are empty; legacy axes stay available and projects require configuration', () => {
  const fresh = publicBoardSettings(newUserConfig());
  assert.equal(fresh.owner,'');
  assert.deepEqual(fresh.projects,[]);
  assert.deepEqual(fresh.learningAxes?.axes,[]);
  assert.deepEqual(fresh.knowledgeDomains?.concepts,{});
  const legacy = publicBoardSettings({sessionRoots:[]});
  assert.equal(legacy.timezone,'Europe/Paris');
  assert.deepEqual(legacy.projects,[]);
  assert.ok(legacy.learningAxes!.axes.length>0);
  assert.deepEqual(publicBoardSettings({sessionRoots:[],projects:[]}).learningAxes?.axes,[]);
});

test('configured projects classify Today and page comments without matching unrelated folders', () => {
  const before = boardSettings();
  try {
    setBoardSettings(publicBoardSettings(ConfigSchema.parse({owner:'Sam',timezone:'UTC',projects:[{id:'atlas',label:'Atlas',paths:['/work/atlas'],repositories:['example/atlas'],noteOwner:'board'}]})));
    assert.equal(projectOfPath('/work/atlas/src'),'atlas');
    assert.equal(projectOfPath('/work/atlas-copy'),null);
    assert.equal(projectOfRepository('example/atlas'),'atlas');
    assert.equal(projectOfRepository('another/atlas'),null);
    assert.equal(ownerOf({project:'atlas',space:null,ticketRef:null}),'board');
    assert.equal(ownerOf({project:'unknown',space:null,ticketRef:null}),null);
    assert.deepEqual(projectRows(null,[]),[]);
  } finally { setBoardSettings(before); }
});

test('publishing accepts a configured project and keeps old project data readable after a config change', () => {
  const dir=mkdtempSync(join(tmpdir(),'board-projects-'));
  try {
    const pages = new PageStore(dir,undefined,[{id:'atlas'}]);
    const input={title:'Synthetic atlas guide',html:'<!doctype html><title>Atlas</title><p>Guide</p>',project:'atlas',purpose:'explain' as const,origin:'work' as const};
    const caller={provider:'cli' as const,sessionId:null,path:null};
    const receipt=pages.publish(input,caller);
    assert.equal(pages.get(receipt.id).project,'atlas');
    assert.throws(()=>pages.publish({...input,project:'unknown'},caller),/Choose a configured project/);
    assert.equal(new PageStore(dir,undefined,[]).get(receipt.id).project,'atlas');
  } finally { rmSync(dir,{recursive:true,force:true}); }
});

test('dates and schedules use the configured zone, including half-hour offsets and repeated or skipped hours', () => {
  const before=boardSettings();
  try {
    setBoardSettings({...before,timezone:'Asia/Kolkata'});
    assert.equal(parisDay(new Date('2026-11-08T20:00:00Z')),'2026-11-09');
    assert.equal(parisTime('2026-11-09','08:30'),'2026-11-09T03:00:00.000Z');
    assert.equal(parisIso('2026-11-09','08:30'),'2026-11-09T08:30:00+05:30');
    assert.equal(parisDateTime('2026-11-09T08:30'),'2026-11-09T03:00:00.000Z');
    assert.deepEqual(workWindow('2026-11-09'),{sourceDate:'2026-11-08',from:'2026-11-07T18:30:00.000Z',to:'2026-11-08T18:30:00.000Z'});
    assert.equal(currentScheduleSlot({kind:'daily',times:['08:30'],timezone:'America/New_York',onWake:false},Date.parse('2026-11-09T13:35:00Z')),'daily:2026-11-09:08:30');
    assert.deepEqual(wallTimeInstants('2026-03-08','02:30','America/New_York'),[]);
    assert.deepEqual(wallTimeInstants('2026-11-01','01:30','America/New_York'),['2026-11-01T05:30:00.000Z','2026-11-01T06:30:00.000Z']);
  } finally { setBoardSettings(before); }
});

test('a new installation exposes no routines and cannot start a morning job by navigation or catch-up', async () => {
  const dir=mkdtempSync(join(tmpdir(),'board-empty-install-')), store=new BoardStore(join(dir,'board.sqlite'));
  const previous=boardSettings();
  const service=new BoardService({home:dir,dataDir:dir,config:newUserConfig(),demo:false,port:47909},store);
  try {
    const api=createApi(service);
    const settings=await (await api.request('/api/display-settings')).json();
    assert.equal(settings.owner,'');
    const routines=await (await api.request('/api/workflows')).json();
    assert.deepEqual(routines.routines,[]);
    assert.deepEqual(routines.workflows,[]);
    const now='2026-11-09T20:00:00.000Z';
    assert.equal(service.news.snapshot([],now).catchUpDue,false);
    assert.equal(service.workBrief.wakeStatus(new Date(now)).catchUpDue,false);
    assert.equal(service.newsJobs.launch('catch-up').reason,'disabled');
    assert.equal(new NewsStore(store.db).preferences().enabled,false);
    assert.equal(new WorkBriefStore(store.db).settings().enabled,false);
    service.personalAgents.start();
    service.personalReaderJobs.start();
    assert.ok(service.workflowSettings.snapshot().entries.every(entry=>!entry.settings.enabled));
    for (const table of ['news_editions','work_brief_editions','personal_agent_runs','personal_reader_jobs']) assert.equal(store.db.prepare(`SELECT count(*) n FROM ${table}`).get()!.n,0);
    // A real definition makes just that routine visible. Defining it does not enable it.
    mkdirSync(join(dir,'.codex/automations/morning-work-recall'),{recursive:true});
    writeFileSync(join(dir,'.codex/automations/morning-work-recall/automation.toml'),'id="morning-work-recall"\nstatus="PAUSED"\n');
    service.workflows.invalidateList(); // The fixture just changed the definition on disk.
    assert.deepEqual((await service.workflows.list()).routines.map(r=>r.id),['work-recall']);
    service.news.updatePreferences({enabled:true});
    service.workBrief.settingsUpdate({enabled:true});
    assert.equal(service.news.preferences().enabled,true);
    assert.equal(service.workBrief.settings().enabled,true);
  } finally {
    await service.rooms.stop(); await service.workflowRepair.shutdown(); await service.nativeChat.shutdown();
    await service.personalAgents.shutdown(); await service.personalReaderJobs.shutdown();
    store.close(); rmSync(dir,{recursive:true,force:true}); setBoardSettings(previous);
  }
});


test('an old database without explicit routine preferences retains its existing enabled defaults', () => {
  const store = new BoardStore(':memory:');
  try {
    store.db.exec("CREATE TABLE news_settings(name TEXT PRIMARY KEY,payload TEXT NOT NULL); CREATE TABLE work_brief_settings(key TEXT PRIMARY KEY,payload TEXT NOT NULL);");
    assert.equal(new NewsStore(store.db,false).preferences().enabled,true);
    assert.equal(new WorkBriefStore(store.db,false).settings().enabled,true);
  } finally { store.close(); }
});
