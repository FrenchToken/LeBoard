import { constants } from 'node:fs';
import { lstat, open, readdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { join, resolve, sep } from 'node:path';
import { NEWS_TOPICS, type NewsTopic, type NewsTraceSignals } from '../shared/news';

type Provider = 'codex' | 'claude';
type RecordValue = Record<string, any>;
const FILE_LIMIT = 300;
const TOTAL_BYTES = 32 * 1024 * 1024;
const FILE_BYTES = 768 * 1024;
const HEADER_BYTES = 64 * 1024;
const GENERATED = /^\s*(?:\[MASTER_BOARD_NEWSROOM\]|<master_board_newsroom\b|MASTER_BOARD_NEWSROOM\s*:)/i;
const GENERATED_CWD = /(?:^|[/\\])\.local[/\\]opus(?:-[^/\\]+)?(?:[/\\]|$)/i;
const AUTOMATED = /(?:^|[^a-z])(?:exec|subagent|sub-agent|automation|automated|background|cron|scheduled)(?:[^a-z]|$)/i;

const TOPIC_PATTERNS: Record<NewsTopic, RegExp> = {
  agents: /\b(?:agents?|agentic|multiagent|multi[- ]agent|harness|orchestrat\w*|tool[- ](?:use|calling)|mcp|codex|claude code)\b/,
  coding: /\b(?:cod(?:e|es|ing|er)|programming|programmation|develop\w*|debug\w*|refactor\w*|typescript|javascript|python|rust|golang|git(?:hub)?|pull requests?|unit tests?|tests? unitaires?)\b/,
  evaluation: /\b(?:evals?|evaluat\w*|benchmark\w*|graders?|hallucinat\w*|reliabilit\w*|fiabilit\w*)\b/,
  inference: /\b(?:inference|serving|latenc\w*|throughput|debit|tokens? per second|tokens?\s*\/\s*s|kv[- ]cache|pagedattention|vllm|sglang|quantiz\w*|quantif\w*|speculative decoding|decodage speculatif)\b/,
  training: /\b(?:train(?:ing)?|entrain\w*|fine[- ]tun\w*|finetun\w*|post[- ]train\w*|pre[- ]train\w*|rlhf|rlaif|grpo|dpo|sft|lora|reinforcement learning|apprentissage par renforcement|gradient\w*|backprop\w*)\b/,
  research: /\b(?:research|recherch\w*|papers?|arxiv|transformers?|attention|reasoning|raisonnement|llms?|language models?|modeles? de langage|neural|neurona\w*|machine learning|deep learning)\b/,
  chips: /\b(?:chips?|puces?|gpus?|tpus?|cuda|rocm|nvidia|amd|blackwell|semiconduct\w*|semiconducteurs?|semianalysis|dgx|hbm|accelerat\w*|data[- ]cent(?:er|re)s?|datacent(?:er|re)s?|compute|calcul distribue|infrastructure|infra)\b/,
  economics: /\b(?:econom\w*|economi\w*|pricing|prices?|tarifs?|costs?|couts?|capex|opex|funding|financement|invest\w*|revenue|revenus?|profit\w*|a16z|monetiz\w*|monetis\w*|business models?|business model|unit economics)\b/,
  security: /\b(?:secur\w*|safety|privacy|confidentialit\w*|vulnerabilit\w*|sandbox\w*|jailbreak\w*|prompt injection|injection de prompt|red[- ]team\w*|encrypt\w*|chiffr\w*|permissions?|threat\w*|menaces?)\b/,
};

const SENSITIVE = /\b(?:passwords?|passphrases?|passwd|mot(?:s)? de passe|credentials?|identifiants?|api[- _]?keys?|cle(?:s)? (?:api|privee)|private keys?|access[- _]?tokens?|refresh[- _]?tokens?|bearer|secret[- _]?(?:key|token)|medical\w*|medecin\w*|medicament\w*|medication\w*|health|sante|diagnos\w*|symptom\w*|douleur\w*|pain|maladie\w*|therapy|therapie|prescription\w*|hospital\w*|hopital\w*|family|famil\w*|wife|husband|spouse|children|child|daughter|(?:my|our) son|enfant\w*|epouse|conjoint\w*|mari|parents?|passport\w*|passeport\w*|identity|identite|ssn|social security|numero de securite sociale|birthdate|date of birth|date de naissance|iban|bic|swift code|bank account|compte bancaire|credit card|carte bancaire|carte de credit|account number|numero de compte|salary|salaire|payslip|fiche de paie)\b/i;
const SECRET_VALUE = /(?:-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:sk-[a-zA-Z0-9_-]{16,}|gh[pousr]_[a-zA-Z0-9]{16,}|github_pat_[a-zA-Z0-9_]{16,}|xox[baprs]-[a-zA-Z0-9-]{12,}|AKIA[A-Z0-9]{16})\b|\b\d(?:[ -]?\d){12,18}\b|(?:password|passwd|pwd|token|secret|authorization)\s*[:=]\s*\S+)/;

/** Remove scaffolding before matching topics. No model receives this text. */
function normalizedRequest(raw: string): string | null {
  if (raw.length > 96 * 1024 || GENERATED.test(raw)) return null;
  let text = raw;
  // Native UI attachments/context precede this explicit boundary, when present.
  const boundary = /^\s*##\s+(?:My request|Ma demande)\s*:\s*$/im.exec(text);
  if (boundary) text = text.slice(boundary.index + boundary[0].length);
  else if (/^\s*(?:#\s*(?:AGENTS\.md instructions|Files (?:pasted|mentioned) by the user)|(?:You are|Tu es)\s+(?:Codex|an? (?:AI|coding) assistant))/i.test(text)) return null;
  text = text.replace(/<!--(?:[\s\S]*?-->|[\s\S]*$)/g, ' ');
  // Paired markup is context, including embedded instructions, not user prose.
  for (let i = 0; i < 8; i++) {
    const next = text.replace(/<([a-z][\w:.-]*)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, ' ');
    if (next === text) break;
    text = next;
  }
  text = text.replace(/<([a-z][\w:.-]*)\b[^>]*>[\s\S]*$/gi, ' ').replace(/<[^>]*>/g, ' ');
  // A credential pasted in code still excludes its whole request.
  if (SENSITIVE.test(text.normalize('NFKD').replace(/[\u0300-\u036f]/g, '')) || SECRET_VALUE.test(text)) return null;
  text = text.replace(/(^|\n)[ \t]*(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:\n[ \t]*\2[^\n]*(?=\n|$)|$)/g, '$1 ')
    .replace(/`[^`\n]*`/g, ' ')
    .replace(/\/\*[\s\S]*?(?:\*\/|$)/g, ' ')
    .replace(/^\s*(?:>|\/\/|\$\s|(?:import|export|const|let|var|def|class|function)\s|Traceback\b|at\s+\S+\s*\(|[{}[\]])[^\n]*$/gm, ' ');
  const folded = text.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  text = folded
    .replace(/\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\b(?:https?:\/\/|file:\/\/|www\.)[^\s<>]+/g, ' ')
    .replace(/\b[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9.-]+\.[a-z]{2,}\b/g, ' ')
    .replace(/(?:^|[\s("'])(?:~\/|\/|[a-z]:\\|\.\.?\/)[^\s)"']+/g, ' ')
    .replace(/\b[\w.-]+(?:\/[\w.-]+)+\b/g, ' ')
    .replace(/\b[\w.-]+\.(?:tsx?|jsx?|py|rs|go|jsonl?|ya?ml|md|txt|pem|env|sqlite|db|csv)\b/g, ' ')
    .replace(/[*_#~]+/g, ' ').replace(/\s+/g, ' ').trim();
  return /[a-z]/.test(text) ? text : null;
}

/** Pure topic matching helper; null means excluded, [] means no configured topic. */
export function newsTraceTopics(raw: string): NewsTopic[] | null {
  const text = normalizedRequest(raw);
  return text === null ? null : NEWS_TOPICS.filter(topic => TOPIC_PATTERNS[topic].test(text));
}

function object(value: unknown): RecordValue | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as RecordValue : null;
}
function userRecord(provider: Provider, row: RecordValue): boolean {
  return provider === 'codex'
    ? row.type === 'response_item' && row.payload?.type === 'message' && row.payload?.role === 'user'
    : row.type === 'user';
}
function userText(provider: Provider, row: RecordValue): string | null {
  if (!userRecord(provider, row) || row.isMeta || row.isSidechain) return null;
  const content = provider === 'codex' ? row.payload?.content : row.message?.content;
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return null;
  // Tool results can be user-role records. Their payloads never enter matching.
  const types = provider === 'codex' ? ['input_text', 'text'] : ['text'];
  const texts = content.flatMap(block => object(block) && types.includes(block.type) && typeof block.text === 'string' ? [block.text] : []);
  return texts.length ? texts.join('\n') : null;
}
function automatedSource(value: unknown, depth = 0): boolean {
  if (typeof value === 'string') return AUTOMATED.test(value);
  if (depth > 3 || !object(value)) return false;
  return Object.entries(value as RecordValue).some(([key, child]) => AUTOMATED.test(key) || automatedSource(child, depth + 1));
}
function excludedCwd(value: unknown, roots: string[]): boolean {
  if (typeof value !== 'string') return false;
  const cwd = resolve(value);
  return GENERATED_CWD.test(value) || roots.some(root => cwd === root || cwd.startsWith(root + sep));
}
function* records(chunks: string[]): Generator<RecordValue> {
  for (const chunk of chunks) for (const line of chunk.split('\n')) {
    if (!line.trim()) continue;
    try { const value = object(JSON.parse(line)); if (value) yield value; } catch { /* Partial or invalid JSONL is not evidence. */ }
  }
}

interface Candidate { path: string; provider: Provider; modified: number }
async function candidates(dir: string, provider: Provider, depth: number, from: number, state: { truncated: boolean }): Promise<Candidate[]> {
  try {
    if (!(await lstat(dir)).isDirectory()) return [];
    const result: Candidate[] = [];
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory() && depth > 0) result.push(...await candidates(path, provider, depth - 1, from, state));
      else if (entry.isFile() && entry.name.endsWith('.jsonl')) {
        const info = await lstat(path).catch(() => null);
        if (!info) state.truncated = true;
        else if (info.isFile() && info.mtimeMs >= from) result.push({ path, provider, modified: info.mtimeMs });
      }
    }
    return result;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') state.truncated = true;
    return [];
  }
}

function completeLines(bytes: Buffer, startsMidFile: boolean, endsMidFile: boolean): string {
  let start = 0, end = bytes.length;
  if (startsMidFile) {
    const newline = bytes.indexOf(10);
    if (newline < 0) return '';
    start = newline + 1;
  }
  if (endsMidFile) {
    const newline = bytes.lastIndexOf(10);
    if (newline < start) return '';
    end = newline + 1;
  }
  return bytes.subarray(start, end).toString('utf8');
}

/** All limits include metadata reads. Head bytes establish exclusions; only tail bytes contribute signals. */
async function readSample(path: string, budget: { remaining: number }, state: { truncated: boolean }): Promise<{ metadata: string[]; tail: string } | null> {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW).catch(() => null);
  if (!handle) { state.truncated = true; return null; }
  try {
    const info = await handle.stat();
    if (!info.isFile()) { state.truncated = true; return null; }
    if (!info.size) return { metadata: [], tail: '' };
    const allowance = Math.min(FILE_BYTES, budget.remaining);
    if (allowance < Math.min(info.size, HEADER_BYTES * 2)) { state.truncated = true; return null; }
    const bounded = info.size > allowance;
    state.truncated ||= bounded;
    const headLength = bounded ? Math.min(HEADER_BYTES, allowance) : 0;
    const tailLength = Math.min(info.size, allowance - headLength);
    const read = async (position: number, length: number) => {
      const buffer = Buffer.alloc(length);
      const { bytesRead } = await handle.read(buffer, 0, length, position);
      budget.remaining -= bytesRead;
      if (bytesRead !== length) state.truncated = true;
      return buffer.subarray(0, bytesRead);
    };
    const header = headLength ? completeLines(await read(0, headLength), false, true) : '';
    const tailStart = info.size - tailLength;
    const tail = completeLines(await read(tailStart, tailLength), tailStart > 0, false);
    return { metadata: header ? [header, tail] : [tail], tail };
  } catch { state.truncated = true; return null; }
  finally { await handle.close(); }
}

/**
 * Derive topic counts locally. The returned object contains no prompts, native IDs,
 * paths, hashes, assistant output, or tool data. `excluded` counts in-period user
 * records rejected by provenance/privacy checks or normalized-request deduplication.
 */
export async function collectNewsTraceSignals(home: string, from: string, to: string, enabled: boolean, excludedRoots: string[] = []): Promise<NewsTraceSignals> {
  const result: NewsTraceSignals = { from, to, sessions: 0, requests: 0, topics: NEWS_TOPICS.map(topic => ({ topic, count: 0 })), excluded: 0, truncated: false, enabled };
  // Disabling collection must not stat, enumerate, or read native directories.
  if (!enabled) return result;
  const start = Date.parse(from), end = Date.parse(to);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return result;
  const roots = excludedRoots.map(root => resolve(root));
  const found = [...await candidates(join(home, '.codex', 'sessions'), 'codex', 3, start, result), ...await candidates(join(home, '.claude', 'projects'), 'claude', 1, start, result)]
    .sort((a, b) => b.modified - a.modified || a.path.localeCompare(b.path));
  result.truncated ||= found.length > FILE_LIMIT;
  const budget = { remaining: TOTAL_BYTES }, seen = new Set<string>(), sessions = new Set<string>();
  for (const file of found.slice(0, FILE_LIMIT)) {
    if (budget.remaining <= 0) { result.truncated = true; break; }
    const sample = await readSample(file.path, budget, result);
    if (!sample) continue;
    let excluded = false, sessionId = file.path;
    for (const row of records(sample.metadata)) {
      const meta = file.provider === 'codex' && row.type === 'session_meta' ? object(row.payload) : row;
      if (meta) {
        excluded ||= excludedCwd(meta.cwd, roots) || row.isSidechain === true;
        excluded ||= ['source', 'originator', 'sessionSource', 'sessionType', 'kind'].some(key => automatedSource(meta[key]));
        excluded ||= meta.isAutomation === true || typeof meta.automationId === 'string' || typeof meta.automation_id === 'string';
        const id = file.provider === 'codex' && row.type === 'session_meta' ? meta.id : meta.sessionId;
        if (typeof id === 'string') sessionId = id;
      }
      if (!excluded && userRecord(file.provider, row)) {
        const text = userText(file.provider, row);
        if (text !== null && GENERATED.test(text)) excluded = true;
      }
    }
    for (const row of records([sample.tail])) {
      if (!userRecord(file.provider, row)) continue;
      const at = typeof row.timestamp === 'string' ? Date.parse(row.timestamp) : NaN;
      if (!(at >= start && at < end)) continue;
      if (excluded) { result.excluded++; continue; }
      const raw = userText(file.provider, row), normalized = raw === null ? null : normalizedRequest(raw);
      if (normalized === null) { result.excluded++; continue; }
      const fingerprint = createHash('sha256').update(normalized).digest('hex');
      if (seen.has(fingerprint)) { result.excluded++; continue; }
      seen.add(fingerprint);
      sessions.add(file.provider + ':' + sessionId);
      result.requests++;
      for (const value of result.topics) if (TOPIC_PATTERNS[value.topic].test(normalized)) value.count++;
    }
  }
  result.sessions = sessions.size;
  return result;
}
