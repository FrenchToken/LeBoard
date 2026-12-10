import type {KnowledgeActor,KnowledgeFileDiagnostic,KnowledgeWriteResult} from './knowledge-changes';
export interface LibraryAxis {id:string;label:{fr:string;en:string};competences:string[]}
export interface LibraryLearning {since:string;goals:string[];prerequisites:string[]}
/** questionIds contains qualified "artifactId:questionId" references; the source document need not be the home. */
/** `prerequisites` (#409): the topics to know first, on the topic itself; the learning layer's list is read too (older trees). */
export interface LibraryTopic {id:string;kind:'topic'|'group';title:string;axis:string;parent:string|null;homeArtifactId:string|null;homeKind:'savoir'|'transitional'|null;aliases:string[];questionIds?:string[];prerequisites?:string[];learning:LibraryLearning|null}
/** #409: the one reader of a topic's prerequisites: its own list, with its learning layer's added (union, first seen first). */
/** #409: « Tu apprends ce sujet »: only a learning layer says so; prerequisites alone never do. */
export const isLearning=(topic:{learning:unknown}):boolean=>topic.learning!==null&&topic.learning!==undefined;
export const topicPrerequisites=(topic:{prerequisites?:string[];learning:{prerequisites:string[]}|null}):string[]=>[...new Set([...(topic.prerequisites??[]),...(topic.learning?.prerequisites??[])])];
export interface LibraryTree {schema:'board.library-tree/1';writtenBy?:'tutor';builtAt?:string;axes:LibraryAxis[];topics:LibraryTopic[]}
export interface ArtifactLibraryRef {artifactId:string;questionId?:string;blockId?:string}
/** #409: a Board HTML page, at one `data-mb-step` region when `step` is given. */
export interface PageLibraryRef {pageId:string;step?:string}
export type LibraryRef = ArtifactLibraryRef | PageLibraryRef;
export const isArtifactRef=(ref:LibraryRef):ref is ArtifactLibraryRef=>'artifactId' in ref;
/** The refs of a step that name Library artifacts; a page ref has no artifact. */
export const artifactRefs=(refs:readonly LibraryRef[]):ArtifactLibraryRef[]=>refs.filter(isArtifactRef);
export interface LibraryStep {id:string;title:string;estMinutes:number;kind:'read'|'verify'|'build';refs:LibraryRef[];sourcePart?:string}
export interface LibraryPath {schema:'board.path/1';id:string;title:string;steps:LibraryStep[];next:string|null}
export interface LibraryDone {pathId:string;stepId:string;done:boolean;at:string|null;revision:string|null}
export interface LibraryTreeView {revision:string|null;tree:LibraryTree|null;aliases:Record<string,string>;diagnostics:KnowledgeFileDiagnostic[];deletedIds?:string[]}
export interface LibraryPathView {revision:string;path:LibraryPath;done:LibraryDone[];diagnostics:KnowledgeFileDiagnostic[];deletedIds?:string[]}
export type LibraryCommand =
 | {command:'import-tree';requestId:string;expectedRevision:string|null;sha256:string;reason:string}
 | {command:'import-path'|'import-course';requestId:string;expectedRevision:string|null;id:string;sha256:string;reason:string}
 | {command:'done';requestId:string;expectedRevision:string|null;pathRevision:string;pathId:string;stepId:string;done:boolean;reason:string};
export interface LibraryResult {actor:KnowledgeActor;changed:boolean;revision:string;events:KnowledgeWriteResult[]}
export type LibraryPlace =
 | {kind:'path-step';pathId:string;stepId:string;ref:ArtifactLibraryRef;revision?:string}
 | {kind:'topic';topicId:string;ref:ArtifactLibraryRef;revision?:string}
 | {kind:'page';pageId:string;url:string;ref:ArtifactLibraryRef;revision?:string};
export interface LibraryResolution {status:'resolved'|'ambiguous'|'unresolved';target:LibraryPlace|null;alternatives:LibraryPlace[];reason?:string}

/**
 * #526: the one rule for "this list of concept ids names this topic": an id or alias of the topic, or any id that the tree
 * resolves to it (alias map, then the aliases listed on the topics). Server (concept-state) and screens share it.
 */
export function topicNamer(view:Pick<LibraryTreeView,'tree'|'aliases'>,topic:LibraryTopic|null,fallbackId?:string):(list:readonly string[])=>boolean{
 const topics=new Map((view.tree?.topics??[]).filter(item=>item.kind==='topic').map(item=>[item.id,item])),names=new Set(topic?[topic.id,...topic.aliases]:[fallbackId??'']);
 const resolve=(id:string):LibraryTopic|null=>topics.get(id)??topics.get(view.aliases[id]??'')??[...topics.values()].find(item=>item.aliases.includes(id))??null;
 return list=>list.some(name=>names.has(name)||(topic!==null&&resolve(name)?.id===topic.id));
}
