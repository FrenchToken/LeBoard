import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {GithubSource} from '../server/github';
import {appendDeviationBody} from '../server/work-deviations';
import type {WorkDeviation} from '../shared/work';

const deviation=():WorkDeviation=>({id:randomUUID(),ticketId:'github:synthetic',assignmentId:randomUUID(),sessionId:'claude:'+randomUUID(),
 at:'2026-11-08T12:00:00.000Z',fact:'The provider rejects a field.',choice:'Omit the field.',undo:'Restore the field after the fix.',important:false,cardId:null});
const runtime={home:process.env.HOME!,dataDir:process.env.MASTER_BOARD_DATA_DIR!,port:0,demo:false,config:{sessionRoots:[]}};
const refused={message:'WORK_DEVIATION_CONDITIONAL_WRITE_UNSUPPORTED'};

test('a concurrent owner edit survives because an unguarded deviation body write is refused',async()=>{
 const initial='## Problem\nSynthetic export.\n',edit='\nOwner added a recovery requirement.\n';let body=initial,patches=0;
 const source=new GithubSource(runtime,async(_command,args)=>{
  if(!args.includes('-X')){
   const read=body;body+=edit;return {body:read};
  }
  patches++;body=args[args.indexOf('-f')+1].slice('body='.length);return {body};
 });
 await assert.rejects(source.appendDeviation('sample/board',12,deviation()),refused);
 assert.equal(body,initial+edit);assert.equal(patches,0);
});

test('two competing deviation writers cannot acknowledge an append that overwrites the other',async()=>{
 let body='## Problem\nSynthetic export.\n',reads=0,patches=0;
 let release!:()=>void;const bothRead=new Promise<void>(done=>{release=done;});
 const run=async(_command:string,args:string[])=>{
  if(!args.includes('-X')){
   const read=body;if(++reads===2)release();await bothRead;return {body:read};
  }
  patches++;body=args[args.indexOf('-f')+1].slice('body='.length);return {body};
 };
 const a=deviation(),b=deviation(),outcomes=await Promise.allSettled([
  new GithubSource(runtime,run).appendDeviation('sample/board',12,a),
  new GithubSource(runtime,run).appendDeviation('sample/board',12,b),
 ]);
 for(let i=0;i<outcomes.length;i++){
  const outcome=outcomes[i];
  if(outcome.status==='fulfilled')assert.ok(body.includes([a,b][i].id),'Every acknowledged append must survive.');
  else assert.equal(outcome.reason.message,refused.message);
 }
 assert.equal(outcomes.filter(r=>r.status==='fulfilled').length,0,'No unsafe body replacement can succeed.');
 assert.equal(patches,0);assert.equal(body,'## Problem\nSynthetic export.\n');
});

test('a previously mirrored deviation is confirmed without rewriting the issue body',async()=>{
 const row=deviation(),body=appendDeviationBody('## Problem\nSynthetic export.\n',row)+'\nOwner added a recovery requirement.\n';
 const methods:string[]=[];
 const source=new GithubSource(runtime,async(_command,args)=>{methods.push(args.includes('-X')?args[args.indexOf('-X')+1]:'GET');return {body};});
 await source.appendDeviation('sample/board',12,row);assert.deepEqual(methods,['GET']);
});
