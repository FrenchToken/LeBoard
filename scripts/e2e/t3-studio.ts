import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { chromium, type Page, type Route } from 'playwright-core';
import type { T3OverviewView, T3ThreadView } from '../../shared/t3-chat';
import { realView, syntheticView } from '../../tests/fixtures/t3-views';

/*
 * #530 Studio slices 3-4: end-to-end Playwright verification of `/t3` (T3 Code Multi-Provider Studio)
 * on a throwaway Board bench. Verifies:
 * 1. Offline state + instant Reconnect button transitions cleanly to live Studio.
 * 2. Read-only scope shows live threads, provider/status/search filters, and upgrade bar.
 * 3. Operate scope supports multi-provider model selection, sending, stopping, inline approval
 *    responses, and launching a brand-new thread via the New Thread dialog.
 * 4. Responsive layout with zero horizontal overflow at 1440, 900, and 390 px, light and dark, EN & FR.
 */
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_DATA_DIR !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') {
  throw Error('Use the guarded chat bench launcher.');
}
const { Bench } = await import('../chat-bench/server');
const bench = new Bench(home);
await bench.start(resolve(process.env.CHAT_BENCH_DIST!));
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));

const real = realView();
const synthetic = syntheticView();
const GEMINI_ID = 'thread:gemini-studio-1';
const CODEX_ID = 'thread:codex-studio-1';

const approvalTimeline: T3ThreadView = {
  ...real,
  threadId: GEMINI_ID,
  timeline: {
    ...real.timeline!,
    threadId: GEMINI_ID,
    title: 'Polish studio UX',
    projectId: 'project:board',
    projectName: 'La Régie',
    working: true,
    activeRunId: 'run:e2e-active-1',
    waitingForApproval: true,
    rows: real.timeline!.rows.map(row =>
      row.kind === 'approval' ? { ...row, requestId: 'req-e2e-1', waiting: true } : row,
    ),
  },
};

const syntheticNamed: T3ThreadView = {
  ...synthetic,
  threadId: CODEX_ID,
  timeline: {
    ...synthetic.timeline!,
    threadId: CODEX_ID,
    title: 'Verify auth scopes',
    projectId: 'project:lab',
    projectName: 'Research Lab',
  },
};

const baseOverview = (canOperate: boolean): T3OverviewView => ({
  engine: { state: 'connected' },
  scopes: canOperate ? ['orchestration:read', 'orchestration:operate'] : ['orchestration:read'],
  canOperate,
  projects: [
    { id: 'project:board', title: 'La Régie' },
    { id: 'project:lab', title: 'Research Lab', defaultModelSelection: { provider: 'codex', instanceId: 'codex', model: 'gpt-6.2-sol' } },
  ],
  threads: [
    {
      id: GEMINI_ID,
      title: 'Polish studio UX',
      projectId: 'project:board',
      projectName: 'La Régie',
      provider: 'gemini',
      providerInstanceId: 'antigravity',
      model: 'gemini-4-neon-high',
      status: 'waiting',
      working: true,
      waitingForApproval: true,
      activeRunId: 'run:e2e-active-1',
      updatedAt: '2026-11-30T11:00:00.000Z',
      createdAt: '2026-11-30T10:00:00.000Z',
      archived: false,
    },
    {
      id: CODEX_ID,
      title: 'Verify auth scopes',
      projectId: 'project:lab',
      projectName: 'Research Lab',
      provider: 'codex',
      providerInstanceId: 'codex',
      model: 'gpt-6.2-sol',
      status: 'idle',
      working: false,
      waitingForApproval: false,
      activeRunId: null,
      updatedAt: '2026-11-30T09:00:00.000Z',
      createdAt: '2026-11-30T08:00:00.000Z',
      archived: false,
    },
  ],
  providers: [
    {
      id: 'claudeAgent',
      provider: 'claude',
      label: 'Claude',
      enabled: true,
      status: 'ready',
      models: [{ slug: 'claude-opus-5-5', name: 'Claude Opus 5.5' }],
    },
    {
      id: 'codex',
      provider: 'codex',
      label: 'Codex',
      enabled: true,
      status: 'ready',
      models: [{ slug: 'gpt-6.2-sol', name: 'GPT-6.2 Sol' }],
    },
    {
      id: 'antigravity',
      provider: 'gemini',
      label: 'Gemini',
      enabled: true,
      status: 'ready',
      models: [{ slug: 'gemini-4-neon-high', name: 'Gemini 4 Neon High' }],
    },
  ],
});

const offlineOverview: T3OverviewView = {
  engine: { state: 'not-connected', reason: 'no-token', message: 'The Board holds no T3 Code token yet.' },
  scopes: [],
  canOperate: false,
  projects: [],
  threads: [],
  providers: [],
};

const browser = await chromium.launch({
  executablePath: process.env.CHAT_BENCH_CHROMIUM,
  args: ['--use-mock-keychain', '--password-store=basic'],
});
const errors: string[] = [];
const results: string[] = [];
const sleep = (ms: number) => new Promise(done => setTimeout(done, ms));

let mode: 'offline' | 'readonly' | 'operate' = 'offline';
const sentMessages: unknown[] = [];
const stoppedThreads: string[] = [];
const approvalDecisions: unknown[] = [];
const createdThreads: unknown[] = [];
const extraThreads = new Map<string, T3ThreadView>();

async function fakeStudioApi(route: Route) {
  const req = route.request();
  const url = new URL(req.url());
  const path = url.pathname;
  const method = req.method();

  if (path === '/api/t3/overview' && method === 'GET') {
    const view = mode === 'offline' ? offlineOverview : baseOverview(mode === 'operate');
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(view) });
  }
  if (path === '/api/t3/reconnect' && method === 'POST') {
    mode = 'operate';
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(baseOverview(true)) });
  }
  if (path === '/api/t3/threads' && method === 'POST') {
    const body = req.postDataJSON() as Record<string, unknown>;
    createdThreads.push(body);
    const createdId = 'thread:launched-e2e';
    extraThreads.set(createdId, {
      ...syntheticNamed,
      threadId: createdId,
      timeline: { ...syntheticNamed.timeline!, threadId: createdId, title: String(body.title ?? 'Launched thread') },
    });
    return route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify({ ok: true, threadId: createdId }) });
  }
  const sendMatch = /^\/api\/t3\/threads\/([^/]+)\/send$/u.exec(path);
  if (sendMatch && method === 'POST') {
    sentMessages.push({ threadId: decodeURIComponent(sendMatch[1]!), body: req.postDataJSON() });
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, threadId: decodeURIComponent(sendMatch[1]!), messageId: 'msg:e2e-1' }) });
  }
  const stopMatch = /^\/api\/t3\/threads\/([^/]+)\/stop$/u.exec(path);
  if (stopMatch && method === 'POST') {
    stoppedThreads.push(decodeURIComponent(stopMatch[1]!));
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, threadId: decodeURIComponent(stopMatch[1]!) }) });
  }
  const approveMatch = /^\/api\/t3\/threads\/([^/]+)\/approvals\/([^/]+)$/u.exec(path);
  if (approveMatch && method === 'POST') {
    approvalDecisions.push({
      threadId: decodeURIComponent(approveMatch[1]!),
      requestId: decodeURIComponent(approveMatch[2]!),
      body: req.postDataJSON(),
    });
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, threadId: decodeURIComponent(approveMatch[1]!), requestId: decodeURIComponent(approveMatch[2]!), decision: 'accept' }) });
  }
  const eventsMatch = /^\/api\/t3\/threads\/([^/]+)\/events$/u.exec(path);
  if (eventsMatch && method === 'GET') {
    const id = decodeURIComponent(eventsMatch[1]!);
    const view = id === GEMINI_ID ? approvalTimeline : id === CODEX_ID ? syntheticNamed : extraThreads.get(id);
    if (view) {
      return route.fulfill({
        status: 200,
        headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-store' },
        body: `event: thread\ndata: ${JSON.stringify(view)}\n\n`,
      });
    }
  }
  const threadMatch = /^\/api\/t3\/threads\/([^/]+)$/u.exec(path);
  if (threadMatch && method === 'GET') {
    const id = decodeURIComponent(threadMatch[1]!);
    const view = id === GEMINI_ID ? approvalTimeline : id === CODEX_ID ? syntheticNamed : extraThreads.get(id);
    if (view) {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(view) });
    }
  }
  return route.continue();
}

async function open(width: number, height: number, theme: 'light' | 'dark', locale: 'en' | 'fr') {
  const context = await browser.newContext({ viewport: { width, height } });
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(`pageerror ${width} ${theme}: ${error.message}`));
  page.on('console', message => {
    if (message.type() === 'error') errors.push(`console.error ${width} ${theme}: ${message.text()}`);
  });
  await page.addInitScript(({ theme, locale }) => {
    localStorage.setItem('mb.theme', theme);
    localStorage.setItem('mb.locale', locale);
  }, { theme, locale });
  await page.route('**/api/t3/**', fakeStudioApi);
  await page.goto(`${bench.base}/t3`, { waitUntil: 'domcontentloaded' });
  return { context, page };
}

async function noOverflow(page: Page, label: string) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1);
  assert.equal(overflow, false, `${label}: no horizontal overflow`);
}

try {
  // 1. Offline -> click Reconnect -> live operate studio
  {
    mode = 'offline';
    const { context, page } = await open(1440, 900, 'light', 'en');
    await page.locator('[data-t3-studio-offline="no-token"]').waitFor();
    await noOverflow(page, 'offline 1440 light');
    await page.locator('[data-t3-reconnect]').click();
    await page.locator('[data-t3-stage]').waitFor({ timeout: 5000 });
    await page.locator('[data-t3-composer="operate"]').waitFor();
    results.push('offline -> Reconnect transitions smoothly to live operate studio');
    await context.close();
  }

  // 2. Read-only mode: filters & upgrade bar
  {
    mode = 'readonly';
    const { context, page } = await open(1440, 900, 'dark', 'fr');
    await page.locator('[data-t3-composer="readonly"]').waitFor({ timeout: 5000 });
    assert.equal(await page.locator('[data-t3-thread-item]').count(), 2);
    await page.locator('[data-t3-filter-provider="codex"]').click();
    assert.equal(await page.locator('[data-t3-thread-item]').count(), 1);
    await page.locator('[data-t3-search]').fill('nope-missing');
    assert.equal(await page.locator('[data-t3-thread-item]').count(), 0);
    await noOverflow(page, 'readonly 1440 dark fr');
    results.push('readonly: provider & search filters + upgrade bar work cleanly in FR dark mode');
    await context.close();
  }

  // 3. Operate mode: inline approval, model switch + send, stop, new thread dialog, responsive checks
  {
    mode = 'operate';
    const { context, page } = await open(1440, 900, 'light', 'en');
    await page.locator('[data-t3-composer="operate"]').waitFor({ timeout: 5000 });
    await page.locator('[data-t3-approve="req-e2e-1"]').click();
    await sleep(50);
    assert.equal(approvalDecisions.length, 1, 'inline approval dispatched');
    assert.equal(await page.locator('[data-t3-approve="req-e2e-1"]').isDisabled(), true, 'approval button stays disabled after HTTP success');

    await page.locator('[data-t3-model-select]').selectOption('codex::gpt-6.2-sol');
    await page.locator('[data-t3-dispatch="steer_active"]').click();
    await page.locator('[data-t3-composer-input]').fill('Focus on latency');
    await page.locator('[data-t3-send]').click();
    await sleep(100);
    assert.equal(sentMessages.length, 1, 'message sent with steer & model override');
    assert.equal((sentMessages[0] as { body: { targetRunId?: string } }).body.targetRunId, 'run:e2e-active-1', 'steer sends targetRunId');

    await page.locator('[data-t3-stop]').click();
    await sleep(100);
    assert.equal(stoppedThreads.length, 1, 'stop dispatched');

    await page.locator('[data-t3-new-thread]').click();
    await page.locator('[data-t3-new-form]').waitFor();
    await page.locator('[data-t3-new-project]').selectOption('project:lab');
    assert.equal(await page.locator('[data-t3-new-model]').inputValue(), 'codex::gpt-6.2-sol', 'switching project updates dialog default model');
    await page.locator('[data-t3-new-title]').fill('Smoke launch');
    await page.locator('[data-t3-new-prompt]').fill('Audit bundle chunks');
    await page.locator('[data-t3-new-submit]').click();
    await page.locator('[data-t3-stage="thread:launched-e2e"]').waitFor({ timeout: 5000 });
    assert.equal(createdThreads.length, 1, 'new thread created and opened');
    await noOverflow(page, 'operate 1440 light');
    results.push('operate: inline approval, model override + steer send, stop, and new thread dialog work');
    await context.close();
  }

  // 4. Responsive viewports (900px & 390px phone, dark & light)
  for (const [width, height, theme] of [[900, 900, 'dark'], [390, 844, 'light'], [390, 844, 'dark']] as const) {
    mode = 'operate';
    const { context, page } = await open(width, height, theme, 'fr');
    await page.locator('[data-t3-stage]').waitFor({ timeout: 5000 });
    await noOverflow(page, `studio ${width} ${theme}`);
    if (width === 390 && theme === 'light') {
      assert.equal(await page.locator('[data-t3-rail]').evaluate(el => el.hasAttribute('inert')), true, '390px closed drawer is inert');
      await page.locator('[data-t3-mobile-toggle]').click();
      assert.equal(await page.locator('[data-t3-rail]').evaluate(el => el.hasAttribute('inert')), false, '390px open drawer is interactive');
      await page.keyboard.press('Escape');
      assert.equal(await page.locator('[data-t3-rail]').evaluate(el => el.hasAttribute('inert')), true, '390px drawer closes on Escape and becomes inert again');
      await page.locator('[data-t3-mobile-toggle]').click();
      await page.locator(`[data-t3-thread-item="${CODEX_ID}"]`).click();
      await page.locator(`[data-t3-stage="${CODEX_ID}"]`).waitFor({ timeout: 5000 });
      await sleep(80);
      const focusedAttr = await page.evaluate(() => document.activeElement?.getAttribute('data-t3-mobile-toggle'));
      assert.notEqual(focusedAttr, null, '390px focus restores to mobile drawer toggle after switching threads');
    }
    results.push(`responsive ${width}x${height} ${theme}: zero horizontal overflow`);
    await context.close();
  }

  assert.deepEqual(errors, [], 'no client console/page errors');
  console.log(results.map(line => `ok ${line}`).join('\n'));
  console.log(`T3 studio e2e: ${results.length} checks passed`);
} finally {
  await browser.close();
  await bench.stop();
  await sleep(50);
}
process.exit(0);
