import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const exec = promisify(execFile);

export function safeError(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  return raw.replace(/(?:gh[pousr]_[A-Za-z0-9_]+|github_pat_[A-Za-z0-9_]+|sk-[A-Za-z0-9_-]+)/g, '[secret masqué]').slice(0, 350);
}

export async function runJson(command: string, args: string[], options: { timeout?: number; env?: NodeJS.ProcessEnv } = {}): Promise<any> {
  const { stdout } = await exec(command, args, {
    timeout: options.timeout ?? 25_000,
    maxBuffer: 16 * 1024 * 1024,
    env: options.env ?? process.env,
    windowsHide: true,
  });
  let result: any;
  try { result = JSON.parse(stdout); } catch { throw new Error('La source a renvoyé une réponse JSON invalide.'); }
  if (result && typeof result === 'object' && result.ok === false) {
    throw new Error(typeof result.error?.message === 'string' ? result.error.message : result.error?.code ?? 'Le pont a refusé cette opération.');
  }
  return result;
}
