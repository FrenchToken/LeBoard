import type {WorkDeviation} from '../shared/work';
const plain=(text:string)=>text.replace(/\s+/g,' ').trim().replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replace(/[\\`*_{}\[\]<>#|]/g,'\\$&');
/** Add one Markdown line to the real section, preserving the other sections and ignoring code fences. */
export function appendDeviationBody(body:string,d:WorkDeviation):string{
 const marker=`<!-- master-board:deviation ${d.id} -->`;
 if(body.includes(marker))return body;
 const line=`- ${d.at} · ${plain(d.sessionId)} · Fact: ${plain(d.fact)}; choice: ${plain(d.choice)}; undo: ${plain(d.undo)}${d.important?' · important':''}${d.cardId?` · [Blocker](http://127.0.0.1:47831/inbox/${encodeURIComponent(d.cardId)})`:''} ${marker}`;
 let fence:string|null=null,start=-1,end=body.length,offset=0;
 for(const row of body.split(/(?<=\n)/)){
  const text=row.replace(/\r?\n$/,''),mark=/^\s{0,3}(`{3,}|~{3,})/.exec(text)?.[1];
  if(mark){if(!fence)fence=mark;else if(mark[0]===fence[0]&&mark.length>=fence.length)fence=null;}
  else if(!fence&&/^#{1,2}\s+/.test(text)){
   if(start>=0){end=offset;break;}
   if(/^##\s+Deviations\s*#*\s*$/i.test(text))start=offset+row.length;
  }
  offset+=row.length;
 }
 if(start<0)return `${body.trimEnd()}\n\n## Deviations\n\n${line}\n`;
 return `${body.slice(0,end).trimEnd()}\n${line}\n${end<body.length?'\n':''}${body.slice(end)}`;
}
