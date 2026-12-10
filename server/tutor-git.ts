import { execFileSync } from 'node:child_process';
import { lstatSync, realpathSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';

export class TutorGitError extends Error {constructor(readonly code:string){super(code);}}
const fail=(code:string):never=>{throw new TutorGitError(code);};
const permitted=(path:string)=>/^(?:tutor\/journal\/[^/]+\.md|courses\/[^/]+\.json|tutor\/domain-proposals\.json|competences\.md|concepts\.md)$/.test(path);

/** One argument grammar, no shell evaluation, repository relocation or implicit
 * all-index commit. Answer-bearing knowledge files deliberately stay out of Git. */
export function tutorGit(rootInput:string,argv:string[]){
  const root=realpathSync(rootInput);
  const env={...process.env};
  for(const key of Object.keys(env))if(key.startsWith('GIT_'))delete env[key];
  const git=(args:string[])=>execFileSync('git',['-C',root,'-c','core.hooksPath=/dev/null','-c','commit.gpgsign=false',...args],{env,encoding:'utf8',maxBuffer:2_000_000,stdio:['ignore','pipe','pipe']});
  if(realpathSync(git(['rev-parse','--show-toplevel']).trim())!==root)fail('TUTOR_GIT_ROOT_MISMATCH');
  const [operation,...rest]=argv;
  if(operation!=='add'&&operation!=='commit')fail('TUTOR_GIT_OPERATION');
  const marker=rest.indexOf('--');if(marker<0)fail('TUTOR_GIT_EXPLICIT_PATHS');
  const options=rest.slice(0,marker),paths=rest.slice(marker+1),messages:string[]=[];
  if(!paths.length||paths.length>40)fail('TUTOR_GIT_EXPLICIT_PATHS');
  if(operation==='add'&&options.length)fail('TUTOR_GIT_OPTIONS');
  if(operation==='commit'){
    for(let i=0;i<options.length;i+=2){
      if(options[i]!=='-m'||!options[i+1]?.trim()||options[i+1].length>10_000||options[i+1].includes('\0'))fail('TUTOR_GIT_OPTIONS');
      messages.push(options[i+1]);
    }
    if(!messages.length||messages.length>3)fail('TUTOR_GIT_MESSAGE_REQUIRED');
  }
  const checked=paths.map(path=>{
    if(!path||path.startsWith('-')||/[\0\n\r*?\[\]:]/.test(path)||path.split(/[\\/]/).includes('..'))fail('TUTOR_GIT_PATH');
    const target=resolve(root,path),local=relative(root,target).split(sep).join('/');
    if(isAbsolute(local)||!permitted(local))fail('TUTOR_GIT_PATH');
    let component=root;
    for(const piece of local.split('/')){
      component=join(component,piece);
      try{if(lstatSync(component).isSymbolicLink())fail('TUTOR_GIT_PATH_ALIAS');}
      catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}
    }
    return local;
  });
  const pathsOnce=[...new Set(checked)];
  if(operation==='add')git(['add','--',...pathsOnce]);
  else git(['commit','--only',...messages.flatMap(message=>['-m',message]),'--',...pathsOnce]);
  return {operation,paths:pathsOnce,commit:operation==='commit'?git(['rev-parse','HEAD']).trim():null};
}
