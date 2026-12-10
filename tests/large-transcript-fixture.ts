import { open } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';

/**
 * #369: a large synthetic Claude transcript in a temp folder. Generic filler rows only; nothing comes from a real
 * transcript. `before` rows go first, then filler up to `bytes`, then `after` rows (the last lines of the file).
 */
export async function writeLargeTranscript(path: string, sessionId: string, bytes: number, rows: { before?: string[]; after?: string[]; append?: boolean } = {}) {
  const filler = (n: number) => JSON.stringify({ type: 'user', uuid: randomUUID(), sessionId, timestamp: new Date().toISOString(),
    message: { role: 'user', content: `Synthetic filler row ${n}. ` + 'Generic text for a large transcript. '.repeat(220) } }) + '\n';
  const handle = await open(path, rows.append ? 'a' : 'w');
  try {
    let written = 0;
    for (const row of rows.before ?? []) { await handle.write(row); written += Buffer.byteLength(row); }
    const tail = (rows.after ?? []).reduce((sum, row) => sum + Buffer.byteLength(row), 0);
    // One 4 MiB block of filler rows, written again until the file reaches its size.
    const rowsOfBlock: string[] = [];
    let n = 0;
    for (let length = 0; length < Math.min(4 * 1024 * 1024, bytes);) { const row = filler(n++); rowsOfBlock.push(row); length += Buffer.byteLength(row); }
    const unit = Buffer.from(rowsOfBlock.join(''));
    while (written + unit.length <= bytes - tail) { await handle.write(unit); written += unit.length; }
    while (written + tail < bytes) { const row = filler(n++); await handle.write(row); written += Buffer.byteLength(row); }
    for (const row of rows.after ?? []) await handle.write(row);
  } finally { await handle.close(); }
}

/** A native Claude Code tool-call row for a Board tool. */
export const toolRow = (sessionId: string, toolUseId: string, tool: string, input: unknown, extra: Record<string, unknown> = {}) =>
  JSON.stringify({ type: 'assistant', uuid: randomUUID(), sessionId, timestamp: new Date().toISOString(), ...extra,
    message: { role: 'assistant', content: [{ type: 'tool_use', id: toolUseId, name: `mcp__master_board__${tool}`, input }] } }) + '\n';

/** A short generic row, so the call sits a few lines before the end. */
export const chatRow = (sessionId: string, n: number) =>
  JSON.stringify({ type: 'user', uuid: randomUUID(), sessionId, timestamp: new Date().toISOString(), message: { role: 'user', content: `Synthetic short row ${n}.` } }) + '\n';
