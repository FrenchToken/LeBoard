// The Board owns its engine process and private data. An explicitly configured external T3 stays user-owned.
import { fork, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync, rmSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';

const file = fileURLToPath(import.meta.url);
const require = createRequire(import.meta.url);
const version = require('../package.json').dependencies.t3;
const scopes = ['orchestration:read','orchestration:operate','diagnostics:read','providers:manage'];
const service = 'master-board-t3-chat';
const stateRoot = dir => join(dir, 'chat-engine');
export const externalEngine = (env = process.env) => Boolean(env.MB_T3_ENGINE_URL || env.T3_ENGINE_URL || env.T3_BASE_URL || env.T3_CLI_PATH);
export const managedTokenFile = dir => join(stateRoot(dir), 'board-session.json');

function readJson(path) {
  try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return {}; }
}
function persist(path, value) {
  const temp = path + '.' + randomUUID() + '.tmp';
  try {
    writeFileSync(temp, JSON.stringify(value) + '\n', {mode:0o600, flag:'wx'});
    renameSync(temp, path);
  } finally { rmSync(temp, {force:true}); }
}
function launcher() {
  const pkg = require.resolve('t3/package.json');
  if (readJson(pkg).version !== version) throw new Error('Chat engine launcher is missing or outdated. Reopen Install.command.');
  return join(pkg, '..', 'bin', 't3.mjs');
}
export function engineStatus(dir) {
  const root = stateRoot(dir);
  const marker = readJson(join(root, 'running.json'));
  let origin = null;
  if (Number.isInteger(marker.port) && marker.port > 0 && marker.port < 65536 && Number.isInteger(marker.pid) && marker.pid > 0) {
    try { process.kill(marker.pid,0); origin = 'http://127.0.0.1:' + marker.port; } catch { /* stopped */ }
  }
  return {version, prepared:existsSync(join(root, 'runtime/versions',version,'.install-complete')), origin};
}
async function runCli(args, root, children, timeoutMs) {
  const child = spawn(process.execPath, [launcher(), ...args], {env:engineEnv(root), stdio:['ignore','pipe','ignore']});
  children.add(child);
  let output = '';
  child.stdout.on('data', data => { output = (output + data.toString()).slice(-8192); });
  const timer = setTimeout(() => child.kill('SIGTERM'), timeoutMs);
  try {
    const [code] = await once(child, 'close');
    if (code !== 0) throw new Error('Chat engine command failed. Check connectivity, free disk space and platform support.');
    return output.trim().split(/\r?\n/).at(-1) ?? '';
  } finally { clearTimeout(timer); children.delete(child); }
}
function engineEnv(root) {
  // Provider logins are managed by T3. Do not copy application API keys or Board credentials into the engine.
  const env = {T3CODE_HOME:root};
  for (const key of ['PATH','HOME','USER','LOGNAME','SHELL','LANG','LC_ALL','LC_CTYPE','TMPDIR','TMP','TEMP',
    'SystemRoot','WINDIR','USERPROFILE','APPDATA','LOCALAPPDATA','XDG_CONFIG_HOME','XDG_DATA_HOME','XDG_RUNTIME_DIR',
    'DISPLAY','WAYLAND_DISPLAY','DBUS_SESSION_BUS_ADDRESS','HTTPS_PROXY','HTTP_PROXY','NO_PROXY','SSL_CERT_FILE','NODE_EXTRA_CA_CERTS']) {
    if (process.env[key] !== undefined) env[key] = process.env[key];
  }
  return env;
}
async function freePort() {
  const server = createServer();
  await new Promise((resolve,reject) => {server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return port;
}
async function session(origin, token) {
  try {
    const response = await fetch(origin + '/api/auth/session', {
      headers: token ? {authorization:'Bearer ' + token} : {}, redirect:'error', signal:AbortSignal.timeout(1200)
    });
    if (!response.ok) return null;
    const value = await response.json();
    return typeof value.authenticated === 'boolean' ? value : null;
  } catch { return null; }
}
const authorized = s => s?.authenticated && scopes.every(scope => (s.permissions ?? s.scopes ?? []).includes(scope));

// The IPC channel closes even if the Board is killed. The worker then stops only children it created.
async function supervise(dir) {
  const root = stateRoot(dir), meta = join(root, 'running.json');
  mkdirSync(root, {recursive:true, mode:0o700});
  const {DatabaseSync} = await import('node:sqlite');
  const lock = new DatabaseSync(join(root, 'owner.sqlite'));
  const children = new Set();
  let ownsLock = false, stopping = false;
  async function stop(code) {
    if (stopping) return;
    stopping = true;
    const pending = [...children].filter(p => p.exitCode === null && p.signalCode === null).map(p => {
      const closed = once(p,'close').catch(()=>{});
      p.kill('SIGTERM');
      return closed;
    });
    await Promise.race([Promise.all(pending), delay(9000)]);
    if (ownsLock) rmSync(meta,{force:true});
    lock.close();process.exit(code);
  }
  process.once('disconnect',()=>void stop(0));
  process.once('SIGTERM',()=>void stop(0));
  try {
    try { lock.exec('BEGIN IMMEDIATE'); ownsLock=true; }
    catch { throw new Error('Another Board owns this chat workspace. Close that instance before reopening it.'); }
    const installed = await runCli(['--version'],root,children,300_000);
    if (!installed.includes(version)) throw new Error('Unexpected chat engine version.');
    const userdata = join(root,'userdata');
    mkdirSync(userdata,{recursive:true,mode:0o700});
    const settings = join(userdata,'settings.json');
    if (!existsSync(settings) && !existsSync(join(userdata,'statev2.sqlite'))) {
      persist(settings,{providerInstances:{
        codex:{driver:'codex',enabled:true,config:{setupMode:'managed'}},
        claudeAgent:{driver:'claudeAgent',enabled:true},
        antigravity:{driver:'antigravity',enabled:true}
      }});
    }
    const workspace = join(root, 'workspace');
    mkdirSync(workspace, {recursive:true, mode:0o700});
    const port=await freePort(), origin='http://127.0.0.1:'+port;
    const daemon=spawn(process.execPath,[launcher(),'serve','--host','127.0.0.1','--port',String(port),'--base-dir',root,'--no-browser'],{cwd:workspace,env:engineEnv(root),stdio:'ignore'});
    children.add(daemon);
    let daemonError=false;
    daemon.on('error',()=>{daemonError=true;});
    for(let i=0;i<200;i++) {
      if(daemonError || daemon.exitCode!==null || daemon.signalCode!==null) throw new Error('The local chat engine stopped before it was ready.');
      if(await session(origin,null)) break;
      if(i===199) throw new Error('Local chat engine startup timed out.');
      await delay(250);
    }
    const tokenPath=managedTokenFile(dir);
    let token=readJson(tokenPath)[service];
    if(!token || !authorized(await session(origin,token))) {
      token=await runCli(['auth','session','issue','--base-dir',root,...scopes.flatMap(v=>['--scope',v]),'--ttl','30d','--label','master-board','--token-only'],root,children,15000);
      if(!authorized(await session(origin,token))) throw new Error('Automatic pairing to the Board chat engine failed.');
      persist(tokenPath,{[service]:token,'master-board-t3-diagnostics':token});
    }
    persist(meta,{port,pid:process.pid,version});
    daemon.once('close',()=>void stop(1));
    process.send?.({ready:true,origin});
  } catch(error) {
    process.send?.({error: error instanceof Error ? error.message : 'Chat engine unavailable'});
    await stop(1);
  }
}

export function startManagedEngine(dataDir) {
  const worker=fork(file,['--worker',dataDir],{execArgv:[],stdio:['ignore','ignore','ignore','ipc']});
  return new Promise((resolve,reject)=>{
    const stop=async()=>{
      if(worker.exitCode!==null || worker.signalCode!==null) return;
      const done=once(worker,'exit').catch(()=>{});
      if(worker.connected) worker.disconnect();
      await done;
    };
    worker.once('error',reject);
    worker.once('exit',()=>reject(new Error('Local chat engine stopped during startup.')));
    worker.once('message',message=>{
      if(!message.ready){reject(new Error(message.error || 'Chat engine failed to start.'));return;}
      resolve({origin:message.origin,tokenFile:managedTokenFile(dataDir),stop});
    });
  });
}
if(process.send && process.argv[2]==='--worker') {
  supervise(process.argv[3]).catch(()=>process.exit(1));
}
