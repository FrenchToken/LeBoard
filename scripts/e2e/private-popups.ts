import { PrivateWordsFile } from '../../server/private-words';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, type Page } from 'playwright-core';
import type { CoordinationSnapshot } from '../../shared/coordination';

/*
 * Popups and notifications on every page (Sol, 3/11): a card that arrives while the Board is open must not show
 * private words anywhere in the page, by default and for an observer, until his one "Show private" choice
 * (mb.showPrivate). Today's old key (mb.today.showPrivate) is read once and moved. Synthetic data, throwaway Board.
 * Run: node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/private-popups.ts --no-write
 */

const HOME = process.env.CHAT_BENCH_HOME;
if (!HOME || process.env.HOME !== HOME || !process.env.MASTER_BOARD_NO_JOBS) {
  console.error('Start it under scripts/chat-bench/run.ts: it needs its temporary HOME.');
  process.exit(2);
}
new PrivateWordsFile(HOME).write({ words: ["Zorbax", 'Silverlake'], phrases: ['private file'], allow: [] });
const repo = resolve(import.meta.dirname, '../..');
const shots = join(repo, '.local/e2e');
mkdirSync(shots, { recursive: true });
const PRIVATE = /Zorbax|Silverlake|\bprivate file\b|zephyr/i;

const { Bench } = await import('../chat-bench/server');
const bench = new Bench();
await bench.start(process.env.CHAT_BENCH_DIST!);
bench.directory = join(HOME, 'projects/mono-atlas');
mkdirSync(bench.directory, { recursive: true });
const worker = bench.chat('worker', 'Worker on a ticket', 6);
const pinned = bench.chat('pinned', 'Synthetic neutral conversation', 6);
// A conversation named after the private context, in a folder named after it: the Agents page lists it.
bench.directory = join(HOME, "projects/Zorbax-prep");
mkdirSync(bench.directory, { recursive: true });
bench.chat('named', "Zorbax harbour chat", 6);
// A conversation renamed on the Board whose native name names the private context (Sol, 15b7ff3): its tooltips and drawer.
bench.directory = join(HOME, 'projects/mono-atlas');
const renamed = bench.chat('renamed', "Zorbax sample review notes", 6);
await bench.listen(join(repo, process.env.CHAT_BENCH_DIST!));
const renamedRef = await bench.service.native.reference(renamed.id);
if (!renamedRef) throw Error('Synthetic session missing');
bench.service.attention.updatePreferences(renamedRef.session, { titleOverride: 'Synthetic ledger' });

// The assistant's team (Sol, 9544403): a worker named after the private context, its launch receipt and its result line.
const companion = bench.service.companionStore;
const { conversation, turn } = companion.create({ requestId: randomUUID(), provider: 'claude', text: 'Review the synthetic ledger', context: null });
companion.progress(turn.id, 'The synthetic ledger is checked.');
companion.finish(turn.id, 'completed');
const workerId = randomUUID(), actorId = randomUUID(), messageId = randomUUID();
const result = companion.begin(conversation.id, { requestId: randomUUID(), provider: 'claude', text: 'Synthetic worker result', context: null, expectedSegmentId: conversation.segments[0].id });
companion.origin(result.turn.id, { kind: 'agent-result', messageId, agentId: workerId, agentName: "Zorbax zephyr" });
companion.progress(result.turn.id, 'The synthetic result is ready.');
companion.finish(result.turn.id, 'completed');
const at = new Date().toISOString();
const team: CoordinationSnapshot = {
  conversationId: conversation.id, capability: 'analysis', messages: [],
  actors: [{ id: actorId, name: 'Board assistant', provider: 'claude', nativeId: null, kind: 'assistant' }],
  agents: [{ id: workerId, conversationId: conversation.id, parentActorId: actorId, name: "Zorbax zephyr", provider: 'claude', nativeId: null, sessionId: null,
    task: 'Check the synthetic ledger', reply: 'The ledger is checked.', status: 'idle', error: null, activeRunId: null, createdAt: at, updatedAt: at, capability: 'analysis' }],
  actions: [{ id: randomUUID(), conversationId: conversation.id, turnId: turn.id, actorId, kind: 'launch', targetId: workerId, targetName: "Zorbax zephyr", messageId, createdAt: at }],
} as CoordinationSnapshot;
// A main agent named after the private context (Sol, ba3b1e2): the sidebar, the assistant's recipient list and its heading.
const secret = "Zorbax zephyr";
const registered = await bench.service.addMainAgent({ requestId: randomUUID(), sessionId: pinned.id, label: secret });
const pinnedEntry = registered.entries.find(entry => entry.sessionId === pinned.id)!.id;

let n = 0;
const ask = (document: Record<string, unknown>) => bench.service.attention.ask({ sessionId: worker.id, parent: worker.nativeId, toolUseId: `toolu_${++n}`, attribution: 'confirmed-transcript' as const },
  { requestId: randomUUID(), document: { schema: 'board.question/1', format: 'choose', purpose: 'decision', accepts: { text: true }, ...document } } as never);
const small = (title: string) => ask({ title, ask: title, options: [{ id: 'yes', label: 'Send it' }, { id: 'no', label: 'Wait' }] });
const large = (title: string, md: string) => ask({ title, ask: 'Which slot works?', context: [{ type: 'text', md }], options: [{ id: 'mon', label: 'Monday' }, { id: 'tue', label: 'Tuesday' }, { id: 'wed', label: 'Wednesday' }] });

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = '') => {
  console.error(`${ok ? 'pass' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
  if (!ok) failures.push(name);
};

const browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM });
async function open(path: string, storage: Record<string, string> = {}) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await context.addInitScript(values => { if (window !== window.top) return; try { for (const [key, value] of Object.entries(values)) localStorage.setItem(key, value); } catch { /* none */ } }, storage);
  const page = await context.newPage();
  const logged: string[] = [];
  page.on('console', message => logged.push(message.text()));
  await page.goto(`${bench.base}${path}`);
  await page.locator('.sidebar').waitFor({ timeout: 10_000 });
  await page.waitForTimeout(1500);
  return { context, page, logged };
}

/** Every private word in the whole document: text, every attribute, input values, the tab title. */
async function leaks(page: Page): Promise<string[]> {
  const values = await page.evaluate(() => {
    const out = [document.title, document.body.textContent ?? ''];
    for (const node of document.body.querySelectorAll('*')) for (const attribute of node.attributes) out.push(`${attribute.name}=${attribute.value}`);
    for (const field of document.querySelectorAll('input, textarea')) out.push((field as HTMLInputElement).value);
    return out;
  });
  return values.filter(value => PRIVATE.test(value)).map(value => { const at = value.search(PRIVATE); return value.slice(Math.max(0, at - 50), at + 40); });
}

try {
  for (const [mode, path] of [['default', '/notes'], ['default', '/'], ['observer', '/notes?observer=1'], ['observer', '/?observer=1']] as const) {
    // The observer's browser has the choice stored, under both keys: it must never be read there.
    const { context, page, logged } = await open(path, mode === 'observer' ? { 'mb.showPrivate': '1', 'mb.today.showPrivate': '1' } : { 'mb.showPrivate': '0' }); // #478: 'default' is his stored Hide
    const where = `${mode} ${path.split('?')[0]}`;
    small(`Send the private file to the zephyr? (${where})`);
    const popup = page.locator('.smallcard');
    await popup.waitFor({ state: 'visible', timeout: 15_000 });
    check(`${where}: the arriving card says "Private question"`, (await popup.textContent())?.includes('Private question') === true && await popup.getAttribute('aria-label') === 'Private question');
    check(`${where}: no private word on the page with the pop-up`, (await leaks(page)).length === 0, (await leaks(page)).slice(0, 3).join(' | '));
    if (mode === 'default' && path === '/notes') await page.screenshot({ path: join(shots, 'private-popup.png') });
    await popup.getByRole('button', { name: /^Later/ }).click();
    large(`Choose the Zorbax sample review slot (${where})`, "The zephyr offered three slots.");
    const toast = page.locator('.toast', { hasText: 'A private question needs you' });
    await toast.waitFor({ state: 'visible', timeout: 15_000 });
    check(`${where}: the notification says a private question needs you`, true);
    check(`${where}: no private word on the page with the notification`, (await leaks(page)).length === 0, (await leaks(page)).slice(0, 3).join(' | '));
    check(`${where}: no private word in the console`, !logged.some(line => PRIVATE.test(line)));
    if (mode === 'default') {
      // Its Answer opens the Inbox, where the card opens whole.
      await toast.getByRole('button', { name: 'Answer' }).click();
      check(`${where}: Answer opens the Inbox`, await page.waitForURL(/\/inbox\//, { timeout: 5000 }).then(() => true, () => false));
    }
    // A neutral card still rings with its words.
    large(`Which synthetic printer first? (${where})`, 'Two printers are free.');
    check(`${where}: a neutral notification keeps its words`, await page.locator('.toast', { hasText: 'Which synthetic printer first?' }).waitFor({ timeout: 15_000 }).then(() => true, () => false));
    await context.close();
  }

  // His choice, made on Today, covers every page; Today's old key is read once and moved.
  {
    const { context, page } = await open('/notes');
    // Set once (an init script would set it again on every load): the old key, as Today left it.
    await page.evaluate(() => localStorage.setItem('mb.today.showPrivate', '1'));
    await page.reload();
    await page.locator('.sidebar').waitFor({ timeout: 10_000 });
    await page.waitForTimeout(1000);
    const keys = await page.evaluate(() => [localStorage.getItem('mb.showPrivate'), localStorage.getItem('mb.today.showPrivate')]);
    check('the old Today key moves to mb.showPrivate', keys[0] === '1' && keys[1] === null, JSON.stringify(keys));
    small("Send the private file to the zephyr? (revealed)");
    const popup = page.locator('.smallcard');
    await popup.waitFor({ state: 'visible', timeout: 15_000 });
    check('with Show private, the arriving card shows its words', (await popup.textContent())?.includes("Send the private file to the zephyr?") === true);
    await popup.getByRole('button', { name: /^Later/ }).click();
    await page.goto(`${bench.base}/`);
    await page.locator('[data-day-list]').waitFor({ timeout: 10_000 });
    await page.getByRole('button', { name: 'Mask private text' }).click();
    check('Hide private on Today stores Hide in the one key (#478)', await page.evaluate(() => localStorage.getItem('mb.showPrivate')) === '0');
    await page.goto(`${bench.base}/notes`);
    await page.locator('.sidebar').waitFor({ timeout: 10_000 });
    await page.waitForTimeout(1000);
    small("Send the private file to the zephyr? (hidden again)");
    await popup.waitFor({ state: 'visible', timeout: 15_000 });
    check('after Hide, another page masks again', (await popup.textContent())?.includes('Private question') === true && (await leaks(page)).length === 0);
    await context.close();
  }

  // The assistant's recipient list and its hidden heading name main agents like the sidebar does.
  for (const mode of ['masked', 'observer', 'revealed'] as const) {
    const { context, page } = await open(`/notes${mode === 'observer' ? '?observer=1' : ''}`, mode === 'masked' ? {} : { 'mb.showPrivate': '1' });
    const shown = mode === 'revealed' ? secret : 'Private conversation';
    check(`${mode}: the sidebar names the main agent "${shown}"`, await page.locator('.nav__item--role', { hasText: shown }).count() === 1);
    await page.locator('.cbubble').click();
    const select = page.locator('#cdock-recipient');
    await select.waitFor({ timeout: 10_000 });
    await select.click();
    const options = await page.getByRole('listbox').getByRole('option').allTextContents();
    await page.getByRole('listbox').getByRole('option', { name: shown, exact: true }).click();
    const selected = await select.innerText();
    const heading = await page.locator('.cdock h2.sr-only').allTextContents();
    const named = [...options, selected ?? '', ...heading].some(value => value.includes(secret));
    if (mode === 'revealed') check('revealed: the recipient list and heading show the name', named && selected === secret && heading.includes(secret), JSON.stringify({ options, selected, heading }));
    else {
      check(`${mode}: the recipient list and heading do not show the name`, !named && selected === 'Private conversation' && heading.includes('Private conversation'), JSON.stringify({ options, selected, heading }));
      check(`${mode}: no private word on the page with the assistant open`, (await leaks(page)).length === 0, (await leaks(page)).slice(0, 3).join(' | '));
    }
    await context.close();
  }

  // The team's receipt and result line name the worker like its chip does; the Agents page lists private names masked.
  for (const mode of ['masked', 'observer', 'revealed'] as const) {
    const { context, page } = await open(`/notes${mode === 'observer' ? '?observer=1' : ''}`, {
      'master-board:companion': JSON.stringify({ activeId: conversation.id, open: false }), 'mb.assistant.recipient': 'assistant', ...(mode === 'masked' ? {} : { 'mb.showPrivate': '1' }) });
    await page.route(`**/api/companion/conversations/${conversation.id}/coordination`, route => route.fulfill({ json: team }));
    await page.reload();
    await page.locator('.sidebar').waitFor({ timeout: 10_000 });
    await page.locator('.cbubble').click();
    await page.locator('.cteam-receipt').waitFor({ timeout: 10_000 });
    await page.locator('.cresult__who').waitFor({ timeout: 10_000 });
    const names = [...await page.locator('.cteam-chip__name').allTextContents(), ...await page.locator('.cteam-receipt__text').allTextContents(), ...await page.locator('.cresult__who').allTextContents()];
    const named = names.some(text => text.includes("Zorbax zephyr"));
    if (mode === 'revealed') check('revealed: the team chip, receipt and result name the worker', named, JSON.stringify(names));
    else {
      check(`${mode}: the team chip, receipt and result say "Private agent"`, !named && names.every(text => !PRIVATE.test(text)) && names.some(text => text.includes('Private agent')), JSON.stringify(names));
      check(`${mode}: no private word on the page with the team shown`, (await leaks(page)).length === 0, (await leaks(page)).slice(0, 3).join(' | '));
      await page.goto(`${bench.base}/agents${mode === 'observer' ? '?observer=1' : ''}`);
      await page.locator('.sidebar').waitFor({ timeout: 10_000 });
      await page.waitForTimeout(1500);
      check(`${mode}: the Agents page lists the private conversation without its name or folder`, (await leaks(page)).length === 0, (await leaks(page)).slice(0, 3).join(' | '));
    }
    await context.close();
  }

  // The renamed conversation's native name, in its row tooltip, by default, for an observer and after a reveal.
  for (const mode of ['masked', 'observer', 'revealed'] as const) {
    const { context, page } = await open(`/agents${mode === 'observer' ? '?observer=1' : ''}`, mode === 'masked' ? {} : { 'mb.showPrivate': '1' });
    const row = page.locator('.crow__link').filter({ has: page.locator('.crow__title', { hasText: 'Synthetic ledger' }) });
    await row.waitFor({ timeout: 10_000 });
    const title = await row.getAttribute('title') ?? '';
    if (mode === 'revealed') check('revealed: the row tooltip gives the native name', title.includes("Zorbax sample review notes"), title);
    else {
      check(`${mode}: the row tooltip hides the native name`, !PRIVATE.test(title), title);
      check(`${mode}: no private word on the Agents page with a renamed private conversation`, (await leaks(page)).length === 0, (await leaks(page)).slice(0, 3).join(' | '));
    }
    await context.close();
  }
} finally {
  await browser.close();
  await bench.stop();
}
console.error(failures.length ? `${failures.length} failed: ${failures.join(', ')}` : 'all passed');
process.exit(failures.length ? 1 : 0);
