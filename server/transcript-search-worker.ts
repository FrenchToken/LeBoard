import { parentPort } from 'node:worker_threads';
import { CallSearch, CLAUDE_CALLS, CODEX_CALLS, GEMINI_CALLS, searchReads } from './transcript-search';

/**
 * #583: the transcript scan of a caller proof, in a worker thread. The server thread sends a run (search key, format,
 * call id, paths); each row that holds the call id goes back to the server thread, which decides (its `visit`); the
 * worker then goes on or ends. Indexes and budgets live here, so they hold over the passes of one proof.
 */
const formats = { claude: CLAUDE_CALLS, codex: CODEX_CALLS, gemini: GEMINI_CALLS };
const searches = new Map<string, CallSearch>();
const waiting = new Map<number, (decided: boolean) => void>();
let rowIds = 0;
const port = parentPort!;

port.on('message', (message: any) => {
  if (message.t === 'decision') { waiting.get(message.rowId)?.(message.decided === true); waiting.delete(message.rowId); return; }
  if (message.t === 'dispose') { searches.get(message.search)?.dispose(); searches.delete(message.search); return; }
  if (message.t !== 'run') return;
  let search = searches.get(message.search);
  if (search) { searches.delete(message.search); searches.set(message.search, search); }
  else {
    const format = formats[message.format as keyof typeof formats];
    if (!format) { port.postMessage({ t: 'error', id: message.id, message: 'unknown format' }); return; }
    search = new CallSearch(format, message.callId);
    searches.set(message.search, search);
    if (searches.size > 1024) { const old = searches.keys().next().value!; searches.get(old)?.dispose(); searches.delete(old); }
  }
  const before = searchReads.bytes;
  search.run(message.paths, (path, row) => new Promise<boolean>(resolve => {
    const rowId = ++rowIds;
    waiting.set(rowId, resolve);
    port.postMessage({ t: 'row', id: message.id, rowId, path, row });
  })).then(
    end => port.postMessage({ t: 'end', id: message.id, end, bytes: searchReads.bytes - before }),
    error => port.postMessage({ t: 'error', id: message.id, message: String(error?.message ?? error) }));
});

port.postMessage({ t: 'ready' });
