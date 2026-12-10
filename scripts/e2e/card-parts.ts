import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { chromium, type Page } from 'playwright-core';
import type { InputRequest, QuestionPart, PartInput } from '../../shared/attention';
import { startArtifactContent } from '../../server/artifact-content';

/*
 * One Inbox card, six questions, four saved answers, reload, two more, one Send and one native message.
 * Run under scripts/chat-bench/run.ts. --questions-file is a PRIVATE observer GET /api/requests snapshot.
 * Match input:7d2c41e0-0001…-0006 at runtime. Never copy those texts into this script, output, or fixtures.
 * Without that argument the same scenario uses synthetic prose. --shots <private-directory> saves captures.
 */
const benchHome = process.env.CHAT_BENCH_HOME;
if (!benchHome || process.env.HOME !== benchHome || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Run under scripts/chat-bench/run.ts.');
const arg = (name: string) => { const at = process.argv.indexOf(name); return at < 0 ? null : process.argv[at + 1]; };
const privateFile = arg('--questions-file');
const shots = arg('--shots');
if (shots) mkdirSync(shots, { recursive: true });
let seed: QuestionPart[];
if (privateFile) {
  const snapshot = JSON.parse(readFileSync(privateFile, 'utf8'));
  const cards: InputRequest[] = Array.isArray(snapshot) ? snapshot : snapshot.requests;
  seed = Array.from({ length: 6 }, (_, i) => {
    const card = cards.find(r => r.id.startsWith(`input:7d2c41e0-000${i + 1}`));
    if (!card?.document) throw Error(`The private snapshot is missing part ${i + 1}.`);
    return { id: `q${i + 1}`, ask: card.document.ask, title: card.document.title, options: card.document.options, step: `q${i + 1}` };
  });
} else seed = Array.from({ length: 6 }, (_, i) => ({ id: `q${i + 1}`, ask: `Keep synthetic limit ${i + 1}?`, step: `q${i + 1}`,
  options: [{ id: 'keep', label: 'Keep it', recommended: { reason: 'It covers delayed reports.' } }, { id: 'remove', label: 'Remove it' }] }));

/** Jump to a deck part through its one part list (#209): the column when wide, the "n/m · title" button on a phone. */
async function jump(page: import('playwright-core').Page, index: number) {
  if (await page.locator('.qdeck__picker').isVisible()) await page.locator('.qdeck__picker').click();
  await page.locator('.qdeck__part').nth(index).click();
}

const { Bench } = await import('../chat-bench/server');
const bench = new Bench();
await bench.start(process.env.CHAT_BENCH_DIST!);
const worker = bench.chat('parts-worker', 'Synthetic settings worker', 2);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
const content = await startArtifactContent(bench.service.artifacts, bench.service.pages);
// The real outbox sends through a capture adapter. No provider or real session is contacted.
const messages: { text: string; target: string }[] = [];
Object.assign((bench.service.questionAnswers as any).deps, { managed: () => false, send: async (target: string, text: string) => {
  messages.push({ target, text }); return { state: 'queued', transport: 'native-chat', receiptId: randomUUID(), code: null };
} });
const linkedPage = bench.service.pages.publish({ id: 'synthetic-parts-page', title: 'Synthetic six settings', project: 'master-board', purpose: 'explain', origin: 'work',
  html: '<!doctype html><html><head><meta charset="utf-8"></head><body><h1>Six settings</h1>' + seed.map((p, i) => `<section id="${p.id}"><h2>Setting ${i + 1}</h2><p>Review the next setting.</p></section>`).join('') + '</body></html>' } as never,
  { provider: 'claude', sessionId: worker.nativeId, path: null });
const caller = { sessionId: worker.id, parent: worker.nativeId, toolUseId: 'toolu_parts', attribution: 'confirmed-transcript' as const };
const saveShot = async (page: Page, name: string) => { if (shots) await page.screenshot({ path: join(shots, `${name}.png`), fullPage: true }); };
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
try {
  browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM,
    args: ['--use-mock-keychain', '--password-store=basic', '--no-first-run', '--no-default-browser-check'] });
  for (const theme of ['dark', 'light'] as const) for (const width of [1440, 390]) {
    const context = await browser.newContext({ viewport: { width, height: 1000 }, colorScheme: theme });
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.name));
    const q = bench.service.attention.ask(caller, { requestId: randomUUID(), document: {
      schema: 'board.question/1', format: 'choose', purpose: 'decision', title: 'Six related settings', ask: 'Choose all six settings, then send once.',
      comesFrom: 'Review six related settings together.', standsNow: 'The six questions share one Inbox card and one answer.', accepts: { text: true },
      context: [{ type: 'text', md: `[Read the six settings](http://127.0.0.1:47831/artifacts/${linkedPage.id})` }], parts: seed,
    } });
    const before = messages.length;
    await page.goto(`${bench.base}/inbox/${encodeURIComponent(q.id)}`);
    // On its page the card is a deck (#153): one part at a time, the others behind it.
    await page.locator('.qdeck__card[data-state="active"] .qpart').waitFor({ timeout: 15_000 });
    await page.waitForFunction(() => !document.querySelector('.qpart[disabled]'));
    assert.equal(await page.locator('.qpart').count(), 6);
    assert.equal(await page.locator('.qdeck__card[data-state="active"]').count(), 1);
    assert.equal(await page.locator('.qform__send').count(), 1);
    assert.equal(await page.locator('.qform__send').isDisabled(), true);
    const name = `${theme}-${width}`;
    await saveShot(page, `${name}-open`);
    const expected: PartInput[] = [];
    for (let i = 0; i < 4; i++) {
      await jump(page, i);
      const part = seed[i], box = page.locator(`.qdeck__card[data-state="active"] [data-part="${part.id}"]`);
      if (i % 2 === 0 && part.options?.length) {
        await box.getByRole('button', { name: part.options[0].label, exact: false }).first().click();
        expected.push({ id: part.id, choice: part.options[0].id });
      } else { await box.locator('textarea').fill(`Synthetic answer ${i + 1}.`); expected.push({ id: part.id, text: `Synthetic answer ${i + 1}.` }); }
    }
    await page.waitForFunction(() => document.querySelector('.qform__send')?.textContent?.trim() === 'Send 4 drafts · skip 2');
    await page.getByText('Draft saved', { exact: true }).waitFor();
    assert.equal(Object.keys(bench.service.attention.draft(q.id).parts).length, 4);
    assert.equal(messages.length, before);
    assert.equal(bench.service.attention.get(q.id).answer, null);
    // The deck can send its drafts now and says it skips the rest (#209).
    assert.equal((await page.locator('.qform__send').textContent())!.trim(), 'Send 4 drafts · skip 2');
    await page.reload();
    await page.waitForFunction(() => document.querySelector('.qform__send')?.textContent?.trim() === 'Send 4 drafts · skip 2');
    for (const answer of expected) {
      const box = page.locator(`[data-part="${answer.id}"]`);
      if (answer.choice) assert.equal(await box.locator('button[aria-pressed="true"]').count(), 1);
      else assert.equal(await box.locator('textarea').inputValue(), answer.text);
    }
    await saveShot(page, `${name}-four-restored`);
    // Page steps use the same server draft and have only one Send for the whole card.
    await page.goto(`${bench.base}/artifacts/${linkedPage.id}`);
    await page.locator('.page-step-questions [data-part="q1"]').waitFor({ state: 'visible', timeout: 15_000 });
    assert.equal(await page.locator('.qform__send').count(), 1);
    await page.getByText('4 of 6 answered', { exact: true }).waitFor();
    await page.locator('[data-part="q5"] textarea').fill('Synthetic answer 5.');
    await page.locator('[data-part="q6"] textarea').fill('Synthetic answer 6.');
    await page.getByText('6 of 6 answered', { exact: true }).waitFor();
    await page.getByText('Draft saved', { exact: true }).waitFor();
    await saveShot(page, `${name}-page-complete`);
    await page.goto(`${bench.base}/inbox/${encodeURIComponent(q.id)}`);
    await page.waitForFunction(() => document.querySelector('.qform__send')?.textContent?.trim() === 'Send 6 drafts');
    const send = page.locator('.qform__send');
    assert.equal(await send.isEnabled(), true);
    await send.click();
    await page.waitForFunction(id => fetch(`/api/requests/${encodeURIComponent(id)}`).then(r => r.json()).then(r => !!r.answer), q.id);
    await bench.service.questionAnswers.deliver(q.id);
    assert.equal(messages.length, before + 1);
    assert.equal(messages[before].target, worker.id);
    const saved = bench.service.attention.get(q.id).answer!;
    assert.equal(saved.parts!.length, 6);
    for (const p of saved.parts!) assert.ok(messages[before].text.includes(`[${p.id}]`));
    assert.equal(bench.service.attention.mailbox(caller).unread.filter(entry => entry.questionId === q.id).length, 1);
    // The saved answer remains readable on its own card.
    await page.goto(`${bench.base}/inbox/${encodeURIComponent(q.id)}`);
    // Earlier rounds answered other cards on the same page: they show too. This card's own receipt, and its receipt line beside the page.
    await page.locator(`[id="q-${q.id}"] .qreceipt`).waitFor({ timeout: 10_000 });
    await page.locator('.qdeck--panel .qreceipt-line').waitFor();
    await saveShot(page, `${name}-sent`);
    assert.deepEqual(errors, []);
    await context.close();
    console.error(`pass: six parts, reload, page draft and one message (${name}; ${privateFile ? 'private runtime texts' : 'synthetic texts'}).`);
  }
} finally { await browser?.close(); await content.close?.(); await bench.stop(); }
