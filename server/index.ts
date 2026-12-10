import { serve } from '@hono/node-server';
import { WorkerSlots } from './worker-slots';
import { serveStatic } from '@hono/node-server/serve-static';
import { compress } from 'hono/compress';
import { join, extname, resolve } from 'node:path';
import { chmodSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { loadRuntime, newUserConfig, resolveDataDirectory, type Runtime } from './config';
import { publicBoardSettings } from './board-display-settings';
import { setBoardSettings } from '../shared/board-settings';
import { skillsGuard, skillsGuardOptions } from './skills-guard';
import { BoardStore } from './store';
import { BoardService } from './service';
import { createApi } from './app';
import { AuthController, resolveAuthMode } from './auth';
import { externalEngine, startManagedEngine } from '../scripts/managed-engine.mjs';
import { assertLocalT3Ready } from '../scripts/guided-setup.mjs';
import { startArtifactContent } from './artifact-content';
import { observerHiddenKeys } from './observer-filter';

const authMode = resolveAuthMode();
const isOAuthMode = authMode === 'oauth';

let ownedEngine: Awaited<ReturnType<typeof startManagedEngine>> | undefined;
let runtime: Runtime;
let store: BoardStore;
let service: BoardService;
let usageTimer: ReturnType<typeof setInterval> | null = null;
let artifactContent: { close: () => Promise<void> } | null = null;

if (isOAuthMode) {
  // Multi-tenant SaaS boot: NEVER read host personal config, NEVER open host board.sqlite,
  // NEVER start host personal daemons (mail, calendar, github, rooms, personalAgents, WorkerSlots, nightBlock),
  // NEVER configure host skillsGuard or host privateWords.
  const dataDir = resolveDataDirectory(process.cwd(), false, process.env.MASTER_BOARD_DATA_DIR);
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const cleanConfig = newUserConfig();
  setBoardSettings(publicBoardSettings(cleanConfig));
  runtime = {
    config: cleanConfig,
    dataDir,
    home: dataDir,
    demo: false,
    port: Number(process.env.PORT ?? 47831),
    tenant: true,
  };
  store = new BoardStore(':memory:');
  service = new BoardService(runtime, store);
  service.inputDelivery.stop();
  service.workDelivery.stop();
  service.native.reference = async () => null;
} else {
  runtime = loadRuntime();
  if (externalEngine()) {
    await assertLocalT3Ready(runtime.dataDir, runtime.demo);
  } else if (!runtime.demo) {
    console.log('Preparing the local chat engine. Its first launch downloads the verified runtime…');
    ownedEngine = await startManagedEngine(runtime.dataDir);
    process.env.MB_T3_ENGINE_URL = ownedEngine.origin;
    process.env.MASTER_BOARD_T3_TOKEN_FILE = ownedEngine.tokenFile;
    console.log('Chat engine paired. Connect a provider from Agents → Providers.');
  }
  // #378: the skills check. One line at start; Board-run role turns check again (cached 60 s).
  if(!runtime.demo){
    skillsGuard.configure(skillsGuardOptions(runtime.config,runtime.home));
    void skillsGuard.status(true).then(status=>console.log(status.line),error=>console.log(`Skills: check failed (${(error as Error).message}).`));
  }
  const dbPath = join(runtime.dataDir, 'board.sqlite');
  store = new BoardStore(dbPath);
  chmodSync(dbPath, 0o600);
  service = new BoardService(runtime, store);
  service.workflowSleep?.start();
  service.inputCredential.initialize();
  service.channel.start();
  if(!runtime.demo)service.rooms.start();
  service.github.start();
  service.artifactStatus.start();
  if(!runtime.demo){service.workStatus.start();service.ticketSync.start();service.workReconciler.start();service.workflowRepair.start();service.workflowSupervisor.start();}
  service.personalAgents.start();
  service.nativeChat.resumeSending();
  void service.artifactService.resumeDeliveries().catch(() => undefined);
  void service.resumePageNotes().catch(() => undefined);
  service.resumeEndComments();
  service.startWorkSignals();
  service.startPageGoSweep();
  service.personalAgentInputs.start();
  service.questionAnswers.start();
  service.personalReaderJobs.start();
  // #418: a brief, recall or course slot that no worker took (an install held it) runs once the same day (server/worker-slots.ts).
  // start() first back-fills the slots whose runs the old Board recorded without admission, and is AWAITED before `serve`
  // below: the installer sees this Board healthy, and releases its hold, only after that back-fill committed. A database
  // busy for 2 minutes rejects it: the Board does not start (the installer restores the previous one).
  if(!runtime.demo&&!process.env.MASTER_BOARD_NO_JOBS)await new WorkerSlots(service.store.db,{home:runtime.home,dataDir:runtime.dataDir}).start();
  // The Tutor's night block (#158): queues one event at 23:00 Paris; the Tutor's own runtime runs it.
  if(!runtime.demo&&!process.env.MASTER_BOARD_NO_JOBS)service.nightBlockRoutine.start();
  if(!runtime.demo&&!process.env.MASTER_BOARD_NO_JOBS)service.feedbackReviewRoutine.start();
  service.workflowSettings.start();
  service.calendar.start();
  // Collect while the UI is closed as well. This reads only configured local journals.
  usageTimer = runtime.demo ? null : setInterval(() => { void service.usage.snapshot().catch(() => undefined); }, 30_000).unref();
  if(!runtime.demo)service.mail.start();
}

const auth = new AuthController(runtime);
const app = createApi(service, { auth });

if (!isOAuthMode) {
  // Artifacts search reads page bodies in the background, one at a time.
  void service.catalogue.warm();
  // #441: an observer reads a page or a bundle only when the Library does not hold it private.
  artifactContent=await startArtifactContent(service.artifacts,service.pages,observerHiddenKeys(async()=>(await service.catalogue.read(undefined,{warm:false})).entries));
  app.use('*',async(c,next)=>{c.header('Content-Security-Policy',`frame-src ${service.artifacts.contentOrigin} blob:; img-src 'self' data: ${service.artifacts.contentOrigin}; media-src 'self' blob: data: ${service.artifacts.contentOrigin}; object-src 'none'; base-uri 'self'`);await next();});
} else {
  const extraOrigins = auth.publicOrigin ? ` ${auth.publicOrigin}` : '';
  app.use('*', async (c, next) => {
    await next();
    if (!c.res.headers.has('Content-Security-Policy')) {
      c.header(
        'Content-Security-Policy',
        `frame-src 'self'${extraOrigins} blob:; img-src 'self' data: blob: https:; media-src 'self' blob: data:; object-src 'none'; base-uri 'self'`,
      );
    }
  });
}
// Pre-cached in-memory static asset server for hashed Vite assets: zero disk I/O and zero re-compression on repeat hits.
const ASSETS_DIR = resolve('./dist/assets');
const ASSET_MIME: Record<string, string> = {
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.jpg': 'image/jpeg',
  '.json': 'application/json; charset=utf-8',
};
const COMPRESSIBLE_EXT = new Set(['.js', '.mjs', '.css', '.svg', '.json', '.ttf']);
const assetCache = new Map<string, { raw: Uint8Array<ArrayBuffer>; gz: Uint8Array<ArrayBuffer> | null; mime: string; etag: string; immutable: boolean }>();
app.get('/assets/*', c => {
  const rel = c.req.path.slice('/assets/'.length);
  if (!rel || rel.includes('..') || rel.includes('\0')) return c.notFound();
  let cached = assetCache.get(rel);
  if (!cached) {
    const full = resolve(ASSETS_DIR, rel);
    if (!full.startsWith(ASSETS_DIR + '/')) return c.notFound();
    let st;
    try { st = statSync(full); if (!st.isFile()) return c.notFound(); } catch { return c.notFound(); }
    const buf = readFileSync(full);
    const ext = extname(rel).toLowerCase();
    const raw = new Uint8Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
    const gzBuf = COMPRESSIBLE_EXT.has(ext) && buf.byteLength >= 512 ? gzipSync(buf, { level: 6 }) : null;
    const gz = gzBuf ? new Uint8Array(gzBuf.buffer.slice(gzBuf.byteOffset, gzBuf.byteOffset + gzBuf.byteLength)) : null;
    cached = {
      raw,
      gz,
      mime: ASSET_MIME[ext] ?? 'application/octet-stream',
      etag: `"${st.size.toString(36)}-${Math.floor(st.mtimeMs).toString(36)}"`,
      immutable: /-[\w-]{8,}\.(js|mjs|css|woff2?|ttf|svg|png|webp|jpg)$/.test(rel),
    };
    if (assetCache.size < 256) assetCache.set(rel, cached);
  }
  c.header('ETag', cached.etag);
  c.header('Vary', 'Accept-Encoding');
  c.header('Cache-Control', cached.immutable ? 'public, max-age=31536000, immutable' : 'no-cache');
  if (c.req.header('if-none-match') === cached.etag) return c.body(null, 304);
  c.header('Content-Type', cached.mime);
  if (cached.gz && (c.req.header('accept-encoding') ?? '').includes('gzip')) {
    c.header('Content-Encoding', 'gzip');
    return c.body(cached.gz);
  }
  return c.body(cached.raw);
});
app.use('/assets/*', compress());
// Vite changes the URL whenever a bundle changes. Reuse those files between
// visits, but always revalidate the entry page after a service update.
app.use('*', serveStatic({ root: './dist', onFound: (path, c) => {
  c.header('Cache-Control', /\/assets\/[^/]+-[\w-]{8,}\.(js|css|woff2?|ttf|svg)$/.test(path)
    ? 'public, max-age=31536000, immutable' : 'no-cache');
} }));
app.get('/assets/*', c => c.notFound());
app.get('*', serveStatic({ path: './dist/index.html', onFound: (_path, c) => { c.header('Cache-Control', 'no-cache'); } }));
const bindHost = auth.mode === 'oauth' && process.env.MB_HOST ? process.env.MB_HOST : '127.0.0.1';
const server = serve({ fetch: app.fetch, hostname: bindHost, port: runtime.port }, info => {
  const modeLabel = runtime.demo ? 'démonstration' : auth.mode === 'oauth' ? (auth.devAuthEnabled ? 'oauth + dev' : 'oauth') : 'local';
  console.log(`La Régie (${modeLabel}) : http://${bindHost}:${info.port}`);
  // Non-blocking staggered warmup so the very first browser paint hits warm caches (local mode only).
  if (!runtime.demo && !isOAuthMode) {
    setTimeout(() => {
      void Promise.allSettled([
        service.workspaceView.get(),
        service.catalogue.read(undefined, { warm: false }),
        service.workflows.list(),
      ]).then(() => Promise.allSettled([
        service.workSnapshot(),
        service.nouveauSnapshot(true),
        service.today.snapshot(),
      ]));
    }, 150).unref();
  }
});
let stopping=false;
async function stop() {
  if(stopping)return;stopping=true;
  if (isOAuthMode) {
    server.close(()=>{auth.close();service.dispose();store.close();process.exit(0);});
    return;
  }
  await service.rooms.stop();
  service.channel.stop();service.github.stop();if(usageTimer)clearInterval(usageTimer);
  service.artifactStatus.stop();
  service.workflowSettings.stop();
  service.workDelivery.stop();
  service.workStatus.stop();service.ticketSync.stop();
  await service.workReconciler.shutdown();
  service.workflowSupervisor.stop();
  await service.workflowRepair.shutdown();
  await service.workflowSleep?.stop();
  service.calendar.stop();
  service.terminal.shutdown();
  service.mail.shutdown();
  service.sight.stop();
  await service.questionAnswers.shutdown();
  if (artifactContent) await artifactContent.close();
  await Promise.allSettled([service.calendar.shutdown(),service.companion.shutdown(),service.continuations.shutdown(),service.coordination.shutdown(),service.nativeChat.shutdown(),service.personalAgents.shutdown(),service.personalReaderJobs.shutdown(),service.personalAgentInputs.shutdown(),service.nightBlockRoutine.shutdown(),service.feedbackReviewRoutine.shutdown()]);
  await ownedEngine?.stop();
  server.close(()=>{auth.close();store.close();process.exit(0);});
}
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
