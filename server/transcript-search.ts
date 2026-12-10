import { open, stat, type FileHandle } from 'node:fs/promises';

/**
 * #369: find the row of one native tool call in a session's transcripts, without reading or parsing whole files.
 * A 107 MB transcript with 96 sub-agent transcripts froze the Board: each proof attempt parsed a 2 MB tail of every
 * file, again and again, on the main thread.
 *
 * - Each transcript has one index, shared by all proofs: the byte range already read (device + inode, size, time),
 *   and the call ids of the rows in it. A proof reads only the bytes appended since, then, if its call is still not
 *   there, older bytes from the end backwards in chunks, within its own budget.
 * - A row is decoded only when its raw bytes hold the format's marker (a Board tool name, or a Codex call type).
 * - Every read is asynchronous: other requests run between two chunks.
 * - The older bytes that one proof reads are bounded by PROOF_SCAN_BYTES over all its files.
 * - #583: the scan itself (reads, marker search, JSON.parse) runs in a worker thread (`transcript-search-client.ts`), so
 *   the Board's HTTP server never waits for it. This module is the scan; the client is how the server calls it.
 */
export const PROOF_SCAN_BYTES = 16 * 1024 * 1024;
/** The first read of a file is small: a call row is almost always in its last kilobytes. */
const FIRST_CHUNK = 64 * 1024;
/** Later reads of a file double, up to this size. */
const CHUNK_MAX = 4 * 1024 * 1024;
/** A row longer than this is never decoded. A call row is far smaller. */
const MAX_ROW_BYTES = 4 * 1024 * 1024;
const LINE_STEP = 64 * 1024;
/** Files written in this period are read deeper first. */
const RECENT_MS = 30 * 60_000;
/** The last bytes before the indexed end: growth must leave them unchanged. */
const SEAM = 64;
const MAX_CALLS = 4096;

/**
 * How one transcript format names its calls: a marker that every call row holds, and the call ids of a parsed row.
 * `scoped`: each search keeps its own indexes. A format whose rows carry no call id the helper can know (Gemini) gives
 * every Board call row the one id GEMINI_ANY, and the caller's `visit` decides by the row's content; with shared indexes,
 * a row that an earlier proof read would never reach a later proof.
 */
export interface CallFormat { name: string; marker: Buffer; ids: (row: any) => string[]; scoped?: boolean }
export const CLAUDE_CALLS: CallFormat = { name: 'claude', marker: Buffer.from('mcp__master_board__board_'),
  ids: row => (Array.isArray(row?.message?.content) ? row.message.content : [])
    .filter((b: any) => b?.type === 'tool_use' && typeof b.id === 'string' && typeof b.name === 'string' && b.name.startsWith('mcp__master_board__board_'))
    .map((b: any) => b.id) };
export const CODEX_CALLS: CallFormat = { name: 'codex', marker: Buffer.from('_call"'),
  ids: row => row?.type === 'response_item' && ['function_call', 'custom_tool_call'].includes(row.payload?.type)
    ? [row.payload.id, row.payload.call_id].filter((id: unknown): id is string => typeof id === 'string') : [] };

/** A Board tool name as Gemini CLI or Antigravity record it: `mcp_master_board_<tool>`, `mcp__master_board__<tool>` or the bare tool. */
const GEMINI_TOOL = /^(?:mcp__master_board__|mcp_master_board_)?(board_[a-z_]{1,60})$/;
/** A value that the compact Antigravity transcript wrote as JSON text: the value it holds, or the text itself. */
export function unwrapJson(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  const text = value.trim();
  if (!/^["{[]/.test(text)) return value;
  try { return JSON.parse(text); } catch { return value; }
}
/** One Board call that a Gemini CLI or Antigravity row records, its tool named as Claude names it. */
export interface GeminiCall { name: string; tool: string; input: Record<string, unknown>; at: number; id: string | null; key: string; compactInput: Record<string, unknown> | null }
const record = (value: unknown): Record<string, unknown> | null => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
/** Every string argument written as JSON text, read again: only for the compact `transcript.jsonl`. */
const unwrapValues = (input: Record<string, unknown>) => Object.fromEntries(Object.entries(input).map(([k, v]) => [k, unwrapJson(v)]));
/**
 * The Board calls of one model row. Antigravity: a `PLANNER_RESPONSE` row of the model, with a lazy `call_mcp_tool`
 * (ServerName `master_board`) or an eager `mcp_master_board_<tool>` call; its call key is `step-<step_index>-<index>`.
 * Gemini CLI: a `gemini` row with `toolCalls`, keyed by the call's own id. Anything else gives no call.
 */
export function geminiBoardCalls(row: any): GeminiCall[] {
  if (!row || typeof row !== 'object') return [];
  const out: GeminiCall[] = [];
  if (row.type === 'PLANNER_RESPONSE' && row.source === 'MODEL' && Array.isArray(row.tool_calls) && Number.isInteger(row.step_index)) {
    const at = Date.parse(String(row.created_at ?? ''));
    row.tool_calls.forEach((tc: any, index: number) => {
      if (!tc || typeof tc.name !== 'string') return;
      const args = record(unwrapJson(tc.args)) ?? {};
      let tool: string | undefined, input: Record<string, unknown> | null;
      if (tc.name === 'call_mcp_tool') {
        if (unwrapJson(args.ServerName) !== 'master_board') return;
        const name = unwrapJson(args.ToolName);
        tool = typeof name === 'string' ? GEMINI_TOOL.exec(name)?.[1] : undefined;
        const raw = args.Arguments === undefined ? {} : args.Arguments;
        input = record(raw) ?? record(unwrapJson(raw));
      } else {
        // An eager tool always carries its server prefix.
        tool = /^mcp_/.test(tc.name) ? GEMINI_TOOL.exec(tc.name)?.[1] : undefined;
        input = args;
      }
      if (!tool || !input) return;
      out.push({ name: `mcp__master_board__${tool}`, tool, input, compactInput: unwrapValues(input), at,
        id: typeof tc.id === 'string' ? tc.id : null, key: `step-${row.step_index}-${index}` });
    });
    return out;
  }
  if (row.type === 'gemini' && Array.isArray(row.toolCalls)) {
    for (const tc of row.toolCalls) {
      if (!tc || typeof tc.name !== 'string' || typeof tc.id !== 'string') continue;
      const tool = GEMINI_TOOL.exec(tc.name)?.[1], input = record(unwrapJson(tc.args));
      if (!tool || !input) continue;
      out.push({ name: `mcp__master_board__${tool}`, tool, input, compactInput: null, at: Date.parse(String(tc.timestamp ?? row.timestamp ?? '')), id: tc.id, key: tc.id });
    }
  }
  return out;
}
/** The one id of every Gemini Board call row: the server decides on the content of each one. */
export const GEMINI_ANY = '*';
export const GEMINI_CALLS: CallFormat = { name: 'gemini', marker: Buffer.from('board_'), scoped: true,
  ids: row => geminiBoardCalls(row).length ? [GEMINI_ANY] : [] };

/** Test counter: every byte that a transcript search read. */
export const searchReads = { bytes: 0 };

/**
 * One transcript. Every call row that starts at or after `low` and ends at or before `high` is in `calls`. `high` is
 * lowered to the start of a row that was still being written, so that row is read again.
 */
interface FileIndex { id: string; size: number; mtime: number; low: number; high: number; seam: Buffer; calls: Map<string, { at: number; end: number }> }
interface FileInfo { path: string; id: string; size: number; mtime: number }
const indexes = new Map<string, FileIndex>();
/** Passes never overlap: each one reads only what the passes before it did not. */
let queue: Promise<unknown> = Promise.resolve();
export type SearchEnd = 'found' | 'not-found' | 'too-large';
export type Visit = (path: string, row: any) => boolean | Promise<boolean>;

async function readAt(handle: FileHandle, from: number, to: number): Promise<Buffer> {
  const buffer = Buffer.allocUnsafe(Math.max(0, to - from));
  let done = 0;
  while (done < buffer.length) {
    const { bytesRead } = await handle.read(buffer, done, buffer.length - done, from + done);
    if (!bytesRead) break;
    done += bytesRead;
  }
  searchReads.bytes += done;
  return buffer.subarray(0, done);
}

/** The whole row around byte `at`. No text when it is longer than MAX_ROW_BYTES; `partial` when its end is not written yet. */
async function rowAt(handle: FileHandle, data: Buffer, base: number, at: number, size: number): Promise<{ start: number; end: number; text: string | null; partial: boolean }> {
  let start = 0;
  const before = data.lastIndexOf(10, at - base);
  if (before >= 0) start = base + before + 1;
  else if (base > 0) {
    for (let to = base; to > 0;) {
      const from = Math.max(0, to - LINE_STEP), piece = await readAt(handle, from, to), nl = piece.lastIndexOf(10);
      if (nl >= 0) { start = from + nl + 1; break; }
      if (at - from > MAX_ROW_BYTES) return { start: from, end: at + 1, text: null, partial: false };
      to = from;
    }
  }
  let end = -1;
  const after = data.indexOf(10, at - base);
  if (after >= 0) end = base + after;
  else {
    for (let from = base + data.length; from < size;) {
      const to = Math.min(size, from + LINE_STEP), piece = await readAt(handle, from, to), nl = piece.indexOf(10);
      if (nl >= 0) { end = from + nl; break; }
      if (to - start > MAX_ROW_BYTES) return { start, end: to, text: null, partial: false };
      from = to;
    }
    if (end < 0) return { start, end: size, text: null, partial: true };
  }
  if (end - start > MAX_ROW_BYTES) return { start, end, text: null, partial: false };
  const inside = start >= base && end <= base + data.length;
  const bytes = inside ? data.subarray(start - base, end - base) : await readAt(handle, start, end);
  return { start, end, text: bytes.toString('utf8'), partial: false };
}

/** One proof: its own budget for older bytes, over the shared indexes of its files. */
let scopes = 0;
export class CallSearch {
  private spent = 0;
  private scope = 0;
  private passes = 0;
  private seen = new Set<string>();
  private chunks = new Map<string, number>();
  constructor(private format: CallFormat, private callId: string, private budget = PROOF_SCAN_BYTES) { if (format.scoped) this.scope = ++scopes; }

  /** A scoped search's own indexes go with it. */
  dispose() { if (this.scope) for (const path of this.seen) indexes.delete(this.key(path)); }

  /**
   * One pass over `paths`. `visit` gets each parsed row that holds this call id and returns true when the row decides
   * the proof. 'too-large' means the budget ran out with older bytes still unread.
   */
  run(paths: string[], visit: Visit): Promise<SearchEnd> {
    const pass = queue.catch(() => undefined).then(() => this.pass(paths, visit));
    queue = pass;
    return pass;
  }

  private key(path: string) { return this.scope ? `${this.format.name}\n#${this.scope}\n${path}` : `${this.format.name}\n${path}`; }
  private index(path: string) { return indexes.get(this.key(path))!; }

  private async pass(paths: string[], visit: Visit): Promise<SearchEnd> {
    const now = Date.now(), first = this.passes++ === 0;
    const infos = (await Promise.all(paths.map(async path => {
      const s = await stat(path).catch(() => null);
      return s?.isFile() ? { path, id: `${s.dev}:${s.ino}`, size: s.size, mtime: s.mtimeMs } : null;
    }))).filter((f): f is FileInfo => f !== null);
    // 1. The bytes appended since the last read. A file that appeared after this proof began holds only new bytes.
    for (const file of infos) {
      let index = indexes.get(this.key(file.path));
      if (index && !await this.unchangedBefore(file, index)) index = undefined;
      if (!index || file.size - index.high > this.budget) {
        const fresh = !index && !first && !this.seen.has(file.path) && file.size <= this.budget;
        index = fresh ? { id: file.id, size: file.size, mtime: file.mtime, low: 0, high: 0, seam: Buffer.alloc(0), calls: new Map() } : await this.fromEnd(file);
      }
      // Most recently used last: the oldest index goes first when there are too many.
      indexes.delete(this.key(file.path));
      indexes.set(this.key(file.path), index);
      if (indexes.size > 2048) indexes.delete(indexes.keys().next().value!);
      this.seen.add(file.path);
      if (file.size > index.high && await this.forward(file, index, visit)) return 'found';
      index.size = file.size;index.mtime = file.mtime;
    }
    // 2. A call row that an earlier read already indexed.
    for (const file of infos) {
      const index = this.index(file.path), at = index.calls.get(this.callId);
      if (at && await this.indexed(file, index, at, visit)) return 'found';
    }
    // 3. Older bytes, from the end backwards: a small read of every file first, then deeper reads, recent files first.
    const recent = (f: FileInfo) => now - f.mtime < RECENT_MS;
    const order = [...infos].sort((a, b) => Number(recent(b)) - Number(recent(a)) || b.mtime - a.mtime);
    for (const file of order) {
      if (this.index(file.path).low > 0 && !this.chunks.has(file.path) && this.spent < this.budget && await this.backward(file, visit)) return 'found';
    }
    for (const tier of [order.filter(recent), order.filter(f => !recent(f))]) {
      for (;;) {
        const open = tier.filter(f => this.index(f.path).low > 0);
        if (!open.length || this.spent >= this.budget) break;
        for (const file of open) {
          if (this.spent >= this.budget) break;
          if (await this.backward(file, visit)) return 'found';
        }
      }
    }
    return infos.some(f => this.index(f.path).low > 0) ? 'too-large' : 'not-found';
  }

  /** An index that has read nothing yet: older bytes are read from the end. */
  private async fromEnd(file: FileInfo): Promise<FileIndex> {
    return { id: file.id, size: file.size, mtime: file.mtime, low: file.size, high: file.size, seam: await this.seamOf(file.path, file.size), calls: new Map() };
  }

  /** The same file, and its indexed bytes did not change: it only grew. */
  private async unchangedBefore(file: FileInfo, index: FileIndex) {
    if (index.id !== file.id || file.size < index.high) return false;
    if (file.size === index.size && file.mtime === index.mtime) return true;
    return (await this.seamOf(file.path, index.high)).equals(index.seam);
  }

  private async seamOf(path: string, end: number) {
    if (!end) return Buffer.alloc(0);
    const handle = await open(path, 'r').catch(() => null);
    if (!handle) return Buffer.alloc(0);
    try { return await readAt(handle, Math.max(0, end - SEAM), end); } finally { await handle.close(); }
  }

  private async indexed(file: FileInfo, index: FileIndex, at: { at: number; end: number }, visit: Visit) {
    const handle = await open(file.path, 'r').catch(() => null);
    if (!handle) return false;
    let row: any = null;
    try { row = JSON.parse((await readAt(handle, at.at, at.end)).toString('utf8')); } catch { /* Changed below: read again. */ }
    finally { await handle.close(); }
    // The indexed row is no longer there: this file is read again from its end.
    if (!this.format.ids(row).includes(this.callId)) { indexes.set(this.key(file.path), await this.fromEnd(file)); return false; }
    return await visit(file.path, row);
  }

  /**
   * Markers that start in [startMin, startMax) within [from, to), in file order. Every row is indexed, also after the
   * row that decided the proof: the index claims the whole range.
   */
  private async scan(file: FileInfo, index: FileIndex, from: number, to: number, startMin: number, startMax: number, visit: Visit): Promise<boolean> {
    const handle = await open(file.path, 'r').catch(() => null);
    if (!handle) return false;
    try {
      const marker = this.format.marker, n = marker.length;
      let rowEnd = -1, decided = false;
      for (let base = from; base < to;) {
        const end = Math.min(to, base + CHUNK_MAX + n - 1), data = await readAt(handle, base, end);
        if (!data.length) break;
        for (let i = data.indexOf(marker); i >= 0; i = data.indexOf(marker, i + 1)) {
          const at = base + i;
          if (at < startMin || at >= startMax || at < rowEnd) continue;
          const row = await rowAt(handle, data, base, at, file.size);
          // The row that is still being written: the next pass reads it again from its start.
          if (row.partial) { index.high = Math.min(index.high, row.start); return decided; }
          rowEnd = row.end;
          if (row.text === null) continue;
          let parsed: any;
          try { parsed = JSON.parse(row.text); } catch { continue; }
          const ids = this.format.ids(parsed);
          for (const id of ids) {
            const known = index.calls.get(id);
            // The first row in file order keeps the id.
            if (!known || row.start < known.at) index.calls.set(id, { at: row.start, end: row.end });
          }
          // Too many calls: the oldest quarter is forgotten. A proof of one of them fails closed.
          if (index.calls.size > MAX_CALLS) {
            const oldest = [...index.calls.entries()].sort((a, b) => a[1].at - b[1].at).slice(0, MAX_CALLS / 4);
            for (const [id] of oldest) index.calls.delete(id);
          }
          if (!decided && ids.includes(this.callId)) decided = await visit(file.path, parsed);
        }
        if (end >= to) break;
        base = end - n + 1;
      }
      return decided;
    } finally { await handle.close(); }
  }

  private async forward(file: FileInfo, index: FileIndex, visit: Visit): Promise<boolean> {
    const n = this.format.marker.length, high = index.high, from = Math.max(index.low, high - n + 1);
    index.high = file.size;
    // A marker that ends after the old `high` was not complete when it was read.
    const decided = await this.scan(file, index, from, file.size, from, file.size, visit);
    index.seam = await this.seamOf(file.path, index.high);
    return decided;
  }

  private async backward(file: FileInfo, visit: Visit): Promise<boolean> {
    const index = this.index(file.path), n = this.format.marker.length, chunk = this.chunks.get(file.path) ?? FIRST_CHUNK;
    const take = Math.min(chunk, index.low, this.budget - this.spent);
    if (take <= 0) return false;
    const low = index.low, start = low - take;
    this.spent += take;
    this.chunks.set(file.path, Math.min(CHUNK_MAX, chunk * 2));
    index.low = start;
    // A marker that starts before the old `low` and ends before `high` is new to the index.
    return this.scan(file, index, start, Math.min(index.high, low + n - 1), start, low, visit);
  }
}
