import { DatabaseSync } from 'node:sqlite';
import { readdir, readFile, open } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { AgentSession } from '../shared/contracts';

const exec = promisify(execFile);
export const NATIVE_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const CHILD_ID = /^[a-z0-9][a-z0-9_-]{0,79}$/i;
export const childSessionId = (parent: string, child: string) => `claude:${parent}:agent:${child}`;
export interface NativeMetadata {
  name: string | null; title: string | null; at: string | null;
  spawnedBy: AgentSession['spawnedBy'];
  internal?: boolean;
  path?: string | null;
}
const iso = (v: unknown): string | null => {
  const ms = typeof v === 'number' ? v : typeof v === 'string' ? Date.parse(v) : NaN;
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
};
export function claudeMetadata(rows: any[]): NativeMetadata {
  let name: string | null = null, title: string | null = null, at: string | null = null;
  for (const row of rows) {
    if (row.type === 'custom-title' && typeof row.customTitle === 'string') name = row.customTitle.trim() || null;
    if (row.type === 'ai-title' && typeof row.aiTitle === 'string') title = row.aiTitle.trim() || null;
    // File mtime includes housekeeping. Only source interaction events establish recency.
    if (['user', 'assistant'].includes(row.type) && !row.isMeta && !row.isSidechain) {
      const candidate = iso(row.timestamp);
      if (candidate && (!at || candidate > at)) at = candidate;
    }
  }
  return { name, title, at, spawnedBy: null };
}
/** Native indexes can lag an active turn. Only visible message events establish interaction time. */
export function codexInteractionAt(rows:any[],fallback:string|null=null):string|null {
  let at=fallback;
  for(const row of rows){
    const p=row.payload??{};
    const visible=row.type==='event_msg'&&['user_message','agent_message'].includes(p.type)
      ||row.type==='response_item'&&p.type==='message'&&['user','assistant'].includes(p.role)&&p.channel!=='analysis';
    if(visible){const candidate=iso(row.timestamp);if(candidate&&(!at||candidate>at))at=candidate;}
  }
  return at;
}
export async function codexMetadata(home: string): Promise<Map<string, NativeMetadata>> {
  const result = new Map<string, NativeMetadata>();
  const files = (await readdir(join(home, '.codex')).catch(() => [])).filter(n => /^state_\d+\.sqlite$/.test(n))
    .sort((a, b) => Number(b.match(/\d+/)![0]) - Number(a.match(/\d+/)![0]));
  if (!files[0]) return result;
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(join(home, '.codex', files[0]), { readOnly: true });
    const columns = new Set((db.prepare('PRAGMA table_info(threads)').all() as any[]).map(r => r.name));
    const fields = ['id', 'name', 'title', 'source', 'rollout_path', 'recency_at_ms', 'updated_at_ms', 'updated_at'].filter(k => columns.has(k));
    const order = columns.has('recency_at_ms') ? 'recency_at_ms' : 'updated_at';
    const rows = db.prepare(`SELECT ${fields.join(',')} FROM threads ORDER BY ${order} DESC LIMIT 2000`).all() as any[];
    const parents = new Map<string, Set<string>>();
    try { for (const r of db.prepare('SELECT parent_thread_id,child_thread_id FROM thread_spawn_edges').all() as any[]) {
      const candidates=parents.get(r.child_thread_id)??new Set<string>();candidates.add(r.parent_thread_id);parents.set(r.child_thread_id,candidates);
    } } catch { /* Older runtime. */ }
    for (const row of rows) {
      if (!NATIVE_UUID.test(row.id)) continue;
      let source: any; try { source = JSON.parse(row.source); } catch { /* String source. */ }
      const candidates=new Set(parents.get(row.id));
      if(source?.subagent?.thread_spawn?.parent_thread_id)candidates.add(source.subagent.thread_spawn.parent_thread_id);
      const parent=candidates.size===1?[...candidates][0]:null;
      result.set(row.id, {
        internal: source?.subagent?.other==='guardian',
        path: typeof row.rollout_path==='string'?row.rollout_path:null,
        name: typeof row.name === 'string' && row.name.trim() ? row.name : null,
        title: typeof row.title === 'string' && row.title.trim() ? row.title.trim().split('\n')[0].slice(0,180) : null,
        at: iso(row.recency_at_ms ?? row.updated_at_ms ?? (typeof row.updated_at === 'number' ? row.updated_at * 1000 : null)),
        spawnedBy: parent && parent!==row.id && NATIVE_UUID.test(parent) ? { parentSessionId: `codex:${parent}`, parentNativeId: parent, childRef: row.id, address: 'conversation', source: parents.has(row.id)?'Codex thread_spawn_edges':'Codex threads.source.subagent.thread_spawn',relation:'spawn' } : null,
      });
    }
  } catch { /* Native metadata is optional. Never guess a name or lineage. */ }
  finally { db?.close(); }
  return result;
}

export async function boundedRows(path: string, tail = true, limit = 1024 * 1024): Promise<any[]> {
  const f = await open(path, 'r');
  try {
    const { size } = await f.stat(), start = tail ? Math.max(0, size - limit) : 0;
    const buf = Buffer.alloc(Math.min(size, limit));
    const { bytesRead } = await f.read(buf, 0, buf.length, start);
    let text = buf.subarray(0, bytesRead).toString('utf8');
    if (start) text = text.slice(text.indexOf('\n') + 1);
    return text.split('\n').flatMap(l => { try { return [JSON.parse(l)]; } catch { return []; } });
  } finally { await f.close(); }
}
const MODEL_ID=/^[a-zA-Z0-9][a-zA-Z0-9._-]{1,99}$/;
export async function childMetadata(path: string): Promise<{ title: string | null; toolUseId: string | null; depth: number | null; model: string | null }> {
  try {
    const data = JSON.parse(await readFile(path.replace(/\.jsonl$/, '.meta.json'), 'utf8'));
    return { title: typeof data.description === 'string' ? data.description.slice(0, 180) : null,
      toolUseId:typeof data.toolUseId==='string'?data.toolUseId:null,depth:Number.isSafeInteger(data.spawnDepth)?data.spawnDepth:null,
      model:typeof data.model==='string'&&MODEL_ID.test(data.model)?data.model:null };
  } catch { return { title: null, toolUseId:null, depth:null, model:null }; }
}
/** The model a child transcript last answered with. Provider metadata only, never prose. */
export function lastClaudeModel(rows: any[]): string | null {
  for (let i = rows.length - 1; i >= 0; i--) { const m = rows[i]?.type === 'assistant' ? rows[i].message?.model : null; if (typeof m === 'string' && MODEL_ID.test(m) && m !== '<synthetic>') return m; }
  return null;
}

/** Inspect only Git administrative paths; no file contents or remote calls. */
export class ProjectCatalog {
  private cache = new Map<string, { at: number; value: NonNullable<AgentSession['project']> }>();
  private pending = new Map<string,Promise<NonNullable<AgentSession['project']>>>();
  async get(cwd: string | null): Promise<AgentSession['project']> {
    if (!cwd) return null;
    const cached = this.cache.get(cwd);
    if (cached && Date.now() - cached.at < 300_000) return cached.value;
    const pending=this.pending.get(cwd);if(pending)return pending;
    const work=this.read(cwd).finally(()=>this.pending.delete(cwd));
    this.pending.set(cwd,work);return work;
  }
  private async read(cwd:string):Promise<NonNullable<AgentSession['project']>> {
    let root = cwd, source: NonNullable<AgentSession['project']>['source'] = 'cwd';
    try {
      const { stdout } = await exec('git', ['-C', cwd, 'rev-parse', '--path-format=absolute', '--git-common-dir'], { timeout: 1500, maxBuffer: 4096, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } });
      const common = stdout.trim();
      if (common.startsWith('/')) { root = basename(common) === '.git' ? resolve(common, '..') : common; source = 'git-common-dir'; }
    } catch { /* Directory grouping still works outside Git. */ }
    const value = { id: createHash('sha256').update(root).digest('hex').slice(0, 20), name: basename(root), root, source };
    this.cache.set(cwd, { at: Date.now(), value });
    return value;
  }
}
