import type {TicketMove} from './contracts';
import type {WorkEvidence} from './work';

export interface TicketPrFact {
 url:string;state:'open'|'closed'|'merged';mergedAt:string|null;
 closingEvidence:'github-linked'|'closing-keyword'|null;
}
export interface TicketPrFacts {checkedAt:string;complete:boolean;prs:TicketPrFact[]}
export interface MergeCatchUp {
 requestId:string;ticketId:string;projectId:string;prUrl:string;/** The project's "in progress" and "to validate" Statuses, e.g. 'En cours' → 'À valider' or 'In progress' → 'To validate'. */
 from:string;to:string;
 claimedAt:string;finishedAt:string|null;state:'claimed'|'finished';result:Omit<TicketMove,'ticket'>|null;
}
export interface WorkInactivity {
 assignmentId:string;sessionId:string;state:'working'|'idle'|'ended'|'unknown';since:string|null;
 observedAt:string;evidence:WorkEvidence|null;alertId:string|null;
}
