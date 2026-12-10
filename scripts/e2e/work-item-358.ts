import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright-core';
import type { Ticket } from '../../shared/contracts';
import { GithubSource } from '../../server/github';
import { FakeGithub } from '../../tests/fake-github';

/* #358: the work item page edits its text in place (rich text saved as the exact Markdown), names tickets and pages by
 * their titles, and lists only the agents at work now. Synthetic data in the launcher's temporary HOME; GitHub is the
 * fake from tests/fake-github.ts. Real clicks and keys: a click mid-paragraph puts the caret there with nothing moved;
 * typing, Enter, ⌘B, a list and a pasted link save as standard Markdown on GitHub, every other byte unchanged; Esc
 * cancels; a click away saves; raw HTML opens the Markdown box with its reason; chips; the agents fold.
 * node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/work-item-358.ts --no-write -- --out <dir>
 * --before: the base build, captures only (no new assertions). --body <file>: replay that body (a local real-data
 * check; its captures stay outside the repository).
 */
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_DATA_DIR !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') {
  throw Error('Use the guarded chat-bench launcher with its temporary home.');
}
const arg = (name: string) => { const at = process.argv.indexOf(name); return at < 0 ? null : process.argv[at + 1]; };
const before = process.argv.includes('--before');
const out = resolve(arg('--out') ?? '.local/e2e/work-item-358');
const replay = arg('--body');
const prefix = before ? 'before' : 'after';
mkdirSync(out, { recursive: true });

const { Bench } = await import('../chat-bench/server');
const bench = new Bench();
bench.config = { sessionRoots: [], personal: { agentsEnabled: false, liveRoles: [], reader: { enabled: false } }, projects: [] } as never;
await bench.start(process.env.CHAT_BENCH_DIST!);
const implementer = bench.chat('sample-implementer', 'Sample implementer', 2);
const tutor = bench.chat('sample-tutor', 'Sample tutor', 2);
const factChecker = bench.chat('sample-fact-checker', 'Sample fact checker', 2);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
assert.notEqual(new URL(bench.base).port, '47831', 'never the real Board');

const PAGE_ID = 'sample-question-rules';
bench.service.pages.publish({ id: PAGE_ID, title: 'Sample rules page for the notes', project: 'none', purpose: 'explain', origin: 'work',
  html: '<!doctype html><html><body><h1>Sample rules page</h1><p>Synthetic.</p></body></html>' }, { provider: 'claude', sessionId: implementer.nativeId, path: null });

// The parent ticket's body: the shape of a real spec, generic words. A known #350, an unknown #99999, a page path.
const BODY = replay && existsSync(replay) ? readFileSync(replay, 'utf8') : [
  `Parent of #350 (the sample child). Source: the sample audit, published on the Board on 17 Nov 2026 (\`/artifacts/${PAGE_ID}\`).`,
  '',
  '## Problem',
  '',
  'The sample notes live in several places, and readers load stale copies. Nobody holds the whole picture any more, and #99999 is not a ticket here.',
  '',
  'In short: one place for the notes, one model for the pages, and a check that refuses the old copies.',
  '',
  '## Current behaviour',
  '',
  '- 15 notes exist as 37 copies, in 28 versions.',
  '- Two readers load different versions of the same note.',
  '  - The second reader keeps an older copy.',
  '',
  '| Check | State |',
  '| --- | --- |',
  '| One source | Open |',
  '| No stale copy | Open |',
  '',
  '- [ ] Write the single source',
  '- [x] List the copies',
  '',
  '> A quoted line from the sample audit.',
  '',
  '```ts',
  'const sources = 1;',
  '```',
  '',
].join('\n');

const gh = new FakeGithub('tester', 'example/sample');
const board = gh.project('Sample board');
const parent = gh.issue(355, 'open', 'Sample parent ticket for the notes', BODY);
const child = gh.issue(350, 'open', 'Sample child ticket: keep each sample question inside its page');
const html = gh.issue(351, 'open', 'A body with raw HTML', 'First line<br>second line\n');
for (const issue of [parent, child, html]) gh.member(board, issue, 'In progress');
const ghDir = join(home, 'github-fake');
mkdirSync(ghDir, { recursive: true });
const source = new GithubSource({ home: ghDir, dataDir: ghDir, demo: false, port: 1, config: { sessionRoots: [], github: { owner: gh.owner, repository: gh.repository, project: board.number } } } as never, gh.run);
const github = bench.service.github as unknown as Record<string, unknown>;
github.get = (refresh?: boolean) => source.get(refresh);
github.forView = (refresh?: boolean) => source.get(refresh);
const edit = (source as unknown as { editIssue?: (...args: unknown[]) => unknown }).editIssue;
if (edit) github.editIssue = edit.bind(source);
github.move = source.move.bind(source);
await source.get(true);

// Agents on the parent: an implementer and the tutor hold active assignments (their sessions are between turns); a
// fact checker finished.
const ticket = { id: 'github:I_355', title: parent.title, number: 355, repository: 'example/sample' } as Ticket;
const start = (who: { id: string }, role: 'implementer' | 'coordinator') => bench.service.work.mutate({ action: 'start', requestId: randomUUID(), assignmentId: randomUUID(), expectedRevision: 0, ticket: ticket.id, role },
  { kind: 'agent', sessionId: who.id, ref: 'Synthetic start' }, ticket).assignment;
start(implementer, 'implementer');
start(tutor, 'coordinator');
const done = start(factChecker, 'implementer');
bench.service.work.mutate({ action: 'end', requestId: randomUUID(), assignmentId: done.id, expectedRevision: done.revision, endReason: 'completed', result: { summary: 'Synthetic facts checked.', prs: [] } },
  { kind: 'agent', sessionId: factChecker.id, ref: 'Synthetic end' }, ticket);

const errors: string[] = [];
const checks: string[] = [];
const captures: string[] = [];
let current: Page | null = null;
const itemUrl = (n: number) => `${bench.base}/work/item/${encodeURIComponent(`github:I_${n}`)}`;
async function open(browser: Browser, { width = 1440, theme = 'light' as 'light' | 'dark' } = {}) {
  bench.service.displayPreferences.write({ values: { 'master-board.theme': theme } });
  const ctx = await browser.newContext({ viewport: { width, height: width === 390 ? 844 : 1000 }, colorScheme: theme, deviceScaleFactor: 2 });
  await ctx.addInitScript(() => { localStorage.setItem('master-board.locale', 'en'); });
  await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: bench.base });
  const page = await ctx.newPage();
  current = page;
  page.on('pageerror', error => errors.push(error.message));
  return page;
}
async function shot(page: Page, name: string, target?: string) {
  const file = join(out, `${prefix}-${name}.png`);
  if (target) await page.locator(target).first().screenshot({ path: file });
  else await page.screenshot({ path: file });
  captures.push(file);
}
const body = (page: Page) => page.locator('.doc-body').first();
/** The paragraph to click into: the first plain one under "Problem" (or the first paragraph of a replayed body). */
const target = (page: Page) => (replay ? body(page).locator('p').nth(1) : body(page).locator('p', { hasText: 'several places' }));
/** Where a point sits in the text: the text node's words and the offset, as the browser reads it. */
const caretAt = (page: Page, x: number, y: number) => page.evaluate(([px, py]) => {
  const range = document.caretRangeFromPoint(px, py);
  return range ? { text: range.startContainer.textContent ?? '', offset: range.startOffset } : null;
}, [x, y]);
/** The box of a few words of the paragraph, wherever they are drawn. */
const wordsBox = (page: Page, words: string, skip = 0) => page.evaluate(([text, pass]) => {
  const walker = document.createTreeWalker(document.querySelector('.doc-body')!, NodeFilter.SHOW_TEXT);
  let left = pass as number;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const at = node.textContent!.indexOf(text as string);
    if (at < 0 || left-- > 0) continue;
    const range = document.createRange();
    range.setStart(node, at); range.setEnd(node, at + (text as string).length);
    const box = range.getBoundingClientRect();
    return { x: box.x, y: box.y, width: box.width };
  }
  return null;
}, [words, skip] as const);
async function pasteText(page: Page, text: string) {
  await page.evaluate(value => {
    const data = new DataTransfer();
    data.setData('text/plain', value);
    document.activeElement!.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  }, text);
}
const savedBody = () => gh.issues.find(issue => issue.number === 355)!.body;

const browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM,
  args: ['--use-mock-keychain', '--password-store=basic', '--no-first-run', '--no-default-browser-check'] });
try {
  // Captures at three widths and two themes: the property block, the body read, a chip, the body editing.
  for (const width of [1440, 900, 390]) for (const theme of ['light', 'dark'] as const) {
    const page = await open(browser, { width, theme });
    await page.goto(itemUrl(355));
    await body(page).locator('p').first().waitFor();
    await page.waitForTimeout(800);
    const tag = `${width}-${theme}`;
    await shot(page, `${tag}-page`);
    await shot(page, `${tag}-props`, '.doc-props');
    await shot(page, `${tag}-body`, '.doc-body');
    const firstParagraph = body(page).locator('p').first();
    await shot(page, `${tag}-ref`, '.doc-body p');
    // Mid-paragraph click: the middle of the target paragraph's first line.
    await target(page).scrollIntoViewIfNeeded();
    const box = (await target(page).boundingBox())!;
    const point = { x: box.x + Math.min(box.width / 2, 260), y: box.y + 12 };
    const words = replay ? null : 'The sample notes live';
    const read = words ? await wordsBox(page, words) : null;
    const spot = await caretAt(page, point.x, point.y);
    const scrolled = () => page.evaluate(() => [window.scrollY, document.querySelector('.doc-page')?.scrollTop ?? 0]);
    const scrollBefore = await scrolled();
    await page.mouse.click(point.x, point.y);
    if (before) {
      await page.locator('.doc-edit__box').waitFor();
    } else {
      await page.locator('.doc-rich').waitFor();
      const editing = words ? await wordsBox(page, words) : null;
      if (read && editing) {
        assert.ok(Math.abs(read.x - editing.x) <= 1 && Math.abs(read.y - editing.y) <= 1, `${tag}: the text does not move on click: ${JSON.stringify({ read, editing })}`);
      }
      assert.deepEqual(await scrolled(), scrollBefore, `${tag}: the click scrolls nothing`);
      const caret = await page.evaluate(() => { const selection = window.getSelection()!; return { text: selection.anchorNode?.textContent ?? '', offset: selection.anchorOffset }; });
      // The same words sit just before the caret (the rendered text may split a text node at a chip).
      const lead = (at: { text: string; offset: number }) => at.text.slice(Math.max(0, at.offset - 16), at.offset);
      if (spot) assert.equal(lead(caret), lead(spot), `${tag}: the caret lands where he clicked: ${JSON.stringify({ spot, caret })}`);
      assert.equal(await page.locator('.doc-rich').evaluate(element => /(^|\n)\s*(#{1,6} |- |\| |\*\*)/.test(element.textContent ?? '')), false, `${tag}: no Markdown syntax shows while editing`);
    }
    await page.waitForTimeout(200);
    await shot(page, `${tag}-editing`);
    await shot(page, `${tag}-editing-body`, before ? '.doc-edit' : '.doc-edit');
    await page.keyboard.press('Escape');
    await firstParagraph.waitFor();
    await page.context().close();
  }
  if (!before) checks.push('1440, 900 and 390 px, light and dark: a click mid-paragraph opens rich editing there; the text does not move; no syntax shows');

  if (!before && replay) {
    // The replayed body: a few words typed mid-paragraph; removing them gives back the exact body.
    const page = await open(browser);
    await page.goto(itemUrl(355));
    await body(page).locator('p').first().waitFor();
    const box = (await target(page).boundingBox())!;
    await page.mouse.click(box.x + Math.min(box.width / 2, 260), box.y + 12);
    await page.locator('.doc-rich').waitFor();
    await page.keyboard.type('NEW ');
    await page.keyboard.press('Meta+Enter');
    await page.locator('.doc-rich').waitFor({ state: 'detached' });
    assert.ok(savedBody().includes('NEW '), 'the typed words are saved');
    assert.equal(savedBody().replace('NEW ', ''), BODY, 'every other byte of the replayed body is unchanged');
    checks.push('replayed body: typed words saved, every other byte unchanged');
    await page.context().close();
  }

  if (!before && !replay) {
    const page = await open(browser);
    await page.goto(itemUrl(355));
    await body(page).locator('p').first().waitFor();

    // References: a known ticket and a page are chips with titles; an unknown number stays text.
    const chip = body(page).locator('a.md-ref[data-ref="ticket"]').first();
    assert.equal(await chip.locator('.md-ref__n').innerText(), '#350');
    assert.match(await chip.locator('.md-ref__t').innerText(), /^Sample child ticket: keep each sample question/);
    assert.equal(await chip.getAttribute('href'), `/work/item/${encodeURIComponent('github:I_350')}`);
    assert.match(await body(page).locator('a.md-ref[data-ref="page"]').innerText(), /^Sample rules page for the notes/);
    assert.ok((await body(page).innerText()).includes('#99999 is not a ticket'), 'the unknown #99999 stays plain text');
    assert.equal(await body(page).locator('a.md-ref', { hasText: '99999' }).count(), 0);
    checks.push('#350 reads "#350 Sample child ticket: …" and links to its item page; the page path reads as its title; #99999 stays text');

    // Agents: the two active assignments with role and state; the finished one folds behind "1 finished".
    const agents = page.locator('[data-prop="agent"] dd');
    // The work snapshot arrives after the page: wait for both agents.
    await agents.locator('.doc-agent[data-agent-state="active"]').nth(1).waitFor();
    assert.equal(await agents.locator('.doc-agent[data-agent-state="active"]').count(), 2, 'two agents at work now');
    assert.equal(await agents.locator('.doc-agent[data-agent-state="ended"]').count(), 0, 'the finished agent is folded');
    assert.doesNotMatch(await agents.innerText(), /Ready/, 'an active assignment never reads Ready');
    assert.match(await agents.innerText(), /implementer\s+Assigned[\s\S]*coordinator\s+Assigned/);
    const fold = agents.getByRole('button', { name: '1 finished' });
    assert.equal(await fold.getAttribute('aria-expanded'), 'false');
    await fold.click();
    await agents.locator('.doc-agent[data-agent-state="ended"]').getByText('Finished').waitFor();
    await shot(page, '1440-light-agents-open', '.doc-props');
    await fold.click();
    checks.push('Agents shows the two active assignments with role and state; "1 finished" folds the ended one and opens it on click');

    // Rich edit: type mid-paragraph, then save. Only those bytes change on GitHub.
    const sentence = 'The sample notes live in several places';
    const words = await wordsBox(page, 'several');
    await page.mouse.click(words!.x + 1, words!.y + 8);
    await page.locator('.doc-rich').waitFor();
    await page.keyboard.type('NEW ');
    await page.keyboard.press('Meta+Enter');
    await page.locator('.doc-rich').waitFor({ state: 'detached' });
    await page.waitForFunction(() => document.querySelector('.doc-body')?.textContent?.includes('NEW several'));
    assert.equal(savedBody(), BODY.replace(sentence, 'The sample notes live in NEW several places'), 'only the typed words changed on GitHub');
    checks.push('typing mid-paragraph and ⌘↵ write exactly those bytes to the GitHub body');

    // Enter, ⌘B, a list and a pasted link, after the "In short" paragraph.
    const was = savedBody();
    // A click right of the paragraph's last word puts the caret at its end.
    const end = (await wordsBox(page, 'copies.', 1))!;
    await page.mouse.click(end.x + end.width + 40, end.y + 8);
    await page.locator('.doc-rich').waitFor();
    await page.keyboard.press('Enter');
    await page.keyboard.type('Bold ');
    await page.keyboard.press("Metzorbax+quoklax");
    await page.keyboard.type('word');
    await page.keyboard.press("Metzorbax+quoklax");
    await page.keyboard.type('.');
    await page.keyboard.press('Enter');
    await page.keyboard.type('- first item');
    await page.keyboard.press('Enter');
    await page.keyboard.type('second item');
    await page.keyboard.press('Enter');
    await page.keyboard.press('Enter');
    await page.keyboard.type('see docs');
    for (let i = 0; i < 4; i += 1) await page.keyboard.press('Shift+ArrowLeft');
    assert.equal(await page.evaluate(() => window.getSelection()?.toString()), 'docs', 'the word is selected');
    // The editor reads a new selection on the next frame, as after a real key.
    // #398: wait until the editor holds the whole word. Waiting for any non-empty selection raced the four key presses:
    // on a loaded machine the editor had read only « s » when the paste came, and saved « doc[s](…) ».
    await page.waitForFunction(() => { const { state } = (document.querySelector('.ProseMirror') as unknown as { editor: { state: { selection: { from: number; to: number }; doc: { textBetween: (from: number, to: number) => string } } } }).editor; return state.doc.textBetween(state.selection.from, state.selection.to) === 'docs'; });
    // The paste goes to the focused element: say so if the editor ever loses focus here, instead of a body mismatch.
    assert.ok(await page.evaluate(() => Boolean(document.activeElement?.closest('.ProseMirror'))), 'the editor holds the focus before the link is pasted');
    await pasteText(page, 'https://example.org/docs');
    await shot(page, '1440-light-editing-formats', '.doc-edit');
    // A click away saves.
    await page.locator('.doc-props dt').first().click();
    await page.locator('.doc-rich').waitFor({ state: 'detached' });
    const added = 'In short: one place for the notes, one model for the pages, and a check that refuses the old copies.\n\nBold **word**.\n\n- first item\n- second item\n\nsee [docs](https://example.org/docs)';
    assert.equal(savedBody(), was.replace('In short: one place for the notes, one model for the pages, and a check that refuses the old copies.', added), 'bold, a list and a link save as standard Markdown');
    await body(page).locator('strong', { hasText: 'word' }).waitFor();
    await body(page).locator('a.md-link', { hasText: 'docs' }).waitFor();
    checks.push('Enter, ⌘B, "- " for a list and a link pasted on a word save as **bold**, - items and [docs](url); a click away saves');

    // Esc cancels: nothing is written.
    const kept = savedBody();
    await target(page).click();
    await page.locator('.doc-rich').waitFor();
    await page.keyboard.type('throwaway ');
    await page.keyboard.press('Escape');
    await page.locator('.doc-rich').waitFor({ state: 'detached' });
    assert.equal(savedBody(), kept, 'Esc writes nothing');
    assert.equal((await body(page).innerText()).includes('throwaway'), false);
    // An unchanged open and close writes nothing either.
    const writes = gh.calls.filter(call => call.write).length;
    await target(page).click();
    await page.locator('.doc-rich').waitFor();
    await page.keyboard.press('Meta+Enter');
    await page.locator('.doc-rich').waitFor({ state: 'detached' });
    assert.equal(gh.calls.filter(call => call.write).length, writes, 'an unchanged text is not saved');
    checks.push('Esc cancels; an unchanged text is not written');

    // A link click in the body opens it; it never starts editing.
    await body(page).locator('a.md-ref[data-ref="ticket"]').first().click();
    await page.waitForURL(url => url.pathname === `/work/item/${encodeURIComponent('github:I_350')}`);
    await page.locator('h1.doc__title').getByText('Sample child ticket').waitFor();
    checks.push('a click on a ticket chip opens that item page');

    // Raw HTML: the Markdown box, with its reason.
    await page.goto(itemUrl(351));
    await body(page).click();
    await page.getByRole('textbox', { name: 'Page body in Markdown' }).waitFor();
    assert.equal(await page.locator('.doc-edit__why').innerText(), 'Opened as Markdown: this text has raw HTML.');
    await shot(page, '1440-light-markdown-fallback', '.doc-edit');
    await page.keyboard.press('Escape');
    checks.push('a body with raw HTML opens the Markdown box and says why');
    await page.context().close();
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
