import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { Hono } from 'hono';
import {
  EVENING_BLOCK_TOTAL_MINUTES,
  EVENING_BLOCK_TOTAL_QUESTIONS,
  EVENING_STAGES,
  type EveningAnswerResponse,
  type EveningBlockHistoryResponse,
  type EveningBlockTodayResponse,
  type EveningYoutubeLogResponse,
} from '../shared/evening-block';
import {
  EVENING_BLOCK_GET_ROUTES,
  EveningBlockEngine,
  EveningBlockScheduler,
  MAX_JSONL_LINE_CHARS,
  computeNextReviewSchedule,
  evaluateAnswerAgainstRubric,
  harvestLocalTranscriptSignals,
  registerEveningBlockRoutes,
} from '../server/evening-block';
import { newUserConfig, type Runtime } from '../server/config';
import { BoardStore } from '../server/store';
import {
  YoutubeLogStore,
  cleanYoutubeTitle,
  harvestBrowserYoutubeHistory,
  harvestYoutubeWatches,
  parseYoutubeUrl,
  unixMsToChromiumMicros,
} from '../server/youtube-history';

/* Synthetic data only: no real personal names, domains, or private topics. */

function createSyntheticBrowserHistoryDb(dir: string, nowMs: number): string {
  const dbPath = join(dir, 'History');
  const db = new DatabaseSync(dbPath);
  db.exec(`
    CREATE TABLE urls (
      id INTEGER PRIMARY KEY,
      url TEXT NOT NULL,
      title TEXT,
      last_visit_time INTEGER NOT NULL
    );
    CREATE TABLE visits (
      id INTEGER PRIMARY KEY,
      url INTEGER NOT NULL,
      visit_time INTEGER NOT NULL
    );
  `);

  const recent1 = unixMsToChromiumMicros(nowMs - 2 * 3_600_000);
  const recent2 = unixMsToChromiumMicros(nowMs - 4 * 3_600_000);
  const recentDup = unixMsToChromiumMicros(nowMs - 1 * 3_600_000);
  const oldVisit = unixMsToChromiumMicros(nowMs - 48 * 3_600_000);

  const insertUrl = db.prepare('INSERT INTO urls(id, url, title, last_visit_time) VALUES(?, ?, ?, ?)');
  const insertVisit = db.prepare('INSERT INTO visits(id, url, visit_time) VALUES(?, ?, ?)');

  // 1. Valid recent youtube.com/watch visit
  insertUrl.run(1, 'https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=42s', '(2) FlashAttention Memory Hierarchy - YouTube', recent1);
  insertVisit.run(1, 1, recent1);
  // Duplicate visit for same videoId with newer timestamp
  insertVisit.run(2, 1, recentDup);

  // 2. Valid recent youtu.be visit with generic title (for oEmbed enrichment)
  insertUrl.run(2, 'https://youtu.be/abc123XYZ_9', 'YouTube', recent2);
  insertVisit.run(3, 2, recent2);

  // 3. Shorts URL (must be filtered out)
  insertUrl.run(3, 'https://www.youtube.com/shorts/shortVid123', 'Quick Clip - YouTube', recent1);
  insertVisit.run(4, 3, recent1);

  // 4. YouTube homepage (must be filtered out)
  insertUrl.run(4, 'https://www.youtube.com/', 'YouTube', recent1);
  insertVisit.run(5, 4, recent1);

  // 5. Old visit > 24h ago (must be excluded from 24h window)
  insertUrl.run(5, 'https://www.youtube.com/watch?v=oldVideo999', 'Old Lecture - YouTube', oldVisit);
  insertVisit.run(6, 5, oldVisit);

  db.close();
  return dbPath;
}

function createSyntheticGitRepo(dir: string): string {
  const repoDir = join(dir, 'sample-repo');
  mkdirSync(repoDir, { recursive: true });
  execFileSync('git', ['init', '-b', 'main'], { cwd: repoDir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.name', 'Synthetic Tester'], { cwd: repoDir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.email', 'tester@example.invalid'], { cwd: repoDir, stdio: 'ignore' });
  writeFileSync(join(repoDir, 'engine.ts'), 'export const version = 1;\n', 'utf8');
  execFileSync('git', ['add', '.'], { cwd: repoDir, stdio: 'ignore' });
  execFileSync('git', ['commit', '-m', 'fix(cache): bound LRU eviction under concurrent reads'], { cwd: repoDir, stdio: 'ignore' });
  return repoDir;
}

function createSyntheticService(root: string, opts: { tenant?: boolean; timeZone?: string } = {}) {
  const store = new BoardStore(join(root, 'board.sqlite'));
  const config = { ...newUserConfig(), timezone: opts.timeZone ?? 'UTC' };
  const runtime: Runtime = {
    config,
    dataDir: root,
    home: root,
    demo: false,
    port: 47831,
    tenant: opts.tenant ?? false,
  };
  return {
    store,
    runtime,
    close() {
      store.close();
    },
  };
}

test('parseYoutubeUrl accepts watch and youtu.be URLs and rejects Shorts and homepages', () => {
  assert.deepEqual(parseYoutubeUrl('https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=120'), {
    videoId: 'dQw4w9WgXcQ',
    canonicalUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
  });
  assert.deepEqual(parseYoutubeUrl('https://youtu.be/abc123XYZ_9?si=token'), {
    videoId: 'abc123XYZ_9',
    canonicalUrl: 'https://www.youtube.com/watch?v=abc123XYZ_9',
  });
  assert.equal(parseYoutubeUrl('https://www.youtube.com/shorts/dQw4w9WgXcQ'), null);
  assert.equal(parseYoutubeUrl('https://www.youtube.com/'), null);
  assert.equal(parseYoutubeUrl('https://www.youtube.com/feed/subscriptions'), null);
  assert.equal(parseYoutubeUrl('https://example.com/watch?v=dQw4w9WgXcQ'), null);
  assert.equal(cleanYoutubeTitle('(5) Transformer KV Cache Explained - YouTube', 'dQw4w9WgXcQ'), 'Transformer KV Cache Explained');
});

test('browser YouTube history harvests via safe temp copy even while source DB is open, enriches oEmbed, and respects tenant isolation', async () => {
  const root = mkdtempSync(join(tmpdir(), 'evening-yt-test-'));
  try {
    const nowMs = Date.parse('2026-12-07T18:00:00.000Z');
    const historyPath = createSyntheticBrowserHistoryDb(root, nowMs);

    // Hold an open write transaction on the browser DB to simulate a live locked browser!
    const liveBrowserDb = new DatabaseSync(historyPath);
    liveBrowserDb.exec('BEGIN IMMEDIATE');
    try {
      const harvested = harvestBrowserYoutubeHistory({
        nowMs,
        windowHours: 24,
        historyFiles: [{ browser: 'Chrome', path: historyPath }],
      });
      assert.equal(harvested.browsersScanned.length, 1);
      assert.equal(harvested.items.length, 2, 'excludes Shorts, homepage, old visits, and deduplicates by videoId');
      assert.equal(harvested.items[0].videoId, 'dQw4w9WgXcQ');
      assert.equal(harvested.items[0].title, 'FlashAttention Memory Hierarchy');
      assert.equal(harvested.items[1].videoId, 'abc123XYZ_9');

      // Tenant mode must completely skip host browser history
      const tenantHarvest = harvestBrowserYoutubeHistory({
        nowMs,
        windowHours: 24,
        tenantMode: true,
        historyFiles: [{ browser: 'Chrome', path: historyPath }],
      });
      assert.equal(tenantHarvest.items.length, 0);
      assert.ok(tenantHarvest.notices.some(n => /tenant/i.test(n)));
    } finally {
      liveBrowserDb.exec('ROLLBACK');
      liveBrowserDb.close();
    }

    // Merge with manual SQLite log + oEmbed enrichment
    const store = new BoardStore(join(root, 'board.sqlite'));
    try {
      const ytStore = new YoutubeLogStore(store.db, () => nowMs);
      const mockFetch: typeof fetch = async (input) => {
        const url = String(input);
        if (url.includes('abc123XYZ_9')) {
          return new Response(JSON.stringify({ title: 'Distributed Consensus Visualized', author_name: 'Systems Lab' }), { status: 200 });
        }
        return new Response('not found', { status: 404 });
      };

      const manual = await ytStore.addYoutubeWatch(
        { url: 'https://youtu.be/manualVid01', title: 'SQLite WAL Internals' },
        { enrichOembed: false },
      );
      assert.equal(manual.videoId, 'manualVid01');

      const combined = await harvestYoutubeWatches(ytStore, {
        nowMs,
        historyFiles: [{ browser: 'Chrome', path: historyPath }],
        fetchImpl: mockFetch,
        enrichOembed: true,
      });
      assert.equal(combined.items.length, 3);
      const enriched = combined.items.find(i => i.videoId === 'abc123XYZ_9');
      assert.equal(enriched?.title, 'Distributed Consensus Visualized');
      assert.equal(enriched?.channel, 'Systems Lab');

      // Offline fallback never throws
      const offlineFetch: typeof fetch = async () => { throw new Error('offline'); };
      const offlineCombined = await harvestYoutubeWatches(ytStore, {
        nowMs,
        historyFiles: [{ browser: 'Chrome', path: historyPath }],
        fetchImpl: offlineFetch,
        enrichOembed: true,
      });
      assert.equal(offlineCombined.items.length, 3);
    } finally {
      store.close();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('local JSONL transcript harvester safely skips >32k oversized lines without crashing', () => {
  const root = mkdtempSync(join(tmpdir(), 'evening-jsonl-test-'));
  try {
    const claudeDir = join(root, 'claude-proj');
    mkdirSync(claudeDir, { recursive: true });
    const hugeBlob = 'x'.repeat(MAX_JSONL_LINE_CHARS + 50_000);
    const jsonlContent = [
      JSON.stringify({ type: 'user', timestamp: '2026-12-07T15:00:00.000Z', message: { role: 'user', content: 'Debug why SQLite query latency spikes during batch writes.' } }),
      JSON.stringify({ type: 'assistant', timestamp: '2026-12-07T15:01:00.000Z', message: { role: 'assistant', content: hugeBlob } }),
      JSON.stringify({ type: 'assistant', timestamp: '2026-12-07T15:02:00.000Z', message: { role: 'assistant', content: 'Root cause: missing index and unbatched transaction causing fsync lock contention.' } }),
    ].join('\n');
    writeFileSync(join(claudeDir, 'session-1.jsonl'), jsonlContent, 'utf8');

    const result = harvestLocalTranscriptSignals({
      claudeRoots: [claudeDir],
      codexRoots: [],
      cutoffMs: Date.now() - 24 * 3_600_000,
    });
    assert.equal(result.truncatedLines, 1, 'oversized >32k line is counted and safely skipped');
    assert.equal(result.items.length, 1);
    assert.match(result.items[0].title, /SQLite query latency/i);
    assert.match(result.items[0].summary, /fsync lock contention/i);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('rigid 30-min 12-question 4-stage generation, LLM failure fallback, rubric reveal, spaced repetition carry-over, and daily streak', async () => {
  const root = mkdtempSync(join(tmpdir(), 'evening-engine-test-'));
  const svc = createSyntheticService(root, { timeZone: 'UTC' });
  try {
    let clockMs = Date.parse('2026-12-07T18:30:00.000Z');
    const historyPath = createSyntheticBrowserHistoryDb(root, clockMs);
    const gitRepo = createSyntheticGitRepo(root);
    const claudeDir = join(root, 'claude-sessions');
    mkdirSync(claudeDir, { recursive: true });
    writeFileSync(
      join(claudeDir, 'debug-race.jsonl'),
      JSON.stringify({
        type: 'user',
        timestamp: new Date(clockMs - 3600_000).toISOString(),
        message: { role: 'user', content: 'Fix stale cache race condition when invalidating ETag after POST mutation.' },
      }) + '\n',
      'utf8',
    );

    // Seed Board DB task + news reading interaction
    svc.store.db.prepare(
      'INSERT INTO local_tasks(id, title, body, status, created_at, updated_at) VALUES(?, ?, ?, ?, ?, ?)',
    ).run('task-1', 'Harden WAL checkpoint strategy', 'Verify read-only copies never lock active SQLite writers.', 'In progress', new Date(clockMs - 7200_000).toISOString(), new Date(clockMs - 1800_000).toISOString());

    svc.store.db.exec(`
      CREATE TABLE IF NOT EXISTS news_editions (id TEXT PRIMARY KEY, date TEXT NOT NULL UNIQUE, payload TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS news_interactions (id TEXT PRIMARY KEY, edition_id TEXT NOT NULL, target_id TEXT NOT NULL, kind TEXT NOT NULL, at TEXT NOT NULL, at_ms INTEGER NOT NULL);
    `);
    svc.store.db.prepare('INSERT INTO news_editions(id, date, payload) VALUES(?, ?, ?)').run(
      'ed-1',
      '2026-12-07',
      JSON.stringify({
        brief: {
          stories: [{ id: 'story-1', title: 'Speculative Decoding Speedups in Production', summary: 'Draft models reduce decode latency by 2.3x with lossless verification.', url: 'https://example.invalid/spec-decode' }],
        },
      }),
    );
    svc.store.db.prepare('INSERT INTO news_interactions(id, edition_id, target_id, kind, at, at_ms) VALUES(?, ?, ?, ?, ?, ?)').run(
      'int-1', 'ed-1', 'story-1', 'opened', new Date(clockMs - 3000_000).toISOString(), clockMs - 3000_000,
    );

    const engine = new EveningBlockEngine(svc, {
      now: () => clockMs,
      timeZone: 'UTC',
      historyFiles: [{ browser: 'Chrome', path: historyPath }],
      claudeRoots: [claudeDir],
      codexRoots: [],
      gitRepos: [gitRepo],
      enrichOembed: false,
      // Simulate an LLM failure to prove guaranteed deterministic fallback!
      llmEnricher: async () => { throw new Error('COURSE_MODEL_FAILED'); },
    });

    const day1 = await engine.generateBlock({ date: '2026-12-07' });
    assert.equal(day1.date, '2026-12-07');
    assert.equal(day1.generatorMode, 'deterministic');
    assert.equal(day1.totalQuestions, EVENING_BLOCK_TOTAL_QUESTIONS);
    assert.equal(day1.totalMinutes, EVENING_BLOCK_TOTAL_MINUTES);
    assert.equal(day1.questions.length, 12);
    assert.equal(day1.questions.reduce((s, q) => s + q.estimatedMinutes, 0), 30);

    // Verify exact 4-stage pedagogy structure
    for (const spec of EVENING_STAGES) {
      const stageQs = day1.questions.filter(q => q.stage === spec.stage);
      assert.equal(stageQs.length, spec.questionCount, `Stage ${spec.stage} must have ${spec.questionCount} questions`);
      assert.equal(
        stageQs.reduce((s, q) => s + q.estimatedMinutes, 0),
        spec.minutes,
        `Stage ${spec.stage} must total ${spec.minutes} minutes`,
      );
    }

    // Verify all 4 signals were harvested
    assert.ok(day1.counts.youtube >= 2);
    assert.ok(day1.counts.chat >= 1);
    assert.ok(day1.counts.work >= 2);
    assert.ok(day1.counts.reading >= 1);

    // Verify modelAnswer and rubricPoints are sealed before reveal
    for (const q of day1.questions) {
      assert.equal(q.revealed, false);
      assert.equal(q.modelAnswer, null);
      assert.deepEqual(q.rubricPoints, []);
    }

    // Reveal Q1 first without rating -> unlocks sealed answer & computes rubric coverage
    const revealRes = engine.answerQuestion('2026-12-07', {
      questionId: day1.questions[0].id,
      answer: 'The motivating problem is memory bandwidth bottlenecks; the core mechanism tiles SRAM blocks with a trade-off in recomputation.',
      revealOnly: true,
    });
    assert.equal(revealRes.question.revealed, true);
    assert.ok(revealRes.question.modelAnswer && revealRes.question.modelAnswer.length > 20);
    assert.ok(revealRes.question.rubricPoints.length >= 3);
    assert.ok((revealRes.question.rubricCoverage ?? 0) > 0);
    assert.equal(revealRes.block.status, 'in_progress');

    // Rate Q1 Missed, Q2 Shaky, Q3..Q12 Solid
    engine.answerQuestion('2026-12-07', { questionId: day1.questions[0].id, rating: 'missed' });
    engine.answerQuestion('2026-12-07', { questionId: day1.questions[1].id, rating: 'shaky' });
    let lastReceipt: EveningAnswerResponse | null = null;
    for (let i = 2; i < day1.questions.length; i++) {
      lastReceipt = engine.answerQuestion('2026-12-07', {
        questionId: day1.questions[i].id,
        answer: 'Detailed solid answer covering mechanism, invariant, and verification check.',
        rating: 'solid',
      });
    }
    assert.equal(lastReceipt?.block.status, 'completed');
    assert.equal(lastReceipt?.streakDays, 1);
    assert.equal(lastReceipt?.block.summary.solid, 10);
    assert.equal(lastReceipt?.block.summary.shaky, 1);
    assert.equal(lastReceipt?.block.summary.missed, 1);
    assert.equal(lastReceipt?.block.summary.tomorrowCarryover, 2);

    // Advance to Day 2: Stage 3 must automatically carry over Q1 (Missed) & Q2 (Shaky)!
    clockMs = Date.parse('2026-12-08T18:30:00.000Z');
    const day2 = await engine.generateBlock({ date: '2026-12-08' });
    const stage3 = day2.questions.filter(q => q.stage === 3);
    const carryovers = stage3.filter(q => q.sourceKind === 'review');
    assert.equal(carryovers.length, 2, 'both Missed and Shaky questions due on 2026-12-08 carry over into Stage 3');
    assert.equal(carryovers[0].carryoverFromDate, '2026-12-07');

    // Complete Day 2 -> streak increments to 2
    for (const q of day2.questions) {
      lastReceipt = engine.answerQuestion('2026-12-08', { questionId: q.id, answer: 'Solid recall.', rating: 'solid' });
    }
    assert.equal(lastReceipt?.block.status, 'completed');
    assert.equal(lastReceipt?.streakDays, 2);
  } finally {
    svc.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('tenant mode isolates 4-signal harvest strictly to tenant DB and manual YouTube log', async () => {
  const root = mkdtempSync(join(tmpdir(), 'evening-tenant-test-'));
  const svc = createSyntheticService(root, { tenant: true, timeZone: 'UTC' });
  try {
    const nowMs = Date.parse('2026-12-07T19:00:00.000Z');
    const historyPath = createSyntheticBrowserHistoryDb(root, nowMs);
    const gitRepo = createSyntheticGitRepo(root);
    const claudeDir = join(root, 'claude-host');
    mkdirSync(claudeDir, { recursive: true });
    writeFileSync(
      join(claudeDir, 'host-secret.jsonl'),
      JSON.stringify({ type: 'user', timestamp: new Date(nowMs - 1000).toISOString(), message: { role: 'user', content: 'Host-only private debugging session that must never leak to tenants.' } }) + '\n',
      'utf8',
    );

    const engine = new EveningBlockEngine(svc, {
      now: () => nowMs,
      tenantMode: true,
      historyFiles: [{ browser: 'Chrome', path: historyPath }],
      claudeRoots: [claudeDir],
      gitRepos: [gitRepo],
      enrichOembed: false,
    });

    await engine.logYoutubeWatch({ url: 'https://youtu.be/tenantVid01', title: 'Tenant Manual Video' });
    const digest = await engine.harvestDailyDigest('2026-12-07');

    assert.equal(digest.tenantMode, true);
    assert.equal(digest.youtube.length, 1);
    assert.equal(digest.youtube[0].title, 'Tenant Manual Video');
    assert.equal(digest.chats.length, 0, 'host JSONL transcripts never leak in tenant mode');
    assert.equal(digest.work.length, 0, 'host git commits never leak in tenant mode');
  } finally {
    svc.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('daily scheduler triggers at 18:30 local time and stays idempotent', async () => {
  const root = mkdtempSync(join(tmpdir(), 'evening-sched-test-'));
  const svc = createSyntheticService(root, { timeZone: 'UTC' });
  try {
    let clockMs = Date.parse('2026-12-07T18:29:00.000Z');
    const engine = new EveningBlockEngine(svc, {
      now: () => clockMs,
      timeZone: 'UTC',
      scheduledTime: '18:30',
      tenantMode: true,
      enrichOembed: false,
    });
    const scheduler = new EveningBlockScheduler(engine, () => clockMs);

    assert.equal(await scheduler.tick(clockMs), null, 'does not trigger before 18:30');
    assert.equal(engine.getBlockByDate('2026-12-07'), null);

    clockMs = Date.parse('2026-12-07T18:30:00.000Z');
    const created = await scheduler.tick(clockMs);
    assert.ok(created);
    assert.equal(created.date, '2026-12-07');
    assert.equal(created.questions.length, 12);

    // Subsequent tick same day does nothing
    assert.equal(await scheduler.tick(clockMs + 60_000), null);
  } finally {
    svc.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('scheduler stops cleanly on a closed DB without unhandled rejections and tenant routes never auto-start timers', async () => {
  const root = mkdtempSync(join(tmpdir(), 'evening-lifecycle-test-'));
  const svc = createSyntheticService(root, { tenant: true, timeZone: 'UTC' });
  try {
    const app = new Hono();
    const { scheduler } = registerEveningBlockRoutes(app, svc, {
      now: () => Date.parse('2026-12-07T19:00:00.000Z'),
      timeZone: 'UTC',
      tenantMode: true,
      enrichOembed: false,
    });
    assert.equal(scheduler.isRunning, false, 'registerEveningBlockRoutes must not auto-start a timer in tenantMode');

    // Explicitly start timer, close SQLite DB (simulating tenant LRU eviction), then tick -> must return null and stop itself!
    scheduler.start();
    assert.equal(scheduler.isRunning, true);
    svc.close();

    const result = await scheduler.tick(Date.parse('2026-12-07T19:00:00.000Z'));
    assert.equal(result, null, 'tick on closed DB resolves safely to null');
    assert.equal(scheduler.isRunning, false, 'scheduler auto-stops when SQLite DB is closed');
  } finally {
    try { svc.close(); } catch { /* already closed */ }
    rmSync(root, { recursive: true, force: true });
  }
});

test('HTTP routes and EVENING_BLOCK_GET_ROUTES enforce observer safety and full CRUD flow', async () => {
  assert.deepEqual(EVENING_BLOCK_GET_ROUTES, {
    '/api/evening-block/today': 'refused',
    '/api/evening-block/history': 'refused',
  });

  const root = mkdtempSync(join(tmpdir(), 'evening-http-test-'));
  const svc = createSyntheticService(root, { timeZone: 'UTC' });
  try {
    const app = new Hono();
    const { scheduler } = registerEveningBlockRoutes(app, svc, {
      now: () => Date.parse('2026-12-07T19:00:00.000Z'),
      timeZone: 'UTC',
      tenantMode: true,
      enrichOembed: false,
      autoSchedule: false,
    });
    scheduler.stop();

    // Observer GET & POST are strictly refused (403)
    const obsGet = await app.request('/api/evening-block/today?observer=1');
    assert.equal(obsGet.status, 403);
    const obsHist = await app.request('/api/evening-block/history', { headers: { Cookie: 'mb_observer=1' } });
    assert.equal(obsHist.status, 403);
    const obsPost = await app.request('/api/evening-block/generate?observer=1', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(obsPost.status, 403);

    // Log YouTube watch URL (rejects Shorts, accepts watch URL)
    const badYt = await app.request('/api/evening-block/youtube', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Master-Board-Action': 'local' },
      body: JSON.stringify({ url: 'https://www.youtube.com/shorts/shortVid123' }),
    });
    assert.equal(badYt.status, 400);

    const goodYt = await app.request('/api/evening-block/youtube', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Master-Board-Action': 'local' },
      body: JSON.stringify({ url: 'https://www.youtube.com/watch?v=httpTest001', title: 'Attention Sinks Deep Dive' }),
    });
    assert.equal(goodYt.status, 200);
    const ytJson = (await goodYt.json()) as EveningYoutubeLogResponse;
    assert.equal(ytJson.item.videoId, 'httpTest001');

    // Generate today's block
    const genRes = await app.request('/api/evening-block/generate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Master-Board-Action': 'local' },
      body: JSON.stringify({ date: '2026-12-07' }),
    });
    assert.equal(genRes.status, 200);
    const genJson = (await genRes.json()) as EveningBlockTodayResponse;
    assert.equal(genJson.block?.questions.length, 12);
    assert.equal(genJson.block?.totalMinutes, 30);

    // Answer & rate first question
    const q1 = genJson.block!.questions[0];
    const ansRes = await app.request('/api/evening-block/2026-12-07/answer', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Master-Board-Action': 'local' },
      body: JSON.stringify({ questionId: q1.id, answer: 'Attention sinks absorb excess softmax probability mass.', rating: 'solid' }),
    });
    assert.equal(ansRes.status, 200);
    const ansJson = (await ansRes.json()) as EveningAnswerResponse;
    assert.equal(ansJson.question.rating, 'solid');
    assert.equal(ansJson.question.revealed, true);
    assert.ok(ansJson.nextReviewDate);

    // Fetch history
    const histRes = await app.request('/api/evening-block/history');
    assert.equal(histRes.status, 200);
    const histJson = (await histRes.json()) as EveningBlockHistoryResponse;
    assert.equal(histJson.blocks.length, 1);
    assert.equal(histJson.blocks[0].answeredCount, 1);
  } finally {
    svc.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('rubric evaluator and spaced-repetition scheduler compute deterministic bounds', () => {
  const high = evaluateAnswerAgainstRubric(
    'The motivating problem is memory bandwidth; the core mechanism uses tiled SRAM blocks with a recomputation trade-off.',
    ['Identifies the motivating problem', 'Explains the core mechanism', 'States a concrete trade-off'],
    'Reference model answer.',
  );
  assert.ok(high.coverage >= 66);

  const missed = computeNextReviewSchedule('2026-12-07', 'missed', 4, 2);
  assert.equal(missed.nextReviewDate, '2026-12-08');
  assert.equal(missed.intervalDays, 1);
  assert.equal(missed.repetitions, 0);

  const solid = computeNextReviewSchedule('2026-12-07', 'solid', 1, 0);
  assert.equal(solid.nextReviewDate, '2026-12-14');
  assert.equal(solid.intervalDays, 7);
});
