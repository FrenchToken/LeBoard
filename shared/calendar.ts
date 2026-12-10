import type { NativeMessageCoordinates, NativeMessageIdentity } from './native-message';

/** Calendar contract. Each source retains ownership of its records. */
export type CalendarSource = 'board' | 'eventkit' | 'github' | 'coach' | 'trial' | 'routine' | 'google' | 'microsoft';
/** A routine's outcome in the Calendar. `unknown`: its time passed and no run record matches it. */
export type RoutineCalendarOutcome = 'scheduled' | 'running' | 'done' | 'partial' | 'failed' | 'stopped' | 'unknown';
/**
 * A routine occurrence (issue #158): its schedule, then its run record. Read-only.
 * `scheduledAt` is null for a run with no matching scheduled time (an on-demand run).
 * `outputUrl` opens what it produced: the run page, the brief, or the block on Today.
 */
export interface CalendarRoutineRun {
  routineId: string;
  name: string;
  scheduledAt: string | null;
  outcome: RoutineCalendarOutcome;
  outputUrl: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  cause: string | null;
}
export type CalendarAgentAccess = 'busy' | 'titles';
export type CalendarItemType = 'learn' | 'online' | 'inperson' | 'pro' | 'perso' | null;
export type CalendarCreatedBy = 'owner' | 'coordinator' | 'coach' | 'tutor' | 'reader' | 'system';
export type CalendarItemState = 'proposed' | 'planned' | 'done' | 'dropped' | 'missed';
export type CalendarEditor = 'owner' | 'coordinator';
export type CalendarEditableField = 'title' | 'start' | 'end' | 'allDay' | 'type' | 'due' | 'link' | 'state' | 'reminders';

export interface CalendarDefinition {
  /** Source-qualified ID, independent of the displayed calendar title. */
  id: string;
  source: CalendarSource;
  title: string;
  account: string | null;
  color: string;
  enabled: boolean;
  /** Newly discovered EventKit calendars default to busy, and require explicit selection. */
  agentAccess: CalendarAgentAccess;
}

export interface CalendarProvenance {
  sourceId: string;
  label: string;
  observedAt: string;
  conversationId: string | null;
  messageId: string | null;
  /** Provenance alone never authorizes a mutation. */
  commandId: string | null;
  /** Phase 2: populated only after resolving a human message through the trusted source adapter. */
  nativeMessage?: NativeMessageIdentity;
  quote?: string;
}

export type CalendarReminderState = 'inactive' | 'pending' | 'delivered' | 'missed' | 'cancelled' | 'limited' | 'failed';
export interface CalendarReminder {
  id: string;
  itemId: string;
  /** ISO timestamp with an explicit UTC offset; independent of the item's start. */
  at: string;
  requestedBy: 'owner' | 'agent';
  state: CalendarReminderState;
  deliveredAt: string | null;
}

/** Reserved for a later publication phase. Phase 1 never writes to EventKit. */
export interface CalendarExternalLink {
  eventIdentifier: string;
  calendarId: string;
  externalIdentifier: string | null;
  /** Original occurrence start, retained when an occurrence moves. */
  occurrenceStart: string;
  /** Original all-day occurrence in its source timezone. Never infer it from a UTC day. */
  occurrenceDate?: string;
  state: 'linked' | 'missing' | 'needs-review';
}

export interface CalendarEvent {
  /** Stable, source-qualified identity. No editable copy of an external source. */
  id: string;
  calendarId: string;
  source: CalendarSource;
  /** Owner's view; the agent API uses CalendarAgentEvent instead. */
  title: string;
  /** Original creator, set by the source. Omitted for unknown legacy or external authors; later edits retain it. */
  createdBy?: CalendarCreatedBy;
  /** YYYY-MM-DD when allDay; otherwise an ISO timestamp with UTC offset. */
  start: string;
  /** Exclusive end; null means no duration was supplied. */
  end: string | null;
  /** An untimed task uses its display date and allDay=true, never an invented hour. */
  allDay: boolean;
  /** Deadline: date only or timestamp. A reminder does not change this value. */
  due: string | null;
  type: CalendarItemType;
  state: CalendarItemState;
  /** Retain factual source states, e.g. trial no-attempt-recorded, without inventing completion. */
  sourceState: string | null;
  provenance: CalendarProvenance;
  link: string | null;
  /** The source's own explanation, as plain text: a Coach action's detail, or a Coach block's notes from the Mac calendar (#446). Owner's view only. */
  detail?: string | null;
  /** Opaque revision; Coach retains its existing source-file hash. */
  revision: string;
  editableBy: CalendarEditor[];
  /** Coach supports state only; external events and trial slots are read-only. */
  editableFields: CalendarEditableField[];
  reminders: CalendarReminder[];
  externalLink: CalendarExternalLink | null;
  /** Explicit references add evidence; they never replace the primary source provenance. */
  additionalProvenance?: CalendarProvenance[];
  github?: CalendarGitHubIdentity;
  /** A change proposal is a separate event until Owner resolves it. */
  proposal?: CalendarProposalContext;
  /** Routine events only: schedule, outcome and output link. */
  routine?: CalendarRoutineRun;
}

export interface CalendarSettings {
  schemaVersion: 1;
  version: number;
  timeZone: string;
  calendars: CalendarDefinition[];
}
export interface CalendarSettingsUpdate {
  expectedVersion: number;
  calendars: { id: string; enabled: boolean; agentAccess: CalendarAgentAccess }[];
}

export interface CalendarConnection {
  /** `not-determined` (#330): the Mac app runs and macOS has not asked for, or not received, Calendar access yet. */
  state: 'disconnected' | 'connecting' | 'connected' | 'denied' | 'not-determined' | 'unavailable';
  lastSyncedAt: string | null;
  /** The actual fetched interval, not a claim of coverage outside it. */
  from: string | null;
  to: string | null;
  error: string | null;
}
export interface CalendarSnapshot {
  /** Half-open requested interval [from, to), using ISO timestamps with UTC offset. */
  from: string;
  to: string;
  generatedAt: string;
  settings: CalendarSettings;
  events: CalendarEvent[];
  /** Today renders this as Maintenant, including missed reminders without re-emitting them. */
  now: CalendarReminder[];
  eventKit: CalendarConnection;
  /** `itemId`: the one item the notice is about, when it is about one item (e.g. a Coach action whose times were dropped). */
  notices: { source: CalendarSource; code: string; itemId?: string }[];
  /** Optional while older clients and phase 1 fixtures remain supported. */
  github?: CalendarGitHubSnapshot;
  /** Read-only provider state. Account details never enter the agent snapshot. */
  providers?: CalendarProviderSnapshot;
}

export type CalendarProviderKind = 'google' | 'outlook' | 'microsoft365';
export interface CalendarProviderConnectInput {
  expectedEmail: string;
  clientId?: string;
  clientSecret?: string;
  tenant?: string;
}
export interface CalendarProviderAccountView {
  id: string;
  kind: CalendarProviderKind;
  provider: 'google' | 'microsoft';
  email: string;
  state: 'connected' | 'syncing' | 'stale' | 'sign-in-needed';
  lastSyncedAt: string | null;
  from: string | null;
  to: string | null;
  error: string | null;
}
export interface CalendarProviderSnapshot {
  accounts: CalendarProviderAccountView[];
  refreshing: boolean;
}
export interface CalendarProviderAccountsView extends CalendarProviderSnapshot {
  connect: { state: 'idle' | 'waiting' | 'connected' } | { state: 'failed'; code: string };
  reusable: CalendarProviderKind[];
}

/** Server-generated allowlist. Busy records carry no calendar, account, link or provenance metadata. */
export type CalendarAgentEvent = {
  /** Stable opaque token; never an external ID or a source label. */
  id: string;
  start: string;
  end: string | null;
  allDay: boolean;
} & (
  | { access: 'busy'; title: 'Occupé' }
  | { access: 'titles'; title: string; source: CalendarSource; type: CalendarItemType;
      state: CalendarItemState; due: string | null; editableBy: CalendarEditor[]; createdBy?: CalendarCreatedBy }
);
export interface CalendarAgentSnapshot {
  from: string;
  to: string;
  generatedAt: string;
  timeZone: string;
  events: CalendarAgentEvent[];
}

export interface CalendarItemDraft {
  title: string;
  start: string;
  end: string | null;
  allDay: boolean;
  due: string | null;
  type: CalendarItemType;
  link: string | null;
}
export interface CalendarReminderRequest { at: string }
export interface CalendarItemCreate {
  requestId: string;
  item: CalendarItemDraft;
  /** Explicit reminder requests; accepting a proposal alone never activates reminders. */
  reminders: CalendarReminderRequest[];
}
export interface CalendarItemUpdate {
  requestId: string;
  expectedRevision: string;
  changes: Partial<CalendarItemDraft> & { state?: 'planned' | 'done' | 'dropped' };
  /** Omitted: preserve existing reminders. Empty: cancel them. */
  reminders?: CalendarReminderRequest[];
}

/** Frozen parameters, created only inside a server-verified human-origin turn. */
export type CalendarCommandAction =
  | { kind: 'create'; item: CalendarItemDraft; reminders: CalendarReminderRequest[] }
  | { kind: 'update'; itemId: string; expectedRevision: string;
      changes: CalendarItemUpdate['changes']; reminders?: CalendarReminderRequest[] };
export interface CalendarAuthorizedCommand {
  id: string;
  conversationId: string;
  turnId: string;
  messageId: string;
  action: CalendarCommandAction;
  createdAt: string;
  executedAt: string | null;
}
/** Personal command parameters stay in storage; the agent only needs the ID for execution. */
export type CalendarAgentAuthorizedCommand = Omit<CalendarAuthorizedCommand, 'action'> & { action?: CalendarCommandAction };
/** No parameter overrides, authorization flags or caller-supplied human identity. */
export interface CalendarCommandExecute { commandId: string }
export interface CalendarMutationReceipt {
  commandId: string | null;
  replayed: boolean;
  item: CalendarEvent;
}

/** Dates and titles are values. They never participate in any identity below. */
export type CalendarGitHubIdentity =
  | { kind: 'project-date'; projectId: string; itemId: string; fieldId: string }
  | { kind: 'milestone'; repository: string; milestoneNumber: number };

/** Replace cached events only after a complete successful fetch of this scope. */
export type CalendarGitHubScope =
  | { kind: 'project'; projectId: string }
  | { kind: 'milestones'; repository: string };

export interface CalendarGitHubSync {
  scope: CalendarGitHubScope;
  state: 'not-synced' | 'current' | 'stale';
  attemptedAt: string | null;
  lastSyncedAt: string | null;
  /** A stable, sanitized code. A failed or partial fetch never acts as an empty successful fetch. */
  error: string | null;
}
export interface CalendarGitHubSnapshot { scopes: CalendarGitHubSync[] }

/** Explicit references only. A shared issue URL, similar title or matching date is insufficient. */
export type CalendarEventReference =
  | { kind: 'github'; identity: CalendarGitHubIdentity }
  | { kind: 'board'; itemId: string }
  | { kind: 'extraction'; extractionId: string; ordinal: number };

/** UI references are resolved to native coordinates before an extraction can be stored. */
export interface CalendarMessageSource { conversationId: string; messageId: string }
export type CalendarVerifiedMessage = NativeMessageCoordinates & {
  conversationId: string;
  author: 'user';
  /** Digest of the exact human source text; this is produced by the server, never trusted from a tool argument. */
  contentHash: string;
};

/** Complete ordered extraction for ONE human message; [] records an empty extraction. */
export interface CalendarProposeInput {
  requestId: string;
  source: CalendarMessageSource;
  /** Order of appearance in the source, independent of appointment dates. */
  events: CalendarProposalCandidate[];
}
export type CalendarProposalCandidate = { quote: string } & (
  | { kind: 'create'; item: CalendarItemDraft; reminders: CalendarReminderRequest[] }
  | { kind: 'reference'; reference: CalendarEventReference }
  | { kind: 'change'; reference: CalendarEventReference; expectedRevision: string;
      item: CalendarItemDraft; reminders: CalendarReminderRequest[] }
);

export interface CalendarProposalContext {
  extractionId: string;
  ordinal: number;
  kind: 'create' | 'change';
  reference: CalendarEventReference | null;
  expectedRevision: string | null;
  target?: CalendarMatchTarget | null;
  /** Suggestions only; no merge occurs until the human match endpoint returns a receipt. */
  matchCandidates?: CalendarMatchTarget[];
}
export interface CalendarMatchTarget {
  id: string; title: string; start: string; end: string | null; allDay: boolean; due: string | null;
  source: CalendarSource; revision: string; link: string | null;
}
export interface CalendarMatchInput {
  requestId: string; expectedRevision: string; targetId: string; expectedTargetRevision: string;
  decision: 'same' | 'distinct';
}
export interface CalendarExtractionEntry {
  /** <extractionId>#<ordinal>. Ordinals start at 1 and never change after the first extraction. */
  id: string;
  ordinal: number;
  quote: string;
  kind: 'create' | 'reference' | 'change';
  /** A reference points to its existing event; create/change entries point to their stable proposal event. */
  eventId: string;
  reference: CalendarEventReference | null;
}
export interface CalendarExtraction {
  schemaVersion: 1;
  /** Derived only from (provider, sessionId, messageId), with a unique database constraint on that tuple. */
  id: string;
  source: CalendarVerifiedMessage;
  createdAt: string;
  createdBy: 'coordinator' | 'coach' | 'tutor' | 'reader';
  /** Immutable extraction ownership. Later edits update event values, not this list or its identities. */
  entries: CalendarExtractionEntry[];
}
export interface CalendarExtractionReceipt {
  /** Stored extraction with entries omitted when their resolved event is hidden from agents. */
  extraction: CalendarExtraction;
  /** The existing extraction wins on reprocessing, even if a later caller supplies different titles or dates. */
  replayed: boolean;
  /** Server privacy filtering still applies; disabled events are omitted. */
  events: CalendarAgentEvent[];
}
