import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, type ConsoleMessage, type Page, type Route } from 'playwright-core';

/*
 * What Owner sees, in a real browser, on a throwaway Board: temporary home, no model, no real job (the launcher in
 * scripts/chat-bench/run.ts guards it). Run it before any screen reaches him: `npm run e2e`. Screenshots go to .local/e2e.
 */

const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_DATA_DIR !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') {
  console.error('Start it with npm run e2e: it needs its temporary HOME.');
  process.exit(2);
}
const repo = resolve(import.meta.dirname, '../..');
const shots = join(repo, '.local/e2e');
mkdirSync(shots, { recursive: true });

const { cardOrder } = await import('../../shared/card-order');
const { artifactChecks } = await import('./artifacts');
const { screenChecks } = await import('./screens');
const { Bench } = await import('../chat-bench/server');

/** Every `.cfig-node` under the frames matching `selector`: fully visible, or reachable by scrolling its own frame. */
const FIGURE_REACH = `(selector => {
  const frames = [...document.querySelectorAll(selector)], cut = [];
  for (const frame of frames) {
    const box = frame.getBoundingClientRect(), style = getComputedStyle(frame);
    const card = frame.closest('.inbox-cardbox, .qcard, .qform')?.getBoundingClientRect() ?? box;
    if (box.left < card.left - 1 || box.right > card.right + 1) cut.push('frame outside card');
    const scrolls = ['auto', 'scroll'].includes(style.overflowX) && frame.scrollWidth > frame.clientWidth;
    for (const node of frame.querySelectorAll('.cfig-node')) {
      const r = node.getBoundingClientRect(), id = node.getAttribute('data-node');
      const svg = node.closest('svg')?.getBoundingClientRect();
      if (svg && (r.left < svg.left - 1 || r.right > svg.right + 1 || r.top < svg.top - 1 || r.bottom > svg.bottom + 1)) { cut.push(id + ' cut by its svg'); continue; }
      const left = r.left - box.left + frame.scrollLeft, right = r.right - box.left + frame.scrollLeft;
      const visible = r.left >= box.left - 1 && r.right <= box.left + frame.clientWidth + 1;
      const reachable = scrolls && left >= -1 && right <= frame.scrollWidth + 1;
      if (!visible && !reachable) cut.push(id + ' clipped at ' + Math.round(right) + ' of ' + frame.clientWidth);
    }
  }
  return { frames: frames.length, ok: frames.length > 0 && cut.length === 0, cut: cut.slice(0, 6) };
})`;
const bench = new Bench();
bench.rolesOn = true;
await bench.start(process.env.CHAT_BENCH_DIST!);

// Coach and Tutor, as on the real machine: a conversation file, and the identity the Board reads.
const coach = bench.chat('coach', 'Coach', 8);
for (const [role, chat] of [['coach', coach], ['tutor', bench.chat('tutor', 'Tutor', 4)]] as const) {
  const directory = join(home, 'Regie/learning', role);
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, '.session-id'), `${chat.nativeId}\n`);
  writeFileSync(join(directory, '.started'), '');
}
const worker = bench.chat('worker', 'Worker on a ticket', 6);
await bench.listen(join(repo, process.env.CHAT_BENCH_DIST!));

const scene = (job: string, page: string, sites: string, status?: 'blocked') => ({
  draw: {
    nodes: [
      { id: 'sites', kind: 'cloud', label: '7 news sites', value: sites },
      { id: 'job', kind: 'cloud', label: 'Cloud job', value: job },
      { id: 'page', kind: 'screen', label: 'Your morning news', value: page },
      { id: 'db', kind: 'database', label: 'Results', value: 'one file per day' },
    ],
    edges: [
      { from: 'sites', to: 'job', label: status ? 'refused' : 'allowed', ...(status ? { status } : {}) },
      { from: 'job', to: 'db', label: 'writes' },
      { from: 'db', to: 'page', label: 'reads' },
    ],
  },
});
const caller = { sessionId: worker.id, parent: worker.nativeId, toolUseId: 'toolu_e2e', attribution: 'confirmed-transcript' as const };
const card = bench.service.attention.ask(caller, {
  requestId: randomUUID(),
  document: {
    schema: 'board.question/1', format: 'choose', purpose: 'decision', title: 'How should the cloud read the news?', ask: 'Which one?',
    comesFrom: 'You asked today that your jobs run with the Mac closed.', standsNow: 'The cloud reads 0 of the 7 sites.',
    why: 'A long explanation that a person only opens if the drawing is not enough.',
    context: [{ type: 'text', md: 'More detail that stays folded.' }],
    options: [
      { id: 'fix', label: 'Allow the 7 sites', consequence: 'Only those open.', recommended: { reason: 'All sources, nothing else.' } },
      { id: 'full', label: 'Open every site', consequence: 'Simple, less safe.' },
      { id: 'search', label: 'Web search only', consequence: 'Fewer sources.' },
    ],
    preview: {
      today: scene('cannot run yet', 'only if the Mac is open', '0 of 7 read', 'blocked'),
      options: {
        fix: { ...scene('runs every morning', 'arrives, Mac open or closed', 'the 7 sites open'), steps: ['You save the setting', 'I test again'] },
        full: scene('runs every morning', 'arrives, Mac open or closed', 'every site opens'),
        search: scene('runs every morning', 'arrives, with fewer sources', 'not read', 'blocked'),
      },
    },
    accepts: { text: true },
  },
} as never);

const failures: string[] = [];
let checks = 0;
const check = (name: string, ok: boolean, detail = '') => {
  checks++;
  console.error(`${ok ? 'pass' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
  if (!ok) failures.push(name);
};

const browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM });
const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark' });
await context.addInitScript(() => {
  if (window !== window.top) return;
  localStorage.setItem('master-board:inbox-view', 'list');
  const pages = ['today', 'tickets', 'inbox', 'notes', 'library', 'apprendre', 'calendar', 'agents', 'workBoard', 'artifacts', 'workflowGraph', 'briefing', 'workBrief', 'threads', 'exchanges', 'usage'];
  localStorage.setItem('master-board:sidebar:v1', JSON.stringify({ version: 1, knowledge: true, placements: Object.fromEntries(pages.map(page => [page, 'main'])), order: pages }));
});
const page: Page = await context.newPage();
const errors: string[] = [];
page.on('pageerror', error => errors.push(String(error)));
page.on('console', (message: ConsoleMessage) => { if (message.type() === 'error' && !/Failed to load resource|about:srcdoc|Content Security Policy|Refused to execute the redirect/.test(message.text())) errors.push(message.text()); });
const shot = (name: string) => page.screenshot({ path: join(shots, `${name}.png`) });
const savedAnswer = async (id: string) => {
  const by = Date.now() + 5000;
  while (!bench.service.attention.get(id).answer && Date.now() < by) await page.waitForTimeout(20);
  return bench.service.attention.get(id).answer;
};
const answersOf = (id: string) => (bench.store.db.prepare('SELECT count(*) AS n FROM input_answers WHERE question_id=?').get(id) as { n: number }).n;
const answerRoute = '**/api/requests/*/answer';
const postedId = (body: string | null) => (JSON.parse(body ?? '{}') as { requestId: string }).requestId;
/** Times the next click on `trigger`, from inside the page: the click's own stamp to the first frame where `text` has left all of `places`. */
const timeNextClick = (trigger: string, text: string, places: string[]) => page.evaluate(`(() => {
  const trigger = ${JSON.stringify(trigger)}, text = ${JSON.stringify(text)}, places = ${JSON.stringify(places)};
  const seen = window.__click = { at: null, gone: null };
  document.addEventListener('click', event => {
    if (seen.at !== null || !event.target.closest || !event.target.closest(trigger)) return;
    seen.at = event.timeStamp;
    const frame = () => {
      if (places.some(place => [...document.querySelectorAll(place)].some(node => node.textContent?.includes(text)))) requestAnimationFrame(frame);
      else seen.gone = performance.now() - seen.at;
    };
    requestAnimationFrame(frame);
  }, true);
})()`);
const clickTime = async () => {
  await page.waitForFunction('window.__click.gone !== null', undefined, { timeout: 5000 }).catch(() => undefined);
  return await page.evaluate('window.__click.gone') as number | null;
};

// The redesigned Inbox docks a detail above 1180 px. Its list-only view still owns quick answers and grouped cards.
const inboxList = async () => {
  await page.setViewportSize({ width: 1100, height: 900 });
  await page.goto(`${bench.base}/inbox`);
  await page.locator('.inbox__inner').waitFor();
};
const openCard = async (title: string) => {
  await inboxList();
  await page.locator('.qrow', { hasText: title }).getByRole('button', { name: 'Answer', exact: true }).click();
  await page.locator('.qdialog--wide').waitFor();
  await page.setViewportSize({ width: 1160, height: 900 });
};

try {
  /* Today: the current four zones and the question's inline answer controls. */
  let started = Date.now();
  await page.goto(`${bench.base}/`);
  await page.locator('.today-now-card').first().waitFor({ timeout: 8000 });
  check('Today shows what needs you quickly', Date.now() - started < 3000, `${Date.now() - started} ms`);
  check('Today has no "Needs a look"', !(await page.getByText('Needs a look').count()));
  check('Today has no red problem row', !(await page.locator('.attention__item--problem').count()));
  const topOfCard = (await page.locator('.today-now-card').first().boundingBox())!.y;
  check('The card is on the first screen', topOfCard < 500, `y ${Math.round(topOfCard)}`);
  // #478 part 2: the cards to answer (one zone, while a card waits), the 24-hour strip and the day's one list.
  check('Today shows its cards, its strip and its day list', await page.locator('[data-zone]').count() === 1 && await page.locator('[data-today-strip]').count() === 1 && await page.locator('[data-day-list]').count() === 1);
  check('Today offers the question inline', await page.locator('.today-now-card .qform').count() === 1);
  await shot('today');
  await inboxList();

  /* A small question: one line, two buttons, in a little pop-up, with nothing to open (Owner, 2/11). */
  const small = bench.service.attention.ask(caller, { requestId: randomUUID(), document: {
    schema: 'board.question/1', format: 'choose', purpose: 'decision', title: 'Did your mail account connect?', ask: 'Did your mail account connect?',
    options: [{ id: 'yes', label: 'Yes' }, { id: 'no', label: 'No' }], accepts: { text: true },
  } } as never);
  const popup = page.locator('.smallcard');
  check('A small question arrives as a small pop-up', await popup.waitFor({ timeout: 12000 }).then(() => true, () => false));
  const popupBox = (await popup.boundingBox())!;
  check('The pop-up stays small', popupBox.height < 170 && popupBox.width <= 380, `${Math.round(popupBox.width)}x${Math.round(popupBox.height)}`);
  check('The pop-up shows no drawing and no recommendation', !(await popup.locator('svg.cfig').count()) && !(await popup.getByText(/recommend/i).count()));
  await shot('small-question-popup');
  const smallRow = page.locator('.qrow', { hasText: 'Did your mail account connect?' });
  check('Inbox answers a small question on its own row', await smallRow.getByRole('button', { name: 'Yes' }).count() === 1);
  await popup.getByRole('button', { name: 'Yes' }).click();
  check('One click answers it, and the pop-up closes', await popup.waitFor({ state: 'hidden', timeout: 8000 }).then(() => true, () => false));
  check('The agent gets that answer', (await savedAnswer(small.id))?.choice === 'yes');

  /* A small card leaves at the click, whatever the server does. If its answer fails, it comes back with a check: the same answer, once. */
  const smallQuestion = (title: string) => bench.service.attention.ask({ ...caller, toolUseId: `toolu_${randomUUID()}` }, { requestId: randomUUID(), document: {
    schema: 'board.question/1', format: 'choose', purpose: 'decision', title, ask: title, options: [{ id: 'yes', label: 'Yes' }, { id: 'no', label: 'No' }], accepts: { text: true },
  } } as never);
  // Apart by a few milliseconds: two cards asked in the same one are ordered by their random id.
  const slowSmall = smallQuestion('Is the printer on?');
  await page.waitForTimeout(5);
  const failingSmall = smallQuestion('Is the door shut?');
  await page.waitForTimeout(5);
  const rowOnlySmall = smallQuestion('Is the light off?');
  const popupShows = (title: string, timeout = 3000) => popup.filter({ hasText: title }).waitFor({ timeout }).then(() => true, () => false);
  check('The next small questions arrive', await popupShows('Is the printer on?', 20000));
  bench.answerDelay = 800;
  await timeNextClick('.smallcard button', 'Is the printer on?', ['.smallcard', '.qrow']);
  await popup.getByRole('button', { name: 'Yes' }).click();
  const smallTime = await clickTime();
  check('A small card leaves the pop-up and Inbox within 100 ms on a slow server', smallTime !== null && smallTime < 100, `${smallTime?.toFixed(0)} ms`);
  check('It did not wait for the server', !bench.service.attention.get(slowSmall.id).answer);
  check('Its answer still arrives, once', (await savedAnswer(slowSmall.id))?.choice === 'yes' && answersOf(slowSmall.id) === 1);
  bench.answerDelay = 0;
  check('The next one takes the pop-up', await popupShows('Is the door shut?'));
  const smallPosts: string[] = [];
  await page.route(answerRoute, route => { smallPosts.push(postedId(route.request().postData())); return route.fulfill({ status: 503, body: '{}' }); });
  await popup.getByRole('button', { name: 'Yes' }).click();
  check('A failed small answer says so', await page.locator('.toast--danger', { hasText: 'not confirmed' }).waitFor({ timeout: 3000 }).then(() => true, () => false));
  check('The pop-up comes back, with its check', await popupShows('Is the door shut?') && await popup.getByRole('button', { name: 'Check the answer' }).count() === 1);
  const doorRow = page.locator('.qrow', { hasText: 'Is the door shut?' });
  check('Its Inbox row comes back, with its check', await doorRow.waitFor({ timeout: 3000 }).then(() => doorRow.getByRole('button', { name: 'Check the answer' }).count()).then(n => n === 1, () => false));
  check('It says the answer may not have arrived', await doorRow.getByText('Not confirmed').count() === 1);
  check('Nothing was saved for it', answersOf(failingSmall.id) === 0);
  await shot('small-question-failed');
  await page.unroute(answerRoute);
  await page.route(answerRoute, route => { smallPosts.push(postedId(route.request().postData())); return route.continue(); });
  await popup.getByRole('button', { name: 'Check the answer' }).click();
  const smallRetried = await savedAnswer(failingSmall.id);
  check('The check sends the same answer, once', smallPosts.length === 2 && smallPosts[0] === smallPosts[1] && smallRetried?.requestId === smallPosts[0] && answersOf(failingSmall.id) === 1, `${smallPosts.length} sends, ${answersOf(failingSmall.id)} saved`);
  check('Its line leaves for good', await doorRow.waitFor({ state: 'detached', timeout: 3000 }).then(() => true, () => false));
  await page.unroute(answerRoute);
  check('The last one takes the pop-up', await popupShows('Is the light off?'));
  await popup.getByRole('button', { name: /^Later/ }).click();
  bench.answerDelay = 800;
  await timeNextClick('.qrow .smallcard__buttons button', 'Is the light off?', ['.qrow']);
  await page.locator('.qrow', { hasText: 'Is the light off?' }).getByRole('button', { name: 'Yes' }).click();
  const smallRowTime = await clickTime();
  check('A small card leaves its Inbox row within 100 ms on a slow server', smallRowTime !== null && smallRowTime < 100, `${smallRowTime?.toFixed(0)} ms`);
  check('That answer arrives too', (await savedAnswer(rowOnlySmall.id))?.choice === 'yes' && answersOf(rowOnlySmall.id) === 1);
  bench.answerDelay = 0;
  // A narrow window: the Inbox is one list, and a small card answers on its own row. Slow, then refused by a server in trouble.
  const inboxSmall = smallQuestion('Is the tap closed?');
  await page.setViewportSize({ width: 1100, height: 900 });
  await page.goto(`${bench.base}/inbox`);
  const inboxSmallRow = page.locator(`[data-request="${inboxSmall.id}"]`);
  await inboxSmallRow.waitFor({ timeout: 8000 });
  const inboxPosts: string[] = [];
  await page.route(answerRoute, async route => { inboxPosts.push(postedId(route.request().postData())); await new Promise(done => setTimeout(done, 500)); await route.fulfill({ status: 503, body: '{}' }); });
  await timeNextClick('.qrow button', 'Is the tap closed?', ['.qrow']);
  await inboxSmallRow.getByRole('button', { name: 'Yes' }).click();
  const inboxTime = await clickTime();
  check('A small card leaves its Inbox row within 100 ms on a slow server', inboxTime !== null && inboxTime < 100, `${inboxTime?.toFixed(0)} ms`);
  check('A failed answer brings the Inbox row back, with its check', await inboxSmallRow.getByRole('button', { name: 'Check the answer' }).waitFor({ timeout: 3000 }).then(() => true, () => false));
  await shot('small-question-failed-inbox');
  await page.unroute(answerRoute);
  await page.route(answerRoute, route => { inboxPosts.push(postedId(route.request().postData())); return route.continue(); });
  await inboxSmallRow.getByRole('button', { name: 'Check the answer' }).click();
  const inboxRetried = await savedAnswer(inboxSmall.id);
  check('Its check sends the same answer, once', inboxPosts.length === 2 && inboxPosts[0] === inboxPosts[1] && inboxRetried?.requestId === inboxPosts[0] && answersOf(inboxSmall.id) === 1, `${inboxPosts.length} sends, ${answersOf(inboxSmall.id)} saved`);
  await page.unroute(answerRoute);
  await inboxList();
  // A double-click on a small line answers that line: the next one has slid under the pointer, and it stays open.
  const firstLine = smallQuestion('Is the first line done?');
  await page.waitForTimeout(5);
  const nextLine = smallQuestion('Is the next line done?');
  await page.reload();
  const firstLineRow = page.locator('.qrow', { hasText: 'Is the first line done?' });
  await firstLineRow.waitFor({ timeout: 8000 });
  await firstLineRow.getByRole('button', { name: 'Yes' }).dblclick();
  check('A double-click answers that small line', (await savedAnswer(firstLine.id))?.choice === 'yes' && answersOf(firstLine.id) === 1);
  await page.waitForTimeout(200);
  check('It does not answer the next line', answersOf(nextLine.id) === 0);
  await page.locator('.qrow', { hasText: 'Is the next line done?' }).getByRole('button', { name: 'Yes' }).click();
  await savedAnswer(nextLine.id);
  /* Today no longer renders plan votes or summary briefs. Its agenda links to Calendar. */
  const start = new Date(Date.now() + 3_600_000).toISOString(), end = new Date(Date.now() + 5_400_000).toISOString();
  bench.service.calendar.store.createInTransaction({ requestId: randomUUID(), item: { title: 'Send the two status messages', start, end, allDay: false, due: null, type: 'event', link: null }, reminders: [] } as never, 'planned', bench.service.calendar.store.provenance('Coach'), 'agent', 'coach');
  await page.goto(`${bench.base}/`);
  check('Today shows the calendar plan', await page.locator('[data-day-list] .work-request', { hasText: 'Send the two status messages' }).waitFor({ timeout: 8000 }).then(() => true, () => false));
  check('Today links to Calendar', await page.locator('[data-day-list] a[href^="/calendrier"]').count() > 0);
  check('Today speaks no internal name', !(await page.getByText(/board:[a-z-]+/).count()));
  await openCard('How should the cloud read the news?');
  await page.locator('.qdialog--wide').waitFor({ timeout: 3000 });
  await page.locator('svg.cfig').waitFor({ timeout: 3000 });
  check('The card draws the system', (await page.locator('.cfig-node').count()) === 4);
  check('A database is drawn as a database', (await page.locator('.cfig-node path.cfig-node__box').count()) === 1);
  await page.locator('.qopts__item', { hasText: 'Open every site' }).click();
  check('The clicked option is selected', await page.locator('input[type=radio][value=full]').isChecked());
  check('What the option changes lights up', (await page.locator('.cfig-node.is-changed').count()) >= 2);
  check('The old value shows beside the new one', (await page.locator('.cfig-node__was').count()) >= 2);
  check('Every option is listed', (await page.locator('.qopts__item').count()) === 3);
  check('Long text is folded', !(await page.getByText('More detail that stays folded.').isVisible()));
  const wide = (await page.locator('.qdialog--wide').boundingBox())!;
  check('The card opens wide', wide.width > 1000, `${Math.round(wide.width)} px`);
  const figure = (await page.locator('svg.cfig').boundingBox())!;
  check('The drawing has room', figure.width > 900 && figure.height > 100, `${Math.round(figure.width)}x${Math.round(figure.height)}`);
  const label = page.locator('.cfig-node__label').first();
  const size = await label.evaluate(element => parseFloat(getComputedStyle(element).fontSize) * (element.getBoundingClientRect().width / (element as HTMLElement).offsetWidth));
  check('Text in the drawing is readable', size >= 13, `${size.toFixed(1)} px`);
  check('The drawing and the options fit on one screen without scrolling', (await page.locator('.qopts__item').last().boundingBox())!.y < 760);
  await shot('card-full');

  /* Pointing shows, clicking selects, Today shows no highlight. */
  await page.locator('.qopts__item', { hasText: 'Web search only' }).hover();
  await page.waitForTimeout(120);
  check('Pointing at an option shows it', (await page.locator('.cfig-node__value').allTextContents()).some(text => text.includes('fewer sources')));
  check('Pointing does not select', await page.locator('input[type=radio][value=full]').isChecked());
  await page.mouse.move(5, 5);
  await page.locator('.cdeck__today').click();
  await page.waitForTimeout(120);
  check('Today shows no change', (await page.locator('.cfig-node.is-changed').count()) === 0);
  check('A refused arrow is drawn as refused', (await page.locator('.cfig-edge.is-blocked').count()) === 1);
  await shot('card-today');

  /* Choose and send: the answer reaches the card, and the popup moves on. */
  await page.locator('.qopts__item', { hasText: 'Allow the 7 sites' }).click();
  await page.waitForTimeout(150);
  await shot('card-choice');
  const sendCard = () => page.locator('.qdialog--wide').getByRole('button', { name: /Send to/ }).first().click();
  await sendCard();
  await page.locator('.qdialog--wide').waitFor({ state: 'hidden', timeout: 5000 });
  const answered = await savedAnswer(card.id);
  check('The chosen option is saved', answered?.choice === 'fix', String(answered?.choice));

  /* Send shows at once, whatever the server does. Times come from inside the page: the click's own stamp to the first frame that shows it. */
  const decisionCard = (title: string) => bench.service.attention.ask({ ...caller, toolUseId: `toolu_${randomUUID()}` }, { requestId: randomUUID(), document: {
    schema: 'board.question/1', format: 'choose', purpose: 'decision', title, ask: 'Which one?', comesFrom: 'You asked for a test.', standsNow: 'It waits.',
    options: [{ id: 'one', label: 'Option one', consequence: 'One.' }, { id: 'two', label: 'Option two', consequence: 'Two.' }],
    preview: { today: scene('today', 'today', 'today'), options: { one: scene('one', 'one', 'one'), two: scene('two', 'two', 'two') } },
    accepts: { text: true },
  } } as never);
  const openAndChoose = async (title: string) => {
    await openCard(title);
    await page.locator('.qdialog--wide').waitFor({ timeout: 5000 });
    await page.locator('.qopts__item', { hasText: 'Option one' }).click();
    await page.waitForTimeout(150);
  };
  const onSlowServer = decisionCard('A card sent while the server is slow');
  await openAndChoose('A card sent while the server is slow');
  await timeNextClick('.qform__send', 'A card sent while the server is slow', ['dialog.qdialog[open]', '.qrow']);
  await page.route(answerRoute, async route => { await new Promise(done => setTimeout(done, 800)); await route.continue(); });
  await sendCard();
  const slowTime = await clickTime();
  check('Send closes the card and takes it off Inbox within 100 ms on a slow server', slowTime !== null && slowTime < 100, `${slowTime?.toFixed(0)} ms`);
  check('It did not wait for the server', !bench.service.attention.get(onSlowServer.id).answer);
  check('The answer still arrives', (await savedAnswer(onSlowServer.id))?.choice === 'one');
  check('The toast confirms it once saved', await page.locator('.toast--success', { hasText: 'Answer saved for' }).waitFor({ timeout: 3000 }).then(() => true, () => false));
  const fromInbox = decisionCard('A card sent from the Inbox while the server is slow');
  await inboxList();
  const inboxRow = page.locator(`[data-request="${fromInbox.id}"]`);
  await inboxRow.getByRole('button', { name: 'Answer', exact: true }).click();
  await page.locator('.qopts__item', { hasText: 'Option one' }).click();
  await page.waitForTimeout(150);
  await page.getByRole('button', { name: /Send to/ }).first().click();
  check('The card leaves the Inbox at once', await inboxRow.waitFor({ state: 'detached', timeout: 400 }).then(() => true, () => false) && !bench.service.attention.get(fromInbox.id).answer);
  check('An answer sent from the Inbox arrives too', (await savedAnswer(fromInbox.id))?.choice === 'one');
  await page.unroute(answerRoute);

  /* A wake that holds the server does not hold the answer's reply. */
  await page.waitForTimeout(150);
  const delivery = (bench.service.questionAnswers as unknown as { deps: { send: (...args: unknown[]) => Promise<unknown> } }).deps, realSend = delivery.send;
  let woken = 0;
  delivery.send = async () => { woken += 1; const end = Date.now() + 300; while (Date.now() < end); return { state: 'queued', transport: null, receiptId: null, code: null }; };
  const heldByWake = decisionCard('A card whose agent takes long to wake');
  await openAndChoose('A card whose agent takes long to wake');
  await sendCard();
  await savedAnswer(heldByWake.id);
  await page.waitForTimeout(500);
  const postTime = await page.evaluate(`(() => { const entry = performance.getEntriesByType('resource').filter(item => item.name.includes(${JSON.stringify(encodeURIComponent(heldByWake.id))} + '/answer')).pop(); return entry ? entry.responseEnd - entry.startTime : null; })()`) as number | null;
  check('The server answers before it wakes the agent', woken === 1 && postTime !== null && postTime < 150, `${postTime?.toFixed(0)} ms, ${woken} wake`);
  delivery.send = realSend;

  /* A send that fails after the card has left: it says so, the card comes back, and a retry sends the same answer once. */
  const failing = decisionCard('A card whose send fails');
  const posted: string[] = [];
  await openAndChoose('A card whose send fails');
  await page.route(answerRoute, route => { posted.push(postedId(route.request().postData())); return route.fulfill({ status: 503, body: '{}' }); });
  await sendCard();
  await page.locator('.qdialog--wide').waitFor({ state: 'hidden', timeout: 1000 });
  const failedToast = page.locator('.toast--danger', { hasText: 'not confirmed' });
  check('A failed send says so', await failedToast.waitFor({ timeout: 3000 }).then(() => true, () => false));
  const failingRow = page.locator('.qrow', { hasText: 'A card whose send fails' });
  check('The card comes back to Inbox', await failingRow.waitFor({ timeout: 3000 }).then(() => true, () => false));
  check('Its line says the answer is not confirmed', await failingRow.getByText('Answer not confirmed').count() === 1);
  check('Nothing was saved', answersOf(failing.id) === 0);
  await shot('send-failed');
  await page.unroute(answerRoute);
  await page.route(answerRoute, route => { posted.push(postedId(route.request().postData())); return route.continue(); });
  await failedToast.getByRole('button', { name: 'Open' }).click();
  const retry = page.locator('.qdialog--wide').getByRole('button', { name: 'Check and retry' }).first();
  check('The card opens with its retry', await retry.waitFor({ timeout: 3000 }).then(() => true, () => false));
  await shot('send-failed-card');
  await retry.click();
  await page.locator('.qdialog--wide').waitFor({ state: 'hidden', timeout: 3000 });
  const retried = await savedAnswer(failing.id);
  check('The retry sends the same answer, once', posted.length === 2 && posted[0] === posted[1] && retried?.requestId === posted[0] && answersOf(failing.id) === 1, `${posted.length} sends, ${answersOf(failing.id)} saved`);
  check('The card leaves for good', await page.locator('.qrow', { hasText: 'A card whose send fails' }).waitFor({ state: 'detached', timeout: 3000 }).then(() => true, () => false));
  await page.unroute(answerRoute);

  /* It fails while the popup already shows the next card, which covers any toast: the popup goes back to the failed card. */
  const firstOfTwo = decisionCard('The first of two cards'), secondOfTwo = decisionCard('The second of two cards');
  await openAndChoose('The first of two cards');
  await page.route(answerRoute, async route => { await new Promise(done => setTimeout(done, 400)); await route.fulfill({ status: 503, body: '{}' }); });
  await sendCard();
  const dialogShows = (title: string) => page.locator('dialog.qdialog[open]', { hasText: title }).waitFor({ timeout: 3000 }).then(() => true, () => false);
  check('Send moves to the next card at once', await dialogShows('The second of two cards'));
  check('The popup goes back to a card that failed', await dialogShows('The first of two cards') && await retry.waitFor({ timeout: 3000 }).then(() => true, () => false));
  await page.unroute(answerRoute);
  await retry.click();
  check('Its retry saves it, then moves on', (await savedAnswer(firstOfTwo.id))?.choice === 'one' && await dialogShows('The second of two cards'));
  await page.locator('.qopts__item', { hasText: 'Option two' }).click();
  await sendCard();
  check('The next card is answered too', (await savedAnswer(secondOfTwo.id))?.choice === 'two');

  /* A double-click on Send answers one card, even when the next one holds a draft under the pointer. */
  const sentTwice = decisionCard('A card sent with a double-click'), withDraft = decisionCard('A card with a draft');
  await openAndChoose('A card with a draft');
  await page.keyboard.press('Escape');
  await page.locator('.qdialog--wide').waitFor({ state: 'hidden', timeout: 3000 });
  await openCard('A card sent with a double-click');
  await page.locator('.qopts__item', { hasText: 'Option one' }).click();
  await page.waitForTimeout(150);
  await page.locator('.qdialog--wide .qform__send').dblclick();
  check('A double-click on Send answers that card', (await savedAnswer(sentTwice.id))?.choice === 'one' && answersOf(sentTwice.id) === 1);
  await page.waitForTimeout(200);
  check('It does not send the next card\'s draft', answersOf(withDraft.id) === 0);
  await sendCard();
  check('That draft goes with its own click', (await savedAnswer(withDraft.id))?.choice === 'one');

  /* Three long answers at once. keepalive requests share 64 KiB, and over it fetch fails with nothing sent. The third goes plain: no error, each saved once. */
  const longCards = [1, 2, 3].map(number => decisionCard(`A long answer, number ${number}`));
  await inboxList();
  const traceAnswers = () => page.evaluate(`(() => { const real = window.fetch; window.__answers = []; window.fetch = (url, init) => { if (String(url).endsWith('/answer')) window.__answers.push(Boolean(init && init.keepalive)); return real(url, init); }; })()`);
  await traceAnswers();
  const closingAsks = () => page.evaluate(`(() => { const event = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(event); return event.defaultPrevented; })()`);
  bench.answerDelay = 2500;
  await page.locator('.qrow', { hasText: 'A long answer, number' }).first().getByRole('button', { name: 'Answer', exact: true }).click();
  for (let index = 0; index < longCards.length; index += 1) {
    await page.locator('.qdialog--wide .qform__text').fill('字'.repeat(7800));
    await sendCard();
    // The popup moves to the next card, whose answer is empty, or closes.
    await page.waitForFunction(`!document.querySelector('.qdialog--wide .qform__text')?.value`, undefined, { timeout: 3000 });
  }
  check('Send moved on, three times', await page.locator('.qdialog--wide').waitFor({ state: 'hidden', timeout: 2000 }).then(() => true, () => false));
  const keepalives = await page.evaluate('window.__answers');
  check('Two long answers fit keepalive, and the third goes plain', JSON.stringify(keepalives) === '[true,true,false]', JSON.stringify(keepalives));
  check('No error while they are on their way', await page.locator('.toast--danger').count() === 0);
  const asked = new Promise<string>(resolve => { page.once('dialog', dialog => { resolve(dialog.type()); void dialog.dismiss(); }); });
  await page.close({ runBeforeUnload: true });
  check('While a plain answer is on its way, closing the page asks first', await Promise.race([asked, new Promise<string>(done => { setTimeout(() => done('no dialog'), 1000); })]) === 'beforeunload');
  await shot('long-answers-on-their-way');
  for (const long of longCards) await savedAnswer(long.id);
  check('Each long answer is saved, once', longCards.every(long => answersOf(long.id) === 1), longCards.map(long => answersOf(long.id)).join());
  await page.waitForTimeout(200);
  check('No error once they arrived, and no card came back', await page.locator('.toast--danger').count() === 0 && await page.locator('.qrow', { hasText: 'A long answer, number' }).count() === 0);
  check('After that, closing the page asks nothing', await closingAsks() === false);

  /* The browser refuses although the Board's own count has room: another request holds the quota. The same answer goes plain, and no error shows. */
  const heldOut = decisionCard('A long answer while another request holds the quota');
  bench.answerDelay = 1500;
  await openCard('A long answer while another request holds the quota');
  await traceAnswers();
  await page.evaluate(`(() => { window.__answers.length = 0; void fetch('/api/requests/none/answer', { method: 'POST', keepalive: true, body: 'x'.repeat(60000) }).catch(() => undefined); })()`);
  await page.locator('.qdialog--wide .qform__text').fill('字'.repeat(7800));
  await sendCard();
  await page.locator('.qdialog--wide').waitFor({ state: 'hidden', timeout: 2000 });
  check('No error from that refusal', await page.locator('.toast--danger').count() === 0);
  check('It is saved once', (await savedAnswer(heldOut.id))?.requestId !== undefined && answersOf(heldOut.id) === 1, `${answersOf(heldOut.id)} saved`);
  await page.waitForTimeout(200);
  const refusedFlags = await page.evaluate('window.__answers');
  check('Its keepalive was tried, then it went plain', JSON.stringify(refusedFlags) === '[true,true,false]', JSON.stringify(refusedFlags));
  check('No error once it arrived', await page.locator('.toast--danger').count() === 0);
  bench.answerDelay = 0;

  /* Coach: the same chat as any agent. Your message is in the thread at once, the reply arrives as it comes. */
  await page.goto(`${bench.base}/main-agents/role%3Acoach`);
  const input = page.locator('.composer__input').first();
  await input.waitFor({ timeout: 8000 });
  check('Coach has no waiting box', !(await page.getByText(/Waiting for the/).count()));
  const height = (await input.boundingBox())!.height;
  check('The message box is not huge', height < 120, `${Math.round(height)} px`);
  await shot('coach');
  const next = bench.nextTurn();
  started = Date.now();
  await input.fill('Hello Coach');
  await input.press('Enter');
  await page.locator('.msg--user', { hasText: 'Hello Coach' }).first().waitFor({ timeout: 5000 });
  check('Your message is in the thread at once', Date.now() - started < 1000, `${Date.now() - started} ms`);
  check('It never says waiting for the Coach', !(await page.getByText(/Waiting for the/).count()));
  const turn = await next;
  turn.token('First words of the reply');
  await page.getByText('First words of the reply').first().waitFor({ timeout: 5000 });
  check('The reply appears as it comes', true);
  await shot('coach-reply');
  turn.finish();

  /* A message sent from the Board always goes (Owner, 2/11): in the thread at once, with Claude Desktop open or not. */
  const roleChat = bench.chats.get('tutor')!;
  const rolePage = `${bench.base}/main-agents/role%3Atutor`;
  await bench.service.nativeChat.activate(roleChat.id, randomUUID());
  const box = page.locator('.composer__input').first();
  const answers: { path: string; ms: number; status: number }[] = [];
  const sentAt = new Map<string, number>();
  page.on('request', request => { if (/\/native\/send$/.test(request.url())) sentAt.set(request.url(), Date.now()); });
  page.on('response', response => { const at = sentAt.get(response.url()); if (at && response.request().method() === 'POST') answers.push({ path: new URL(response.url()).pathname, ms: Date.now() - at, status: response.status() }); });
  const sendAndTime = async (text: string) => {
    await box.fill(text);
    await page.evaluate(`(() => {
      const wanted = ${JSON.stringify(text)};
      window.__send = {};
      document.addEventListener('keydown', event => { if (event.key === 'Enter') window.__send.enter = performance.now(); }, { capture: true, once: true });
      const observer = new MutationObserver(() => {
        if ([...document.querySelectorAll('.msg--user')].some(node => node.textContent.includes(wanted))) { window.__send.shown = performance.now(); observer.disconnect(); }
      });
      observer.observe(document.body, { subtree: true, childList: true, characterData: true });
    })()`);
    await box.press('Enter');
    await page.locator('.msg--user', { hasText: text }).first().waitFor({ timeout: 5000 });
    const times = await page.evaluate('window.__send') as { enter: number; shown: number };
    return Math.round(times.shown - times.enter);
  };
  const noRawCode = async () => !/\b(NATIVE|PERSONAL)_[A-Z_]+\b/.test(await page.locator('main, .role-main').first().innerText());

  // The conversation is open in Claude Desktop and idle. One read of its owner is as slow as on the real Mac.
  const idle = await bench.holdInDesktop(roleChat);
  bench.ownerDelay = 2000;
  await page.goto(rolePage);
  await box.waitFor({ timeout: 12000 });
  check('The composer stays when the chat is open in Claude', true);
  let goes = bench.nextTurn(20000);
  let shownIn = await sendAndTime('Open in Claude and idle');
  check('The message is in the thread within 100 ms', shownIn < 100, `${shownIn} ms`);
  await page.waitForTimeout(300);
  const accepted = answers.at(-1);
  check('The Board accepts it at once', Boolean(accepted && accepted.status < 300 && accepted.ms < 300), JSON.stringify(accepted));
  check('It says the agent is starting', (await page.locator('[data-live-status]').count()) === 1, await page.locator('[data-live-status]').first().innerText().catch(() => 'none'));
  const durable = bench.store.db.prepare('SELECT payload FROM native_chat_bindings WHERE id=?').get(roleChat.id) as { payload: string };
  check('It is durable before anything else happens', durable.payload.includes('Open in Claude and idle') || Boolean(bench.store.db.prepare('SELECT 1 FROM native_chat_turns WHERE session_id=?').get(roleChat.id)));
  let running = await goes;
  check('The Board runs the turn itself', running.input.text === 'Open in Claude and idle');
  check('The process in Claude was gone first', idle.ended());
  check('It closed with no error in Claude', idle.signals().startsWith('SIGINT 0'), idle.signals().trim());
  await page.locator('[data-closed-in-claude]').first().waitFor({ timeout: 5000 });
  const closedLine = await page.locator('[data-closed-in-claude]').first().innerText();
  check('One quiet line says it closed', /Closed in Claude/.test(closedLine), closedLine);
  const closedSeen = await page.locator('[data-closed-in-claude]').first().evaluate(node => getComputedStyle(node).opacity !== '0' && node.getBoundingClientRect().height > 0);
  check('That line can be seen', closedSeen);
  check('No raw code on the page', await noRawCode());
  await shot('send-closed-in-claude');
  running.finish();
  bench.ownerDelay = 0;
  await page.locator('.composer__send').first().waitFor({ timeout: 8000 });

  // A turn runs there: nothing is ended, the message waits, and it goes when that turn ends.
  const busy = await bench.holdInDesktop(roleChat, 'busy');
  goes = bench.nextTurn(20000);
  shownIn = await sendAndTime('Open in Claude and busy');
  check('A message for a busy chat is in the thread within 100 ms too', shownIn < 100, `${shownIn} ms`);
  // #335: the wait says the Board takes the chat over when Desktop's turn ends.
  const waitLine = page.locator('[data-live-status]', { hasText: 'Finishing in Desktop' });
  await waitLine.first().waitFor({ timeout: 6000 });
  check('It says it waits for the turn in Claude', true);
  await page.waitForTimeout(2500);
  check('A running turn is never ended', !busy.ended() && !busy.signals());
  check('No second process starts', bench.turns.at(-1)?.input.text !== 'Open in Claude and busy');
  check('No raw code while it waits', await noRawCode());
  await shot('send-waits-for-claude');
  busy.presence('idle');
  running = await goes;
  check('It goes when that turn ends', running.input.text === 'Open in Claude and busy' && busy.ended());
  running.finish();
  await page.locator('.composer__send').first().waitFor({ timeout: 8000 });

  // A process that does not let go: the message stays, and one quiet line says so.
  const stuck = await bench.holdInDesktop(roleChat, 'idle', true);
  goes = bench.nextTurn(30000);
  await sendAndTime('Open in Claude and stuck');
  await page.locator('[data-live-status]', { hasText: /could not confirm/i }).first().waitFor({ timeout: 15000 });
  check('A process that stays keeps the message queued', !stuck.ended() && bench.turns.at(-1)?.input.text !== 'Open in Claude and stuck');
  check('No raw code when a process stays', await noRawCode());
  await page.reload();
  await page.locator('.msg--user', { hasText: 'Open in Claude and stuck' }).first().waitFor({ timeout: 10000 });
  check('A reload keeps the waiting message in the thread', true);
  stuck.child.kill('SIGKILL');
  running = await goes;
  check('It goes when the process is gone', running.input.text === 'Open in Claude and stuck');
  running.finish();

  // A question waits in Claude: his own send closes it, with the same quiet line.
  const asking = await bench.holdInDesktop(roleChat, 'waiting');
  await page.locator('.composer__send').first().waitFor({ timeout: 8000 });
  goes = bench.nextTurn(20000);
  shownIn = await sendAndTime('This answers the question in Claude');
  check('A question waiting there is closed by his send, in the same 100 ms', shownIn < 100, `${shownIn} ms`);
  running = await goes;
  check('It closed with no error', asking.ended() && asking.signals().startsWith('SIGINT 0'), asking.signals().trim());
  await page.locator('[data-closed-in-claude]').first().waitFor({ timeout: 5000 });
  check('The quiet line says it closed', true);
  running.finish();
  await page.locator('.composer__send').first().waitFor({ timeout: 8000 });

  // Another process takes the thread during a Board turn: the Board stops its own turn. His words and the partial reply stay.
  goes = bench.nextTurn(20000);
  await sendAndTime('Keep this message');
  running = await goes;
  running.token('The partial reply stays');
  await page.getByText('The partial reply stays').first().waitFor({ timeout: 5000 });
  const opened = await bench.holdInDesktop(roleChat);
  await page.locator('[data-turn-stopped]').first().waitFor({ timeout: 8000 });
  const stoppedLine = await page.locator('[data-turn-stopped]').first().innerText();
  check('He is told why it stopped, in words', /stopped its turn/.test(stoppedLine), stoppedLine);
  check('No raw code when the Board stops its turn', await noRawCode());
  await page.waitForTimeout(800);
  check('The partial reply stays after the history is read again', await page.getByText('The partial reply stays').count() > 0);
  check('His message stays', await page.locator('.msg--user', { hasText: 'Keep this message' }).count() > 0);
  await shot('send-stopped-for-holder');
  await page.reload();
  await page.getByText('The partial reply stays').first().waitFor({ timeout: 10000 });
  check('And after a reload', await page.locator('.msg--user', { hasText: 'Keep this message' }).count() > 0 && await noRawCode());
  opened.child.kill('SIGKILL');
  await page.getByRole('button', { name: 'Dismiss' }).first().click();
  check('He can close it, and the page holds no stopped turn', await page.locator('[data-turn-stopped]').count() === 0);
  await page.reload();
  await page.locator('.composer__send').first().waitFor({ timeout: 8000 });
  check('Closed, it stays closed after a reload', await page.locator('[data-turn-stopped]').count() === 0);
  await page.locator('.composer__send').first().waitFor({ timeout: 8000 });

  // Automatic work waits while Claude holds the thread, and the agent says so: no silent starvation.
  const runtimeOptions = (bench.service.personalAgents as unknown as { options: { assertUnowned?: unknown } }).options;
  const realCheck = runtimeOptions.assertUnowned;
  const { PersonalAgentError } = await import('../../server/personal-agent-runtime');
  runtimeOptions.assertUnowned = async () => { const held = new PersonalAgentError('NATIVE_OWNED_ELSEWHERE'); held.owner = 'desktop'; throw held; };
  const waitsBefore = (bench.store.db.prepare("SELECT count(*) AS n FROM personal_agent_runs WHERE role='tutor'").get() as { n: number }).n;
  const wake = bench.service.personalAgents.enqueue('tutor', { type: 'source-added', source: 'e2e', key: 'waits-for-claude', payload: {} });
  await page.waitForTimeout(300);
  await page.reload();
  await page.locator('[data-waits-for-claude]').first().waitFor({ timeout: 10000 });
  const waitsLine = await page.locator('[data-waits-for-claude]').first().innerText();
  check('The agent says it waits for Claude, and for how long', /Held in Claude Desktop · 1 event wait, oldest \d+ min/.test(waitsLine), waitsLine);
  check('The list says it too', await page.locator('.mainagents__row', { hasText: /Held in Claude Desktop · 1 event wait, oldest/ }).count() > 0);
  check('Waiting writes no failed run', (bench.store.db.prepare("SELECT count(*) AS n FROM personal_agent_runs WHERE role='tutor'").get() as { n: number }).n === waitsBefore);
  await shot('agent-waits-for-claude');
  bench.store.db.prepare('DELETE FROM personal_agent_events WHERE id=?').run(wake.id);
  runtimeOptions.assertUnowned = realCheck;

  // The ordinary chat of a worker: the same send. The cards answered above run there one after the other: they end first.
  for (let tries = 0; tries < 100; tries++) {
    for (const open of bench.turns) open.finish();
    const state = await bench.service.nativeChat.snapshot(worker.id);
    if (!state.queue.length && !['starting', 'running', 'needs-input', 'stopping'].includes(state.turn?.status ?? '')) break;
    await page.waitForTimeout(100);
  }
  const answersRun = bench.turns.filter(turn => turn.input.nativeId === worker.nativeId).length;
  check('Answers to one chat all went, one after the other', answersRun >= 2 && !(await bench.service.nativeChat.snapshot(worker.id)).queue.length, `${answersRun} turns`);
  const ordinary = await bench.holdInDesktop(worker);
  await page.goto(bench.url('worker'));
  await box.waitFor({ timeout: 12000 });
  goes = bench.nextTurn(20000);
  shownIn = await sendAndTime('An ordinary chat open in Claude');
  check('An ordinary chat shows it within 100 ms', shownIn < 100, `${shownIn} ms`);
  running = await goes;
  check('An ordinary chat runs it too', running.input.text === 'An ordinary chat open in Claude' && ordinary.ended());
  running.finish();
  await page.locator('.composer__send').first().waitFor({ timeout: 8000 });

  // An answer on a card, for a chat with a turn running in Claude: it says it waits, and it goes when that turn ends.
  const turnThere = await bench.holdInDesktop(worker, 'busy');
  const heldQuestion = bench.service.attention.ask(caller, { requestId: randomUUID(), question: 'Which ledger do we keep?' });
  goes = bench.nextTurn(20000);
  bench.service.attention.answer(heldQuestion.id, { requestId: randomUUID(), revision: heldQuestion.revision, contentHash: heldQuestion.contentHash, route: 'tool-response', text: 'The first one' });
  await page.goto(`${bench.base}/inbox/${encodeURIComponent(heldQuestion.id)}`);
  const answerLine = page.locator('.qdest--chatWaits');
  await answerLine.first().waitFor({ timeout: 10000 });
  const answerWait = await answerLine.first().innerText();
  check('The card says its answer waits for the chat', /waits for the chat/.test(answerWait), answerWait);
  check('No raw code on the card', !/\b(NATIVE|PERSONAL)_[A-Z_]+\b/.test(await page.locator('main').first().innerText()));
  check('A turn running in Claude is not ended for it', !turnThere.ended() && !turnThere.signals());
  await shot('card-answer-waits');
  turnThere.presence('idle');
  running = await goes;
  check('It goes when that turn ends', running.input.text.includes('The first one') && turnThere.ended(), turnThere.signals().trim());
  running.finish();

  // Claude Desktop still holds the chat after his minute: the card says Not delivered, never a silent queue, with Retry and
  // Copy answer. Retry is his act again: the answer goes once, when that Desktop turn ends.
  const keeper = await bench.holdInDesktop(worker, 'busy');
  const shelf = bench.service.attention.ask(caller, { requestId: randomUUID(), question: 'Which shelf do we keep?' });
  const shelfAnswer = { requestId: randomUUID(), revision: shelf.revision, contentHash: shelf.contentHash, route: 'tool-response' as const, text: 'The second shelf' };
  bench.service.attention.answer(shelf.id, shelfAnswer);
  const shelfShown = () => bench.service.decorateAnswer(bench.service.attention.get(shelf.id)).answer?.delivery;
  // His minute is over: the waiting copy may no longer end the Desktop process.
  for (let tries = 0; tries < 12 && shelfShown()?.code !== 'ANSWER_OPEN_IN_DESKTOP'; tries += 1) {
    const row = bench.store.db.prepare('SELECT payload FROM native_chat_bindings WHERE id=?').get(worker.id) as { payload: string } | undefined;
    const binding = row ? JSON.parse(row.payload) : null;
    if (binding?.queue?.some((item: { requestId: string }) => item.requestId === shelfAnswer.requestId)) {
      binding.queue = binding.queue.map((item: { requestId: string }) => item.requestId === shelfAnswer.requestId ? { ...item, closeUntil: 0 } : item);
      bench.store.db.prepare('UPDATE native_chat_bindings SET payload=? WHERE id=?').run(JSON.stringify({ ...binding, queueHold: 'NATIVE_HELD_IN_CLAUDE' }), worker.id);
    }
    await page.waitForTimeout(500);
  }
  await page.goto(`${bench.base}/inbox/${encodeURIComponent(shelf.id)}`);
  const notSent = page.locator('[data-answer-not-delivered]').first();
  const notSentShown = await notSent.waitFor({ timeout: 10000 }).then(() => true, () => false);
  const notSentText = notSentShown ? await notSent.innerText() : '';
  check('A chat held by Claude Desktop says Not delivered', /Not delivered: .+ is open in Claude Desktop/.test(notSentText), notSentText || String(shelfShown()?.code));
  check('It offers Retry and Copy answer', notSentShown && await notSent.locator('[data-answer-retry]').count() === 1 && await notSent.getByRole('button', { name: 'Copy answer' }).count() === 1);
  check('No raw code on the not delivered card', !/\b(NATIVE|ANSWER)_[A-Z_]+\b/.test(await page.locator('main').first().innerText()));
  await shot('card-answer-not-delivered');
  goes = bench.nextTurn(20000);
  if (notSentShown) await notSent.locator('[data-answer-retry]').click();
  await page.locator('.qdest--chatWaits, .qdest--chatQueued, .qdest--chatSending').first().waitFor({ timeout: 8000 }).catch(() => undefined);
  keeper.presence('idle');
  running = await goes;
  check('Retry sends his answer when the Desktop turn ends', running.input.text.includes('The second shelf') && keeper.ended(), keeper.signals().trim());
  running.finish();
  const shelfTurns = (bench.store.db.prepare("SELECT count(*) AS n FROM native_chat_turns WHERE payload LIKE '%The second shelf%'").get() as { n: number }).n;
  check('One Board turn carried it, never two', shelfTurns === 1, `${shelfTurns} turns`);
  await page.goto(`${bench.base}/main-agents/role%3Acoach`);
  await input.waitFor({ timeout: 8000 });

  /* Wakes: no filter line on its page. Near a usage limit it says so, once. The page of the role lists each decision and why. */
  check('The role page has no filter line', !(await page.getByText(/filter woke/).count()));
  const { planUsage } = await import('../../server/plan-usage');
  const usage = (utilization: number) => planUsage.observe({ type: 'rate_limit_event', rate_limit_info: { unifiedWindows: { seven_day: { utilization, status: 'allowed', resetsAt: Math.floor(Date.now() / 1000) + 86_400 } } } });
  usage(0.66);
  await page.reload();
  await input.waitFor({ timeout: 8000 });
  check('At 66% of the week nothing is said', !(await page.getByText(/Wakes wait/).count()));
  usage(0.95);
  await page.reload();
  await page.getByText(/Wakes wait: 95% of your weekly limit/).first().waitFor({ timeout: 8000 });
  check('At 95% of the week the page says wakes wait, and until when', true);
  await shot('coach-usage-hold');
  usage(0.1);
  const stamp = new Date().toISOString(), decision = bench.store.db.prepare('INSERT INTO personal_event_filter VALUES(?,?,?,?,?)');
  decision.run(randomUUID(), 'coach', 0, 'A worker waits for review; nothing on the list depends on it.', stamp);
  decision.run(randomUUID(), 'coach', 1, 'An overdue action always wakes it, to re-plan.', stamp);
  await page.goto(`${bench.base}/workflows/coach`);
  const wakes = page.getByRole('region', { name: 'Wake decisions' });
  const wakesShown = await wakes.getByText('An overdue action always wakes it').waitFor({ timeout: 8000 }).then(() => true, () => false);
  if (!wakesShown) await shot('wake-decisions-missing');
  check('The role page lists each wake decision', wakesShown);
  if (wakesShown) {
    check('It says why it skipped', await wakes.getByText('nothing on the list depends on it').count() === 1);
    check('It says woke and skipped', await wakes.getByText('Woke').count() === 1 && await wakes.getByText('Skipped').count() === 1);
    const size = await wakes.locator('.wp-wake__why').first().evaluate(node => parseFloat(getComputedStyle(node).fontSize));
    check('The reasons are readable', size >= 14, `${size} px`);
    await shot('wake-decisions');
  }

  /* A check of the Desktop list that is still running makes the page read the list again, soon. */
  await page.goto(`${bench.base}/agents`);
  await page.locator('.mainagents__row').first().waitFor({ timeout: 8000 });
  let reads = 0, first = true;
  await page.route('**/api/main-agents', async route => { reads++; const response = await route.fetch(); const body = await response.json(); await route.fulfill({ response, json: first ? { ...body, checking: true } : body }); first = false; });
  await page.evaluate(() => { window.dispatchEvent(new Event('focus')); document.dispatchEvent(new Event('visibilitychange')); });
  await page.reload();
  await page.locator('.mainagents__row').first().waitFor({ timeout: 8000 });
  const rereadBy = Date.now() + 5000;
  while (reads < 2 && Date.now() < rereadBy) await page.waitForTimeout(100);
  check('A running check makes the page read the list again', reads >= 2, `${reads} reads`);
  await page.waitForTimeout(2000);
  check('It stops once the check has ended', reads <= 3, `${reads} reads`);
  await page.unroute('**/api/main-agents');

  /* An agent that waits is never folded away, whatever kind of question it asks. */
  const blocked = bench.service.attention.ask(caller, { requestId: randomUUID(), document: {
    schema: 'board.question/1', format: 'open', purpose: 'practice', title: 'Which design do you want for the queue?', ask: 'Which design?',
    comesFrom: 'The work on the queue stopped here.', standsNow: 'The agent waits for you.', accepts: { text: true },
  } } as never);
  // What a design question during a ticket holds. Its other fields do not matter here.
  bench.store.db.prepare("UPDATE input_requests SET payload=json_set(payload,'$.document.ticket',json(?)) WHERE id=?").run(JSON.stringify({ stakes: 'blocker', mode: 'design' }), blocked.id);
  await page.goto(`${bench.base}/`);
  const blockedRow = page.locator(`.today-now-card[data-request-id="${blocked.id}"]:visible`);
  check('A card that blocks an agent stays first on Today', await blockedRow.waitFor({ timeout: 8000 }).then(() => blockedRow.getAttribute('data-request-id')).then(id => id === blocked.id, () => false));
  check('Today states when the agent is unsure', await blockedRow.getByText('the agent is not sure: facts and unknowns first, your view first', { exact: true }).count() === 1);
  await blockedRow.getByRole('link', { name: 'Read the full stored question', exact: true }).click();
  const stakes = page.locator('.inbox-card-pane .qcard__stakes--blocker');
  await stakes.waitFor();
  check('Inbox says the card blocks an agent', await stakes.isVisible());

  /* Inbox cards of one kind are one row: named by what they are about, answered one by one or all at once. */
  const ticketCard = (name: string) => {
    bench.store.db.exec('BEGIN IMMEDIATE');
    const made = bench.service.attention.askSystemInTransaction({ requestId: randomUUID(), owner: 'board:work-reconciler', ref: randomUUID(), system: { kind: 'work-inactivity', assignmentId: randomUUID(), sessionId: worker.id }, observedAt: new Date().toISOString(), document: {
      schema: 'board.question/1', format: 'choose', purpose: 'decision', title: 'Close or keep this ticket?', ask: `Should we close “${name}”, or keep it open?`, why: 'The assignment is still open. Inactivity does not prove anything.',
      context: [{ type: 'text', md: 'A long explanation of the inactivity.' }], options: [{ id: 'close', label: 'Close the ticket', consequence: 'It closes.' }, { id: 'keep', label: 'Keep it open', consequence: 'It stays.' }], accepts: { text: true },
    } as never });
    bench.store.db.exec('COMMIT');
    return made;
  };
  const tickets = [1, 2, 3].map(number => ticketCard(`Ticket number ${number}`));
  await inboxList();
  const group = page.locator('.cgroupcards[data-group=tickets]');
  await group.waitFor({ timeout: 8000 });
  check('Three cards of one kind are one row', await group.count() === 1 && await page.getByText('3 tickets to check: their end is not confirmed').count() === 1);
  check('Its row does not repeat the question three times', !(await page.getByText('Close or keep this ticket?').count()));
  await shot('inbox-group');
  await group.locator('summary').click();
  check('Open, it names each ticket', await group.locator('.cgroupcards__name').allTextContents().then(names => [...names].sort().join() === 'Ticket number 1,Ticket number 2,Ticket number 3'));
  await shot('inbox-group-open');
  bench.answerDelay = 800;
  await timeNextClick('.cgroupcards__item button', 'Ticket number 1', ['.cgroupcards__item']);
  await group.locator('.cgroupcards__item', { hasText: 'Ticket number 1' }).getByRole('button', { name: 'Keep it open' }).click();
  const itemTime = await clickTime();
  check('One ticket leaves its group within 100 ms on a slow server', itemTime !== null && itemTime < 100, `${itemTime?.toFixed(0)} ms`);
  check('The other tickets stay, open', await group.locator('.cgroupcards__name').count() === 2 && await group.locator('.cgroupcards__name').first().isVisible());
  check('One answer goes to that ticket', (await savedAnswer(tickets[0].id))?.choice === 'keep');
  bench.answerDelay = 0;
  await inboxList();
  await group.locator('summary').click();
  // The server does not answer: each row says so, and a check sends the same answer, once.
  await page.route('**/api/requests/*/answer', route => route.fulfill({ status: 503, body: '{}' }));
  await group.getByRole('button', { name: 'Close all 2' }).click();
  await group.getByRole('button', { name: 'Yes, close 2' }).click();
  await group.locator('.cgroupcards__problem', { hasText: 'Not confirmed' }).first().waitFor({ timeout: 5000 }).catch(() => {});
  await page.waitForTimeout(300);
  const unconfirmed = await group.locator('.cgroupcards__problem', { hasText: 'Not confirmed' }).count();
  check('An answer that may not have arrived says so', unconfirmed === 2, `${unconfirmed} rows`);
  check('Nothing was saved meanwhile', tickets.slice(1).every(card => !bench.service.attention.get(card.id).answer));
  check('One toast says it for both', await page.locator('.toast--danger', { hasText: '2 answers are not confirmed' }).count() === 1);
  await shot('inbox-group-unconfirmed');
  await page.unroute('**/api/requests/*/answer');
  for (let tries = 0; tries < 6 && await group.getByRole('button', { name: 'Check the answer' }).count(); tries++) {
    await group.getByRole('button', { name: 'Check the answer' }).first().click();
    await page.waitForTimeout(400);
  }
  check('All at once answers the rest, after a second click', tickets.slice(1).every(card => bench.service.attention.get(card.id).answer?.choice === 'close'));

  /* All at once, on a slow server, and one answer fails: the cards leave at once, that one comes back in an open group, and the others are saved. */
  const mixed = ['Ticket Anna', 'Ticket Boris', 'Ticket Clara'].map(ticketCard);
  await inboxList();
  await group.locator('summary').click();
  const mixedPosts: string[] = [];
  const failsFor = (id: string) => async (route: Route) => {
    await new Promise(done => setTimeout(done, 300));
    if (!route.request().url().includes(encodeURIComponent(id))) return route.continue();
    mixedPosts.push(postedId(route.request().postData()));
    return route.fulfill({ status: 503, body: '{}' });
  };
  await page.route(answerRoute, failsFor(mixed[1].id));
  await group.getByRole('button', { name: 'Close all 3' }).click();
  await timeNextClick('.cgroupcards__bulk button', 'Ticket', ['.cgroupcards__item']);
  await group.getByRole('button', { name: 'Yes, close 3' }).click();
  const bulkTime = await clickTime();
  check('All at once takes the cards off within 100 ms on a slow server', bulkTime !== null && bulkTime < 100, `${bulkTime?.toFixed(0)} ms`);
  const failedItem = group.locator('.cgroupcards__item', { hasText: 'Ticket Boris' });
  check('The card that failed comes back, in an open group', await failedItem.getByText('Not confirmed').waitFor({ timeout: 3000 }).then(() => true, () => false));
  check('It can be checked', await failedItem.getByRole('button', { name: 'Check the answer' }).isVisible());
  check('The others are saved', (await savedAnswer(mixed[0].id))?.choice === 'close' && (await savedAnswer(mixed[2].id))?.choice === 'close');
  check('Nothing was saved for it', answersOf(mixed[1].id) === 0);
  check('The toast names it', await page.locator('.toast--danger', { hasText: 'Ticket Boris' }).count() === 1);
  await shot('inbox-group-one-failed');
  await page.unroute(answerRoute);
  await page.route(answerRoute, route => { mixedPosts.push(postedId(route.request().postData())); return route.continue(); });
  await failedItem.getByRole('button', { name: 'Check the answer' }).click();
  const mixedRetried = await savedAnswer(mixed[1].id);
  check('Its check sends the same answer, once', mixedPosts.length === 2 && mixedPosts[0] === mixedPosts[1] && mixedRetried?.requestId === mixedPosts[0] && answersOf(mixed[1].id) === 1, `${mixedPosts.length} sends, ${answersOf(mixed[1].id)} saved`);
  check('The group leaves with its last card', await group.waitFor({ state: 'detached', timeout: 3000 }).then(() => true, () => false));
  await page.unroute(answerRoute);

  /* A double-click answers one card: the next one has slid under the pointer, and it stays open. */
  // Three cards: with two, the bar for all at once leaves too, and the next card lands elsewhere.
  const twiceNames = ['Ticket Gus', 'Ticket Hana', 'Ticket Ivy'], twice = twiceNames.map(ticketCard);
  await inboxList();
  await group.locator('summary').click();
  const firstTwice = group.locator('.cgroupcards__item').first();
  const answeredTwice = twice[twiceNames.indexOf(await firstTwice.locator('.cgroupcards__name').textContent() ?? '')];
  await firstTwice.getByRole('button', { name: 'Keep it open' }).dblclick();
  check('A double-click answers the first card', (await savedAnswer(answeredTwice.id))?.choice === 'keep' && answersOf(answeredTwice.id) === 1);
  await page.waitForTimeout(200);
  const notTwice = twice.filter(ticket => ticket !== answeredTwice);
  check('It does not answer the next one', notTwice.every(ticket => answersOf(ticket.id) === 0), notTwice.map(ticket => answersOf(ticket.id)).join());
  await group.getByRole('button', { name: 'Close all 2' }).click();
  await group.getByRole('button', { name: 'Yes, close 2' }).click();
  for (const ticket of notTwice) await savedAnswer(ticket.id);
  await group.waitFor({ state: 'detached', timeout: 3000 });

  /* One answer has failed: the other cards stay, can be answered, and all at once leaves the failed one to its check. */
  const others = ['Ticket Dora', 'Ticket Emil', 'Ticket Fay'].map(ticketCard);
  await inboxList();
  await group.locator('summary').click();
  mixedPosts.length = 0;
  await page.route(answerRoute, failsFor(others[0].id));
  const doraItem = group.locator('.cgroupcards__item', { hasText: 'Ticket Dora' });
  await doraItem.getByRole('button', { name: 'Close the ticket' }).click();
  check('The failed one says so', await doraItem.getByText('Not confirmed').waitFor({ timeout: 3000 }).then(() => true, () => false));
  const emilClose = group.locator('.cgroupcards__item', { hasText: 'Ticket Emil' }).getByRole('button', { name: 'Close the ticket' });
  check('The others stay visible, and can be answered', await emilClose.isVisible() && await emilClose.isEnabled() && await group.locator('.cgroupcards__item', { hasText: 'Ticket Fay' }).isVisible());
  await shot('inbox-group-others-visible');
  check('All at once counts only what it can send', await group.getByRole('button', { name: 'Close all 2' }).count() === 1);
  await group.getByRole('button', { name: 'Close all 2' }).click();
  await group.getByRole('button', { name: 'Yes, close 2' }).click();
  check('They are saved', (await savedAnswer(others[1].id))?.choice === 'close' && (await savedAnswer(others[2].id))?.choice === 'close');
  check('The failed one is still there, and was not sent again', await doraItem.getByRole('button', { name: 'Check the answer' }).isVisible() && mixedPosts.length === 1, `${mixedPosts.length} sends`);
  await page.unroute(answerRoute);
  await page.route(answerRoute, route => { mixedPosts.push(postedId(route.request().postData())); return route.continue(); });
  await doraItem.getByRole('button', { name: 'Check the answer' }).click();
  const doraRetried = await savedAnswer(others[0].id);
  check('Its check saves it, once', mixedPosts.length === 2 && mixedPosts[0] === mixedPosts[1] && doraRetried?.requestId === mixedPosts[0] && answersOf(others[0].id) === 1, `${mixedPosts.length} sends, ${answersOf(others[0].id)} saved`);
  await page.unroute(answerRoute);
  await page.goto(`${bench.base}/inbox`);
  await page.locator('.inbox__inner').waitFor({ timeout: 8000 });
  await shot('inbox');

  /* Agents: by project, main agents on their own, no alarm. */
  await page.goto(`${bench.base}/agents`);
  await page.locator('.mainagents__row').first().waitFor({ timeout: 8000 });
  check('Main agents are listed', (await page.locator('.mainagents__row').count()) >= 2);
  const lookText = await page.getByText('Needs a look').evaluateAll(nodes => nodes.map(node => (node.parentElement?.parentElement?.textContent ?? '').slice(0, 160)));
  check('Agents has no "Needs a look"', !(await page.getByText('Needs a look').count()), lookText.join(' | ').slice(0, 300));
  check('Agents opens by project', await page.locator('.cgroup__toggle').count() > 0);
  await shot('agents');

  /* A picture made for the question, and his own view first: options in no fixed order, the recommendation hidden until he asks. */
  await page.emulateMedia({ colorScheme: 'dark' });
  const when = (lit: number) => ({ caption: 'When the job runs', html: `<div class="v-time">${['22:00 Today', '04:00 The job runs', '09:00 You read it'].map((text, index) => `<div class="${index === lit ? 'on' : ''}"><b>${text}</b></div>`).join('')}</div><div id="tried">not run</div><script>document.getElementById('tried').textContent='script ran';location.href='/probe-script'</script><meta http-equiv="refresh" content="0;url=/probe-refresh"><img src="/probe-image" alt=""><a id="out" style="pointer-events:auto" href="/probe-link">a link</a><form action="/probe-form"><button id="go" autofocus>go</button></form><svg width="120" height="24"><a id="svg"><set attributeName="href" to="/probe-svg"/><text y="20">svg link</text></a></svg><div><template shadowrootmode="open"><a href="/probe-shadow">shadow link</a></template></div>` });
  const timed = bench.service.attention.ask(caller, { requestId: randomUUID(), document: {
    schema: 'board.question/1', format: 'choose', purpose: 'decision', learning: 'high', title: 'Run it today or after 6 hours?', ask: 'When?',
    comesFrom: 'You asked for this to run at night.', standsNow: 'It runs by hand today.',
    options: ['a', 'b', 'c', 'd', 'e'].map(id => ({ id, label: `Time ${id}`, consequence: 'It changes when.', ...(id === 'a' ? { recommended: { reason: 'You are asleep.' } } : {}) })),
    preview: { today: when(0), options: { a: when(1), b: when(2), c: when(1), d: when(2), e: when(1) } },
    accepts: { text: true },
  } } as never);
  const probes: string[] = [];
  // A request the picture's policy refused also shows as a request. What counts is one that got an answer.
  page.on('response', response => { if (response.url().includes('/probe-')) probes.push(response.url()); });
  await page.goto(`${bench.base}/inbox/${encodeURIComponent(timed.id)}`);
  const picture = page.frameLocator('iframe.cscene__picture');
  await picture.locator('.v-time').waitFor({ timeout: 8000 });
  check('A card can show a picture made for the question', await picture.locator('.v-time > div').count() === 3);
  check('No script runs in a picture', await picture.locator('#tried').textContent() === 'not run', String(await picture.locator('#tried').textContent()));
  await page.waitForTimeout(1500);
  check('A picture sends no request: no script, no refresh, no image', !probes.length, probes.join(' '));
  const frameBox = (await page.locator('iframe.cscene__picture').boundingBox())!;
  for (const y of [20, 40, 60, 80, 100]) await page.mouse.click(frameBox.x + 40, frameBox.y + y);
  await page.locator('iframe.cscene__picture').evaluate((node: HTMLIFrameElement) => { const a = node.contentDocument!.querySelector('a'); a?.focus(); });
  for (let i = 0; i < 6; i++) { await page.keyboard.press('Tab'); await page.keyboard.press('Enter'); }
  await page.waitForTimeout(300);
  await page.goto(`${bench.base}/inbox/${encodeURIComponent(timed.id)}`);
  await picture.locator('.v-time').waitFor({ timeout: 8000 });
  check('A picture has no form or button', !(await picture.locator('#go').count()));
  check('A link in a picture goes nowhere', !probes.length, probes.join(' '));
  const pictureSize = await picture.locator('.v-time b').first().evaluate(node => parseFloat(getComputedStyle(node).fontSize));
  check('The picture text is readable', pictureSize >= 14, `${pictureSize} px`);
  const order = await page.locator('.qopts__item .qopts__label').allTextContents();
  check('The options follow the order of this card, all of them', order.join() === cardOrder(timed.id, ['a', 'b', 'c', 'd', 'e'].map(id => ({ id }))).map(option => `Time ${option.id}`).join(), order.join());
  await page.reload();
  await picture.locator('.v-time').waitFor({ timeout: 8000 });
  check('The order stays the same after a reload', (await page.locator('.qopts__item .qopts__label').allTextContents()).join() === order.join());
  check('The recommendation is hidden', !(await page.getByText('You are asleep.').count()) && !(await page.getByText(/^Recommended/).count()));
  const pictureBox = (await page.locator('iframe.cscene__picture').boundingBox())!;
  const pictureFill = await picture.locator('body').evaluate(node => node.scrollHeight);
  check('The picture fits what it shows, with no empty box', Math.abs(pictureBox.height - pictureFill) <= 6, `${Math.round(pictureBox.height)} px for ${pictureFill} px`);
  const reveal = (await page.getByRole('button', { name: 'Show the recommendation' }).boundingBox())!;
  check('The button for the recommendation is one line of text', reveal.height < 40, `${Math.round(reveal.height)} px`);
  const send = page.getByRole('button', { name: /Send to/ }).first();
  await send.scrollIntoViewIfNeeded();
  await page.evaluate(() => { const pane = [...document.querySelectorAll('*')].filter(node => node.scrollHeight > node.clientHeight + 4 && getComputedStyle(node).overflowY !== 'visible' && node.querySelector('.qopts')).pop(); pane?.scrollTo(0, pane.scrollHeight); });
  await page.waitForTimeout(100);
  const sendBox = (await send.boundingBox())!;
  const covered = await page.evaluate(({ x, y }) => { const top = document.elementFromPoint(x, y); return !top?.closest('button')?.textContent?.includes('Send to'); }, { x: sendBox.x + sendBox.width - 6, y: sendBox.y + sendBox.height / 2 });
  check('Nothing covers the send button', !covered);
  await shot('card-picture');
  await page.getByRole('button', { name: 'Show the recommendation' }).click();
  check('One click shows it', await page.getByText('Recommended: You are asleep.').count() === 1);
  await shot('card-picture-recommendation');
  await page.getByRole('button', { name: 'Hide the recommendation' }).click();
  check('And hides it', !(await page.getByText('You are asleep.').count()));

  /* A long chain, in the light theme: readable text, it scrolls, and the card stays inside the window. */
  await page.emulateMedia({ colorScheme: 'light' });
  const chain = (value: string) => ({ draw: {
    nodes: Array.from({ length: 12 }, (_, index) => ({ id: `s${index}`, kind: 'server' as const, label: `Server ${index + 1}`, value: index === 11 ? value : 'same' })),
    edges: Array.from({ length: 11 }, (_, index) => ({ from: `s${index}`, to: `s${index + 1}` })),
  } });
  const long = bench.service.attention.ask(caller, { requestId: randomUUID(), document: {
    schema: 'board.question/1', format: 'choose', purpose: 'decision', title: 'A long chain of servers', ask: 'Which one?',
    comesFrom: 'You asked for a test.', standsNow: 'Twelve servers run in a row.',
    options: [{ id: 'keep', label: 'Keep it', consequence: 'Nothing changes.' }, { id: 'move', label: 'Move the last', consequence: 'The last one moves.' }],
    preview: { today: chain('here'), options: { keep: chain('here'), move: chain('moved') } },
    accepts: { text: true },
  } } as never);
  await page.goto(`${bench.base}/inbox/${encodeURIComponent(long.id)}`);
  await page.locator('svg.cfig').first().waitFor({ timeout: 8000 });
  const chainText = await page.locator('.cfig-node__label').first().evaluate(node => { const box = node.getBoundingClientRect(), own = parseFloat(getComputedStyle(node).fontSize), svg = node.closest('svg')!, scale = svg.getBoundingClientRect().width / svg.viewBox.baseVal.width; return { size: own * scale, color: getComputedStyle(node).color, height: box.height }; });
  check('A long chain keeps readable text', chainText.size >= 13, `${chainText.size.toFixed(1)} px`);
  // Since #189 a chain too long for the card stacks top to bottom. Whatever the layout, every node must be fully visible
  // or reachable by scrolling the figure's own frame (overflow auto/scroll, scrollWidth covering the node). A node cut by
  // its SVG or by a frame that does not scroll fails. The frame stays inside the card.
  const reach = await page.evaluate(`${FIGURE_REACH}(${JSON.stringify('.inbox-card-pane .cfig-scroll')})`) as { frames: number; ok: boolean; cut: string[] };
  check('A long chain: every node is visible or reachable inside the card', reach.frames > 0 && reach.ok, JSON.stringify(reach));
  // The same check must refuse a truncated figure: a 280 px frame that hides overflow, its last node at x = 850.
  const truncated = await page.evaluate(`(() => {
    const card = document.createElement('div'); card.className = 'qcard synthetic-truncated'; card.style.cssText = 'position:fixed;left:0;top:0;width:320px';
    card.innerHTML = '<div class="cfig-scroll" style="width:280px;overflow:hidden"><svg width="280" height="60" style="display:block">'
      + '<g class="cfig-node" data-node="a"><rect x="10" y="10" width="80" height="40"/></g>'
      + '<g class="cfig-node" data-node="z"><rect x="850" y="10" width="80" height="40"/></g></svg></div>';
    document.body.append(card); return true;
  })()`).then(() => page.evaluate(`${FIGURE_REACH}(${JSON.stringify('.synthetic-truncated .cfig-scroll')})`) as Promise<{ frames: number; ok: boolean; cut: string[] }>);
  await page.evaluate(() => document.querySelector('.synthetic-truncated')?.remove());
  check('The reach check refuses a truncated figure', truncated.frames === 1 && !truncated.ok, JSON.stringify(truncated));
  // And a wide SVG in a 280 px frame that hides its overflow: the node is drawn, but no one can scroll to it.
  const hidden = await page.evaluate(`(() => {
    const card = document.createElement('div'); card.className = 'qcard synthetic-hidden'; card.style.cssText = 'position:fixed;left:0;top:0;width:320px';
    card.innerHTML = '<div class="cfig-scroll" style="width:280px;overflow:hidden"><svg width="1000" height="60" style="display:block">'
      + '<g class="cfig-node" data-node="z"><rect x="850" y="10" width="80" height="40"/></g></svg></div>';
    document.body.append(card); return true;
  })()`).then(() => page.evaluate(`${FIGURE_REACH}(${JSON.stringify('.synthetic-hidden .cfig-scroll')})`) as Promise<{ frames: number; ok: boolean; cut: string[] }>);
  await page.evaluate(() => document.querySelector('.synthetic-hidden')?.remove());
  check('The reach check refuses a node its frame hides', hidden.frames === 1 && !hidden.ok, JSON.stringify(hidden));
  check('The page itself does not scroll sideways', await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  const dark = await page.evaluate(() => { const parts = getComputedStyle(document.body).backgroundColor.match(/\d+(\.\d+)?/g)!.map(Number); return (parts[0] + parts[1] + parts[2]) / 3 < 128; });
  check('The light theme is on', !dark);
  await shot('card-long-light');
  /* The side chat: a panel at the right, your width, and out of the way on the Agents pages. */
  {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(`${bench.base}/tickets`);
  await page.locator('.cbubble').click();
  const panel = page.locator('aside.cdock');
  await panel.waitFor({ timeout: 8000 });
  const box = async () => (await panel.boundingBox())!;
  const mainWidth = async () => (await page.locator('main.main').boundingBox())!.width;
  const opened = await box();
  check('The chat takes half of the central area', Math.abs(opened.width - ((1280 - (await page.locator('main.main').boundingBox())!.x) / 2)) <= 1, `${opened.width} px`);
  check('The chat is a full-height panel on the right', opened.height === 800 && opened.x + opened.width === 1280 && opened.y === 0, JSON.stringify(opened));
  check('The page stays beside it, not under it', opened.x >= (await page.locator('main.main').boundingBox())!.x + (await mainWidth()) - 1);
  await shot('chat-panel-half');
  const drag = async (dx: number) => {
    const grip = (await page.locator('.cdock__resize').boundingBox())!;
    await page.mouse.move(grip.x + grip.width / 2, 300);await page.mouse.down();
    await page.mouse.move(grip.x + grip.width / 2 + dx, 300, { steps: 6 });await page.mouse.up();
  };
  await drag(-5000);
  check('Dragging stops where the page keeps its minimum', (await mainWidth()) >= 480, `page ${await mainWidth()} px`);
  await shot('chat-panel-widest');
  await drag(5000);await drag(90);
  const dragged = (await box()).width;
  await drag(-100);
  const chosen = (await box()).width;
  check('The mouse sets the width', chosen === dragged + 100 || chosen === 420, `${dragged} then ${chosen} px`);
  await page.reload();
  await panel.waitFor({ timeout: 8000 });
  check('The width survives a restart', (await box()).width === chosen, `${(await box()).width} px`);
  const composer = panel.locator('textarea').first();
  await composer.fill('A draft I am still writing');
  await page.locator('a[href="/agents"]').first().click();
  await page.waitForURL(/\/agents/);
  check('Arriving on Agents closes the chat', !(await panel.count()));
  check('The way back stays on screen', await page.locator('[data-assistant-launcher]').isVisible());
  await shot('agents-chat-closed');
  await page.locator('a[href="/tickets"]').first().click();
  await panel.waitFor({ timeout: 8000 });
  check('Leaving Agents brings it back at your width', (await box()).width === chosen, `${(await box()).width} px`);
  check('The draft is still there', (await panel.locator('textarea').first().inputValue()) === 'A draft I am still writing');
  await page.locator('a[href="/agents"]').first().click();
  await page.waitForURL(/\/agents/);
  await page.locator('[data-assistant-launcher]').click();
  await panel.waitFor({ timeout: 8000 });
  await page.reload();
  await panel.waitFor({ timeout: 8000 });
  check('Reopened on Agents, it stays open', await panel.isVisible());
  await page.goto(`${bench.base}/roles/coach`);
  await panel.waitFor({ timeout: 8000 });
  await page.locator('.cdock__tool[aria-label="Collapse the assistant"]').click();
  await page.locator('.rcompose, .nchat-composer').first().waitFor({ timeout: 12000 });
  const tab = (await page.locator('.cbubble').boundingBox())!;
  const send = (await page.locator('.rcompose, .nchat-composer').first().boundingBox())!;
  check('On a page with its own chat the button is a tab that covers nothing below', tab.y + tab.height < send.y && tab.x + tab.width === 1280, JSON.stringify(tab));
  await shot('role-tab');
  await page.locator('a[href="/tickets"]').first().click();
  await page.waitForURL(/\/tickets/);
  check('Closed by hand, it stays closed after', !(await panel.count()));
  await page.setViewportSize({ width: 390, height: 800 });
  await page.locator('.cbubble').click();
  await panel.waitFor({ timeout: 8000 });
  // Measured once it has opened: its animation moves it for a moment.
  await panel.evaluate(node => Promise.allSettled(node.getAnimations({ subtree: true }).map(animation => animation.finished)).then(() => true));
  const phone = await box();
  check('On a phone it is a full sheet', phone.width === 390 && phone.height === 800, JSON.stringify(phone));
  check('On a phone the page does not scroll sideways', await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  await page.waitForTimeout(350);
  await shot('chat-phone');
  await panel.getByRole('button', { name: 'Close the assistant', exact: true }).click();
  await panel.waitFor({ state: 'hidden' });
  await page.setViewportSize({ width: 1440, height: 900 });
  }
  /* Artifacts: the list beside the reader. */
  await artifactChecks({ bench, page, check, shot, caller, home });
  await screenChecks({ bench, page, check, shot, caller, home });
  check('No page error or console error', errors.length === 0, errors.slice(0, 3).join(' | ').slice(0, 300));
} catch (error) {
  failures.push(String(error));
  console.error(error);
  await shot('failure').catch(() => undefined);
} finally {
  await browser.close();
  await bench.stop();
}
console.error(failures.length ? `\n${failures.length} FAILED:\n${failures.join('\n')}` : `\nAll ${checks} checks pass.`);
process.exit(failures.length ? 1 : 0);
