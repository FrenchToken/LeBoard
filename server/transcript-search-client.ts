import { Worker } from 'node:worker_threads';
import { CallSearch, searchReads, type CallFormat, type SearchEnd, type Visit } from './transcript-search';

/**
 * #583: the same `run(paths, visit)` as CallSearch, but the scan runs in a worker thread. A proof over a 300 MB
 * transcript and 800 sub-agent transcripts spent CPU in reads and JSON.parse on the server thread. The server thread
 * now only decides on the rows the worker sends back (each holds the call id), and counts the bytes read.
 *
 * Every way the worker can fail refuses the proof (the caller gets UNCONFIRMED_CALLER) and never accepts one:
 * - Runs belong to the worker that got them: an event of a dead worker cannot touch the runs of its successor.
 * - A row for a run that is not known gets `decided: false`, so a worker never waits for a decision.
 * - A run that lasts longer than RUN_TIMEOUT_MS is refused and its worker is replaced.
 * - A worker that fails twice before it ever answered is given up: the scan runs in the server thread (logged once).
 */
interface Run { visit: Visit; resolve: (end: SearchEnd) => void; reject: (error: Error) => void; timer: NodeJS.Timeout }
interface Handle { worker: Worker; runs: Map<number, Run>; ready: boolean; dead: boolean }
let current: Handle | null = null;
let broken = false;
let earlyFailures = 0;
let runIds = 0;
const runTimeoutMs = () => Number(process.env.MASTER_BOARD_PROOF_RUN_TIMEOUT_MS) || 20_000;
const workerUrl = () => process.env.MASTER_BOARD_PROOF_WORKER_FILE ? new URL(process.env.MASTER_BOARD_PROOF_WORKER_FILE, 'file:///') : new URL('./transcript-search-worker.mjs', import.meta.url);

/** For tests: the worker that serves proofs now. */
export const currentSearchWorker = () => current?.worker ?? null;

function retire(handle: Handle, error: Error) {
  if (handle.dead) return;
  handle.dead = true;
  if (current === handle) current = null;
  if (!handle.ready && ++earlyFailures >= 2 && !broken) {
    broken = true;
    console.warn(`[transcript-search] the worker failed twice before it answered (${error.message}); proofs scan in the server thread from now on`);
  }
  const pending = [...handle.runs.values()];
  handle.runs.clear();
  for (const run of pending) { clearTimeout(run.timer); run.reject(error); }
  handle.worker.terminate().catch(() => undefined);
}

/** A 'message' listener keeps the process alive, so it is attached only while a run waits for the worker. */
function listen(handle: Handle) {
  handle.worker.on('message', function onMessage(message: any) {
    if (handle.dead) return;
    if (message.t === 'ready') { handle.ready = true; earlyFailures = 0; return; }
    const run = handle.runs.get(message.id);
    if (message.t === 'row') {
      const decide = (decided: boolean) => { if (!handle.dead) handle.worker.postMessage({ t: 'decision', rowId: message.rowId, decided }); };
      if (!run) { decide(false); return; }
      Promise.resolve().then(() => run.visit(message.path, message.row)).then(decide, () => decide(false));
      return;
    }
    if (!run) return;
    handle.ready = true; earlyFailures = 0;
    handle.runs.delete(message.id);
    clearTimeout(run.timer);
    if (message.t === 'end') { searchReads.bytes += message.bytes ?? 0; run.resolve(message.end); }
    else run.reject(new Error(String(message.message)));
    if (!handle.runs.size) handle.worker.off('message', onMessage);
  });
}

function start(): Handle | null {
  if (current) return current;
  if (broken || process.env.MASTER_BOARD_PROOF_IN_THREAD === '1') return null;
  try {
    const worker = new Worker(workerUrl());
    worker.unref();
    const handle: Handle = { worker, runs: new Map(), ready: false, dead: false };
    worker.on('error', error => retire(handle, error instanceof Error ? error : new Error(String(error))));
    worker.on('exit', code => retire(handle, new Error(`transcript search worker exited (${code})`)));
    current = handle;
    return handle;
  } catch (error) {
    broken = true;
    console.warn(`[transcript-search] the worker did not start (${(error as Error).message}); proofs scan in the server thread`);
    return null;
  }
}

export class RemoteCallSearch {
  private local: CallSearch | null = null;
  constructor(private key: string, private format: CallFormat, private callId: string) {}

  async run(paths: string[], visit: Visit): Promise<SearchEnd> {
    const handle = this.local ? null : start();
    if (!handle) return (this.local ??= new CallSearch(this.format, this.callId)).run(paths, visit);
    const id = ++runIds;
    return new Promise<SearchEnd>((resolve, reject) => {
      const timer = setTimeout(() => retire(handle, new Error('transcript search timed out')), runTimeoutMs());
      timer.unref();
      if (!handle.runs.size) listen(handle);
      handle.runs.set(id, { visit, resolve, reject, timer });
      handle.worker.postMessage({ t: 'run', id, search: this.key, format: this.format.name, callId: this.callId, paths });
    });
  }

  dispose() { this.local?.dispose(); if (current && !current.dead) current.worker.postMessage({ t: 'dispose', search: this.key }); }
}
