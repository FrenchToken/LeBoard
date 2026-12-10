import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright-core';
import type { Ticket, TicketProject } from '../../shared/contracts';
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_NO_JOBS !== '1')
  throw Error('Use the guarded chat-bench launcher.');
const baseline = process.argv.includes('--baseline');
const out = resolve('.local/e2e/work-page', baseline ? 'before' : 'after');
mkdirSync(out, { recursive: true });
const { Bench } = await import('../chat-bench/server');
const bench = new Bench();
await bench.start(process.env.CHAT_BENCH_DIST!);
const worker = bench.chat('work-page-worker', 'Sample builder', 4);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
bench.service.questionAnswers.notify = () => {};
bench.service.personalAgentAnswers.notify = () => {};
const now = new Date().toISOString();
const statuses = ['Backlog', 'To do', 'In progress', 'To validate', 'Done'];
const projects: TicketProject[] = ['Sample tools', 'Sample garden'].map((title, i) => ({
  id: `sample:${i}`,
  title,
  number: i + 1,
  url: '',
  statuses,
  available: true,
}));
const titles = [
  'Check the sample build',
  'Read the sample specification',
  'Prepare the sample release',
  'Review the sample changes',
  'Record the sample result',
];
const tickets: Ticket[] = Array.from({ length: 10 }, (_, i) => ({
  id: `github:example/sample#${i + 1}`,
  title: titles[i % 5],
  number: i + 1,
  body: 'A synthetic work item.',
  status: statuses[i % 5],
  source: 'github',
  repository: 'example/sample',
  externalId: null,
  url: null,
  labels: [],
  assignees: [],
  updatedAt: now,
  threadIds: [],
  issueState: 'open',
  projects: [{ projectId: projects[Math.floor(i / 5)].id, itemId: `item:${i}`, status: statuses[i % 5] }],
}));
bench.service.github.get = bench.service.github.forView = async () => ({
  project: { title: 'Sample workspace', repository: 'example/sample', url: null },
  projects,
  tickets,
  statuses,
  fetchedAt: now,
  stale: false,
});
bench.service.workBoard.write(
  { action: 'create', requestId: crypto.randomUUID(), title: 'Check the sample plan', domain: 'Personal' },
  bench.service.notes,
);
const assignment = bench.service.work.mutate(
  {
    action: 'start',
    requestId: crypto.randomUUID(),
    assignmentId: crypto.randomUUID(),
    expectedRevision: 0,
    ticket: tickets[1].id,
  },
  { kind: 'agent', sessionId: worker.id, ref: 'Synthetic work declaration' },
  tickets[1],
).assignment;
const question = bench.service.attention.ask(
  { sessionId: worker.id, parent: worker.nativeId, toolUseId: 'toolu_work_page', attribution: 'confirmed-transcript' },
  {
    requestId: crypto.randomUUID(),
    document: {
      schema: 'board.question/1',
      format: 'choose',
      purpose: 'decision',
      title: 'Sample release choice',
      comesFrom: 'Prepare the sample release.',
      standsNow: 'Two sample plans are ready.',
      ask: 'Which sample plan should be used?',
      ticket: {
        mode: 'design',
        subject: 'sample release',
        ticket: tickets[1].id,
        goal: 'Prepare the sample release.',
        answerUse: 'Select the sample plan.',
        competence: 'core:system-design',
      },
      options: [
        { id: 'small', label: 'Small sample' },
        { id: 'large', label: 'Large sample' },
      ],
      accepts: { text: true },
    },
  } as never,
);
assert.equal(question.ticketId, tickets[1].id);
// Stub only the external GitHub transport. Browser actions still use the API and move receipts.
const githubMoves: { id: string; to: string; projectId: string | undefined }[] = [];
bench.service.github.move = async (id, to, expectedFrom, projectId) => {
  const ticket = tickets.find((t) => t.id === id)!,
    member = ticket.projects!.find((p) => p.projectId === projectId)!;
  if (member.status !== expectedFrom)
    return {
      outcome: 'conflict-before-write',
      ticket,
      observedStatus: member.status,
      writtenAt: null,
      readAt: now,
      message: 'Source changed.',
    };
  member.status = to;
  githubMoves.push({ id, to, projectId });
  return { outcome: 'confirmed', ticket, observedStatus: to, writtenAt: now, readAt: now, message: 'Confirmed.' };
};
const errors: string[] = [];
let checks = 0;
async function metrics(page: import('playwright-core').Page) {
  const result = await page.locator('.work-page').evaluate((root) => ({
    selects: root.querySelectorAll('select').length,
    small: [...root.querySelectorAll('*')]
      .filter(
        (el) =>
          el.getClientRects().length &&
          [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent?.trim()) &&
          parseFloat(getComputedStyle(el).fontSize) < 14,
      )
      .map((el) => el.className || el.tagName),
    overflow: document.documentElement.scrollWidth > innerWidth + 1,
  }));
  assert.equal(result.selects, 0, 'no native selects');
  assert.deepEqual(result.small, [], 'no text below 14px');
  assert.equal(result.overflow, false, 'no page overflow');
  checks += 3;
}

const browser = await chromium.launch({
  executablePath: process.env.CHAT_BENCH_CHROMIUM,
  args: ['--use-mock-keychain', '--password-store=basic', '--no-first-run', '--no-default-browser-check'],
});
try {
  for (const shape of ['square', 'soft'])
    for (const theme of ['light', 'dark'] as const)
      for (const width of [1440, 390]) {
        const context = await browser.newContext({ viewport: { width, height: 1000 }, colorScheme: theme });
        await context.addInitScript(
          ({ theme, shape }) => {
            localStorage.setItem('master-board.theme', theme);
            localStorage.setItem('master-board:shape', shape);
            localStorage.setItem('master-board.locale', 'en'); localStorage.setItem('master-board.work.lanes.v1', 'flat'); // #291: plain columns, not project lanes.
          },
          { theme, shape },
        );
        const page = await context.newPage();
        page.setDefaultTimeout(10000);
        page.setDefaultNavigationTimeout(15000);
        page.on('pageerror', (e) => errors.push(e.message));
        page.on('console', (message) => {
          if (message.type() === 'error') errors.push(message.text());
        });
        for (const [name, path] of baseline
          ? [
              ['tickets', '/tickets'],
              ['todos', '/work-board'],
            ]
          : [
              ['board', '/tickets?vue=board'],
              ['agents', '/tickets?vue=agents'],
              ['list', '/tickets?vue=list'],
              ['todos', '/work-board'],
              ['overview', '/tickets?vue=overview'],
              ['ticket', `/tickets/${encodeURIComponent(tickets[1].id)}?projet=sample%3A0`],
            ]) {
          await page.goto(bench.base + path);
          await page.waitForFunction(() => !document.querySelector('.is-booting,.route-loading,.workspace-pending'));
          await page.waitForTimeout(250);
          if (!baseline) {
            await page.locator('.work-page').waitFor();
            await metrics(page);
          }
          await page.screenshot({ path: join(out, `${name}-${shape}-${theme}-${width}.png`) });
          if (!baseline && name === 'todos') {
            // The to-do layout lives in Work's Display panel (15 Nov 2026 redesign).
            await page.locator('[data-control="display"]:visible').click();
            await page.locator('.wp-display').getByRole('radio', { name: 'Board', exact: true }).click();
            await page.keyboard.press('Escape');
            await page.locator('.work-todo-board').waitFor();
            await page.waitForTimeout(250);
            await metrics(page);
            await page.screenshot({ path: join(out, `todos-board-${shape}-${theme}-${width}.png`) });
            await page.locator('[data-control="display"]:visible').click();
            await page.locator('.wp-display').getByRole('radio', { name: 'List', exact: true }).click();
            await page.keyboard.press('Escape');
            await page.locator('.work-todo-board').waitFor({ state: 'hidden' });
          }
        }
        if (!baseline && shape === 'square' && theme === 'dark' && width === 1440) {
          await page.goto(bench.base + '/tickets?vue=board');
          await page.locator('.work-card').first().waitFor();
          assert.deepEqual(
            await page
              .locator('.wp-board > [data-work-column]')
              .evaluateAll((nodes) => nodes.map((n) => n.getAttribute('data-work-column'))),
            ['backlog', 'todo', 'active', 'review'],
          );
          checks++;
          console.log('workflow: display');
          // Card properties hide for this visit only: a reload shows them again.
          await page.locator('[data-control="display"]:visible').click();
          await page.locator('.wp-display').getByRole('button', { name: 'Project', exact: true }).click();
          await page.keyboard.press('Escape');
          assert.equal(await page.locator('.wp-board .wp-prop--proj').count(), 0);
          await page.reload();
          await page.locator('.wp-board .wp-prop--proj').first().waitFor();
          checks++;
          console.log('workflow: drag and undo');
          const card = page.locator(`[data-entry="sample:0::${tickets[0].id}"]`);
          await card.dragTo(page.locator('[data-work-column="active"]'));
          await page.locator('[data-work-column="active"]').locator(`[data-ticket="${tickets[0].id}"]`).waitFor();
          assert.equal(githubMoves.at(-1)?.projectId, 'sample:0');
          assert.equal(githubMoves.at(-1)?.to, 'In progress');
          checks += 2;
          await page.getByRole('button', { name: 'Undo', exact: true }).last().click();
          await page.locator('[data-work-column="backlog"]').locator(`[data-ticket="${tickets[0].id}"]`).waitFor();
          checks++;
          console.log('workflow: project and task');
          // Create a local project and a dated local task through the actual forms.
          // Since #252 the Project picker holds New project, Hide project and Hidden projects; New opens the New popover.
          const picker = page.locator('.wsq-projects');
          await picker.click();
          await page.getByRole('menuitem', { name: 'New project', exact: true }).click();
          await page.getByRole('textbox', { name: 'Project name', exact: true }).fill('Sample move');
          await page.getByRole('button', { name: 'Create project', exact: true }).click();
          await page.waitForURL((url) => url.pathname.startsWith('/projects/'));
          const localId = bench.store.workProjects.snapshot().projects[0].id;
          checks++;
          await page.goto(bench.base + `/tickets?vue=board&projet=${encodeURIComponent(localId)}`);
          await page.locator('.wsq-new .wh-new').click();
          await page.getByRole('textbox', { name: 'Task title', exact: true }).fill('Call the sample agency');
          await page
            .getByLabel('Due date', { exact: true })
            .fill(new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Paris' }).format(new Date()));
          await page.getByRole('button', { name: 'Create task', exact: true }).click();
          await page.locator('.sheet__title', { hasText: 'Call the sample agency' }).waitFor();
          assert.equal(bench.store.tasks().find((task) => task.title === 'Call the sample agency')?.localProjectId, localId);
          checks++;
          await page.getByRole('button', { name: 'Close the detail (Esc)', exact: true }).click();
          await picker.click();
          await page.getByRole('menuitem', { name: 'Hide project', exact: true }).click();
          await page.waitForFunction(() => /All/.test(document.querySelector('.wsq-projects')?.textContent ?? ''));
          assert.equal(bench.store.workProjects.snapshot().hiddenIds.includes(localId), true);
          checks++;
          await page.reload();
          await picker.click();
          await page.getByRole('menuitem', { name: /Hidden projects/ }).click();
          await page.getByRole('menuitem', { name: 'Sample move', exact: true }).click();
          await page.waitForTimeout(500);
          assert.equal(bench.store.workProjects.snapshot().hiddenIds.includes(localId), false);
          checks++;
          await page.goto(bench.base + '/');
          // #478 part 2: the day's calendar items are rows of Today's one list (the second « Today » zone left).
          await page.locator('section.today-day').getByText('Call the sample agency', { exact: true }).first().waitFor();
          checks++;
          await page.goto(bench.base + '/work-board');
          await page.getByRole('textbox', { name: 'New to-do', exact: true }).fill('Read the sample tomorrow');
          await page.getByRole('button', { name: 'Add', exact: true }).click();
          await page.locator('.work-todo__title').first().waitFor();
          assert.ok(bench.service.workBoard.list().some((row) => row.title === 'Read the sample' && row.due));
          checks++;
          console.log('workflow: inline answer');
          // Inline answer uses the same saved native question and receipt.
          await page.goto(bench.base + `/tickets/${encodeURIComponent(tickets[1].id)}?projet=sample%3A0`);
          const q = page.locator(`[data-ticket-question="${question.id}"]`);
          await q.waitFor();
          await q.getByRole('radio', { name: 'Small sample', exact: false }).click();
          await q.getByRole('button', { name: /Send/, exact: false }).click();
          await q.locator('.qreceipt').waitFor();
          assert.equal(bench.service.attention.get(question.id)?.answer?.choice, 'small');
          checks++;
          console.log('workflow: observer');
          // Observer mode keeps all mutation controls out of the page.
          await page.goto(bench.base + '/tickets?observer=1');
          await page.locator('.work-page').waitFor();
          assert.equal(await page.getByRole('button', { name: 'New task', exact: true }).count(), 0);
          assert.equal(await page.locator('.work-card[draggable="true"]').count(), 0);
          checks += 2;
          await page.emulateMedia({ reducedMotion: 'reduce' });
          await page.evaluate(() => {
            (window as any).__transitions = 0;
            const start = document.startViewTransition.bind(document);
            document.startViewTransition = ((...args: any[]) => {
              (window as any).__transitions++;
              return (start as any)(...args);
            }) as any;
          });
          await page.getByRole('radio', { name: 'List', exact: true }).click();
          await page.locator('[data-work-view="list"]').waitFor();
          assert.equal(await page.evaluate(() => (window as any).__transitions), 0);
          checks++;
          projects[1].number = 1;
          await page.goto(bench.base + '/tickets?projet=1&observer=1');
          await page.locator('.work-empty h2').waitFor();
          assert.equal(await page.locator('.work-card').count(), 0);
          checks++;
          projects[1].number = 2;
          bench.service.privateWords.write({ words: [], phrases: ['Hidden sample preview'], allow: [] });
          bench.service.attention.ask(
            {
              sessionId: worker.id,
              parent: worker.nativeId,
              toolUseId: 'toolu_private_preview',
              attribution: 'confirmed-transcript',
            },
            {
              requestId: crypto.randomUUID(),
              document: {
                schema: 'board.question/1',
                format: 'open',
                purpose: 'decision',
                title: 'Hidden sample preview',
                ask: 'Use the sample plan?',
                accepts: { text: true },
                ticket: {
                  mode: 'design',
                  subject: 'sample release',
                  ticket: tickets[1].id,
                  goal: 'Prepare the sample release.',
                  answerUse: 'Select the sample plan.',
                  competence: 'core:system-design',
                },
              },
            } as never,
          );
          bench.service.workView.invalidate();
          bench.service.workspaceView.invalidate();
          await page.goto(bench.base + '/tickets?vue=board&observer=1');
          // Since #252 a card that waits for the owner shows an orange edge, not the question text.
          await page.locator('.wp-card.has-you').first().waitFor();
          assert.equal((await page.locator('.work-page').innerText()).includes('Hidden sample preview'), false);
          checks++;
        }
        await context.close();
      }
  assert.deepEqual(errors, []);
  console.log(`PASS work-page: ${checks} checks, 8 combinations, ${baseline ? 16 : 56} screenshots, zero page errors`);
} finally {
  await browser.close();
  await bench.stop();
}
