import { execFile, execFileSync } from 'node:child_process';
import { closeSync, fstatSync, openSync, readFileSync, readSync, realpathSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { forgetNativeProcesses } from './native-ownership';

/*
 * One thread (Owner, 1/11): where a chat is open must change nothing. A conversation is a file; Claude Desktop only
 * keeps one idle process on it, for days, with no close for one conversation. So before the Board writes to the
 * thread, it ends that exact process when it is safe. Nothing is lost: Desktop starts a new process from the same
 * file at its next message, and the Board's turn is in that file (tested on the real Tutor, 2fe881ad).
 * Only his own act does this: his send, or a card or page answer within HUMAN_ACTION_MS. An automatic wake waits (Owner, 2/11).
 *
 * What makes it safe is Claude Code's own presence file: the process names its session, its folder, its surface, its
 * state and its start time, and the OS must agree on that start time. No file, another session, another folder, another
 * surface or another start: nothing is signalled. A terminal is never touched.
 *
 * Each signal is decided by a fresh look, in one synchronous stretch: no other work of the Board runs between that look
 * and the signal. What stays open is said at `endHolders`.
 */
/** A card or page answer may close a Desktop process this long after he gave it. Later, it waits for the thread (Owner, 2/11). */
export const HUMAN_ACTION_MS = 60_000;

export interface DesktopHold { pid: number; status: string | null; waitingFor: string | null; procStart: string | null }

/** Where the thread lives: its working folder, and its transcript, whose folder Claude Code names after the working folder. */
export interface ThreadFolder { directory?: string | null; transcript?: string | null }
export const transcriptFolderName = (directory: string) => directory.replace(/[^a-zA-Z0-9]/g, '-');
const physical = (path: string) => { try { return realpathSync(path); } catch { return path; } };
function inThreadFolder(cwd: unknown, folder: ThreadFolder): boolean {
  if (typeof cwd !== 'string' || !cwd) return false;
  if (folder.transcript && basename(dirname(folder.transcript)) === transcriptFolderName(cwd)) return true;
  return Boolean(folder.directory) && physical(cwd) === physical(folder.directory!);
}

/** The hold a presence file proves: this PID, this session, Claude Desktop, this folder. Anything else proves nothing. */
function holdFrom(raw: unknown, pid: number, sessionId: string, folder?: ThreadFolder): DesktopHold | null {
  const file = raw as Record<string, unknown> | null;
  if (!file || file.pid !== pid || file.sessionId !== sessionId || file.entrypoint !== 'claude-desktop') return null;
  if (folder && !inThreadFolder(file.cwd, folder)) return null;
  return { pid, status: typeof file.status === 'string' ? file.status : null, waitingFor: typeof file.waitingFor === 'string' ? file.waitingFor : null, procStart: typeof file.procStart === 'string' ? file.procStart : null };
}
const presenceFile = (home: string, pid: number): unknown => {
  try { return JSON.parse(readFileSync(join(home, '.claude', 'sessions', `${pid}.json`), 'utf8')); } catch { return null; }
};

export async function readDesktopHold(home: string, pid: number, sessionId: string, folder?: ThreadFolder): Promise<DesktopHold | null> {
  return holdFrom(presenceFile(home, pid), pid, sessionId, folder);
}

/** Why this process must not end now, or null. A reply in progress is never cut. A pending question is dropped only when he said so. */
export function releaseProblem(hold: DesktopHold | null, dropPrompt: boolean): string | null {
  if (!hold) return 'NATIVE_RELEASE_UNVERIFIED';
  if (hold.status === 'idle') return null;
  if (hold.status === 'waiting') return dropPrompt ? null : 'NATIVE_PROMPT_PENDING';
  return 'NATIVE_TURN_RUNNING';
}

/**
 * A row with a time means a turn moved: a message, a queue operation, a reply. An idle process that ends writes only rows
 * without a time (`cost-state`, `last-prompt`; seen on the real Coach thread, 2/11). More bytes than such rows can hold, or a
 * file that cannot be read, proves nothing: it counts as a turn, so the message is held.
 */
const TURN_ROWS_BYTES = 64 * 1024;
export function turnRowsAfter(path: string, offset: number): boolean {
  let fd: number | null = null;
  try {
    fd = openSync(path, 'r');
    const size = fstatSync(fd).size;
    if (size <= offset) return false;
    if (size - offset > TURN_ROWS_BYTES) return true;
    const bytes = Buffer.alloc(size - offset);
    readSync(fd, bytes, 0, bytes.length, offset);
    // The last piece has no newline yet when a write is in progress: the next look reads it whole.
    for (const line of bytes.toString('utf8').split('\n').slice(0, -1)) {
      if (!line.trim()) continue;
      if ((JSON.parse(line) as { timestamp?: unknown }).timestamp) return true;
    }
    return false;
  } catch { return true; } finally { if (fd !== null) closeSync(fd); }
}
const fileSize = (path: string | null | undefined) => {
  if (!path) return null;
  let fd: number | null = null;
  try { fd = openSync(path, 'r'); return fstatSync(fd).size; } catch { return null; } finally { if (fd !== null) closeSync(fd); }
};

/** What a release reads and does, so that a test can change the world between two steps. Only `rows` and `sleep` are asynchronous. */
export interface ReleaseProbes {
  /** Every process, for what runs under the holder. */
  rows(): Promise<{ pid: number; ppid: number; command: string }[]>;
  /** The OS start time of this PID, written as the presence file's `procStart`. Null: no such process. A throw: no answer. */
  started(pid: number): string | null;
  /** This PID's presence file as it is now. */
  presence(pid: number): unknown;
  exists(pid: number): boolean;
  signal(pid: number, signal: 'SIGINT' | 'SIGTERM'): void;
  sleep(ms: number): Promise<void>;
  now(): number;
}

const SIGNAL_POLLS = 20, SIGNAL_POLL_MS = 150;
interface Holder { pid: number; procStart: string }
interface Release { nativeId: string; dropPrompt: boolean; folder?: ThreadFolder; probes: ReleaseProbes; turnStarted: () => boolean; closeUntil: number }
type Look = { state: 'gone' } | { state: 'may-end' } | { state: 'stays'; code: string };

/** What this process's presence file says stops the release now, or null. No file, or a file of another process, says nothing. */
function turnShown(holder: Holder, release: Release): string | null {
  const hold = holdFrom(release.probes.presence(holder.pid), holder.pid, release.nativeId, release.folder);
  return hold && hold.procStart === holder.procStart ? releaseProblem(hold, release.dropPrompt) : null;
}

/**
 * This process, now. Synchronous, with its presence file read last: the signal, if any, is the next thing that happens.
 * `signalled`: the holders of this thread that already got this step's signal. One of them that now shows a turn stops the rest.
 */
function look(holder: Holder, release: Release, signalled: Holder[] = []): Look {
  let started: string | null;
  try { started = release.probes.started(holder.pid); } catch { return { state: 'stays', code: 'NATIVE_RELEASE_UNVERIFIED' }; }
  // No such process, or this PID now names another one: ours has ended, and the replacement is nobody we signal.
  if (started !== holder.procStart) return { state: 'gone' };
  if (release.turnStarted()) return { state: 'stays', code: 'NATIVE_TURN_RUNNING' };
  for (const other of signalled) {
    const problem = turnShown(other, release);
    if (problem) return { state: 'stays', code: problem };
  }
  const hold = holdFrom(release.probes.presence(holder.pid), holder.pid, release.nativeId, release.folder);
  if (!hold || hold.procStart !== holder.procStart) return { state: 'stays', code: 'NATIVE_RELEASE_UNVERIFIED' };
  const problem = releaseProblem(hold, release.dropPrompt);
  if (problem) return { state: 'stays', code: problem };
  // The last thing before the signal: his permission to close may have ended while the reads above ran.
  return release.probes.now() > release.closeUntil ? { state: 'stays', code: 'NATIVE_HELD_IN_CLAUDE' } : { state: 'may-end' };
}

/**
 * SIGINT first: an idle Claude Code process then exits 0 in about 0.3 s, and Desktop shows nothing. SIGTERM exits 143, and
 * Desktop shows "process exited with code 143" in the chat (measured on 2.1.309, 2/11). SIGTERM stays as the second try.
 * Nothing stronger is ever sent. Each signal is bound to the start time and the session of this exact process, and each one
 * immediately follows its own look: look at A, signal A, look at B, signal B. A holder that shows a turn stops the rest, and the
 * message is held. After a signal the state is read again: a turn that shows there is held, and nothing is sent after it.
 *
 * What stays open, and cannot be closed from outside the process:
 * - A message that reaches the process after the last read of its presence file (microseconds before the signal), or before
 *   Claude Code has written `busy` (its own delay, not measured), meets SIGINT at the very start of its turn. The Board reads
 *   afterwards: it holds its message when the turn shows, in the presence file or as a row with a time. A process that ends
 *   before it wrote anything leaves nothing to read.
 * - A PID reused in the milliseconds between the `ps` of a look and its signal. PIDs on this OS grow and wrap, so this needs a
 *   wrap in that gap, and no call here binds a signal to a process atomically.
 * - With two holders on one thread, a turn that starts after A got its signal: A cannot be asked to forget it. B then gets none.
 */
async function endHolders(holders: Holder[], release: Release): Promise<string | null> {
  let live = holders;
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    const next: Holder[] = [], signalled: Holder[] = [];
    for (const holder of live) {
      const seen = look(holder, release, signalled);
      if (seen.state === 'gone') continue;
      next.push(holder);
      if (seen.state === 'stays') {
        // After a first signal a process can remove its presence file and still be on its way out: it gets no signal, and more time.
        if (signal === 'SIGINT' || seen.code !== 'NATIVE_RELEASE_UNVERIFIED') return seen.code;
        continue;
      }
      try { release.probes.signal(holder.pid, signal); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') return 'NATIVE_RELEASE_UNVERIFIED'; }
      signalled.push(holder);
    }
    live = next;
    if (!live.length) break;
    for (let poll = 0; poll < SIGNAL_POLLS; poll++) {
      live = live.filter(holder => release.probes.exists(holder.pid));
      if (!live.length) break;
      if (release.turnStarted()) return 'NATIVE_TURN_RUNNING';
      for (const holder of live) {
        const problem = turnShown(holder, release);
        if (problem) return problem;
      }
      await release.probes.sleep(SIGNAL_POLL_MS);
    }
    if (!live.length) break;
  }
  for (const holder of live) {
    const seen = look(holder, release);
    if (seen.state !== 'gone') return seen.state === 'stays' ? seen.code : 'NATIVE_RELEASE_FAILED';
  }
  // The process is gone. A turn that started in the last instant shows here: its message comes first, so this one waits.
  return release.turnStarted() ? 'NATIVE_TURN_RUNNING' : null;
}

const COMMAND_SHELL=/(^|\/)(zsh|bash|sh|dash)( |$)/;
/** A process with a shell under it has background work that ending it would kill. MCP servers are not shells. */
export function hasBackgroundShell(rows:{pid:number;ppid:number;command:string}[],root:number):boolean{
  const under=new Set([root]);
  for(let changed=true;changed;){changed=false;for(const row of rows)if(under.has(row.ppid)&&!under.has(row.pid)){under.add(row.pid);changed=true;if(COMMAND_SHELL.test(row.command))return true;}}
  return false;
}
async function processRows(){
  const {stdout}=await promisify(execFile)('ps',['-axo','pid=,ppid=,command='],{timeout:4000,maxBuffer:8*1024*1024});
  return stdout.split('\n').flatMap(line=>{const m=/^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line);return m?[{pid:Number(m[1]),ppid:Number(m[2]),command:m[3]}]:[];});
}
/** Under an idle agent process only the Board's own helper stays (seen on 1/11, on every live session). A job can replace its shell (`exec`), so anything else counts as a job. */
const BOARD_HELPER=fileURLToPath(new URL('../scripts/human-input.mjs',import.meta.url));
const isHelper=(command:string,helper:string)=>{const start=command.indexOf(' ');return start>0&&/(^|\/)node$/.test(command.slice(0,start))&&(command.slice(start+1)===helper||command.startsWith(`${helper} `,start+1));};
export function hasUnknownChild(rows:{pid:number;ppid:number;command:string}[],root:number,helper=BOARD_HELPER):boolean{
  return rows.some(row=>row.ppid===root&&!isHelper(row.command,helper));
}
/** A job a process started and is still running. No answer from `ps` counts as a job: nothing is touched. */
export async function hasBackgroundWork(pids:number[]):Promise<boolean>{
  if(!pids.length)return false;
  const rows=await processRows().catch(()=>null);
  return !rows||pids.some(pid=>hasUnknownChild(rows,pid));
}
const systemProbes = (home: string): ReleaseProbes => ({
  rows: processRows,
  started: pid => {
    try { return execFileSync('/bin/ps', ['-o', 'lstart=', '-p', String(pid)], { encoding: 'utf8', timeout: 2000, stdio: ['ignore', 'pipe', 'ignore'], env: { LC_ALL: 'C', TZ: 'UTC' } }).trim() || null; }
    catch (error) { if ((error as { status?: number }).status === 1) return null; throw error; }
  },
  presence: pid => presenceFile(home, pid),
  exists: pid => { try { process.kill(pid, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code !== 'ESRCH'; } },
  signal: (pid, signal) => { process.kill(pid, signal); },
  sleep: ms => new Promise(done => setTimeout(done, ms)),
  now: Date.now,
});

/**
 * Frees the thread from Desktop's processes on it. Returns null when free and no turn showed, else the reason it stays held.
 * `closeUntil`: until when his act allows a signal, checked right before each one. Infinity: his own message, which has no limit.
 */
export async function freeDesktopThread(home:string,nativeId:string,pids:number[],dropPrompt:boolean,folder?:ThreadFolder,closeUntil=Infinity,probes:ReleaseProbes=systemProbes(home)):Promise<string|null>{
  if(!pids.length)return 'NATIVE_RELEASE_UNVERIFIED';
  const since=fileSize(folder?.transcript);
  const turnStarted=()=>since!==null&&turnRowsAfter(folder!.transcript!,since);
  const holders:Holder[]=[];
  for(const pid of pids){
    const hold=holdFrom(probes.presence(pid),pid,nativeId,folder);
    const problem=releaseProblem(hold,dropPrompt);if(problem)return problem;
    // The file says when its process started, and the OS must agree. Otherwise it is the file of a process that ended, and this PID is another.
    let started:string|null=null;try{started=probes.started(pid);}catch{/* No answer proves nothing. */}
    if(!hold!.procStart||started!==hold!.procStart)return 'NATIVE_RELEASE_UNVERIFIED';
    holders.push({pid,procStart:hold!.procStart});
  }
  const rows=await probes.rows().catch(()=>null);
  if(!rows||pids.some(pid=>hasBackgroundShell(rows,pid)))return 'NATIVE_BACKGROUND_WORK';
  const problem=await endHolders(holders,{nativeId,dropPrompt,folder,probes,turnStarted,closeUntil});
  forgetNativeProcesses();
  return problem;
}
