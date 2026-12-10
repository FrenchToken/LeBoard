import type { AgentSession } from '../shared/contracts';
import { desktopConversations, type DesktopSession } from './native-apps';
import { NATIVE_UUID } from './native-catalog';

export interface DesktopCatalogEntry {
  row:DesktopSession;
  conversation:NonNullable<AgentSession['desktopConversation']>;
}

/** Exact provider metadata only: no matching by title, folder, prompt or file modification time. */
export function desktopCatalog(rows:DesktopSession[]):Map<string,DesktopCatalogEntry>{
  const local=desktopConversations(rows).filter(r=>r.local&&r.provider==='claude'&&NATIVE_UUID.test(r.nativeId)&&r.id==='claude:'+r.nativeId&&typeof r.desktopId==='string'&&/^local_[a-f0-9-]{36}$/i.test(r.desktopId)),scoped=new Map<string,DesktopSession[]>(),claims=new Map<string,Set<string>>();
  const key=(r:DesktopSession)=>r.desktopId!;
  for(const r of local){const k=key(r);scoped.set(k,[...scoped.get(k)??[],r]);for(const id of [r.nativeId,...r.priorNativeIds??[]]){const owners=claims.get(id)??new Set<string>();owners.add(k);claims.set(id,owners);}}
  const unique=new Map<string,DesktopSession>();
  for(const [k,values] of scoped)if(new Set(values.map(r=>r.nativeId)).size===1)unique.set(k,values[0]);
  const result=new Map<string,DesktopCatalogEntry>();
  for(const [k,row] of unique){
    if(claims.get(row.nativeId)?.size!==1)continue;
    const parent=row.parentDesktopId?unique.get(row.parentDesktopId):undefined;
    const conversation:NonNullable<AgentSession['desktopConversation']>={id:row.desktopId!,currentSessionId:row.id,
      previousSessionIds:(row.priorNativeIds??[]).filter(id=>claims.get(id)?.size===1).map(id=>'claude:'+id),source:'Claude Desktop session registry',
      ...(parent&&parent.nativeId!==row.nativeId&&claims.get(parent.nativeId)?.size===1&&row.parentRelation?{parent:{sessionId:parent.id,relation:row.parentRelation}}:{})};
    const entry={row,conversation};result.set(row.id,entry);
    for(const id of conversation.previousSessionIds)result.set(id,entry);
  }
  // A provider metadata cycle is not a usable parent chain.
  const cyclic=new Set<string>();
  for(const {conversation} of result.values()){
    const path:string[]=[],seen=new Map<string,number>();let id:string|undefined=conversation.currentSessionId;
    while(id){if(seen.has(id)){path.slice(seen.get(id)).forEach(x=>cyclic.add(x));break;}seen.set(id,path.length);path.push(id);id=result.get(id)?.conversation.parent?.sessionId;}
  }
  for(const id of cyclic){const entry=result.get(id);if(entry)delete entry.conversation.parent;}
  return result;
}

const newest=(...values:(string|null|undefined)[])=>values.filter((v):v is string=>!!v&&Number.isFinite(Date.parse(v))).sort().at(-1)??null;

export function withDesktopMetadata(session:AgentSession,catalog:Map<string,DesktopCatalogEntry>):AgentSession{
  const entry=catalog.get(session.id);if(!entry)return session;
  const {row,conversation}=entry,current=session.id===conversation.currentSessionId;
  if(!current)return {...session,desktopConversation:conversation};
  const interaction=newest(session.lastInteractionAt?.at,row.interactionAt);
  const parent=conversation.parent?.relation==='spawn'?conversation.parent:null;
  const title=row.titleDeclared===false?session.nativeName??session.title:row.title;
  return {...session,desktopConversation:conversation,title,nativeName:row.titleDeclared===false?session.nativeName:row.title,
    lastInteractionAt:interaction?{at:interaction,source:interaction===row.interactionAt?'Claude Desktop interaction metadata':session.lastInteractionAt?.source??'Claude transcript'}:session.lastInteractionAt,
    // Desktop activity excludes focus/index housekeeping and file mtime.
    lastActivityAt:newest(interaction,row.activityAt),
    ...(parent?{spawnedBy:{parentSessionId:parent.sessionId,parentNativeId:parent.sessionId.slice('claude:'.length),childRef:row.nativeId,address:'conversation' as const,source:'Claude Desktop spawnedFrom',relation:'spawn' as const}}:{})};
}
