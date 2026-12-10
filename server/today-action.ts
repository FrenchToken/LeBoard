import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import type { TodayActionReceipt } from '../shared/personal';

export const TodayActionUpdateSchema = z.object({ state: z.enum(['open', 'done']), expectedRevision: z.string().regex(/^[a-f0-9]{64}$/) }).strict();
export class TodayActionError extends Error {
  constructor(readonly code: string, readonly status: 404 | 409 | 503 = 409) { super(code); }
}
const receipt = z.object({ id: z.string(), state: z.enum(['open', 'done']), revision: z.string().regex(/^[a-f0-9]{64}$/) });

/** One explicit state transition. The helper locks, compares and replaces the canonical file atomically. */
export function updateTodayAction(root: string, id: string, input: z.infer<typeof TodayActionUpdateSchema>): Promise<TodayActionReceipt> {
  return new Promise((resolve, reject) => {
    const child = spawn('python3', [fileURLToPath(new URL('../scripts/today-action.py', import.meta.url)), root], { stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '', err = '';
    const timer = setTimeout(() => { child.kill('SIGTERM'); reject(new TodayActionError('TODAY_ACTION_BUSY')); }, 8_000);
    child.stdout.on('data', b => { out += b; if (out.length > 16_000) child.kill(); });
    child.stderr.on('data', b => { err += b; if (err.length > 16_000) child.kill(); });
    child.on('error', () => { clearTimeout(timer); reject(new TodayActionError('TODAY_ACTION_UNAVAILABLE', 503)); });
    child.on('exit', code => {
      clearTimeout(timer);
      if (code !== 0) {
        const reason = err.trim();
        const code = ['TODAY_ACTION_CONFLICT', 'TODAY_ACTION_BUSY', 'TODAY_ACTION_NOT_FOUND'].includes(reason) ? reason : 'TODAY_ACTION_UNAVAILABLE';
        reject(new TodayActionError(code, code === 'TODAY_ACTION_NOT_FOUND' ? 404 : code === 'TODAY_ACTION_UNAVAILABLE' ? 503 : 409));
      } else {
        try { resolve(receipt.parse(JSON.parse(out))); }
        catch { reject(new TodayActionError('TODAY_ACTION_UNAVAILABLE', 503)); }
      }
    });
    child.stdin.on('error', () => undefined);
    child.stdin.end(JSON.stringify({ id, ...input }));
  });
}
