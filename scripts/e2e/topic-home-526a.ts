import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { chromium } from 'playwright-core';
import type { LibraryPathView, LibraryTopic, LibraryTreeView } from '../../shared/library';

/*
 * #526 (two faults on a topic page). Synthetic data only, served to the real screen through routes:
 *  1. a topic whose home is an HTML page: the section shows the page title, links to the page reader, and shows no
 *     « No topic page yet »; a home that does not exist keeps the fallback line; a topic with no home says so;
 *  2. « In your paths » counts a path step whose document or page names the topic, though the topic's home is another page.
 *   node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/topic-home-526a.ts --no-write -- --out <dir> [--phase before]
 * `--phase before` runs against the code before the fix: it captures, and does not assert the fixed behaviour.
 */
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_DATA_DIR !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Use the guarded chat-bench launcher.');
const outAt = process.argv.indexOf('--out');
const out = resolve(outAt > 0 ? process.argv[outAt + 1] : '.local/e2e/topic-home-526a');
const before = process.argv.includes('before');
mkdirSync(out, { recursive: true });

const topic = (id: string, title: string, homeArtifactId: string | null, extra: Partial<LibraryTopic> = {}): LibraryTopic => ({
  id, kind: 'topic', title, axis: 'systems', parent: null, homeArtifactId, homeKind: homeArtifactId ? 'savoir' : null, aliases: [], learning: null, ...extra,
});
const tree: LibraryTreeView = {
  revision: 'a'.repeat(64), aliases: {}, diagnostics: [],
  tree: {
    schema: 'board.library-tree/1', writtenBy: 'tutor', builtAt: '2026-11-19',
    axes: [{ id: 'systems', label: { en: 'Synthetic systems', fr: 'Synthetic systems' }, competences: [] }],
    topics: [
      topic('pod-scheduling', 'Synthetic pod scheduling', 'pg-home-7f3a', { learning: { since: '2026-11-01', goals: ['Place a pod by hand'], prerequisites: [] } }),
      topic('gone-home', 'Synthetic topic with a missing home', 'pg-missing-0000', { homeKind: 'transitional' }),
      topic('no-home', 'Synthetic topic without a home', null, { kind: 'topic' }),
    ],
  },
};
const page = (id: string, title: string, page: string[] = []) => ({
  id, title, project: 'synthetic', purpose: 'explain', kind: null, topics: [], summary: null, versionCount: 1, read: true, origin: 'agent', reason: null, desktop: null,
  createdAt: '2026-11-18T10:00:00Z', updatedAt: '2026-11-18T10:00:00Z', ticket: null, creator: null,
  latest: { version: 1, sha256: 'b'.repeat(64), bytes: 10, publishedAt: '2026-11-18T10:00:00Z', source: { path: null }, note: null, ...(page.length ? { teaches: { page, steps: {} } } : {}) },
});
const document = (id: string, title: string, conceptIds: string[]) => ({ id, title, conceptIds, revision: 'r1', kind: 'explanation', origin: 'agent', questionCount: 0, stored: true, externalUrl: null });
const pathView: LibraryPathView = {
  revision: 'p'.repeat(64), diagnostics: [], done: [{ pathId: 'course', stepId: 'l3-verify', done: false, at: null, revision: null }],
  path: {
    schema: 'board.path/1', id: 'course', title: 'Synthetic course on scheduling', next: 'l3-verify',
    steps: [
      { id: 'l2-read', title: 'Read the overview', estMinutes: 10, kind: 'read', refs: [{ artifactId: 'doc-other' }] },
      { id: 'l3-verify', title: 'Check placement', estMinutes: 10, kind: 'verify', refs: [{ artifactId: 'doc-names-pod' }] },
    ],
  },
};

const { Bench } = await import('../chat-bench/server');
const bench = new Bench();
bench.config = { sessionRoots: [], personal: { agentsEnabled: false, liveRoles: [], reader: { enabled: false } }, projects: [] } as never;
await bench.start(process.env.CHAT_BENCH_DIST!);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
const browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM });
let checks = 0;
const ok = (value: unknown, message: string) => { assert.ok(value, message); checks++; };

try {
  for (const [theme, width] of [['light', 1440], ['dark', 1440]] as const) {
    bench.service.displayPreferences.write({ values: { 'master-board.theme': theme } });
    const context = await browser.newContext({ viewport: { width, height: 900 }, colorScheme: theme, locale: 'en-US' });
    await context.addInitScript(value => { localStorage.setItem('master-board.theme', value); localStorage.setItem('master-board.locale', 'en'); }, theme);
    await context.route('**/*', route => (new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort()));
    const tab = await context.newPage();
    tab.setDefaultTimeout(20_000);
    const errors: string[] = [];
    tab.on('pageerror', error => errors.push(error.message));
    await tab.route('**/api/library/tree', route => route.fulfill({ json: tree }));
    await tab.route('**/api/library/paths', route => route.fulfill({ json: { paths: [{ id: 'course', title: 'Synthetic course on scheduling', revision: 'p'.repeat(64), next: 'l3-verify' }] } }));
    await tab.route('**/api/library/paths/course', route => route.fulfill({ json: pathView }));
    await tab.route('**/api/pages', route => route.fulfill({ json: { pages: [page('pg-home-7f3a', 'Synthetic: how pod scheduling works')] } }));
    await tab.route('**/api/artifacts', route => route.fulfill({ json: { artifacts: [
      document('doc-names-pod', 'Synthetic placement notes', ['pod-scheduling']), document('doc-other', 'Synthetic overview', ['something-else'])] } }));
    await tab.route('**/api/courses', route => route.fulfill({ json: { courses: [], problems: [], evening: { hour: 18, minute: 30, timezone: 'Europe/Paris', enabled: false, lastRun: null } } }));
    const tag = `${width}-${theme}`;

    // Fault 1: a home that is an HTML page.
    await tab.goto(`${bench.base}/apprendre/savoir/pod-scheduling`);
    await tab.locator('#ap-home').waitFor();
    await tab.locator('#ap-paths + *').waitFor();
    await tab.waitForTimeout(500);
    const homeText = await tab.locator('[aria-labelledby="ap-home"]').innerText();
    const pathsText = await tab.locator('[aria-labelledby="ap-paths"]').innerText();
    await tab.screenshot({ path: join(out, `${before ? 'before' : 'after'}-topic-${tag}.png`) });
    if (!before) {
      ok(homeText.includes('Synthetic: how pod scheduling works'), `${tag}: the home shows the page title`);
      ok(!homeText.includes('No topic page yet'), `${tag}: no « No topic page yet » for a real page`);
      ok(!homeText.includes('pg-home-7f3a'), `${tag}: the raw page id is not shown`);
      eq(await tab.locator('[aria-labelledby="ap-home"] a.alist__title').getAttribute('href'), '/artifacts/pg-home-7f3a', `${tag}: the title opens the page reader`);
      ok(pathsText.includes('Synthetic course on scheduling') && pathsText.includes('Check placement'), `${tag}: the path row names the course and the step`);
      ok(!pathsText.includes('No path uses this topic yet'), `${tag}: In your paths is not empty`);
      eq(await tab.locator('[aria-labelledby="ap-paths"] .asec__count').textContent(), '1', `${tag}: one step counted`);
      ok((await tab.locator('[aria-labelledby="ap-paths"] .astep, [aria-labelledby="ap-paths"] .nlesson-steps__of').first().textContent())!.includes('Check placement'), `${tag}: the row opens the step`);
    }
    // Fallbacks stay.
    await tab.goto(`${bench.base}/apprendre/savoir/gone-home`);
    await tab.locator('#ap-home').waitFor();
    await tab.waitForTimeout(400);
    ok((await tab.locator('[aria-labelledby="ap-home"]').innerText()).includes('No topic page yet'), `${tag}: a home that does not exist keeps the fallback line`);
    await tab.goto(`${bench.base}/apprendre/savoir/no-home`);
    await tab.locator('#ap-home').waitFor();
    ok((await tab.locator('[aria-labelledby="ap-home"]').innerText()).includes('no home document'), `${tag}: no home says so`);
    ok(errors.length === 0, `${tag}: no JavaScript errors ${errors.join(';')}`);
    await context.close();
  }
  console.error(`topic home 526a: ${checks} checks passed; captures in ${out}`);
} finally { await browser.close(); await bench.stop(); }

function eq<T>(actual: T, expected: T, message: string) { assert.deepEqual(actual, expected, message); checks++; }
