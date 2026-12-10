import { readFile } from 'node:fs/promises';
import { configuredLearningRoot, type Runtime } from './config';
import { join } from 'node:path';

/** Read the installed shared method, not a parallel learner profile or curriculum. */
export async function sharedTeachingMethod(runtime:Pick<Runtime, 'home' | 'config'>):Promise<string>{
  for(const path of [join(configuredLearningRoot(runtime),'skills/teach-while-building/SKILL.md'),join(runtime.home,'.agents/skills/teach-while-building/SKILL.md')]){
    try{
      const skill=await readFile(path,'utf8'),start=skill.indexOf('## Shared teaching method'),end=skill.indexOf('\n## ',start+4);
      if(start>=0)return skill.slice(start,end>start?end:undefined).slice(0,10_000);
    }catch{/* The board also works without a local learning installation. */}
  }
  return '';
}
