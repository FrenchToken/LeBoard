import {ArtifactStore,ArtifactError} from './artifacts';
import {enqueuePersonalEventInTransaction} from './personal-agent-runtime';

/** Registration and delivery are separate retryable steps. The existing runtime consumes this queue. */
export function enqueueSourceTutorEvent(store:ArtifactStore,artifactId:string,sourceKey:string){
  const db=store.db;
  db.exec('BEGIN IMMEDIATE');
  try{
    const current=store.revision(artifactId),source=current.manifest.source;
    if(!source||source.key!==sourceKey)throw new ArtifactError('ARTIFACT_EVENT_SOURCE_MISMATCH',400);
    store.resolveCitation(artifactId,source.sha256);
    const tables=db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name IN ('personal_agents','personal_agent_events')").all();
    if(tables.length!==2)throw new ArtifactError('TUTOR_EVENT_QUEUE_UNAVAILABLE');
    const event=enqueuePersonalEventInTransaction(db,'tutor',{type:'source-added',source:'artifact-registry',key:`${artifactId}:${current.revision}`,
      payload:{artifactId,revision:current.revision,sourceKey,sha256:source.sha256,url:`/bibliotheque/${encodeURIComponent(artifactId)}?revision=${current.revision}`}});
    db.exec('COMMIT');return {artifactId,revision:current.revision,event};
  }catch(error){db.exec('ROLLBACK');throw error;}
}
