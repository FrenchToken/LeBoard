import { agentDisplayText } from '../../shared/agents-team';
import { useEffect, useId, useState } from 'react';
import { ChevronRight, FileText } from 'lucide-react';
import type { NativeChatTurn } from '../../shared/native-chat';
import { changedFiles, elapsedText, foldSummary } from '../lib/chatWhileWorking';
import { ToolBadge, toolStateOf } from './chat/Thread';
import { ToolFold } from './chat/ToolFold';
import { foldsLiveWork, useToolCalls } from '../lib/toolCalls';

export function ChangedFiles({turn}:{turn:NativeChatTurn}) {
  const files=changedFiles(turn.activity).map(file => file.startsWith('/') ? file.split('/').slice(-2).join('/') : file);
  return files.length ? <ul className="nchat-files" aria-label="Changed files">{files.map(file=><li key={file} title={file}><FileText size={13} aria-hidden="true" /><code>{file}</code></li>)}</ul> : null;
}

/** Only this small row ticks. The answer and the rest of the history stay still. */
function LiveWork({turn}:{turn:NativeChatTurn}) {
  const [now,setNow]=useState(Date.now);
  useEffect(()=>{const timer=window.setInterval(()=>setNow(Date.now()),1000);return ()=>window.clearInterval(timer);},[]);
  const current=[...turn.activity].reverse().find(item=>item.status==='running');
  const title=turn.status==='needs-input'?'Waiting for your approval':turn.status==='stopping'?'Stopping':current?.title||(turn.reply?'Writing a reply':'Thinking');
  return <div className="nchat-work__live" data-live-work role="status">
    <ToolBadge state="running" />
    <span className={current?.kind==='status'||!current&&!turn.reply?'nchat-work__thinking':undefined} title={agentDisplayText(title, 'Working')}>{agentDisplayText(title, 'Working')}</span>
    <time>{elapsedText(now-Date.parse(turn.startedAt))}</time>
  </div>;
}

export function NativeChatWork({turn}:{turn:NativeChatTurn}) {
  const id=useId();
  const [open,setOpen]=useState(false);
  const [mode]=useToolCalls();
  const active=['starting','running','needs-input','stopping'].includes(turn.status);
  const earlier=Math.max(0,turn.activity.length-(turn.activity.some(item=>item.status==='running')?1:0));
  const state=toolStateOf([...turn.activity.map(item=>item.status),turn.status==='failed'?'failed':null]);
  const tools=turn.activity.filter(item=>item.kind==='tool').length;
  const steps=open&&<ol id={id} className="nchat-work__steps">{turn.activity.map(item=><li key={item.id}>
      <details><summary>{agentDisplayText(item.title, 'Tool result')} <ToolBadge state={toolStateOf([item.status])} /></summary>{item.detail&&<pre>{item.detail}</pre>}</details>
    </li>)}</ol>;
  // #471: the « Tool calls » setting. An ended turn's work folds to one quiet line; while it runs, its live row stays.
  if(foldsLiveWork(mode,state,tools,active)&&turn.activity.length)return <div className="nchat-work" data-work-turn={turn.id}>
    <ToolFold tools={tools} other={turn.activity.length-tools} state={state} open={open} onToggle={()=>setOpen(value=>!value)}>{steps}</ToolFold>
  </div>;
  const quiet=active&&(mode==='hideAll'||mode==='zen');
  return <div className="nchat-work" data-work-turn={turn.id}>
    {active?<LiveWork turn={turn} />:null}
    {(!active||earlier>0)&&!quiet&&<button type="button" className="nchat-work__fold" data-work-fold aria-expanded={open} aria-controls={id} onClick={()=>setOpen(value=>!value)}>
      <ChevronRight size={14} className={open?'is-open':undefined} aria-hidden="true" />
      {active?`+${earlier} earlier step${earlier===1?'':'s'}`:foldSummary(turn)}
      {active?null:<ToolBadge state={state} />}
    </button>}
    {!quiet&&steps}
  </div>;
}
