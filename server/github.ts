import type { WorkDeviation } from '../shared/work';
import { appendDeviationBody } from './work-deviations';
import { readFile, writeFile, rename } from 'node:fs/promises';
import { join } from 'node:path';
import type { Ticket, TicketMove, TicketProject, WorkspaceSnapshot } from '../shared/contracts';
import type { Runtime } from './config';
import { configuredRepositories } from './config';
import { repositoryState } from '../shared/ticket-repositories';
import { runJson, safeError } from './commands';
import {ticketPrFacts} from './github-work-reconcile';

export interface GithubData {
  project: { title: string; url: string | null; repository: string | null };
  tickets: Ticket[];
  statuses: string[];
  fetchedAt: string;
  stale: boolean;
  lastSyncedAt?: string | null;
  sync?: WorkspaceSnapshot['githubSync'];
  warning?: string;
  projects?: TicketProject[];
  repositoryCoverage?: WorkspaceSnapshot['repositoryCoverage'];
  repositories?: WorkspaceSnapshot['repositories'];
  statusFields?: StatusField[];
  statusField?: { projectId: string; fieldId: string; options: { id: string; name: string }[] };
}

export function mapProjectItems(items: any[]): Ticket[] {
  return items.filter(item => item?.content?.type === 'Issue' || item?.content?.type === 'DraftIssue').map(item => {
    const content = item.content;
    return {
      id: `github:${item.id}`,
      externalId: item.id,
      number: typeof content.number === 'number' ? content.number : null,
      title: String(item.title ?? content.title ?? 'Sans titre'),
      body: String(content.body ?? ''),
      status: typeof item.status === 'string' && item.status ? item.status : 'Sans statut',
      source: 'github',
      url: typeof content.url === 'string' ? content.url : null,
      repository: typeof content.repository === 'string' ? content.repository : null,
      labels: Array.isArray(item.labels) ? item.labels.filter((v: unknown) => typeof v === 'string') : [],
      assignees: Array.isArray(item.assignees) ? item.assignees.filter((v: unknown) => typeof v === 'string') : [],
      updatedAt: typeof content.updatedAt === 'string' ? content.updatedAt : null,
      threadIds: [],
    } satisfies Ticket;
  });
}

interface StatusField { projectId: string; fieldId: string; options: { id: string; name: string }[] }
const PROJECT_QUERY = `query($owner:String!,$repo:String!,$cursor:String){repository(owner:$owner,name:$repo){issues(first:100,after:$cursor){nodes{id projectItems(first:20,includeArchived:true){totalCount nodes{id project{id number title url} status:fieldValueByName(name:"Status"){... on ProjectV2ItemFieldSingleSelectValue{name}} statut:fieldValueByName(name:"Statut"){... on ProjectV2ItemFieldSingleSelectValue{name}}}}}pageInfo{hasNextPage endCursor}}}}`;
const ITEM_QUERY = `query($id:ID!){node(id:$id){... on ProjectV2Item{id status:fieldValueByName(name:"Status"){... on ProjectV2ItemFieldSingleSelectValue{name}} statut:fieldValueByName(name:"Statut"){... on ProjectV2ItemFieldSingleSelectValue{name}}}}}`;
const FIELDS_QUERY = `query($ids:[ID!]!){nodes(ids:$ids){... on ProjectV2{id fields(first:50){nodes{... on ProjectV2SingleSelectField{id name options{id name}}}}}}}`;
export const GITHUB_SYNC_MS = 30_000;
const stringList=(v:unknown)=>Array.isArray(v)&&v.every(x=>typeof x==='string');
/** A persisted read can be used before revalidation only when its render-critical fields are intact. */
function usableCache(v:any):v is GithubData{
  return Boolean(v&&typeof v.project?.title==='string'&&Array.isArray(v.tickets)&&stringList(v.statuses)&&typeof v.stale==='boolean'&&Number.isFinite(Date.parse(v.fetchedAt))
    &&v.tickets.every((t:any)=>t&&typeof t.id==='string'&&typeof t.title==='string'&&typeof t.status==='string'&&typeof t.body==='string'&&stringList(t.labels)&&stringList(t.assignees)
      &&(!t.projects||Array.isArray(t.projects)&&t.projects.every((p:any)=>typeof p.projectId==='string'&&typeof p.itemId==='string'&&typeof p.status==='string')))
    &&(!v.projects||Array.isArray(v.projects)&&v.projects.every((p:any)=>typeof p.id==='string'&&typeof p.title==='string'&&stringList(p.statuses)&&typeof p.available==='boolean'))
    &&(!v.repositories||Array.isArray(v.repositories)&&v.repositories.every((r:any)=>typeof r.repository==='string'&&typeof r.url==='string'&&typeof r.stale==='boolean'&&typeof r.complete==='boolean'&&typeof r.projectsComplete==='boolean'&&typeof r.total==='number'&&typeof r.fetchedAt==='string'&&(r.syncedAt===null||typeof r.syncedAt==='string')&&(r.warning===null||typeof r.warning==='string'))));
}

export class GithubSource {
  private cache: GithubData | null = null;
  private inflight: Promise<GithubData> | null = null;
  private checkedAt: string | null = null;
  private nextCheckAt = 0;
  private checks = new Map<string, { failures: number; nextAt: number }>();
  private started = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private moves: Promise<unknown> = Promise.resolve();
  /** Item statuses observed after a move; a full read that started earlier must not undo them. */
  private observed=new Map<string,{ticketId:string;projectId:string;status:string;at:number}>();
  private diskWrite:Promise<unknown>=Promise.resolve();
  private diskRead: Promise<void> | null = null;
  /** Runs after each fresh read, in the background (the work project sync pass). It never delays the read. */
  afterRead:((data:GithubData)=>Promise<unknown>)|null=null;
  constructor(private runtime: Runtime, private run: typeof runJson = runJson, private now = () => Date.now()) {}
  /** The command runner of this source, for writes that belong to the same GitHub connection. */
  runner(){return this.run;}
  /** One source loop per local server, including while all browser tabs are closed. */
  start() {
    if (this.started || this.runtime.demo || !this.runtime.config.github) return;
    this.started = true;
    this.schedule();
  }
  stop() { this.started = false; clearTimeout(this.timer); }
  private schedule() {
    clearTimeout(this.timer);
    if (!this.started) return;
    this.timer = setTimeout(() => { void this.get().catch(() => undefined).finally(() => this.schedule()); }, Math.max(0, this.nextCheckAt - this.now()));
    this.timer.unref();
  }
  private withSync(data: GithubData): GithubData {
    return { ...data, sync: {
      intervalMs: GITHUB_SYNC_MS, checkedAt: this.checkedAt,
      syncedAt: data.lastSyncedAt ?? null,
      nextCheckAt: this.nextCheckAt ? new Date(this.nextCheckAt).toISOString() : null,
    } };
  }
  get lastFetchedAt(): string { return this.cache?.fetchedAt ?? ''; }
  async get(refresh = false): Promise<GithubData> {
    if (this.inflight) return this.inflight;
    if (!refresh && this.cache && this.now() < this.nextCheckAt) return this.withSync(this.cache);
    this.inflight = this.fetch(refresh).then(data => {
      this.nextCheckAt = Math.min(...[...this.checks.values()].map(check => check.nextAt));
      if (!Number.isFinite(this.nextCheckAt)) this.nextCheckAt = this.now() + GITHUB_SYNC_MS;
      if (this.afterRead) void this.afterRead(data).catch(() => undefined);
      return this.withSync(data);
    }, error => {
      this.nextCheckAt = this.now() + GITHUB_SYNC_MS;
      throw error;
    }).finally(() => { this.inflight = null; this.schedule(); });
    return this.inflight;
  }
  /** Read-only views use the last source result while a shared refresh runs. Writes still use get/fresh. */
  async forView(refresh=false):Promise<GithubData>{
    if(!this.cache)await this.loadCache();
    const next=this.get(refresh);
    if(!this.cache)return next;
    void next.catch(()=>undefined);
    return this.withSync(this.cache);
  }
  private async loadCache():Promise<void>{
    if(this.cache||!this.runtime.config.github)return;
    if(!this.diskRead)this.diskRead=(async()=>{
      try{const saved=JSON.parse(await readFile(join(this.runtime.dataDir,'github-cache.json'),'utf8'));if(usableCache(saved)&&saved.project.repository===this.runtime.config.github!.repository)this.cache=saved;
        if(this.cache&&this.cache.lastSyncedAt===undefined)this.cache.lastSyncedAt=!this.cache.stale&&this.cache.repositoryCoverage?.projectsComplete!==false?this.cache.fetchedAt:null;
        if(this.cache&&!this.cache.repositoryCoverage)this.cache={...this.cache,repositoryCoverage:{complete:true,projectsComplete:false,total:this.cache.tickets.length,warning:'Cached project membership has not been verified.'}};
        if(this.cache){
          const configured=configuredRepositories(this.runtime.config).map(r=>r.toLowerCase());
          this.cache={...this.cache,tickets:this.cache.tickets.filter(t=>t.number===null||configured.includes(t.repository?.toLowerCase()??'')),
            repositories:configuredRepositories(this.runtime.config).map(repository=>{
              const saved=this.cache!.repositories?.find(r=>r.repository.toLowerCase()===repository.toLowerCase());
              if(saved)return {...saved,repository};
              const primary=repository===this.runtime.config.github!.repository;
              return {repository,url:`https://github.com/${repository}`,stale:primary?this.cache!.stale:true,
                complete:primary?this.cache!.repositoryCoverage!.complete:false,projectsComplete:primary?this.cache!.repositoryCoverage!.projectsComplete:false,
                total:primary?this.cache!.repositoryCoverage!.total:0,warning:primary?this.cache!.warning??this.cache!.repositoryCoverage!.warning:'Repository has not been read yet.',
                fetchedAt:primary?this.cache!.fetchedAt:new Date(0).toISOString(),syncedAt:primary?this.cache!.lastSyncedAt??null:null};
            })};
        }
      }catch{/* First use still waits for the real source when no cache exists. */}
    })().finally(()=>{this.diskRead=null;});
    return this.diskRead;
  }
  private retryDelay(failures:number) { return Math.min(300_000, GITHUB_SYNC_MS * 2 ** Math.min(4, Math.max(0, failures - 1))); }
  private async issues(repository:string) {
    const rows: any[] = [];
    for (let page = 1; page <= 100; page++) {
      const data = await this.run('gh', ['api', `repos/${repository}/issues?state=all&per_page=100&page=${page}&sort=created&direction=asc`]);
      if (!Array.isArray(data)) throw Error('Liste des issues GitHub invalide.');
      rows.push(...data.filter(row => !row.pull_request));
      if (data.length < 100) return rows;
    }
    throw Error('Pagination des tickets incomplète.');
  }
  private async memberships(repository:string) {
    const [owner, repo] = repository.split('/');
    const memberships = new Map<string, NonNullable<Ticket['projects']>>();
    const projects = new Map<string, TicketProject>(); const fields: StatusField[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < 100; page++) {
      const args = ['api','graphql','-f',`query=${PROJECT_QUERY}`,'-f',`owner=${owner}`,'-f',`repo=${repo}`];
      if (cursor) args.push('-f',`cursor=${cursor}`);
      const response = await this.run('gh', args);
      if (response.errors?.length) throw Error('Les projets GitHub ne sont pas disponibles.');
      const data = response.data?.repository?.issues;
      if (!Array.isArray(data?.nodes)) throw Error('Appartenances aux projets indisponibles.');
      for (const issue of data.nodes) {
        const items = issue.projectItems;
        if (!Array.isArray(items?.nodes) || items.totalCount > items.nodes.length) throw Error('Appartenances aux projets partielles.');
        memberships.set(issue.id, items.nodes.filter((i:any) => i.project?.id).map((item:any) => {
          const p = item.project;
          projects.set(p.id, { id:p.id, title:p.title, number:p.number, url:p.url, statuses:[], available:false });
          return {projectId:p.id,itemId:item.id,status:item.status?.name ?? item.statut?.name ?? item.fieldValueByName?.name ?? 'Sans statut'};
        }));
      }
      if (!data.pageInfo.hasNextPage) {
        // Fetch each project's fields once, not once per issue membership.
        const ids=[...projects.keys()];
        for(let start=0;start<ids.length;start+=50){
          const args=['api','graphql','-f',`query=${FIELDS_QUERY}`,...ids.slice(start,start+50).flatMap(id=>['-f',`ids[]=${id}`])];
          const response=await this.run('gh',args);
          if(response.errors?.length || !Array.isArray(response.data?.nodes))throw Error('Champs de projets indisponibles.');
          for(const p of response.data.nodes){
            if(!p?.id || !projects.has(p.id))continue;
            const field=p.fields?.nodes?.find((f:any)=>['Status','Statut'].includes(f.name)&&Array.isArray(f.options));
            if(field){fields.push({projectId:p.id,fieldId:field.id,options:field.options});projects.set(p.id,{...projects.get(p.id)!,statuses:field.options.map((o:any)=>o.name),available:true});}
          }
        }
        return {memberships,projects:[...projects.values()],fields};
      }
      if (!data.pageInfo.endCursor || data.pageInfo.endCursor===cursor) throw Error('Pagination des projets interrompue.');
      cursor=data.pageInfo.endCursor;
    }
    throw Error('Pagination des projets incomplète.');
  }
  /** Split the cache before reading: a failed repository can retain only its own tickets and memberships. */
  private cachedRepository(repository:string,primary:boolean):GithubData|null {
    const saved=this.cache;if(!saved)return null;
    const state=saved.repositories?.find(r=>r.repository.toLowerCase()===repository.toLowerCase());
    if(!state&&!primary)return null;
    const tickets=saved.tickets.filter(t=>t.repository?.toLowerCase()===repository.toLowerCase()||primary&&t.number===null);
    const projectIds=new Set(tickets.flatMap(t=>t.projects?.map(p=>p.projectId)??[]));
    if(primary&&saved.statusField)projectIds.add(saved.statusField.projectId);
    return {...saved,project:{title:repository.split('/')[1],url:`https://github.com/${repository}`,repository},tickets,
      projects:saved.projects?.filter(p=>projectIds.has(p.id)),statusFields:saved.statusFields?.filter(f=>projectIds.has(f.projectId)),
      statusField:primary?saved.statusField:undefined,repositories:undefined,
      stale:state?.stale??saved.stale,fetchedAt:state?.fetchedAt??saved.fetchedAt,lastSyncedAt:state?.syncedAt??(primary?saved.lastSyncedAt:null),
      warning:state?.warning??(primary?saved.warning:undefined)??undefined,
      repositoryCoverage:state?{complete:state.complete,projectsComplete:state.projectsComplete,total:state.total,warning:state.warning}:saved.repositoryCoverage};
  }
  private async fetch(refresh=false): Promise<GithubData> {
    const cfg=this.runtime.config.github;
    if(!cfg)return {project:{title:'My workspace',url:null,repository:null},tickets:[],statuses:['Backlog','In progress','Done'],projects:[],fetchedAt:new Date().toISOString(),stale:false};
    if(!this.cache)await this.loadCache();
    const startedAt=this.now();
    let persist=false;
    const parts=await Promise.all(configuredRepositories(this.runtime.config).map(async(repository,index)=>{
      const old=this.cachedRepository(repository,index===0),check=this.checks.get(repository);
      if(!refresh&&check&&startedAt<check.nextAt&&old)return old;
      const part=await this.readRepository(repository,old,index===0);
      const failures=part.stale||part.repositoryCoverage?.projectsComplete===false?(check?.failures??0)+1:0;
      this.checks.set(repository,{failures,nextAt:this.now()+this.retryDelay(failures)});
      if(index===0)this.checkedAt=new Date(this.now()).toISOString();
      if(!part.stale)persist=true;
      return part;
    }));
    const projects=new Map<string,TicketProject>(),fields=new Map<string,StatusField>();
    for(const part of parts){
      for(const p of part.projects??[])if(!projects.get(p.id)?.available||p.available)projects.set(p.id,p);
      for(const f of part.statusFields??[])if(!fields.has(f.projectId)||part.projects?.some(p=>p.id===f.projectId&&p.available))fields.set(f.projectId,f);
    }
    const tickets=parts.flatMap(part=>part.tickets);
    // A move observed after these reads started wins over the earlier source result.
    for(const [key,o] of this.observed){
      if(o.at<startedAt-120_000){this.observed.delete(key);continue;}
      if(o.at<=startedAt)continue;
      const i=tickets.findIndex(t=>t.id===o.ticketId);if(i>=0)tickets[i]={...tickets[i],projects:tickets[i].projects?.map(p=>p.projectId===o.projectId?{...p,status:o.status}:p)};
    }
    const data:GithubData={...parts[0],tickets,projects:[...projects.values()],statusFields:[...fields.values()],
      repositories:parts.map(part=>({repository:part.project.repository!,url:part.project.url!,stale:part.stale,
        complete:part.repositoryCoverage?.complete??false,projectsComplete:part.repositoryCoverage?.projectsComplete??false,
        total:part.repositoryCoverage?.total??part.tickets.length,warning:part.warning??part.repositoryCoverage?.warning??null,
        fetchedAt:part.fetchedAt,syncedAt:part.lastSyncedAt??null}))};
    this.cache=data;
    // In one-repository mode a failed issue read still leaves the disk cache unchanged.
    if(persist)await this.persist();
    return data;
  }
  private async readRepository(repository:string,old:GithubData|null,primary:boolean):Promise<GithubData>{
    const cfg=this.runtime.config.github!;
    const [issueResult,projectResult]=await Promise.allSettled([this.issues(repository),this.memberships(repository)]);
    if(issueResult.status==='rejected') {
      const fallback=old ?? {project:{title:repository,url:`https://github.com/${repository}`,repository},tickets:[],statuses:['Ouvert','Fermé'],fetchedAt:new Date(0).toISOString(),stale:true};
      return {...fallback,repositoryCoverage:{complete:false,projectsComplete:false,total:fallback.tickets.filter(t=>t.issueState!=='draft').length,warning:'Dernier relevé conservé.'},projects:fallback.projects?.map(p=>({...p,available:false})),tickets:fallback.tickets.map(t=>({...t,movable:false})),stale:true,warning:primary?`Tickets GitHub indisponibles : ${safeError(issueResult.reason)}`:'GitHub tickets are unavailable. The last read is kept.'};
    }
    const complete=projectResult.status==='fulfilled';
    const legacy=old?.statusField;
    const projects=complete?projectResult.value.projects:(old?.projects ?? (legacy && cfg.project?[{id:legacy.projectId,title:old!.project.title,number:cfg.project,url:old!.project.url ?? '',statuses:old!.statuses,available:false}]:[])).map(p=>({...p,available:false}));
    const fields=complete?projectResult.value.fields:old?.statusFields ?? (legacy?[legacy]:[]);
    const tickets:Ticket[]=issueResult.value.map(row=>{
      const prior=old?.tickets.find(t=>t.externalId===row.node_id || t.url===row.html_url);
      const memberships=complete?projectResult.value.memberships.get(row.node_id) ?? []:prior?.projects ?? (legacy && prior?.externalId?[{projectId:legacy.projectId,itemId:prior.externalId,status:prior.status}]:[]);
      return {id:`github:${row.node_id}`,externalId:row.node_id,number:row.number,title:row.title,body:row.body ?? '',status:row.state==='closed'?'Fermé':'Ouvert',issueState:row.state==='closed'?'closed':'open',
        source:'github',url:row.html_url,repository,labels:(row.labels ?? []).map((l:any)=>typeof l==='string'?l:l.name),assignees:(row.assignees ?? []).map((a:any)=>a.login),updatedAt:row.updated_at,threadIds:[],
        projects:memberships,aliases:[...new Set([...(prior?.aliases ?? []),...(prior && prior.id!==`github:${row.node_id}`?[prior.id]:[]),...memberships.map(m=>`github:${m.itemId}`)])],movable:false,moveReason:'Choisis un projet pour déplacer ce ticket dans ses statuts.'};
    });
    // Preserve previously loaded drafts and their IDs; repository issues are canonical and unique.
    for(const draft of old?.tickets.filter(t=>t.number===null) ?? []) tickets.push({...draft,issueState:'draft',projects:draft.projects ?? (legacy && draft.externalId?[{projectId:legacy.projectId,itemId:draft.externalId,status:draft.status}]:[]),movable:false});
    const warning=complete?undefined:primary?'Projets GitHub indisponibles : appartenances conservées au dernier relevé. Les issues du dépôt sont à jour.':'GitHub projects are unavailable. Tickets are current; project memberships use the last read.';
    const fetchedAt=new Date(this.now()).toISOString();
    return {project:{title:repository.split('/')[1],url:`https://github.com/${repository}`,repository},tickets,statuses:['Ouvert','Fermé'],projects,statusFields:fields,repositoryCoverage:{complete:true,projectsComplete:complete,total:tickets.filter(t=>t.issueState!=='draft').length,warning:warning ?? null},fetchedAt,lastSyncedAt:complete?fetchedAt:old?.lastSyncedAt ?? null,stale:false,...(warning?{warning}:{})};
  }
  /** Finds a comment that carries this marker, newest pages last. Null when none exists. */
  private async markedComment(path:string,marker:string):Promise<number|null>{
    for(let page=1;page<=20;page++){
      const rows=await this.run('gh',['api',`${path}?per_page=100&page=${page}`]);
      if(!Array.isArray(rows))throw Error('Invalid GitHub comment list.');
      const found=rows.find((r:any)=>typeof r.body==='string'&&r.body.includes(marker));if(found)return found.id;
      if(rows.length<100)return null;
    }
    throw Error('Comment pagination incomplete.');
  }
  /**
   * Edits the one marked comment on an issue, or creates it when none is known or found.
   * A failed edit of a known comment fails; it never falls back to a new post.
   */
  async statusComment(repository:string,number:number,marker:string,body:string,knownId:number|null):Promise<number>{
    const id=knownId??await this.markedComment(`repos/${repository}/issues/${number}/comments`,marker);
    if(id!==null){const r=await this.run('gh',['api','-X','PATCH',`repos/${repository}/issues/comments/${id}`,'-f',`body=${body}`]);return r.id;}
    const r=await this.run('gh',['api','-X','POST',`repos/${repository}/issues/${number}/comments`,'-f',`body=${body}`]);return r.id;
  }
  /** Confirm an existing marker, but refuse new whole-body edits without a server-enforced revision guard.
   * GitHub does not support conditional PATCH here. A fresh GET or a local lock cannot protect another editor.
   * https://docs.github.com/en/rest/using-the-rest-api/best-practices-for-using-the-rest-api#use-conditional-requests
   */
  async appendDeviation(repository:string,number:number,deviation:WorkDeviation):Promise<void>{
    const path=`repos/${repository}/issues/${number}`,issue=await this.run('gh',['api',path]);
    if(typeof issue.body!=='string'&&issue.body!==null)throw Error('WORK_TICKET_BODY_UNREADABLE');
    const body=issue.body??'',next=appendDeviationBody(body,deviation);
    if(next!==body)throw Error('WORK_DEVIATION_CONDITIONAL_WRITE_UNSUPPORTED');
  }
  /**
   * The item page's title or body edit (15/11). GitHub has no conditional PATCH, so the Board narrows the race: it reads
   * the live issue, runs `check` on that text, writes at once only when it passes, and keeps the answer in its cached
   * read. Another editor between this read and this write is still possible; that window is one request long.
   * One edit at a time. Throws when GitHub refuses or does not answer: nothing is retried.
   */
  editIssue(ticketId:string,check:(live:{title:string;body:string})=>boolean,change:{title?:string;body?:string}):Promise<{status:'stale'|'written';live:{title:string;body:string}}>{
    const next=this.edits.catch(()=>undefined).then(()=>this.editOnce(ticketId,check,change));this.edits=next.catch(()=>undefined);return next;
  }
  private edits:Promise<unknown>=Promise.resolve();
  private async editOnce(ticketId:string,check:(live:{title:string;body:string})=>boolean,change:{title?:string;body?:string}){
    if(!this.cache)await this.loadCache();
    const ticket=this.cache?.tickets.find(t=>t.id===ticketId||t.aliases?.includes(ticketId));
    if(!ticket||ticket.number===null||!ticket.repository)throw Error('WORK_ITEM_NOT_FOUND');
    const path=`repos/${ticket.repository}/issues/${ticket.number}`,issue=await this.run('gh',['api',path]);
    if(typeof issue?.title!=='string'||(typeof issue.body!=='string'&&issue.body!==null))throw Error('WORK_ITEM_UNREADABLE');
    const live={title:issue.title,body:issue.body??''};
    if(!check(live)){this.patchText(ticket.id,live,issue.updated_at);return {status:'stale' as const,live};}
    const args=['api','-X','PATCH',path];
    if(change.title!==undefined)args.push('-f',`title=${change.title}`);
    if(change.body!==undefined)args.push('-f',`body=${change.body}`);
    const r=await this.run('gh',args);
    const saved={title:typeof r?.title==='string'?r.title:change.title??live.title,body:typeof r?.body==='string'?r.body:r?.body===null?'':change.body??live.body};
    this.patchText(ticket.id,saved,typeof r?.updated_at==='string'?r.updated_at:new Date(this.now()).toISOString());
    return {status:'written' as const,live:saved};
  }
  /** Keeps an issue's last known title and body in the cached read, so the next view shows them before the next sync. */
  private patchText(ticketId:string,text:{title:string;body:string},updatedAt:unknown){
    if(!this.cache)return;
    this.cache={...this.cache,tickets:this.cache.tickets.map(t=>t.id!==ticketId?t:{...t,...text,...(typeof updatedAt==='string'?{updatedAt}:{})})};
    void this.persist().catch(()=>undefined);
  }
  /** A pull request's state, merge time and base branch. */
  async prState(url:string):Promise<{state:'open'|'closed'|'merged';mergedAt:string|null;base:string}>{
    const m=/^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)$/.exec(url);if(!m)throw Error('Invalid pull request URL.');
    const r=await this.run('gh',['api',`repos/${m[1]}/pulls/${m[2]}`]);
    return {state:r.merged_at?'merged':r.state==='closed'?'closed':'open',mergedAt:r.merged_at??null,base:String(r.base?.ref??'')};
  }
  /** Current explicit closing links and expected PR states, never a branch-name heuristic. */
  ticketPrFacts(ticket:Ticket,expected:string[]){return ticketPrFacts(this.run,ticket,expected,()=>new Date(this.now()).toISOString());}
  /** The issue's comment that carries this marker, without writing anything. */
  findStatusComment(repository:string,number:number,marker:string):Promise<number|null>{return this.markedComment(`repos/${repository}/issues/${number}/comments`,marker);}
  /** Posts on a pull request once: an existing comment with the same marker is kept as is. */
  async prComment(url:string,marker:string,body:string):Promise<number>{
    const m=/^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)$/.exec(url);if(!m)throw Error('Invalid pull request URL.');
    const path=`repos/${m[1]}/issues/${m[2]}/comments`,existing=await this.markedComment(path,marker);if(existing!==null)return existing;
    const r=await this.run('gh',['api','-X','POST',path,'-f',`body=${body}`]);return r.id;
  }
  move(id:string,to:string,expectedFrom:string,projectId?:string,guard?:(ticket:Ticket)=>boolean):Promise<TicketMove>{
    const next=this.moves.then(()=>this.moveOnce(id,to,expectedFrom,projectId,guard));this.moves=next.catch(()=>undefined);return next;
  }
  /** Writes the cached read to disk, one write at a time. */
  private persist():Promise<void>{
    const path=join(this.runtime.dataDir,'github-cache.json'),temp=`${path}.tmp`;
    const next=this.diskWrite.catch(()=>undefined).then(async()=>{if(!this.cache)return;await writeFile(temp,JSON.stringify(this.cache),{mode:0o600});await rename(temp,path);});
    this.diskWrite=next;return next;
  }
  private async fresh(){if(this.inflight)await this.inflight;return this.get(true);}
  /** One project item's live status: one GraphQL call, never a full re-read of every issue. Null when the read fails. */
  private async itemStatus(itemId:string):Promise<string|null>{
    try{
      const r=await this.run('gh',['api','graphql','-f',`query=${ITEM_QUERY}`,'-f',`id=${itemId}`]);
      const node=r?.data?.node;if(r?.errors?.length||!node||node.id!==itemId)return null;
      return node.status?.name??node.statut?.name??'Sans statut';
    }catch{return null;}
  }
  /** Writes the observed status into the cached read, so the next view shows it before the next full sync. */
  private patchCache(ticketId:string,projectId:string,status:string):Ticket|null{
    if(!this.cache)return null;
    let patched:Ticket|null=null;
    const tickets=this.cache.tickets.map(t=>t.id!==ticketId?t:(patched={...t,projects:t.projects?.map(p=>p.projectId===projectId?{...p,status}:p)}));
    this.cache={...this.cache,tickets};
    this.observed.set(`${ticketId}::${projectId}`,{ticketId,projectId,status,at:this.now()});
    void this.persist().catch(()=>undefined);
    return patched;
  }
  private async moveOnce(id:string,to:string,expectedFrom:string,projectId?:string,guard?:(ticket:Ticket)=>boolean):Promise<TicketMove>{
    // The cached read gives the item, field and option ids; the item's live status is read alone.
    if(!this.cache)await this.loadCache();
    const cachedTicket=this.cache?.tickets.find(t=>t.id===id||t.aliases?.includes(id));
    let before=this.cache&&cachedTicket&&!repositoryState(this.cache,cachedTicket).stale?this.withSync(this.cache):await this.fresh();
    let ticket=before.tickets.find(t=>t.id===id||t.aliases?.includes(id))??null;
    if(!ticket?.projects?.some(p=>p.projectId===projectId)){before=await this.fresh();ticket=before.tickets.find(t=>t.id===id||t.aliases?.includes(id))??null;}
    let member=ticket?.projects?.find(p=>p.projectId===projectId);
    const field=before.statusFields?.find(f=>f.projectId===projectId),option=field?.options.find(o=>o.name===to);
    const base:TicketMove={outcome:'failed',ticket,observedStatus:member?.status??null,writtenAt:null,readAt:before.fetchedAt,message:''};
    if(!projectId||!ticket||!member||!field||!option||repositoryState(before,ticket).stale||!repositoryState(before,ticket).projectsComplete||!before.projects?.find(p=>p.id===projectId)?.available)return {...base,message:'Choisis un projet disponible et un de ses statuts pour ce déplacement.'};
    const live=await this.itemStatus(member.itemId);
    if(live===null){
      // Without a live item read, fall back to the full source read.
      before=await this.fresh();ticket=before.tickets.find(t=>t.id===ticket!.id)??null;member=ticket?.projects?.find(p=>p.projectId===projectId);
      if(!ticket||!member||repositoryState(before,ticket).stale||!repositoryState(before,ticket).projectsComplete)return {...base,message:'Relecture GitHub indisponible. Aucune écriture effectuée.'};
    }else if(live!==member.status){ticket=this.patchCache(ticket.id,projectId,live)??ticket;member={...member,status:live};}
    const readAt=new Date(this.now()).toISOString();
    const checked:TicketMove={...base,ticket,observedStatus:member.status,readAt};
    if(member.status!==expectedFrom)return {...checked,outcome:'conflict-before-write',message:`Le statut dans ce projet a changé : ${member.status}. Aucune écriture effectuée.`};
    if(member.status===to)return {...checked,outcome:'confirmed',message:'Le ticket porte déjà ce statut dans ce projet.'};
    if(guard&&!guard(ticket))return {...checked,outcome:'conflict-before-write',message:'Work or delivery evidence changed. No automatic write.'};
    let writtenAt:string|null=null,uncertain=false;
    try{await this.run('gh',['project','item-edit','--id',member.itemId,'--project-id',projectId,'--field-id',field.fieldId,'--single-select-option-id',option.id,'--format','json']);writtenAt=new Date().toISOString();}catch{uncertain=true;}
    const status=await this.itemStatus(member.itemId);
    const observed=status===null?ticket:this.patchCache(ticket.id,projectId,status)??ticket;
    return {...checked,ticket:observed,observedStatus:status,writtenAt,readAt:status===null?null:new Date(this.now()).toISOString(),outcome:uncertain||status===null?'uncertain':status===to?'confirmed':'changed-after-write',message:uncertain?'Accusé GitHub absent. Aucun nouvel envoi automatique.':status===null?'Modification acceptée, relecture indisponible.':status===to?'Statut confirmé dans le projet GitHub.':`La relecture du projet indique ${status}.`};
  }
}
