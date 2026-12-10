import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {GithubSource} from '../server/github';

test('repository issues include unassigned tickets once, while moves target only the selected project and preserve conflicts',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'board-gh-'));let status='Backlog',writes=0,timeout=false,projectsOffline=false,fullReads=0,itemOffline=false;
 const project=(id:string,s:string)=>({id:'ITEM_'+id,project:{id,number:1,title:id,url:'https://github.com/test/project',fields:{nodes:[{id:'FIELD_'+id,name:'Status',options:[{id:'OPT_back',name:'Backlog'},{id:'OPT_doing',name:'En cours'}]}]}},fieldValueByName:{name:s}});
 const run=async(_command:string,args:string[])=>{
  if(args[0]==='api' && args[1].startsWith('repos/')){fullReads++;return [
   {node_id:'ISSUE_1',number:1,title:'Task',body:'',state:'open',html_url:'https://github.com/test/demo/issues/1'},
   {node_id:'ISSUE_2',number:2,title:'No project',state:'closed',html_url:'https://github.com/test/demo/issues/2'},
   {node_id:'PR_3',number:3,pull_request:{},state:'open'},
  ];}
  if(args[1]==='graphql'){
   if(args.some(a=>a.includes('on ProjectV2Item{id status'))){
    if(itemOffline)throw Error('rate limit');
    const id=args.find(a=>a.startsWith('id='))!.slice(3);return {data:{node:{id,status:{name:id==='ITEM_PVT_real'?status:'Backlog'}}}};
   }
   if(projectsOffline)throw Error('rate limit');
   if(args.some(a=>a.includes('nodes(ids:$ids)')))return {data:{nodes:[project('PVT_real',status).project,project('PVT_other','Backlog').project]}};
   return {data:{repository:{issues:{nodes:[{id:'ISSUE_1',projectItems:{totalCount:2,nodes:[project('PVT_real',status),project('PVT_other','Backlog')]}},{id:'ISSUE_2',projectItems:{totalCount:0,nodes:[]}}],pageInfo:{hasNextPage:false}}}}};
  }
  writes++;assert.ok(args.includes('ITEM_PVT_real'));assert.ok(args.includes('PVT_real'));assert.ok(args.includes('FIELD_PVT_real'));assert.ok(args.includes('OPT_doing'));status='En cours';if(timeout)throw Error('lost acknowledgement');return {};
 };
 const source=new GithubSource({home:dir,dataDir:dir,demo:false,port:1,config:{sessionRoots:[],github:{owner:'test',project:1,repository:'test/demo'}}},run);
 try{
  const snap=await source.get();assert.equal(snap.tickets.length,2);assert.equal(snap.tickets[1].issueState,'closed');assert.deepEqual(snap.tickets[1].projects,[]);assert.equal(snap.tickets[0].projects?.length,2);
  assert.equal((await source.move('github:ISSUE_1','En cours','Backlog')).outcome,'failed');assert.equal(writes,0);
  assert.equal((await source.move('github:ISSUE_1','En cours','Terminé','PVT_real')).outcome,'conflict-before-write');assert.equal(writes,0);
  let guarded=false;
  assert.equal((await source.move('github:ISSUE_1','En cours','Backlog','PVT_real',ticket=>{guarded=true;assert.equal(ticket.projects?.[0].status,'Backlog');return false;})).outcome,'conflict-before-write');
  assert.equal(guarded,true);assert.equal(writes,0,'A local blocker rechecked after the fresh GitHub read prevents the write');
  const readsBefore=fullReads;
  const moved=await source.move('github:ISSUE_1','En cours','Backlog','PVT_real');assert.equal(fullReads,readsBefore,'A move reads the one item, never every issue again');assert.equal((await source.get()).tickets[0].projects?.find(p=>p.projectId==='PVT_real')?.status,'En cours','The cached read shows the move at once');assert.equal(moved.outcome,'confirmed');assert.equal(moved.ticket?.status,'Ouvert');assert.equal(moved.ticket?.projects?.find(p=>p.projectId==='PVT_other')?.status,'Backlog');assert.equal(writes,1);
  status='Backlog';timeout=true;const uncertain=await source.move('github:ISSUE_1','En cours','Backlog','PVT_real');assert.equal(uncertain.outcome,'uncertain');assert.equal(uncertain.observedStatus,'En cours');assert.equal(writes,2);
  status='Backlog';timeout=false;itemOffline=true;const fallback=await source.move('github:ISSUE_1','En cours','Backlog','PVT_real');assert.equal(fallback.outcome,'uncertain','Without the item read, the write is never reported as confirmed');assert.ok(fullReads>readsBefore,'A failed item read falls back to the full source read');itemOffline=false;
  status='En cours';const stale=await source.move('github:ISSUE_1','Backlog','Backlog','PVT_real');assert.equal(stale.outcome,'conflict-before-write','The live item read catches a change made elsewhere');assert.equal(stale.observedStatus,'En cours');
  projectsOffline=true;const partial=await source.get(true);assert.equal(partial.tickets.length,2);assert.equal(partial.repositoryCoverage?.projectsComplete,false);assert.equal(partial.projects?.[0].available,false);assert.equal(partial.tickets[0].projects?.length,2);
 }finally{await rm(dir,{recursive:true,force:true})}
});
