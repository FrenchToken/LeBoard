import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright-core';
import { startArtifactContent } from '../../server/artifact-content';

// #392: a captions track turns on at load only when its source says `default: true`.
// Isolated Board only. --shots <dir> captures each case. Supply --ffmpeg <path> when ffmpeg is outside the guard's PATH.
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Run under scripts/chat-bench/run.ts.');
const arg = (name: string) => { const at = process.argv.indexOf(name); return at < 0 ? null : process.argv[at + 1]; };
const shots = arg('--shots'); if (shots) mkdirSync(shots, { recursive: true });
const { Bench } = await import('../chat-bench/server');
const bench = new Bench(); await bench.start(process.env.CHAT_BENCH_DIST!);
const worker = bench.chat('video-captions-writer', 'Synthetic captions writer', 2);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
const content = await startArtifactContent(bench.service.artifacts, bench.service.pages);
const video = join(home, 'captions-video.webm');
execFileSync(arg('--ffmpeg') ?? 'ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=0x36454f:s=320x180:r=1:d=10', '-c:v', 'libvpx', '-b:v', '40k', video]);
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
try {
  browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM, args: ['--use-mock-keychain', '--password-store=basic', '--no-first-run'] });
  for (const isDefault of [false, true]) {
    const id = `synthetic-captions-default-${isDefault}`;
    const bundle = join(home, id); mkdirSync(bundle);
    execFileSync('/bin/cp', [video, join(bundle, 'video.webm')]);
    writeFileSync(join(bundle, 'captions.vtt'), 'WEBVTT\n\n00:00.000 --> 00:04.000\nFirst synthetic line.\n\n00:05.000 --> 00:09.000\nSecond synthetic line.\n');
    writeFileSync(join(bundle, 'index.html'), '<html><body><p>Synthetic captions page.</p></body></html>');
    writeFileSync(join(bundle, 'document.json'), JSON.stringify({ schema: 'master-board.document/1', lang: 'en', blocks: [
      { type: 'video', id: 'video', src: 'video.webm', mime: 'video/webm', width: 640, height: 360, duration: 10,
        captions: [{ src: 'captions.vtt', lang: 'en', label: 'English', default: isDefault }] },
    ] }));
    bench.service.artifacts.register({ schema: 'master-board.artifact/1', id, title: 'Synthetic captions video', summary: 'A synthetic video with one captions track.', kind: 'explanation',
      entry: 'index.html', document: 'document.json', project: 'master-board', creator: { provider: 'claude', nativeId: worker.nativeId }, links: [], questions: [], conceptIds: [] }, bundle);
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const page = await context.newPage(), errors: string[] = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.goto(`${bench.base}/bibliotheque/${id}`);
    const track = page.locator('.nvideo__video track');
    await track.waitFor({ state: 'attached' });
    await page.waitForFunction(() => (document.querySelector('video')?.readyState ?? 0) >= 2);
    const attribute = await track.evaluate(element => element.hasAttribute('default'));
    const mode = await page.locator('.nvideo__video').evaluate((element: HTMLVideoElement) => element.textTracks[0]?.mode);
    console.error(`default: ${isDefault} -> track default attribute ${attribute}, textTracks[0].mode ${mode}`);
    if (shots) await page.screenshot({ path: join(shots, `default-${isDefault}.png`), fullPage: true });
    assert.equal(attribute, isDefault, `default attribute follows default: ${isDefault}`);
    if (isDefault) assert.equal(mode, 'showing'); else assert.notEqual(mode, 'showing');
    // The transcript keeps its cues with or without a default track, and no false "captions off" warning shows.
    await page.locator('.nvideo__more summary', { hasText: 'Transcript' }).click();
    assert.deepEqual(await page.locator('.ntranscript__text').allTextContents(), ['First synthetic line.', 'Second synthetic line.']);
    assert.equal(await page.locator('.nvideo__caption .tag--warn').count(), 0);
    assert.deepEqual(errors, []); await context.close();
  }
  console.error('pass: captions track default follows its source; transcript shows in both cases.');
} finally { await browser?.close(); await content.close(); await bench.stop(); }
