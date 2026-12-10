import type {Ticket} from '../shared/contracts';
import type {TicketPrFact,TicketPrFacts} from '../shared/work-reconcile';
import {closesTicket,PR_URL} from './work-reconcile-rules';
import type {runJson} from './commands';

const fields='url state mergedAt body repository{nameWithOwner}';
const linkedQuery=`query($owner:String!,$repo:String!,$number:Int!,$cursor:String){repository(owner:$owner,name:$repo){issue(number:$number){closedByPullRequestsReferences(first:100,after:$cursor,includeClosedPrs:true){nodes{${fields}}pageInfo{hasNextPage endCursor}}}}}`;
const referencedQuery=`query($owner:String!,$repo:String!,$number:Int!,$cursor:String){repository(owner:$owner,name:$repo){issue(number:$number){timelineItems(first:100,after:$cursor,itemTypes:[CROSS_REFERENCED_EVENT]){nodes{... on CrossReferencedEvent{source{__typename ... on PullRequest{${fields}}}}}pageInfo{hasNextPage endCursor}}}}}`;

/** Fresh, bounded, complete GitHub reads. No branch inference, cached success after failure, or retained PR text. */
export async function ticketPrFacts(run:typeof runJson,ticket:Ticket,expected:string[],now=()=>new Date().toISOString()):Promise<TicketPrFacts>{
 const repo=ticket.repository?.match(/^([\w.-]+)\/([\w.-]+)$/);if(!repo||!ticket.number)throw Error('RECONCILE_ISSUE_REQUIRED');
 const facts=new Map<string,TicketPrFact>();
 const add=(row:any,linked:boolean)=>{
  if(!PR_URL.test(row?.url??'')||!['OPEN','CLOSED','MERGED'].includes(row.state)||typeof row.body!=='string'||typeof row.repository?.nameWithOwner!=='string')throw Error('RECONCILE_PR_INVALID');
  if(row.state==='MERGED'&&!Number.isFinite(Date.parse(row.mergedAt)))throw Error('RECONCILE_MERGE_UNVERIFIED');
  const prior=facts.get(row.url),closingEvidence=linked||prior?.closingEvidence==='github-linked'?'github-linked':closesTicket(row.body,row.repository.nameWithOwner,ticket)?'closing-keyword':null;
  facts.set(row.url,{url:row.url,state:row.state.toLowerCase(),mergedAt:row.mergedAt??null,closingEvidence});
 };
 for(const [field,query] of [['closedByPullRequestsReferences',linkedQuery],['timelineItems',referencedQuery]]){
  let cursor:string|undefined;const seen=new Set<string>();
  for(let page=0;page<20;page++){
   const args=['api','graphql','-f',`query=${query}`,'-f',`owner=${repo[1]}`,'-f',`repo=${repo[2]}`,'-F',`number=${ticket.number}`,...(cursor?['-f',`cursor=${cursor}`]:[])];
   const result=await run('gh',args),connection=result?.data?.repository?.issue?.[field];
   if(result?.errors?.length||!Array.isArray(connection?.nodes)||typeof connection?.pageInfo?.hasNextPage!=='boolean')throw Error('RECONCILE_LINKS_UNAVAILABLE');
   for(const node of connection.nodes){
    if(field==='closedByPullRequestsReferences')add(node,true);
    else {if(!node?.source?.__typename)throw Error('RECONCILE_REFERENCE_UNAVAILABLE');if(node.source.__typename==='PullRequest')add(node.source,false);}
   }
   if(!connection.pageInfo.hasNextPage)break;
   const next=connection.pageInfo.endCursor;
   if(page===19||typeof next!=='string'||!next||seen.has(next))throw Error('RECONCILE_LINKS_INCOMPLETE');
   seen.add(next);cursor=next;
  }
 }
 for(const url of expected){
  if(facts.has(url))continue;const match=PR_URL.exec(url);if(!match)throw Error('RECONCILE_PR_URL_INVALID');
  const row=await run('gh',['api',`repos/${match[1]}/pulls/${match[2]}`]);
  if(row?.html_url!==url||!['open','closed'].includes(row.state))throw Error('RECONCILE_PR_UNAVAILABLE');
  add({url,state:row.merged_at?'MERGED':row.state.toUpperCase(),mergedAt:row.merged_at,body:row.body??'',repository:{nameWithOwner:match[1]}},false);
 }
 return {checkedAt:now(),complete:true,prs:[...facts.values()]};
}
