import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium } from 'playwright-core';
import { addDays, parisDayOf } from '../../shared/work-board';
import type { QuestionDocument } from '../../shared/attention';

/* #598: immediate delete (× on hover/focus/touch + right-click › « Supprimer ») on Inbox cards and tasks,
 * with 6 s Undo toast, soft-delete persistence, and board_mailbox closure notification for the asking agent.
 * Run via:
 *   node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/delete-items-598.ts --no-write
 */
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_DATA_DIR !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') {
  throw Error('Run through scripts/chat-bench/run.ts.');
}
const outAt = process.argv.indexOf('--out');
const out = resolve(outAt < 0 ? '.local/pr-shots-598/after' : process.argv[outAt + 1]);
mkdirSync(out, { recursive: true });

const { Bench } = await import('../chat-bench/server');
const bench = new Bench();
bench.config = { sessionRoots: [], personal: { agentsEnabled: false, liveRoles: [], reader: { enabled: false } }, projects: [] } as never;
await bench.start(process.env.CHAT_BENCH_DIST!);
const worker = bench.chat('delete-items-598', 'Design worker', 4);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
bench.service.github.get = bench.service.github.forView = async () => ({
  project: { title: 'Sample workspace', repository: 'example/sample', url: null },
  projects: [], tickets: [], statuses: [], fetchedAt: new Date().toISOString(), stale: false,
});

const caller = { sessionId: worker.id, parent: worker.nativeId, toolUseId: 'synthetic-598', attribution: 'confirmed-transcript' as const };
const ask = (title: string, question: string) => bench.service.attention.ask(caller, {
  requestId: randomUUID(),
  document: {
    schema: 'board.question/1', format: 'choose', purpose: 'decision', title, ask: question,
    comesFrom: 'Goal: verify item deletion.', standsNow: 'Synthetic bench fixture.',
    accepts: { text: true }, options: [{ id: 'yes', label: 'Yes' }, { id: 'no', label: 'No' }],
  } satisfies QuestionDocument,
});
const q1 = ask('Archive old draft notes', 'Should we archive the old draft notes from last sprint?');
const q2 = ask('Keep compact sidebar labels', 'Keep the compact sidebar labels on narrow screens?');

const today = parisDayOf(new Date());
const project = bench.service.store.workProjects.create('Field study', 'Synthetic project for #598 screenshots.');
const todoToday = bench.service.workBoard.write({ action: 'create', requestId: randomUUID(), title: 'Write the weekly summary', due: today, projectId: project.id }, bench.service.notes);
const todoTomorrow = bench.service.workBoard.write({ action: 'create', requestId: randomUUID(), title: 'Compare the two sample quotes', due: addDays(today, 1), projectId: project.id }, bench.service.notes);
const localTask = bench.service.store.createTask('Prepare local field checklist', 'Local project task', { localProjectId: project.id, due: today });

const errors: string[] = [];
const browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM, headless: true });
try {
  // Desktop pass at 1291x900 (French locale, matching before shots).
  const context = await browser.newContext({ viewport: { width: 1291, height: 900 } });
  await context.addInitScript(() => {
    try { localStorage.setItem('master-board.locale', 'fr'); } catch {}
  });
  const page = await context.newPage();
  page.on('pageerror', err => errors.push(`pageerror: ${err.message}`));
  page.on('console', msg => { if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`); });

  // 1. Inbox card view: capture AFTER shot + verify × hover visibility, delete, Undo, and asker mailbox closure.
  await page.goto(`${bench.base}/inbox`);
  const card = page.locator('.inbox-document').first();
  await card.waitFor({ timeout: 10000 });
  const cardDelBtn = card.locator('[data-delete-item="card"]');
  assert.equal(await cardDelBtn.evaluate(el => getComputedStyle(el).opacity), '0', 'card × hidden at rest');
  const boxBeforeHover = await card.boundingBox();
  await card.hover();
  await page.waitForTimeout(160);
  assert.equal(await cardDelBtn.evaluate(el => getComputedStyle(el).opacity), '1', 'card × visible on hover');
  assert.deepEqual(await card.boundingBox(), boxBeforeHover, 'hovering card causes zero layout shift');
  await page.screenshot({ path: resolve(out, 'inbox-card-1291.png') });

  // Capture Inbox list split view AFTER shot before deleting.
  await page.getByRole('radio', { name: 'Liste' }).click();
  const firstRow = page.locator('.qrow').first();
  await firstRow.waitFor({ timeout: 10000 });
  await firstRow.hover();
  await page.waitForTimeout(160);
  assert.equal(await firstRow.locator('[data-delete-item="card"]').evaluate(el => getComputedStyle(el).opacity), '1', 'list row × visible on hover');
  await page.screenshot({ path: resolve(out, 'inbox-list-1291.png') });

  // Click × on first card in Inbox list -> disappears + Undo toast shown.
  const firstId = (await firstRow.getAttribute('data-request'))!;
  assert.ok(firstId === q1.id || firstId === q2.id);
  await firstRow.locator('[data-delete-item="card"]').click();
  await page.locator(`.qrow[data-request="${firstId}"]`).waitFor({ state: 'detached', timeout: 6000 });
  const undoBtn = page.locator('.toasts').getByRole('button', { name: 'Annuler' }).last();
  await undoBtn.waitFor({ timeout: 4000 });
  await page.screenshot({ path: resolve(out, 'undo-toast-1291.png') });

  // Verify Undo restores the card cleanly.
  await undoBtn.click();
  await page.locator(`.qrow[data-request="${firstId}"]`).waitFor({ timeout: 6000 });
  const afterUndoCard = bench.service.attention.get(firstId)!;
  assert.equal(afterUndoCard.disposition?.deletedAt ?? null, null, 'undo cleared deletedAt');
  assert.equal(afterUndoCard.closed, null, 'undo reopened card');

  // Now delete the card via right-click › « Supprimer » and verify asker sees closure in board_mailbox (NOT as answer).
  const rowAgain = page.locator(`.qrow[data-request="${firstId}"]`);
  await rowAgain.click({ button: 'right', position: { x: 40, y: 18 } });
  await page.locator('.todo-menu').getByRole('menuitem', { name: 'Supprimer' }).click();
  await page.locator(`.qrow[data-request="${firstId}"]`).waitFor({ state: 'detached', timeout: 6000 });

  const persisted = bench.service.attention.get(firstId);
  assert.ok(persisted, 'deleted card kept on disk');
  assert.equal(persisted!.answer, null, 'deleted card is not answered');
  assert.equal(persisted!.closed?.by, 'user-deleted', 'closed by user-deleted');
  const mail = bench.service.attention.mailbox({ sessionId: worker.id, parent: worker.nativeId });
  assert.equal(mail.unread.length, 0, 'mailbox unread has no answer');
  assert.equal(mail.unsettled.length, 0, 'mailbox unsettled has no answer');
  assert.equal(mail.closed?.length, 1, 'asker sees deleted card in mailbox.closed');
  assert.equal(mail.closed![0].questionId, firstId);
  assert.equal(mail.closed![0].closedBy, 'user-deleted');
  assert.equal(mail.closed![0].reason, 'supprimée par Owner');

  // #612: opening a deleted card in « Supprimées » shows « Restaurer » immediately outside « Détails ».
  await page.goto(`${bench.base}/inbox?tab=deleted`);
  const delCardRow = page.locator(`.qrow[data-request="${firstId}"] .qrow__title`);
  if (await delCardRow.waitFor({ timeout: 4000 }).then(() => true, () => false)) await delCardRow.click();
  const openedDeleted = page.locator(`.inbox-document[data-question="${firstId}"]`);
  await openedDeleted.waitFor({ timeout: 10000 });
  assert.equal(await openedDeleted.locator('.qdispose--restore').isVisible(), true, 'Restaurer visible immediately on opened deleted card');
  assert.equal(await openedDeleted.locator('details .qdispose--restore').count(), 0, 'Restaurer sits outside Détails');

  // 2. Work board / To-dos: capture AFTER shot + test right-click › « Supprimer » + Undo.
  await page.goto(`${bench.base}/work-board`);
  const workRow = page.locator(`.wt-row[data-request-id="${todoTomorrow.id}"]`);
  await workRow.waitFor({ timeout: 10000 });
  const workDelBtn = workRow.locator('[data-delete-item="task"]');
  assert.equal(await workDelBtn.evaluate(el => getComputedStyle(el).opacity), '0', 'work row × hidden at rest');
  const workRowBox = await workRow.boundingBox();
  await workRow.hover();
  await page.waitForTimeout(160);
  assert.equal(await workDelBtn.evaluate(el => getComputedStyle(el).opacity), '1', 'work row × visible on hover');
  assert.deepEqual(await workRow.boundingBox(), workRowBox, 'hovering work row causes zero layout shift');
  await page.screenshot({ path: resolve(out, 'work-1291.png') });

  await workRow.click({ button: 'right', position: { x: 80, y: 18 } });
  await page.locator('.todo-menu').getByRole('menuitem', { name: 'Supprimer' }).click();
  await workRow.waitFor({ state: 'detached', timeout: 6000 });
  assert.ok(!bench.service.workBoard.list().some(r => r.id === todoTomorrow.id), 'deleted todo hidden from active list');
  assert.ok(bench.service.workBoard.all().find(r => r.id === todoTomorrow.id)?.deleted?.at, 'deleted todo kept on disk');
  const todoLog = bench.service.workBoard.db.prepare('SELECT action FROM work_board_task_log WHERE task_id=?').all(todoTomorrow.id) as { action: string }[];
  assert.ok(todoLog.some(e => e.action === 'delete'), 'todo delete logged');

  await page.locator('.toasts').getByRole('button', { name: 'Annuler' }).last().click();
  await workRow.waitFor({ timeout: 6000 });
  assert.ok(bench.service.workBoard.list().some(r => r.id === todoTomorrow.id), 'undo restored todo');

  // 3. Project Home tasks (includes both todo:* and local:* project task): capture AFTER shots + right-click delete local:* task + Undo.
  await page.goto(`${bench.base}/projects/${project.slug}`);
  await page.locator('.ph-tab[data-tab="work"], .ph-task').first().waitFor({ timeout: 10000 });
  if (await page.locator('.ph-tab[data-tab="work"]:not(.is-on)').count()) await page.locator('.ph-tab[data-tab="work"]').click();
  const firstProjTask = page.locator('.ph-task').first();
  await firstProjTask.waitFor({ timeout: 10000 });
  await firstProjTask.hover();
  await page.waitForTimeout(160);
  await page.screenshot({ path: resolve(out, 'project-1291.png') });

  const localRow = page.locator(`.ph-task[data-task-id="${localTask.id}"]`);
  await localRow.waitFor({ timeout: 10000 });
  await localRow.click({ button: 'right', position: { x: 80, y: 18 } });
  const ctxMenu = page.locator('.todo-menu');
  await ctxMenu.waitFor({ timeout: 4000 });
  await page.screenshot({ path: resolve(out, 'project-context-menu-1291.png') });
  await ctxMenu.getByRole('menuitem', { name: 'Supprimer' }).click();
  await localRow.waitFor({ state: 'detached', timeout: 6000 });
  assert.ok(!bench.service.store.tasks().some(t => t.id === localTask.id), 'deleted local task hidden');
  const rawLocal = bench.service.store.db.prepare('SELECT status FROM local_tasks WHERE id=?').get(localTask.id) as { status: string } | undefined;
  assert.equal(rawLocal?.status, 'deleted', 'local task kept on disk with status deleted');
  assert.equal(bench.service.store.taskLog(localTask.id)[0]?.action, 'delete', 'local task delete logged');

  await page.locator('.toasts').getByRole('button', { name: 'Annuler' }).last().click();
  await localRow.waitFor({ timeout: 6000 });
  assert.ok(bench.service.store.tasks().some(t => t.id === localTask.id), 'undo restored local task');

  // 4. Today view: capture AFTER shot + verify × on Today task row + Undo.
  await page.goto(`${bench.base}/`);
  const todayRow = page.locator(`[data-today-left] .work-request[data-request-id="${todoToday.id}"]`);
  await todayRow.waitFor({ timeout: 10000 });
  await todayRow.hover();
  await page.waitForTimeout(160);
  assert.equal(await todayRow.locator('[data-delete-item="task"]').evaluate(el => getComputedStyle(el).opacity), '1', 'Today task × visible on hover');
  await page.screenshot({ path: resolve(out, 'today-1291.png') });

  await todayRow.locator('[data-delete-item="task"]').click();
  await todayRow.waitFor({ state: 'detached', timeout: 6000 });
  await page.locator('.toasts').getByRole('button', { name: 'Annuler' }).last().click();
  await todayRow.waitFor({ timeout: 6000 });

  // 5. Observer mode: no delete × buttons rendered.
  await page.goto(`${bench.base}/work-board?observer=1`);
  await page.locator('.wt-row').first().waitFor({ timeout: 10000 });
  assert.equal(await page.locator('[data-delete-item]').count(), 0, 'observer sees no delete buttons on Work');
  await page.goto(`${bench.base}/inbox?observer=1`);
  await page.locator('.inbox-document, .qrow').first().waitFor({ timeout: 10000 });
  assert.equal(await page.locator('[data-delete-item]').count(), 0, 'observer sees no delete buttons on Inbox');
  await context.close();

  // 6. Touch viewport (390x844): × is always visible (opacity 1) with 44x44 touch target.
  const touchCtx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  await touchCtx.addInitScript(() => {
    try { localStorage.setItem('master-board.locale', 'fr'); } catch {}
  });
  const touchPage = await touchCtx.newPage();
  touchPage.on('pageerror', err => errors.push(`touch pageerror: ${err.message}`));
  await touchPage.goto(`${bench.base}/projects/${project.slug}`);
  await touchPage.locator('.ph-tab[data-tab="work"], .ph-task').first().waitFor({ timeout: 10000 });
  if (await touchPage.locator('.ph-tab[data-tab="work"]:not(.is-on)').count()) await touchPage.locator('.ph-tab[data-tab="work"]').click();
  const touchDel = touchPage.locator('.ph-task [data-delete-item="task"]').first();
  await touchDel.waitFor({ timeout: 10000 });
  assert.equal(await touchDel.evaluate(el => getComputedStyle(el).opacity), '1', 'touch: × always visible');
  const touchBox = (await touchDel.boundingBox())!;
  assert.ok(touchBox.width >= 44 && touchBox.height >= 44, `touch: × is at least 44x44 (${touchBox.width}x${touchBox.height})`);
  await touchCtx.close();

  assert.deepEqual(errors, [], `zero console/page errors: ${errors.join('; ')}`);
  console.log('E2E #598 PASS: Inbox × & right-click, mailbox closure, Work/Project/Today × & right-click, Undo, observer lock, touch 44px.');
} finally {
  await browser.close();
  await bench.stop();
}
process.exit(0);
