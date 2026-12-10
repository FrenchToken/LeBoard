import { fileURLToPath } from 'node:url';
import { resolveDataDirectory } from '../server/config';
import { readFilteredReaderBatch } from '../server/reader-batch-view';
import { PersonalAgentError } from '../server/personal-agent-runtime';

try{
  const [command,batchId,...options]=process.argv.slice(2),messages:string[]=[];
  if(command!=='show'||!batchId)throw new PersonalAgentError('READER_USAGE_SHOW_BATCH',400);
  for(let i=0;i<options.length;i+=2){
    if(options[i]!=='--message'||!options[i+1])throw new PersonalAgentError('READER_SELECTION_INVALID',400);
    messages.push(options[i+1]);
  }
  if(process.env.MASTER_BOARD_DEMO==='1')throw new PersonalAgentError('READER_DEMO');
  // Resolve relative to the installed app, even when called from tutor/.
  const app=fileURLToPath(new URL('..',import.meta.url));
  const data=resolveDataDirectory(app,false,process.env.MASTER_BOARD_DATA_DIR);
  console.log(JSON.stringify(await readFilteredReaderBatch(data,batchId,messages),null,2));
}catch(error){
  console.error(JSON.stringify({error:error instanceof PersonalAgentError?error.code:'READER_BATCH_UNAVAILABLE'}));
  process.exitCode=1;
}
