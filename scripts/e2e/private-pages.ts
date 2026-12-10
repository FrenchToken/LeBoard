import { PrivateWordsFile } from '../../server/private-words';
// #441: an observer's server filters every answer, so the mocks below do the same for an observer.
import { observerFilter } from '../../server/observer-filter';
import { randomUUID } from 'node:crypto';
import { appendFileSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, type Page } from 'playwright-core';

/*
 * The mechanical check (Sol, 45ab5de): every page of the Board, with a private word in every agent, session,
 * lead, native, main agent, author, coordinator and folder name, must show no such word in its text or any
 * attribute, by default and in observer mode. Pages come from the sidebar itself (with "More" open), plus the Agents
 * drawer, a ticket with work rows, a main agent and the Coach. Synthetic data only, on a throwaway Board.
 * Run: node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/private-pages.ts --no-write
 */

const HOME = process.env.CHAT_BENCH_HOME;
if (!HOME || process.env.HOME !== HOME || !process.env.MASTER_BOARD_NO_JOBS) {
  console.error('Start it under scripts/chat-bench/run.ts: it needs its temporary HOME.');
  process.exit(2);
}
new PrivateWordsFile(HOME).write({ words: ["Zorbax", 'Silverlake'], phrases: ['private file'], allow: [] });
const repo = resolve(import.meta.dirname, '../..');
const shots = join(repo, '.local/e2e/private-pages');
mkdirSync(shots, { recursive: true });
const PRIVATE = /Zorbax|Silverlake|\bprivate file\b|zephyr/i;

const { Bench } = await import('../chat-bench/server');
const bench = new Bench();
bench.rolesOn = true;
await bench.start(process.env.CHAT_BENCH_DIST!);
const at = (folder: string) => { bench.directory = join(HOME, folder); mkdirSync(bench.directory, { recursive: true }); };
// Names come from the native titles, never from the messages: what a conversation says is its content, read in its
// own reader on purpose. Its first message stays neutral; its native names (custom and AI title) name the private context.
const nativeNames = (chat: { path: string; nativeId: string }, name: string, title: string) =>
  appendFileSync(chat.path, `${JSON.stringify({ type: 'custom-title', customTitle: name, sessionId: chat.nativeId })}\n${JSON.stringify({ type: 'ai-title', aiTitle: title, sessionId: chat.nativeId })}\n`);
// A session named after the private context, in a folder named after it.
at('projects/silverlake-prep');
const named = bench.chat('named', 'Synthetic chat A', 6);
nativeNames(named, "Zorbax zephyr chat", 'Silverlake harbour follow-up');
// A session renamed on the Board whose native names name the private context.
at('projects/mono-atlas');
const renamed = bench.chat('renamed', 'Synthetic chat B', 6);
nativeNames(renamed, "Zorbax sample review notes", "zephyr call notes");
// A neutral session pinned as a main agent under a private label.
const pinned = bench.chat('pinned', 'Synthetic neutral conversation', 6);
// #425: a neutral conversation, so its page shows (a private one is hidden whole by its guard) and its menu can open
// the thread dialogs, whose contents (other threads, sessions, titles) are then checked for private words.
at('projects/sample-neutral');
const neutral = bench.chat('neutral', 'Synthetic neutral chat', 6);
at('Regie/learning/coach');
const coach = bench.chat('coach', 'Coach', 8);
await bench.listen(join(repo, process.env.CHAT_BENCH_DIST!));
const reference = await bench.service.native.reference(renamed.id);
if (!reference) throw Error('Synthetic session missing');
bench.service.attention.updatePreferences(reference.session, { titleOverride: 'Synthetic ledger' });
const registered = await bench.service.addMainAgent({ requestId: randomUUID(), sessionId: pinned.id, label: "Silverlake zephyr agent" });
const pinnedEntry = registered.entries.find(entry => entry.sessionId === pinned.id)!.id;
void coach;
// A neutral card asked by the private session: its asker name is a name too.
bench.service.attention.ask({ sessionId: named.id, parent: named.nativeId, toolUseId: 'toolu_pages', attribution: 'confirmed-transcript' as const }, { requestId: randomUUID(), document: {
  schema: 'board.question/1', format: 'choose', purpose: 'decision', accepts: { text: true }, title: 'Is the synthetic printer on?', ask: 'Is the synthetic printer on? Pick one.',
  options: [{ id: 'a', label: 'On' }, { id: 'b', label: 'Off' }, { id: 'c', label: 'Unknown' }] } } as never);
// A local ticket with work rows whose every name field names the private context.
const ticket = bench.store.createTask('Synthetic ledger task');
// A Board thread, so the "add a session to this thread" picker opens.
const thread = bench.store.createThread('Synthetic thread', [], []).thread;
// #425: a thread whose title and note name the private context. The thread list, the sidebar, the palette and the
// « Link to a thread » dialog list it; none may show its title. An observer's reads must not carry it either.
const privateThread = bench.store.createThread("Zorbax zephyr thread", [], []).thread;
bench.store.addEvent(privateThread.id, 'note', 'Silverlake call notes');
// An app pin whose native title names the private context (Sol, 5be8076): the Import pins preview.
const pinId = randomUUID();
const pins = { observedAt: new Date().toISOString(), sources: [{ provider: 'codex', available: true, count: 1, reason: null }, { provider: 'claude', available: false, count: 0, reason: null }],
  pins: [{ id: `codex:${pinId}`, provider: 'codex', nativeId: pinId, desktopId: null, title: 'Silverlake sample review notes', directory: join(HOME, 'projects/silverlake-prep') }] };
const now = new Date().toISOString();
const ref = (name: string) => ({ sessionId: named.id, name, provider: 'claude' });
const agent = {
  assignmentId: randomUUID(), sessionId: named.id, name: "Zorbax zephyr", provider: 'claude', role: 'implementer', status: 'waiting-agent',
  since: now, reason: null, waitingOn: { sessionId: pinned.id, name: 'Silverlake reviewer', provider: 'claude', role: 'reviewer' }, signals: [], retiredDeclaration: null, openRequestIds: [],
  lastObservationAt: now, lastPresenceAt: null, runtimeObservation: null,
  navigation: { sessionId: named.id, kind: 'unavailable', parentSessionId: null, capabilitiesUrl: null, openUrl: null, target: 'desktop' },
  assignment: { id: randomUUID(), sessionId: named.id }, coordinator: { sessionId: pinned.id, name: "zephyr coordinator" }, movedTo: null,
  parent: ref('private file parent agent'), root: ref('Silverlake root agent'),
};
const work = {
  observedAt: now, observationMaxAgeMs: 60_000, warnings: [], index: { entities: [], relations: [], unresolved: [] },
  sessions: [{ sessionId: named.id, name: "Zorbax zephyr", provider: 'claude', parent: ref('private file parent agent'), root: ref('Silverlake root agent'),
    navigation: agent.navigation, tickets: [], artifacts: [] }],
  counts: { agentsByStatus: { working: 0, 'needs-owner': 0, 'waiting-agent': 1, blocked: 0, idle: 0, unknown: 0 },
    activeAssignments: 1, ticketsWithAgents: 1, openRequests: 1, ticketsWithOpenRequests: 1, coordinatedAgents: 1 },
  tickets: [{ ticket: { ...ticket, aliases: [], projects: [] }, agents: [agent], endedAgents: [{ ...agent, assignmentId: randomUUID(), name: "Zorbax former agent" }],
    requests: [{ stakes: 'participation', answerState: null, id: randomUUID(), ticketId: ticket.id, assignmentId: null, sessionId: named.id, authorName: 'private file agent',
      title: 'Which synthetic slot?', text: 'Which synthetic slot?', status: 'open', askedAt: now, answeredAt: null, navigation: agent.navigation }],
    related: [], artifacts: [], courses: [] }],
};

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = '') => {
  console.error(`${ok ? 'pass' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
  if (!ok) failures.push(name);
};

/** Every private word in the whole document: text, every attribute, input values, the tab title. */
async function leaks(page: Page): Promise<string[]> {
  const values = await page.evaluate(() => {
    const out = [document.title, document.body.textContent ?? ''];
    for (const node of document.body.querySelectorAll('*')) for (const attribute of node.attributes) out.push(`<${node.tagName.toLowerCase()} ${attribute.name}>${attribute.value}`);
    for (const field of document.querySelectorAll('input, textarea, select')) out.push((field as HTMLInputElement).value);
    return out;
  });
  return values.filter(value => PRIVATE.test(value)).map(value => { const index = value.search(PRIVATE); return value.slice(Math.max(0, index - 70), index + 40); });
}

const browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM });
/** #478: with nothing stored his view shows private items; 'default' runs start from his stored Hide, once per tab. */
const hideOnce = () => { if (window !== window.top) return; try { if (!sessionStorage.getItem('mb-hide-seeded')) { localStorage.setItem('mb.showPrivate', '0'); sessionStorage.setItem('mb-hide-seeded', '1'); } } catch { /* none */ } };
try {
  for (const mode of ['default', 'observer'] as const) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    if (mode === 'default') await context.addInitScript(hideOnce);
    // The observer's browser has "Show private" stored: it must never be read there.
    if (mode === 'observer') await context.addInitScript(() => { if (window !== window.top) return; try { localStorage.setItem('mb.showPrivate', '1'); } catch { /* none */ } });
    const page = await context.newPage();
    await page.route(/\/api\/work(?:\?|$)/, route => route.fulfill({ json: mode === 'observer' ? observerFilter(work) : work }));
    const suffix = mode === 'observer' ? '?observer=1' : '';
    await page.goto(`${bench.base}/${suffix}`);
    await page.locator('.sidebar').waitFor({ timeout: 15_000 });
    // Every page the sidebar offers, "More" included.
    const more = page.locator('button[aria-controls="nav-more"]');
    if (await more.count() && await more.getAttribute('aria-expanded') !== 'true') await more.click();
    const fromSidebar = await page.$$eval('.sidebar a[href^="/"]', links => links.map(link => link.getAttribute('href')!.split('?')[0]));
    const extra = ['/agents', `/agents/${encodeURIComponent(named.id)}`, `/agents/${encodeURIComponent(renamed.id)}`, '/tickets', `/tickets/${encodeURIComponent(ticket.id)}`,
      `/main-agents/${encodeURIComponent(pinnedEntry)}`, '/roles/coach', '/inbox', '/echanges', '/fils', '/usage', '/notes', '/workflows', '/calendrier', '/matin', '/reprise'];
    const routes = [...new Set([...fromSidebar, ...extra])];
    check(`${mode}: the sweep covers the sidebar's pages`, fromSidebar.length >= 8, `${fromSidebar.length} sidebar links, ${routes.length} pages`);
    for (const route of routes) {
      await page.goto(`${bench.base}${route}${suffix}`);
      await page.locator('.sidebar').waitFor({ timeout: 15_000 });
      await page.waitForTimeout(1800);
      const found = await leaks(page);
      check(`${mode} ${route}: no private word in text or attributes`, found.length === 0, found.slice(0, 3).join(' | '));
      if (found.length) await page.screenshot({ path: join(shots, `${mode}-${route.replace(/[^a-z0-9]+/gi, '_')}.png`) });
    }
    await context.close();
  }

  // Dialogs, pickers and menus (Sol, 5be8076): each opened by hand, by default and for an observer, then checked whole.
  for (const mode of ['default', 'observer'] as const) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    if (mode === 'default') await context.addInitScript(hideOnce);
    if (mode === 'observer') await context.addInitScript(() => { if (window !== window.top) return; try { localStorage.setItem('mb.showPrivate', '1'); } catch { /* none */ } });
    const page = await context.newPage();
    await page.route(/\/api\/work(?:\?|$)/, route => route.fulfill({ json: mode === 'observer' ? observerFilter(work) : work }));
    await page.route('**/api/native/pins', route => route.fulfill({ json: mode === 'observer' ? observerFilter(pins) : pins }));
    const suffix = mode === 'observer' ? '?observer=1' : '';
    const dialog = async (name: string, path: string, open: (page: Page) => Promise<unknown>, ready: string) => {
      await page.goto(`${bench.base}${path}${suffix}`);
      await page.locator('.sidebar').waitFor({ timeout: 15_000 });
      await page.waitForTimeout(1200);
      const opened = await open(page).then(() => page.locator(ready).first().waitFor({ timeout: 8000 })).then(() => true, () => false);
      await page.waitForTimeout(500);
      const found = await leaks(page);
      check(`${mode} dialog ${name}: opens and shows no private word`, opened && found.length === 0, opened ? found.slice(0, 2).join(' | ') : 'did not open');
      await page.keyboard.press('Escape');
    };
    // #425: « Import pins from apps » is in the « + New » menu of Agents (was the rail's « … », gone with #230).
    const newMenu = async (p: Page, item: RegExp) => { await p.locator('.agents-header').getByRole('button', { name: /New/ }).click(); await p.getByRole('menuitem', { name: item }).click(); };
    if (mode === 'default') await dialog('Import pins', '/agents', p => newMenu(p, /^Import pins from apps/), '.npins__title');
    else {
      // Read-only: « + New » (and so « Import pins from apps ») is disabled for an observer.
      await page.goto(`${bench.base}/agents${suffix}`); await page.locator('.sidebar').waitFor({ timeout: 15_000 }); await page.waitForTimeout(1200);
      check('observer: « + New » (Import pins) is disabled', await page.locator('.agents-header').getByRole('button', { name: /New/ }).isDisabled());
    }
    // The conversation's menu (« Conversation actions » in its bar since #230): Details, then « Link to a thread » and
    // « New thread with this session », back in this menu with #425.
    // The menu closes when the reader scrolls while history loads (Floating closes on scroll): open it until it stays.
    const pick = async (p: Page, item: RegExp) => {
      for (let attempt = 0; attempt < 5; attempt++) {
        await p.getByRole('button', { name: 'Conversation actions' }).click();
        if (await p.locator('[role="menu"] [role="menuitem"]').first().waitFor({ timeout: 2000 }).then(() => true, () => false)) {
          await p.waitForTimeout(300);
          if (await p.getByRole('menuitem').filter({ hasText: item }).first().click({ timeout: 2000 }).then(() => true, () => false)) return;
        }
        await p.waitForTimeout(800);
      }
    };
    await dialog('conversation menu', `/agents/${encodeURIComponent(neutral.id)}`, p => p.getByRole('button', { name: 'Conversation actions' }).click(), '[role="menu"]');
    await dialog('conversation details', `/agents/${encodeURIComponent(neutral.id)}`, p => pick(p, /^Details/), '.team-conversation-details');
    if (mode === 'default') {
      // Both dialogs list the private thread (Link) or the private sessions (New thread): each is checked whole.
      await dialog('link a session to a thread', `/agents/${encodeURIComponent(neutral.id)}`, p => pick(p, /^Link to a thread/), 'dialog[open] .line__title');
      check('dialog link a session to a thread: the private thread is listed, masked', await page.goto(`${bench.base}/agents/${encodeURIComponent(neutral.id)}`)
        .then(() => page.locator('.sidebar').waitFor({ timeout: 15_000 })).then(() => page.waitForTimeout(1200)).then(() => pick(page, /^Link to a thread/))
        .then(() => page.locator('dialog[open] .line__title', { hasText: /^Private$/ }).waitFor({ timeout: 8000 })).then(() => true, () => false));
      await page.keyboard.press('Escape');
      await dialog('new thread with this session', `/agents/${encodeURIComponent(neutral.id)}`, p => pick(p, /^New thread with this session/), 'dialog[open] input');
    } else {
      // Read-only: both entries are in the menu, disabled, so an observer opens neither dialog. What the dialogs would
      // list reaches an observer only through these reads: the server masks the private titles in them.
      await page.goto(`${bench.base}/agents/${encodeURIComponent(neutral.id)}${suffix}`); await page.locator('.sidebar').waitFor({ timeout: 15_000 }); await page.waitForTimeout(1200);
      await page.getByRole('button', { name: 'Conversation actions' }).click();
      const item = (name: RegExp) => page.getByRole('menuitem').filter({ hasText: name }).first();
      check('observer: « Link to a thread » and « New thread with this session » are disabled', await item(/^Link to a thread/).isDisabled() && await item(/^New thread with this session/).isDisabled());
      await page.keyboard.press('Escape');
      const reads = await page.evaluate(async id => {
        const workspace = await (await fetch('/api/workspace?observer=1')).json() as { threads: unknown };
        return [JSON.stringify(workspace.threads), await (await fetch(`/api/threads/${encodeURIComponent(id)}?observer=1`)).text()];
      }, privateThread.id);
      check('observer reads: no private thread title or note in /api/workspace threads and /api/threads/:id', reads.every(text => !PRIVATE.test(text)), reads.filter(text => PRIVATE.test(text)).map(text => text.slice(0, 80)).join(' | '));
    }
    await dialog('add a session to a thread', `/fils/${encodeURIComponent(thread.id)}`, p => p.locator('#hub-sessions').locator('xpath=..').locator('button.block__more').click(), 'dialog[open]');
    // « Add a main agent » is « + New ▸ Always-on agent » since #230; read-only, « + New » is disabled (checked above).
    if (mode === 'default') await dialog('add a main agent', '/agents', p => newMenu(p, /^Always-on agent/), 'dialog.mainagents-add[open]');
    // A main agent's actions: its tile's « … » on Agents since #230 (was the row's .mainagents__more); disabled for an observer.
    if (mode === 'default') await dialog('main agent actions', '/agents', p => p.getByRole('button', { name: /^Tile size and position · / }).first().click(), '[role="menu"]');
    else {
      await page.goto(`${bench.base}/agents${suffix}`); await page.locator('.sidebar').waitFor({ timeout: 15_000 }); await page.waitForTimeout(1200);
      const tiles = page.getByRole('button', { name: /^Tile size and position · / });
      check('observer: main agent actions are disabled', await tiles.count() > 0 && await tiles.first().isDisabled());
    }
    await dialog('command palette', '/notes', p => p.keyboard.press('Meta+K'), '.palette');
    await context.close();
  }

  // Live masking (Sol, e37d2a0): each page loads revealed, then "Mask private text" is clicked with no reload. Every
  // memo that holds a name must follow: the page is checked whole right after the click.
  {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    // Set before every load, so each page starts revealed; the click then masks it live.
    await context.addInitScript(() => { if (window !== window.top) return; try { localStorage.setItem('mb.showPrivate', '1'); } catch { /* none */ } });
    const page = await context.newPage();
    await page.route(/\/api\/work(?:\?|$)/, route => route.fulfill({ json: work }));
    await page.goto(`${bench.base}/`);
    await page.locator('.sidebar').waitFor({ timeout: 15_000 });
    const more = page.locator('button[aria-controls="nav-more"]');
    if (await more.count() && await more.getAttribute('aria-expanded') !== 'true') await more.click();
    const fromSidebar = await page.$$eval('.sidebar a[href^="/"]', links => links.map(link => link.getAttribute('href')!.split('?')[0]));
    const extra = ['/agents', `/agents/${encodeURIComponent(named.id)}`, `/agents/${encodeURIComponent(renamed.id)}`, '/tickets', `/tickets/${encodeURIComponent(ticket.id)}`,
      `/main-agents/${encodeURIComponent(pinnedEntry)}`, '/roles/coach', '/inbox', '/echanges', '/fils', '/usage', '/notes', '/workflows', '/calendrier', '/matin', '/reprise'];
    for (const route of [...new Set([...fromSidebar, ...extra])]) {
      await page.goto(`${bench.base}${route}`);
      await page.locator('.sidebar').waitFor({ timeout: 15_000 });
      await page.waitForTimeout(1500);
      const mask = page.getByRole('button', { name: 'Mask private text', exact: true });
      if (!await mask.count()) { check(`live ${route}: the page loads revealed`, false, 'no Mask control'); continue; }
      await mask.click();
      await page.waitForTimeout(600);
      const found = await leaks(page);
      check(`live ${route}: masking with no reload leaves no private word`, found.length === 0, found.slice(0, 3).join(' | '));
      if (found.length) await page.screenshot({ path: join(shots, `live-${route.replace(/[^a-z0-9]+/gi, '_')}.png`) });
    }
    await context.close();
  }

  // Stored labels (Sol, a0abc58): a label kept in the browser is gated when shown, never trusted as stored.
  // The assistant's draft keeps two: where it was started (startedOn) and the attached subject (subjectLabel).
  const drafts = {
    startedOn: { text: 'Can you explain this synthetic ledger?', subject: null, subjectLabel: null, startedOn: { ref: { kind: 'session', id: named.id }, label: "Zorbax zephyr chat" }, omitPage: false },
    subject: { text: 'Can you explain this synthetic ledger?', subject: { kind: 'session', id: renamed.id }, subjectLabel: "Silverlake zephyr draft", startedOn: null, omitPage: false },
  };
  for (const mode of ['default', 'observer'] as const) for (const [name, draft] of Object.entries(drafts)) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    if (mode === 'default') await context.addInitScript(hideOnce);
    await context.addInitScript(({ stored, observer }) => {
      if (window !== window.top) return;
      try {
        localStorage.setItem('mb.assistant.recipient', 'assistant');
        localStorage.setItem('master-board:companion', JSON.stringify({ open: true, activeId: null, drafts: { new: stored } }));
        if (observer) localStorage.setItem('mb.showPrivate', '1');
      } catch { /* none */ }
    }, { stored: draft, observer: mode === 'observer' });
    const page = await context.newPage();
    await page.route(/\/api\/work(?:\?|$)/, route => route.fulfill({ json: work }));
    for (const route of ['/notes', '/', '/tickets']) {
      await page.goto(`${bench.base}${route}${mode === 'observer' ? '?observer=1' : ''}`);
      await page.locator('.ccompose__input').waitFor({ timeout: 15_000 });
      await page.waitForTimeout(1200);
      const shown = await page.locator('.cchip-ctx').count();
      const found = await leaks(page);
      check(`${mode} stored ${name} label on ${route}: shown without a private word`, shown > 0 && found.length === 0, `${shown} chips; ${found.slice(0, 2).join(' | ')}`);
    }
    await context.close();
  }

  // The same path through the interface: show private, start a draft on the private agent, hide, reload, observer.
  {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await context.addInitScript(() => { if (window !== window.top) return; try { if (!sessionStorage.getItem('seeded')) { localStorage.setItem('mb.assistant.recipient', 'assistant'); localStorage.setItem('mb.showPrivate', '1'); sessionStorage.setItem('seeded', '1'); } } catch { /* none */ } });
    const page = await context.newPage();
    await page.goto(`${bench.base}/agents/${encodeURIComponent(named.id)}`);
    await page.locator('.sidebar').waitFor({ timeout: 15_000 });
    // The Agents page opens the assistant from its header (« Assistant », #220); the floating .cbubble is hidden there.
    await page.locator('[data-assistant-launcher]').click();
    await page.locator('.ccompose__input').fill('Can you explain this synthetic ledger?');
    await page.locator('.sidebar a[href="/"]').click();
    const offer = page.locator('.cchip-ctx.is-offer');
    await offer.waitFor({ timeout: 10_000 });
    check('ui path: with Show private, the draft says where it started', (await offer.textContent())?.includes("Zorbax zephyr chat") === true);
    await page.getByRole('button', { name: 'Mask private text', exact: true }).click();
    for (const [step, url] of [['after Hide', '/notes'], ['after a reload', '/notes'], ['for an observer', '/notes?observer=1']] as const) {
      if (step === 'after Hide') await page.locator('.sidebar a[href="/notes"]').click(); else await page.goto(`${bench.base}${url}`);
      await offer.waitFor({ timeout: 10_000 });
      const found = await leaks(page);
      check(`ui path ${step}: the stored draft origin shows no private word`, found.length === 0, found.slice(0, 2).join(' | '));
    }
    await context.close();
  }

  // The control (Sol, 2d53185): a masked name alone makes Show/Hide private appear, on Today and in the sidebar of every
  // page; the sidebar one reveals and masks again; an observer never gets it.
  for (const mode of ['default', 'observer'] as const) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    if (mode === 'default') await context.addInitScript(hideOnce);
    const page = await context.newPage();
    const suffix = mode === 'observer' ? '?observer=1' : '';
    await page.goto(`${bench.base}/notes${suffix}`);
    await page.locator('.nav__item--role', { hasText: 'Private conversation' }).waitFor({ timeout: 15_000 });
    await page.waitForTimeout(800);
    const reveal = page.getByRole('button', { name: 'Reveal private text', exact: true });
    if (mode === 'observer') {
      check('observer: no reveal control in the sidebar', await reveal.count() === 0 && await page.getByRole('button', { name: 'Mask private text', exact: true }).count() === 0);
      await page.goto(`${bench.base}/${suffix}`);
      await page.locator('[data-day-list]').waitFor({ timeout: 15_000 });
      check('observer: no Show private on Today', await page.getByRole('button', { name: /^(Show|Hide) private$/ }).count() === 0);
    } else {
      check('a masked name puts the reveal control in the sidebar of a page other than Today', await reveal.count() === 1);
      await reveal.click();
      check('the sidebar control reveals the name', await page.locator('.nav__item--role', { hasText: "Silverlake zephyr agent" }).waitFor({ timeout: 5000 }).then(() => true, () => false));
      await page.getByRole('button', { name: 'Mask private text', exact: true }).click();
      check('the sidebar control masks it again', await page.locator('.nav__item--role', { hasText: 'Private conversation' }).waitFor({ timeout: 5000 }).then(() => true, () => false)
        && await page.evaluate(() => localStorage.getItem('mb.showPrivate')) === '0');
      await page.goto(`${bench.base}/`);
      await page.locator('[data-day-list]').waitFor({ timeout: 15_000 });
      await page.waitForTimeout(800);
      check('Today offers Show private too', await page.getByRole('button', { name: 'Reveal private text', exact: true }).count() === 1);
    }
    await context.close();
  }

  // The seeds really reach these pages: with "Show private", each one shows its name. Otherwise the sweep proves nothing.
  {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await context.addInitScript(() => { if (window !== window.top) return; try { localStorage.setItem('mb.showPrivate', '1'); } catch { /* none */ } });
    const page = await context.newPage();
    await page.route(/\/api\/work(?:\?|$)/, route => route.fulfill({ json: work }));
    for (const [route, expected] of [['/agents', "Zorbax zephyr chat"], [`/agents/${encodeURIComponent(renamed.id)}`, "Zorbax sample review notes"],
      [`/tickets/${encodeURIComponent(ticket.id)}`, "Zorbax zephyr"], ['/tickets', "Zorbax zephyr"], [`/main-agents/${encodeURIComponent(pinnedEntry)}`, "Silverlake zephyr agent"]] as const) {
      await page.goto(`${bench.base}${route}`);
      await page.locator('.sidebar').waitFor({ timeout: 15_000 });
      await page.waitForTimeout(1800);
      const text = await page.evaluate(() => `${document.body.textContent ?? ''} ${[...document.querySelectorAll('[title]')].map(node => node.getAttribute('title')).join(' ')}`);
      check(`revealed ${route}: the seeded name shows`, text.includes(expected), expected);
    }
    await context.close();
  }
} finally {
  await browser.close();
  await bench.stop();
}
console.error(failures.length ? `${failures.length} failed: ${failures.join(', ')}` : 'all passed');
process.exit(failures.length ? 1 : 0);
