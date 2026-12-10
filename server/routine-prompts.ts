import { readFileSync } from 'node:fs';
import type { RoutinePromptPart } from '../shared/workflow-details';
import { safeWorkflowText } from './workflow-safe';

export const PROMPT_FILES={
  'news-cards':['news-cards.md'], 'news-synthesis':['news-synthesis.md'], 'news-explain':['news-explain.md'],
  'work-readers':['work-rules.md','work-readers.md'], 'work-synthesis':['work-rules.md','work-synthesis.md'],
  'course-consolidation':['course-consolidation.md'], 'course-readers':['course-readers.md'],
} as const;
export type PipelinePromptId=keyof typeof PROMPT_FILES;
export function pipelinePrompt(id:PipelinePromptId):string{return PROMPT_FILES[id].map(file=>readFileSync(new URL('./prompts/'+file,import.meta.url),'utf8')).join('');}
export function renderPipelinePrompt(id:PipelinePromptId,values:Record<string,string>):string{
  return pipelinePrompt(id).replace(/\{\{([a-zA-Z]+)\}\}/g,(_match,key:string)=>{if(!Object.hasOwn(values,key))throw Error('PIPELINE_PROMPT_VALUE_MISSING');return values[key];});
}
export function pipelinePromptPart(id:PipelinePromptId,title:string):RoutinePromptPart|null{
  try{return {id,title,sourceLabel:title,...safeWorkflowText(pipelinePrompt(id))};}catch{return null;}
}
