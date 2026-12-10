import type {AgentSession,Ticket} from '../shared/contracts';
import type {InputRequest} from '../shared/attention';
import type {WorkAssignment,WorkRuntimeObservation} from '../shared/work';
import type {TicketPrFacts,WorkInactivity} from '../shared/work-reconcile';
import {holdsDelivery} from './work-ticket-sync';
import {requestTicketReferences} from './ticket-references';
import {freshWorkObservation,WORK_OBSERVATION_MAX_AGE_MS} from './work-activity';

export const WORK_RECONCILE_MS=2*60_000;
export const WORK_IDLE_ALERT_MS=2*60*60_000;
export const WORK_STALE_ACTIVE_MS=24*60*60_000;
export const PR_URL=/^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)$/;
function prose(value:string):string{
 let fence:string|null=null;const lines:string[]=[];
 for(const line of value.replace(/<!--[\s\S]*?(?:-->|$)/g,'').split('\n')){
  const marker=/^[ \t]*(`{3,}|~{3,})/.exec(line)?.[1];
  if(fence){if(marker&&marker[0]===fence[0]&&marker.length>=fence.length)fence=null;continue;}
  if(marker){fence=marker;continue;}
  if(!/^\s*>/.test(line))lines.push(line);
 }
 return lines.join('\n').replace(/`[^`]*`/g,'');
}

/** Only closing syntax in the PR description counts. Branch names and generic mentions never enter this function. */
export function closesTicket(body:string,prRepository:string,ticket:Pick<Ticket,'repository'|'number'>):boolean{
 const pattern=/\b(?:close[sd]?|fix(?:es|ed)?|resolve[sd]?)\s*:?\s+(?:(https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/issues\/\d+)|(?:(\w[\w.-]*\/[\w.-]+))?#(\d+))\b/gi;
 for(const match of prose(body).matchAll(pattern)){
  const url=match[1]?.match(/^https:\/\/github\.com\/([^/]+\/[^/]+)\/issues\/(\d+)$/);
  const repository=url?.[1]??match[2]??prRepository,number=Number(url?.[2]??match[3]);
  if(repository.toLowerCase()===ticket.repository?.toLowerCase()&&number===ticket.number)return true;
 }
 return false;
}
/** Conservative explicit expectations: PR URLs in the ticket body and PRs named in assignment results. */
export function expectedTicketPrs(ticket:Ticket,assignments:WorkAssignment[]):string[]{
 const body=ticket.body,urls=[...body.matchAll(/https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+\b/g)].map(m=>m[0]);
 if(ticket.repository)for(const match of body.matchAll(/\b(?:PR|pull request)\s+#(\d+)\b/gi))urls.push(`https://github.com/${ticket.repository}/pull/${match[1]}`);
 return [...new Set([...urls,...assignments.filter(a=>a.ticketId===ticket.id).flatMap(a=>a.result?.prs??[])])];
}
export function ticketBlockers(ticket:Ticket,assignments:WorkAssignment[],requests:InputRequest[]):string[]{
 const own=assignments.filter(a=>a.ticketId===ticket.id);
 return [
  ...own.filter(a=>a.lifecycle==='active').map(a=>`active-assignment:${a.id}`),
  ...own.filter(a=>a.lifecycle==='ended'&&a.endReason!=='completed').map(a=>`incomplete-assignment:${a.id}`),
  ...requests.filter(r=>holdsDelivery(r)&&(r.ticketId===ticket.id||requestTicketReferences(r,[ticket]).links.some(l=>l.ticketId===ticket.id))).map(r=>`blocking-card:${r.id}`),
 ];
}
export function mergeEligibility(ticket:Ticket,assignments:WorkAssignment[],requests:InputRequest[],facts:TicketPrFacts,at:string):{prUrl:string|null;blockers:string[]}{
 const blockers=ticketBlockers(ticket,assignments,requests),age=Date.parse(at)-Date.parse(facts.checkedAt);
 if(ticket.source!=='github'||!ticket.repository||!ticket.number)blockers.push('not-github-issue');
 if(!facts.complete||!Number.isFinite(age)||age<0||age>WORK_RECONCILE_MS)blockers.push('unverified-pr-facts');
 const expected=new Set([...expectedTicketPrs(ticket,assignments),...facts.prs.filter(p=>p.closingEvidence).map(p=>p.url)]);
 for(const url of expected){const pr=facts.prs.find(p=>p.url===url);if(!pr||pr.state==='open')blockers.push(`pending-pr:${url}`);}
 const merged=facts.prs.filter(p=>p.state==='merged'&&p.mergedAt&&p.closingEvidence).sort((a,b)=>b.mergedAt!.localeCompare(a.mergedAt!)||a.url.localeCompare(b.url));
 if(!merged.length)blockers.push('no-merged-closing-pr');
 return {prUrl:blockers.length?null:merged[0].url,blockers};
}

/** A missing session or an expired observation is unknown, never proof of inactivity or completion. */
export function inactivityObservation(assignment:WorkAssignment,session:AgentSession|undefined,runtime:WorkRuntimeObservation|undefined,previous:WorkInactivity|undefined,at:string):WorkInactivity{
 const now=Date.parse(at),fresh=freshWorkObservation(runtime,at);
 const stopped=session?.state==='stopped'&&session.observation==='live'&&now-Date.parse(session.observedAt)>=0&&now-Date.parse(session.observedAt)<=WORK_OBSERVATION_MAX_AGE_MS;
 const state=fresh&&runtime.state==='working'?'working':stopped?'ended':fresh?runtime.state:'unknown';
 let since:string|null=null;
 if(state==='idle'||state==='ended'){
  const native=fresh?Date.parse(runtime.since??''):NaN;
  const contiguous=previous?.state===state&&now-Date.parse(previous.observedAt)<=WORK_RECONCILE_MS+WORK_OBSERVATION_MAX_AGE_MS;
  const start=Number.isFinite(native)&&native<=now?native:contiguous?Date.parse(previous.since??at):now;
  since=new Date(Math.max(Date.parse(assignment.createdAt),start)).toISOString();
 }else if(state==='working')since=runtime?.since??at;
 return {assignmentId:assignment.id,sessionId:assignment.sessionId,state,since,observedAt:at,
  evidence:fresh?runtime.evidence:stopped?{source:'Live session ended',ref:session!.id,observedAt:session!.observedAt}:null,alertId:previous?.alertId??null};
}

/**
 * Pure check for an open GitHub ticket still sitting in In progress long after every agent run on it ended.
 * Returns the latest endedAt timestamp when the ticket should be demoted out of In progress, or null when it
 * must stay put (active/returned agent, recent finish, open blocking card, delivery, or open/merged closing PR).
 */
export function staleFinishedActiveAt(
 ticket:Ticket,
 assignments:WorkAssignment[],
 requests:InputRequest[],
 deliveriesCount:number,
 hasReturnedAgent:boolean,
 facts:TicketPrFacts|null,
 at:string,
 staleMs=WORK_STALE_ACTIVE_MS,
):string|null{
 if(ticket.source!=='github'||ticket.issueState!=='open'||deliveriesCount>0||hasReturnedAgent)return null;
 const own=assignments.filter(a=>a.ticketId===ticket.id);
 if(!own.length||own.some(a=>a.lifecycle==='active'))return null;
 if(requests.some(r=>holdsDelivery(r)&&(r.ticketId===ticket.id||requestTicketReferences(r,[ticket]).links.some(l=>l.ticketId===ticket.id))))return null;
 if(facts){
  if(!facts.complete)return null;
  if(facts.prs.some(p=>p.state==='open'||(p.state==='merged'&&p.closingEvidence)))return null;
 }
 const endedTimes=own.map(a=>Date.parse(a.endedAt??a.updatedAt)).filter(Number.isFinite);
 if(!endedTimes.length)return null;
 const latestMs=Math.max(...endedTimes),nowMs=Date.parse(at);
 if(!Number.isFinite(nowMs)||nowMs-latestMs<staleMs)return null;
 return new Date(latestMs).toISOString();
}
