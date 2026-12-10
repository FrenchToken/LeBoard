export interface WorkUnknown {text:string;status:'open'|'answered'|'learned'}
/** Read only list items in the exact second-level section; code fences are not headings. */
export function workUnknowns(body:string):WorkUnknown[]{
 const rows:WorkUnknown[]=[];let section=false,fence:string|null=null;
 for(const line of body.split(/\r?\n/)){
  const marker=/^\s{0,3}(`{3,}|~{3,})/.exec(line)?.[1];
  if(marker){if(!fence)fence=marker;else if(marker[0]===fence[0]&&marker.length>=fence.length)fence=null;continue;}
  if(fence)continue;
  if(/^#{1,2}\s+/.test(line)){section=/^##\s+Unknowns\s*#*\s*$/i.test(line);continue;}
  if(!section)continue;
  const text=/^\s*[-*+]\s+(.+)$/.exec(line)?.[1]??/^\s*\d+[.)]\s+(.+)$/.exec(line)?.[1];
  if(!text)continue;
  const status=/\b(answered|learned)\s*:/i.exec(text)?.[1].toLowerCase() as 'answered'|'learned'|undefined;
  rows.push({text,status:status??'open'});
 }
 return rows.sort((a,b)=>Number(b.status==='open')-Number(a.status==='open'));
}
