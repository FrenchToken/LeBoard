import type {ArtifactManifest,ArtifactQuestion,ArtifactResponseRoute,ArtifactAnswerDelivery} from '../shared/artifacts';

/** Filing, topic names and capability mappings never select a response recipient. */
export function artifactResponseRoute(manifest:ArtifactManifest,question:ArtifactQuestion):ArtifactResponseRoute{
  const context=manifest.context??'unspecified';
  const recipient=question.recipient??(context==='work'?'author':question.purpose==='practice'?'review':'none');
  return {
    context,
    recipient:recipient==='review'&&question.purpose!=='practice'?'none':recipient,
    target:recipient==='author'?manifest.creator:null,
    learningEligible:question.purpose==='practice',
    basis:manifest.context||question.recipient?'authored':'legacy',
  };
}

const retryableCodes=new Set(['NATIVE_OWNED_ELSEWHERE','NATIVE_BUSY','NATIVE_HISTORY_CHANGED','NATIVE_PRESENCE_UNAVAILABLE',
  'NATIVE_OWNER_UNVERIFIED','NATIVE_OWNER_UNCERTAIN','NATIVE_DIRECTORY_MISSING','NATIVE_HISTORY_UNAVAILABLE','NATIVE_MANAGED_ELSEWHERE',
  'NATIVE_HANDOFF_PENDING','PERSONAL_RUN_BUSY','PERSONAL_RUN_UNCERTAIN']);
export function canRetryArtifactDelivery(delivery:ArtifactAnswerDelivery):boolean{
  return delivery.state==='blocked'&&delivery.route.target!==null&&retryableCodes.has(delivery.code??'');
}
