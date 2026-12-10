import type { CalendarEvent, CalendarGitHubIdentity, CalendarGitHubScope, CalendarGitHubSync } from '../shared/calendar';
import type { Runtime } from './config';
import type { GithubData } from './github';
import { runJson } from './commands';
import { CalendarStore } from './calendar-store';
import { withoutDomainBump } from './store';
import { calendarDay, calendarHash, calendarStamp } from './calendar-validation';

const DATE_VALUE = '__typename ... on ProjectV2ItemFieldDateValue { date field { ... on ProjectV2Field { id name dataType } } }';
export const CALENDAR_PROJECT_QUERY = `query($id:ID!,$cursor:String){node(id:$id){... on ProjectV2{id title url items(first:100,after:$cursor){totalCount nodes{id isArchived content{... on Issue{title url state repository{nameWithOwner}} ... on PullRequest{title url state repository{nameWithOwner}} ... on DraftIssue{title}} target:fieldValueByName(name:"Target date"){${DATE_VALUE}} start:fieldValueByName(name:"Start date"){${DATE_VALUE}}}pageInfo{hasNextPage endCursor}}}}}`;
const tuple = (id: CalendarGitHubIdentity) => id.kind === 'project-date' ? [id.kind, id.projectId, id.itemId, id.fieldId] : [id.kind, id.repository.toLowerCase(), id.milestoneNumber];
export const githubCalendarId = (id: CalendarGitHubIdentity) => `github:calendar:${calendarHash(tuple(id))}`;
const scopeId = (scope: CalendarGitHubScope) => scope.kind === 'project' ? `project:${scope.projectId}` : `milestones:${scope.repository.toLowerCase()}`;
const repository = (value: unknown): value is string => typeof value === 'string' && /^[\w.-]+\/[\w.-]+$/.test(value);
interface ScopeData { sync: CalendarGitHubSync; events: CalendarEvent[]; repositories: string[] }

function event(identity: CalendarGitHubIdentity, title: string, start: string, due: string | null, link: string | null, state: 'planned' | 'done', at: string, label = 'GitHub'): CalendarEvent {
  const id = githubCalendarId(identity);
  return { id, source: 'github', calendarId: 'github', title: title.slice(0, 1000), start, end: null, allDay: true, due,
    type: 'pro', state, sourceState: 'current', github: identity, link,
    provenance: { sourceId: id, label, observedAt: at, conversationId: null, messageId: null, commandId: null },
    revision: calendarHash([tuple(identity), title, start, due, link, state]), editableBy: [], editableFields: [], reminders: [], externalLink: null };
}

export class CalendarGitHub {
  private inflight: Promise<void> | null = null;
  private nextCheck = 0;
  private stopped = false;
  constructor(readonly store: CalendarStore, readonly runtime: Runtime, private discover?: () => Promise<GithubData>, private run: typeof runJson = runJson) {
    store.db.exec('CREATE TABLE IF NOT EXISTS calendar_github_scopes(id TEXT PRIMARY KEY,payload TEXT NOT NULL)');
    if (runtime.config.github) store.transaction(() => {
      const settings = store.settings();
      if (!settings.calendars.some(c => c.id === 'github')) store.setMeta('settings', JSON.stringify({ ...settings, version: settings.version + 1, calendars: [...settings.calendars,
        { id: 'github', source: 'github', title: 'GitHub', account: runtime.config.github!.owner, color: '#8b78c6', enabled: true, agentAccess: 'titles' }] }));
    });
  }
  private rows(): ScopeData[] { return (this.store.db.prepare('SELECT payload FROM calendar_github_scopes ORDER BY id').all() as { payload: string }[]).map(r => JSON.parse(r.payload)); }
  snapshot() { return { scopes: this.rows().map(r => r.sync) }; }
  events() { return this.rows().flatMap(r => r.events.map(e => ({ ...e, sourceState: r.sync.state }))); }
  private stripObserved(events: CalendarEvent[]) {
    return events.map(e => ({ ...e, provenance: { ...e.provenance, observedAt: '' } }));
  }
  replace(scope: CalendarGitHubScope, events: CalendarEvent[], repositories: string[] = []) {
    const id = scopeId(scope);
    const oldRow = this.store.db.prepare('SELECT payload FROM calendar_github_scopes WHERE id=?').get(id) as { payload: string } | undefined;
    const old = oldRow ? JSON.parse(oldRow.payload) as ScopeData : null;
    const at = this.store.clock().toISOString();
    const data: ScopeData = { sync: { scope, state: 'current', attemptedAt: at, lastSyncedAt: at, error: null }, events, repositories };
    const same = old !== null
      && old.sync.state === 'current'
      && old.sync.error === null
      && JSON.stringify(old.repositories) === JSON.stringify(repositories)
      && JSON.stringify(this.stripObserved(old.events)) === JSON.stringify(this.stripObserved(events));
    const write = () => this.store.db.prepare('INSERT INTO calendar_github_scopes VALUES(?,?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload').run(id, JSON.stringify(data));
    if (same) withoutDomainBump(this.store.db, write); else write();
  }
  private failed(scope: CalendarGitHubScope, error: string) {
    const id = scopeId(scope);
    const old = this.rows().find(r => scopeId(r.sync.scope) === id);
    const data: ScopeData = { events: old?.events ?? [], repositories: old?.repositories ?? [],
      sync: { scope, state: 'stale', attemptedAt: this.store.clock().toISOString(), lastSyncedAt: old?.sync.lastSyncedAt ?? null, error } };
    const same = old !== undefined && old.sync.state === 'stale' && old.sync.error === error;
    const write = () => this.store.db.prepare('INSERT INTO calendar_github_scopes VALUES(?,?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload').run(id, JSON.stringify(data));
    if (same) withoutDomainBump(this.store.db, write); else write();
  }
  async sync(force = false) {
    if (this.stopped || this.runtime.demo || !this.runtime.config.github) return;
    if (this.inflight) return this.inflight;
    if (!force && this.store.clock().getTime() < this.nextCheck) return;
    this.inflight = this.refresh().finally(() => { this.nextCheck = this.store.clock().getTime() + 60_000; this.inflight = null; });
    return this.inflight;
  }
  private async project(id: string) {
    const events: CalendarEvent[] = [], repos = new Set<string>(), items = new Set<string>();
    let cursor: string | null = null;
    for (let page = 0; page < 100 && !this.stopped; page++) {
      const data = await this.run('gh', ['api', 'graphql', '-f', `query=${CALENDAR_PROJECT_QUERY}`, '-f', `id=${id}`, ...(cursor ? ['-f', `cursor=${cursor}`] : [])]);
      const project = data.data?.node, connection = project?.items;
      if (data.errors?.length || project?.id !== id || !Array.isArray(connection?.nodes) || typeof connection.pageInfo?.hasNextPage !== 'boolean' || !Number.isInteger(connection.totalCount)) throw Error('CALENDAR_GITHUB_PROJECT_INCOMPLETE');
      for (const item of connection.nodes) {
        if (typeof item?.id !== 'string' || !item.id || items.has(item.id) || !Object.hasOwn(item, 'target') || !Object.hasOwn(item, 'start')) throw Error('CALENDAR_GITHUB_PROJECT_INCOMPLETE');
        items.add(item.id);
        if (repository(item.content?.repository?.nameWithOwner)) repos.add(item.content.repository.nameWithOwner.toLowerCase());
        for (const field of [item.target, item.start]) {
          if (field !== null && field !== undefined && typeof field.__typename !== 'string') throw Error('CALENDAR_GITHUB_PROJECT_INCOMPLETE');
          if (field?.__typename === 'ProjectV2ItemFieldDateValue' && (field.field?.dataType !== 'DATE' || typeof field.field.id !== 'string' || field.date !== null && !calendarDay.safeParse(field.date).success)) throw Error('CALENDAR_GITHUB_DATE_INVALID');
        }
        const dates = [item.target, item.start].filter(field => field?.__typename === 'ProjectV2ItemFieldDateValue' && field.date !== null);
        const field = dates[0];
        if (!field) continue;
        if (!calendarDay.safeParse(field.date).success || typeof field.field.id !== 'string') throw Error('CALENDAR_GITHUB_DATE_INVALID');
        const link = typeof item.content?.url === 'string' ? item.content.url : typeof project.url === 'string' ? project.url : null;
        events.push(event({ kind: 'project-date', projectId: id, itemId: item.id, fieldId: field.field.id },
          String(item.content?.title ?? 'GitHub item'), field.date, field === item.target ? field.date : null, link,
          ['CLOSED', 'MERGED'].includes(item.content?.state) ? 'done' : 'planned', this.store.clock().toISOString(), field === item.target ? 'GitHub · Target date' : 'GitHub · Start date'));
      }
      if (!connection.pageInfo.hasNextPage) {
        if (items.size !== connection.totalCount) throw Error('CALENDAR_GITHUB_PROJECT_INCOMPLETE');
        return { events, repositories: [...repos] };
      }
      if (typeof connection.pageInfo.endCursor !== 'string' || connection.pageInfo.endCursor === cursor) throw Error('CALENDAR_GITHUB_PROJECT_INCOMPLETE');
      cursor = connection.pageInfo.endCursor;
    }
    throw Error('CALENDAR_GITHUB_PROJECT_INCOMPLETE');
  }
  private async milestones(repo: string) {
    const events: CalendarEvent[] = [], numbers = new Set<number>();
    for (let page = 1; page <= 100 && !this.stopped; page++) {
      const rows = await this.run('gh', ['api', `repos/${repo}/milestones?state=all&per_page=100&page=${page}`]);
      if (!Array.isArray(rows)) throw Error('CALENDAR_GITHUB_MILESTONES_INCOMPLETE');
      for (const row of rows) {
        if (!Number.isSafeInteger(row.number) || row.number < 1 || numbers.has(row.number)) throw Error('CALENDAR_GITHUB_MILESTONES_INCOMPLETE');
        numbers.add(row.number); if (row.due_on === null) continue;
        if (!calendarStamp.safeParse(row.due_on).success || typeof row.title !== 'string') throw Error('CALENDAR_GITHUB_DATE_INVALID');
        events.push(event({ kind: 'milestone', repository: repo.toLowerCase(), milestoneNumber: row.number }, row.title, row.due_on.slice(0, 10), row.due_on,
          typeof row.html_url === 'string' ? row.html_url : null, row.state === 'closed' ? 'done' : 'planned', this.store.clock().toISOString()));
      }
      if (rows.length < 100) return events;
    }
    throw Error('CALENDAR_GITHUB_MILESTONES_INCOMPLETE');
  }
  private async refresh() {
    const config = this.runtime.config.github!, projects = new Set<string>();
    try {
      const data = this.discover ? await this.discover() : null;
      if (data && (data.stale || data.repositoryCoverage?.projectsComplete === false)) throw Error('CALENDAR_GITHUB_DISCOVERY_FAILED');
      for (const project of data?.projects ?? []) projects.add(project.id);
      if (config.project && !data?.projects?.some(p => p.number === config.project && [
        `https://github.com/orgs/${config.owner}/projects/${config.project}`, `https://github.com/users/${config.owner}/projects/${config.project}`,
      ].some(url => url.toLowerCase() === p.url?.replace(/\/$/, '').toLowerCase()))) {
        const project = await this.run('gh', ['project', 'view', String(config.project), '--owner', config.owner, '--format', 'json']);
        if (typeof project.id !== 'string') throw Error('CALENDAR_GITHUB_DISCOVERY_FAILED'); projects.add(project.id);
      }
    } catch {
      if (!this.stopped) this.store.transaction(() => {
        for (const row of this.rows()) this.failed(row.sync.scope, 'CALENDAR_GITHUB_DISCOVERY_FAILED');
        this.failed({ kind: 'milestones', repository: config.repository.toLowerCase() }, 'CALENDAR_GITHUB_DISCOVERY_FAILED');
      });
      return;
    }
    const repositories = new Set([config.repository.toLowerCase()]);
    for (const id of projects) {
      if (this.stopped) return;
      const scope: CalendarGitHubScope = { kind: 'project', projectId: id };
      try { const data = await this.project(id); if (!this.stopped) this.replace(scope, data.events, data.repositories); }
      catch { if (!this.stopped) this.failed(scope, 'CALENDAR_GITHUB_PROJECT_INCOMPLETE'); }
      for (const repo of this.rows().find(r => scopeId(r.sync.scope) === scopeId(scope))?.repositories ?? []) repositories.add(repo);
    }
    for (const repo of repositories) {
      if (this.stopped) return;
      const scope: CalendarGitHubScope = { kind: 'milestones', repository: repo };
      try { const events = await this.milestones(repo); if (!this.stopped) this.replace(scope, events); }
      catch { if (!this.stopped) this.failed(scope, 'CALENDAR_GITHUB_MILESTONES_INCOMPLETE'); }
    }
    if (!this.stopped) for (const row of this.rows()) {
      const scope = row.sync.scope;
      if (scope.kind === 'project' ? !projects.has(scope.projectId) : !repositories.has(scope.repository)) this.store.db.prepare('DELETE FROM calendar_github_scopes WHERE id=?').run(scopeId(scope));
    }
  }
  async shutdown() { this.stopped = true; await this.inflight; }
}
