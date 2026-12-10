import { execFile, type ChildProcess } from 'node:child_process';

/** Readers own a process group, including the native CLI behind a script launcher. */
export const readerProcessGroup = process.platform !== 'win32';
const stopping = new WeakSet<ChildProcess>();
const GRACE_MS = 1000;

function signal(pid: number, value: NodeJS.Signals): boolean {
  try { process.kill(pid, value); return true; } catch { return false; }
}

/** Stop only a child we spawned. Keep the group kill even when its launcher exits on TERM. */
export function stopReaderProcess(child: ChildProcess): void {
  if (!child.pid || stopping.has(child)) return;
  stopping.add(child);
  const pid = child.pid;
  if (readerProcessGroup && signal(-pid, 'SIGTERM')) {
    setTimeout(() => signal(-pid, 'SIGKILL'), GRACE_MS).unref();
    return;
  }
  // The launcher may have exited while descendants still hold its process group and streams.
  // Without that group, an exited launcher no longer proves ownership of a live PID.
  if (child.exitCode !== null || child.signalCode !== null) return;
  // Older/non-group launchers: capture descendants before TERM can reparent them.
  execFile('/bin/ps', ['-axo', 'pid=,ppid='], { encoding: 'utf8', timeout: 250, maxBuffer: 4 * 1024 * 1024 }, (_error, stdout) => {
    const rows = stdout.split('\n').map(line => line.trim().split(/\s+/).map(Number));
    const owned = new Set([pid]);
    for (let changed = true; changed;) {
      changed = false;
      for (const [candidate, parent] of rows) if (owned.has(parent) && !owned.has(candidate) && candidate > 1) {
        owned.add(candidate); changed = true;
      }
    }
    const descendants = [...owned].reverse();
    for (const target of descendants) signal(target, 'SIGTERM');
    setTimeout(() => { for (const target of descendants) signal(target, 'SIGKILL'); }, GRACE_MS).unref();
  });
}
