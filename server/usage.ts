import { boardTimezone } from '../shared/board-settings';
import { open, stat } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import type { TokenCounts, Provider, UsageSnapshot, UsageLimit, UsageDay, UsageAgent, AgentSession, WorkspaceSnapshot } from '../shared/contracts';
import { withoutDomainBump, type BoardStore } from './store';
import type { NativeSessions } from './native-sessions';
import { AccountLimits } from './account-limits';
import { ClaudeAccountLimits } from './claude-limits';
import { DiagnosticsSource } from './diagnostics';

const keys = ['inputUncached', 'cacheRead', 'cacheWrite', 'output', 'reasoningIncludedInOutput', 'inputTotal'] as const;
export const emptyTokens = (): TokenCounts => ({ inputUncached: null, cacheRead: null, cacheWrite: null, output: null, reasoningIncludedInOutput: null, inputTotal: null });
const num = (n: unknown): number | null => typeof n === 'number' && Number.isFinite(n) && n >= 0 ? n : null;
export function normalizeTokens(provider: Provider, u: any): TokenCounts {
  // Claude's top-level fields exclude compaction. Iterations replace, not supplement, them.
  if (provider === 'claude' && Array.isArray(u?.iterations) && u.iterations.length) return u.iterations.map((iteration: any) => normalizeTokens(provider, { ...iteration, iterations: undefined })).reduce(addTokens, emptyTokens());
  const input = num(u?.input_tokens), cached = num(provider === 'codex' ? u?.cached_input_tokens : u?.cache_read_input_tokens);
  const write = num(provider === 'codex' ? u?.cache_write_input_tokens : u?.cache_creation_input_tokens);
  return { inputTotal: provider === 'codex' ? input : input !== null && cached !== null && write !== null ? input+cached+write : null,
    inputUncached: provider === 'codex' ? input !== null && cached !== null && write !== null && cached + write <= input ? input - cached - write : null : input, cacheRead: cached, cacheWrite: write, output: num(u?.output_tokens), reasoningIncludedInOutput: num(provider === 'codex' ? u?.reasoning_output_tokens : u?.output_tokens_details?.thinking_tokens) };
}
export function addTokens(a: TokenCounts, b: TokenCounts): TokenCounts {
  return { ...Object.fromEntries(keys.map(k => [k, a[k] == null && b[k] == null ? null : (a[k] ?? 0) + (b[k] ?? 0)])), missing: [...new Set([...(a.missing ?? []),...(b.missing ?? []),...keys.filter(k=>b[k]==null)])] } as unknown as TokenCounts;
}
export function parisDay(at: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: boardTimezone(), year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(at));
}
export interface UsageParseState { model: string | null; totals: Record<string, number> | null; at: string | null; turn: string | null; lastMessageId?: string; lastSeconds?: number | null }
export interface UsageEvent { key: string; at: string; model: string | null; tokens: TokenCounts; discontinuity: number; seconds: number | null }
export function parseUsageLine(provider: Provider, row: any, state: UsageParseState): { event?: UsageEvent; events?: UsageEvent[]; limits: UsageLimit[] } {
  const at = typeof row.timestamp === 'string' && Number.isFinite(Date.parse(row.timestamp)) ? row.timestamp : null;
  const result: { event?: UsageEvent; events?: UsageEvent[]; limits: UsageLimit[] } = { limits: [] };
  if (provider === 'codex') {
    if (row.type === 'turn_context') { state.model = typeof row.payload?.model === 'string' ? row.payload.model : null; state.turn = row.payload?.turn_id ?? null; }
    if (row.type === 'event_msg' && row.payload?.type === 'model_reroute' && typeof row.payload.to_model === 'string') state.model = row.payload.to_model;
    const p = row.type === 'event_msg' && row.payload?.type === 'token_count' ? row.payload : null;
    if (!p || !at) return result;
    for (const window of ['primary', 'secondary']) {
      const w = p.rate_limits?.[window];
      if (w && num(w.used_percent) !== null) result.limits.push({ provider, window: `${p.rate_limits.limit_id ?? 'codex'} · ${w.window_minutes ?? '?'} min`, usedPercent: num(w.used_percent), resetsAt: typeof w.resets_at === 'number' ? new Date(w.resets_at * 1000).toISOString() : null, observedAt: at, availability: 'observed', reason: 'Observation de compte via un journal natif ; sa fraîcheur dépend de ce journal.' });
    }
    const total = p.info?.total_token_usage;
    if (!total || num(total.output_tokens) === null) return result;
    const comparable = ['input_tokens', 'cached_input_tokens', 'cache_write_input_tokens', 'output_tokens', 'reasoning_output_tokens'];
    if (state.totals && comparable.every(k => total[k] === state.totals![k])) return result;
    const reset = state.totals && comparable.some(k => num(total[k]) !== null && num(state.totals![k]) !== null && total[k] < state.totals![k]);
    // The first cumulative event can include inherited/resumed context. Count only its last reported call.
    const usage = !state.totals || reset ? p.info?.last_token_usage : Object.fromEntries(comparable.map(k => [k, num(total[k]) !== null && num(state.totals![k]) !== null ? total[k] - state.totals![k] : undefined]));
    const seconds = state.at && !reset && state.model ? (Date.parse(at) - Date.parse(state.at)) / 1000 : null;
    result.event = usage ? { key: createHash('sha256').update(JSON.stringify([at, total, state.turn])).digest('hex'), at, model: state.model, tokens: normalizeTokens(provider, usage), discontinuity: reset ? 1 : 0, seconds: seconds !== null && seconds > 0 && seconds <= 900 ? seconds : null } : undefined;
    state.totals = total; state.at = at;
  } else if (provider === 'claude' && row.type === 'assistant' && at && row.message?.usage && typeof row.message?.id === 'string') {
    const m = row.message;
    if (row.isApiErrorMessage || typeof m.model === 'string' && m.model.startsWith('<')) return result;
    if (state.lastMessageId !== m.id) {
      const elapsed = state.at ? (Date.parse(at) - Date.parse(state.at)) / 1000 : null;
      state.lastSeconds = elapsed !== null && elapsed > 0 && elapsed <= 900 ? elapsed : null;
    }
    // Multiple streamed content blocks share a message id. Storage keeps maximum reported counts once.
    const reportedModel = typeof m.model === 'string' ? m.model : null;
    const byModel = new Map<string | null, TokenCounts>();
    if (Array.isArray(m.usage.iterations) && m.usage.iterations.length) {
      for (const iteration of m.usage.iterations) {
        const model = typeof iteration.model === 'string' ? iteration.model : reportedModel;
        byModel.set(model, addTokens(byModel.get(model) ?? emptyTokens(), normalizeTokens(provider, { ...iteration, iterations: undefined })));
      }
    } else byModel.set(reportedModel, normalizeTokens(provider, m.usage));
    // A native fallback can put several models in one response. Keep each attempt with its reported model.
    result.events = [...byModel].map(([model, tokens]) => ({ key: `${m.id}:${model ?? 'unknown'}`, at, model, tokens, discontinuity: 0, seconds: state.lastSeconds ?? null }));
    result.event = result.events[0];
    state.lastMessageId = m.id; state.at = at;
  }
  return result;
}

export class UsageSource {
  private inflight: Promise<void> | null = null;
  private snapshotCache = new Map<number, { key: string; expires: number; promise: Promise<UsageSnapshot> }>();
  version(): string { return this.dbVersion(); }
  private dbVersion(): string {
    const changes = (this.store.db.prepare('SELECT total_changes() AS n').get() as { n: number }).n;
    const dataVer = (this.store.db.prepare('PRAGMA data_version').get() as { data_version: number }).data_version;
    return `${changes}:${dataVer}:${this.lastRead}`;
  }
  private lastRead = 0;
  private coverage: string[] = [];
  private diagnostics: DiagnosticsSource;
  constructor(private store: BoardStore, private native: NativeSessions, private account = new AccountLimits(), private claudeAccount: AccountLimits = new ClaudeAccountLimits()) {
    store.db.exec(`CREATE TABLE IF NOT EXISTS usage_files(path TEXT PRIMARY KEY,offset INTEGER NOT NULL,identity TEXT NOT NULL,state TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS usage_events(id TEXT PRIMARY KEY,session_id TEXT NOT NULL,provider TEXT NOT NULL,model TEXT,at TEXT NOT NULL,day TEXT NOT NULL,tokens TEXT NOT NULL,discontinuity INTEGER NOT NULL,seconds REAL);
      CREATE TABLE IF NOT EXISTS usage_limits(id TEXT PRIMARY KEY,payload TEXT NOT NULL,at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS presence_samples(at TEXT NOT NULL,provider TEXT NOT NULL,interactive INTEGER,background INTEGER,PRIMARY KEY(at,provider));
      CREATE TABLE IF NOT EXISTS usage_migrations(name TEXT PRIMARY KEY);
      CREATE INDEX IF NOT EXISTS usage_events_day_at ON usage_events(day, at);
      CREATE INDEX IF NOT EXISTS usage_events_at ON usage_events(at);
      CREATE INDEX IF NOT EXISTS usage_limits_at ON usage_limits(at);`);
    this.diagnostics = new DiagnosticsSource(store);
    if (!store.db.prepare('SELECT name FROM usage_migrations WHERE name=?').get('input-total-v1')) {
      store.db.exec('BEGIN');
      try {
        for (const row of store.db.prepare('SELECT id,provider,tokens FROM usage_events').all() as any[]) {
          const t=JSON.parse(row.tokens);
          if (t.inputTotal === undefined) {
            // Earlier Codex normalization put unreported writes in the uncached remainder.
            t.inputTotal=t.inputUncached!==null && t.cacheRead!==null && (row.provider==='codex'||t.cacheWrite!==null)?t.inputUncached+t.cacheRead+(t.cacheWrite??0):null;
            if(row.provider==='codex' && t.cacheWrite===null)t.inputUncached=null;
            store.db.prepare('UPDATE usage_events SET tokens=? WHERE id=?').run(JSON.stringify(t),row.id);
          }
        }
        store.db.prepare('INSERT INTO usage_migrations VALUES(?)').run('input-total-v1');store.db.exec('COMMIT');
      } catch(error) {store.db.exec('ROLLBACK');throw error;}
    }
  }
  recordPresence(sessions: AgentSession[], sources: WorkspaceSnapshot['presenceSources']) {
    if (!sources) return;
    const at = new Date(Math.floor(Date.now()/60_000)*60_000).toISOString();
    withoutDomainBump(this.store.db, () => {
      for (const source of sources) {
        const open = sessions.filter(s => s.provider === source.provider && s.presence?.status === 'open');
        this.store.db.prepare('INSERT OR IGNORE INTO presence_samples VALUES(?,?,?,?)').run(at,source.provider,source.available?open.filter(s=>s.kind!=='background').length:null,source.available?open.filter(s=>s.kind==='background').length:null);
      }
      this.store.db.prepare('DELETE FROM presence_samples WHERE at<?').run(new Date(Date.now()-31*86400_000).toISOString());
    });
  }
  private saveEvent(sessionId: string, provider: Provider, event: UsageEvent) {
    // Claude request IDs are globally unique, including copied histories in forks.
    const id = `${provider === 'claude' ? provider : sessionId}:${event.key}`;
    const prior = this.store.db.prepare('SELECT tokens,at FROM usage_events WHERE id=?').get(id) as any;
    let tokens = event.tokens;
    if (prior) {
      const before = JSON.parse(prior.tokens);
      tokens = {...Object.fromEntries(keys.map(k => [k, before[k] == null && tokens[k] == null ? null : Math.max(before[k] ?? 0, tokens[k] ?? 0)])), ...(tokens.missing ? {missing:tokens.missing} : {})} as unknown as TokenCounts;
    }
    const at = prior?.at ?? event.at;
    this.store.db.prepare('INSERT INTO usage_events VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET tokens=excluded.tokens').run(id, sessionId, provider, event.model, at, parisDay(at), JSON.stringify(tokens), event.discontinuity, event.seconds);
  }
  private async ingest() {
    const refs = await this.native.references();
    let budget = 32 * 1024 * 1024, remaining = 0, skipped = 0;
    for (const ref of refs) {
      if (budget <= 0) { remaining++; continue; }
      try {
        const info = await stat(ref.path);
        const old = this.store.db.prepare('SELECT * FROM usage_files WHERE path=?').get(ref.path) as any;
        const identity = `${info.dev}:${info.ino}`;
        let offset = old && old.identity === identity && old.offset <= info.size ? old.offset : 0;
        const state: UsageParseState = offset && old ? JSON.parse(old.state) : { model: null, totals: null, at: null, turn: null };
        if (offset === info.size) continue;
        const bytes = Math.min(info.size - offset, budget, 8 * 1024 * 1024);
        const buffer = Buffer.alloc(bytes);
        const handle = await open(ref.path, 'r');
        try { await handle.read(buffer, 0, bytes, offset); } finally { await handle.close(); }
        budget -= bytes;
        const end = buffer.lastIndexOf(10);
        if (end < 0) { skipped++; continue; } // partial append; do not consume until a complete record exists.
        withoutDomainBump(this.store.db, () => {
          this.store.db.exec('BEGIN');
          try {
            for (const line of buffer.subarray(0, end).toString('utf8').split('\n')) {
              let row: any;
              try { row = JSON.parse(line); } catch { continue; }
              const parsed = parseUsageLine(ref.session.provider, row, state);
              for (const event of parsed.events ?? (parsed.event ? [parsed.event] : [])) this.saveEvent(ref.session.id, ref.session.provider, event);
              for (const limit of parsed.limits) {
                const id = createHash('sha256').update(JSON.stringify(limit)).digest('hex');
                this.store.db.prepare('INSERT OR IGNORE INTO usage_limits VALUES(?,?,?)').run(id, JSON.stringify(limit), limit.observedAt!);
              }
            }
            offset += end + 1;
            this.store.db.prepare('INSERT OR REPLACE INTO usage_files VALUES(?,?,?,?)').run(ref.path, offset, identity, JSON.stringify(state));
            this.store.db.exec('COMMIT');
          } catch (error) { this.store.db.exec('ROLLBACK'); throw error; }
        });
        if (offset < info.size) remaining++;
      } catch { skipped++; }
    }
    this.coverage = [`${refs.length} journaux : sessions ouvertes détectées, plus historiques des dossiers configurés (80 sessions récentes sur 400 fichiers inspectés).`, 'Comptabilité locale partielle : les anciennes sessions hors périmètre et certains appels internes ne sont pas comptés.', `${remaining} fichier(s) encore à rattraper ; ${skipped} lecture(s) incomplète(s). Les valeurs nulles signifient non rapporté.`, 'Le premier cumul Codex compte seulement le dernier appel déclaré, pour éviter de compter un contexte hérité. Modèle = libellé déclaré ; aucun changement caché ne peut être prouvé ici.', 'Les courbes de présence commencent au premier relevé du board. Elles ne reconstruisent pas les agents ouverts avant ce relevé.'];
    await this.diagnostics.ingest(refs);
    this.lastRead = Date.now();
  }
  async snapshot(days = 30): Promise<UsageSnapshot> {
    if (!this.inflight && Date.now() - this.lastRead > 10_000) this.inflight = this.ingest().finally(() => { this.inflight = null; });
    if (this.inflight) await this.inflight;
    const cacheKey = this.dbVersion();
    const cached = this.snapshotCache.get(days);
    if (cached && cached.key === cacheKey && cached.expires > Date.now()) return cached.promise;
    const promise = this.buildSnapshot(days);
    const entry = { key: cacheKey, expires: Date.now() + 15_000, promise };
    this.snapshotCache.set(days, entry);
    promise.then(() => { entry.key = this.dbVersion(); }, () => { if (this.snapshotCache.get(days) === entry) this.snapshotCache.delete(days); });
    return promise;
  }

  private async buildSnapshot(days: number): Promise<UsageSnapshot> {
    const accountPromise = Promise.all([this.account.get(), this.claudeAccount.get()]);
    const now = new Date(), from = new Date(now.getTime() - 900_000).toISOString();
    const today = parisDay(now.toISOString());
    const [year, month, day] = today.split('-').map(Number);
    const cutoff = new Date(Date.UTC(year, month - 1, day - days + 1)).toISOString().slice(0, 10);
    const stored = this.store.db.prepare('SELECT session_id,provider,model,at,day,tokens,discontinuity,seconds FROM usage_events WHERE day>=? AND day<=? ORDER BY at').all(cutoff, today) as any[];
    const dayMap = new Map<string, UsageDay>(), agentMap = new Map<string, UsageAgent>();
    let rhythm = emptyTokens();
    for (const r of stored) {
      const tokens: TokenCounts = JSON.parse(r.tokens);
      let model: string | null = r.model;
      if (typeof model === 'string' && model.startsWith('<')) {
        // Old synthetic API-error placeholders consumed no tokens and are not model responses.
        if (!['inputTotal','inputUncached','cacheRead','cacheWrite','output'].some(k => typeof (tokens as any)[k] === 'number' && (tokens as any)[k] > 0)) continue;
        model = null;
      }
      const mKey = model ?? '';
      const key = `${r.day} ${r.provider} ${mKey}`;
      let d = dayMap.get(key);
      if (!d) { d = { date: r.day, provider: r.provider, model, tokens: emptyTokens(), discontinuities: 0 }; dayMap.set(key, d); }
      d.tokens = addTokens(d.tokens, tokens); d.discontinuities += r.discontinuity;
      const akey = `${r.session_id} ${r.day} ${mKey}`;
      let a = agentMap.get(akey);
      if (!a) { a = { sessionId: r.session_id, provider: r.provider, model, date: r.day, tokens: emptyTokens(), lastObservedAt: r.at, outputPerSecond: null, windowSeconds: null }; agentMap.set(akey, a); }
      a.tokens = addTokens(a.tokens, tokens); a.lastObservedAt = r.at;
      a.discontinuities = (a.discontinuities ?? 0) + r.discontinuity;
      a.outputPerSecond = r.seconds && tokens.output !== null ? tokens.output / r.seconds : null; a.windowSeconds = r.seconds;
      if (r.at >= from) rhythm = addTokens(rhythm, tokens);
    }
    const history: UsageLimit[] = (this.store.db.prepare('SELECT payload FROM usage_limits WHERE at>=? ORDER BY at DESC LIMIT 2000').all(new Date(now.getTime() - days * 86400_000).toISOString()) as any[]).reverse().map(r => JSON.parse(r.payload));
    const limits = new Map<string, UsageLimit>();
    for (const l of history) limits.set(`${l.provider}:${l.window}`, l);
    const accountLimits = (await accountPromise).flat();
    // Account responses replace journal-derived quota windows; unavailable reads stay explicit.
    for (const key of limits.keys()) if (key.startsWith('codex:') || key.startsWith('claude:')) limits.delete(key);
    for (const limit of accountLimits) {
      limits.set(`${limit.provider}:${limit.window}`, limit);
      if (limit.observedAt && limit.usedPercent !== null) {
        const id=createHash('sha256').update(JSON.stringify([limit.provider,limit.window,limit.observedAt])).digest('hex');
        withoutDomainBump(this.store.db, () => this.store.db.prepare('INSERT OR IGNORE INTO usage_limits VALUES(?,?,?)').run(id,JSON.stringify(limit),limit.observedAt));
        if (!history.some(l=>l.window===limit.window && l.observedAt===limit.observedAt)) history.push(limit);
      }
    }
    for (const provider of ['codex', 'claude'] as const) if (![...limits.values()].some(l => l.provider === provider)) limits.set(provider, { provider, window: 'Compte', usedPercent: null, resetsAt: null, observedAt: null, availability: 'unavailable', reason: 'Aucune limite structurée dans les journaux lus.' });
    const presenceHistory = this.store.db.prepare('SELECT at,provider,interactive,background FROM presence_samples WHERE at>=? ORDER BY at').all(new Date(now.getTime()-86400_000).toISOString()) as NonNullable<UsageSnapshot['presenceHistory']>;
    return { ...this.diagnostics.snapshot(cutoff,today), generatedAt: now.toISOString(), timezone: boardTimezone(), coverage: this.coverage, days: [...dayMap.values()], agents: [...agentMap.values()], rhythm: { windowSeconds: 900, from, to: now.toISOString(), tokens: rhythm, outputPerSecond: rhythm.output === null ? null : rhythm.output / 900 }, limits: [...limits.values()], limitHistory: history.slice(-2000), presenceHistory };
  }
}
