import { DatabaseSync } from 'node:sqlite';
import { lstat, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { ReaderBatchSchema } from './personal-reader';
import { digest, PersonalAgentError } from './personal-agent-runtime';
import { readReaderWorkPolicy } from './reader-policy';
import type { FilteredReaderBatch } from '../shared/personal-agents';

/** Only Board-owned filtered payloads. No discovery, native files, model or write. */
export async function readFilteredReaderBatch(dataDirectory:string,batchId:string,messageIds:string[]=[]){
  if(!/^[a-zA-Z0-9._:-]{1,160}$/.test(batchId)||messageIds.length>100||messageIds.some(id=>!id||id.length>1000))throw new PersonalAgentError('READER_SELECTION_INVALID',400);
  const root=await realpath(dataDirectory),readerDirectory=join(root,'personal-reader'),database=join(root,'board.sqlite');
  if((await lstat(readerDirectory)).isSymbolicLink()||(await lstat(database)).isSymbolicLink())throw new PersonalAgentError('READER_SOURCE_UNVERIFIED');
  const policy=await readReaderWorkPolicy(readerDirectory);
  const db=new DatabaseSync(database,{readOnly:true});
  try{
    db.exec('PRAGMA query_only=ON');
    const row=db.prepare('SELECT state,input_hash,payload FROM personal_reader_batches WHERE id=?').get(batchId) as {state:string;input_hash:string;payload:string}|undefined;
    if(!row)throw new PersonalAgentError('READER_BATCH_NOT_FOUND',404);
    if(row.state==='excluded')throw new PersonalAgentError('READER_SESSION_EXCLUDED');
    if(!['exported','observed','delivered'].includes(row.state))throw new PersonalAgentError('READER_BATCH_INVALID');
    let batch:FilteredReaderBatch;
    try{
      batch=ReaderBatchSchema.parse(JSON.parse(row.payload).batch);
      if(batch.batchId!==batchId||digest(batch)!==row.input_hash)throw Error('changed batch');
    }catch{throw new PersonalAgentError('READER_BATCH_INVALID');}
    const allowed=new Map(policy.sessions.map(s=>[`${s.provider}:${s.sessionId}`,s.state]));
    for(const message of batch.messages){
      const state=allowed.get(`${message.provider}:${message.sessionId}`);
      if(state!=='allowed')throw new PersonalAgentError(state==='excluded'?'READER_SESSION_EXCLUDED':'READER_SESSION_UNVERIFIED');
    }
    // Index selectors support old observations only, scoped to this exact batch.
    // They are never presented as native message identities.
    const select=(m:typeof batch.messages[number])=>m.messageId??`index:${m.messageIndex}`;
    const ids=new Set(messageIds);
    if([...ids].some(id=>!batch.messages.some(m=>select(m)===id)))throw new PersonalAgentError('READER_MESSAGE_NOT_FOUND',404);
    return {schema:'master-board.reader-batch-view/1',batchId,state:row.state,filtered:true,policyRevision:policy.revision,
      messages:batch.messages.filter(m=>!ids.size||ids.has(select(m))).map(m=>({provider:m.provider,sessionId:m.sessionId,
        messageId:m.messageId??null,messageIdKind:m.messageIdKind??null,messageIndex:m.messageIndex,
        role:m.role??(m.author==='owner'?'user':m.author==='assistant'?'assistant':null),author:m.author,at:m.at,text:m.text,
        // One part of a long message: its parts share the messageId and, joined in order, give the whole text.
        ...(m.part?{part:m.part}:{})}))};
  }finally{db.close();}
}
