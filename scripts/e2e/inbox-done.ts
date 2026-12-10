import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, type Page } from 'playwright-core';
import type { Ticket, TicketMove, TicketProject } from '../../shared/contracts';

// Inbox → Done: a person opens the Done tab, reads an agent's end message, expands its thread, validates one ticket
// and sends another back. Synthetic GitHub issues in one project with a "To validate" lane; real clicks only.
// node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/inbox-done.ts --no-write -- --out <directory>
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Use the guarded chat-bench launcher.');
const outAt = process.argv.indexOf('--out');
if (outAt < 0 || !process.argv[outAt + 1] || process.argv[outAt + 1].startsWith('--')) throw Error('Pass --out <capture-directory>.');
const out = resolve(process.argv[outAt + 1]);
mkdirSync(out, { recursive: true });
const { Bench } = await import('../chat-bench/server');
const bench = new Bench();
await bench.start(process.env.CHAT_BENCH_DIST!);

// Two synthetic agent conversations, with readable recent messages.
const conversation = (key: string, title: string, lines: [string, string][]) => {
  const chat = bench.chat(key, title, 2);
  const rows = lines.map(([role, text], i) => JSON.stringify({ uuid: randomUUID(), sessionId: chat.nativeId, timestamp: new Date(Date.now() - (lines.length - i) * 60_000).toISOString(), cwd: chat.directory,
    type: role, message: { role, content: role === 'assistant' ? [{ type: 'text', text }] : text } }));
  writeFileSync(chat.path, `${rows.join('\n')}\n`);
  return chat;
};
const builder = conversation('done-builder', 'Sample export builder', [
  ['user', 'Sample export builder'],
  ['assistant', 'The retry is built. I keep each finished batch and resend only the failed ones. The PR is ready for you.'],
]);
const reviewer = conversation('done-reviewer', 'Sample export reviewer', [
  ['user', 'Sample export reviewer'],
  ['assistant', 'Reviewed. One finding fixed: a retry no longer resends a batch already saved.'],
]);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
assert.notEqual(new URL(bench.base).port, '47831');

const now = new Date().toISOString();
const statuses = ['Backlog', 'To do', 'In progress', 'To validate', 'Done'];
const projects: TicketProject[] = [{ id: 'sample:project', title: 'Sample project', number: 1, url: '', statuses, available: true }];
const issue = (n: number, title: string, status: string): Ticket => ({
  id: `github:I_done${n}`, externalId: `I_done${n}`, number: n, title, body: 'Synthetic.', status: 'Ouvert', source: 'github',
  repository: 'example/sample', url: `https://github.com/example/sample/issues/${n}`, labels: [], assignees: [], updatedAt: now,
  threadIds: [], issueState: status === 'Done' ? 'closed' : 'open', aliases: [], projects: [{ projectId: 'sample:project', itemId: `item:${n}`, status }],
});
const tickets = [
  issue(41, 'Sample export: retry only the failed batches', 'To validate'),
  issue(42, 'Sample reader: keep the reading position', 'To validate'),
  issue(43, 'Sample settings: one column on a phone', 'Done'),
  issue(44, 'Sample search: show the matching words', 'In progress'),
];
const github = () => ({ project: { title: 'example/sample', repository: 'example/sample', url: null }, projects, tickets,
  statuses, fetchedAt: now, stale: false, repositoryCoverage: { complete: true, projectsComplete: true, total: tickets.length, warning: null } });
bench.service.github.get = bench.service.github.forView = async () => github() as any;
const githubWrites: string[] = [];
bench.service.github.move = async (id, to, expectedFrom, projectId): Promise<TicketMove> => {
  githubWrites.push(`${id} ${expectedFrom} -> ${to}`);
  const ticket = tickets.find(t => t.id === id)!;
  ticket.projects = ticket.projects!.map(p => p.projectId === projectId ? { ...p, status: to } : p);
  return { outcome: 'confirmed', ticket, observedStatus: to, writtenAt: now, readAt: now, message: 'Confirmed.' };
};

// Agents end their work with board_work: the summaries below are what the Done tab must show in full.
const work = (chat: { id: string }, ticket: Ticket, summary: string, prs: string[] = [], proof: string[] = [], delivered = false) => {
  const actor = { kind: 'agent' as const, sessionId: chat.id, ref: 'synthetic board_work call' };
  const started = bench.service.work.mutate({ action: 'start', requestId: randomUUID(), assignmentId: randomUUID(), expectedRevision: 0, ticket: ticket.id, role: 'implementer' }, actor, ticket).assignment;
  bench.service.work.mutate({ action: 'end', requestId: randomUUID(), assignmentId: started.id, expectedRevision: started.revision, result: { summary, prs, proof, delivered } }, actor, ticket);
};
work(reviewer, tickets[0], 'Reviewed the sample export retry. One finding fixed: a retry no longer resends a batch already saved. No blocking finding left.', ['https://github.com/example/sample/pull/51']);
work(builder, tickets[0], 'Sample export retry is ready to check.\n\n- Each finished batch is kept; only failed batches are sent again.\n- **To validate:** stop the network during an export, then start it again.', ['https://github.com/example/sample/pull/51'], ['/artifacts/sample-export-before-after'], true);
work(builder, tickets[1], 'The reader now opens at the last paragraph you read. Tested on a long synthetic page at 1440 and 390.', ['https://github.com/example/sample/pull/52'], [], true);
work(reviewer, tickets[2], 'Settings use one column below 760 px. Checked light and dark.', ['https://github.com/example/sample/pull/53']);
work(builder, tickets[3], 'First pass on the matching words; still in progress.');

const errors: string[] = [];
const checks: Record<string, string> = {};
const captures: string[] = [];
const browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM, args: ['--use-mock-keychain', '--password-store=basic', '--no-first-run', '--no-default-browser-check'] });
async function open(width: number, theme: 'light' | 'dark') {
  bench.resetDisplay({ 'master-board.theme': theme, 'master-board:shape': 'square' });
  const context = await browser.newContext({ viewport: { width, height: 1000 }, colorScheme: theme });
  await context.addInitScript('window.__name = (f) => f');
  await context.addInitScript(() => { try { localStorage.setItem('master-board.locale', 'en'); } catch {} });
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error' && !/Failed to load resource/.test(message.text())) errors.push(message.text()); });
  await page.goto(`${bench.base}/inbox`);
  await page.waitForFunction(() => !document.querySelector('.is-booting, .route-loading'));
  return page;
}
async function capture(page: Page, name: string) {
  const file = join(out, `${name}.png`);
  await page.waitForTimeout(300);
  await page.screenshot({ path: file, fullPage: true }); captures.push(file);
}
async function check(name: string, run: () => Promise<void>) { await run(); checks[name] = 'pass'; }
const row = (page: Page, n: number) => page.locator(`.done-row[data-ticket="github:I_done${n}"]`);
const tab = (page: Page) => page.locator('[data-tab="done"]').first();

try {
  // Captures: 1440 light and dark, 390 light, before any read.
  for (const [width, theme] of [[1440, 'light'], [1440, 'dark'], [390, 'light'], [390, 'dark']] as const) {
    const page = await open(width, theme);
    await tab(page).click();
    await row(page, 41).waitFor();
    await capture(page, `done-${width}-${theme}`);
    if (width === 390) {
      await check(`no horizontal scroll at 390 ${theme}`, async () => assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false));
    }
    await page.context().close();
  }

  const page = await open(1440, 'light');
  await check('the Done tab counts unread finished tickets', async () => {
    await page.locator('[data-tab="done"] .segmented__count').first().waitFor();
    assert.equal((await page.locator('[data-tab="done"] .segmented__count').first().innerText()).trim(), '3');
  });
  await tab(page).click();
  await row(page, 41).waitFor();
  await check('To validate comes first, Done next; a ticket in progress is not listed', async () => {
    assert.deepEqual(await page.locator('.inbox-done__group').evaluateAll(nodes => nodes.map(node => node.getAttribute('data-group'))), ['validate', 'recent']);
    assert.equal(await page.locator('[data-group="validate"] .done-row').count(), 2);
    assert.equal(await row(page, 44).count(), 0);
  });
  await check('the row shows the agent\'s last message in full, with its links as chips', async () => {
    const message = await row(page, 41).locator('.done-row__message').innerText();
    assert.match(message, /Each finished batch is kept/);
    assert.match(message, /stop the network during an export/);
    assert.equal(await row(page, 41).locator('.done-row__message strong').count(), 1, 'markdown is rendered');
    assert.deepEqual(await row(page, 41).locator('.done-row__links .done-chip').allInnerTexts(), ['PR 51', 'sample export before after']);
    assert.match(await row(page, 41).locator('.done-row__meta').innerText(), /Sample export builder/);
  });
  await check('one click expands the delivery thread and marks the row read', async () => {
    await row(page, 41).locator('.done-row__title').click();
    await row(page, 41).locator('.done-thread').waitFor();
    assert.match(await row(page, 41).locator('.done-thread__item').first().innerText(), /Reviewed the sample export retry/);
    await row(page, 41).locator('.done-thread__last', { hasText: 'resend only the failed ones' }).waitFor();
    await page.waitForFunction(() => document.querySelector('[data-tab="done"] .segmented__count')?.textContent?.trim() === '2');
    assert.equal(await row(page, 41).getAttribute('data-unread'), null);
  });
  await capture(page, 'done-expanded-1440-light');
  await check('Validate moves the ticket to Done', async () => {
    await row(page, 41).getByRole('button', { name: 'Validate', exact: true }).click();
    await page.locator('[data-group="recent"] .done-row[data-ticket="github:I_done41"]').waitFor();
  });
  await check('Send back moves the ticket to In progress and opens the conversation with a draft', async () => {
    await row(page, 42).getByRole('button', { name: 'Send back', exact: true }).click();
    const field = row(page, 42).locator('.done-talk textarea');
    await field.waitFor();
    assert.match(await field.inputValue(), /^It is not ready yet\./);
    await row(page, 42).locator('.done-row__note', { hasText: 'Sent back' }).waitFor();
    await row(page, 42).scrollIntoViewIfNeeded();
    await capture(page, 'done-sent-back-1440-light');
    await page.goto(`${bench.base}/tickets?vue=board`);
    await page.locator('.work-card').first().waitFor();
    const column = await page.locator('.work-card:has([data-ticket="github:I_done42"])').evaluate(el => el.closest('[data-work-column]')?.getAttribute('data-work-column'));
    assert.equal(column, 'active');
    // The Work board folds its Done lane; the GitHub writes that follow the Board moves are the proof here.
    await Promise.all([...bench.service.boardSyncs]);
    assert.ok(githubWrites.includes('github:I_done41 To validate -> Done'));
    assert.ok(githubWrites.includes('github:I_done42 To validate -> In progress'));
  });
  await page.goto(`${bench.base}/inbox?tab=done`);
  await row(page, 41).waitFor();
  await check('after reload, the sent-back ticket has left the Done tab', async () => assert.equal(await row(page, 42).count(), 0));
  await page.context().close();

  await check('observer mode is read-only', async () => {
    const observer = await open(1440, 'light');
    await observer.context().addCookies([{ name: 'mb_observer', value: '1', url: bench.base }]);
    await observer.goto(`${bench.base}/inbox?tab=done`);
    await row(observer, 43).waitFor();
    for (const button of await observer.locator('.done-row__actions .btn--primary, .done-row__actions .btn--secondary').all()) assert.equal(await button.isDisabled(), true);
    await observer.context().close();
  });
  await check('no page error', async () => assert.deepEqual(errors, []));
} finally {
  writeFileSync(join(out, 'findings.json'), JSON.stringify({ checks, captures, githubWrites, errors }, null, 2));
  console.log(JSON.stringify({ checks, githubWrites, errors }, null, 2));
  await browser.close(); await bench.stop();
}
