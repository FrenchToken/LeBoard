import { spawn } from 'node:child_process';
import type { UsageLimit } from '../shared/contracts';

/** Read-only native protocol. No thread, model invocation or credential export. */
export async function readCodexLimits(): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const child = spawn('codex', ['app-server', '--listen', 'stdio://', '-c', 'analytics.enabled=false'], { stdio: ['pipe','pipe','pipe'] });
    let buffer = '', settled = false;
    const finish = (error: Error | null, data?: unknown) => {
      if (settled) return; settled = true; clearTimeout(timer); child.stdin.end(); child.kill('SIGTERM');
      if (error) reject(error); else resolve(data);
    };
    const timer = setTimeout(() => finish(Error('Lecture du quota Codex expirée.')), 15_000);
    child.on('error', () => finish(Error('Commande Codex indisponible.')));
    child.on('exit', () => { if (!settled) finish(Error('Le client Codex a fermé la connexion.')); });
    child.stdin.on('error', () => finish(Error('Connexion au client Codex interrompue.')));
    child.stderr.on('data', () => { /* Native diagnostics may contain private paths; do not retain them. */ });
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => {
      buffer += chunk;
      if (buffer.length > 2_000_000) return finish(Error('Réponse Codex trop volumineuse.'));
      let end: number;
      while ((end=buffer.indexOf('\n')) >= 0) {
        const line=buffer.slice(0,end); buffer=buffer.slice(end+1);
        let row: any; try { row=JSON.parse(line); } catch { continue; }
        if (row.id===1) {
          if (row.error) return finish(Error('Initialisation du client Codex refusée.'));
          child.stdin.write(JSON.stringify({method:'initialized'})+'\n');
          child.stdin.write(JSON.stringify({id:2,method:'account/rateLimits/read'})+'\n');
        } else if (row.id===2) finish(row.error?Error('Quota de compte Codex indisponible.'):null,row.result);
      }
    });
    child.stdin.write(JSON.stringify({id:1,method:'initialize',params:{clientInfo:{name:'master_board',version:'0.1.0'},capabilities:{experimentalApi:true}}})+'\n');
  });
}

export function mapAccountLimits(response: any, at: string): UsageLimit[] {
  const buckets = response?.rateLimitsByLimitId ? Object.values(response.rateLimitsByLimitId) : response?.rateLimits ? [response.rateLimits] : [];
  return buckets.flatMap((bucket: any) => ['primary','secondary'].flatMap(key => {
    const w=bucket?.[key];
    if (!w || typeof w.usedPercent!=='number' || !Number.isFinite(w.usedPercent)) return [];
    return [{provider:'codex',window:`${bucket.limitId ?? 'codex'} · ${w.windowDurationMins ?? '?'} min`,usedPercent:w.usedPercent,resetsAt:typeof w.resetsAt==='number'?new Date(w.resetsAt*1000).toISOString():null,observedAt:at,availability:'observed',source:'account',reason:'Quota du compte lu directement auprès de Codex.',refreshError:null} satisfies UsageLimit];
  }));
}

export class QuotaReadError extends Error {
  constructor(message: string, readonly retryAfterMs = 0) { super(message); }
}

interface AccountOptions {
  provider?: 'codex' | 'claude';
  map?: (response: any, at: string) => UsageLimit[];
  intervalMs?: number;
  now?: () => number;
}

export class AccountLimits {
  private nextAttempt=0;
  private values:UsageLimit[]=[];
  private inflight:Promise<UsageLimit[]>|null=null;
  constructor(private read: () => Promise<unknown> = readCodexLimits, private options: AccountOptions = {}) {}
  async get():Promise<UsageLimit[]> {
    if (this.inflight) return this.inflight;
    const now=this.options.now ?? Date.now, interval=this.options.intervalMs ?? 60_000;
    if(now()<this.nextAttempt)return this.values;
    this.nextAttempt=now()+interval;
    this.inflight=(async()=>{
      try {
        const next=(this.options.map ?? mapAccountLimits)(await this.read(),new Date(now()).toISOString());
        if(!next.length)throw Error('Aucune fenêtre de quota disponible.');
        return this.values=next;
      } catch (cause) {
        const error=cause instanceof QuotaReadError ? cause.message : 'Actualisation directe indisponible. Le dernier relevé reste daté.';
        if(cause instanceof QuotaReadError)this.nextAttempt=Math.max(this.nextAttempt,now()+cause.retryAfterMs);
        return this.values=this.values.length?this.values.map(l=>({...l,refreshError:error})):[{provider:this.options.provider ?? 'codex',window:'Compte',usedPercent:null,resetsAt:null,observedAt:null,availability:'unavailable',source:'account',reason:error,refreshError:error,refreshEveryMs:interval}];
      }
    })().finally(()=>{this.inflight=null;});
    return this.inflight;
  }
}
