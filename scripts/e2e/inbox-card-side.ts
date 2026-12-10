import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright-core';
import { startArtifactContent } from '../../server/artifact-content';
import { deckPageHtml, deckParts } from './question-deck-fixture';
import type { InputRequest, QuestionDocument } from '../../shared/attention';
import type { Ticket, TicketProject } from '../../shared/contracts';

/*
 * #274: a card without a page never shows a large empty right pane. Since PR 269 a text-only card repeated its two
 * context lines in a big "Context" box. The pane keeps its place (one shell, board-ui-design principles 1 and 10)
 * and shows, in this order: the card's ticket (title, state, last agent report, PR links), else "This question has
 * no page" and the context. Text is 14 px or more.
 * #350 (owner, 17 Nov): the asking agent's last message is no longer shown. It was an unrelated chat reply, not the
 * question's material. The "agent" card, whose agent has a readable last message, now shows its own context.
 * #367 (owner, 17 Nov): « When the question on screen has no picture and no page, the right pane is hidden and the
 * question column takes its width. "This question has no page" is never shown. » The "agent" and "bare" cards have no
 * picture, no page, no context block and no ticket: they have no pane, and their question column starts where the
 * ticket card's does and takes the pane's width. The ticket card keeps its ticket pane.
 * At 900 and 390 px the pane is hidden, as before, and the question column is readable.
 * node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/inbox-card-side.ts --no-write -- --out <directory>
 */
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Run through scripts/chat-bench/run.ts.');
const outAt = process.argv.indexOf('--out');
const out = resolve(outAt >= 0 && process.argv[outAt + 1] ? process.argv[outAt + 1] : join(home, 'inbox-card-side'));
mkdirSync(out, { recursive: true });
const { Bench } = await import('../chat-bench/server');
const bench = new Bench(); await bench.start(process.env.CHAT_BENCH_DIST!);

// Synthetic conversations: one with a readable last message, one with none.
const conversation = (key: string, title: string, lines: [string, string][]) => {
  const chat = bench.chat(key, title, 2);
  const rows = lines.map(([role, text], i) => JSON.stringify({ uuid: randomUUID(), sessionId: chat.nativeId, timestamp: new Date(Date.now() - (lines.length - i) * 60_000).toISOString(), cwd: chat.directory,
    type: role, message: { role, content: role === 'assistant' ? [{ type: 'text', text }] : text } }));
  writeFileSync(chat.path, `${rows.join('\n')}\n`);
  return chat;
};
const builder = conversation('side-builder', 'Sample export builder', [['user', 'Sample export builder'], ['assistant', 'Starting on the export retry.']]);
const talker = conversation('side-talker', 'Sample reader agent', [['user', 'Sample reader agent'],
  ['assistant', 'I measured both reading orders on the long sample page. Oldest first keeps the thread; newest first hides the cause.']]);
const quiet = bench.chat('side-quiet', 'Sample quiet agent', 0);
const designer = bench.chat('side-designer', 'Sample designer', 2);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
const content = await startArtifactContent(bench.service.artifacts, bench.service.pages);
Object.assign((bench.service.questionAnswers as any).deps, { managed: () => false, send: async () => ({ state: 'queued', transport: 'native-chat', receiptId: randomUUID(), code: null }) });

const now = new Date().toISOString();
const statuses = ['To do', 'In progress', 'To validate', 'Done'];
const projects: TicketProject[] = [{ id: 'sample:project', title: 'Sample project', number: 1, url: '', statuses, available: true }];
const ticket: Ticket = { id: 'github:I_side61', externalId: 'I_side61', number: 61, title: 'Sample export: retry only the failed batches', body: 'Synthetic.', status: 'Ouvert', source: 'github',
  repository: 'example/sample', url: 'https://github.com/example/sample/issues/61', labels: [], assignees: [], updatedAt: now,
  threadIds: [], issueState: 'open', aliases: [], projects: [{ projectId: 'sample:project', itemId: 'item:61', status: 'To validate' }] } as Ticket;
const github = () => ({ project: { title: 'example/sample', repository: 'example/sample', url: null }, projects, tickets: [ticket],
  statuses, fetchedAt: now, stale: false, repositoryCoverage: { complete: true, projectsComplete: true, total: 1, warning: null } });
bench.service.github.get = bench.service.github.forView = async () => github() as any;

const caller = (chat: { id: string; nativeId: string }) => ({ sessionId: chat.id, parent: chat.nativeId, toolUseId: `synthetic-side-${chat.id}`, attribution: 'confirmed-transcript' as const });
const ask = (chat: { id: string; nativeId: string }, document: QuestionDocument) => bench.service.attention.ask(caller(chat), { requestId: randomUUID(), document });
const textCard = (title: string): QuestionDocument => ({ schema: 'board.question/1', format: 'choose', purpose: 'decision', subject: 'other', title, ask: `${title}?`,
  comesFrom: 'Goal: the sample export never loses a finished batch.', standsNow: 'Part: the retry order of the export.', accepts: { text: true },
  options: [{ id: 'a', label: 'Oldest first' }, { id: 'b', label: 'Newest first' }] });

// The ticket card: asked while the builder works on #61; the builder then ends with a report and a PR.
const actor = { kind: 'agent' as const, sessionId: builder.id, ref: 'synthetic board_work call' };
const started = bench.service.work.mutate({ action: 'start', requestId: randomUUID(), assignmentId: randomUUID(), expectedRevision: 0, ticket: ticket.id, role: 'implementer' } as never, actor, ticket).assignment;
const ticketCard = ask(builder, { ...textCard('Retry the oldest batch first'),
  ticket: { mode: 'design', subject: 'sample export', ticket: ticket.id, stakes: 'blocker', goal: 'Retry only failed batches.', answerUse: 'I build the chosen order.' } });
bench.service.work.mutate({ action: 'end', requestId: randomUUID(), assignmentId: started.id, expectedRevision: started.revision,
  result: { summary: 'Retry is built: each finished batch is kept, only failed batches are sent again.', prs: ['https://github.com/example/sample/pull/71'] } } as never, actor, ticket);
const agentCard = ask(talker, textCard('Read the thread oldest first'));
const bareCard = ask(quiet, textCard('Keep the sample filter'));
const deckPage = bench.service.pages.publish({ id: 'side-deck-page', title: 'Synthetic redesign', project: 'master-board', purpose: 'decide', origin: 'work', html: deckPageHtml() } as never, { provider: 'claude', sessionId: designer.nativeId, path: null });
const pageCard = ask(designer, { schema: 'board.question/1', format: 'choose', purpose: 'decision', subject: 'ui', title: 'Synthetic redesign', ask: 'Choose each setting, then send once.',
  comesFrom: 'Goal: a synthetic redesign.', standsNow: `Part: settings. Mock-up: ${bench.base}/artifacts/${deckPage.id}`, accepts: { text: true }, parts: deckParts.slice(0, 3),
  context: [{ type: 'text', md: `[Mock-up](${bench.base}/artifacts/${deckPage.id})` }] });
assert.equal(bench.service.attention.get(ticketCard.id).ticketId, ticket.id, 'the ticket card carries its ticket');

async function open(page: Page, r: InputRequest) { await page.goto(`${bench.base}/inbox/${encodeURIComponent(r.id)}`); await page.locator('.inbox-question').waitFor(); }
const boxes = (page: Page) => page.evaluate(() => {
  const box = (s: string) => { const r = document.querySelector(s)?.getBoundingClientRect(); return r ? [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)] : null; };
  return { question: box('.inbox-document__question'), pane: box('.inbox-document > .inbox-page-pane'), title: document.querySelector('.inbox-question')?.getBoundingClientRect().top ?? null };
});
/** Visible text in the side pane under 14 px, and how much of the pane its content fills. */
const sideFacts = (page: Page) => page.evaluate(() => {
  const pane = document.querySelector<HTMLElement>('.inbox-page-pane--context')!;
  const small = [...pane.querySelectorAll<HTMLElement>('*')].filter(el => el.offsetParent && [...el.childNodes].some(n => n.nodeType === 3 && n.textContent!.trim())
    && parseFloat(getComputedStyle(el).fontSize) < 14).map(el => `${el.className}: ${parseFloat(getComputedStyle(el).fontSize)}`);
  const side = pane.querySelector<HTMLElement>('.inbox-side')!.getBoundingClientRect(), head = pane.querySelector('.inbox-page-pane__head')!.getBoundingClientRect();
  return { kind: pane.dataset.side, text: pane.innerText, small, gap: Math.round(side.top - head.bottom), bg: getComputedStyle(pane).backgroundColor,
    page: getComputedStyle(document.querySelector('.inbox-document__question')!).backgroundColor };
});

let browser: Browser | undefined;
try {
  browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM, args: ['--use-mock-keychain', '--password-store=basic', '--no-first-run', '--no-default-browser-check'] });
  for (const [width, theme] of [[1440, 'light'], [1440, 'dark'], [900, 'light'], [390, 'light']] as const) {
    bench.resetDisplay({ 'master-board:inbox-view': 'list' });
    const context = await browser.newContext({ viewport: { width, height: 900 }, colorScheme: theme });
    await context.addInitScript('globalThis.__name = value => value;');
    await context.addInitScript(({ theme }) => { try { localStorage.setItem('master-board.locale', 'en'); localStorage.setItem('master-board.theme', theme); } catch {} }, { theme });
    const page = await context.newPage(), errors: string[] = []; page.on('pageerror', e => errors.push(e.message));
    const shells: Record<string, Awaited<ReturnType<typeof boxes>>> = {};
    for (const [name, card] of [['ticket', ticketCard], ['agent', agentCard], ['bare', bareCard], ['page', pageCard]] as const) {
      await open(page, card);
      if (width >= 1100 && (name === 'agent' || name === 'bare')) {
        await page.waitForTimeout(400);
        assert.equal(await page.locator('.inbox-document > .inbox-page-pane').count(), 0, `${name}: no picture, no page, no ticket: no right pane (#367)`);
        const body = await page.locator('.inbox-document').innerText();
        assert.doesNotMatch(body, /This question has no page/, `${name}: « This question has no page » is never shown (#367)`);
        assert.equal(body.match(/Goal: the sample export/g)?.length, 1, `${name}: the context line shows once, on the left`);
        assert.doesNotMatch(body, /Oldest first keeps the thread|last message/i, `${name}: never the agent's last message (#350)`);
      }
      if (width >= 1100 && name === 'ticket') {
        const expected = 'ticket';
        await page.waitForFunction(kind => document.querySelector<HTMLElement>('.inbox-page-pane--context')?.dataset.side === kind, expected, { timeout: 15000 });
        await page.waitForTimeout(200);
        const facts = await sideFacts(page);
        assert.deepEqual(facts.small, [], `${name}: no text under 14 px in the pane`);
        assert.ok(facts.gap <= 32, `${name}: the pane's content starts at its top, not in an empty box: ${facts.gap}`);
        assert.equal(facts.bg, facts.page, `${name}: the pane has the question column's tone, not a large grey box`);
        if (name === 'ticket') {
          assert.match(facts.text, /Sample export: retry only the failed batches/); assert.match(facts.text, /To validate/);
          assert.match(facts.text, /Last report/); assert.match(facts.text, /only failed batches are sent again/);
          assert.equal(await page.locator('.inbox-page-pane--context a', { hasText: 'PR 71' }).getAttribute('href'), 'https://github.com/example/sample/pull/71');
          assert.equal(await page.locator('.inbox-page-pane--context', { hasText: 'Open in Work' }).count(), 1);
          assert.doesNotMatch(facts.text, /Goal: the sample export/, 'the pane does not repeat the context lines');
        }
        assert.doesNotMatch(facts.text, /Agent’s last message|Agent's last message/, `${name}: never the agent's last message (#350)`);
      }
      if (name === 'page' && width >= 1100) await page.locator('.inbox-page-pane .pages-frame').waitFor();
      shells[name] = await boxes(page);
      if (width < 1100) {
        assert.equal(await page.locator('.inbox-page-pane--context').isVisible(), false, `${name}: no side pane below 1100 px`);
        const read = await page.evaluate(() => ({ font: parseFloat(getComputedStyle(document.querySelector('.inbox-question')!).fontSize), overflow: document.documentElement.scrollWidth > innerWidth + 1 }));
        assert.ok(read.font >= 20, `${name}: the question is readable: ${read.font}`); assert.equal(read.overflow, false, `${name}: no sideways scroll`);
      }
      await page.screenshot({ path: join(out, `${name}-${theme}-${width}.png`) });
    }
    // One shell for the cards with a pane (ticket, page). The cards with no pane keep the question column's x and y, and
    // the column takes the pane's width (#367). The question itself never moves.
    if (width >= 1100) {
      assert.deepEqual(shells.page.question, shells.ticket.question, 'page: question column moved');
      assert.deepEqual(shells.page.pane, shells.ticket.pane, 'page: right pane moved');
      const [x, y, w] = shells.ticket.question!, paneWidth = shells.ticket.pane![2];
      for (const name of ['agent', 'bare'] as const) {
        assert.deepEqual(shells[name].question!.slice(0, 3), [x, y, w + paneWidth], `${name}: the question column keeps its x and y and takes the pane's width`);
        assert.equal(shells[name].pane, null, `${name}: no right pane`);
        assert.equal(shells[name].title, shells.ticket.title, `${name}: the question moved`);
      }
    }
    assert.deepEqual(errors, []); await context.close();
  }
  console.log(`inbox-card-side: ok · captures in ${out}`);
} finally {
  await browser?.close(); await content.close();
  await bench.stop();
}
