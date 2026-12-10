import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_SIDEBAR, SIDEBAR_KEY, SidebarPreferenceStore, parseSidebarPreferences } from '../src/lib/sidebarPreferences';

class MemoryStorage {
  items = new Map<string,string>();
  getItem(key:string) { return this.items.get(key) ?? null; }
  setItem(key:string,value:string) { this.items.set(key,value); }
  removeItem(key:string) { this.items.delete(key); }
}
const change = (key:string|null,newValue:string|null) => Object.assign(new Event('storage'),{key,newValue});

test('sidebar defaults keep all primary spaces including More in Main and hide legacy cockpit tools',()=>{
  const defaults=parseSidebarPreferences(null);
  assert.equal(defaults.tickets,'main');
  assert.deepEqual(
    DEFAULT_SIDEBAR.order.filter(page=>DEFAULT_SIDEBAR[page]==='main'),
    ['today','inbox','tickets','library','agents','calendar','apprendre','workflowGraph','notes','more'],
  );
  for(const page of ['today','inbox','tickets','library','agents','calendar','apprendre','workflowGraph','notes','more'] as const)assert.equal(defaults[page],'main',page);
  for(const page of ['workBoard','briefing','workBrief','usage','threads','exchanges'] as const)assert.equal(defaults[page],'hidden',page);
  assert.deepEqual(DEFAULT_SIDEBAR.order.filter(page=>DEFAULT_SIDEBAR[page]==='hidden').sort(),['briefing','exchanges','threads','usage','workBoard','workBrief']);
});
test('saved 9-item main navigation stays intact while preserving custom hidden or reordered placements',()=>{
  const savedNine = JSON.stringify({
    version: 1,
    knowledge: true,
    placements: {
      today: 'main', tickets: 'main', inbox: 'main', notes: 'main', library: 'main',
      apprendre: 'main', calendar: 'main', agents: 'main', workBoard: 'more',
      artifacts: 'main', workflowGraph: 'main', briefing: 'more', workBrief: 'more',
      threads: 'hidden', exchanges: 'hidden', usage: 'more',
    },
    order: ['today', 'tickets', 'agents', 'inbox', 'library', 'calendar', 'apprendre', 'artifacts', 'workflowGraph', 'briefing', 'workBrief', 'threads', 'exchanges', 'usage', 'notes', 'workBoard'],
  });
  const parsed = parseSidebarPreferences(savedNine);
  for (const page of ['today', 'tickets', 'agents', 'inbox', 'library', 'calendar', 'apprendre', 'workflowGraph', 'notes'] as const) {
    assert.equal(parsed[page], 'main', `${page} stays in main`);
  }
  for (const page of ['workBoard', 'briefing', 'workBrief', 'usage'] as const) {
    assert.equal(parsed[page], 'hidden', `${page} cleaned from More`);
  }

  // Genuine user customization: hid notes -> must stay hidden
  const customHidden = parseSidebarPreferences(JSON.stringify({
    version: 1,
    knowledge: true,
    placements: {
      today: 'main', tickets: 'main', inbox: 'main', notes: 'hidden', library: 'main',
      apprendre: 'main', calendar: 'main', agents: 'main', workflowGraph: 'main',
      threads: 'hidden', exchanges: 'hidden',
    },
  }));
  assert.equal(customHidden.notes, 'hidden');
  assert.equal(customHidden.agents, 'main');
  assert.equal(customHidden.calendar, 'main');

  // Genuine user customization: custom order -> preserved
  const customReordered = parseSidebarPreferences(JSON.stringify({
    version: 1,
    knowledge: true,
    placements: {
      today: 'main', tickets: 'main', inbox: 'main', notes: 'main', library: 'main',
      apprendre: 'main', calendar: 'main', agents: 'main', workflowGraph: 'main',
      threads: 'hidden', exchanges: 'hidden',
    },
    order: ['today', 'notes', 'inbox', 'tickets', 'library', 'agents', 'calendar', 'apprendre', 'workflowGraph'],
  }));
  assert.equal(customReordered.notes, 'main');
  assert.equal(customReordered.order[1], 'notes');
});
test('a placement saved for a T3 Code overlap page still overrides the hidden default',()=>{
  const saved=parseSidebarPreferences(JSON.stringify({version:1,knowledge:true,cleanMore:true,placements:{agents:'more',threads:'main',exchanges:'more',usage:'more'}}));
  assert.equal(saved.agents,'more');assert.equal(saved.threads,'main');assert.equal(saved.exchanges,'more');assert.equal(saved.usage,'more');
});
test('invalid and partial preferences cannot lose pages or introduce unknown navigation entries',()=>{
  for(const raw of ['invalid','null','[]','{}','{"version":2,"placements":{"tickets":"hidden"}}','x'.repeat(5000)])assert.deepEqual(parseSidebarPreferences(raw),DEFAULT_SIDEBAR);
  const partial=parseSidebarPreferences(JSON.stringify({version:1,placements:{tickets:'more',threads:'main',calendar:'invalid',unknown:'main',__proto__:'main'}}));
  assert.equal(partial.tickets,'more');assert.equal(partial.threads,'main');assert.equal(partial.calendar,'main');assert.equal(partial.usage,'hidden');
  assert.deepEqual(Object.keys(partial).sort(),Object.keys(DEFAULT_SIDEBAR).sort());assert.ok(Object.isFrozen(partial));
});
test('changes survive a new store and reset restores the new defaults',()=>{
  const storage=new MemoryStorage(),events=new EventTarget(),store=new SidebarPreferenceStore(()=>storage,()=>events);
  let notifications=0;const stop=store.subscribe(()=>notifications++);
  store.set('tickets','more');store.set('threads','main');store.set('library','hidden');
  const loaded=new SidebarPreferenceStore(()=>storage,()=>events);assert.equal(loaded.getSnapshot().tickets,'more');assert.equal(loaded.getSnapshot().threads,'main');assert.equal(loaded.getSnapshot().library,'hidden');
  assert.equal(notifications,3);store.set('tickets','more');assert.equal(notifications,3);
  store.reset();assert.deepEqual(store.getSnapshot(),DEFAULT_SIDEBAR);assert.equal(storage.getItem(SIDEBAR_KEY),null);stop();
});
test('dragging reorders pages around core links and moves them between sections without duplicates',()=>{
  const storage=new MemoryStorage(),store=new SidebarPreferenceStore(()=>storage,()=>null);
  store.move('tickets','main','inbox','before');
  assert.deepEqual(store.getSnapshot().order.slice(0,4),['today','tickets','inbox','library']);
  store.move('tickets','more','workflowGraph','after');assert.equal(store.getSnapshot().tickets,'more');
  store.move('briefing','main','today','before');assert.equal(store.getSnapshot().order[0],'briefing');
  store.move('tickets','main','agents','after');assert.equal(store.getSnapshot().tickets,'main');
  assert.equal(new Set(store.getSnapshot().order).size,store.getSnapshot().order.length);
  const reloaded=new SidebarPreferenceStore(()=>storage,()=>null);assert.deepEqual(reloaded.getSnapshot(),store.getSnapshot());
  store.move('today','more');assert.equal(store.getSnapshot().today,'main');
});
test('saved order ignores unknown and duplicate entries and retains required navigation',()=>{
  const prefs=parseSidebarPreferences(JSON.stringify({version:1,placements:{today:'hidden',agents:'more'},order:['tickets','tickets','unknown','calendar']}));
  assert.deepEqual(prefs.order.slice(0,2),['tickets','calendar']);assert.equal(new Set(prefs.order).size,prefs.order.length);
  assert.equal(prefs.today,'main');assert.equal(prefs.agents,'more');assert.equal(prefs.order.length,DEFAULT_SIDEBAR.order.length);
});
test('cross-tab changes apply once, unrelated events are ignored, and the listener is removed',()=>{
  const storage=new MemoryStorage(),events=new EventTarget();let added=0,removed=0;
  const add=events.addEventListener.bind(events),remove=events.removeEventListener.bind(events);
  events.addEventListener=(...args)=>{added++;add(...args);};events.removeEventListener=(...args)=>{removed++;remove(...args);};
  const store=new SidebarPreferenceStore(()=>storage,()=>events);let a=0,b=0;
  const stopA=store.subscribe(()=>a++),stopB=store.subscribe(()=>b++);assert.equal(added,1);
  events.dispatchEvent(change('unrelated','{}'));assert.equal(a,0);
  events.dispatchEvent(change(SIDEBAR_KEY,JSON.stringify({version:1,placements:{tickets:'hidden'}})));assert.equal(store.getSnapshot().tickets,'hidden');assert.equal(a,1);assert.equal(b,1);
  events.dispatchEvent(change(null,null));assert.deepEqual(store.getSnapshot(),DEFAULT_SIDEBAR);assert.equal(a,2);
  stopA();assert.equal(removed,0);stopB();assert.equal(removed,1);
});
test('storage refusal keeps customization usable in memory through subscription changes',()=>{
  const store=new SidebarPreferenceStore(()=>{throw Error('Storage disabled');},()=>null);
  store.set('tickets','more');const stop=store.subscribe(()=>{});assert.equal(store.getSnapshot().tickets,'more');stop();
  store.set('threads','main');const stopAgain=store.subscribe(()=>{});assert.equal(store.getSnapshot().threads,'main');store.reset();assert.deepEqual(store.getSnapshot(),DEFAULT_SIDEBAR);stopAgain();
});
test('one-time cleanMore migration hides legacy More tools while preserving explicit main or post-migration More choices',()=>{
  const legacy=parseSidebarPreferences(JSON.stringify({version:1,knowledge:true,placements:{workBoard:'more',briefing:'more',workBrief:'more',usage:'more',agents:'main'}}));
  for(const page of ['workBoard','briefing','workBrief','usage'] as const)assert.equal(legacy[page],'hidden',page);
  assert.equal(legacy.agents,'main');
  const explicitMain=parseSidebarPreferences(JSON.stringify({version:1,knowledge:true,placements:{usage:'main',briefing:'more'}}));
  assert.equal(explicitMain.usage,'main');assert.equal(explicitMain.briefing,'hidden');
  const storage=new MemoryStorage(),store=new SidebarPreferenceStore(()=>storage,()=>null);
  store.set('usage','more');
  const reloaded=new SidebarPreferenceStore(()=>storage,()=>null);
  assert.equal(reloaded.getSnapshot().usage,'more');
});
