import type { OwnerWords } from './owner-words';
import type { SectionEdit } from './native-document-sections';
import type { PageProject, PagePurpose } from './pages';
import type { CompanionProvider } from './companion';
import type { NativeDocument } from './native-documents';
import type { StatusInput } from './artifact-status';
import type { MatrixFields } from './attention-matrix';

export interface ArtifactLink { kind: 'project' | 'ticket' | 'pull-request' | 'concept' | 'artifact'; id: string; label: string; url?: string }
/** Origin is independent from answer routing (`context`) and concept/course membership. */
export type ArtifactOrigin = { kind: 'external'; url?: string } | { kind: 'work' };
export interface ArtifactOriginView { kind: 'external' | 'work' | 'unspecified'; url: string | null; basis: 'declared' | 'legacy' }
/** A retained original. The key identifies the resource; sha256 identifies its exact bytes. */
export interface ArtifactSource { key: string; sha256: string; file: string }
export interface ArtifactSourceVersion extends ArtifactSource {
  revision: string; registeredAt: string; url: string; contentUrl: string | null;
  supersedes?: string; supersededBy?: string;
}
export interface ArtifactSourceView extends ArtifactSource {
  versions: ArtifactSourceVersion[]; supersedes?: string; supersededBy?: string;
}
export interface ArtifactQuestion {
  id: string; title: string; prompt: string; context?: string;
  purpose: 'practice' | 'decision'; intent: 'understanding' | 'participation' | 'design' | 'clarification';
  taskId: string; capabilityId?: string; revealPolicy: 'review-only' | 'after-attempt';
  /** Author supplied review basis. Not a claim of live code verification. */
  reference?: string;
  /** Response destination is independent from practice/decision and from course membership. */
  recipient?: 'author' | 'review';
  /** Private authored aids. Only the server's authorized projection is public. */
  guidance?: { hint1:string; hint2:string; solution:string };
  /**
   * A pre-test (« Essaie d'abord »): tried before reading, never judged. Its review gives
   * short feedback with result `ungraded`, so it never carries a verdict or becomes evidence.
   * Part of the question fingerprint only when present.
   */
  pretest?: true;
}
export type AidStage = 'locked' | 'hint1' | 'hint2' | 'solution';
export interface QuestionAidState { questionId:string; questionRevision:string; stage:AidStage; version:number }
export interface SourceLocator { kind: 'timestamp' | 'page' | 'section'; value: string }
export interface ArtifactCitation { artifactId: string; sha256: string; locator: SourceLocator }
export interface ArtifactAdditionRef { artifactId: string; additionId: string }
export interface ArtifactCitationResolution { artifactId: string; sha256: string; revision: string; url: string; contentUrl: string | null }
/** Authored by the Tutor; the index reports this record without inventing a contradiction. */
export interface ArtifactContradiction {
  id: string; additionId: string; at: string; reason: string; source: ArtifactCitation;
  status: 'open' | 'resolved'; resolution?: string; resolvedAt?: string;
}
export interface ArtifactAddition {
  id: string; at: string; title: string; blockId: string;
  /** Pin fields are optional only for unchanged historical additions. */
  source: { kind: 'work-session' | 'video' | 'paper' | 'other'; date: string; label: string; nativeId?: string; artifactId?: string; sha256?: string; locator?: SourceLocator };
  change?: { kind: 'corrected' | 'retracted'; at: string; reason: string; source?: ArtifactCitation };
  supersedes?: ArtifactAdditionRef;
  supersededBy?: ArtifactAdditionRef;
}
export interface ArtifactManifest extends MatrixFields {
  initiative?: 'asked' | 'pushed';
  status?: StatusInput;
  schema: 'master-board.artifact/1'; id: string; title: string;
  kind: 'course' | 'explanation' | 'strategy' | 'research' | 'demo'; summary: string;
  entry?: string; document?: string; externalUrl?: string;
  creator: { provider: 'claude' | 'codex' | 'gemini'; nativeId: string } | null;
  context?: 'work' | 'study';
  origin?: ArtifactOrigin;
  /** The same tags as agent pages (29/10). Required by the register CLI for a new document; older ones may lack them. */
  project?: PageProject;
  purpose?: PagePurpose;
  source?: ArtifactSource;
  links: ArtifactLink[]; courseId?: string; conceptIds: string[]; questions: ArtifactQuestion[];
  additions?: ArtifactAddition[];
  contradictions?: ArtifactContradiction[];
}
export interface ArtifactSummary extends MatrixFields {
  initiative?: 'asked' | 'pushed';
  status?: StatusInput;
  id: string; title: string; kind: ArtifactManifest['kind']; summary: string; revision: string;
  creator: ArtifactManifest['creator']; links: ArtifactLink[]; courseId: string | null; conceptIds: string[];
  registeredAt: string; externalUrl: string | null; stored: boolean; questionCount: number;
  /** Its first registration: the time it first appeared. Older summaries may lack it. */
  createdAt?: string;
  readAt: string | null; pinned: boolean; position: string | null; pagePosition?: string | null; warnings: string[];
  courseIds?: string[];
  format?: 'document' | 'original' | 'link';
  /** #314: written with the board_document tool (a wiki entry, course notes), not imported or registered by the CLI. */
  boardDocument?: boolean;
  context?: 'work' | 'study' | null;
  /** Always supplied by the current server; optional for older cached summaries. */
  origin?: ArtifactOriginView;
  /** Null when the document declares none (registered before 29/10). */
  project?: PageProject | null;
  purpose?: PagePurpose | null;
  source?: ArtifactSourceView;
  /** Valid additions in this revision; retracted entries remain only in its manifest. */
  additions?: ArtifactAddition[];
  contradictions?: ArtifactContradiction[];
}
export interface ArtifactResponseRoute {
  context: 'work' | 'study' | 'unspecified';
  recipient: 'author' | 'review' | 'none';
  target: ArtifactManifest['creator'];
  learningEligible: boolean;
  basis: 'authored' | 'legacy';
}
export interface ArtifactAnswerDelivery {
  requestId: string; route: ArtifactResponseRoute;
  state: 'saved' | 'sending' | 'blocked' | 'queued' | 'delivered' | 'replied' | 'failed' | 'uncertain';
  transport: 'native-chat' | 'bridge' | null;
  receiptId: string | null; nativeTurnId: string | null;
  reply: string | null; code: string | null; updatedAt: string;
  /** Server-projected; missing on older clients/records means no retry was qualified. */
  retryable?: boolean;
}
export type LearningAssistance = 'unknown' | 'none' | 'docs' | 'hint' | 'solution';
export interface ArtifactDraft { questionId: string; revision: string; version: number; text: string; savedAt: string }
export interface ArtifactReview {
  id: string; attemptId: string; provider: CompanionProvider; nativeId: string | null;
  conversationId: string; turnId: string; status: 'running' | 'completed' | 'failed';
  feedback: string; result: 'pass' | 'partial' | 'fail' | 'ungraded'; basis: string;
  createdAt: string; finishedAt: string | null; error: string | null;
}
export interface ArtifactAttempt {
  id: string; artifactId: string; revision: string; questionId: string; taskId: string;
  /** Semantic question snapshot, independent from the HTML/CSS bundle revision. */
  questionRevision?: string;
  aidStageAtSubmit?: AidStage;
  responseRoute?: ArtifactResponseRoute;
  delivery?: ArtifactAnswerDelivery | null;
  text: string; assistance: LearningAssistance; createdAt: string; reviews: ArtifactReview[];
  recorded: { evidenceId: string; proof: string; at: string; reviewId: string } | null;
}
export interface ArtifactDetail {
  artifact: ArtifactSummary; questions: (Omit<ArtifactQuestion, 'reference' | 'guidance'> & { revision?: string; responseRoute?: ArtifactResponseRoute })[];
  aids?: QuestionAidState[];
  lockedAidBlocks?: {id:string;questionId:string;stage:Exclude<AidStage,'locked'>}[];
  contentUrl: string | null; drafts: ArtifactDraft[]; attempts: ArtifactAttempt[];
  document?: NativeDocument | null;
  documentProblems?: string[];
  contentBase?: string | null;
  revisions?: { revision: string; registeredAt: string; title: string; questionCount: number }[];
  /** #314: who last changed each section of a document written with board_document, by heading id. Empty for other documents. */
  sectionEdits?: Record<string, SectionEdit>;
  /** #608: his text saved but not yet a revision (it becomes one after a 30 s pause), over this revision. */
  ownerDraft?: { base: string; blocks: NativeDocument['blocks']; savedAt: string; version?: string };
  /** #608: words he wrote that an agent's later revision no longer holds. */
  removedWords?: OwnerWords[];
  /** #616: when this revision is his draft made a revision, the revision and draft it came from. */
  ownerCommit?: { base: string; version: string | null } | null;
}
export interface CourseConcept {
  id: string; title: string; summary: string; parentId: string | null;
  relatedIds: string[]; prerequisiteIds: string[]; artifactIds: string[];
}
export interface CourseSection { id: string; title: string; summary: string; conceptIds: string[]; artifactIds: string[] }
/** Consolidated curriculum, authored in the learning repository. Not an Inbox list. */
export interface CourseDocument {
  schema: 'master-board.course/1'; id: string; title: string; goal: string; summary: string;
  concepts: CourseConcept[]; sections: CourseSection[]; artifactIds: string[];
  questionOrder?: {artifactId:string;questionId:string}[];
  consolidation: { at: string; note: string; sources: string[] } | null;
}
export interface CourseView extends CourseDocument {
  /** Revision and source still belong to the legacy metadata file. A same-ID accepted path owns navigation. */
  revision: string; source: string; warnings: string[]; artifacts: ArtifactSummary[];
  attempts: ArtifactAttempt[];
  /** With an accepted path: question refs of path.next only; empty for a step without question refs. */
  next: { artifactId: string; questionId: string; reason: 'unanswered' | 'retry' | 'review-pending' }[];
}
export interface CoursesSnapshot { courses: CourseView[]; problems: string[]; evening: { hour: number; minute: number; timezone: string; enabled: boolean; lastRun: string | null } }

// HTTP contracts (all mutations use existing local Board origin/action headers):
// GET /api/artifacts -> {artifacts:ArtifactSummary[]}
// GET /api/artifacts/:id?revision=... -> ArtifactDetail
// POST /api/artifacts/:id/preferences {pinned?:boolean,read?:boolean,position?:string|null,pagePosition?:string|null,revision?:string}
// POST /api/artifacts/:id/drafts {questionId,revision,expectedVersion:number,text,requestId:UUID}
// POST /api/artifacts/:id/attempts {questionId,revision,draftVersion:number,text,assistance,requestId:UUID}
// POST /api/artifacts/:id/reviews {attemptId,provider:'claude'|'codex',requestId:UUID}
// POST /api/artifacts/:id/record {attemptId,reviewId,requestId:UUID}
// POST /api/artifacts/:id/aids/explain {questionId,revision,expectedVersion,requestId:UUID} -> ArtifactDetail
//   409 ARTIFACT_AID_ATTEMPT_REQUIRED until an attempt exists on the question's current revision.
// GET /api/courses -> CoursesSnapshot; GET /api/courses/:id -> CourseView
// POST /api/requests/:id/disposition {revision,contentHash,action:'refuse'|'delete'|'restore',reason?:string}
// Refuse closes with by:'user-refused'; delete hides locally, is reversible, and does not answer.
// InputRequest gets optional disposition:{deletedAt:string|null,refusedAt:string|null,reason:string|null}.
