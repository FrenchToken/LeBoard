import type { DatabaseSync } from 'node:sqlite';
import type { CloseReason, Ticket } from '../shared/contracts';
import { LOCAL_STATUSES } from '../shared/work-projects';
import { repositoryState } from '../shared/ticket-repositories';
import type { BoardStatusRow } from './board-ticket-status';
import { defaultBoardStatus } from './board-ticket-status';
import type { GithubData } from './github';
import { safeError } from './commands';

/**
 * Keeps the La Régie work project on GitHub in step with the Board.
 *
 * The work project is a GitHub Project v2 whose Status options are the Board lanes. Every issue of the
 * configured repositories is an item of it. The Board move path (PR 232) writes the Status; this module
 * adds the rules that PR 232 has no place for:
 * - a new issue on GitHub joins the project in its Board lane (Backlog when open, Done when closed);
 * - Board → Done closes the issue; a Board move out of Done reopens it;
 * - GitHub closes an issue → Done; GitHub reopens an issue → Backlog;
 * - a Status set to Done on GitHub closes the issue; a Status moved out of Done reopens it.
 *
 * The pass runs after each complete GitHub read. It compares each item with the last pair (issue state,
 * Status) it saw. Only one side changed: the other side follows. Both changed: nothing to do.
 */
export const WORK_PROJECT_TITLE = 'La Régie';
export const DONE = 'Done';
export const BACKLOG = 'Backlog';
/** The Board lanes, in order: the Status options of the work project. */
export const WORK_STATUSES = LOCAL_STATUSES;
/** At most this many GitHub writes per pass; the rest waits for the next pass. */
export const MAX_WRITES_PER_PASS = 40;

export type Run = (command: string, args: string[]) => Promise<any>;
export interface WorkProjectRef { owner: string; number: number }
export interface WorkProject { id: string; url: string; fieldId: string; options: { id: string; name: string }[] }

export const ADD_ITEM = 'mutation($project:ID!,$content:ID!){addProjectV2ItemById(input:{projectId:$project,contentId:$content}){item{id}}}';
export const SET_STATUS = 'mutation($project:ID!,$item:ID!,$field:ID!,$option:String!){updateProjectV2ItemFieldValue(input:{projectId:$project,itemId:$item,fieldId:$field,value:{singleSelectOptionId:$option}}){projectV2Item{id}}}';
const PROJECT_FIELDS = 'id url title closed fields(first:50){nodes{... on ProjectV2SingleSelectField{id name options{id name}}}}';
export const USER_PROJECT = `query($owner:String!,$number:Int!){user(login:$owner){projectV2(number:$number){${PROJECT_FIELDS}}}}`;
export const ORG_PROJECT = `query($owner:String!,$number:Int!){organization(login:$owner){projectV2(number:$number){${PROJECT_FIELDS}}}}`;

export const projectUrlMatches = (url: string, ref: WorkProjectRef) =>
  ['users', 'orgs'].some(kind => `https://github.com/${kind}/${ref.owner}/projects/${ref.number}`.toLowerCase() === url.toLowerCase());

function statusField(node: any): { id: string; options: { id: string; name: string }[] } | null {
  const field = node?.fields?.nodes?.find((f: any) => f?.name === 'Status' && Array.isArray(f.options));
  return field ? { id: field.id, options: field.options.map((o: any) => ({ id: o.id, name: o.name })) } : null;
}

/** Reads the work project by owner and number (GET only). Null when it does not exist or has no Status field. */
export async function readWorkProject(run: Run, ref: WorkProjectRef): Promise<WorkProject | null> {
  for (const [query, key] of [[USER_PROJECT, 'user'], [ORG_PROJECT, 'organization']] as const) {
    let response: any;
    try { response = await run('gh', ['api', 'graphql', '-f', `query=${query}`, '-f', `owner=${ref.owner}`, '-F', `number=${ref.number}`]); }
    catch { continue; }
    const node = response?.data?.[key]?.projectV2;
    const field = statusField(node);
    if (node?.id && field) return { id: node.id, url: node.url, fieldId: field.id, options: field.options };
  }
  return null;
}

export async function addItem(run: Run, projectId: string, contentId: string): Promise<string> {
  const r = await run('gh', ['api', 'graphql', '-f', `query=${ADD_ITEM}`, '-f', `project=${projectId}`, '-f', `content=${contentId}`]);
  const id = r?.data?.addProjectV2ItemById?.item?.id;
  if (r?.errors?.length || typeof id !== 'string') throw Error('GitHub did not add the issue to the project.');
  return id;
}
export async function setStatus(run: Run, project: WorkProject, itemId: string, status: string): Promise<void> {
  const option = project.options.find(o => o.name === status);
  if (!option) throw Error(`The work project has no status ${status}.`);
  const r = await run('gh', ['api', 'graphql', '-f', `query=${SET_STATUS}`, '-f', `project=${project.id}`, '-f', `item=${itemId}`,
    '-f', `field=${project.fieldId}`, '-f', `option=${option.id}`]);
  if (r?.errors?.length) throw Error('GitHub did not set the status.');
}
/** Closes (as completed, or #364 as not planned) or reopens one issue. */
export async function setIssueState(run: Run, repository: string, number: number, state: 'open' | 'closed', reason: CloseReason = 'completed'): Promise<void> {
  await run('gh', ['api', '-X', 'PATCH', `repos/${repository}/issues/${number}`, '-f', `state=${state}`,
    ...(state === 'closed' ? ['-f', `state_reason=${reason}`] : [])]);
}

export interface SyncPassResult { added: number; statuses: number; closed: number; reopened: number; failures: string[]; skipped: string | null }

export class GithubProjectSync {
  private project: WorkProject | null = null;
  private running: Promise<SyncPassResult> | null = null;
  constructor(private db: DatabaseSync, private run: () => Run, private ref: () => WorkProjectRef | null,
    private boardRows: () => BoardStatusRow[], private forgetLocal: (ticketId: string) => void,
    private now: () => Date = () => new Date()) {
    db.exec(`CREATE TABLE IF NOT EXISTS github_project_seen(ticket_id TEXT PRIMARY KEY, issue_state TEXT NOT NULL,
      status TEXT NOT NULL, seen_at TEXT NOT NULL)`);
    // #364: the reason of the Board's last move into Done, until the ticket leaves Done.
    db.exec(`CREATE TABLE IF NOT EXISTS github_close_reason(ticket_id TEXT PRIMARY KEY, reason TEXT NOT NULL, at TEXT NOT NULL)`);
  }
  /**
   * #364: a Board move into Done records why (Close or Close as not planned); a move out of Done forgets it. Every
   * close the sync writes for that ticket reads it, so a close retried by a later pass keeps the same reason.
   */
  rememberCloseReason(ticketId: string, reason: CloseReason | null) {
    if (reason) this.db.prepare('INSERT OR REPLACE INTO github_close_reason VALUES(?,?,?)').run(ticketId, reason, this.now().toISOString());
    else this.db.prepare('DELETE FROM github_close_reason WHERE ticket_id=?').run(ticketId);
  }
  closeReason(ticketId: string): CloseReason {
    const row = this.db.prepare('SELECT reason FROM github_close_reason WHERE ticket_id=?').get(ticketId) as { reason?: string } | undefined;
    return row?.reason === 'not_planned' ? 'not_planned' : 'completed';
  }
  /** The configured work project as last read. Null before the first pass or without a configured project. */
  workProjectId(): string | null { return this.ref() ? this.project?.id ?? null : null; }
  private seen(ticketId: string): { issueState: string; status: string } | null {
    const row = this.db.prepare('SELECT issue_state, status FROM github_project_seen WHERE ticket_id=?').get(ticketId) as any;
    return row ? { issueState: row.issue_state, status: row.status } : null;
  }
  private see(ticketId: string, issueState: string, status: string) {
    this.db.prepare('INSERT OR REPLACE INTO github_project_seen VALUES(?,?,?,?)').run(ticketId, issueState, status, this.now().toISOString());
  }
  private async workProject(data: GithubData): Promise<WorkProject | null> {
    const ref = this.ref();
    if (!ref) return null;
    // The project and its Status field come from the regular read once any issue is a member.
    const known = data.projects?.find(p => projectUrlMatches(p.url, ref) && p.available);
    const field = known && data.statusFields?.find(f => f.projectId === known.id);
    if (known && field) return (this.project = { id: known.id, url: known.url, fieldId: field.fieldId, options: field.options });
    if (this.project && projectUrlMatches(this.project.url, ref)) return this.project;
    return (this.project = await readWorkProject(this.run(), ref));
  }

  /** One pass, never two at once. A pass that is already running is shared. */
  pass(data: GithubData): Promise<SyncPassResult> {
    if (!this.running) this.running = this.passOnce(data).finally(() => { this.running = null; });
    return this.running;
  }
  private async passOnce(data: GithubData): Promise<SyncPassResult> {
    const result: SyncPassResult = { added: 0, statuses: 0, closed: 0, reopened: 0, failures: [], skipped: null };
    if (data.stale) return { ...result, skipped: 'The GitHub read is stale.' };
    const project = await this.workProject(data).catch(() => null);
    if (!project) return { ...result, skipped: this.ref() ? 'The work project is not readable.' : 'No work project is configured.' };
    const run = this.run();
    const rows = this.boardRows();
    const row = (ticketId: string, projectId: string) => rows.find(r => r.ticketId === ticketId && r.projectId === projectId);
    let writes = 0;
    const write = async (label: string, action: () => Promise<void>): Promise<boolean> => {
      writes++;
      try { await action(); return true; } catch (error) { result.failures.push(`${label}: ${safeError(error)}`); return false; }
    };
    for (const ticket of data.tickets) {
      if (writes >= MAX_WRITES_PER_PASS) break;
      if (ticket.source !== 'github' || ticket.number === null || !ticket.repository || !ticket.externalId) continue;
      if (ticket.issueState !== 'open' && ticket.issueState !== 'closed') continue;
      const coverage = repositoryState(data, ticket);
      if (coverage.stale || !coverage.complete || !coverage.projectsComplete) continue;
      const member = ticket.projects?.find(p => p.projectId === project.id);
      if (!member) {
        // A new issue, or one from before the project: it joins in its Board lane.
        const local = row(ticket.id, '');
        const lane = local && WORK_STATUSES.includes(local.status) ? local.status : defaultBoardStatus(ticket);
        let itemId = '';
        if (!await write(`#${ticket.number} add`, async () => { itemId = await addItem(run, project.id, ticket.externalId!); })) continue;
        result.added++;
        if (!await write(`#${ticket.number} status`, () => setStatus(run, project, itemId, lane))) continue;
        result.statuses++;
        // The Board lane wins: a lane of Done closes the issue, a lane chosen out of Done reopens it.
        let state = ticket.issueState;
        const next = lane === DONE && state === 'open' ? 'closed' : local && lane !== DONE && state === 'closed' ? 'open' : null;
        if (next && await write(`#${ticket.number} ${next === 'closed' ? 'close' : 'reopen'}`, () => setIssueState(run, ticket.repository!, ticket.number!, next, this.closeReason(ticket.id)))) {
          if (next === 'closed') result.closed++; else result.reopened++;
          state = next;
        }
        this.see(ticket.id, state, lane);
        continue;
      }
      if (row(ticket.id, '')) this.forgetLocal(ticket.id);
      const board = row(ticket.id, project.id);
      // A Board move still on its way to GitHub: the move path owns this item until GitHub shows it.
      if (board && board.fromStatus === member.status && board.status !== member.status) continue;
      const before = this.seen(ticket.id);
      let state = ticket.issueState, status = member.status;
      const issueChanged = before ? before.issueState !== state : false;
      const statusChanged = before ? before.status !== status : false;
      const reopenedOnProject = before !== null && statusChanged && !issueChanged && before.status === DONE && status !== DONE && state === 'closed';
      const closedOnProject = before !== null && statusChanged && !issueChanged && status === DONE && state === 'open';
      if (reopenedOnProject || closedOnProject) {
        const next = closedOnProject ? 'closed' : 'open';
        if (await write(`#${ticket.number} ${next === 'closed' ? 'close' : 'reopen'}`, () => setIssueState(run, ticket.repository!, ticket.number!, next, this.closeReason(ticket.id)))) {
          if (next === 'closed') result.closed++; else result.reopened++;
          state = next;
        } else continue;
      } else if (state === 'closed' && status !== DONE) {
        // Reconcile any closed GitHub issue whose project card is still non-Done (including first sight,
        // simultaneous issue+lane change between polls, or previously drifted github_project_seen rows).
        if (await write(`#${ticket.number} status`, () => setStatus(run, project, member.itemId, DONE))) { result.statuses++; status = DONE; }
        else continue;
      } else if (before && issueChanged && !statusChanged && state === 'open' && status === DONE) {
        if (await write(`#${ticket.number} status`, () => setStatus(run, project, member.itemId, BACKLOG))) { result.statuses++; status = BACKLOG; }
        else continue;
      }
      this.see(ticket.id, state, status);
    }
    return result;
  }

  /**
   * After a Board move: Done closes the issue, leaving Done reopens it. Only for the work project, or for an
   * issue outside every project (projectId ''). Called once the Status write is confirmed.
   */
  async afterBoardMove(ticket: Ticket, projectId: string, from: string, to: string): Promise<void> {
    if (projectId && projectId !== this.workProjectId()) return;
    if (ticket.source !== 'github' || ticket.number === null || !ticket.repository) return;
    const next = to === DONE && ticket.issueState === 'open' ? 'closed' : from === DONE && to !== DONE && ticket.issueState === 'closed' ? 'open' : null;
    if (!next) return;
    await setIssueState(this.run(), ticket.repository, ticket.number, next, this.closeReason(ticket.id));
    if (projectId) this.see(ticket.id, next, to);
  }
}
