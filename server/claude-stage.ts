import { spawn } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
import type { ModelEffort } from '../shared/model-settings';
import { claudeLimitResponse, claudePlanLimitReached, subscriptionStageEnv } from './routine-stage-runner';
import { newsModelCheck } from './news-native';

/*
 * One isolated, non-interactive Claude call for scheduled work (Reader, mail triage). It follows the pattern of the
 * evening course and the wake filter: restricted mode, safe mode, no MCP servers, no settings files, no hooks, no memory,
 * no tools unless the caller names them, and dontAsk permissions. No session file is kept unless the caller asks for one.
 */
const ISOLATED_SETTINGS = JSON.stringify({ disableAllHooks: true, autoMemoryEnabled: false, permissions: { defaultMode: 'dontAsk' } });

export interface ClaudeStageArgs { model: string; effort: ModelEffort | null; tools?: string[]; jsonSchema?: string; sessionId?: string }
export function claudeStageArgs(input: ClaudeStageArgs): string[] {
  const tools = input.tools ?? [];
  return ['-p', '--model', input.model, ...(input.effort ? ['--effort', input.effort] : []),
    ...(input.sessionId ? ['--session-id', input.sessionId] : ['--no-session-persistence']),
    '--restricted', '--safe-mode', '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}', '--setting-sources', '',
    '--tools', tools.join(','), ...(tools.length ? ['--allowedTools', tools.join(',')] : []),
    '--settings', ISOLATED_SETTINGS, '--permission-mode', 'dontAsk',
    ...(input.jsonSchema ? ['--json-schema', input.jsonSchema] : []), '--output-format', 'stream-json', '--verbose'];
}

/** The subscription login only: no API key or token of the Board's environment reaches the CLI. */
export function claudeStageEnv(base: NodeJS.ProcessEnv = subscriptionStageEnv()): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...base, CLAUDE_CODE_DISABLE_CLAUDE_MDS: '1', CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' };
  for (const key of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_SIMPLE']) delete env[key];
  return env;
}

export type ClaudeStageFailure = 'CLAUDE_UNAVAILABLE' | 'CLAUDE_TIMEOUT' | 'CLAUDE_STOPPED' | 'CLAUDE_TOOL_ATTEMPT' | 'CLAUDE_OUTPUT_LIMIT' | 'CLAUDE_PLAN_LIMIT_REACHED' | 'CLAUDE_FAILED' | 'CLAUDE_MODEL_MISMATCH';
export class ClaudeStageError extends Error { constructor(readonly code: ClaudeStageFailure) { super(code); } }

export interface ClaudeStageRun {
  args: string[]; prompt: string; cwd: string; model: string; timeoutMs: number;
  env?: NodeJS.ProcessEnv; command?: string; signal?: AbortSignal; maxBytes?: number;
  /** Tool names the model may call. Any other tool use stops the run. StructuredOutput is the CLI's own answer tool. */
  allowedTools?: string[];
  /** Return the result text as it is, for a plain-text answer. */
  text?: boolean;
  onProcess?: (pid: number) => void; onEvent?: (event: any) => void;
}
export interface ClaudeStageResult { envelope: any; value: unknown; sessionId: string | null }

/** Parses the answer of a finished envelope: the structured output when present, else the JSON text of the result. */
export function claudeAnswer(envelope: any): unknown {
  if (envelope.structured_output !== undefined && envelope.structured_output !== null) return envelope.structured_output;
  if (typeof envelope.result !== 'string') throw new SyntaxError('CLAUDE_RESULT_MISSING');
  return JSON.parse(envelope.result.trim().replace(/^```(?:json)?\s*/, '').replace(/\s*```$/, ''));
}

/** Classifies the last `result` line. A limit is recorded as CLAUDE_PLAN_LIMIT_REACHED: there is no other provider to fall back to. */
export function claudeEnvelope(lines: any[], model: string, stderr = ''): any {
  const envelope = lines.filter(line => line?.type === 'result').at(-1);
  if (!envelope) throw new ClaudeStageError(claudePlanLimitReached([lines, stderr]) ? 'CLAUDE_PLAN_LIMIT_REACHED' : 'CLAUDE_FAILED');
  if (claudeLimitResponse(envelope)) throw new ClaudeStageError('CLAUDE_PLAN_LIMIT_REACHED');
  if (envelope.is_error) throw new ClaudeStageError('CLAUDE_FAILED');
  if (!newsModelCheck(envelope.modelUsage ?? {}, model).ok) throw new ClaudeStageError('CLAUDE_MODEL_MISMATCH');
  return envelope;
}

export function runClaudeStage(run: ClaudeStageRun): Promise<ClaudeStageResult> {
  const allowed = new Set([...(run.allowedTools ?? []), 'StructuredOutput']);
  return new Promise((resolve, reject) => {
    const child = spawn(run.command ?? 'claude', run.args, { cwd: run.cwd, env: run.env ?? claudeStageEnv(), stdio: ['pipe', 'pipe', 'pipe'] });
    const decoder = new StringDecoder('utf8'), lines: any[] = [];
    let buffer = '', stderr = '', bytes = 0, failure: ClaudeStageFailure | null = null, done = false, force: ReturnType<typeof setTimeout> | undefined;
    const stop = (code: ClaudeStageFailure) => { failure ??= code; child.kill('SIGTERM'); force ??= setTimeout(() => child.kill('SIGKILL'), 1500).unref(); };
    const abort = () => stop('CLAUDE_STOPPED');
    const timer = setTimeout(() => stop('CLAUDE_TIMEOUT'), run.timeoutMs);
    timer.unref?.();
    const line = (raw: string) => {
      let event: any; try { event = JSON.parse(raw); } catch { return; }
      lines.push(event); run.onEvent?.(event);
      if (event.type === 'assistant') for (const block of event.message?.content ?? []) if (block?.type === 'tool_use' && !allowed.has(block.name)) stop('CLAUDE_TOOL_ATTEMPT');
    };
    const finish = (code: number | null) => {
      if (done) return; done = true; clearTimeout(timer); if (force) clearTimeout(force); run.signal?.removeEventListener('abort', abort);
      buffer += decoder.end(); if (buffer.trim()) line(buffer);
      if (failure) { reject(new ClaudeStageError(failure)); return; }
      try {
        if (code !== 0 && !lines.some(l => l?.type === 'result')) throw new ClaudeStageError(claudePlanLimitReached([lines, stderr]) ? 'CLAUDE_PLAN_LIMIT_REACHED' : 'CLAUDE_FAILED');
        const envelope = claudeEnvelope(lines, run.model, stderr);
        if (code !== 0) throw new ClaudeStageError('CLAUDE_FAILED');
        resolve({ envelope, value: run.text ? String(envelope.result ?? '') : claudeAnswer(envelope), sessionId: typeof envelope.session_id === 'string' ? envelope.session_id : null });
      } catch (error) { reject(error); }
    };
    child.stdout.on('data', (chunk: Buffer) => {
      bytes += chunk.length; if (bytes > (run.maxBytes ?? 4_000_000)) { stop('CLAUDE_OUTPUT_LIMIT'); return; }
      buffer += decoder.write(chunk); const parts = buffer.split('\n'); buffer = parts.pop() ?? ''; parts.forEach(line);
    });
    // Kept in memory to classify a limit only: stderr can quote the prompt, so it is never stored or shown.
    child.stderr.on('data', (chunk: Buffer) => { stderr = (stderr + chunk.toString()).slice(-16000); });
    child.stdin.on('error', () => {});
    child.once('error', () => { failure ??= 'CLAUDE_UNAVAILABLE'; finish(null); });
    child.once('close', finish);
    run.signal?.addEventListener('abort', abort, { once: true });
    if (child.pid) run.onProcess?.(child.pid);
    child.stdin.end(run.prompt);
    if (run.signal?.aborted) abort();
  });
}
