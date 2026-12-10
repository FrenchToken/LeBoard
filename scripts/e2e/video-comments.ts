import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { chromium, type Page } from 'playwright-core';
import { startArtifactContent } from '../../server/artifact-content';

// Isolated Board only. --shots <dir> captures each state in both themes, at 1440, 1280 and 390 px.
// Supply --ffmpeg <path> when ffmpeg is outside the guard's PATH. No model or native session is contacted.
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Run under scripts/chat-bench/run.ts.');
const arg = (name: string) => { const at = process.argv.indexOf(name); return at < 0 ? null : process.argv[at + 1]; };
const shots = arg('--shots'); if (shots) mkdirSync(shots, { recursive: true });
const { Bench } = await import('../chat-bench/server');
const bench = new Bench(); await bench.start(process.env.CHAT_BENCH_DIST!);
const worker = bench.chat('video-comment-writer', 'Synthetic video writer', 2);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
const content = await startArtifactContent(bench.service.artifacts, bench.service.pages);
const bundle = join(home, 'video-bundle'); mkdirSync(bundle);
execFileSync(arg('--ffmpeg') ?? 'ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=0x36454f:s=320x180:r=1:d=90', '-c:v', 'libvpx', '-b:v', '40k', join(bundle, 'video.webm')]);
writeFileSync(join(bundle, 'document.json'), JSON.stringify({ schema: 'master-board.document/1', lang: 'en', blocks: [
  { type: 'video', id: 'video', src: 'video.webm', mime: 'video/webm', width: 640, height: 360, duration: 90,
    captions: [{ src: 'captions.vtt', lang: 'en', label: 'English', default: true }] },
] }));
const beats = [{ id: 'before', chapter: 'Start', start: 0, speech_end: 69, end: 72 }, { id: 'hard-part', chapter: 'Deploy', start: 72, speech_end: 80, end: 85 }, { id: 'after', chapter: 'End', start: 85, speech_end: 89, end: 90 }];
writeFileSync(join(bundle, 'index.html'), `<script id="timing">${JSON.stringify(beats)}</script>`);
writeFileSync(join(bundle, 'captions.vtt'), 'WEBVTT\n\n00:00.000 --> 01:09.000\nBefore the change.\n\n01:12.000 --> 01:20.000\nThe hard part.\n\n01:25.000 --> 01:29.000\nAfter the change.\n');
const messages: string[] = [];
(bench.service as any).sendQuestionAnswer = async (_to: string, text: string) => { messages.push(text); return { state: 'queued', code: null }; };
const capture = async (page: Page, name: string) => { if (shots) await page.screenshot({ path: join(shots, `${name}.png`), fullPage: true }); };
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
try {
  browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM, args: ['--use-mock-keychain', '--password-store=basic', '--no-first-run'] });
  for (const theme of ['dark', 'light'] as const) for (const width of [1440, 1280, 390]) {
    const id = `synthetic-video-${theme}-${width}`;
    const manifest = { schema: 'master-board.artifact/1', id, title: 'Synthetic video review', summary: 'Review a moment in a synthetic video.', kind: 'explanation',
      entry: 'index.html', document: 'document.json', project: 'master-board', creator: { provider: 'claude', nativeId: worker.nativeId }, links: [], questions: [], conceptIds: [] } as const;
    const original = bench.service.artifacts.register(manifest, bundle).artifact;
    const context = await browser.newContext({ viewport: { width, height: 1000 }, colorScheme: theme });
    const page = await context.newPage(), errors: string[] = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.goto(`${bench.base}/bibliotheque/${id}`);
    await page.evaluate(theme => document.documentElement.dataset.theme = theme, theme);
    const video = page.locator('.nvideo__video');
    await video.waitFor();
    await page.waitForFunction(() => (document.querySelector('video')?.readyState ?? 0) >= 2);
    await video.evaluate((element: HTMLVideoElement) => { element.pause(); element.currentTime = 72; });
    await page.getByRole('button', { name: 'Comment at 1:12', exact: true }).waitFor();
    await capture(page, `${theme}-${width}-before`);
    await page.getByRole('button', { name: 'Comment at 1:12', exact: true }).click();
    await page.locator('.video-comments__composer textarea').fill('Explain this synthetic moment.');
    await capture(page, `${theme}-${width}-composer`);
    await page.getByRole('button', { name: 'Keep for later', exact: true }).click();
    await page.locator('.video-comments__mark').waitFor();
    const note = bench.service.pageNotes.list(id, 'artifact')[0];
    assert.equal(note.askAgent, false); assert.equal(note.anchor?.video?.time, 72);
    assert.equal(note.anchor?.video?.beat?.id, 'hard-part'); assert.ok(note.anchor?.video?.frame, 'the player captured a still');
    await capture(page, `${theme}-${width}-kept`);
    // #140 (f781aa4): keeping a comment opens its thread panel. Close it, as he would, before using the mark (#398).
    const thread = page.locator('#comment-thread-panel');
    await thread.waitFor();
    await thread.getByRole('button', { name: 'Back to the page', exact: true }).click(); // the header's first control, on every width
    await thread.waitFor({ state: 'detached' });
    await video.evaluate((element: HTMLVideoElement) => element.currentTime = 10);
    await page.locator('.video-comments__mark').click();
    assert.equal(await video.evaluate((element: HTMLVideoElement) => element.currentTime), 72);
    // Since #140 (f781aa4, « Comment threads: a fixed-height card, a thread panel »), a comment under the video is a
    // fixed-height card; its entry, with « Send now », shows in the thread panel the mark opens. #398: that panel did
    // not open on a page whose only comments sit under a video (the app is fixed); the selector follows the panel.
    await thread.locator('.note-entry__send').click();
    await thread.locator('.note-entry__delivery--queued').waitFor();
    await capture(page, `${theme}-${width}-queued`);
    await bench.service.agentPageNotes({ provider: 'claude', sessionId: worker.nativeId }, { action: 'reply', requestId: randomUUID(), noteId: note.id, text: 'The synthetic reply stays at this moment.' });
    await bench.service.agentPageNotes({ provider: 'claude', sessionId: worker.nativeId }, { action: 'note', store: 'artifact', pageId: id, requestId: randomUUID(), kind: 'evolution', text: 'A synthetic correction.',
      video: { blockId: 'video', src: 'video.webm', time: 72, correctionRound: 2 } });
    await page.reload();
    await page.getByText('The synthetic reply stays at this moment.', { exact: true }).waitFor();
    await page.getByText('Correction (round 2) at 1:12', { exact: true }).waitFor();
    await capture(page, `${theme}-${width}-reply-correction`);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    const revised = bench.service.artifacts.register({ ...manifest, title: 'Revised synthetic video' }, bundle).artifact;
    assert.notEqual(original.revision, revised.revision);
    await page.reload();
    await page.getByText('Open original video', { exact: false }).first().waitFor();
    assert.equal(await page.locator('.video-comments__mark').count(), 0, 'old marks never move onto a new revision');
    await capture(page, `${theme}-${width}-new-revision`);
    await page.goto(`${bench.base}/bibliotheque/${id}?revision=${original.revision}#note-${note.id}`);
    await page.locator('.video-comments__mark').first().waitFor();
    // #140 (f781aa4): a #note link opens that comment's thread. Close it before commenting again (#398).
    await thread.waitFor();
    await thread.getByRole('button', { name: 'Back to the page', exact: true }).click(); // the header's first control, on every width
    await thread.waitFor({ state: 'detached' });
    // A blocked canvas capture still permits Keep. The saved revision remains the old video.
    await page.locator('.nvideo__video').evaluate((element: HTMLVideoElement) => { element.pause(); element.currentTime = 73; });
    await page.getByRole('button', { name: 'Comment at 1:13', exact: true }).waitFor();
    await page.evaluate(() => { HTMLCanvasElement.prototype.toDataURL = () => { throw new DOMException('Synthetic denied capture', 'SecurityError'); }; });
    await page.getByRole('button', { name: 'Comment at 1:13', exact: true }).click();
    await page.getByText('The still frame is unavailable. Your comment can still be sent.', { exact: true }).waitFor();
    await page.locator('.video-comments__composer textarea').fill('Synthetic comment without a still.');
    await capture(page, `${theme}-${width}-frame-unavailable`);
    await page.getByRole('button', { name: 'Keep for later', exact: true }).click();
    await page.getByText('Synthetic comment without a still.', { exact: true }).waitFor();
    const noFrame = bench.service.pageNotes.list(id, 'artifact').find(n => n.text === 'Synthetic comment without a still.')!;
    assert.equal(noFrame.anchor?.video?.frame, null);

    // A recording without authored timing sends just its time and matching caption.
    writeFileSync(join(bundle, 'index.html'), '<html><body><p>Synthetic recording without beat data.</p></body></html>');
    const recording = bench.service.artifacts.register({ ...manifest, id: `${id}-recording`, title: 'Synthetic recorded video' }, bundle).artifact;
    writeFileSync(join(bundle, 'index.html'), `<script id="timing">${JSON.stringify(beats)}</script>`);
    await page.goto(`${bench.base}/bibliotheque/${recording.id}`);
    await page.waitForFunction(() => (document.querySelector('video')?.readyState ?? 0) >= 2);
    await page.locator('.nvideo__video').evaluate((element: HTMLVideoElement) => { element.pause(); element.currentTime = 72; });
    await page.getByRole('button', { name: 'Comment at 1:12', exact: true }).click();
    await page.locator('.video-comments__composer textarea').fill('Synthetic recording question.');
    await capture(page, `${theme}-${width}-recording-composer`);
    await page.getByRole('button', { name: 'Send now', exact: true }).click();
    // #140 (f781aa4): the sent comment shows in its card and in the thread panel that opens (#398: both may match).
    await page.getByText('Synthetic recording question.', { exact: true }).first().waitFor();
    // The note shows before its delivery is stored; wait until the screen says it is queued.
    await page.locator('.note-entry', { hasText: 'Synthetic recording question.' }).locator('.note-entry__delivery--queued').waitFor();
    const recorded = bench.service.pageNotes.list(recording.id, 'artifact')[0];
    assert.equal(recorded.anchor?.video?.beat, null);
    assert.deepEqual(recorded.anchor?.video?.captions?.current.map(c => c.text), ['The hard part.']);
    assert.deepEqual(recorded.anchor?.video?.captions?.before, []);
    assert.equal(recorded.delivery?.state, 'queued');
    await capture(page, `${theme}-${width}-recording-sent`);
    assert.deepEqual(errors, []); await context.close();
  }
  assert.equal(messages.length, 12, 'one late Send and one Send now per viewport; kept comments and replies never send again');
  console.error('pass: video timestamps, stills, timeline, late Send, replies, corrections and revision isolation.');
} finally { await browser?.close(); await content.close(); await bench.stop(); }
