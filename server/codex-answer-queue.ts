import { existsSync } from 'node:fs';
import { NativeRpc, NativeRpcError } from './native-rpc';
import type { AnswerSendResult } from './question-answers';

interface QueueRpc { initialize(): Promise<void>; request(method:string,params:unknown):Promise<any>; close():Promise<void> }
type RpcFactory = (directory: string) => QueueRpc;
const THREAD_GONE = /thread[^\n]{0,40}(not found|does not exist|unknown)|no (such )?thread|unknown thread/i;
/** Use the installed desktop protocol when available. Never attach another writer or resume here. */
const rpcFor: RpcFactory = directory => {
  const bundled = '/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex';
  return new NativeRpc(directory, undefined, undefined, existsSync(bundled) ? bundled : 'codex');
};

export async function queueCodexAnswer(directory: string, target: string, text: string, requestId: string, factory: RpcFactory = rpcFor): Promise<AnswerSendResult> {
  const match = /^codex:([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/i.exec(target);
  if (!match) return {state:'blocked',transport:null,receiptId:null,code:'NATIVE_ID_MISSING'};
  let rpc: QueueRpc | undefined, submitted = false, steering = false;
  try {
    rpc = factory(directory);
    await rpc.initialize();
    const threadId = match[1], input = [{type:'text',text,text_elements:[]}];
    // Read-only probes never resume a writer. Old protocols and unreadable status keep the durable queue path.
    let turnId: string | null = null;
    try {
      const read = await rpc.request('thread/read', {threadId});
      if (read?.thread?.id === threadId && read.thread.status?.type === 'active') {
        const turns = await rpc.request('thread/turns/list', {threadId,limit:1,sortDirection:'desc',itemsView:'notLoaded'});
        const active = turns?.data?.find((turn: {id?:string;status?:string}) => turn.status === 'inProgress');
        if (typeof active?.id === 'string' && active.id) turnId = active.id;
      }
    } catch { /* No input was sent. The queue remains safe. */ }
    if (turnId) {
      steering = true;submitted = true;
      try {
        const receipt = await rpc.request('turn/steer', {threadId,expectedTurnId:turnId,clientUserMessageId:requestId,input});
        if (receipt?.turnId !== turnId) return {state:'uncertain',transport:'in-turn',receiptId:null,code:'ANSWER_STEER_UNCONFIRMED'};
        return {state:'delivered',transport:'in-turn',receiptId:turnId,code:'ANSWER_DELIVERED_IN_TURN'};
      } catch (error) {
        // A refusal (including a turn that ended meanwhile) confirms the steer sent nothing. Only then may we queue.
        if (!(error instanceof NativeRpcError) || error.code !== 'NATIVE_RPC_REFUSED') throw error;
        steering = false;submitted = false;
      }
    }
    submitted = true;
    const result = await rpc.request('thread/queue/add', {
      threadId, clientUserMessageId: requestId, input,
    });
    const receipt = result?.queuedSubmission;
    if (typeof receipt?.id !== 'string' || !receipt.id || receipt.clientUserMessageId !== requestId) {
      return {state:'uncertain',transport:'codex-queue',receiptId:null,code:'ANSWER_QUEUE_UNCONFIRMED'};
    }
    return {state:'queued',transport:'codex-queue',receiptId:receipt.id,code:null};
  } catch (error) {
    // A native refusal confirms no acceptance. A timeout or broken connection after dispatch does not.
    const refused = !submitted || error instanceof NativeRpcError && error.code === 'NATIVE_RPC_REFUSED';
    // A refusal that says the thread does not exist means the conversation is gone for good: a page note then goes to
    // the page's owner instead (Sol, PR 66). Any other refusal may pass, so it stays "unavailable".
    const gone = submitted && error instanceof NativeRpcError && error.code === 'NATIVE_RPC_REFUSED' && THREAD_GONE.test(error.message);
    return {state:refused?'blocked':'uncertain',transport:steering?'in-turn':'codex-queue',receiptId:null,
      code:steering?'ANSWER_STEER_UNCONFIRMED':gone?'ANSWER_QUEUE_THREAD_GONE':refused?'ANSWER_QUEUE_UNAVAILABLE':'ANSWER_QUEUE_UNCONFIRMED'};
  } finally { try { await rpc?.close(); } catch { /* Closing a read/queue client cannot erase a confirmed queue receipt. */ } }
}
