import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, type Page } from 'playwright-core';
import type { QuestionDocument } from '../../shared/attention';
import type { Ticket, TicketProject } from '../../shared/contracts';

/*
 * #398, Inbox lines 1, 7, 8, 9 and 10, on synthetic data in a temporary home.
 * 1. Lot 3 (two queues, shared/inbox-queues.ts): a blocking card with decisions is listed under « Blocking » only. The
 *    empty « Decide & Learn » chip names itself and links « Blocking » with its count; the header says what « You owe » counts.
 * 7. Beside an open card, a list title wraps to two lines before it is cut.
 * 8. Inbox tab and chip counts are at least 14 px.
 * 9. The Done header line says what the Done tab's number counts.
 * 10. Practice with no card says « No practice question », not « No question matches ».
 * node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/inbox-398.ts --no-write -- --out <directory> [--before]
 */
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Run through scripts/chat-bench/run.ts.');
const arg = (name: string) => { const at = process.argv.indexOf(name); return at < 0 ? null : process.argv[at + 1]; };
const out = resolve(arg('--out') ?? join(home, 'inbox-398'));
const before = process.argv.includes('--before');
mkdirSync(out, { recursive: true });
const { Bench } = await import('../chat-bench/server');
const bench = new Bench(); await bench.start(process.env.CHAT_BENCH_DIST!);
const worker = bench.chat('inbox-398', 'Design worker', 4);
const builder = bench.chat('inbox-398-builder', 'Sample builder', 2);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));

const caller = { sessionId: worker.id, parent: worker.nativeId, toolUseId: 'toolu_inbox_398', attribution: 'confirmed-transcript' as const };
const parts = ['edges', 'density', 'sidebar'].map((id, i) => ({ id, title: `Part ${i + 1}`, ask: `Which ${id} should the sample screen use?`,
  options: [{ id: 'keep', label: 'Keep today' }, { id: 'new', label: 'The new one' }] }));
// A decision document without ticket stakes is a blocker (shared/question-stakes.ts).
const deck: QuestionDocument = { schema: 'board.question/1', format: 'choose', purpose: 'decision', title: 'Sample redesign: one model and three choices for the skills register',
  ask: 'Choose the three settings.', comesFrom: 'A synthetic redesign.', standsNow: 'Three parts, each with two options.', accepts: { text: true }, parts };
// Third Sol pass: the card's ticket chip in the list beside the open card. The worker is on a ticket with a long title,
// so the card links that ticket (server/attention.ts workLink).
const longTicket = { id: 'github:I_399', externalId: 'I_399', number: 62, title: 'Sample source of skills: one target model for the pages, the cards and the practice', body: 'Synthetic.', status: 'Ouvert', source: 'github',
  repository: 'example/sample', url: 'https://github.com/example/sample/issues/62', labels: [], assignees: [], updatedAt: new Date().toISOString(),
  threadIds: [], issueState: 'open', aliases: [], projects: [{ projectId: 'sample:project', itemId: 'item:62', status: 'In progress' }] } as Ticket;
bench.service.work.mutate({ action: 'start', requestId: randomUUID(), assignmentId: randomUUID(), expectedRevision: 0, ticket: longTicket.id, role: 'implementer' },
  { kind: 'agent', sessionId: worker.id, ref: 'synthetic board_work call' }, longTicket);
const card = bench.service.attention.ask(caller, { requestId: randomUUID(), document: { ...deck, ticket: { stakes: 'blocker', mode: 'design', subject: 'Sample redesign', ticket: longTicket.id, goal: 'A synthetic redesign.', answerUse: 'Build the chosen settings.' } } as QuestionDocument });
assert.ok(card.id);

// One ticket to validate, so the Done tab has a count (the setup of scripts/e2e/inbox-done.ts, smaller).
const now = new Date().toISOString();
const statuses = ['Backlog', 'To do', 'In progress', 'To validate', 'Done'];
const projects: TicketProject[] = [{ id: 'sample:project', title: 'Sample project', number: 1, url: '', statuses, available: true }];
const ticket: Ticket = { id: 'github:I_398', externalId: 'I_398', number: 61, title: 'Sample export: retry only the failed batches', body: 'Synthetic.', status: 'Ouvert', source: 'github',
  repository: 'example/sample', url: 'https://github.com/example/sample/issues/61', labels: [], assignees: [], updatedAt: now,
  threadIds: [], issueState: 'open', aliases: [], projects: [{ projectId: 'sample:project', itemId: 'item:61', status: 'To validate' }] };
const github = () => ({ project: { title: 'example/sample', repository: 'example/sample', url: null }, projects, tickets: [ticket, longTicket],
  statuses, fetchedAt: now, stale: false, repositoryCoverage: { complete: true, projectsComplete: true, total: 2, warning: null } });
bench.service.github.get = bench.service.github.forView = async () => github() as any;
const actor = { kind: 'agent' as const, sessionId: builder.id, ref: 'synthetic board_work call' };
const started = bench.service.work.mutate({ action: 'start', requestId: randomUUID(), assignmentId: randomUUID(), expectedRevision: 0, ticket: ticket.id, role: 'implementer' }, actor, ticket).assignment;
bench.service.work.mutate({ action: 'end', requestId: randomUUID(), assignmentId: started.id, expectedRevision: started.revision, result: { summary: 'The retry is ready to check.', prs: [], proof: [], delivered: true } }, actor, ticket);

const errors: string[] = [], checks: Record<string, string> = {}, captures: string[] = [];
const browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM, args: ['--use-mock-keychain', '--password-store=basic', '--no-first-run', '--no-default-browser-check'] });
/** The header's count line, without the card standard line (#463) that sits in the same span. */
const headerLine = (page: Page) => page.locator('.inbox-toolbar__title > span').evaluate(el => {
  const copy = el.cloneNode(true) as HTMLElement; copy.querySelector('.inbox-toolbar__standard')?.remove(); return (copy.textContent ?? '').trim();
});
async function open(width: number, height: number, path: string) {
  bench.resetDisplay({ 'master-board.theme': 'light', 'master-board:inbox-view': 'list' });
  const context = await browser.newContext({ viewport: { width, height }, colorScheme: 'light' });
  await context.addInitScript('window.__name = (f) => f');
  await context.addInitScript(() => { try { localStorage.setItem('master-board.locale', 'en'); localStorage.setItem('master-board:inbox-view', 'list'); } catch {} });
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(`${bench.base}${path}`);
  await page.waitForFunction(() => !document.querySelector('.is-booting, .route-loading'));
  return page;
}
async function capture(page: Page, name: string) {
  const file = join(out, `${before ? 'before' : 'after'}-${name}.png`);
  await page.waitForTimeout(300);
  await page.screenshot({ path: file }); captures.push(file);
}
async function check(name: string, run: () => Promise<void>) { if (before) return; await run(); checks[name] = 'pass'; }

try {
  for (const [width, height] of [[1440, 900], [2000, 1100]] as const) {
    // Line 1: the empty « Decide & Learn » chip (Lot 3: the two queues are « Blocking » and « Decide & Learn »).
    let page = await open(width, height, '/inbox?focus=async');
    await page.locator('.inbox-focus [aria-pressed=true]', { hasText: 'Decide & Learn' }).waitFor();
    await page.locator('.agent-empty h2, .inbox-zero h2').first().waitFor();
    await capture(page, `decide-learn-${width}`);
    await check(`line 1: the empty Decide & Learn chip names itself and links Blocking (${width})`, async () => {
      assert.equal((await page.locator('.agent-empty h2, .inbox-zero h2').first().innerText()).trim(), 'Nothing to decide or learn');
      const link = page.locator('[data-elsewhere=blocking]');
      assert.equal((await link.innerText()).trim(), 'Blocking · 1 →');
      assert.equal(await page.locator('[data-elsewhere=async]').count(), 0, 'the empty queue never links itself');
      assert.match(await headerLine(page), /^0 questions · 1 in You owe$/);
      // The chip row is « All », the two queues, then Practice.
      assert.deepEqual((await page.locator('.inbox-focus button[data-queue]').allInnerTexts()).map(text => text.trim()), ['All', 'Blocking', 'Decide & Learn']);
      await link.click();
      await page.waitForFunction(() => new URLSearchParams(location.search).get('focus') === 'blocking');
      await page.locator('.inbox-focus [aria-pressed=true]', { hasText: 'Blocking' }).waitFor();
      await page.locator(`.qrow[data-request="${card.id}"], [data-request="${card.id}"]`).first().waitFor();
    });
    await check(`Lot 3: the blocking card sits in the Blocking queue and opens in one click (${width})`, async () => {
      await page.goto(`${bench.base}/inbox?focus=blocking`);
      const row = page.locator(`.qrow[data-request="${card.id}"]`).first();
      await row.waitFor();
      assert.equal(await row.getAttribute('data-queue'), 'blocking');
      assert.equal(await page.locator('.inbox__group[data-queue=async]').count(), 0);
      await row.locator('.qrow__title').first().click();
      await page.waitForFunction(id => decodeURIComponent(location.pathname).endsWith(id), card.id);
      await page.locator('.inbox-question, .qform').first().waitFor();
    });
    await page.context().close();

    // Line 10: Practice with no card.
    page = await open(width, height, '/inbox?group=practice');
    await page.locator('.agent-empty h2, .inbox-zero h2').first().waitFor();
    await capture(page, `practice-${width}`);
    await check(`line 10: Practice says it has no practice question, not that a filter hides one (${width})`, async () => {
      assert.equal((await page.locator('.agent-empty h2, .inbox-zero h2').first().innerText()).trim(), 'No practice question');
      assert.equal(await page.getByRole('button', { name: 'Clear filters', exact: true }).count(), 0);
      assert.match(await headerLine(page), /^0 questions · 1 in You owe$/);
      assert.equal((await page.locator('[data-elsewhere=blocking]').innerText()).trim(), 'Blocking · 1 →');
    });
    await page.context().close();

    // Lines 7 and 8: the list beside the open card.
    page = await open(width, height, '/inbox');
    await page.locator('.inbox-workspace__body.is-docked .qrow__title').first().waitFor();
    await page.locator('[data-tab="done"] .inbox-tab__count').waitFor();
    await capture(page, `docked-${width}`);
    await check(`line 7: a title beside the open card wraps to two lines before it is cut (${width})`, async () => {
      const title = await page.locator('.inbox-workspace__body.is-docked .qrow__title').first().evaluate(el => {
        const style = getComputedStyle(el), line = parseFloat(style.lineHeight) || parseFloat(style.fontSize) * 1.3;
        return { whiteSpace: style.whiteSpace, lines: Math.round(el.getBoundingClientRect().height / line), clamp: style.webkitLineClamp };
      });
      assert.equal(title.whiteSpace, 'normal', JSON.stringify(title));
      assert.equal(title.lines, 2, JSON.stringify(title));
      assert.equal(title.clamp, '2', JSON.stringify(title));
    });
    await check(`second pass: beside an open card the source line wraps; on the card it has two fixed lines (${width})`, async () => {
      const row = await page.locator('.inbox-workspace__body.is-docked .qrow__agent').first().evaluate(el => ({ whiteSpace: getComputedStyle(el).whiteSpace, clamp: getComputedStyle(el).webkitLineClamp }));
      assert.deepEqual(row, { whiteSpace: 'normal', clamp: '2' });
      const source = await page.locator('.inbox-document__source > span').first().evaluate(el => ({ lines: Math.round(el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight)), clamp: getComputedStyle(el).webkitLineClamp, row: el.getBoundingClientRect().width >= el.parentElement!.getBoundingClientRect().width - 1 }));
      assert.deepEqual(source, { lines: 2, clamp: '2', row: true });
    });
    await check(`third pass: the ticket chip beside the open card shows its whole title (${width})`, async () => {
      const chip = page.locator('.inbox-workspace__body.is-docked .qrow .wticket').first();
      await chip.waitFor();
      const seen = await chip.evaluate(el => {
        const title = el.querySelector<HTMLElement>('.wticket__title')!, line = parseFloat(getComputedStyle(el).lineHeight) || 20;
        return { cut: el.scrollHeight > el.clientHeight + 1 || el.scrollWidth > el.clientWidth + 1 || getComputedStyle(title).textOverflow === 'ellipsis', lines: Math.round(el.getBoundingClientRect().height / line), text: el.textContent };
      });
      assert.equal(seen.cut, false, JSON.stringify(seen));
      assert.ok(seen.lines >= 2, JSON.stringify(seen));
      assert.match(seen.text ?? '', /and the practice$/);
    });
    await check(`line 8: tab and chip counts are at least 14 px (${width})`, async () => {
      const sizes = await page.locator('.inbox-tab__count, .inbox-focus *').evaluateAll(nodes => nodes.filter(node => node.textContent?.trim() && (node as HTMLElement).offsetHeight)
        .map(node => [node.textContent!.trim(), parseFloat(getComputedStyle(node).fontSize)] as const));
      assert.ok(sizes.length >= 3, JSON.stringify(sizes));
      assert.deepEqual(sizes.filter(([, size]) => size < 14), []);
    });
    await page.context().close();

    // Line 9: the Done header says what the tab counts.
    page = await open(width, height, '/inbox?tab=done');
    await page.locator('.done-row').first().waitFor();
    await page.locator('[data-tab="done"] .inbox-tab__count').waitFor();
    await capture(page, `done-${width}`);
    await check(`line 9: the Done line names the tab's count (${width})`, async () => {
      const tab = (await page.locator('[data-tab="done"] .inbox-tab__count').innerText()).trim();
      assert.equal(tab, '1');
      assert.equal((await headerLine(page)), 'Finished work · 1 unread, the number on Done');
    });
    await page.context().close();
  }
  await check('no page error', async () => assert.deepEqual(errors, []));
} finally {
  writeFileSync(join(out, `${before ? 'before' : 'after'}-findings.json`), JSON.stringify({ checks, captures, errors }, null, 2));
  console.log(JSON.stringify({ checks, errors }, null, 2));
  await browser.close(); await bench.stop();
}
