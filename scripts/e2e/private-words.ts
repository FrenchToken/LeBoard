import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { chromium, type Page } from 'playwright-core';
import { PrivateWordsFile } from '../../server/private-words';
import { observerFilter } from '../../server/observer-filter';
import { demoLearning } from '../../server/personal';
import { seedDemoWorkBrief } from '../../server/work-brief-demo';

const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || !process.env.MASTER_BOARD_NO_JOBS) throw Error('Use the guarded chat-bench launcher.');
const repo = resolve(import.meta.dirname, '../..');
const before = process.argv.includes('--before');
const shots = join(repo, '.local/e2e/privacy-151', before ? 'before' : 'after');
mkdirSync(shots, { recursive: true });
const { Bench } = await import('../chat-bench/server');
const bench = new Bench();
const rules = new PrivateWordsFile(home);
rules.write({ words: ["Zorbax"], phrases: ["zephrax quoklax"], allow: [] });
await bench.start(process.env.CHAT_BENCH_DIST!);
bench.directory = join(home, 'projects/mono-atlas');
mkdirSync(bench.directory, { recursive: true });
const chat = bench.chat('private', "Zorbax planning", 4);
const bodyChat = bench.chat('body', 'Synthetic ledger', 4);
appendFileSync(bodyChat.path, JSON.stringify({ type: 'assistant', uuid: randomUUID(), sessionId: bodyChat.nativeId, timestamp: new Date().toISOString(), cwd: bench.directory, message: { role: 'assistant', content: [{ type: 'text', text: "Zorbax body text" }] } }) + '\n');
bench.chat('changes', 'Silverlake planning', 4);
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Paris' }).format(new Date());
const coach = join(home, 'projects/learning/coach');
mkdirSync(coach, { recursive: true });
writeFileSync(join(coach, 'today.json'), JSON.stringify({ v: 1, updatedAt: new Date().toISOString(), items: [{ id: 'plan', title: "Zorbax planning", detail: 'Synthetic note', date: today, state: 'open', link: null }] }));
const dist = before ? '.local/privacy-before-dist' : process.env.CHAT_BENCH_DIST!;
await bench.listen(join(repo, dist));
bench.store.createTask("Zorbax planning");
bench.store.createTask('OpenAI provider retries');
const ticket = bench.store.tasks().find(task => task.title === "Zorbax planning")!;
const calendar = bench.service.calendar.store;
calendar.createInTransaction({ requestId: randomUUID(), item: { title: "Zorbax planning", start: today, end: null, allDay: true, due: null, type: 'pro', link: "https://example.invalid/Zorbax" }, reminders: [] } as never, 'planned', calendar.provenance('Synthetic'), 'agent', 'coach');
seedDemoWorkBrief(bench.service.workBrief);
const edition = bench.service.workBrief.get(today)!;
edition.sessions[0].title = "Zorbax planning";
edition.topics[0].title = { en: "Zorbax planning", fr: "Zorbax planning" };
edition.topics[1].title = { en: 'OpenAI provider retries', fr: 'OpenAI provider retries' };
bench.service.workBrief.save(edition);
const learning = demoLearning();
learning.evidence[0].title = "Zorbax learning evidence";
learning.actions[0].detail = "Zorbax learning details";
learning.coach.journal = "Zorbax journal";
const browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM });
let checks = 0;
async function leaks(page: Page, name = "Zorbax") {
  return page.evaluate(word => {
    const values = [document.title, document.body.textContent ?? ''];
    for (const node of document.body.querySelectorAll('*')) for (const attribute of node.attributes) values.push(attribute.value);
    for (const field of document.querySelectorAll('input,textarea,select')) values.push((field as HTMLInputElement).value);
    return values.some(value => value.toLowerCase().includes(word.toLowerCase()));
  }, name);
}
async function setup(mode: 'default' | 'observer' | 'revealed', width = 1440, theme = 'light') {
  const context = await browser.newContext({ viewport: { width, height: 960 }, colorScheme: theme as 'light' | 'dark', locale: 'en-US' });
  await context.addInitScript(({ mode, theme }) => {
    localStorage.setItem('master-board.theme', theme);
    localStorage.setItem('master-board.locale', 'en');
    localStorage.setItem('mb.showPrivate', mode === 'default' ? '0' : '1'); // #478: 'default' is his stored Hide
  }, { mode, theme });
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    return url.hostname === '127.0.0.1' && url.port !== '47831' ? route.continue() : route.abort();
  });
  const page = await context.newPage();
  page.on('pageerror', error => { throw error; });
  // #441: an observer's server filters every answer (and sends no private-words list); these mocks add their words after
  // the server, so for an observer they pass through the same filter.
  const sent = <T>(value: T): T => mode === 'observer' ? observerFilter(value) as T : value;
  await page.route('**/api/calendar?*', async route => {
    const snapshot = await (await route.fetch()).json();
    snapshot.settings.calendars.push({ id: 'synthetic-calendar', source: 'eventkit', title: "Zorbax calendar", account: null, color: '#4285f4', enabled: true, agentAccess: 'busy' });
    await route.fulfill({ json: sent(snapshot) });
  });
  await page.route('**/api/learning', route => route.fulfill({ json: sent(learning) }));
  await page.route('**/api/knowledge/changes?*', route => route.fulfill({ json: sent({ events: [{ eventId: 1, entity: { kind: 'topic', id: 'synthetic' }, op: 'update', actor: { role: 'tutor', agentName: "Zorbax tutor" }, at: new Date().toISOString(), reason: "Zorbax evidence", target: null }], nextBefore: null, hasMore: false }) }));
  await page.route('**/api/workflow-graph*', async route => {
    const graph = await (await route.fetch()).json();
    assert.ok(graph.workflows.length, 'synthetic graph reaches the UI');
    graph.workflows[0].purpose = "Zorbax planning";
    graph.workflows[0].title = "Zorbax workflow";
    graph.coverage.push("Zorbax coverage");
    await route.fulfill({ json: sent(graph) });
  });
  return { context, page };
}
async function go(page: Page, path: string, mode = 'observer') {
  await page.goto(`${bench.base}${path}${mode === 'observer' ? (path.includes('?') ? '&' : '?') + 'observer=1' : ''}`);
  await page.locator('.sidebar').waitFor({ timeout: 20_000 });
  await page.waitForTimeout(500);
}
const routes = ['/', '/calendrier', '/agents', `/agents/${encodeURIComponent(chat.id)}`, `/agents/${encodeURIComponent(bodyChat.id)}`, '/tickets?scope=local', `/tickets/${encodeURIComponent(ticket.id)}?scope=local`, '/reprise', '/workflows', '/apprendre/progres'];
try {
  for (const mode of before ? [] as const : ['default', 'observer'] as const) {
    const { context, page } = await setup(mode);
    for (const path of routes) {
      await go(page, path, mode);
      if (!before) { assert.equal(await leaks(page), false, `${mode} ${path}: no local name in text, attributes or form values`); checks++; }
    }
    if (!before) {
      await go(page, '/notes', mode);
      await page.keyboard.press('Meta+k');
      const search = page.locator('.palette input');
      await search.fill('planning');
      await page.waitForTimeout(200);
      assert.equal(await leaks(page), false, `${mode}: command palette`); checks++;
      await page.keyboard.press('Escape');
    }
    await context.close();
  }
  for (const theme of ['light', 'dark']) for (const width of [1440, 390]) {
    const { context, page } = await setup('observer', width, theme);
    for (const path of ['/', '/calendrier', '/agents', '/tickets?scope=local', '/reprise', '/workflows', '/apprendre/progres']) {
      await go(page, path);
      if (!before) { assert.equal(await leaks(page), false, `screenshot ${path}`); checks++; if (path === '/reprise' || path.startsWith('/tickets')) { assert.ok((await page.locator('body').textContent())?.includes('OpenAI provider retries')); checks++; } }
      await page.screenshot({ path: join(shots, `${path.replace(/[^a-z0-9]/gi, '_') || 'today'}-${theme}-${width}.png`), fullPage: true });
    }
    await context.close();
  }
  if (!before) {
    const { context, page } = await setup('revealed');
    for (const path of ['/', '/calendrier', '/agents', '/tickets?scope=local', '/reprise', '/workflows', '/apprendre/progres']) {
      await go(page, path, 'revealed');
      assert.equal(await leaks(page), true, `${path}: positive control reaches each screen`); checks++;
    }
    await context.close();
    const dynamic = await setup('default');
    await go(dynamic.page, '/agents', 'default');
    assert.equal(await leaks(dynamic.page, 'Silverlake'), true);
    rules.write({ words: ["Zorbax", 'Silverlake'], phrases: ["zephrax quoklax"], allow: [] });
    await dynamic.page.waitForFunction(() => !document.body.textContent?.includes('Silverlake'));
    assert.equal(await leaks(dynamic.page, 'Silverlake'), false); checks++;
    await dynamic.context.close();
    const editor = await setup('default');
    await go(editor.page, '/notes', 'default');
    await editor.page.getByRole('button', { name: 'Privacy settings', exact: true }).click();
    await editor.page.getByLabel('Test a text', { exact: true }).fill("Zorbax");
    await editor.page.getByText('This text will be masked.', { exact: true }).waitFor(); checks++;
    await editor.page.getByLabel('Words (one per line)', { exact: true }).fill("Zorbax\nSilverlake");
    await editor.page.getByRole('button', { name: 'Save private words', exact: true }).click();
    await editor.page.getByText('Saved on this Mac.', { exact: true }).waitFor();
    assert.deepEqual(rules.read().rules.words, ["Zorbax", 'Silverlake']); checks++;
    await editor.context.close();
    for (const theme of ['light', 'dark']) for (const width of [1440, 390]) {
      const shot = await setup('default', width, theme);
      await go(shot.page, '/notes', 'default');
      await shot.page.getByRole('button', { name: 'Privacy settings', exact: true }).click();
      await shot.page.getByLabel('Words (one per line)', { exact: true }).waitFor();
      await shot.page.waitForFunction(() => !document.querySelector<HTMLTextAreaElement>('dialog textarea')?.disabled);
      await shot.page.waitForTimeout(350);
      await shot.page.screenshot({ path: join(shots, `settings-${theme}-${width}.png`), fullPage: true });
      await shot.context.close();
    }
    const observer = await setup('observer');
    await go(observer.page, '/agents');
    assert.equal(await observer.page.getByRole('button', { name: 'Privacy settings', exact: true }).count(), 0); checks++;
    await observer.context.close();
    console.error(`privacy words: ${checks} checks passed`);
  }
} finally { await browser.close(); await bench.stop(); }
