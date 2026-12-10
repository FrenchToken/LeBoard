import { demoSnapshot } from '../server/demo';
import type { Ticket, TicketProject } from '../shared/contracts';
import type { WorkAgent, WorkSnapshot, WorkStatus, WorkTicket } from '../shared/work';

/** Synthetic two-project data: shared issue, conflicting statuses, duplicate agent names and ended work. */
export function boardFixture(){
 const snapshot=demoSnapshot(),at=new Date().toISOString();
 const projects:TicketProject[]=[
  {id:'project-a',number:1,title:'Platform',url:'https://github.com/example/projects/1',statuses:['Backlog','In Progress','Done'],available:true},
  {id:'project-b',number:2,title:'Research',url:'https://github.com/example/projects/2',statuses:['Todo','In progress','Done'],available:true},
 ];
 const member=(projectId:string,status:string)=>({projectId,itemId:projectId+'-'+status,status});
 const ticket=(id:string,number:number,title:string,items:Ticket['projects']):Ticket=>({...snapshot.tickets[0],id,number,title,repository:'example/board',url:'https://github.com/example/board/issues/'+number,source:'github',status:'Open',issueState:'open',movable:false,projects:items,threadIds:[],assignees:[],labels:[],updatedAt:'2026-10-27T12:'+String(number).padStart(2,'0')+':00Z'});
 const a=ticket('issue-a',1,'A shared storage change',[member(projects[0].id,'Backlog'),member(projects[1].id,'Done')]);
 const b=ticket('issue-b',2,'An assigned tracing change',[member(projects[0].id,'In Progress')]);
 const c=ticket('issue-c',3,'An unassigned repository issue',[]);
 const d:Ticket={...ticket('local:task',4,'A local task',[]),source:'local',repository:null,url:null,number:null,issueState:undefined,status:'In progress',movable:true};
 const e=ticket('issue-e',5,'An unread project issue',[member('unavailable-project','Queue')]);
 const f:Ticket={...ticket('issue-f',6,'A closed issue still in backlog',[member(projects[1].id,'Todo')]),issueState:'closed',status:'Closed'};
 const g=ticket('issue-g',7,'A research implementation',[member(projects[1].id,'In progress')]);
 const alice='claude:10000000-0000-4000-8000-000000000001',otherAlice='codex:20000000-0000-4000-8000-000000000002',bob='claude:30000000-0000-4000-8000-000000000003';
 function agent(name:string,sessionId:string,status:WorkStatus,id:string,t:Ticket):WorkAgent{
  const provider=sessionId.startsWith('codex:')?'codex':'claude';
  return {assignmentId:id,sessionId,name,provider,role:'implementer',status,since:at,reason:null,waitingOn:null,signals:[],retiredDeclaration:null,openRequestIds:[],lastObservationAt:at,lastPresenceAt:at,runtimeObservation:null,parent:null,root:{sessionId,name,provider},
   assignment:{id,ticketId:t.id,sessionId,role:'implementer',revision:1,lifecycle:'active',ticket:t,source:{kind:'human',actorSessionId:null,ref:'Synthetic fixture'},createdAt:at,updatedAt:at,endedAt:null,endReason:null,nextAssignmentId:null,declaration:null},
   navigation:{sessionId,kind:'unavailable',parentSessionId:null,capabilitiesUrl:null,openUrl:null,target:'desktop'},coordinator:null,movedTo:null};
 }
 const agents=[agent('Alice',alice,'blocked','assign-a',a),agent('Bob',bob,'working','assign-b',a),agent('Alice',otherAlice,'working','assign-c',b),agent('Alice',alice,'waiting-agent','assign-d',e),agent('Alice',alice,'idle','assign-e',g)];
 const ended=agent('Alice',alice,'working','ended',c);ended.assignment={...ended.assignment,lifecycle:'ended',endedAt:at,endReason:'completed'};
 const tickets=[a,b,c,d,e,f,g];
 const workTickets:WorkTicket[]=tickets.map(t=>({ticket:t,agents:agents.filter(x=>x.assignment.ticketId===t.id),endedAgents:t.id===c.id?[ended]:[],requests:[],related:[],artifacts:[],courses:[]}));
 const work:WorkSnapshot={observedAt:at,observationMaxAgeMs:60000,tickets:workTickets,sessions:[],counts:{agentsByStatus:{working:2,blocked:1,'waiting-agent':1,idle:1,unknown:0,'needs-owner':0},activeAssignments:5,ticketsWithAgents:4,openRequests:0,ticketsWithOpenRequests:0,coordinatedAgents:0},warnings:[],index:{entities:[],relations:[],unresolved:[]}};
 snapshot.project={title:'Synthetic board',repository:'example/board',url:'https://github.com/example/board'};snapshot.tickets=tickets;snapshot.projects=projects;snapshot.inputRequests=[];snapshot.threads=[];
 return {snapshot,work,tickets,projects,a,b,c,d,e,f,g,alice,otherAlice,bob,agents};
}
