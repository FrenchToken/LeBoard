import { randomUUID } from 'node:crypto';
import type { NewsEdition, NewsSourceView, NewsText, NewsWeeklyReview } from '../shared/news';
import { NewsStore } from './news-store';
import { newsDate, mondayOf } from './news-pipeline';
export const DEMO_NEWS_SOURCES:NewsSourceView[]=[
 {id:'demo-paper',name:'Example Research',group:'papers',url:'https://example.com/research',feedUrl:null,kind:'primary',access:'public',note:'Synthetic test source.'},
 {id:'demo-code',name:'Example Engineering',group:'engineering',url:'https://example.com/engineering',feedUrl:null,kind:'primary',access:'public',note:'Synthetic test source.'},
 {id:'demo-economics',name:'Example Analysis',group:'analysis',url:'https://example.com/analysis',feedUrl:null,kind:'analysis',access:'mixed',note:'Synthetic test source.'},
 {id:'demo-community',name:'Example Community',group:'community',url:'https://example.com/community',feedUrl:null,kind:'community',access:'public',note:'Synthetic unavailable source.'},
 {id:'x-following',name:'X Following',group:'personal',url:'https://x.com/home',feedUrl:null,kind:'community',access:'personal',note:'No personal account is read in demo mode.'},
];
const tr=(en:string,fr:string):NewsText=>({en,fr});
export function seedDemoNews(store:NewsStore){
 const now=new Date(),date=newsDate(now),at=now.toISOString();
 if(store.edition(date))return;
 // The previous Paris calendar day is not always 24 elapsed hours ago.
 const yesterday=new Date(date+'T12:00:00Z');yesterday.setUTCDate(yesterday.getUTCDate()-1);
 const previous=yesterday.toISOString().slice(0,10);
 for(const day of [previous,date]){
  if(store.edition(day))continue;
  // Seed a fixture, not a job. Fresh installations deliberately keep routines disabled.
  const edition:NewsEdition={id:`news:${day}`,date:day,status:'running',scheduledAt:day+'T08:30:00Z',
    startedAt:day===date?at:yesterday.toISOString(),finishedAt:null,trigger:'manual',attempt:1,
    runs:[],coverage:[],items:[],brief:null,error:null};
  edition.items=[
   {id:'demo-item-paper',url:'https://example.com/research/memory',title:'A smaller memory footprint for serving',sourceId:'demo-paper',publishedAt:at,observedAt:at,kind:'primary',scope:'abstract',topics:['inference','research'],note:'Synthetic reading note: the abstract describes a memory-saving approach. No real experiment or paper is claimed.',claims:[{text:'The example abstract describes a memory trade-off.',basis:'stated-by-source'}],caveats:['Demo data. Only an abstract is represented.']},
   {id:'demo-item-code',url:'https://example.com/engineering/review',title:'A more visible review workflow',sourceId:'demo-code',publishedAt:at,observedAt:at,kind:'primary',scope:'full',topics:['coding','agents'],note:'Synthetic release note for checking the briefing interface.',claims:[],caveats:['This release is fictional.']},
   {id:'demo-item-economics',url:'https://example.com/analysis/capacity',title:'Compute capacity is not the same as useful throughput',sourceId:'demo-economics',publishedAt:at,observedAt:at,kind:'analysis',scope:'excerpt',topics:['economics','chips'],note:'Synthetic analysis preview. Its full article is not available in this fixture.',claims:[],caveats:['An example opinion, not measured market data.']},
  ];
  edition.coverage=DEMO_NEWS_SOURCES.map(s=>({sourceId:s.id,state:s.access==='personal'?'not-qualified':s.access==='mixed'?'paywalled':'read',checkedAt:s.access==='personal'?null:at,items:s.access==='personal'?0:1,note:s.access==='personal'?'Personal browser feed is not connected in the demo.':null}));
  edition.brief={lede:tr('A useful morning to look at inference efficiency, make agent reviews easier to inspect, and question what compute numbers actually measure. These are synthetic examples.','Une matinée pour examiner l’efficacité de l’inférence, rendre les revues d’agents plus lisibles et questionner les chiffres de capacité. Ces exemples sont synthétiques.'),stories:[
   {id:'demo-story-inference',headline:tr('The memory trade-off worth understanding','Le compromis mémoire à comprendre'),whatChanged:tr('This example paper explores a different way to keep serving memory bounded. Only its abstract is represented here.','Ce papier fictif explore une autre manière de limiter la mémoire en inférence. Seul son résumé est représenté ici.'),whyItMatters:tr('Memory pressure can limit how many requests you serve together. The conditions matter as much as the headline.','La pression mémoire peut limiter les requêtes traitées ensemble. Les conditions comptent autant que le résultat annoncé.'),nextStep:tr('Read the evaluation setup before considering a test.','Lis le protocole d’évaluation avant d’envisager un test.'),itemIds:['demo-item-paper'],depth:'deep',topics:['inference','research'],readingMinutes:8},
   {id:'demo-story-code',headline:tr('Make the review visible','Rendre la revue visible'),whatChanged:tr('A fictional release shows the review evidence beside the change.','Une version fictive présente les preuves de revue à côté du changement.'),whyItMatters:tr('It can make the next decision easier to inspect.','Cela peut rendre la prochaine décision plus facile à vérifier.'),nextStep:tr('Skim the example release notes.','Parcours les notes de version fictives.'),itemIds:['demo-item-code'],depth:'skim',topics:['coding','agents'],readingMinutes:3},
   {id:'demo-story-economics',headline:tr('Read the denominator','Vérifier ce que le chiffre mesure'),whatChanged:tr('This example analysis separates installed capacity from useful work.','Cette analyse fictive distingue capacité installée et travail utile.'),whyItMatters:tr('A large capacity figure needs utilization, workload and cost context.','Un chiffre de capacité demande un contexte d’utilisation, de charge et de coût.'),nextStep:tr('Save the question for your next infrastructure comparison.','Garde cette question pour ta prochaine comparaison d’infrastructure.'),itemIds:['demo-item-economics'],depth:'read',topics:['economics','chips'],readingMinutes:5},
  ],alsoNoted:[]};
  edition.status='partial';edition.finishedAt=at;
  edition.runs=[{id:randomUUID(),role:'reader',group:'papers',provider:'codex',model:'gpt-6-luna',effort:'max',nativeSessionId:'10000000-0000-4000-8000-000000000001',startedAt:at,finishedAt:at,outcome:'complete',error:null,items:3,inputTokens:1500,outputTokens:400},{id:randomUUID(),role:'coordinator',group:null,provider:'claude',model:'claude-opus-5-5',effort:'high',nativeSessionId:'20000000-0000-4000-8000-000000000002',startedAt:at,finishedAt:at,outcome:'complete',error:null,items:3,inputTokens:1800,outputTokens:600}];
  const unavailable=edition.coverage.find(c=>c.sourceId==='demo-community')!;
  Object.assign(unavailable,{state:'failed',items:0,note:'The synthetic endpoint returned HTTP 503.',reason:'source-unavailable',httpStatus:503,runId:edition.runs[0].id});
  if(day===date){
    edition.brief.coverageNote=tr('A fictional community feed is unavailable; the analysis is a preview. No real source was read.','Un flux communautaire fictif est indisponible ; l’analyse est un aperçu. Aucune source réelle n’a été lue.');
    edition.brief.stories.forEach((story,i)=>{story.priority=i===0?'know':i===1?'act':'watch';story.takeaway=i===0?tr('A fictional serving method trades memory use against batching capacity.','Une méthode fictive d’inférence échange consommation mémoire et capacité de traitement groupé.'):i===1?tr('A fictional review flow puts evidence beside each change.','Un flux de revue fictif place les preuves à côté des changements.'):tr('The example separates installed compute capacity from useful throughput.','L’exemple distingue capacité de calcul installée et débit utile.');});
  }
  store.saveEdition(edition);
 }
 store.setSchedule({dailyAutomationId:'demo-daily',personalAutomationId:'demo-personal',weeklyAutomationId:'demo-weekly',installedAt:at});
 const review:NewsWeeklyReview={id:'30000000-0000-4000-8000-000000000003',weekOf:mondayOf(date),createdAt:at,summary:tr('This example week suggests a small increase in inference coverage. No skill level is assessed.','Cette semaine fictive propose un peu plus d’inférence. Aucun niveau de compétence n’est évalué.'),changes:[{topic:'inference',before:1,after:1.15,reason:tr('Three synthetic technical requests mention inference.','Trois demandes techniques fictives mentionnent l’inférence.'),evidence:{more:0,less:0,saved:0,done:0,requests:3}}],traces:{from:new Date(now.getTime()-7*86400_000).toISOString(),to:at,sessions:2,requests:3,topics:[{topic:'inference',count:3}],excluded:0,truncated:false,enabled:true},run:{id:randomUUID(),role:'weekly',group:null,provider:'claude',model:'claude-opus-5-5',effort:'high',nativeSessionId:null,startedAt:at,finishedAt:at,outcome:'complete',error:null,items:1,inputTokens:null,outputTokens:null},revertedAt:null};
 if(!store.latestWeekly())store.applyWeekly(review);
}
