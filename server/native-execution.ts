import type { DatabaseSync } from 'node:sqlite';

export class NativeExecutionError extends Error {
  readonly status = 409;
  constructor(readonly code: string) { super(code); }
}

export function nativeOwnerAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; }
  catch (error) { return (error as NodeJS.ErrnoException).code !== 'ESRCH'; }
}

/** Admission uses the existing durable role, turn and operation records. No second lease truth. */
export class NativeExecutionGate {
  constructor(readonly db: DatabaseSync) {
    db.exec(`CREATE TABLE IF NOT EXISTS native_chat_bindings(id TEXT PRIMARY KEY,payload TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS native_chat_turns(id TEXT PRIMARY KEY,request_id TEXT UNIQUE NOT NULL,session_id TEXT NOT NULL,input_hash TEXT NOT NULL,payload TEXT NOT NULL,owner_pid INTEGER);
      CREATE TABLE IF NOT EXISTS native_chat_operations(id TEXT PRIMARY KEY,input_hash TEXT NOT NULL,payload TEXT NOT NULL);`);
    const columns = (table: string) => (db.prepare(`PRAGMA table_info(${table})`).all() as {name: string}[]).map(c => c.name);
    if (!columns('native_chat_turns').includes('child_pids')) db.exec("ALTER TABLE native_chat_turns ADD COLUMN child_pids TEXT NOT NULL DEFAULT '[]'");
    if (!columns('native_chat_operations').includes('execution')) db.exec('ALTER TABLE native_chat_operations ADD COLUMN execution TEXT');
    // The queue entry a turn came from: while its engine has not started, the message can go back whole.
    if (!columns('native_chat_turns').includes('queued')) db.exec('ALTER TABLE native_chat_turns ADD COLUMN queued TEXT');
  }

  transaction<T>(work: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try { const result = work(); this.db.exec('COMMIT'); return result; }
    catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }

  personalConflict(provider: string, nativeId: string): string | null {
    if (provider !== 'claude' || !this.db.prepare("SELECT 1 FROM sqlite_master WHERE name='personal_agents'").get()) return null;
    const role = this.db.prepare('SELECT role,payload FROM personal_agents WHERE native_id=?').get(nativeId) as {role:string;payload:string}|undefined;
    if (!role){
      if(this.db.prepare("SELECT 1 FROM sqlite_master WHERE name='personal_agent_sessions'").get()&&this.db.prepare('SELECT 1 FROM personal_agent_sessions WHERE native_id=? AND retired_at IS NOT NULL').get(nativeId))return 'PERSONAL_SESSION_RETIRED';
      return null;
    }
    const run = this.db.prepare("SELECT status FROM personal_agent_runs WHERE role=? AND status IN ('running','retrying','uncertain') AND json_extract(payload,'$.lane') IS NULL LIMIT 1").get(role.role) as {status:string}|undefined;
    if (run) return run.status === 'uncertain' ? 'PERSONAL_RUN_UNCERTAIN' : 'PERSONAL_RUN_BUSY';
    return JSON.parse(role.payload).mode === 'managed' ? 'NATIVE_MANAGED_ELSEWHERE' : null;
  }

  /**
   * One thread (Owner, 01/11): a role is a conversation like any other, so you write to it from its chat. Only a human
   * turn that runs now holds it. An automatic turn yields to your message (`yieldToHuman`), and a stopped one is settled by it.
   */
  oneThread = false;
  chatConflict(provider: string, nativeId: string): string | null {
    if (!this.oneThread) return this.personalConflict(provider, nativeId);
    if (provider !== 'claude' || !this.db.prepare("SELECT 1 FROM sqlite_master WHERE name='personal_agents'").get()) return null;
    const role = this.db.prepare('SELECT role FROM personal_agents WHERE native_id=?').get(nativeId) as {role:string}|undefined;
    if (!role) return this.personalConflict(provider, nativeId);
    const human = this.db.prepare("SELECT 1 FROM personal_agent_runs WHERE role=? AND status='running' AND json_extract(payload,'$.turnKind')='human' AND json_extract(payload,'$.lane') IS NULL LIMIT 1").get(role.role);
    return human ? 'PERSONAL_RUN_BUSY' : null;
  }

  /** The composer stays open during an automatic turn, because a send stops it. A turn that did not stop still writes to the thread. */
  private turnStillRunning(provider: string, nativeId: string): string | null {
    if (!this.oneThread || provider !== 'claude' || !this.db.prepare("SELECT 1 FROM sqlite_master WHERE name='personal_agents'").get()) return null;
    const role = this.db.prepare('SELECT role FROM personal_agents WHERE native_id=?').get(nativeId) as {role:string}|undefined;
    if (!role) return null;
    return this.db.prepare("SELECT 1 FROM personal_agent_runs WHERE role=? AND status='running' AND json_extract(payload,'$.lane') IS NULL LIMIT 1").get(role.role) ? 'PERSONAL_RUN_BUSY' : null;
  }

  /** Opening a manually handed-off role preserves its unresolved work; writes remain blocked. */
  personalOpenConflict(provider: string, nativeId: string): string | null {
    const conflict = this.personalConflict(provider, nativeId);
    if (conflict !== 'PERSONAL_RUN_UNCERTAIN') return conflict;
    const role = this.db.prepare('SELECT role,payload FROM personal_agents WHERE native_id=?').get(nativeId) as {role:string;payload:string};
    if (JSON.parse(role.payload).mode !== 'manual') return conflict;
    const runs = this.db.prepare("SELECT status,payload FROM personal_agent_runs WHERE role=? AND status IN ('running','retrying','uncertain')").all(role.role) as {status:string;payload:string}[];
    if (runs.some(run => run.status !== 'uncertain')) return 'PERSONAL_RUN_BUSY';
    if (runs.some(run => { const pid = JSON.parse(run.payload).childPid; return pid && nativeOwnerAlive(pid); })) return 'PERSONAL_NATIVE_STILL_RUNNING';
    return null;
  }

  /** A companion turn reserves its native identity before asynchronous prompt preparation. */
  companionConflict(provider: string, nativeId: string): string | null {
    if(!this.db.prepare("SELECT 1 FROM sqlite_master WHERE name='companion_turns'").get())return null;
    const busy=this.db.prepare(`SELECT 1 FROM companion_turns
      WHERE json_extract(payload,'$.provider')=? AND json_extract(payload,'$.nativeId')=?
      AND json_extract(payload,'$.status') IN ('preparing','running') LIMIT 1`).get(provider,nativeId);
    return busy?'NATIVE_BUSY':null;
  }

  nativeConflict(sessionId: string, includeUncertain: boolean, ignoreTurn?: string, ignoreRequest?: string): string | null {
    const turns = this.db.prepare(`SELECT id,payload,child_pids FROM native_chat_turns WHERE session_id=? AND id<>?
      AND (json_extract(payload,'$.status') IN ('starting','running','needs-input','stopping') OR
        (json_extract(payload,'$.status')='uncertain' AND rowid > COALESCE((SELECT MAX(rowid) FROM native_chat_turns WHERE session_id=? AND json_extract(payload,'$.status')='completed'),0)))`).all(sessionId, ignoreTurn ?? '', sessionId) as {id:string;payload:string;child_pids:string}[];
    for (const row of turns) {
      if (JSON.parse(row.payload).status !== 'uncertain') return 'NATIVE_BUSY';
      if (includeUncertain || (JSON.parse(row.child_pids) as number[]).some(nativeOwnerAlive)) return 'NATIVE_OWNER_UNCERTAIN';
    }
    const operations = this.db.prepare("SELECT execution FROM native_chat_operations WHERE id<>? AND json_extract(execution,'$.sessionId')=?").all(ignoreRequest ?? '', sessionId) as {execution:string}[];
    for (const row of operations) {
      const execution = JSON.parse(row.execution);
      if (execution.status === 'pending') return 'NATIVE_HANDOFF_PENDING';
      if (includeUncertain) return 'NATIVE_OWNER_UNCERTAIN';
    }
    return null;
  }

  assertChatAvailable(provider: string, nativeId: string, ignoreTurn?: string, ignoreRequest?: string) {
    const reason = this.chatConflict(provider, nativeId) ?? this.turnStillRunning(provider, nativeId) ?? this.nativeConflict(`${provider}:${nativeId}`, false, ignoreTurn, ignoreRequest);
    if (reason) throw new NativeExecutionError(reason);
  }

  assertPersonalAvailable(nativeId: string) {
    const reason = this.nativeConflict(`claude:${nativeId}`, true);
    if (reason) throw new NativeExecutionError(reason);
  }

  /** Only a completed, explicit human operation acknowledges an interrupted generic chat operation. */
  acknowledgeOperations(sessionId: string) {
    this.db.prepare("UPDATE native_chat_operations SET execution=NULL WHERE json_extract(execution,'$.sessionId')=? AND json_extract(execution,'$.status')='uncertain'").run(sessionId);
  }

  /** Keep legacy terminal preparation inside the same admission boundary. */
  async handoff<T>(provider: string, nativeId: string, requestId: string, work: () => Promise<T>): Promise<T> {
    const id = `handoff:${requestId}`, sessionId = `${provider}:${nativeId}`;
    this.transaction(() => {
      this.assertChatAvailable(provider, nativeId);
      const old = this.db.prepare('SELECT input_hash FROM native_chat_operations WHERE id=?').get(id) as {input_hash:string}|undefined;
      if (old && old.input_hash !== sessionId) throw new NativeExecutionError('NATIVE_REQUEST_CONFLICT');
      this.db.prepare("INSERT INTO native_chat_operations(id,input_hash,payload,execution) VALUES(?,?,'{}',?) ON CONFLICT(id) DO UPDATE SET execution=excluded.execution")
        .run(id, sessionId, JSON.stringify({sessionId, status:'pending', ownerPid:process.pid}));
    });
    try {
      const result = await work();
      this.db.prepare('UPDATE native_chat_operations SET execution=NULL WHERE id=?').run(id);
      return result;
    } catch (error) {
      this.db.prepare("UPDATE native_chat_operations SET execution=json_set(execution,'$.status','uncertain') WHERE id=?").run(id);
      throw error;
    }
  }
}
