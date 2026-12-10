import test from 'node:test';
import assert from 'node:assert/strict';
import {ticketPrFacts} from '../server/github-work-reconcile';
import {reconcileFixture,RECONCILE_PR} from './work-reconcile-fixture';
const pr=(url=RECONCILE_PR,body='Related to #7',state='MERGED')=>({__typename:'PullRequest',url,body,state,mergedAt:state==='MERGED'?'2026-10-29T10:00:00Z':null,repository:{nameWithOwner:'example/repo'}});
const result=(field:string,nodes:unknown[],hasNextPage=false,endCursor:string|null=null)=>({data:{repository:{issue:{[field]:{nodes,pageInfo:{hasNextPage,endCursor}}}}}});

test('GitHub reads paginate current closing links and verify referenced PR descriptions without branch inference',async()=>{
 const f=reconcileFixture(),calls:string[][]=[];try{
  const run=async(_c:string,args:string[])=>{calls.push(args);assert.ok(args.includes('graphql'));
   if(args.some(a=>a.includes('closedByPullRequestsReferences'))){assert.ok(args.some(a=>a.includes('includeClosedPrs:true')));
    return args.includes('cursor=page2')?result('closedByPullRequestsReferences',[]):result('closedByPullRequestsReferences',[pr()],true,'page2');}
   return result('timelineItems',[{source:pr('https://github.com/example/repo/pull/92','Fixes #7','OPEN')},{source:pr('https://github.com/example/repo/pull/93','See #7')},{source:{__typename:'Issue'}}]);
  };
  const facts=await ticketPrFacts(run,f.ticket,[],f.now);assert.equal(facts.complete,true);assert.equal(calls.length,3);
  assert.deepEqual(facts.prs.map(p=>[p.url,p.closingEvidence]),[[RECONCILE_PR,'github-linked'],['https://github.com/example/repo/pull/92','closing-keyword'],['https://github.com/example/repo/pull/93',null]]);
  assert.doesNotMatch(JSON.stringify(facts),/Related to|Fixes|branch|body/);
 }finally{f.db.close();}
});
test('explicit expected PRs absent from the issue timeline are read directly and retain open state',async()=>{
 const f=reconcileFixture();try{
  const run=async(_c:string,args:string[])=>args[1]==='graphql'?result(args.some(a=>a.includes('closedByPullRequestsReferences'))?'closedByPullRequestsReferences':'timelineItems',[]):
   {html_url:RECONCILE_PR,state:'open',merged_at:null,body:'Fixes #7'};
  const facts=await ticketPrFacts(run,f.ticket,[RECONCILE_PR],f.now);assert.equal(facts.prs[0].state,'open');assert.equal(facts.prs[0].closingEvidence,'closing-keyword');
 }finally{f.db.close();}
});
test('partial GraphQL data, repeated cursors and missing merge receipts fail closed',async()=>{
 const f=reconcileFixture();try{
  await assert.rejects(ticketPrFacts(async()=>({...result('closedByPullRequestsReferences',[pr()]),errors:[{message:'Unavailable'}]}),f.ticket,[],f.now),/LINKS_UNAVAILABLE/);
  await assert.rejects(ticketPrFacts(async()=>result('closedByPullRequestsReferences',[pr()],true,'same'),f.ticket,[],f.now),/LINKS_INCOMPLETE/);
  await assert.rejects(ticketPrFacts(async()=>result('closedByPullRequestsReferences',[{...pr(),mergedAt:null}]),f.ticket,[],f.now),/MERGE_UNVERIFIED/);
 }finally{f.db.close();}
});
