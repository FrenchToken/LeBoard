import test from 'node:test';
import assert from 'node:assert/strict';
import { boardFixture } from './ticket-board-fixture';
import { boardEntries, boardCounts, groupEntries, workByTicket, matchesAgentFilter, relevantAgent, agentStatusCounts, agentOptions, shortSessionId, uniqueShortId, sortTickets } from '../src/lib/ticketBoard';
import { ALL_PROJECTS, resolveScope, scopeSlug, moveKey } from '../src/lib/tickets';

test('all-projects scope has its own address and does not replace repository or single-project scopes',()=>{
 const f=boardFixture();assert.equal(resolveScope(ALL_PROJECTS,f.projects).kind,'combined');assert.equal(scopeSlug(resolveScope(ALL_PROJECTS,f.projects)),ALL_PROJECTS);
 assert.equal(resolveScope(null,f.projects).kind,'repository');assert.equal(resolveScope(f.projects[0].id,f.projects).kind,'project');
});

test('one canonical issue keeps two independent project cards, statuses and move identities',()=>{
 const f=boardFixture(),entries=boardEntries(f.tickets,f.projects),shared=entries.filter(e=>e.ticket.id===f.a.id);
 assert.equal(shared.length,2);assert.deepEqual(shared.map(e=>[e.projectId,e.status,e.itemId]),[['project-a','Backlog','project-a-Backlog'],['project-b','Done','project-b-Done']]);
 assert.notEqual(shared[0].key,shared[1].key);assert.notEqual(moveKey(shared[0].ticket),moveKey(shared[1].ticket));
 assert.deepEqual(boardCounts(entries),{cards:8,tickets:7});assert.equal(f.a.status,'Open');assert.equal(f.a.issueState,'open');
 assert.equal(entries.find(e=>e.ticket.id===f.f.id)?.ticket.issueState,'closed','A project status never overwrites GitHub open/closed state');
});

test('unassigned, local and unread project entries survive without invented project move targets',()=>{
 const f=boardFixture(),entries=boardEntries(f.tickets,f.projects);
 assert.equal(entries.find(e=>e.ticket.id===f.c.id)?.kind,'none');assert.equal(entries.find(e=>e.ticket.id===f.d.id)?.kind,'local');
 const unread=entries.find(e=>e.ticket.id===f.e.id)!;assert.equal(unread.kind,'unlisted');assert.equal(unread.projectId,'unavailable-project');assert.equal(unread.status,'Queue');assert.equal(unread.ticket.movable,false);assert.equal(unread.ticket.projectId,undefined);
 const partial=boardEntries([f.a],f.projects.map(p=>({...p,available:p.id!=='project-a'})),name=>'Unavailable '+name);
 assert.equal(partial.find(e=>e.projectId==='project-a')?.ticket.movable,false);assert.equal(partial.find(e=>e.projectId==='project-b')?.ticket.movable,true);
});

test('combined status lanes use exact source labels; project grouping retains every membership once',()=>{
 const f=boardFixture(),entries=boardEntries(f.tickets,f.projects),status=groupEntries(entries,entries,f.projects,'status'),projects=groupEntries(entries,entries,f.projects,'project');
 assert.ok(status.some(g=>g.status==='In Progress'));assert.ok(status.some(g=>g.status==='In progress'));
 assert.deepEqual(status.find(g=>g.status==='Backlog')?.items.map(e=>e.ticket.id),[f.a.id]);assert.deepEqual(status.find(g=>g.status==='Done')?.items.map(e=>e.ticket.id),[f.a.id]);
 for(const groups of [status,projects]){const ids=groups.flatMap(g=>g.items.map(e=>e.key));assert.equal(ids.length,8);assert.equal(new Set(ids).size,8);}
 assert.equal(projects.find(g=>g.project?.id==='project-a')?.items.length,2);
 const filtered=groupEntries(entries,entries.filter(e=>e.ticket.id===f.b.id),f.projects,'project');assert.equal(filtered.length,projects.length,'Filtering keeps the board structure stable');
});

test('an agent and state filter must match the same active assignment, never a colleague, parent, human assignee or ended assignment',()=>{
 const f=boardFixture(),works=workByTicket(f.work);
 assert.equal(matchesAgentFilter(works.get(f.a.id),{sessionId:f.alice,status:'working'}),false,'Bob works while Alice is blocked on the same issue');
 assert.equal(matchesAgentFilter(works.get(f.a.id),{sessionId:f.bob,status:'working'}),true);
 assert.equal(matchesAgentFilter(works.get(f.b.id),{sessionId:f.alice,status:null}),false,'The other Alice has another exact native identity');
 assert.equal(matchesAgentFilter(works.get(f.c.id),{sessionId:f.alice,status:null}),false,'Ended assignments do not qualify');
 f.c.assignees=['Alice'];assert.equal(matchesAgentFilter(works.get(f.c.id),{sessionId:f.alice,status:null}),false);
 assert.equal(relevantAgent(works.get(f.a.id),{sessionId:f.bob,status:null})?.sessionId,f.bob);
 assert.equal(matchesAgentFilter(undefined,{sessionId:null,status:null}),true);
});

test('agent counts and options do not multiply when a ticket belongs to two projects',()=>{
 const f=boardFixture(),works=workByTicket(f.work),ids=boardEntries(f.tickets,f.projects).map(e=>e.ticket.id),counts=agentStatusCounts(ids,works);
 assert.equal(Object.values(counts).reduce((a,b)=>a+b,0),5);assert.equal(counts.working,2);assert.equal(counts.blocked,1);
 assert.equal(Object.values(agentStatusCounts(ids,works,f.bob)).reduce((a,b)=>a+b,0),1);
 const options=agentOptions(ids,works);assert.equal(options.length,3);assert.equal(options.find(a=>a.sessionId===f.bob)?.tickets,1);assert.equal(options.find(a=>a.sessionId===f.alice)?.tickets,3);
 assert.ok(options.filter(a=>a.name==='Alice').every(a=>a.ambiguous));
 assert.notEqual(shortSessionId('claude:01aaaaaa-0000-4000-8000-000000000001'),shortSessionId('claude:01bbbbbb-0000-4000-8000-000000000002'),'Short native IDs must exclude the shared provider prefix');
});

test('agent sorting is deterministic, uses the relevant agent and puts unassigned issues last without changing source data',()=>{
 const f=boardFixture(),works=workByTicket(f.work),before=f.tickets.map(t=>t.id),none={sessionId:null,status:null};
 const urgent=sortTickets(f.tickets,'urgency',t=>t,works,none);
 assert.equal(urgent[0].id,f.a.id);assert.equal(urgent[1].id,f.e.id);assert.ok(urgent.slice(-3).every(t=>!works.get(t.id)?.agents.length));
 const named=sortTickets(f.tickets,'agent',t=>t,works,none);assert.ok(named.slice(-3).every(t=>!works.get(t.id)?.agents.length));
 assert.deepEqual(sortTickets(f.tickets,'agent',t=>t,works,none).map(t=>t.id),named.map(t=>t.id));assert.deepEqual(f.tickets.map(t=>t.id),before);
 assert.deepEqual(sortTickets(f.tickets,'updated',t=>t,works,none).map(t=>t.number),[7,6,5,null,3,2,1]);
});

test('same-name native sessions remain distinguishable even when the first eight UUID characters collide',()=>{
 const ids=['claude:01aaaaaa-1111-4111-8111-000000000001','claude:01aaaaaa-2222-4222-8222-000000000002'];
 assert.notEqual(uniqueShortId(ids[0],ids),uniqueShortId(ids[1],ids));
 assert.ok(ids.every(id=>id.slice(7).startsWith(uniqueShortId(id,ids))));
 const f=boardFixture();f.work.tickets[0].agents.forEach((a,i)=>{a.name='Same name';a.sessionId=ids[i];});
 const options=agentOptions([f.a.id],workByTicket(f.work));assert.equal(new Set(options.map(o=>o.shortId)).size,2);assert.ok(options.every(o=>o.ambiguous));
});
