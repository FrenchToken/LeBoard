import type {Ticket,TicketMove,Provider} from './contracts';
import type {ArtifactSummary} from './artifacts';

export type WorkRole = 'implementer'|'reviewer'|'coordinator'|'unknown';
export type WorkStatus = 'working'|'needs-owner'|'waiting-agent'|'blocked'|'idle'|'unknown';
export interface WorkEvidence {source:string;ref:string;observedAt:string}
export interface WorkActor {kind:'human'|'agent'|'coordinator';sessionId:string|null;ref:string;childSessionId?:string;delegationEvidence?:WorkEvidence}
export interface WorkResult {summary:string;prs:string[];delivered:boolean;proof?:string[]}
/** One explicit hand-off of a whole ticket to Owner for validation. */
/** #508 B: who validates a delivery. `owner` (default): Owner, with one line on what to look at. `agent`: a reviewer or the coordinator, against the acceptance checks. */
export interface WorkValidation {by:'owner'|'agent';look?:string}
/** #508 B: the verdict of an agent on a delivery marked `agent`. */
export interface WorkVerdict {requestId:string;verdict:'pass'|'fail';summary:string;proof:string[];checks?:{check:string;result:string}[];sessionId:string;assignmentId:string|null;at:string}
/** One explicit hand-off of a whole ticket for validation. Old records have no `validation`: read as `owner`. */
export interface WorkDelivery {requestId:string;ticketId:string;assignmentId:string;sessionId:string;actor:WorkActor;at:string;summary:string;prs:string[];validation?:WorkValidation;verdict?:WorkVerdict;/** The ticket's Board lane when it was delivered. */lane?:string|null}
/** #508 B: the ticket's latest delivery as the Work board shows it. */
export interface WorkTicketValidation {by:'owner'|'agent';look:string|null;state:'pending'|'validated'|'returned';at:string;verdictAt:string|null;validator:string|null;summary:string|null}
export interface WorkWait {sessionId:string;assignmentId?:string;requestId?:string}
/** Immutable declaration fields; endedAt is set once when a declaration is replaced or its assignment ends. */
export interface WorkWaitDeclaration {
 id:string;assignmentId:string;sessionId:string;ticketId:string;state:'blocked'|'waiting-agent';waitsOn:WorkWait|null;reason:string|null;
 startedAt:string;endedAt:string|null;declaredBy:WorkDeclaration['declaredBy'];evidence:WorkEvidence;
}
export interface WorkDeclaration {state:'working'|'waiting-agent'|'blocked'|'idle';reason:string|null;waitingOn:WorkWait|null;since:string;evidence:WorkEvidence;
 /** Who declared it: the session itself, its coordinator or Owner. Absent only when the event log has no record of the declarer. */
 declaredBy?:{kind:WorkActor['kind'];sessionId:string|null}}
/** A stored wait or blocker that no longer counts, kept with what retired it. The assignment keeps the declaration unchanged. */
export interface WorkRetiredDeclaration {declaration:WorkDeclaration;cause:'session-activity'|'wait-target-ended'|'expired';evidence:WorkEvidence}
export interface WorkAssignment {
  creatorRunMode?: 'direct'|'subagent';
  /** Owner-authored delivery estimate and short-lived note, independent of human deadlines. */
  eta?:string|null;
  note?:{id:string;text:string;at:string};
  /** Actor of the last confirmed mutation, used to keep human UI actions out of agent states. */
  updatedBy?:{kind:WorkActor['kind'];sessionId:string|null};
  id:string;ticketId:string;sessionId:string;role:WorkRole;revision:number;lifecycle:'active'|'ended';
  ticket:Pick<Ticket,'id'|'title'|'number'|'repository'|'url'|'aliases'>;
  source:{kind:'native-tool'|'human'|'delegation';actorSessionId:string|null;ref:string;delegationEvidence?:WorkEvidence};
  createdAt:string;updatedAt:string;endedAt:string|null;endReason:'completed'|'unassigned'|'cancelled'|'switched'|null;
  nextAssignmentId:string|null;declaration:WorkDeclaration|null;
  /** An explicit review target, never inferred from the ticket or a session name. */
  reviews?:{assignmentId:string;evidence:WorkEvidence};
  /** What the agent reported at its end. `delivered` asks the board to hand the whole ticket to Owner. */
  result?:WorkResult|null;
}
export type WorkMutation = {
  requestId:string;assignmentId:string;expectedRevision:number;sessionId?:string;
} & (
  | {action:'start';ticket:string;creatorRunMode?:'direct'|'subagent';role?:WorkRole;reviews?:string;replaces?:{assignmentId:string;expectedRevision:number};eta?:string|null;note?:string}
  | {action:'declare';state:'working'|'waiting-agent'|'blocked'|'idle';reason?:string;waitingOn?:WorkWait;eta?:string|null;note?:string}
  | {action:'end';endReason?:'completed'|'unassigned'|'cancelled';result?:{summary:string;prs?:string[];delivered?:boolean;proof?:string[];validation?:{by:'owner'|'agent';look?:string}}}
  | {action:'deliver';summary:string;prs?:string[];validation?:{by:'owner'|'agent';look?:string}}
  | {action:'deviate';fact:string;choice:string;undo:string;important?:boolean}
);
export interface WorkDeviation {
 id:string;ticketId:string;assignmentId:string;sessionId:string;at:string;fact:string;choice:string;undo:string;important:boolean;cardId:string|null;
 cardState?:'open'|'answered'|'closed';
}
export interface WorkToolsVersion {version:string|null;installed:string;outdated:boolean;observedAt:string}
export interface WorkReceipt {requestId:string;assignment:WorkAssignment;endedAssignment:WorkAssignment|null;deviation?:WorkDeviation}

export interface WorkRuntimeObservation {/** The process waits for a permission or an answer from Owner. */
 waitingForOwner?:boolean;sessionId:string;state:'working'|'idle'|'unknown';since:string|null;evidence:WorkEvidence;expiresAt:string;reason:string|null;
 children?:{sessionId:string;since:string|null;evidence:WorkEvidence;expiresAt:string}[];
 native?:{turnId:string|null;writerPid:number;writerStartedAt:string;reconciled:boolean;readBytes:number;totalBytes:number}}
export interface WorkSignal {status:WorkStatus;since:string|null;evidence:WorkEvidence;expiresAt:string|null;reason:string|null;waitingOn:WorkWait|null;requestIds:string[]}
export interface WorkNavigation {sessionId:string;kind:'native-conversation'|'parent-only'|'unavailable';parentSessionId:string|null;capabilitiesUrl:string|null;openUrl:string|null;target:'desktop'}
export interface WorkAgentIdentity {sessionId:string;name:string;provider:Provider}
export interface WorkLineage {parent:WorkAgentIdentity|null;root:WorkAgentIdentity}
export interface WorkAgent extends WorkLineage {
 tools?:WorkToolsVersion;
 assignmentId:string;sessionId:string;name:string;provider:Provider;role:WorkRole;
 /** Native model id when the source records one (a Claude Code sub-agent's sidecar or transcript). Null when unknown. */
 model?:string|null;
 status:WorkStatus;since:string|null;reason:string|null;waitingOn:(WorkWait&{name:string;provider:Provider;role:WorkRole|null})|null;
 signals:WorkSignal[];retiredDeclaration:WorkRetiredDeclaration|null;openRequestIds:string[];lastObservationAt:string|null;lastPresenceAt:string|null;runtimeObservation:WorkRuntimeObservation|null;navigation:WorkNavigation;
 assignment:WorkAssignment;coordinator:{sessionId:string;name:string}|null;
 movedTo:{assignmentId:string;ticketId:string;title:string;number:number|null;repository:string|null}|null;
 /** Its assignment ended, and the session ran again after that without declaring a new ticket. */
 returned?:boolean;
}
export interface WorkRequest {/** A card the ticket's delivery waits for, even when closed (an inferred chat closure). */
 holdsDelivery?:boolean;
 /** Blocker: the work cannot continue without Owner. Participation: it continues, so the ticket is not blocked. */
 stakes:'blocker'|'participation';
 /** Where his answer is: unread in the agent's mailbox, read, or settled by the agent. Null before an answer on the Board. */
 answerState:'unread'|'read'|'settled'|null;id:string;ticketId:string;assignmentId:string|null;sessionId:string;authorName:string;title:string;text:string;status:'open'|'answered'|'closed';askedAt:string;answeredAt:string|null;navigation:WorkNavigation;ticketEvidence?:{field:string;reference:string}[];
 /** #374: a private card; GitHub copies name it « private question », never its title. */
 private?:true}
export interface WorkRelated {kind:'thread'|'branch';id:string;label:string;sessionIds:string[];evidence:WorkEvidence}
export interface WorkTicket {
 ticket:Pick<Ticket,'id'|'title'|'number'|'repository'|'url'|'status'|'projects'|'aliases'|'private'>;
 agents:WorkAgent[];endedAgents:WorkAgent[];
 /** Sessions at work here after their assignment ended. Display only: no status move or GitHub text reads them. */
 returned?:WorkAgent[];
 requests:WorkRequest[];related:WorkRelated[];artifacts:WorkLinkedArtifact[];courses:WorkLinkedCourse[];
 statusMoves?:WorkStatusMove[];
 deviations?:WorkDeviation[];
 /** #508 B: the latest delivery's validation: who validates, what to look at, the verdict. */
 validation?:WorkTicketValidation;
}
export interface WorkStatusTrigger {assignmentId:string;assignmentRevision:number;sessionId:string;kind:'declared'|'observed';evidence:WorkEvidence;expiresAt:string|null}
export interface WorkStatusMove {
 requestId:string;ticketId:string;projectId:string;itemId:string;from:string;/** The project's "in progress" Status: 'En cours' or 'In progress'. */ to:string;
 state:'claimed'|'finished'|'skipped';reason:string|null;claimedAt:string;finishedAt:string|null;
 triggers:WorkStatusTrigger[];result:Omit<TicketMove,'ticket'>|null;
}
export interface SessionWorkTicket extends WorkLineage {assignmentId:string;ticketId:string;title:string;number:number|null;repository:string|null;role:WorkRole;lifecycle:'active'|'ended';status:WorkStatus;since:string|null;returned?:boolean;endedAt:string|null;endReason:WorkAssignment['endReason'];nextAssignmentId:string|null}
export interface WorkSession extends WorkLineage {sessionId:string;name:string;provider:Provider;navigation:WorkNavigation;tickets:SessionWorkTicket[];artifacts:WorkLinkedArtifact[];runtimeObservation?:WorkRuntimeObservation|null}
export interface WorkSnapshot {
 observedAt:string;observationMaxAgeMs:number;tickets:WorkTicket[];sessions:WorkSession[];
 counts:{agentsByStatus:Record<WorkStatus,number>;activeAssignments:number;ticketsWithAgents:number;openRequests:number;ticketsWithOpenRequests:number;coordinatedAgents:number};
 warnings:string[];index:WorkLinkIndex;
 statusMoves?:WorkStatusMove[];
 /** Initial native catalogue is being read; assignment identities remain available, live state stays evidence-based. */
 discoveryPending?:boolean;
 /** Automatic observations and merge receipts, separate from explicit declarations and deliveries. */
 reconciliation?:{merges:import('./work-reconcile').MergeCatchUp[];inactivity:import('./work-reconcile').WorkInactivity[]};
 /** Main sessions observed working for 10 minutes or more with no active assignment. */
 outsideTicket?:WorkOutsideTicket[];
}
export interface WorkOutsideTicket {sessionId:string;since:string;/** When the one reminder reached the session, or null. */ nudgedAt:string|null}

export type WorkEntityKind='ticket'|'session'|'artifact'|'course'|'project'|'question'|'concept'|'pull-request';
export interface WorkEntityRef {kind:WorkEntityKind;id:string}
export interface WorkEntity extends WorkEntityRef {label:string;url:string|null;available:boolean}
export interface WorkLinkProvenance {source:'artifact-manifest'|'course-document'|'question-metadata'|'project-store';sourceId:string;revision:string|null;field:string;observedAt:string;attributedBy:string|null;reference?:string}
/** #339: `parent` goes from a sub-project to its parent project; `in-project` from a local task to its local project. */
export interface WorkRelation {id:string;kind:'author'|'subject'|'in-course'|'parent'|'in-project';from:WorkEntityRef;to:WorkEntityRef;provenance:WorkLinkProvenance[]}
export interface WorkUnresolvedLink {from:WorkEntityRef;targetKind:WorkEntityKind;reference:string;reason:'missing'|'ambiguous'|'conflicting';provenance:WorkLinkProvenance}
export interface WorkIndexLint {
 id:string;kind:'superseded-claim'|'contradiction'|'orphan'|'broken-reference';
 code:'SOURCE_VERSION_SUPERSEDED'|'ADDITION_SUPERSEDED'|'CONTRADICTION_RECORDED'|'UNLINKED_ARTIFACT'|'MISSING_REFERENCE'|'AMBIGUOUS_REFERENCE'|'CONFLICTING_REFERENCE'|'SOURCE_VERSION_MISSING'|'UNPINNED_SOURCE'|'ADDITION_MISSING';
 entity:WorkEntityRef;additionId?:string;reference?:string;related:WorkEntityRef[];
 message:string;provenance:WorkLinkProvenance[];citations:import('./artifacts').ArtifactCitation[];
}
export interface WorkLinkIndex {entities:WorkEntity[];relations:WorkRelation[];unresolved:WorkUnresolvedLink[];lint?:WorkIndexLint[]}
export interface WorkLinkedArtifact extends Pick<ArtifactSummary,'id'|'title'|'kind'|'format'|'summary'|'revision'|'creator'> {
 author:{sessionId:string;name:string}|null;relationIds:string[];courseIds:string[];
}
export interface WorkLinkedCourse {id:string;title:string;revision:string;viaArtifactIds:string[];relationIds:string[]}
