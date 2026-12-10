import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright-core';
import type { Ticket } from '../../shared/contracts';
import { GithubSource } from '../../server/github';
import { FakeGithub } from '../../tests/fake-github';
import { ticketDocument } from '../ticket-question.mjs';

/* #374: on a work item page, every agent name opens that agent's conversation on the Board: the Agents property row and
 * « Agents on this item », active and finished. A Claude Code sub-agent (`claude:<parent>:agent:<id>`) opens its own
 * transcript view. Synthetic data in the launcher's temporary HOME; GitHub is the fake from tests/fake-github.ts.
 * node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/work-item-374.ts --no-write -- --out <dir>
 * --before: the base build, captures only (no new assertions).
 */
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_DATA_DIR !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') {
  throw Error('Use the guarded chat-bench launcher with its temporary home.');
}
const arg = (name: string) => { const at = process.argv.indexOf(name); return at < 0 ? null : process.argv[at + 1]; };
const before = process.argv.includes('--before');
const out = resolve(arg('--out') ?? '.local/e2e/work-item-374');
const prefix = before ? 'before' : 'after';
mkdirSync(out, { recursive: true });

const { Bench } = await import('../chat-bench/server');
const bench = new Bench();
bench.config = { sessionRoots: [], personal: { agentsEnabled: false, liveRoles: [], reader: { enabled: false } }, projects: [] } as never;
await bench.start(process.env.CHAT_BENCH_DIST!);
const coordinator = bench.chat('sample-coordinator', 'Sample coordinator', 4);
const reviewer = bench.chat('sample-reviewer', 'Sample reviewer', 2);
// Two in-process sub-agents of the coordinator, with the native transcripts the Board reads (#294).
const at = new Date().toISOString();
const children = [
  { id: 'a1b2c3d4e5f6', title: 'Build the sample thread', model: 'claude-opus-5-5' },
  { id: 'b2c3d4e5f6a7', title: 'Check the sample captures', model: 'claude-sonnet-4-6' },
];
const subFolder = join(home, '.claude/projects/synthetic', coordinator.nativeId, 'subagents');
mkdirSync(subFolder, { recursive: true });
for (const child of children) {
  const rows = [
    { type: 'user', sessionId: coordinator.nativeId, agentId: child.id, isSidechain: true, cwd: bench.directory, timestamp: at, uuid: randomUUID(),
      message: { role: 'user', content: `You are a sample builder. ${child.title}.` } },
    { type: 'assistant', sessionId: coordinator.nativeId, agentId: child.id, isSidechain: true, cwd: bench.directory, timestamp: at, uuid: randomUUID(),
      message: { role: 'assistant', model: child.model, content: [{ type: 'text', text: `SUBAGENT-REPLY-${child.id}: the sample work is in.` }] } },
  ];
  writeFileSync(join(subFolder, `agent-${child.id}.jsonl`), rows.map(row => JSON.stringify(row)).join('\n') + '\n');
  writeFileSync(join(subFolder, `agent-${child.id}.meta.json`), JSON.stringify({ description: child.title, toolUseId: `toolu_${child.id}`, spawnDepth: 1 }));
}
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
assert.notEqual(new URL(bench.base).port, '47831', 'never the real Board');

const gh = new FakeGithub('tester', 'example/sample');
const board = gh.project('Sample board');
const issue = gh.issue(374, 'open', 'Sample ticket: agents talk on the ticket', 'A sample spec.\n\n## Problem\n\nThe sample agents cannot be opened from the ticket.\n');
gh.member(board, issue, 'In progress');
const ghDir = join(home, 'github-fake');
mkdirSync(ghDir, { recursive: true });
const source = new GithubSource({ home: ghDir, dataDir: ghDir, demo: false, port: 1, config: { sessionRoots: [], github: { owner: gh.owner, repository: gh.repository, project: board.number } } } as never, gh.run);
const github = bench.service.github as unknown as Record<string, unknown>;
github.get = (refresh?: boolean) => source.get(refresh);
github.forView = (refresh?: boolean) => source.get(refresh);
await source.get(true);

const ticket = { id: 'github:I_374', title: issue.title, number: 374, repository: 'example/sample' } as Ticket;
// Every gh call of the Board (status comment, thread copies) goes to the fake; nothing reaches GitHub.
github.run = gh.run;
const service = bench.service as unknown as {
  applyNativeWorkCall?: (caller: unknown, input: unknown) => Promise<unknown>;
  attention: { ask: (caller: unknown, input: unknown) => { id: string; revision: number; contentHash: string; ticketId?: string | null }; answer: (id: string, input: unknown) => unknown };
  ticketSync: { sync: () => Promise<void> };
};
const caller = { sessionId: coordinator.id, parent: coordinator.nativeId, toolUseId: 'toolu_sample_parent', attribution: 'confirmed-transcript' as const };
const childIds = children.map(child => `claude:${coordinator.nativeId}:agent:${child.id}`);
const comment = (who: typeof caller, kind: 'spec' | 'progress' | 'message', text: string, to?: string) =>
  service.applyNativeWorkCall!(who, { action: 'comment', requestId: randomUUID(), ticket: 'example/sample#374', kind, text, ...(to ? { to } : {}) });
// #374, before the start: a spec note on the thread.
if (!before) await comment(caller, 'spec', 'Sample spec note: the thread lists every step of the sample work.');
// The coordinator holds the ticket and declares its two sub-agents through the real delegation path (#294).
await bench.service.mutateNativeWork(caller, { action: 'start', requestId: randomUUID(), assignmentId: randomUUID(), expectedRevision: 0, ticket: ticket.id, role: 'coordinator' });
const started = [];
for (const [i, childId] of childIds.entries())
  started.push(await bench.service.mutateNativeWork(caller, { action: 'start', requestId: randomUUID(), assignmentId: randomUUID(), expectedRevision: 0, ticket: ticket.id,
    role: i === 0 ? 'implementer' : 'reviewer', sessionId: childId }));
const childCaller = { ...caller, sessionId: childIds[0], toolUseId: 'toolu_sample_child' };
const CARD_ASK = 'Sample question: a grid or a list for the sample page?';
const SECRET_ASK = 'Sample private question with words that never leave the card.';
if (!before) {
  // The card path: two cards name the ticket; the Board copies them, and his answer, by itself.
  bench.service.work.observeTickets((await bench.service.snapshot()).tickets);
  const ask = (text: string, extra: Record<string, unknown> = {}) => service.attention.ask(caller, { requestId: randomUUID(), document: ticketDocument({ stakes: 'blocker', mode: 'design',
    subject: 'sample', title: text.split(':')[0], goal: 'A sample goal.', answerUse: 'Apply the answer.', ask: text, ticket: 'example/sample#374', learning: 'none', ...extra }) });
  const card = ask(CARD_ASK);
  assert.equal(card.ticketId, ticket.id, 'the card names the ticket');
  service.attention.answer(card.id, { requestId: randomUUID(), revision: card.revision, contentHash: card.contentHash, route: 'tool-response', text: 'A grid, with the sample rows.' });
  ask(SECRET_ASK, { private: true });
  await comment(childCaller, 'progress', 'Sample progress: half of the sample rows are in.');
  await comment(caller, 'message', 'Sample message: please check the second sample test.', childIds[0]);
}
// The second sub-agent finished; a reviewer conversation finished too. Their end summaries close the thread.
await bench.service.mutateNativeWork(caller, { action: 'end', requestId: randomUUID(), assignmentId: started[1].assignment.id, expectedRevision: started[1].assignment.revision,
  endReason: 'completed', result: { summary: 'Synthetic captures checked.', prs: [] } });
const review = bench.service.work.mutate({ action: 'start', requestId: randomUUID(), assignmentId: randomUUID(), expectedRevision: 0, ticket: ticket.id, role: 'reviewer' },
  { kind: 'agent', sessionId: reviewer.id, ref: 'Synthetic start' }, ticket).assignment;
bench.service.work.mutate({ action: 'end', requestId: randomUUID(), assignmentId: review.id, expectedRevision: review.revision, endReason: 'completed', result: { summary: 'Synthetic review done.', prs: [] } },
  { kind: 'agent', sessionId: reviewer.id, ref: 'Synthetic end' }, ticket);
const threadComments = () => gh.comments.filter(c => c.body.includes('<!-- master-board:thread '));
if (!before) {
  // The GitHub copy: one comment per entry with its marker; a second pass posts nothing more.
  await service.ticketSync.sync();
  const first = threadComments().map(c => c.id);
  await service.ticketSync.sync();
  assert.deepEqual(threadComments().map(c => c.id), first, 'a second pass posts nothing more');
  assert.equal(first.length, 5, 'spec, two questions, progress and message: one comment each');
  assert.ok(gh.comments.some(c => c.body.includes('<!-- master-board:status -->')), 'the status comment stays');
  const secret = threadComments().find(c => c.body.includes('Private question'))!;
  assert.ok(!secret.body.includes('never leave the card'), 'a private card is copied without its text');
  assert.ok(gh.comments.every(c => !c.body.includes('never leave the card')), 'no GitHub comment, the status comment included, carries the private card text');
  assert.match(threadComments().find(c => c.body.includes(CARD_ASK))!.body, /Answer from Owner[\s\S]*A grid, with the sample rows\./);
}

const errors: string[] = [];
const checks: string[] = [];
const captures: string[] = [];
let current: Page | null = null;
const itemUrl = `${bench.base}/work/item/${encodeURIComponent(ticket.id)}`;
async function open(browser: Browser, { width = 1440, theme = 'light' as 'light' | 'dark' } = {}) {
  bench.service.displayPreferences.write({ values: { 'master-board.theme': theme } });
  const ctx = await browser.newContext({ viewport: { width, height: width === 390 ? 844 : 1000 }, colorScheme: theme, deviceScaleFactor: 2 });
  await ctx.addInitScript(() => {
    localStorage.setItem('master-board.locale', 'en');
    localStorage.setItem('master-board.work-item.finished-agents', 'open');
  });
  const page = await ctx.newPage();
  current = page;
  page.on('pageerror', error => errors.push(error.message));
  return page;
}
async function shot(page: Page, name: string, target?: string) {
  const file = join(out, `${prefix}-${name}.png`);
  if (target) await page.locator(target).first().screenshot({ path: file });
  else await page.screenshot({ path: file, fullPage: true });
  captures.push(file);
}
const row = (page: Page) => page.locator('[data-prop="agent"] dd');
const section = (page: Page) => page.locator('[data-section="agents"]').first();
const ready = async (page: Page) => {
  await page.goto(itemUrl);
  await row(page).locator('.doc-agent').nth(2).waitFor();
  await page.locator('.doc-act').nth(3).waitFor();
  await page.waitForTimeout(500);
};

const browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM,
  args: ['--use-mock-keychain', '--password-store=basic', '--no-first-run', '--no-default-browser-check'] });
try {
  for (const width of [1440, 390]) for (const theme of ['light', 'dark'] as const) {
    const page = await open(browser, { width, theme });
    await ready(page);
    const tag = `${width}-${theme}`;
    await shot(page, `${tag}-page`);
    await shot(page, `${tag}-props`, '.doc-props');
    await section(page).scrollIntoViewIfNeeded();
    await shot(page, `${tag}-agents-on`, '[data-section="agents"]');
    if (!before) {
      // Every name is a link with a target at least 28 px high, in both places, active and finished.
      for (const where of [row(page).locator('.doc-agent'), page.locator('.doc-act')]) {
        const count = await where.count();
        for (let i = 0; i < count; i += 1) {
          const link = where.nth(i).locator('a.doc-agent-link');
          assert.equal(await link.count(), 1, `${tag}: agent ${i} has one link`);
          const box = (await link.boundingBox())!;
          assert.ok(box.height >= 28, `${tag}: the link is at least 28 px high (${box.height})`);
        }
      }
      // Hover and focus show a state.
      const first = row(page).locator('a.doc-agent-link').first();
      const rest = await first.evaluate(element => getComputedStyle(element).backgroundColor);
      await first.hover();
      await page.waitForTimeout(150);
      assert.notEqual(await first.evaluate(element => getComputedStyle(element).backgroundColor), rest, `${tag}: hover tone`);
      await shot(page, `${tag}-hover`, '.doc-props');
      await first.focus();
      await page.keyboard.press('Shift+Tab');
      await page.keyboard.press('Tab');
      assert.notEqual(await first.evaluate(element => getComputedStyle(element).boxShadow), 'none', `${tag}: focus ring`);
    }
    await page.context().close();
  }
  if (!before) checks.push('1440 and 390 px, light and dark: every agent name in the Agents row and in « Agents on this item » is one link, at least 28 px high, with a hover tone and a focus ring');

  if (!before) {
    const page = await open(browser);
    await ready(page);
    // The row: the coordinator, the active sub-agent; the finished sub-agent and reviewer under the open fold.
    const href = (sessionId: string) => `/agents/${encodeURIComponent(sessionId)}`;
    const expectLink = async (scope: ReturnType<typeof row>, sessionId: string) =>
      assert.equal(await scope.locator(`[data-agent-session="${sessionId}"] a.doc-agent-link`).first().getAttribute('href'), href(sessionId), `${sessionId} links to its own page`);
    for (const scope of [row(page), section(page)])
      for (const id of [coordinator.id, childIds[0], childIds[1], reviewer.id]) await expectLink(scope, id);
    checks.push('the row and the list link the coordinator, the active and the finished sub-agent and the finished reviewer each to its own /agents page');

    // A click on the active sub-agent in the row opens its transcript, read-only.
    await row(page).locator(`[data-agent-session="${childIds[0]}"] a.doc-agent-link`).click();
    await page.waitForURL(url => decodeURIComponent(url.pathname) === `/agents/${childIds[0]}`);
    await page.getByText(`SUBAGENT-REPLY-${children[0].id}`).first().waitFor();
    assert.equal(await page.locator('textarea:visible').count(), 0, 'a sub-agent conversation has no composer');
    await shot(page, '1440-light-subagent-opened');
    checks.push('a click on a sub-agent name in the Agents row opens its own transcript view, with no composer');

    // A finished sub-agent in « Agents on this item » opens the same way.
    await page.goBack();
    await ready(page);
    await section(page).locator(`[data-agent-session="${childIds[1]}"] a.doc-agent-link`).click();
    await page.waitForURL(url => decodeURIComponent(url.pathname) === `/agents/${childIds[1]}`);
    await page.getByText(`SUBAGENT-REPLY-${children[1].id}`).first().waitFor();
    checks.push('a click on the finished sub-agent in « Agents on this item » opens its transcript');

    // A main conversation opens its chat.
    await page.goBack();
    await ready(page);
    await section(page).locator(`[data-agent-session="${reviewer.id}"] a.doc-agent-link`).click();
    await page.waitForURL(url => decodeURIComponent(url.pathname) === `/agents/${reviewer.id}`);
    await page.getByText('LAST-MESSAGE-sample-reviewer').first().waitFor();
    checks.push('a click on the finished reviewer opens its chat on the Board');
    await page.context().close();
  }
  if (!before) {
    const thread = (page: Page) => page.locator('[data-section="thread"]');
    const kinds = ['spec', 'question', 'question', 'progress', 'message', 'end', 'end'];
    for (const width of [1440, 390]) for (const theme of ['light', 'dark'] as const) {
      const page = await open(browser, { width, theme });
      await ready(page);
      const tag = `${width}-${theme}`;
      await thread(page).locator('.doc-thread__e').nth(kinds.length - 1).waitFor();
      assert.deepEqual(await thread(page).locator('.doc-thread__e').evaluateAll(rows => rows.map(row => row.getAttribute('data-thread-kind'))), kinds, `${tag}: time order, the end last`);
      const text = await thread(page).innerText();
      assert.ok(text.includes(CARD_ASK) && text.includes('A grid, with the sample rows.'), `${tag}: the card and his answer`);
      assert.ok(!text.includes('never leave the card'), `${tag}: a private card shows no text`);
      assert.match(text, /Private question/);
      assert.match(await thread(page).locator('[data-thread-kind="message"]').innerText(), /to Build the sample thread/);
      // The thread sits under the body, before the to-dos and the other sections.
      const order = await page.locator('.doc-body, [data-section]').evaluateAll(nodes => nodes.map(node => node.getAttribute('data-section') ?? 'body'));
      assert.equal(order[order.indexOf('body') + 1], 'thread', `${tag}: under the body`);
      if (width === 390) {
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `${tag}: no sideways scroll`);
        const smallest = await thread(page).evaluate(node => Math.min(...[...node.querySelectorAll<HTMLElement>('*')].filter(e => e.childNodes.length && [...e.childNodes].some(c => c.nodeType === 3 && c.textContent!.trim())).map(e => parseFloat(getComputedStyle(e).fontSize))));
        assert.ok(smallest >= 14, `${tag}: text at least 14 px (${smallest})`);
      }
      // A tall window, so the capture holds the whole thread at the same width.
      await page.setViewportSize({ width, height: 2400 });
      await page.waitForTimeout(200);
      await thread(page).scrollIntoViewIfNeeded();
      await shot(page, `${tag}-thread`, '[data-section="thread"]');
      await page.context().close();
    }
    checks.push('1440 and 390 px, light and dark: « Ticket thread » under the body, in time order: spec, card with his answer, private card without text, progress, message to an agent, the ends last; no sideways scroll and text ≥ 14 px at 390');

    // A new progress line shows within one refresh, and goes to GitHub as one comment.
    const page = await open(browser);
    await ready(page);
    await page.locator('[data-thread-kind="end"]').first().waitFor();
    await comment(childCaller, 'progress', 'Sample progress: all of the sample rows are in.');
    await page.getByText('all of the sample rows are in').waitFor({ timeout: 20_000 });
    await service.ticketSync.sync();
    assert.equal(threadComments().length, 6, 'the new line is one more comment');
    checks.push('a progress line written while the page is open shows within one refresh, and is one more GitHub comment; two sync passes never double a comment');
    // The author's name opens its conversation, as in the Agents row.
    assert.equal(await page.locator('[data-thread-kind="progress"] a.doc-agent-link').first().getAttribute('href'), `/agents/${encodeURIComponent(childIds[0])}`);
    await page.context().close();
    writeFileSync(join(out, 'github-comments.json'), JSON.stringify(gh.comments, null, 2));
  }
  assert.deepEqual(errors, [], 'no page error');
  writeFileSync(join(out, `${prefix}-findings.json`), JSON.stringify({ result: 'pass', checks, captures }, null, 2));
  console.log(JSON.stringify({ result: 'pass', checks, captures: captures.length }, null, 2));
} catch (error) {
  await current?.screenshot({ path: join(out, `${prefix}-failure.png`), fullPage: true }).catch(() => undefined);
  console.error(JSON.stringify({ result: 'fail', checks, errors }, null, 2));
  throw error;
} finally {
  await browser.close();
}
process.exit(0);
