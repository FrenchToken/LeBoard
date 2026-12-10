import {createHash} from 'node:crypto';
import type {ArtifactSummary,ArtifactAddition,ArtifactCitation} from '../shared/artifacts';
import type {WorkIndexLint,WorkLinkIndex,WorkLinkProvenance} from '../shared/work';

/** Read-only diagnostics from declared provenance. No model call or inferred contradiction. */
export function lintKnowledge(artifacts:ArtifactSummary[],index:WorkLinkIndex,citationAvailable?:(artifactId:string,sha256:string)=>boolean):WorkIndexLint[]{
  const byId=new Map(artifacts.map(a=>[a.id,a])),items=new Map<string,WorkIndexLint>();
  const proof=(a:ArtifactSummary,field:string):WorkLinkProvenance=>({source:'artifact-manifest',sourceId:a.id,revision:a.revision,field,observedAt:a.registeredAt,attributedBy:a.creator?`${a.creator.provider}:${a.creator.nativeId}`:null});
  const add=(item:Omit<WorkIndexLint,'id'>)=>{
    const id=createHash('sha256').update(JSON.stringify([item.kind,item.code,item.entity,item.additionId,item.reference])).digest('hex').slice(0,24);
    const old=items.get(id);
    items.set(id,{id,...item,provenance:old?[...old.provenance,...item.provenance.filter(p=>!old.provenance.some(q=>JSON.stringify(p)===JSON.stringify(q)))]:item.provenance});
  };
  const pin=(source:ArtifactAddition['source']):ArtifactCitation[]=>source.artifactId&&source.sha256&&source.locator?[{artifactId:source.artifactId,sha256:source.sha256,locator:source.locator}]:[];
  const linked=new Set<string>();
  for(const r of index.relations)if(r.kind!=='author'){
    if(r.from.kind==='artifact')linked.add(r.from.id);
    if(r.to.kind==='artifact')linked.add(r.to.id);
  }
  // External work links stay inspectable in index.unresolved without becoming knowledge defects.
  for(const unresolved of index.unresolved)if(unresolved.targetKind==='artifact'||unresolved.targetKind==='concept')add({kind:'broken-reference',code:unresolved.reason==='missing'?'MISSING_REFERENCE':unresolved.reason==='ambiguous'?'AMBIGUOUS_REFERENCE':'CONFLICTING_REFERENCE',
    entity:unresolved.from,reference:unresolved.reference,related:[],message:`A ${unresolved.reason} reference needs review.`,provenance:[unresolved.provenance],citations:[]});
  for(const a of artifacts){
    const entity={kind:'artifact' as const,id:a.id};
    for(const [i,addition] of (a.additions??[]).entries()){
      const citations=pin(addition.source),base={entity,additionId:addition.id,related:[] as WorkIndexLint['related'],provenance:[proof(a,`additions[${i}].source`)],citations};
      if(!citations.length)add({...base,kind:'broken-reference',code:'UNPINNED_SOURCE',message:'This historical addition has no exact source citation.'});
      else {
        const citation=citations[0],source=byId.get(citation.artifactId);
        if(!source)add({...base,kind:'broken-reference',code:'MISSING_REFERENCE',reference:citation.artifactId,message:'The cited source is unavailable.'});
        else {
          linked.add(a.id);linked.add(source.id);
          if(citationAvailable&&!citationAvailable(source.id,citation.sha256))add({...base,kind:'broken-reference',code:'SOURCE_VERSION_MISSING',reference:citation.sha256,related:[{kind:'artifact',id:source.id}],message:'The cited source version is unavailable.'});
          else if(source.source){
            const version=source.source.versions.find(v=>v.sha256===citation.sha256);
            if(!version&&!citationAvailable)add({...base,kind:'broken-reference',code:'SOURCE_VERSION_MISSING',reference:citation.sha256,related:[{kind:'artifact',id:source.id}],message:'The cited source version is unavailable.'});
            else if(version?.supersededBy)add({...base,kind:'superseded-claim',code:'SOURCE_VERSION_SUPERSEDED',reference:citation.sha256,related:[{kind:'artifact',id:source.id}],message:'This addition cites an older source version. Review the claim; it is not automatically false.'});
          }
        }
      }
      for(const direction of ['supersedes','supersededBy'] as const){
        const ref=addition[direction];if(!ref)continue;
        const other=byId.get(ref.artifactId),target=other?.additions?.find(x=>x.id===ref.additionId),reference=`${ref.artifactId}:${ref.additionId}`;
        const provenance=[proof(a,`additions[${i}].${direction}`)];
        if(!other||!target){add({...base,kind:'broken-reference',code:'ADDITION_MISSING',reference,message:'The referenced addition is unavailable.',provenance});continue;}
        linked.add(a.id);linked.add(other.id);
        const older=direction==='supersedes'?other:a,oldAddition=direction==='supersedes'?target:addition,newer=direction==='supersedes'?a:other;
        const replacement=direction==='supersedes'?addition:target;
        add({kind:'superseded-claim',code:'ADDITION_SUPERSEDED',entity:{kind:'artifact',id:older.id},additionId:oldAddition.id,reference:`${newer.id}:${replacement.id}`,
          related:[{kind:'artifact',id:newer.id}],message:'The Tutor recorded a replacement for this addition.',provenance,citations:pin(oldAddition.source)});
      }
    }
    for(const [i,contradiction] of (a.contradictions??[]).entries())if(contradiction.status==='open'){
      add({kind:'contradiction',code:'CONTRADICTION_RECORDED',entity,additionId:contradiction.additionId,reference:contradiction.id,
        related:[{kind:'artifact',id:contradiction.source.artifactId}],message:contradiction.reason,provenance:[proof(a,`contradictions[${i}]`)],citations:[contradiction.source]});
      if(byId.has(contradiction.source.artifactId)){linked.add(a.id);linked.add(contradiction.source.artifactId);}
      if(!byId.has(contradiction.source.artifactId)||citationAvailable&&!citationAvailable(contradiction.source.artifactId,contradiction.source.sha256))add({kind:'broken-reference',code:'SOURCE_VERSION_MISSING',entity,additionId:contradiction.additionId,reference:contradiction.source.sha256,
        related:[{kind:'artifact',id:contradiction.source.artifactId}],message:'The recorded contradiction cites an unavailable version.',provenance:[proof(a,`contradictions[${i}].source`)],citations:[contradiction.source]});
    }
  }
  for(const a of artifacts)if(!linked.has(a.id))add({kind:'orphan',code:'UNLINKED_ARTIFACT',entity:{kind:'artifact',id:a.id},related:[],
    message:'This artifact has no content relationship. An author alone does not connect its content.',provenance:[proof(a,'links')],citations:[]});
  return [...items.values()].sort((a,b)=>a.kind.localeCompare(b.kind)||a.id.localeCompare(b.id));
}
