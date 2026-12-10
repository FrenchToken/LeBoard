import { open, readdir, stat, type FileHandle } from 'node:fs/promises';
import type { BigIntStats } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';

/**
 * Claude Code can continue a conversation in a new transcript file with a new session id. When it compacts, the new
 * file starts with a `compact_boundary` system row whose uuid is the boundary row that the earlier file wrote. This
 * module follows that chain back to the history in which a card was asked.
 *
 * Proof rule: the caller's own transcript starts with boundary U, and some transcript in the same project folder holds
 * the card's creating `board_ask_*` tool block as a native main-thread assistant row, and later the boundary row U.
 * The boundary of that file is followed the same way, up to MAX_HOPS. Quoted text never counts: only parsed rows of
 * the exact type, subtype and block name. Nothing here reads message text.
 *
 * #369: every caller proof of a card owner reads this index, and the caller's own transcript grows with each call. A
 * 107 MB transcript was read again in full on each call. The index now reads only the bytes appended since, and only
 * after it has checked that every row it relies on is still there, unchanged, at the same place. It finds its two
 * markers in raw bytes and decodes only the rows that hold one.
 */
export const MAX_HOPS = 8;
/** A transcript larger than this is not indexed: it gives no proof. */
const MAX_FILE_BYTES = 512 * 1024 * 1024;
/** The first row with a uuid must appear in this many bytes; later rows cannot be the head of a continuation. */
const HEAD_BYTES = 2 * 1024 * 1024;
const ASK_TOOL = /^mcp__master_board__board_ask_(human|ticket)$/;
const CHUNK = 4 * 1024 * 1024;
const MARKERS = [Buffer.from('"compact_boundary"'), Buffer.from('mcp__master_board__board_ask_')];
/** The last bytes before the indexed end: growth must leave them unchanged. */
const SEAM = 64;

/** A row the index relies on, with the newline before and after it. */
interface ProofRow { at: number; length: number; hash: string }
interface Index {
  revision: string; file: string; offset: number; seam: Buffer;
  /** The uuid of the first uuid-carrying row when it is a compact boundary; null when the file starts its own history. */
  head: string | null; headDone: boolean;
  /** Byte offsets of the rows: their order is the order of the file. */
  boundaries: Map<string, number>; askCalls: Map<string, number>;
  /** Every row that set the head, a boundary or an ask call. */
  proofs: ProofRow[];
}
const indexes = new Map<string, Index>();
const indexing = new Map<string, Promise<Index | null>>();
const revision = (info: BigIntStats) => `${info.dev}:${info.ino}:${info.size}:${info.mtimeNs}:${info.ctimeNs}`;
const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
/** Test counter: bytes the index read from transcripts. */
export const chainReads = { bytes: 0 };

async function readAt(handle: FileHandle, from: number, to: number): Promise<Buffer> {
  const buffer = Buffer.allocUnsafe(Math.max(0, to - from));
  let done = 0;
  while (done < buffer.length) {
    const { bytesRead } = await handle.read(buffer, done, buffer.length - done, from + done);
    if (!bytesRead) break;
    done += bytesRead;
  }
  chainReads.bytes += done;
  return buffer.subarray(0, done);
}

function absorb(index: Index, at: number, bytes: Buffer) {
  let row: any;
  try { row = JSON.parse(bytes.toString('utf8')); } catch { return; }
  if (!row || typeof row !== 'object') return;
  const main = !row.isSidechain && !row.agentId;
  const boundary = main && row.type === 'system' && row.subtype === 'compact_boundary' && typeof row.uuid === 'string';
  let relied = false;
  if (!index.headDone && typeof row.uuid === 'string') {
    index.head = boundary ? row.uuid : null;
    index.headDone = true;relied = true;
  }
  if (boundary && !index.boundaries.has(row.uuid)) { index.boundaries.set(row.uuid, at);relied = true; }
  if (main && row.type === 'assistant' && Array.isArray(row.message?.content)) {
    for (const block of row.message.content) {
      if (block?.type === 'tool_use' && typeof block.id === 'string' && typeof block.name === 'string' && ASK_TOOL.test(block.name)
        && !index.askCalls.has(block.id)) { index.askCalls.set(block.id, at);relied = true; }
    }
  }
  if (relied) index.proofs.push({ at, length: bytes.length, hash: digest(bytes) });
}

/** Complete rows `data` (ending with a newline) at file offset `base`: every row of the head, then rows with a marker. */
function consume(index: Index, data: Buffer, base: number) {
  let position = 0;
  while (!index.headDone && position < data.length) {
    if (base + position > HEAD_BYTES) { index.headDone = true; break; }
    const end = data.indexOf(10, position);
    absorb(index, base + position, data.subarray(position, end));
    position = end + 1;
  }
  const starts = new Set<number>();
  for (const marker of MARKERS) {
    for (let at = data.indexOf(marker, position); at >= 0; at = data.indexOf(marker, at + 1)) starts.add(data.lastIndexOf(10, at) + 1);
  }
  for (const start of [...starts].sort((a, b) => a - b)) absorb(index, base + start, data.subarray(start, data.indexOf(10, start)));
  index.offset = base + data.length;
}

/** Index the rows from `index.offset` to `size`. An unfinished last row is left for the next read. */
async function extend(handle: FileHandle, index: Index, size: number): Promise<boolean> {
  let position = index.offset, parts: Buffer[] = [];
  while (position < size) {
    const chunk = await readAt(handle, position, Math.min(size, position + CHUNK));
    if (!chunk.length) return false;
    position += chunk.length;
    if (chunk.lastIndexOf(10) < 0) { parts.push(chunk); continue; }
    const data = parts.length ? Buffer.concat([...parts, chunk]) : chunk, last = data.lastIndexOf(10);
    consume(index, data.subarray(0, last + 1), index.offset);
    parts = last + 1 < data.length ? [data.subarray(last + 1)] : [];
  }
  index.seam = index.offset ? await readAt(handle, Math.max(0, index.offset - SEAM), index.offset) : Buffer.alloc(0);
  return true;
}

/** The file only grew: its indexed end and every row the index relies on are unchanged, at the same place. */
async function holds(handle: FileHandle, index: Index, size: number): Promise<boolean> {
  if (size < index.offset) return false;
  if (index.offset && !(await readAt(handle, index.offset - index.seam.length, index.offset)).equals(index.seam)) return false;
  for (const row of index.proofs) {
    const from = Math.max(0, row.at - 1), bytes = await readAt(handle, from, row.at + row.length + 1), lead = row.at - from;
    if (bytes.length !== lead + row.length + 1 || (lead && bytes[0] !== 10) || bytes[bytes.length - 1] !== 10) return false;
    if (digest(bytes.subarray(lead, lead + row.length)) !== row.hash) return false;
  }
  return true;
}

/** Reuse an unchanged transcript. A grown one is read from its indexed end, only if every row the index relies on holds. */
export function chainIndex(path: string): Promise<Index | null> {
  const pending = indexing.get(path);
  if (pending) return pending;
  const read = readIndex(path).finally(() => { indexing.delete(path); });
  indexing.set(path, read);
  return read;
}

async function readIndex(path: string): Promise<Index | null> {
  const handle = await open(path, 'r').catch(() => null);
  if (!handle) { indexes.delete(path); return null; }
  try {
    const info = await handle.stat({ bigint: true });
    if (!info.isFile() || info.size > BigInt(MAX_FILE_BYTES)) { indexes.delete(path); return null; }
    const version = revision(info), cached = indexes.get(path), file = `${info.dev}:${info.ino}`, size = Number(info.size);
    if (cached?.revision === version) return cached;
    // Discard the old index unless the file only grew. Growth alone does not establish that its rows still exist:
    // each one is read again and compared. A file that was edited, cut or replaced is read again from its start.
    indexes.delete(path);
    const kept = cached && cached.file === file && await holds(handle, cached, size) ? cached : null;
    const index: Index = kept ? { ...kept, boundaries: new Map(kept.boundaries), askCalls: new Map(kept.askCalls), proofs: [...kept.proofs] }
      : { revision: version, file, offset: 0, seam: Buffer.alloc(0), head: null, headDone: false, boundaries: new Map(), askCalls: new Map(), proofs: [] };
    index.revision = version;
    if (!await extend(handle, index, size)) return null;
    // Written while it was read: what was indexed stands only if its rows are still there, in the same file.
    const after = await handle.stat({ bigint: true }), current = await stat(path, { bigint: true }).catch(() => null);
    if (!current || `${current.dev}:${current.ino}` !== file) return null;
    if ((revision(after) !== version || revision(current) !== version) && !await holds(handle, index, Number(after.size))) return null;
    indexes.set(path, index);
    if (indexes.size > 1024) indexes.delete(indexes.keys().next().value!);
    return index;
  } finally { await handle.close(); }
}

/**
 * The creating calls among `refs` that the caller's transcript continues after compaction. Search is limited to the
 * caller's own project folder (a resumed conversation keeps its folder) and to main transcripts, never sub-agents.
 * `allowed` vetoes each earlier file before it can prove a card or lead further back: a registered fork anywhere in
 * the chain breaks it, not only at the caller.
 */
export async function compactedCardCalls(callerPath: string, refs: ReadonlySet<string>,
  allowed: (path: string) => Promise<boolean> = async () => true): Promise<Set<string>> {
  const proved = new Set<string>();
  if (!refs.size) return proved;
  const caller = await chainIndex(callerPath);
  if (!caller?.head) return proved;
  const folder = dirname(callerPath);
  const names = (await readdir(folder).catch(() => [] as string[])).filter(name => name.endsWith('.jsonl'));
  const files = new Map<string, Index>();
  for (const name of names) {
    const path = join(folder, name), index = await chainIndex(path).catch(() => null);
    if (index) files.set(path, index);
  }
  const visited = new Set([callerPath]), vetted = new Map<string, boolean>();
  let frontier = [callerPath];
  for (let hop = 0; hop < MAX_HOPS && frontier.length && proved.size < refs.size; hop++) {
    const next: string[] = [];
    for (const current of frontier) {
      const head = files.get(current)?.head ?? (current === callerPath ? caller.head : null);
      if (!head) continue;
      for (const [path, index] of files) {
        // A file that also starts at this boundary is a sibling copy, not the history before it.
        if (path === current || index.head === head) continue;
        const at = index.boundaries.get(head);
        if (at === undefined) continue;
        if (!vetted.has(path)) vetted.set(path, await allowed(path).catch(() => false));
        if (!vetted.get(path)) continue;
        for (const ref of refs) { const asked = index.askCalls.get(ref); if (asked !== undefined && asked < at) proved.add(ref); }
        if (!visited.has(path)) { visited.add(path); next.push(path); }
      }
    }
    frontier = next;
  }
  return proved;
}
