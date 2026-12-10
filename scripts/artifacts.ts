import { boardTimezone } from '../shared/board-settings';
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { parseArgs } from 'node:util';
import { loadRuntime } from '../server/config';
import { BoardStore } from '../server/store';
import { ArtifactStore, CourseSchema } from '../server/artifacts';
import { currentRunId } from '../server/run-provenance';
import { enqueueSourceTutorEvent } from '../server/artifact-tutor-event';
import { prepareRegistration } from '../server/artifact-registration';

const runtime=loadRuntime(),db=new BoardStore(join(runtime.dataDir,'board.sqlite')),store=new ArtifactStore(db.db,runtime);
const [command,...args]=process.argv.slice(2),[file,...options]=args;
const opt=(key:string)=>{const i=options.indexOf(key);return i>=0?options[i+1]:undefined;};
try{
  let result:unknown;
  if(command==='register'){
    if(!file)throw new Error('Provide a manifest JSON path.');
    const manifest=JSON.parse(readFileSync(file,'utf8'));
    if(!manifest.document&&!options.includes('--original'))throw new Error('Author a native document.json for the Board page. See docs/artifacts.md. Use --original only to retain an explicitly requested legacy page or external link.');
    result=store.register(prepareRegistration(store,manifest,process.env),opt('--bundle')?resolve(opt('--bundle')!):undefined,opt('--expected'),currentRunId());
  }else if(command==='tutor-event'){
    const {values}=parseArgs({args,options:{kind:{type:'string'},artifact:{type:'string'},'source-key':{type:'string'}}});
    if(values.kind!=='source-added'||!values.artifact||!values['source-key'])throw new Error('Use tutor-event --kind source-added --artifact ID --source-key KEY.');
    result=enqueueSourceTutorEvent(store,values.artifact,values['source-key']);
  }else if(command==='origin'){
    if(!file||!opt('--expected'))throw new Error('Provide an artifact ID and --expected CURRENT_REVISION.');
    result=store.setOrigin(file,{kind:opt('--kind'),...(opt('--url')?{url:opt('--url')}: {})},opt('--expected')!);
  }else if(command==='course'){
    if(!file)throw new Error('Provide a consolidated course JSON path.');
    const doc=CourseSchema.parse(JSON.parse(readFileSync(file,'utf8')));
    result=store.putCourse(doc,opt('--expected')??null);
  }else if(command==='list')result={artifacts:store.list(),courses:store.courses()};
  else if(command==='get'){
    if(!file)throw new Error('Provide an artifact or course ID.');
    result=options.includes('--course')?store.course(file):store.detail(file,opt('--revision'));
  }
  else if(command==='evening'){
    const snapshot=store.courses(),date=new Intl.DateTimeFormat('en-CA',{timeZone:boardTimezone()}).format(new Date());
    const pending=snapshot.courses.flatMap(c=>c.next.map(q=>({courseId:c.id,course:c.title,...q,url:`http://127.0.0.1:${runtime.port}/bibliotheque/${q.artifactId}`})));
    const run={date,at:new Date().toISOString(),status:snapshot.problems.length?'partial':'complete',courseCount:snapshot.courses.length,
      next:pending.slice(0,1),coverage:snapshot.problems,meaning:'Prepared course reminder. No attempt, review or mastery was inferred.'};
    const dir=join(runtime.dataDir,'artifacts','evening');mkdirSync(dir,{recursive:true,mode:0o700});
    writeFileSync(join(dir,date+'.json'),JSON.stringify(run,null,2)+'\n',{mode:0o600});
    writeFileSync(join(runtime.dataDir,'artifacts','evening.json'),JSON.stringify({...snapshot.evening,lastRun:run.at})+'\n',{mode:0o600});
    result=run;
  }else throw new Error('Commands: register MANIFEST --bundle DIR [--original] | tutor-event --kind source-added --artifact ID --source-key KEY | origin ID --kind external|work [--url URL] --expected REVISION | course FILE [--expected REVISION] | list | get ID [--course | --revision HASH] | evening');
  console.log(JSON.stringify(result,null,2));
}catch(error){console.error(error instanceof Error?error.message:'Artifact operation failed');process.exitCode=1;}
finally{db.close();}
