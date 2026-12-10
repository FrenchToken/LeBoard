import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, type Page } from 'playwright-core';
import { harvestKickoffCandidates } from '../../server/kickoff-harvester';
import type { WorkPacket } from '../../server/work-brief-source';

// Run only with: node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/kickoff-harvester.ts --no-write -- --out <dir>
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') {
  throw Error('Run under scripts/chat-bench/run.ts.');
}
const outAt = process.argv.indexOf('--out');
const out = resolve(outAt >= 0 ? process.argv[outAt + 1] : '.local/e2e/kickoff-harvester');
mkdirSync(out, { recursive: true });

const { Bench } = await import('../chat-bench/server');
const bench = new Bench();
await bench.start(process.env.CHAT_BENCH_DIST!);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));

const packet: WorkPacket = {
  day: '2026-11-29',
  timezone: 'Europe/Paris',
  window: { start: '2026-11-29T00:00:00.000Z', end: '2026-11-30T00:00:00.000Z' },
  sources: [
    {
      session: {
        id: 'claude:e2e-kickoff-1',
        provider: 'claude',
        title: 'Webhook signature audit',
        cwd: '/workspace/master-board',
        repository: 'example/master-board',
        startedAt: '2026-11-29T17:00:00.000Z',
        updatedAt: '2026-11-29T18:00:00.000Z',
        origin: 'local',
        parentId: null,
        hasSubagents: false,
      },
      messages: [
        {
          id: 'm1',
          role: 'assistant',
          at: '2026-11-29T17:10:00.000Z',
          text: 'Remaining bug in server/webhook.ts: retry worker drops signature headers on 429.',
        },
        {
          id: 'm2',
          role: 'assistant',
          at: '2026-11-29T17:20:00.000Z',
          text: 'Follow-up needed: src/views/Work.tsx keyboard shortcut focus trap on escape.',
        },
      ],
      linkedTickets: [],
      linkedPrs: [],
      projectHint: 'master-board',
    },
  ],
  truncated: false,
  scannedFiles: 1,
  includedSessions: 1,
};

const harvested = harvestKickoffCandidates(packet, '2026-11-29');
assert.equal(harvested.length, 2, 'should harvest 2 synthetic proposals');
bench.service.kickoff.ingestExtracted('2026-11-29', harvested);

const settle = async (page: Page) => {
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(250);
};

let checks = 0;
const check = (cond: unknown, msg: string) => {
  assert.ok(cond, msg);
  checks += 1;
};

const browser = await chromium.launch({
  executablePath: process.env.CHAT_BENCH_CHROMIUM,
  args: ['--use-mock-keychain', '--password-store=basic', '--no-first-run', '--no-default-browser-check'],
});
const errors: string[] = [];
try {
  // 1. Owner flow on Today -> promote bug -> open created Work item -> reload Work -> snooze remaining
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, reducedMotion: 'reduce' });
  const page = await context.newPage();
  page.on('pageerror', (e) => errors.push(e.message));

  await page.goto(bench.base);
  await settle(page);

  const strip = page.locator('[data-kickoff-surface="today"]');
  await strip.waitFor();
  const rows = strip.locator('[data-kickoff-id]');
  check((await rows.count()) === 2, 'Today shows 2 harvested kickoff proposals');

  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1);
  check(!overflow, 'Today has no horizontal overflow with kickoff strip');
  await page.screenshot({ path: join(out, 'today-kickoff.png') });

  // Promote the bug proposal (server/webhook.ts)
  const bugRow = strip.locator('[data-kickoff-id]', { hasText: 'server/webhook.ts' });
  await bugRow.locator('.kickoff-btn-promote').click();
  await page.waitForTimeout(450);

  check((await strip.locator('[data-kickoff-id]').count()) === 1, 'After promote, 1 proposal remains in Today queue');
  const promotedLink = strip.locator('.kickoff-strip__open');
  await promotedLink.waitFor();
  const ticketHref = await promotedLink.getAttribute('href');
  check(ticketHref && ticketHref.startsWith('/work/item/local%3A'), `Promoted link targets local ticket (${ticketHref})`);

  // Open created Work item page
  await promotedLink.click();
  await page.waitForURL(/\/work\/item\/local%3A/);
  await page.locator('main').getByText('server/webhook.ts').first().waitFor({ timeout: 10_000 });
  check(page.url().includes('/work/item/local%3A'), 'Navigated to created local ticket page');
  check((await page.locator('main').innerText()).includes('server/webhook.ts'), 'Work item page displays harvested target ref');

  // Navigate to Work view -> see remaining 1 proposal in Harvest Queue
  await page.goto(`${bench.base}/work`);
  await settle(page);
  const workStrip = page.locator('[data-kickoff-surface="work"]');
  await workStrip.waitFor();
  check((await workStrip.locator('[data-kickoff-id]').count()) === 1, 'Work shows remaining 1 proposal');

  // Snooze the remaining proposal
  await workStrip.locator('button[title="Snooze 24h"]').click();
  await page.waitForTimeout(450);
  check((await page.locator('[data-kickoff-surface="work"]').count()) === 0, 'Work kickoff strip disappears once empty');

  // Reload Today -> still empty
  await page.goto(bench.base);
  await settle(page);
  check((await page.locator('[data-kickoff-surface="today"]').count()) === 0, 'Today kickoff strip remains empty after reload');
  await context.close();

  // 2. Observer mode hides kickoff strip even when pending proposals exist
  const packet2: WorkPacket = {
    ...packet,
    sources: [
      {
        ...packet.sources[0]!,
        session: { ...packet.sources[0]!.session, id: 'claude:e2e-kickoff-2' },
        messages: [
          {
            id: 'm3',
            role: 'assistant',
            at: '2026-11-29T19:00:00.000Z',
            text: 'Security risk in server/auth.ts: observer session cookie lacks SameSite flag.',
          },
        ],
      },
    ],
  };
  bench.service.kickoff.ingestExtracted('2026-11-29', harvestKickoffCandidates(packet2, '2026-11-29'));
  check(bench.service.kickoff.snapshot().proposals.length === 1, 'Seeded 1 fresh proposal for observer check');

  const obsCtx = await browser.newContext({ viewport: { width: 1440, height: 1000 }, reducedMotion: 'reduce' });
  const obsPage = await obsCtx.newPage();
  obsPage.on('pageerror', (e) => errors.push(e.message));
  await obsPage.goto(`${bench.base}/?observer=1`);
  await settle(obsPage);
  check((await obsPage.locator('[data-kickoff-surface]').count()) === 0, 'Observer mode renders zero kickoff strip');
  const obsHtml = await obsPage.content();
  check(!obsHtml.includes('server/auth.ts'), 'Observer DOM contains zero proposal text');
  await obsCtx.close();

  check(errors.length === 0, `no browser errors: ${errors.join(' | ')}`);
  console.log(`Kickoff harvester e2e: ${checks} assertions passed; captures in ${out}.`);
} finally {
  await browser.close();
  await bench.stop();
}
