import {mkdtempSync,mkdirSync,writeFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {randomUUID,createHash} from 'node:crypto';
import {BoardStore} from '../server/store';
import {ArtifactStore} from '../server/artifacts';
import {KnowledgeChangeStore} from '../server/knowledge-changes';
import {LibraryStore} from '../server/library';
import type {ArtifactManifest} from '../shared/artifacts';
import type {LibraryTree,LibraryPath,LibraryCommand} from '../shared/library';
export const libraryActor={role:'tutor' as const,agentName:'Tutor',provider:'claude' as const,nativeSessionId:'10000000-0000-4000-8000-000000000001'};
export const fileHash=(text:string)=>createHash('sha256').update(text).digest('hex');
export const treeInput=():LibraryTree=>({schema:'board.library-tree/1',writtenBy:'tutor',builtAt:'2026-10-29',axes:[{id:'systems',label:{en:'Systems',fr:'Systèmes'},competences:['core:state']}],topics:[
 {id:'state-group',kind:'group',title:'State',axis:'systems',parent:null,homeArtifactId:null,homeKind:null,aliases:[],learning:null},
 {id:'retry',kind:'topic',title:'Retries',axis:'systems',parent:'state-group',homeArtifactId:'lesson',homeKind:'transitional',aliases:['old-retry'],learning:null},
 {id:'durable-state',kind:'topic',title:'Durable state',axis:'systems',parent:'state-group',homeArtifactId:'savoir-state',homeKind:'savoir',aliases:['old-state'],learning:{since:'2026-10-20',goals:['Explain retained state.'],prerequisites:['retry']}},
]});
export const pathInput=(id='course-old'):LibraryPath=>({schema:'board.path/1',id,title:'A synthetic path',steps:[{id:'verify-q',title:'Explain retained state',estMinutes:10,kind:'verify',refs:[{artifactId:'lesson',questionId:'q'}],sourcePart:'part-1'}],next:'verify-q'});
export function libraryFixture(){
 const root=mkdtempSync(join(tmpdir(),'board-library-')),learning=join(root,'learning');mkdirSync(join(learning,'tutor/library/paths'),{recursive:true});mkdirSync(join(learning,'courses'));
 writeFileSync(join(learning,'competences.md'),'UNCHANGED_COMPETENCE_LEVELS');
 const runtime={home:root,dataDir:join(root,'data'),port:47831,demo:true,config:{sessionRoots:[],personal:{learningRoot:learning}}};
 const db=new BoardStore(join(root,'board.sqlite')),artifacts=new ArtifactStore(db.db,runtime),knowledge=new KnowledgeChangeStore(db.db,learning),library=new LibraryStore(knowledge,artifacts);
 const manifests=new Map<string,ArtifactManifest>(),bundles=new Map<string,string>();
 for(const id of ['lesson','savoir-state']){
  const bundle=join(root,id);mkdirSync(bundle);bundles.set(id,bundle);
  const manifest:ArtifactManifest={schema:'master-board.artifact/1',id,title:id,kind:'explanation',summary:'Synthetic.',document:'document.json',creator:null,links:[],conceptIds:[],questions:[],...(id==='lesson'?{courseId:'course-old'}:{})};
  const blocks:any[]=[{id:'intro',type:'text',markdown:'A public introduction.'},{id:'verifier',type:'heading',level:2,text:'Verify'}];
  if(id==='lesson'){
   manifest.questions=[{id:'q',title:'Predict retained state',prompt:'What remains?',purpose:'practice',intent:'understanding',taskId:'case-a',revealPolicy:'review-only',reference:'PRIVATE_REFERENCE',guidance:{hint1:'FIRST_HINT',hint2:'SECOND_HINT',solution:'PRIVATE_SOLUTION'}}];
   blocks.push({id:'question-block',type:'question',questionId:'q'},...(['hint1','hint2','solution'] as const).map(stage=>({id:stage,type:'aid',questionId:'q',stage})));
  }
  writeFileSync(join(bundle,'document.json'),JSON.stringify({schema:'master-board.document/1',lang:'en',blocks}));artifacts.register(manifest,bundle);manifests.set(id,manifest);
 }
 const file=(relative:string,value:unknown)=>{const text=JSON.stringify(value,null,1)+'\n';writeFileSync(join(learning,relative),text);return fileHash(text);};
 const tree=(value=treeInput(),requestId=randomUUID(),expectedRevision=library.tree().revision)=>{const input:LibraryCommand={command:'import-tree',requestId,expectedRevision,reason:'Import the reviewed synthetic tree.',sha256:file('tutor/library/tree.json',value)};return {input,result:library.write(libraryActor,input)};};
 const path=(value=pathInput())=>{const input:LibraryCommand={command:'import-path',requestId:randomUUID(),id:value.id,expectedRevision:knowledge.get({kind:'path',id:value.id})?.revision??null,reason:'Import the reviewed synthetic path.',sha256:file(`tutor/library/paths/${value.id}.json`,value)};return {input,result:library.write(libraryActor,input)};};
 return {root,learning,runtime,db,artifacts,knowledge,library,manifests,bundles,file,tree,path,close(){db.close();rmSync(root,{recursive:true,force:true});}};
}
