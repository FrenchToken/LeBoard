import { readFileSync } from 'node:fs';
import { z } from 'zod';

/** A one-shot role process gets the Board run id it serves in this variable. */
export const RUN_ID_ENV='MASTER_BOARD_RUN_ID';
/**
 * A live role process outlives one run, so it gets a file path instead.
 * The Board writes the run id into that file when its turn starts and clears it when the turn ends.
 */
export const RUN_FILE_ENV='MASTER_BOARD_RUN_FILE';

const RunId=z.string().uuid();

/**
 * The Board run that a page registration belongs to, or null.
 * Null means "not recorded": a command run by hand, an older role process, or a peer turn of a live role.
 */
export function currentRunId(env:NodeJS.ProcessEnv=process.env):string|null{
  const direct=env[RUN_ID_ENV];
  if(direct)return RunId.safeParse(direct).success?direct:null;
  const file=env[RUN_FILE_ENV];if(!file)return null;
  try{
    const value=JSON.parse(readFileSync(file,'utf8'))?.runId;
    return typeof value==='string'&&RunId.safeParse(value).success?value:null;
  }catch{return null;}
}
