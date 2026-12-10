import type { WorkBriefEdition, WorkBriefSnapshot, WorkText } from '../shared/work-brief';
import { WorkBriefStore } from './work-brief-store';
import { workDate, workWindow } from './work-brief-source';
const t=(en:string,fr:string):WorkText=>({en,fr});
export function seedDemoWorkBrief(store:WorkBriefStore,now=new Date()){
  const date=workDate(now);if(store.get(date))return;
  const window=workWindow(date),last=window.sourceDate+'T16:10:00Z';
  const sessions:WorkBriefEdition['sessions']=[
    {id:'demo:codex',nativeId:'11111111-1111-4111-8111-000000000001',provider:'codex',title:'Make notifications reliable',cwd:'/demo/workspace',parentId:null,lastInteractionAt:last,messages:24,readState:'read',summary:t('The notification retry was implemented and its failure case was checked. Deployment is still a separate step.','La reprise des notifications a été implémentée et son cas d’échec vérifié. Le déploiement reste une étape distincte.')},
    {id:'demo:claude',nativeId:'11111111-1111-4111-8111-000000000002',provider:'claude',title:'Review settings',cwd:'/demo/workspace',parentId:null,lastInteractionAt:last,messages:16,readState:'read',summary:t('The settings review found one open retention choice. No user decision was recorded.','La revue des paramètres laisse un choix de conservation ouvert. Aucune décision utilisateur n’est enregistrée.')},
  ];
  const edition:WorkBriefEdition={id:`work:${date}`,date,...window,timezone:'Europe/Paris',status:'partial',startedAt:date+'T06:00:00Z',finishedAt:date+'T06:09:00Z',model:'gpt-6.1-sol',effort:'medium',stage:'finished',chunksDone:2,chunksTotal:2,nativeSessionIds:[],sessions,
    github:[{id:'example/workspace#14',url:'https://github.com/example/workspace/pull/14',repository:'example/workspace',number:14,kind:'pull',title:'Retry interrupted notifications',state:'open',draft:false,checkedAt:now.toISOString(),verification:'verified',sessionIds:['demo:codex']},
      {id:'example/workspace#21',url:'https://github.com/example/workspace/issues/21',repository:'example/workspace',number:21,kind:'issue',title:null,state:null,draft:null,checkedAt:now.toISOString(),verification:'unavailable',sessionIds:['demo:claude']}],
    summary:t('The retry fix is ready for review. One retention decision remains open before the settings work can continue.','Le correctif de reprise est prêt pour la revue. Un choix de conservation reste ouvert avant de poursuivre les paramètres.'),
    topics:[
      {id:'notifications',title:t('Finish the notification review','Terminer la revue des notifications'),summary:t('The failure path was reproduced and a retry was added. The conversation reports passing tests; deployment is not confirmed.','Le chemin d’échec a été reproduit et une reprise ajoutée. La conversation annonce des tests réussis ; le déploiement n’est pas confirmé.'),outcomes:[t('Implementation prepared; pull request remains open.','Implémentation préparée ; la pull request reste ouverte.')],decisions:[t('Reuse the same request ID on retry.','Réutiliser le même identifiant lors d’une reprise.')],nextStep:t('Resume the Codex conversation and inspect the failed-network case before approving the change.','Reprendre la conversation Codex et examiner le cas de coupure réseau avant d’approuver le changement.'),sessionIds:['demo:codex'],githubIds:['example/workspace#14']},
      {id:'retention',title:t('Decide how long to keep failed uploads','Décider combien de temps conserver les échecs'),summary:t('The settings review needs a retention period. The linked issue could not be checked this morning.','La revue des paramètres attend une durée de conservation. Le ticket lié n’a pas pu être vérifié ce matin.'),outcomes:[],decisions:[],nextStep:t('Open the Claude Code conversation and answer the retention question.','Ouvrir la conversation Claude Code et répondre à la question de conservation.'),sessionIds:['demo:claude'],githubIds:['example/workspace#21']},
    ],recall:[t('An acknowledged request can have completed even when its network reply was lost.','Une requête peut être terminée même si sa réponse réseau a été perdue.')],priorityTopicIds:['notifications','retention'],coverage:{filesScanned:4,messages:40,skippedRecords:0,excludedInternal:2,warnings:[]},error:null};
  store.save(edition);
  const earlier=new Date(Date.parse(date)-86400_000).toISOString().slice(0,10);
  store.save({...edition,id:`work:${earlier}`,date:earlier,...workWindow(earlier),status:'complete',github:[],topics:[{...edition.topics[0],githubIds:[]}],priorityTopicIds:['notifications']});
}
export function demoWorkActivity(now=new Date()):WorkBriefSnapshot['activityToday']{
  return {date:workDate(now),observedAt:now.toISOString(),warnings:[],sessions:[{id:'demo:codex',nativeId:'11111111-1111-4111-8111-000000000001',provider:'codex',title:'Make notifications reliable',cwd:'/demo/workspace',parentId:null,lastInteractionAt:now.toISOString(),messages:3,readState:'read',summary:null,latestText:'The user asked to inspect the retry test before continuing.'}]};
}
