import { defaultBoardStatus } from './board-ticket-status';
import { addItem, setStatus, WORK_PROJECT_TITLE, WORK_STATUSES, type Run, type WorkProject } from './github-project-sync';

/**
 * One-time setup of the La Régie work project on GitHub. `readSetup` only sends GET requests and
 * GraphQL queries. `planSetup` is pure. `applySetup` sends the writes of the plan, in order.
 */
export interface SetupIssue { repository: string; number: number; nodeId: string; state: 'open' | 'closed'; title: string }
export interface SetupProject {
  id: string; number: number; url: string; title: string;
  field: { id: string; options: { id: string; name: string }[] } | null;
  repositories: string[];
  /** Issue node id → project item. */
  items: Map<string, { itemId: string; status: string | null }>;
}
export interface SetupState {
  owner: string; ownerId: string; ownerKind: 'user' | 'organization';
  repositories: { name: string; id: string }[];
  project: SetupProject | null;
  issues: SetupIssue[];
}
export type SetupStep =
  | { kind: 'create-project'; title: string }
  | { kind: 'set-options'; from: string[]; to: string[] }
  | { kind: 'link-repository'; repository: string }
  | { kind: 'add-issue'; issue: SetupIssue; status: string }
  | { kind: 'set-status'; issue: SetupIssue; from: string | null; status: string }
  | { kind: 'config'; project: number | null };

const COLORS = ['GRAY', 'BLUE', 'YELLOW', 'ORANGE', 'GREEN'];
const graphql = (run: Run, query: string, vars: Record<string, string | number> = {}) =>
  run('gh', ['api', 'graphql', '-f', `query=${query}`, ...Object.entries(vars).flatMap(([k, v]) => [typeof v === 'number' ? '-F' : '-f', `${k}=${v}`])]);
const ok = (r: any, what: string) => { if (r?.errors?.length) throw Error(`${what}: ${r.errors.map((e: any) => e.message).join('; ')}`); return r.data; };

const PROJECT_BODY = 'id number url title closed fields(first:50){nodes{... on ProjectV2SingleSelectField{id name options{id name}}}} repositories(first:50){nodes{nameWithOwner}}';
const ITEMS = (kind: string) => `query($owner:String!,$number:Int!,$cursor:String){${kind}(login:$owner){projectV2(number:$number){items(first:100,after:$cursor){nodes{id content{... on Issue{id}} status:fieldValueByName(name:"Status"){... on ProjectV2ItemFieldSingleSelectValue{name}}} pageInfo{hasNextPage endCursor}}}}}`;

async function owner(run: Run, login: string): Promise<{ id: string; kind: 'user' | 'organization'; projects: any[] }> {
  for (const kind of ['user', 'organization'] as const) {
    let r: any;
    try { r = await graphql(run, `query($owner:String!){${kind}(login:$owner){id projectsV2(first:100){nodes{number title closed}}}}`, { owner: login }); } catch { continue; }
    const node = r?.data?.[kind];
    if (node?.id) return { id: node.id, kind, projects: node.projectsV2?.nodes ?? [] };
  }
  throw Error(`GitHub owner ${login} is not readable.`);
}

async function readProject(run: Run, kind: string, login: string, number: number): Promise<SetupProject | null> {
  const data = ok(await graphql(run, `query($owner:String!,$number:Int!){${kind}(login:$owner){projectV2(number:$number){${PROJECT_BODY}}}}`, { owner: login, number }), 'Project read');
  const node = data?.[kind]?.projectV2;
  if (!node?.id) return null;
  const field = node.fields?.nodes?.find((f: any) => f?.name === 'Status' && Array.isArray(f.options));
  const items = new Map<string, { itemId: string; status: string | null }>();
  let cursor: string | null = null;
  for (let page = 0; page < 100; page++) {
    const r = ok(await graphql(run, ITEMS(kind), { owner: login, number, ...(cursor ? { cursor } : {}) }), 'Project items read');
    const list = r?.[kind]?.projectV2?.items;
    for (const item of list?.nodes ?? []) if (item?.content?.id) items.set(item.content.id, { itemId: item.id, status: item.status?.name ?? null });
    if (!list?.pageInfo?.hasNextPage) break;
    cursor = list.pageInfo.endCursor;
  }
  return { id: node.id, number: node.number, url: node.url, title: node.title,
    field: field ? { id: field.id, options: field.options.map((o: any) => ({ id: o.id, name: o.name })) } : null,
    repositories: (node.repositories?.nodes ?? []).map((r: any) => r.nameWithOwner), items };
}

/** Reads everything the plan needs. GET requests and GraphQL queries only. */
export async function readSetup(run: Run, input: { owner: string; repositories: string[]; projectNumber?: number; title?: string }): Promise<SetupState> {
  const who = await owner(run, input.owner);
  const title = input.title ?? WORK_PROJECT_TITLE;
  const number = input.projectNumber ?? who.projects.find((p: any) => p?.title === title && !p.closed)?.number;
  const project = typeof number === 'number' ? await readProject(run, who.kind, input.owner, number) : null;
  const repositories: SetupState['repositories'] = [];
  const issues: SetupIssue[] = [];
  for (const repository of input.repositories) {
    const [o, name] = repository.split('/');
    const r = ok(await graphql(run, 'query($owner:String!,$name:String!){repository(owner:$owner,name:$name){id}}', { owner: o, name }), 'Repository read');
    repositories.push({ name: repository, id: r.repository.id });
    for (let page = 1; page <= 100; page++) {
      const rows = await run('gh', ['api', `repos/${repository}/issues?state=all&per_page=100&page=${page}&sort=created&direction=asc`]);
      if (!Array.isArray(rows)) throw Error('Invalid issue list.');
      for (const row of rows) if (!row.pull_request) issues.push({ repository, number: row.number, nodeId: row.node_id, state: row.state === 'closed' ? 'closed' : 'open', title: row.title });
      if (rows.length < 100) break;
    }
  }
  return { owner: input.owner, ownerId: who.id, ownerKind: who.kind, repositories, project, issues };
}

/**
 * The Board lane of an issue: its row for this project, else its row outside any project, else
 * Backlog when open and Done when closed. `rows` maps `${ticketId}\n${projectId}` to the Board status.
 */
export function boardLane(issue: SetupIssue, projectId: string | null, rows: Map<string, string>): string {
  const id = `github:${issue.nodeId}`;
  for (const key of [projectId ? `${id}\n${projectId}` : null, `${id}\n`]) {
    const status = key ? rows.get(key) : undefined;
    if (status && WORK_STATUSES.includes(status)) return status;
  }
  return defaultBoardStatus({ issueState: issue.state });
}

export function planSetup(state: SetupState, rows: Map<string, string>, configured: number | null, title = WORK_PROJECT_TITLE): SetupStep[] {
  const steps: SetupStep[] = [];
  const project = state.project;
  if (!project) steps.push({ kind: 'create-project', title });
  const options = project?.field?.options.map(o => o.name) ?? (project ? [] : ['Todo', 'In Progress', 'Done']);
  const optionsChange = options.join('\n') !== WORK_STATUSES.join('\n');
  if (optionsChange) steps.push({ kind: 'set-options', from: options, to: [...WORK_STATUSES] });
  for (const r of state.repositories) if (!project?.repositories.some(x => x.toLowerCase() === r.name.toLowerCase())) steps.push({ kind: 'link-repository', repository: r.name });
  for (const issue of state.issues) {
    const lane = boardLane(issue, project?.id ?? null, rows);
    const item = project?.items.get(issue.nodeId);
    if (!item) { steps.push({ kind: 'add-issue', issue, status: lane }); continue; }
    // An item that already has a lane keeps it: GitHub wins. Only an empty or removed status is set.
    if (!item.status || !WORK_STATUSES.includes(item.status)) steps.push({ kind: 'set-status', issue, from: item.status, status: lane });
  }
  if (configured !== (project?.number ?? null) || !project) steps.push({ kind: 'config', project: project?.number ?? null });
  return steps;
}

export function describeSetup(state: SetupState, steps: SetupStep[]): string {
  const lines = [`Owner: ${state.owner} (${state.ownerKind})`,
    `Project: ${state.project ? `#${state.project.number} "${state.project.title}" ${state.project.url}` : 'none yet'}`,
    `Repositories: ${state.repositories.map(r => r.name).join(', ')}`,
    `Issues: ${state.issues.length} (${state.issues.filter(i => i.state === 'open').length} open, ${state.issues.filter(i => i.state === 'closed').length} closed)`, '', 'Plan:'];
  if (!steps.length) lines.push('  Nothing to do. The project is in sync.');
  const counts = new Map<string, number>();
  for (const step of steps) {
    if (step.kind === 'create-project') lines.push(`  create private project "${step.title}" for ${state.owner}`);
    if (step.kind === 'set-options') lines.push(`  set Status options: [${step.from.join(', ')}] -> [${step.to.join(', ')}]`);
    if (step.kind === 'link-repository') lines.push(`  link repository ${step.repository}`);
    if (step.kind === 'add-issue' || step.kind === 'set-status') {
      const key = `${step.kind === 'add-issue' ? 'add issue' : 'set status'} -> ${step.status}`;
      counts.set(key, (counts.get(key) ?? 0) + 1);
      lines.push(`  ${step.kind === 'add-issue' ? 'add' : 'set'} ${step.issue.repository}#${step.issue.number} (${step.issue.state}) -> ${step.status}${step.kind === 'set-status' ? ` (was ${step.from ?? 'empty'})` : ''}`);
    }
    if (step.kind === 'config') lines.push(`  write config.json github.project = ${step.project ?? '<number of the new project>'}`);
  }
  if (counts.size) lines.push('', 'Totals:', ...[...counts].map(([k, n]) => `  ${k}: ${n}`));
  return lines.join('\n');
}

const literal = (value: string) => JSON.stringify(value);

/** Sends the writes of the plan, in order. Returns the project number for the config step. */
export async function applySetup(run: Run, state: SetupState, steps: SetupStep[], log: (line: string) => void = () => undefined): Promise<number> {
  let project = state.project;
  const reread = async (number: number) => {
    project = await readProject(run, state.ownerKind, state.owner, number);
    if (!project) throw Error('The project is not readable after its creation.');
  };
  for (const step of steps) {
    if (step.kind === 'create-project') {
      const data = ok(await graphql(run, 'mutation($owner:ID!,$title:String!){createProjectV2(input:{ownerId:$owner,title:$title}){projectV2{id number url}}}', { owner: state.ownerId, title: step.title }), 'Project creation');
      const number = data?.createProjectV2?.projectV2?.number;
      if (typeof number !== 'number') throw Error('GitHub did not return the new project.');
      await reread(number);
      log(`created project #${number} ${project!.url}`);
    }
    if (!project) throw Error('No project.');
    const p: SetupProject = project;
    if (step.kind === 'set-options') {
      if (!p.field) throw Error('The project has no Status field.');
      // Keep the id of an option whose name stays, so items keep their value.
      const options = WORK_STATUSES.map((name, i) => {
        const id = p.field!.options.find(o => o.name === name)?.id;
        return `{${id ? `id:${literal(id)},` : ''}name:${literal(name)},color:${COLORS[i] ?? 'GRAY'},description:""}`;
      }).join(',');
      ok(await graphql(run, `mutation($field:ID!){updateProjectV2Field(input:{fieldId:$field,singleSelectOptions:[${options}]}){projectV2Field{... on ProjectV2SingleSelectField{id}}}}`, { field: p.field.id }), 'Status options');
      await reread(p.number);
      log(`set Status options: ${WORK_STATUSES.join(', ')}`);
    }
    if (step.kind === 'link-repository') {
      const repositoryId = state.repositories.find(r => r.name === step.repository)!.id;
      ok(await graphql(run, 'mutation($project:ID!,$repo:ID!){linkProjectV2ToRepository(input:{projectId:$project,repositoryId:$repo}){repository{id}}}', { project: p.id, repo: repositoryId }), 'Repository link');
      log(`linked ${step.repository}`);
    }
    if (step.kind === 'add-issue' || step.kind === 'set-status') {
      if (!p.field) throw Error('The project has no Status field.');
      const work: WorkProject = { id: p.id, url: p.url, fieldId: p.field.id, options: p.field.options };
      const itemId = step.kind === 'add-issue' ? await addItem(run, p.id, step.issue.nodeId) : p.items.get(step.issue.nodeId)!.itemId;
      await setStatus(run, work, itemId, step.status);
      log(`${step.kind === 'add-issue' ? 'added' : 'set'} ${step.issue.repository}#${step.issue.number} -> ${step.status}`);
    }
  }
  if (!project) throw Error('No project.');
  return (project as SetupProject).number;
}
