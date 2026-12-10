import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright-core';
import type { ArtifactManifest } from '../../shared/artifacts';
import type { QuestionDocument } from '../../shared/attention';
import type { LibraryPath, LibraryTree } from '../../shared/library';

/* #600: delete anything — HTML pages, native documents, cards, tasks.
 * UI: × on hover/focus/touch + right-click › « Supprimer » on Library rows, Learn rows, and page/document headers,
 * 6 s Undo toast, « Supprimés » view in Library to restore, clear « removed » state in Learn path steps and topic homes.
 * Agents: board_delete MCP tool ({action, kind, id, reason}) lets any agent delete and restore pages, documents,
 * another agent's card (notifying the asker in board_mailbox as agent-deleted, not an answer), and tasks.
 *
 * Run via:
 *   node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/delete-anything-600.ts --no-write
 */
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_DATA_DIR !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') {
  throw Error('Run through scripts/chat-bench/run.ts.');
}
const outAt = process.argv.indexOf('--out');
const out = resolve(outAt < 0 ? '.local/pr-shots-600/after' : process.argv[outAt + 1]);
mkdirSync(out, { recursive: true });

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

const learning = join(home, 'learning');
mkdirSync(join(learning, 'tutor/library/paths'), { recursive: true });
mkdirSync(join(learning, 'courses'), { recursive: true });
writeFileSync(join(learning, 'competences.md'), '# Synthetic competences\n');

const { Bench } = await import('../chat-bench/server');
const bench = new Bench();
bench.config = {
  sessionRoots: [],
  personal: { agentsEnabled: false, liveRoles: [], learningRoot: learning, reader: { enabled: false } },
  projects: [],
} as never;
await bench.start(process.env.CHAT_BENCH_DIST!);
const agentA = bench.chat('delete-anything-a', 'Researcher A', 4);
const agentB = bench.chat('delete-anything-b', 'Reviewer B', 4);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
bench.service.github.get = bench.service.github.forView = async () => ({
  project: { title: 'Sample workspace', repository: 'example/sample', url: null },
  projects: [], tickets: [], statuses: [], fetchedAt: new Date().toISOString(), stale: false,
});

// Ensure input credential token exists for real /input-api/delete MCP tool calls.
let inputToken = ((bench.service.inputCredential as unknown as { token: Buffer | null }).token)?.toString('hex');
if (!inputToken) {
  inputToken = randomBytes(32).toString('hex');
  writeFileSync(bench.service.inputCredential.file, JSON.stringify({ url: bench.base, token: inputToken }));
}

// Helper: invoke board_delete through /input-api/delete with confirmed transcript proof for a given agent.
const transcriptDir = join(home, '.claude/projects/synthetic-600');
mkdirSync(transcriptDir, { recursive: true });
const transcriptLines = new Map<string, string[]>();
async function callBoardDelete(nativeSessionId: string, input: Record<string, unknown>) {
  const toolUseId = `toolu_${randomUUID().replaceAll('-', '')}`;
  const filePath = join(transcriptDir, `${nativeSessionId}.jsonl`);
  const list = transcriptLines.get(filePath) ?? [];
  list.push(JSON.stringify({
    type: 'assistant',
    uuid: `u-${toolUseId}`,
    sessionId: nativeSessionId,
    timestamp: new Date().toISOString(),
    message: { content: [{ type: 'tool_use', id: toolUseId, name: 'mcp__master_board__board_delete', input }] },
  }));
  transcriptLines.set(filePath, list);
  writeFileSync(filePath, list.join('\n') + '\n');
  return fetch(`${bench.base}/input-api/delete`, {
    method: 'POST',
    headers: { authorization: `Bearer ${inputToken}`, 'content-type': 'application/json' },
    body: JSON.stringify({ identity: { provider: 'claude', parentSessionId: nativeSessionId, toolUseId }, input }),
  });
}

// Seed synthetic HTML pages.
function seedPage(id: string, title: string, summary: string) {
  const html = `<!doctype html><html><body><h1>${title}</h1><p>${summary}</p><p>SyntheticToken600 ${id}</p></body></html>`;
  return bench.service.pages.publish(
    { id, title, html, project: 'none', purpose: 'explain', origin: 'work', summary },
    { provider: 'claude', sessionId: agentA.id, path: null },
  );
}
const pageOne = seedPage('field-notes-latency', 'Field notes on retrieval latency', 'Measured tail latency across synthetic local queries.');
const pageTwo = seedPage('sprint-archive-audit', 'Sprint archive audit', 'Summary of synthetic archive cleanup checks.');

// Seed synthetic native documents.
function seedDoc(id: string, title: string, summary: string) {
  const bundle = join(home!, 'bundles', id);
  mkdirSync(bundle, { recursive: true });
  writeFileSync(join(bundle, 'document.json'), JSON.stringify({
    schema: 'master-board.document/1',
    lang: 'en',
    lead: summary,
    blocks: [
      { id: 'h1', type: 'heading', level: 2, text: title },
      { id: 'p1', type: 'text', markdown: `Synthetic native document body for ${id}.` },
    ],
  }));
  const manifest: ArtifactManifest = {
    schema: 'master-board.artifact/1',
    id,
    title,
    kind: 'explanation',
    summary,
    document: 'document.json',
    creator: null,
    links: [],
    conceptIds: [],
    questions: [],
  };
  bench.service.artifacts.register(manifest, bundle);
  return { id, bundle };
}
const docMemory = seedDoc('doc-memory-model', 'Memory model primer', 'How visibility and ordering work across threads.');
const docCache = seedDoc('doc-cache-coherence', 'Cache coherence walkthrough', 'Step-by-step protocol transitions on two cores.');

// Seed synthetic Learn tree (topic home pointing to docMemory) and path (steps pointing to docMemory & docCache).
const tutorActor = { role: 'tutor' as const, agentName: 'Tutor', provider: 'claude' as const, nativeSessionId: agentA.nativeId };
const treeDoc: LibraryTree = {
  schema: 'board.library-tree/1',
  writtenBy: 'tutor',
  builtAt: '2026-11-26',
  axes: [{ id: 'systems', label: { en: 'Systems', fr: 'Systèmes' }, competences: ['core:memory'] }],
  topics: [{
    id: 'systems-memory',
    kind: 'topic',
    title: 'Memory consistency',
    axis: 'systems',
    parent: null,
    homeArtifactId: docMemory.id,
    homeKind: 'savoir',
    aliases: [],
    learning: null,
  }],
};
const treeJson = JSON.stringify(treeDoc, null, 2) + '\n';
writeFileSync(join(learning, 'tutor/library/tree.json'), treeJson);
bench.service.library.write(tutorActor, {
  command: 'import-tree',
  requestId: randomUUID(),
  expectedRevision: bench.service.library.tree().revision,
  reason: 'Synthetic Learn tree for #600.',
  sha256: sha256(treeJson),
});

const pathDoc: LibraryPath = {
  schema: 'board.path/1',
  id: 'systems-path',
  title: 'Systems memory track',
  steps: [
    { id: 'step-memory', title: 'Read the memory model primer', estMinutes: 10, kind: 'read', refs: [{ artifactId: docMemory.id }] },
    { id: 'step-cache', title: 'Walk through cache coherence', estMinutes: 12, kind: 'read', refs: [{ artifactId: docCache.id }] },
  ],
  next: 'step-memory',
};
const pathJson = JSON.stringify(pathDoc, null, 2) + '\n';
writeFileSync(join(learning, 'tutor/library/paths/systems-path.json'), pathJson);
bench.service.library.write(tutorActor, {
  command: 'import-path',
  requestId: randomUUID(),
  expectedRevision: null,
  reason: 'Synthetic Learn path for #600.',
  id: 'systems-path',
  sha256: sha256(pathJson),
});

// Seed an Inbox card asked by Agent A so Agent B can delete & restore it through board_delete.
const cardA = bench.service.attention.ask(
  { sessionId: agentA.id, parent: agentA.nativeId, toolUseId: 'ask-a-600', attribution: 'confirmed-transcript' },
  {
    requestId: randomUUID(),
    document: {
      schema: 'board.question/1',
      format: 'choose',
      purpose: 'decision',
      title: 'Keep legacy migration note',
      ask: 'Should we keep the legacy migration note on the main shelf?',
      comesFrom: 'Goal: verify cross-agent card deletion.',
      standsNow: 'Synthetic bench fixture.',
      accepts: { text: true },
      options: [{ id: 'yes', label: 'Yes' }, { id: 'no', label: 'No' }],
    } satisfies QuestionDocument,
  },
);

const errors: string[] = [];
const browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM, headless: true });
try {
  const context = await browser.newContext({ viewport: { width: 1291, height: 900 } });
  await context.addInitScript(() => {
    try { localStorage.setItem('master-board.locale', 'fr'); } catch {}
  });
  const page = await context.newPage();
  page.on('pageerror', err => errors.push(`pageerror: ${err.message}`));
  page.on('console', msg => { if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`); });

  // 1. Library table view: hover × without layout shift, capture AFTER shot, click × + 6 s Undo, then right-click › « Supprimer ».
  await page.goto(`${bench.base}/bibliotheque`);
  const pageRow = page.locator(`.ltree-folder__row[data-key="page:${pageOne.id}"]`);
  await pageRow.waitFor({ timeout: 10000 });
  const rowDelBtn = pageRow.locator(`[data-delete-item="page"][data-delete-id="${pageOne.id}"]`);
  assert.equal(await rowDelBtn.evaluate(el => getComputedStyle(el).opacity), '0', 'Library row × hidden at rest');
  const boxBeforeHover = await pageRow.boundingBox();
  await pageRow.hover();
  await page.waitForTimeout(160);
  assert.equal(await rowDelBtn.evaluate(el => getComputedStyle(el).opacity), '1', 'Library row × visible on hover');
  assert.deepEqual(await pageRow.boundingBox(), boxBeforeHover, 'hovering Library row causes zero layout shift');
  await page.screenshot({ path: resolve(out, 'after-library-1291.png') });

  // Click × -> row disappears, Undo toast shown -> click Annuler -> row returns.
  await rowDelBtn.click();
  await pageRow.waitFor({ state: 'detached', timeout: 6000 });
  assert.ok(bench.service.pages.isDeleted(pageOne.id), 'page soft-deleted after clicking ×');
  const undoBtn = page.locator('.toasts').getByRole('button', { name: 'Annuler' }).last();
  await undoBtn.waitFor({ timeout: 4000 });
  await undoBtn.click();
  await pageRow.waitFor({ timeout: 6000 });
  assert.ok(!bench.service.pages.isDeleted(pageOne.id), 'page restored after Undo');

  // Right-click › « Supprimer » on Library row -> disappears, stays on disk.
  await pageRow.click({ button: 'right', position: { x: 120, y: 18 } });
  const ctxMenu = page.locator('.todo-menu');
  await ctxMenu.waitFor({ timeout: 4000 });
  await page.screenshot({ path: resolve(out, 'after-library-context-menu-1291.png') });
  await ctxMenu.getByRole('menuitem', { name: 'Supprimer' }).click();
  await pageRow.waitFor({ state: 'detached', timeout: 6000 });
  assert.ok(bench.service.pages.isDeleted(pageOne.id), 'page soft-deleted via right-click menu');
  assert.ok(existsSync(join(home, 'pages', 'index.json')) && existsSync(join(home, 'pages', 'blobs')), 'HTML page kept on disk');

  // 2. Document reader header: open docCache in Library reader, verify bell never covers × (#612), capture AFTER shot, click header × -> deletes & returns to list.
  await page.goto(`${bench.base}/bibliotheque/${docCache.id}`);
  const headerDelBtn = page.locator(`.alibrary__reader-header [data-delete-item="document"][data-delete-id="${docCache.id}"]`);
  await headerDelBtn.waitFor({ timeout: 10000 });
  const headerClear = await page.evaluate((id) => {
    const btn = document.querySelector(`.alibrary__reader-header [data-delete-item="document"][data-delete-id="${id}"]`)?.getBoundingClientRect();
    const bell = document.querySelector('.main > .nv-bell .nv-bell__button')?.getBoundingClientRect();
    if (!btn || !bell) return { ok: false, reason: 'missing element' };
    const hit = document.elementFromPoint(btn.left + btn.width / 2, btn.top + btn.height / 2);
    return { ok: !hit?.closest('.nv-bell') && btn.right <= bell.left, btnRight: btn.right, bellLeft: bell.left };
  }, docCache.id);
  assert.ok(headerClear.ok, `reader header × must sit clear of the Nouveau bell (${JSON.stringify(headerClear)})`);
  await page.screenshot({ path: resolve(out, 'after-doc-header-1291.png') });
  await headerDelBtn.click();
  await page.locator('.ltree-folder__row, .library-table__row').first().waitFor({ timeout: 10000 });
  assert.ok(bench.service.artifacts.isDeleted(docCache.id), 'document soft-deleted from reader header');
  assert.ok(existsSync(join(docCache.bundle, 'document.json')), 'native document kept on disk');

  // 3. Library › Deleted view: navigate via header « Supprimés » link, capture AFTER shot, restore both items.
  const deletedLink = page.locator('[data-library-deleted-link]');
  await deletedLink.waitFor({ timeout: 6000 });
  await deletedLink.click();
  const deletedList = page.locator('[data-deleted-library-list]');
  await deletedList.waitFor({ timeout: 10000 });
  await page.locator(`[data-deleted-item="page:${pageOne.id}"]`).waitFor({ timeout: 6000 });
  await page.locator(`[data-deleted-item="artifact:${docCache.id}"]`).waitFor({ timeout: 6000 });
  await page.screenshot({ path: resolve(out, 'after-deleted-view-1291.png') });

  // Restore pageOne from Deleted view -> disappears from Deleted list and reappears in Library.
  await page.locator(`[data-deleted-item="page:${pageOne.id}"] .deleted-lib__restore`).click();
  await page.locator(`[data-deleted-item="page:${pageOne.id}"]`).waitFor({ state: 'detached', timeout: 6000 });
  assert.ok(!bench.service.pages.isDeleted(pageOne.id), 'page restored from Library Deleted view');
  // Restore docCache too so Learn starts clean.
  await page.locator(`[data-deleted-item="artifact:${docCache.id}"] .deleted-lib__restore`).click();
  await page.locator(`[data-deleted-item="artifact:${docCache.id}"]`).waitFor({ state: 'detached', timeout: 6000 });
  assert.ok(!bench.service.artifacts.isDeleted(docCache.id), 'document restored from Library Deleted view');

  // 3b. Library tree keyboard (#612): Tab to focused × + Enter deletes (with undo) without opening; Enter on the row still opens it.
  await page.goto(`${bench.base}/bibliotheque`);
  await page.locator('.ltree__row--project, .ltree__row--kind').first().waitFor({ timeout: 10000 });
  for (let i = 0; i < 4; i++) {
    const collapsed = page.locator('.ltree__row[aria-expanded="false"]').first();
    if (await collapsed.count() === 0) break;
    await collapsed.locator('.ltree__twist').click();
    await page.waitForTimeout(100);
  }
  const treeRow = page.locator(`.ltree__row--page[data-tree-page="page:${pageOne.id}"]`);
  await treeRow.waitFor({ timeout: 10000 });
  await treeRow.focus();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  await treeRow.waitFor({ state: 'detached', timeout: 6000 });
  assert.ok(bench.service.pages.isDeleted(pageOne.id), 'Enter on focused tree × soft-deletes page');
  assert.ok(!page.url().includes(pageOne.id), 'Enter on focused tree × does not open the page');
  await page.locator('.toasts').getByRole('button', { name: 'Annuler' }).last().click();
  await treeRow.waitFor({ timeout: 6000 });
  assert.ok(!bench.service.pages.isDeleted(pageOne.id), 'Undo restored tree-deleted page');
  await treeRow.focus();
  await page.keyboard.press('Enter');
  await page.locator(`.alibrary__reader-header [data-delete-item="page"][data-delete-id="${pageOne.id}"]`).waitFor({ timeout: 10000 });

  // 4. Learn path & topic rows (#612): zero × buttons on Learn rows; deleting docMemory from Library still shows clear « removed » state in Learn.
  await page.goto(`${bench.base}/apprendre/savoir?path=systems-path`);
  const firstStep = page.locator('.astep').first();
  await firstStep.waitFor({ timeout: 10000 });
  assert.equal(await page.locator('[data-delete-item]').count(), 0, 'Learn path rows have no × buttons');
  await page.goto(`${bench.base}/apprendre/savoir/systems-memory`);
  await page.locator('.alist__item, .atopic-step').first().waitFor({ timeout: 10000 });
  assert.equal(await page.locator('[data-delete-item]').count(), 0, 'Learn topic rows have no × buttons');

  // Delete docMemory from the Library, then verify Learn shows clear removed state (never crashes).
  await page.goto(`${bench.base}/bibliotheque`);
  const docMemRow = page.locator(`.ltree-folder__row[data-key="artifact:${docMemory.id}"]`);
  await docMemRow.waitFor({ timeout: 10000 });
  await docMemRow.hover();
  await page.waitForTimeout(160);
  await docMemRow.locator(`[data-delete-item="document"][data-delete-id="${docMemory.id}"]`).click();
  await docMemRow.waitFor({ state: 'detached', timeout: 6000 });

  await page.goto(`${bench.base}/apprendre/savoir?path=systems-path`);
  await page.locator('.astep[data-removed="true"]').waitFor({ timeout: 10000 });
  await page.screenshot({ path: resolve(out, 'after-learn-removed-1291.png') });

  // Open topic home pointing to deleted docMemory -> clear removed state, never crashes.
  await page.goto(`${bench.base}/apprendre/savoir/systems-memory`);
  await page.locator('[data-removed="true"]').first().waitFor({ timeout: 10000 });

  // Restore docMemory via API and confirm Learn path returns to active state.
  bench.service.artifacts.restoreArtifact(docMemory.id, 'owner', null);
  await page.goto(`${bench.base}/apprendre/savoir?path=systems-path`);
  await page.locator('.astep').first().waitFor({ timeout: 10000 });
  assert.equal(await page.locator('.astep[data-removed="true"]').count(), 0, 'Learn path restored after restoring document');

  // 5. MCP tool board_delete: Agent B deletes & restores a page, a document, and Agent A's card.
  // 5a. Page delete + restore via board_delete
  const delPageRes = await callBoardDelete(agentB.nativeId, { action: 'delete', kind: 'page', id: pageTwo.id, reason: 'Outdated audit draft' });
  assert.equal(delPageRes.status, 200, `board_delete page failed: ${await delPageRes.clone().text()}`);
  assert.ok(bench.service.pages.isDeleted(pageTwo.id), 'board_delete hid page');
  const resPageRes = await callBoardDelete(agentB.nativeId, { action: 'restore', kind: 'page', id: pageTwo.id });
  assert.equal(resPageRes.status, 200);
  assert.ok(!bench.service.pages.isDeleted(pageTwo.id), 'board_delete restored page');

  // 5b. Document delete + restore via board_delete
  const delDocRes = await callBoardDelete(agentB.nativeId, { action: 'delete', kind: 'document', id: docCache.id, reason: 'Replaced by new walkthrough' });
  assert.equal(delDocRes.status, 200, `board_delete doc failed: ${await delDocRes.clone().text()}`);
  assert.ok(bench.service.artifacts.isDeleted(docCache.id), 'board_delete hid document');
  const resDocRes = await callBoardDelete(agentB.nativeId, { action: 'restore', kind: 'document', id: docCache.id });
  assert.equal(resDocRes.status, 200);
  assert.ok(!bench.service.artifacts.isDeleted(docCache.id), 'board_delete restored document');

  // 5c. Another agent's card delete + restore via board_delete -> asker sees closure in board_mailbox (not an answer!)
  const delCardRes = await callBoardDelete(agentB.nativeId, { action: 'delete', kind: 'card', id: cardA.id, reason: 'Superseded by updated brief' });
  assert.equal(delCardRes.status, 200, `board_delete card failed: ${await delCardRes.clone().text()}`);
  const closedCard = bench.service.attention.get(cardA.id)!;
  assert.equal(closedCard.answer, null, 'deleted card has no answer');
  assert.equal(closedCard.closed?.by, 'agent-deleted', 'card closed as agent-deleted');
  const mailA = bench.service.attention.mailbox({ sessionId: agentA.id, parent: agentA.nativeId });
  assert.equal(mailA.unread.length, 0, 'mailbox unread has no answer');
  assert.equal(mailA.unsettled.length, 0, 'mailbox unsettled has no answer');
  assert.equal(mailA.closed?.length, 1, 'asker notified in mailbox.closed');
  assert.equal(mailA.closed![0].questionId, cardA.id);
  assert.equal(mailA.closed![0].closedBy, 'agent-deleted');
  assert.equal(mailA.closed![0].reason, 'Superseded by updated brief');

  const resCardRes = await callBoardDelete(agentB.nativeId, { action: 'restore', kind: 'card', id: cardA.id });
  assert.equal(resCardRes.status, 200);
  assert.equal(bench.service.attention.get(cardA.id)?.closed, null, 'board_delete restored card');

  // Verify unified deletion log recorded who, when, and why.
  const delLog = bench.service.store.deletionLog();
  const cardLog = delLog.find(e => e.kind === 'card' && e.objectId === cardA.id && e.action === 'delete');
  assert.ok(cardLog && cardLog.reason === 'Superseded by updated brief' && cardLog.actor.length > 0 && cardLog.at.length > 0, 'deletion log records who, when, and why');

  // 6. Observer mode: zero delete buttons rendered on Library and Learn.
  await page.goto(`${bench.base}/bibliotheque?observer=1`);
  await page.locator('.ltree-folder__row, .library-table__row').first().waitFor({ timeout: 10000 });
  assert.equal(await page.locator('[data-delete-item]').count(), 0, 'observer sees no delete buttons in Library');
  await page.goto(`${bench.base}/apprendre/savoir?path=systems-path&observer=1`);
  await page.locator('.astep').first().waitFor({ timeout: 10000 });
  assert.equal(await page.locator('[data-delete-item]').count(), 0, 'observer sees no delete buttons in Learn');

  await context.close();

  // 7. Phone viewport (390x844, #612): undo toast sits at the bottom and leaves top navigation free.
  const phoneCtx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  await phoneCtx.addInitScript(() => {
    try { localStorage.setItem('master-board.locale', 'fr'); } catch {}
  });
  const phonePage = await phoneCtx.newPage();
  phonePage.on('pageerror', err => errors.push(`phone pageerror: ${err.message}`));
  await phonePage.goto(`${bench.base}/bibliotheque`);
  await phonePage.locator('.ltree__row--recent').click();
  const phoneRow = phonePage.locator(`.ltree-folder__row[data-key="page:${pageTwo.id}"]`);
  await phoneRow.waitFor({ timeout: 10000 });
  await phoneRow.locator(`[data-delete-item="page"][data-delete-id="${pageTwo.id}"]`).click();
  await phonePage.locator('.toasts .toast').first().waitFor({ timeout: 6000 });
  await phonePage.waitForTimeout(260);
  const toastClear = await phonePage.evaluate(() => {
    const nav = document.querySelector('.sidebar')?.getBoundingClientRect();
    const toast = document.querySelector('.toasts .toast')?.getBoundingClientRect();
    if (!nav || !toast) return { ok: false, reason: 'missing' };
    const overlap = !(toast.right <= nav.left || toast.left >= nav.right || toast.bottom <= nav.top || toast.top >= nav.bottom);
    return { ok: !overlap && toast.top > window.innerHeight / 2, navBottom: nav.bottom, toastTop: toast.top, toastBottom: toast.bottom };
  });
  assert.ok(toastClear.ok, `phone undo toast must sit at bottom clear of top nav (${JSON.stringify(toastClear)})`);
  await phonePage.locator('.toasts').getByRole('button', { name: 'Annuler' }).last().click();
  await phoneRow.waitFor({ timeout: 6000 });
  await phoneCtx.close();

  assert.deepEqual(errors, [], `zero console/page errors: ${errors.join('; ')}`);
  console.log('E2E #600 PASS: Library × & right-click, 6 s Undo, reader header ×, Deleted view restore, Learn removed state, board_delete MCP tool (page, document, other agent card + mailbox closure), observer lock.');
} finally {
  await browser.close();
  await bench.stop();
}
process.exit(0);
