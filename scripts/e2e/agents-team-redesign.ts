import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, type Page } from 'playwright-core';
import type { AgentSession, WorkspaceSnapshot } from '../../shared/contracts';
import type { WorkSnapshot, WorkAssignment } from '../../shared/work';
import type { RoomTransport } from '../../server/rooms';

// Synthetic bench only. No native models, real service, accounts, or personal files.
// node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/agents-team-redesign.ts --no-write --shots /private/tmp/agents-220-shots
// For baseline captures, use --before with a build of the base commit.
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_DATA_DIR !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Use the guarded chat bench launcher.');
const { Bench } = await import('../chat-bench/server');
const { demoSnapshot } = await import('../../server/demo');
const bench = new Bench(home), before = process.argv.includes('--before');
const dist = resolve(process.env.CHAT_BENCH_DIST!);
const shotArg = process.argv.indexOf('--shots'), shots = shotArg < 0 ? null : resolve(process.argv[shotArg + 1]);
if (shots) mkdirSync(shots, { recursive: true });
await bench.start(dist);
const chats = ['Coach', 'Tutor', 'Board manager', 'Builder', 'Tester', 'Researcher', 'Unassigned review', 'Release notes', 'Duplicate review', 'Duplicate review'].map((title, i) => bench.chat(`crew-${i}`, title, i === 4 ? 200 : 8));
await bench.listen(dist);
// Existing native read and fake engine stay active. Only the roster and work evidence are synthetic.
await bench.service.snapshot();
const snapshot = demoSnapshot(), observed = new Date().toISOString();
const dayStart = new Date(); dayStart.setHours(0, 0, 0, 0);
const start = dayStart.getTime(), end = Date.now(), stamp = (fraction: number) => new Date(start + (end - start) * fraction).toISOString();
const base = snapshot.sessions[0];
snapshot.demo = false; snapshot.threads = []; snapshot.tickets = []; snapshot.inputRequests = []; snapshot.warnings = []; snapshot.stale = false;
snapshot.project = { title: 'Synthetic board', url: null, repository: 'sample/board' };
snapshot.sessions = chats.map((chat, i): AgentSession => ({ ...base, id: chat.id, nativeId: chat.nativeId, provider: 'claude', source: 'claude', title: chat.title, nativeName: chat.title, nativeTitle: chat.title,
  state: 'unknown', observation: 'history', directory: chat.directory, branch: null, threadIds: [], nativeSignal: null, observedAt: observed, lastActivityAt: i === 5 ? stamp(.72) : observed,
  capabilities: { send: false, attach: false, resume: true, switchProvider: false },
  ...(i === 3 || i === 5 ? { spawnedBy: { parentSessionId: chats[2].id, parentNativeId: chats[2].nativeId, childRef: chat.nativeId, address: 'conversation', relation: 'spawn', source: 'Claude Agent tool_use and child sidecar' } } : {}),
  ...(i === 4 ? { spawnedBy: { parentSessionId: chats[3].id, parentNativeId: chats[3].nativeId, childRef: chat.nativeId, address: 'conversation', relation: 'spawn', source: 'Claude Agent tool_use and child sidecar' } } : {}),
}));
(bench.service.mainAgents as any).roles = () => [];
for (const [i, chat] of chats.slice(0, 3).entries()) {
  const added = bench.service.mainAgents.add({ requestId: randomUUID(), sessionId: chat.id, label: chat.title }, snapshot.sessions[i]);
  if (!before) bench.service.mainAgents.appearance(added.entries.at(-1)!.id, { requestId: randomUUID(), expectedVersion: added.version, label: chat.title, colour: (['rose', 'blue', 'oat'] as const)[i], accessory: (['whistle', 'book', 'headset'] as const)[i] });
}
const ticket = { id: 'github:sample:1', title: 'Launch review', number: 1, repository: 'sample/board', url: 'https://github.com/sample/board/issues/1', aliases: [] };
const assignments = [3,4,5,6].map((i): WorkAssignment => ({ id: randomUUID(), sessionId: chats[i].id, ticketId: ticket.id, ticket, role: 'implementer', revision: 1, lifecycle: i === 5 ? 'ended' : 'active', source: { kind: 'native-tool', actorSessionId: chats[i].id, ref: 'synthetic' }, createdAt: stamp(.2 + (i-3)*.1), updatedAt: stamp(.8), endedAt: i === 5 ? stamp(.8) : null, endReason: i === 5 ? 'completed' : null, nextAssignmentId: null, declaration: null, result: i === 5 ? { summary: 'Review complete', prs: ['https://github.com/sample/board/pull/2'], delivered: false } : null }));
for (const a of assignments) bench.store.db.prepare('INSERT INTO work_assignments VALUES(?,?,?,?,?)').run(a.id,a.sessionId,a.ticketId,a.lifecycle,JSON.stringify(a));
const observation = (id: string) => ({ sessionId: id, state: 'working' as const, since: stamp(.85), evidence: { source: 'Board-owned native turn', ref: 'synthetic', observedAt: new Date().toISOString() }, expiresAt: new Date(Date.now()+30000).toISOString(), reason: null });
const work = (): WorkSnapshot => ({ observedAt: new Date().toISOString(), observationMaxAgeMs: 30000, tickets: [], sessions: snapshot.sessions.map(s => ({ sessionId: s.id, name: s.title, provider: s.provider, parent: null, root: { sessionId: s.id, name: s.title, provider: s.provider }, navigation: { sessionId: s.id, kind: 'native-conversation', parentSessionId: null, capabilitiesUrl: null, openUrl: null, target: 'desktop' }, tickets: [], artifacts: [], runtimeObservation: [2,3,6].some(i => chats[i].id === s.id) ? observation(s.id) : null })), counts: { agentsByStatus: {working:3,'needs-owner':0,'waiting-agent':0,blocked:0,idle:0,unknown:0}, activeAssignments:3,ticketsWithAgents:1,openRequests:1,ticketsWithOpenRequests:1,coordinatedAgents:3 }, warnings: [], index: {entities:[],relations:[],unresolved:[]} });
bench.service.workspaceView.get = async () => snapshot;
bench.service.workSnapshot = async () => work();
const card = bench.service.attention.ask({ sessionId: chats[4].id, parent: chats[4].nativeId, toolUseId: 'synthetic-card', attribution: 'confirmed-transcript' }, { requestId: randomUUID(), document: { schema: 'board.question/1', format: 'choose', purpose: 'decision', title: 'Launch review', ask: 'Keep the shorter label?', comesFrom: 'Review the launch screen.', standsNow: 'The button is ready to check.', options: [{id:'keep',label:'Keep it'},{id:'revise',label:'Revise it'}], accepts:{text:true} } });
snapshot.inputRequests = [{ ...card, askedAt: stamp(.6) }];
// Completed turns feed the real replay projection. No native engine is invoked by these inserts.
for (const [index, i] of [2,3,4,5].entries()) {
  const turn = { id: randomUUID(), requestId: randomUUID(), sessionId: chats[i].id, nativeId: chats[i].nativeId, provider: 'claude', status: 'completed', text: 'Synthetic review', reply: 'Review recorded.', activity: [], startedAt: stamp(.2+index*.1), finishedAt: stamp(.4+index*.1), error: null };
  bench.store.db.prepare('INSERT INTO native_chat_turns(id,request_id,session_id,input_hash,payload,owner_pid) VALUES(?,?,?,?,?,NULL)').run(turn.id, turn.requestId, turn.sessionId, 'synthetic', JSON.stringify(turn));
}
const wakes: string[] = [];
const transport: RoomTransport = { wake: async id => { wakes.push(id); return 'queued'; }, status: () => 'queued', withdraw: () => {}, turn: () => null };
(bench.service.rooms as any).transport = transport;
bench.service.rooms.useForks({ fork: async id => ({ sessionId: `copy-${id}` }) });
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
const errors: string[] = [], report: { screen: string; width: number; theme: string }[] = [];
const until = async (check: () => Promise<boolean>, label: string) => { const deadline=Date.now()+12000; while(!await check()) { if(Date.now()>deadline) throw Error(label); await new Promise(resolve=>setTimeout(resolve,30)); } };
const raw = /\b(?:claude|codex):[^\s]+|\b[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b|\b[0-9a-f]{8}\b/i;
async function capture(page: Page, screen: string, width: number, theme: string) {
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false, `${screen}: page overflow`);
  if (!before) {
    assert.doesNotMatch(await page.locator('.main').innerText(), raw, `${screen}: visible raw identifier`);
    assert.doesNotMatch(await page.locator('.main').innerText(), /Unknown state|\bHeld\b/);
    const clipped = await page.locator('.main button:visible, .main input:visible, .main textarea:visible').evaluateAll(elements => elements.filter(element => {
      const rect = element.getBoundingClientRect();
      if (element.closest('.map-frame,.replay-frame,.map-canvas') || rect.width === 0) return false;
      return rect.left < -1 || rect.right > innerWidth + 1;
    }).map(element => element.getAttribute('aria-label') || element.textContent));
    assert.deepEqual(clipped, [], `${screen}: clipped controls`);
    const contrastScan = await page.locator('.team-home *, .team-tiles-page *, .team-rail *, .agent-bar *, .agents-map .map-bar *, .agents-map .map-filters *, .agents-map .map-node *').evaluateAll(elements => {
      const rgba = (value: string): number[] => { const numbers = value.match(/[\d.]+/g)?.map(Number) ?? [0,0,0]; return [...numbers.slice(0,3),numbers[3] ?? 1]; };
      const mix = (front: number[], back: number[]) => [0,1,2].map(i => front[i]*front[3]+back[i]*(1-front[3])).concat(1);
      const luminance = (rgb: number[]) => rgb.slice(0,3).map(v => v/255).map(v => v<=.04045 ? v/12.92 : ((v+.055)/1.055)**2.4).reduce((sum,v,i) => sum+v*[.2126,.7152,.0722][i],0);
      const candidates = elements.filter(element => element.getClientRects().length && [...element.childNodes].some(n => n.nodeType===Node.TEXT_NODE && n.textContent?.trim()) && !element.closest('[disabled]'));
      let checked = 0;
      const issues: Array<{ text: string | undefined; size: number; ratio: number; required: number }> = [];
      for (const element of candidates) {
        const style=getComputedStyle(element), size=parseFloat(style.fontSize);
        if (style.visibility==='hidden' || style.display==='none') continue;
        const ancestors:Element[]=[]; for(let parent:Element|null=element;parent;parent=parent.parentElement) ancestors.push(parent);
        let background=[255,255,255,1]; for(const ancestor of ancestors.reverse()) background=mix(rgba(getComputedStyle(ancestor).backgroundColor),background);
        const foreground=mix(rgba(style.color),background), one=luminance(foreground), two=luminance(background);
        const ratio=(Math.max(one,two)+.05)/(Math.min(one,two)+.05), required=size>=24 || size>=18.66&&parseInt(style.fontWeight)>=700 ? 3 : 4.5;
        checked += 1;
        if (ratio+.02<required || size<14) issues.push({text:element.textContent?.trim().slice(0,70),size,ratio:Math.round(ratio*100)/100,required});
      }
      return { checked, issues };
    });
    assert.ok(contrastScan.checked > 0, `${screen}: contrast scan checked zero elements`);
    assert.deepEqual(contrastScan.issues, [], `${screen}: minimum type or AA contrast`);
  }
  if (shots) await page.screenshot({ path: join(shots, `${before?'before':'after'}-${screen}-${width}-${theme}.png`), fullPage: true });
  report.push({ screen, width, theme });
}
try {
  browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM, args: ['--use-mock-keychain','--password-store=basic'] });
  for (const theme of ['light','dark'] as const) for (const width of [1440,390]) {
    bench.resetDisplay({ 'master-board.theme': theme });
    const context = await browser.newContext({ viewport:{width,height:1000}, colorScheme:theme, reducedMotion:'reduce' });
    // tsx keeps function names with a __name helper that the page does not have.
    await context.addInitScript('globalThis.__name = value => value;');
    await context.addInitScript(theme => { localStorage.setItem('master-board.locale','en'); localStorage.setItem('master-board.theme',theme); },theme);
    await context.route(/\/api\/workspace(?:\?|$)/,route=>route.fulfill({json:snapshot}));
    await context.route(/\/api\/work(?:\?|$)/,route=>route.fulfill({json:work()}));
    const page = await context.newPage(); page.on('pageerror',error=>errors.push(error.message));
    await page.goto(`${bench.base}/agents`);
    if (before) { await page.locator('.crail').waitFor(); await capture(page,'home',width,theme); await page.goto(bench.url('crew-4')); await page.locator('.agent-workspace').waitFor(); await capture(page,'conversation',width,theme); await context.close(); continue; }
    await page.locator('.team-tile').first().waitFor();
    assert.equal(await page.locator('.team-tile').count(),3);
    assert.equal(await page.locator('.sidebar__agents,.nav__more-agents').count(),0);
    assert.equal(await page.getByRole('button',{name:'New',exact:true}).count(),1);
    const managerTile = page.locator('.team-tile').filter({has:page.locator('h2',{hasText:'Board manager'})});
    await capture(page,'home',width,theme);
    assert.doesNotMatch(await managerTile.innerText(),/Unassigned review/);
    // The menu opens under its button: bring the tile to the top first, as a person scrolls to it.
    await managerTile.evaluate(element => element.scrollIntoView({ block: 'start' }));
    await managerTile.getByRole('button',{name:/Tile size and position/}).click();
    await page.getByRole('menuitem',{name:'Name and appearance',exact:true}).click();
    const appearance = page.getByRole('dialog',{name:'Name and appearance'});
    await appearance.getByLabel('Name',{exact:true}).fill('Board manager'); await appearance.getByRole('button',{name:'blue',exact:true}).click(); await appearance.getByRole('button',{name:'Save',exact:true}).click();
    await appearance.waitFor({state:'hidden'});
    const openLook = async () => { await managerTile.evaluate(element => element.scrollIntoView({ block: 'start' })); await managerTile.getByRole('button',{name:/Tile size and position/}).click(); await page.getByRole('menuitem',{name:'Name and appearance',exact:true}).click(); };
    await openLook(); await page.getByRole('combobox',{name:'Character style'}).click(); await page.getByRole('option',{name:'Drops',exact:true}).click();
    await until(async()=> (await bench.service.mainAgents.snapshot()).family==='drops','style persisted');
    await page.reload(); await page.locator('.team-tile').first().waitFor(); await openLook();
    assert.match(await page.getByRole('combobox',{name:'Character style'}).innerText(),/Drops/);
    await page.getByRole('combobox',{name:'Character style'}).click(); await page.getByRole('option',{name:'Tiles',exact:true}).click();
    await until(async()=> (await bench.service.mainAgents.snapshot()).family==='tiles','style restored');
    await page.getByRole('dialog',{name:'Name and appearance'}).getByRole('button',{name:'Cancel',exact:true}).click();
    // A tile composer send uses the actual fake native engine and then opens that agent's full chat.
    const turnStarted = bench.nextTurn();
    const coachBox = page.locator('.team-tile').filter({has:page.locator('h2',{hasText:'Coach'})}).locator('textarea');
    await coachBox.fill('Check the launch label.'); await coachBox.press('Enter');
    const turn = await turnStarted; assert.equal(turn.input.nativeId,chats[0].nativeId); turn.token('The label is clear.'); turn.finish();
    await until(async()=>/\/main-agents\//.test(page.url()),'the full chat opens after a send'); await page.locator('.agent-bar__name',{hasText:'Coach'}).waitFor();
    assert.equal(await page.locator('.chat-panel').count(),0,'the Team view opens no docked chat');
    await page.goto(bench.url('crew-4')); await page.locator('[data-watch="watch"]').waitFor();
    assert.equal(await page.locator('.team-workspace textarea:enabled').count(),0);
    if (width===390) { await page.getByRole('button',{name:'Team',exact:true}).click(); await page.getByRole('dialog',{name:'Team',exact:true}).waitFor(); await capture(page,'team-sheet',width,theme); await page.keyboard.press('Escape'); }
    await capture(page,'helper-watch',width,theme);
    await page.getByRole('button',{name:'Step in',exact:true}).click(); await page.locator('.team-workspace textarea:enabled').waitFor();
    const next = bench.nextTurn(); await page.locator('.team-workspace textarea:enabled').fill('Check the narrow screen.'); await page.locator('.team-workspace textarea:enabled').press('Enter');
    const helperTurn=await next; assert.equal(helperTurn.input.nativeId,chats[4].nativeId); helperTurn.token('The narrow screen is checked.'); helperTurn.finish();
    await page.locator('.team-interventions').getByText(/Parent not notified/).last().waitFor(); await capture(page,'helper-step-in',width,theme);
    await page.goto(`${bench.base}/agents/${encodeURIComponent(chats[4].id)}?view=map`); await page.locator('.map-node').first().waitFor();
    await capture(page,'map',width,theme);
    await page.getByRole('button',{name:'Replay',exact:true}).click(); await page.locator('.map-replay-sheet .replay-span').first().waitFor();
    assert.ok(await page.locator('.replay-span.is-turn').count()>=3); assert.ok(await page.locator('.replay-mark.is-card').count()>=1);
    const slider = page.getByRole('slider',{name:'Replay position'}); await slider.focus(); await slider.press('Home');
    await capture(page,'map-start',width,theme);
    await page.getByRole('button',{name:'Play',exact:true}).click(); await page.getByRole('button',{name:'Pause',exact:true}).click();
    await page.getByRole('button',{name:'Latest',exact:true}).click();
    await page.locator('.replay-lane').filter({has:page.locator('.replay-name',{hasText:/^Tester$/})}).locator('.replay-span.is-turn').first().click(); await page.getByRole('dialog',{name:'Watch conversation'}).waitFor(); assert.equal(await page.locator('.map-watch-sheet textarea:enabled').count(),0);
    await capture(page,'map-watch',width,theme); await page.keyboard.press('Escape'); await page.getByRole('dialog',{name:'Watch conversation'}).waitFor({state:'hidden'}); await page.keyboard.press('Escape');
    await page.goto(`${bench.base}/agents`); await page.getByRole('button',{name:/^Open elsewhere/}).click(); await page.reload();
    assert.equal(await page.getByRole('button',{name:/^Open elsewhere/}).getAttribute('aria-pressed'),'true');
    await page.getByRole('button',{name:/^Recent/}).click();
    await page.getByRole('button',{name:'More options · Other agents',exact:true}).click(); await page.getByRole('menuitem',{name:'All conversations',exact:true}).click(); await page.getByRole('dialog',{name:'All conversations'}).getByRole('button',{name:/Other conversations/}).waitFor(); await page.keyboard.press('Escape'); await page.getByRole('dialog',{name:'All conversations'}).waitFor({state:'hidden'}); await page.waitForTimeout(300);
    await page.locator('.agents-page').evaluate(element => element.scrollTo({ top: 0, behavior: 'instant' })); await page.waitForTimeout(300);
    await page.getByRole('button',{name:'New',exact:true}).click(); await page.getByRole('menuitem',{name:'Group',exact:true}).waitFor();
    for(const name of ['Conversation','Group','Always-on agent']) assert.equal(await page.getByRole('menuitem',{name,exact:true}).count(),1);
    await capture(page,'new-menu',width,theme);
    if (!await page.getByRole('menuitem',{name:'Group',exact:true}).count()) await page.getByRole('button',{name:'New',exact:true}).click();
    await page.getByRole('menuitem',{name:'Group',exact:true}).click();
    const group = page.getByRole('dialog',{name:'New group',exact:true}); await group.getByLabel('Title',{exact:true}).fill('Launch group'); await group.getByLabel('First message',{exact:true}).fill('Review the launch screen together.');
    // The checkbox is visually hidden inside its row: pick a member by its row, as a person does.
    for (const at of [0, 1]) { await group.locator('.group-pick').nth(at).click(); assert.equal(await group.getByRole('checkbox').nth(at).isChecked(), true); }
    // #425: each chosen member's name is readable: never cut (at 390 px it was one letter), the join switch beside or under it.
    for (const at of [0, 1]) { const cut = await group.locator('.group-pick__name').nth(at).evaluate(el => ({ shown: el.clientWidth, needs: el.scrollWidth })); assert.ok(cut.shown >= cut.needs - 1, `member ${at} name is not cut at ${width}: ${JSON.stringify(cut)}`); } await capture(page,'new-group',width,theme); await group.getByRole('button',{name:'Create group',exact:true}).click();
    await group.waitFor({state:'hidden'}); await until(async()=>bench.service.rooms.list().some(room=>room.title==='Launch group'),'group persisted');
    const room = bench.service.rooms.list().find(room=>room.title==='Launch group')!; assert.equal(bench.service.rooms.detail(room.id).messages[0].text,'Review the launch screen together.');
    await context.close();
  }
  if (!before) {
    const context=await browser.newContext({viewport:{width:390,height:900}}); await context.addCookies([{name:'mb_observer',value:'1',url:bench.base}]); await context.addInitScript('globalThis.__name = value => value;');
    await context.route(/\/api\/workspace(?:\?|$)/,r=>r.fulfill({json:snapshot}));
    const page=await context.newPage(); await page.goto(`${bench.url('crew-4')}?observer=1`); await page.locator('[data-watch="watch"]').waitFor();
    assert.equal(await page.getByRole('button',{name:'Step in',exact:true}).isDisabled(),true); assert.equal(await page.locator('.team-workspace textarea:enabled').count(),0);
    await context.close();
  }
  assert.deepEqual(errors,[]);
  if(shots) writeFileSync(join(shots,'checks.json'),JSON.stringify({screens:report,errors,benchOnly:true,browserChecks:'passed'},null,2));
  console.log(`PASS: ${report.length} synthetic scenes; team, send, watch, replay, group and observer checks.`);
} finally { await browser?.close(); await bench.stop(); }
