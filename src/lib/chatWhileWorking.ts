import type { NativeChatActivity, NativeChatDelivery, NativeChatTurn } from '../../shared/native-chat';
import type { TranscriptMessage } from '../../shared/contracts';

/** The label and keyboard dispatch share this decision. The server owns the capability. */
export function composerAction(input: {running: boolean; hasText: boolean; delivery?: NativeChatDelivery; queue?: boolean}): 'send'|'steer'|'queue'|'stop'|'after-tool' {
  if(input.running&&!input.hasText)return 'stop';
  if(input.queue)return 'queue';
  if(!input.running)return 'send';
  return input.delivery??'queue';
}

export function elapsedText(ms: number) {
  const seconds=Math.max(0,Math.floor((Number.isFinite(ms)?ms:0)/1000));
  if(seconds<60)return `${seconds}s`;
  const minutes=Math.floor(seconds/60);
  if(minutes<60)return `${minutes}m ${String(seconds%60).padStart(2,'0')}s`;
  return `${Math.floor(minutes/60)}h ${String(minutes%60).padStart(2,'0')}m`;
}

/** File evidence comes from completed native write tools, never from prose in a reply. */
export function changedFiles(activity: readonly NativeChatActivity[]) {
  return [...new Set(activity.flatMap(item=>item.status==='completed'?item.files??[]:[]))];
}

export function foldSummary(turn: Pick<NativeChatTurn,'startedAt'|'finishedAt'|'activity'>) {
  const start=Date.parse(turn.startedAt),end=Date.parse(turn.finishedAt??'');
  const duration=Number.isFinite(start)&&Number.isFinite(end)?` for ${elapsedText(end-start)}`:'';
  const tools=turn.activity.filter(item=>item.kind==='tool').length;
  const files=changedFiles(turn.activity).length;
  return [`Worked${duration}`,`${tools} tool${tools===1?'':'s'}`,...(files?[`${files} file${files===1?'':'s'}`]:[])].join(' · ');
}

/** A single request identity has one rendered bubble before and after acknowledgement. */
export function outgoingKey(requestId: string) { return `user:${requestId}`; }

export interface HistoryWork {
  kind:'work'; events:TranscriptMessage[]; startedAt:string|null; finishedAt:string|null;
}

/**
 * The history as T3 Code reads it (#321): strictly in transcript order, every message of the agent visible, and only the
 * tool and system rows between two of them folded. A turn starts at your message or at a message from another session; the
 * agent's messages after a peer's message answer that peer, so they carry its name (`replyTo`), never read as your answer.
 */
export function projectHistoryWork(messages:readonly TranscriptMessage[]):(TranscriptMessage|HistoryWork)[] {
  const rows:(TranscriptMessage|HistoryWork)[]=[];
  let chunk:TranscriptMessage[]=[];
  const flush=()=>{
    if(!chunk.length)return;
    const head=chunk[0];
    const opener=(head.role==='user'&&!head.activity)||head.activity?.peer?head:null;
    const replyTo=opener?.activity?.peer;
    if(opener)rows.push(opener);
    let run:TranscriptMessage[]=[],from=opener?.createdAt??null;
    for(const message of opener?chunk.slice(1):chunk){
      if(message.role!=='assistant'||message.activity){run.push(message);continue;}
      // The work before this message folds, from the previous message to this one.
      if(run.length)rows.push({kind:'work',events:run,startedAt:from??run[0].createdAt,finishedAt:message.createdAt??run.at(-1)!.createdAt});
      rows.push(replyTo?{...message,replyTo}:message);
      run=[];from=message.createdAt;
    }
    // Work with no message after it yet (a turn still running, or one that ended on a tool) stays as it is.
    rows.push(...run);chunk=[];
  };
  for(const message of messages){
    // A compaction summary stands alone, between turns or inside one, so it stays visible.
    if(message.activity?.compaction){flush();rows.push(message);continue;}
    const previous=chunk.at(-1);
    if((message.role==='user'&&!message.activity)||message.activity?.peer||previous?.segment?.sessionId!==message.segment?.sessionId)flush();
    chunk.push(message);
  }
  flush();return rows;
}
