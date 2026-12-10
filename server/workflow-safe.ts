import { open, realpath } from 'node:fs/promises';
import { constants, existsSync, readFileSync, statSync } from 'node:fs';
import { relative, isAbsolute, join, resolve } from 'node:path';

/** Only these launchers reject concurrent work and preserve an existing partial result. No launchd kickstart. */
export function workflowRetryAllowed(source:{kind:string;nativeId:string}):boolean{
  return source.kind==='board'&&['work-recall','morning-brief'].includes(source.nativeId);
}

/**
 * Private routine themes, per view (#435). The words are the owner's, so they live in a local file in the data dir
 * (`<dataDir>/private-routines.json`), never in code. Literal text only, never regular expressions:
 * - `words`: a theme every view hides (routine pages, the Reader, relations, sources). Whole words; a trailing `*`
 *   accepts any ending (« abc* » matches « abcdef »); a space, `_` or `-` inside a word matches any of the three.
 * - `graphShown`: entries of `words` that the Workflows graph shows anyway (the owner named them not private there).
 * - `graphHidden`: extra text the Workflows graph hides, matched anywhere, even inside a longer word.
 * Case, accents and Unicode compatibility forms are ignored on both sides.
 */
export interface PrivateRoutineRules { words: string[]; graphShown: string[]; graphHidden: string[] }
export const emptyPrivateRoutineRules = (): PrivateRoutineRules => ({ words: [], graphShown: [], graphHidden: [] });
// The built-in default: empty. The public release replaces this one line with sample words (scripts/export-public/policy.mjs).
const DEFAULT_ROUTINE_RULES: PrivateRoutineRules = { words: ['zorwatch', 'plixmo'], graphShown: ['zorwatch'], graphHidden: ['plixmo'] };

const foldRoutine = (text: string) => text.normalize('NFKC').normalize('NFD').replace(/\p{M}+/gu, '').replace(/\p{Default_Ignorable_Code_Point}/gu, '').toLocaleLowerCase('en');
const escapeRoutine = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
function routineWord(word: string): string | null {
  const folded = foldRoutine(word).trim(), prefix = folded.endsWith('*'), core = (prefix ? folded.slice(0, -1) : folded).trim();
  if (!core) return null;
  const body = core.split(/[\s_-]+/u).filter(Boolean).map(escapeRoutine).join('[\\s_-]+');
  return `(?<![\\p{L}\\p{N}])${body}${prefix ? '[\\p{L}\\p{N}]*' : ''}(?![\\p{L}\\p{N}])`;
}
function routineRule(words: string[], anywhere: string[] = []): (text: string) => boolean {
  const parts = [...words.map(routineWord), ...anywhere.map(word => foldRoutine(word).trim()).filter(Boolean).map(escapeRoutine)].filter((part): part is string => !!part);
  if (!parts.length) return () => false;
  const rule = new RegExp(parts.join('|'), 'u');
  return text => rule.test(foldRoutine(String(text)));
}
let routineTest = routineRule([]), graphTest = routineRule([]), currentRoutineRules = emptyPrivateRoutineRules();
const RoutineList = (value: unknown) => Array.isArray(value) ? value.filter((word): word is string => typeof word === 'string' && word.trim().length > 0 && word.length <= 200).slice(0, 500) : [];
/** Replace the rules: the service calls it once with the data dir's file; tests call it with fictional words. */
export function setPrivateRoutineRules(raw: Partial<PrivateRoutineRules> | null | undefined): PrivateRoutineRules {
  const rules = { words: RoutineList(raw?.words), graphShown: RoutineList(raw?.graphShown), graphHidden: RoutineList(raw?.graphHidden) };
  const shown = new Set(rules.graphShown.map(word => foldRoutine(word).trim()));
  routineTest = routineRule(rules.words);
  graphTest = routineRule(rules.words.filter(word => !shown.has(foldRoutine(word).trim())), rules.graphHidden);
  currentRoutineRules = rules;
  return rules;
}
setPrivateRoutineRules(DEFAULT_ROUTINE_RULES);
export const privateRoutinesPath = (dataDir: string) => join(dataDir, 'private-routines.json');
/**
 * #435 fail-safe. On the owner's Board (`required`: its config declares private projects), a
 * missing or invalid file must not show everything: `privateRoutineListMissing()` turns true, every view treats
 * routine text as private (PRIVATE_ROUTINE), the Workflows graph hides every routine that is not in its built-in
 * public list, and the page shows « Private routine list missing ».
 */
let routineListMissing = false, routineRulesPinned = false;
export const privateRoutineListMissing = () => routineListMissing;
/** Tests set fictional rules once for the process; a later service start keeps them and does not fail safe. */
export function pinPrivateRoutineRules(raw: Partial<PrivateRoutineRules>): PrivateRoutineRules { routineRulesPinned = true; routineListMissing = false; return setPrivateRoutineRules(raw); }
export const PRIVATE_ROUTINE_LIST_MISSING = 'Private routine list missing';
/** Read `<dataDir>/private-routines.json`. A missing or invalid file leaves the current rules (the built-in default at start). */
export function loadPrivateRoutineRules(dataDir: string, required = false): PrivateRoutineRules {
  routineListMissing = false;
  if (routineRulesPinned) return currentRoutineRules;
  try {
    const path = privateRoutinesPath(dataDir);
    if (!existsSync(path) || statSync(path).size > 65_536) { routineListMissing = required; return currentRoutineRules; }
    const raw = JSON.parse(readFileSync(path, 'utf8')) as Partial<PrivateRoutineRules>;
    if (!raw || typeof raw !== 'object' || !Array.isArray(raw.words)) throw Error('PRIVATE_ROUTINES_INVALID');
    return setPrivateRoutineRules(raw);
  } catch { routineListMissing = required; return currentRoutineRules; }
}
/**
 * Every view's rule: a private routine theme. While the owner's list is missing (fail-safe), every text counts as
 * private: Reader batches, routine sources and steps, relations and client error reports hide it too.
 */
export const PRIVATE_ROUTINE = { test: (text: string) => routineListMissing || routineTest(text) };
/** The Workflows graph's rule: `words` without `graphShown`, plus `graphHidden`. */
export const GRAPH_PRIVATE = { test: (text: string) => graphTest(text) };
/** A Reader batch is shown only when neither its id nor its saved observations mention a private routine theme. */
export function readerBatchVisible(batchId:string,observationsJson:string|null|undefined){
  return !PRIVATE_ROUTINE.test(observationsJson??'')&&!PRIVATE_ROUTINE.test(batchId);
}
/** Display instructions, never credentials or private routine lines. Preserve the remaining Markdown. */
export function safeWorkflowText(raw:string,max=100000){
  let value=raw.replace(/-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?-----END [^-]*PRIVATE KEY-----/g,'[Secret masqué]');
  value=value.split('\n').map(line=>{
    if(PRIVATE_ROUTINE.test(line))return '[Contenu privé masqué]';
    if(/(?:api[_-]?key|[a-z0-9_]*(?:token|secret|password)|passwd|authorization|cookie)\s*["']?\s*[:=]/i.test(line))return '[Secret masqué]';
    return line.replace(/\b(?:gh[pousr]_[A-Za-z0-9_]+|github_pat_[A-Za-z0-9_]+|sk-[A-Za-z0-9_-]{8,})\b/g,'[Secret masqué]')
      .replace(/\bBearer\s+[^\s"'<>]+/gi,'Bearer [Secret masqué]')
      .replace(/https?:\/\/[^\s<>"`]+/g,url=>{
        try{const u=new URL(url);let changed=false;if(u.username||u.password){u.username='';u.password='';changed=true;}
          for(const key of [...u.searchParams.keys()])if(/token|secret|key|auth|signature|password|credential|code|session/i.test(key)){u.searchParams.set(key,'[masqué]');changed=true;}
          if(/token|secret|key|auth|password|credential/i.test(u.hash)){u.hash='';changed=true;}return changed?u.toString():url;
        }catch{return '[URL masquée]';}
      });
  }).join('\n');
  return {markdown:value.slice(0,max),redacted:value!==raw,truncated:value.length>max};
}

/** No arbitrary paths, symlink escape or unbounded prompt/log reads. Callers supply an allowlisted path. */
export async function readWorkflowFile(path:string,root:string,options:{tail?:boolean;limit?:number;direct?:boolean}={}){
  const limit=options.limit??256000;
  try{
    const [canonicalRoot,canonical]=await Promise.all([realpath(root),realpath(path)]),rel=relative(canonicalRoot,canonical);
    if(rel.startsWith('..')||isAbsolute(rel)||PRIVATE_ROUTINE.test(canonical))return null;
    if(options.direct&&canonical!==join(canonicalRoot,relative(resolve(root),resolve(path))))return null;
    const handle=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW);
    try{const st=await handle.stat();if(!st.isFile()||(!options.tail&&st.size>limit))return null;
      const buf=Buffer.alloc(Math.min(st.size,limit)+1),start=options.tail?Math.max(0,st.size-limit):0;
      const {bytesRead}=await handle.read(buf,0,Math.min(st.size,limit),start);
      let text=buf.toString('utf8',0,bytesRead);if(start>0)text=text.slice(text.indexOf('\n')+1);
      return {text,modifiedAt:st.mtime.toISOString(),truncated:st.size>limit};
    }finally{await handle.close();}
  }catch{return null;}
}
