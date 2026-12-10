// A stateful fake of the `gh` commands the Board sends: issues, one user's Projects v2, items and Status.
// Tests never reach the real GitHub API.
export interface FakeIssue { number: number; nodeId: string; title: string; state: 'open' | 'closed'; body: string; /** #364: GitHub's state_reason of the last close. */ stateReason?: string | null }
export interface FakeProject { id: string; number: number; title: string; url: string; closed: boolean; fieldId: string;
  options: { id: string; name: string }[]; repositories: string[]; items: { id: string; content: string; option: string | null }[] }

export class FakeGithub {
  issues: FakeIssue[] = [];
  projects: FakeProject[] = [];
  /** Every call: method and a short label. */
  calls: { write: boolean; label: string }[] = [];
  failWrites = false;
  /** #374: issue comments, as GitHub keeps them. */
  comments: { id: number; number: number; body: string }[] = [];
  private seq = 0;
  constructor(readonly owner = 'tester', readonly repository = 'tester/board') {}
  issue(number: number, state: 'open' | 'closed' = 'open', title = `Issue ${number}`, body = ''): FakeIssue {
    const issue: FakeIssue = { number, nodeId: `I_${number}`, title, state, body }; this.issues.push(issue); return issue;
  }
  project(title = 'La Régie', statuses = ['Backlog', 'To do', 'In progress', 'To validate', 'Done']): FakeProject {
    const number = this.projects.length + 1;
    const project: FakeProject = { id: `PVT_${number}`, number, title, url: `https://github.com/users/${this.owner}/projects/${number}`, closed: false,
      fieldId: `FIELD_${number}`, options: statuses.map((name, i) => ({ id: `OPT_${number}_${i}_${this.seq++}`, name })), repositories: [], items: [] };
    this.projects.push(project); return project;
  }
  /** Adds an issue to a project with a status, as someone would on GitHub. */
  member(project: FakeProject, issue: FakeIssue, status: string | null) {
    const item = { id: `ITEM_${this.seq++}`, content: issue.nodeId, option: status ? project.options.find(o => o.name === status)!.id : null };
    project.items.push(item); return item;
  }
  status(project: FakeProject, issue: FakeIssue): string | null {
    const item = project.items.find(i => i.content === issue.nodeId);
    return item ? project.options.find(o => o.id === item.option)?.name ?? null : null;
  }
  setStatusOnGithub(project: FakeProject, issue: FakeIssue, status: string) {
    project.items.find(i => i.content === issue.nodeId)!.option = project.options.find(o => o.name === status)!.id;
  }
  writes() { return this.calls.filter(c => c.write); }

  run = async (command: string, args: string[]): Promise<any> => {
    if (command !== 'gh') throw Error(`Unexpected command ${command}`);
    const value = (name: string) => args.find(a => a.startsWith(`${name}=`))?.slice(name.length + 1);
    const flag = (name: string) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
    if (args[0] === 'project' && args[1] === 'item-edit') {
      this.calls.push({ write: true, label: 'item-edit' });
      if (this.failWrites) throw Error('GitHub write failed');
      const project = this.projects.find(p => p.id === flag('--project-id'))!;
      project.items.find(i => i.id === flag('--id'))!.option = flag('--single-select-option-id')!;
      return {};
    }
    if (args[0] !== 'api') throw Error('Unexpected gh call');
    if (args[1] !== 'graphql') {
      const method = flag('-X') ?? 'GET';
      const path = args.find(a => a.startsWith('repos/'))!;
      if (method === 'GET' && /\/issues\?/.test(path)) {
        this.calls.push({ write: false, label: 'issues' });
        const page = Number(/[?&]page=(\d+)/.exec(path)![1]);
        return page > 1 ? [] : this.issues.map(i => ({ node_id: i.nodeId, number: i.number, title: i.title, body: i.body, state: i.state,
          html_url: `https://github.com/${this.repository}/issues/${i.number}`, updated_at: '2026-11-15T10:00:00Z', labels: [], assignees: [] }));
      }
      const list = /issues\/(\d+)\/comments(?:\?.*page=(\d+).*)?$/.exec(path);
      if (list) {
        const number = Number(list[1]);
        if (method === 'GET') {
          this.calls.push({ write: false, label: `comments ${number}` });
          return Number(list[2] ?? 1) > 1 ? [] : this.comments.filter(c => c.number === number).map(c => ({ id: c.id, body: c.body }));
        }
        if (method === 'POST') {
          this.calls.push({ write: true, label: `comment ${number}` });
          if (this.failWrites) throw Error('GitHub write failed');
          const comment = { id: 9000 + this.seq++, number, body: value('body')! };
          this.comments.push(comment);
          return { id: comment.id };
        }
      }
      const edit = /issues\/comments\/(\d+)$/.exec(path);
      if (edit && method === 'PATCH') {
        this.calls.push({ write: true, label: `comment edit ${edit[1]}` });
        if (this.failWrites) throw Error('GitHub write failed');
        const comment = this.comments.find(c => c.id === Number(edit[1]))!;
        comment.body = value('body')!;
        return { id: comment.id };
      }
      const m = /issues\/(\d+)$/.exec(path);
      if (method === 'GET' && m) {
        this.calls.push({ write: false, label: `issue ${m[1]}` });
        const issue = this.issues.find(i => i.number === Number(m[1]))!;
        return { number: issue.number, title: issue.title, body: issue.body || null, state: issue.state, updated_at: '2026-11-15T10:00:00Z' };
      }
      if (method === 'PATCH' && m) {
        const changed = ['state', 'title', 'body'].filter(name => value(name) !== undefined);
        this.calls.push({ write: true, label: `issue ${m[1]} ${changed.map(name => name === 'state' ? value('state') : name).join(' ')}` });
        if (this.failWrites) throw Error('GitHub write failed');
        const issue = this.issues.find(i => i.number === Number(m[1]))!;
        if (value('state') !== undefined) issue.state = value('state') as 'open' | 'closed';
        // #364: why GitHub closed it (completed or not_planned); a reopen clears it.
        if (value('state') !== undefined) issue.stateReason = value('state') === 'closed' ? value('state_reason') ?? null : null;
        if (value('title') !== undefined) issue.title = value('title')!;
        if (value('body') !== undefined) issue.body = value('body')!;
        return { number: issue.number, state: issue.state, title: issue.title, body: issue.body, updated_at: '2026-11-15T11:00:00Z' };
      }
      throw Error(`Unexpected REST call ${method} ${path}`);
    }
    const query = value('query')!;
    const write = /^\s*mutation/.test(query);
    this.calls.push({ write, label: query.slice(0, 60) });
    if (write && this.failWrites) throw Error('GitHub write failed');
    const projectByNumber = () => this.projects.find(p => p.number === Number(value('number')));
    const fields = (p: FakeProject) => ({ nodes: [{ id: p.fieldId, name: 'Status', options: p.options }] });
    if (query.includes('projectItems(')) {
      return { data: { repository: { issues: { nodes: this.issues.map(issue => {
        const nodes = this.projects.flatMap(p => p.items.filter(i => i.content === issue.nodeId).map(item => ({ id: item.id,
          project: { id: p.id, number: p.number, title: p.title, url: p.url }, status: item.option ? { name: p.options.find(o => o.id === item.option)?.name } : null })));
        return { id: issue.nodeId, projectItems: { totalCount: nodes.length, nodes } };
      }), pageInfo: { hasNextPage: false, endCursor: null } } } } };
    }
    if (query.includes('nodes(ids:$ids)')) {
      const ids = args.filter(a => a.startsWith('ids[]=')).map(a => a.slice(6));
      return { data: { nodes: this.projects.filter(p => ids.includes(p.id)).map(p => ({ id: p.id, fields: fields(p) })) } };
    }
    if (query.includes('on ProjectV2Item{id status')) {
      const id = value('id');
      for (const p of this.projects) { const item = p.items.find(i => i.id === id); if (item) return { data: { node: { id, status: item.option ? { name: p.options.find(o => o.id === item.option)?.name } : null } } }; }
      return { data: { node: null } };
    }
    if (query.includes('organization(login')) return { data: { organization: null }, errors: [{ message: 'Not an organization' }] };
    if (query.includes('projectsV2(first:100)')) return { data: { user: { id: 'U_owner', projectsV2: { nodes: this.projects.map(p => ({ number: p.number, title: p.title, closed: p.closed })) } } } };
    if (query.includes('items(first:100')) {
      const p = projectByNumber()!;
      return { data: { user: { projectV2: { items: { nodes: p.items.map(i => ({ id: i.id, content: { id: i.content }, status: i.option ? { name: p.options.find(o => o.id === i.option)?.name } : null })), pageInfo: { hasNextPage: false } } } } } };
    }
    if (query.includes('user(login:$owner){projectV2(number:$number)')) {
      const p = projectByNumber();
      return { data: { user: { projectV2: p ? { id: p.id, number: p.number, url: p.url, title: p.title, closed: p.closed, fields: fields(p),
        repositories: { nodes: p.repositories.map(nameWithOwner => ({ nameWithOwner })) } } : null } } };
    }
    if (query.includes('repository(owner:$owner,name:$name){id}')) return { data: { repository: { id: 'R_repo' } } };
    if (query.includes('createProjectV2')) { const p = this.project(value('title')!, ['Todo', 'In Progress', 'Done']); return { data: { createProjectV2: { projectV2: { id: p.id, number: p.number, url: p.url } } } }; }
    if (query.includes('updateProjectV2Field')) {
      const p = this.projects.find(x => x.fieldId === value('field'))!;
      const ids = [...query.matchAll(/\{(?:id:"([^"]+)",)?name:"([^"]+)"/g)].map(m => ({ id: m[1], name: m[2] }));
      p.options = ids.map(o => ({ id: o.id ?? `OPT_${p.number}_${o.name}_${this.seq++}`, name: o.name }));
      for (const item of p.items) if (!p.options.some(o => o.id === item.option)) item.option = null;
      return { data: { updateProjectV2Field: { projectV2Field: { id: p.fieldId } } } };
    }
    if (query.includes('linkProjectV2ToRepository')) { this.projects.find(p => p.id === value('project'))!.repositories.push(this.repository); return { data: { linkProjectV2ToRepository: { repository: { id: 'R_repo' } } } }; }
    if (query.includes('addProjectV2ItemById')) {
      const p = this.projects.find(x => x.id === value('project'))!;
      const existing = p.items.find(i => i.content === value('content'));
      const item = existing ?? { id: `ITEM_${this.seq++}`, content: value('content')!, option: null };
      if (!existing) p.items.push(item);
      return { data: { addProjectV2ItemById: { item: { id: item.id } } } };
    }
    if (query.includes('updateProjectV2ItemFieldValue')) {
      const p = this.projects.find(x => x.id === value('project'))!;
      p.items.find(i => i.id === value('item'))!.option = value('option')!;
      return { data: { updateProjectV2ItemFieldValue: { projectV2Item: { id: value('item') } } } };
    }
    throw Error(`Unexpected GraphQL query ${query.slice(0, 80)}`);
  };
}
