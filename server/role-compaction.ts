import { spawn } from 'node:child_process';
import { access, lstat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { claudeTaskCommand, claudeTaskEnv, roleBuiltinTools, safeNativeErrorLine, type ClaudeTaskInput } from './personal-agent-native';
import { PersonalAgentError, type PersonalAgentDriver } from './personal-agent-runtime';
import { nativeSessionUsage, personalUsage } from './personal-native-usage';
import { planUsage } from './plan-usage';
import type { PersonalNativeDiagnostic } from '../shared/personal-agents';

 
export const COMPACT_AFTER_IDLE_MS = 50 * 60_000;
/** Below this a cold wake is cheap. The files every role loads already take about 90k tokens. */
export const COMPACT_MIN_TOKENS = 200_000;
export const COMPACT_COMMAND = '/compact Keep what the next turn needs: Owner\'s decisions in his own words, open actions with their dates, cards you asked and their ids, jobs you started and where their results land, what you tried and what failed. Do not copy your role file: it is loaded again.';

export interface ThreadState { mtimeMs: number; idleMs: number; contextTokens: number | null }

/** When this thread last changed, and how large it is. A thread that changed recently is not read at all. */
export async function readThreadState(directory: string, nativeId: string, now: number): Promise<ThreadState | null> {
  if (!/^[a-f0-9-]{36}$/i.test(nativeId)) return null;
  const file = join(process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude'), 'projects', directory.replace(/[^a-zA-Z0-9]/g, '-'), `${nativeId}.jsonl`);
  const info = await lstat(file).catch(() => null);
  if (!info?.isFile()) return null;
  const idleMs = now - info.mtimeMs;
  if (idleMs < COMPACT_AFTER_IDLE_MS) return { mtimeMs: info.mtimeMs, idleMs, contextTokens: null };
  return { mtimeMs: info.mtimeMs, idleMs, contextTokens: (await nativeSessionUsage(directory, nativeId)).contextTokens };
}
export const needsCompaction = (thread: ThreadState | null) => thread !== null && thread.idleMs >= COMPACT_AFTER_IDLE_MS && (thread.contextTokens ?? 0) >= COMPACT_MIN_TOKENS;

/** The flags of a wake of this role, so the cache stays valid. A wake keeps slash commands and skills on (#357), and `/compact` needs them. */
export function compactCommand(input: ClaudeTaskInput): string[] {
  const [print, ...rest] = claudeTaskCommand({ ...input, limitPolicy: 'native', resume: true, roleSkills: true });
  return [print, '--input-format', 'stream-json', ...rest];
}

export const runRoleCompaction: PersonalAgentDriver = async input => {
  const settingsPath = join(input.directory, 'settings.json');
  try { await access(join(input.directory, 'CLAUDE.md')); await access(settingsPath); } catch { throw new PersonalAgentError('PERSONAL_ROLE_CONFIG_UNAVAILABLE'); }
  if (input.signal.aborted) throw input.signal.reason;
  const task: ClaudeTaskInput = { ...input, prompt: '', settingsPath, noTools: false, builtinTools: await roleBuiltinTools(settingsPath) };
  const baseline = await nativeSessionUsage(input.directory, input.nativeId);
  return new Promise((resolve, reject) => {
    const child = spawn('claude', compactCommand(task), { cwd: input.directory, env: claudeTaskEnv(input.runId), stdio: ['pipe', 'pipe', 'pipe'] });
    const decoder = new StringDecoder('utf8'), diagnostic: PersonalNativeDiagnostic = { exitCode: null, signal: null, lastErrorLine: null, limitReached: null };
    let buffer = '', stderr = '', boundary: { pre_tokens?: unknown; post_tokens?: unknown } | null = null, result: { total_cost_usd?: unknown; is_error?: unknown; usage?: { input_tokens?: unknown; output_tokens?: unknown } } | null = null;
    let wrongSession = false, force: ReturnType<typeof setTimeout> | undefined;
    const stop = () => { child.kill('SIGTERM'); force = setTimeout(() => child.kill('SIGKILL'), 1500).unref(); };
    const line = (value: string) => {
      if (!value.trim()) return;
      let event: any; try { event = JSON.parse(value); } catch { return; }
      planUsage.observe(event);
      if (event.type === 'system' && event.subtype === 'init') {
        if (event.session_id !== input.nativeId) { wrongSession = true; stop(); return; }
        input.onSession?.(input.nativeId);
      }
      if (event.type === 'system' && event.subtype === 'compact_boundary') boundary = event.compact_metadata ?? {};
      if (event.type === 'result') { result = event; child.stdin.end(); }
    };
    child.stdout.on('data', (chunk: Buffer) => { buffer += decoder.write(chunk); const lines = buffer.split('\n'); buffer = lines.pop() ?? ''; lines.forEach(line); });
    child.stderr.on('data', (chunk: Buffer) => { stderr = (stderr + chunk.toString()).slice(-8000); });
    child.stdin.on('error', () => undefined);
    const abort = () => stop();
    const fail = (code: string) => { input.signal.removeEventListener('abort', abort); if (force) clearTimeout(force); reject(new PersonalAgentError(code, 409, diagnostic)); };
    child.once('error', error => { diagnostic.lastErrorLine = safeNativeErrorLine((error as NodeJS.ErrnoException).code ?? 'Native provider unavailable'); fail('PERSONAL_PROVIDER_UNAVAILABLE'); });
    child.once('close', (code, signal) => {
      diagnostic.exitCode = code; diagnostic.signal = signal; diagnostic.lastErrorLine = safeNativeErrorLine(stderr.trim().split('\n').at(-1) ?? '');
      buffer += decoder.end(); line(buffer);
      if (input.signal.aborted) { input.signal.removeEventListener('abort', abort); if (force) clearTimeout(force); reject(input.signal.reason); return; }
      if (wrongSession) { fail('PERSONAL_NATIVE_ID_CHANGED'); return; }
      const compacted = boundary as { pre_tokens?: unknown; post_tokens?: unknown } | null, ended = result as typeof result;
      // No boundary: the thread did not change, whatever the process says.
      if (!compacted || !ended || ended.is_error) { fail('PERSONAL_COMPACT_FAILED'); return; }
      input.signal.removeEventListener('abort', abort); if (force) clearTimeout(force);
      const post = typeof compacted.post_tokens === 'number' ? compacted.post_tokens : null;
      const measured = personalUsage(ended.total_cost_usd, baseline.cost, post, ended.usage?.input_tokens, ended.usage?.output_tokens, true);
      input.onUsage?.(measured.usage); if (measured.cost !== null) input.onCost?.(measured.cost);
      resolve({ nativeId: input.nativeId, text: `Compacted from ${String(compacted.pre_tokens ?? '?')} to ${String(post ?? '?')} tokens.`, cost: measured.cost, usage: measured.usage, diagnostic });
    });
    input.signal.addEventListener('abort', abort, { once: true });
    if (child.pid) input.onProcess?.(child.pid);
    child.stdin.write(JSON.stringify({ type: 'user', message: { role: 'user', content: COMPACT_COMMAND }, parent_tool_use_id: null }) + '\n');
    if (input.signal.aborted) abort();
  });
};
