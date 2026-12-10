import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { withoutDomainBump } from './store';
import {
  citedPath, featureState, parseRef, STATUS_LABELS, type ArtifactStatusView, type CodeCheck,
  type LinkState, type StatusCodeInput, type StatusInput, type StatusNews,
} from '../shared/artifact-status';
export { StatusInputSchema } from './artifact-status-schema';

export interface LinkTarget { owner: string; repo: string; number: number; ref: string; url: string }
export interface StatusReader {
  links(targets: LinkTarget[]): Promise<LinkState[]>;
  code(check: StatusCodeInput): Promise<CodeCheck>;
}
export interface StatusTarget {
  key: string; refs: string[]; urls: string[]; private: boolean; declaration?: StatusInput | null; by: string | null;
  owner?: string | null; declaredAt?: string;
}
interface RecordState {
  version: number; news: StatusNews[]; links: LinkState[]; code: CodeCheck[];
  checkedAt: string | null; attemptedAt: string | null; errors: string[]; declaration: string | null;
}
export interface StaleNotice { id: string; key: string; by: string; code: CodeCheck }
const emptyRecord = (): RecordState => ({ version: 0, news: [], links: [], code: [], checkedAt: null, attemptedAt: null, errors: [], declaration: null });
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const codeId = (value: StatusCodeInput) => digest([value.repository.toLowerCase(), value.sha.toLowerCase(), value.branch ?? null, [...new Set(value.paths.map(citedPath))].sort()]);
const unknownLink = (ref: string): LinkState => ({ ref, kind: null, title: '', url: null, state: null, mergeCommit: null, mergedAt: null, checkedAt: null, error: null });
const codesOf = (target: StatusTarget) => [...new Map([...(target.declaration?.code ?? []), ...(target.declaration?.features ?? []).flatMap(feature => feature.code ? [feature.code] : [])].map(code => [codeId(code), code])).values()];
const refsOf = (target: StatusTarget) => [...new Set([...target.refs, ...(target.declaration?.tickets ?? []), ...(target.declaration?.prs ?? []),
  ...(target.declaration?.features ?? []).flatMap(feature => [feature.pr, feature.ticket].filter((ref): ref is string => Boolean(ref)))])];

/** Facts and seen markers survive restarts. Seen versions cannot hide a concurrent, newer refresh. */
export class ArtifactStatusStore {
  constructor(private db: DatabaseSync) {
    db.exec(`CREATE TABLE IF NOT EXISTS artifact_status_facts(key TEXT PRIMARY KEY,payload TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS artifact_status_visits(key TEXT PRIMARY KEY,version INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS artifact_status_notices(id TEXT PRIMARY KEY,key TEXT NOT NULL,payload TEXT NOT NULL,sent INTEGER NOT NULL DEFAULT 0);`);
  }
  read(key: string): RecordState {
    const row = this.db.prepare('SELECT payload FROM artifact_status_facts WHERE key=?').get(key) as { payload: string } | undefined;
    return row ? JSON.parse(row.payload) : emptyRecord();
  }
  save(key: string, value: RecordState) {
    withoutDomainBump(this.db, () => {
      this.db.prepare('INSERT INTO artifact_status_facts VALUES(?,?) ON CONFLICT(key) DO UPDATE SET payload=excluded.payload').run(key, JSON.stringify(value));
    });
  }
  seen(key: string, version: number) {
    const confirmed = Math.min(version, this.read(key).version);
    withoutDomainBump(this.db, () => {
      this.db.prepare('INSERT INTO artifact_status_visits VALUES(?,?) ON CONFLICT(key) DO UPDATE SET version=max(version,excluded.version)').run(key, confirmed);
    });
  }
  queue(target: StatusTarget, code: CodeCheck) {
    const owner=target.owner??target.by;
    if (!owner || target.private) return;
    const hash = digest([target.key, owner, codeId(code), code.head, code.changed]);
    const id = `${hash.slice(0, 8)}-${hash.slice(8, 12)}-4${hash.slice(13, 16)}-8${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
    this.db.prepare('INSERT OR IGNORE INTO artifact_status_notices VALUES(?,?,?,0)').run(id, target.key, JSON.stringify({ id, key: target.key, by: owner, code }));
  }
  async notify(target: StatusTarget, send?: (notice: StaleNotice) => Promise<boolean>) {
    if (!send || target.private) return;
    const rows = this.db.prepare('SELECT id,payload FROM artifact_status_notices WHERE key=? AND sent=0').all(target.key) as { id: string; payload: string }[];
    for (const row of rows) {
      // Claim before admission. An interrupted or uncertain native send must never be replayed automatically.
      const claim=this.db.prepare('UPDATE artifact_status_notices SET sent=2 WHERE id=? AND sent=0').run(row.id);
      if(!claim.changes)continue;
      try { this.db.prepare('UPDATE artifact_status_notices SET sent=? WHERE id=?').run(await send(JSON.parse(row.payload))?1:0,row.id); }
      catch { /* State 2 retains the uncertain attempt without claiming delivery or replaying it. */ }
    }
  }
  view(target: StatusTarget): ArtifactStatusView {
    const record = target.private ? emptyRecord() : this.read(target.key);
    const seenVersion = (this.db.prepare('SELECT version FROM artifact_status_visits WHERE key=?').get(target.key) as { version: number } | undefined)?.version ?? 0;
    const links = target.private ? [] : refsOf(target).map(ref => record.links.find(link => link.ref === ref) ?? unknownLink(ref));
    const features = target.private ? [] : (target.declaration?.features ?? []).map(feature => ({ ...feature,
      ...featureState(feature, links.find(link => link.ref === feature.pr) ?? null), by: target.by }));
    const code = target.private ? [] : codesOf(target).map(check => record.code.find(row => codeId(row) === codeId(check))
      ?? { ...check, head: null, state: 'unknown' as const, changed: [], checkedAt: null, error: null });
    const {declaration: _declaration,...facts}=record;
    const updatedAt=target.private?null:[target.declaredAt,record.news[0]?.at,record.checkedAt].filter((at):at is string=>Boolean(at)).sort().at(-1)??null;
    return { key: target.key, ...facts, seenVersion, links, features, code, updatedAt, masked: target.private,
      empty: !links.length && !features.length && !code.length };
  }
}

/** A bounded cache per artifact. Tests inject readers; demo and disabled jobs never use gh. */
export class ArtifactStatusSource {
  private running = new Map<string, Promise<void>>();
  private timer: ReturnType<typeof setInterval> | null = null;
  constructor(readonly store: ArtifactStatusStore, private reader: StatusReader | null,
    private targets: () => Promise<StatusTarget[]>, private owners: () => Map<string, string> = () => new Map(),
    private notify?: (notice: StaleNotice) => Promise<boolean>, private now: () => number = Date.now) {}

  start() {
    if (this.timer || !this.reader) return;
    this.timer = setInterval(() => { void this.refresh().catch(() => undefined); }, 5 * 60_000);
    this.timer.unref?.();
  }
  stop() { if (this.timer) clearInterval(this.timer); this.timer = null; }

  private prepare(target: StatusTarget): StatusTarget {
    if (target.private) return { ...target, refs: [], urls: [], declaration: null, by: null };
    const candidates = new Map<string, Set<string>>();
    for (const value of [...target.urls, ...refsOf(target)]) {
      const parsed = parseRef(value);
      if (!parsed?.owner) continue;
      const owners = candidates.get(parsed.repo) ?? new Set(); owners.add(parsed.owner); candidates.set(parsed.repo, owners);
    }
    const resolve = (value: string) => {
      const parsed = parseRef(value);
      if (!parsed || parsed.owner) return parsed?.ref ?? value;
      const found = candidates.get(parsed.repo);
      const owner = found ? (found.size === 1 ? [...found][0] : null) : this.owners().get(parsed.repo);
      return owner ? `${owner.toLowerCase()}/${parsed.repo}#${parsed.number}` : parsed.ref;
    };
    return { ...target, refs: target.refs.map(resolve), declaration: target.declaration ? { ...target.declaration,
      tickets: target.declaration.tickets?.map(resolve), prs: target.declaration.prs?.map(resolve),
      features: target.declaration.features?.map(feature => ({ ...feature, ...(feature.pr ? { pr: resolve(feature.pr) } : {}), ...(feature.ticket ? { ticket: resolve(feature.ticket) } : {}) })),
    } : null };
  }

  async view(target: StatusTarget, observer = false, force = false): Promise<ArtifactStatusView> {
    const prepared = this.prepare(target);
    const old = this.store.read(target.key), fingerprint = digest([prepared.declaration,prepared.refs]);
    if (!observer && !prepared.private && (force || old.declaration !== fingerprint || !old.attemptedAt || this.now() - Date.parse(old.attemptedAt) >= 2 * 60_000)) {
      await this.refreshOne(prepared);
    }
    return this.store.view(prepared);
  }
  async refresh(keys?: string[]) {
    for (const target of await this.targets()) if (!keys || keys.includes(target.key)) await this.refreshOne(this.prepare(target));
  }
  private refreshOne(target: StatusTarget): Promise<void> {
    if (target.private) return Promise.resolve();
    const current = this.running.get(target.key);
    if (current) return current;
    const run = this.check(target).finally(() => { this.running.delete(target.key); });
    this.running.set(target.key, run);
    return run;
  }
  private async check(target: StatusTarget) {
    const old = this.store.read(target.key), next = { ...old, links: [] as LinkState[], code: [] as CodeCheck[], errors: [] as string[] };
    const at = new Date(this.now()).toISOString();
    const news = (text: string) => { next.version++; next.news = [{ version: next.version, at, text }, ...next.news].slice(0, 40); };
    const fingerprint = digest([target.declaration,target.refs]);
    if (old.declaration && old.declaration !== fingerprint) news('Linked work or feature declarations changed.');
    const targets: LinkTarget[] = [];
    for (const ref of refsOf(target)) {
      const parsed = parseRef(ref);
      if (parsed?.owner) targets.push({ ...parsed, owner: parsed.owner, url: `https://github.com/${parsed.owner}/${parsed.repo}/issues/${parsed.number}` });
    }
    let reads: LinkState[] = [];
    try { if (targets.length && this.reader) reads = await this.reader.links(targets); } catch { /* Each unread target keeps its confirmed value below. */ }
    for (const ref of refsOf(target)) {
      const previous = old.links.find(link => link.ref === ref), read = reads.find(link => link.ref === ref);
      if (!read?.state || read.error) {
        next.links.push({ ...(previous ?? unknownLink(ref)), error: 'GitHub could not read this link.' });
        next.errors.push('GitHub could not read all linked tickets and pull requests.');
      } else {
        next.links.push({ ...read, url: `https://github.com/${parseRef(ref)!.owner}/${parseRef(ref)!.repo}/${read.kind === 'pr' ? 'pull' : 'issues'}/${parseRef(ref)!.number}`, checkedAt: at, error: null });
        if (previous?.state && previous.state !== read.state) news(`${ref}: ${STATUS_LABELS[read.state]}.`);
      }
    }
    for (const check of codesOf(target)) {
      const previous = old.code.find(row => codeId(row) === codeId(check));
      let read: CodeCheck | null = null;
      try { if (this.reader) read = await this.reader.code({ ...check, paths: [...new Set(check.paths.map(citedPath))] }); } catch { /* Keep the last confirmed comparison. */ }
      if (!read || read.error || read.state === 'unknown') {
        next.code.push({ ...(previous ?? { ...check, state: 'unknown' as const, head: read?.head ?? null, changed: [], checkedAt: null }), error: 'GitHub could not compare the cited files.' });
        next.errors.push('GitHub could not compare all cited files.');
      } else {
        const confirmed = { ...read, paths: check.paths, checkedAt: at, error: null };
        next.code.push(confirmed);
        if (read.state === 'changed' && (previous?.state !== 'changed' || previous.head !== read.head || digest(previous.changed) !== digest(read.changed))) {
          news(`Code changed since this page was checked (${check.sha.slice(0, 7)} → ${read.head?.slice(0, 7)}).`);
          this.store.queue(target, confirmed);
        }
        if (read.state === 'same' && previous?.state === 'changed') news('Cited files match the checked revision again.');
      }
    }
    next.errors = [...new Set(next.errors)]; next.attemptedAt = at; next.declaration = fingerprint;
    if (!next.errors.length && (targets.length || next.code.length)) next.checkedAt = at;
    this.store.save(target.key, next);
    await this.store.notify(target, this.notify);
  }
}
