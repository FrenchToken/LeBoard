import {createHash} from 'node:crypto';
import {open} from 'node:fs/promises';
import {constants} from 'node:fs';

/** An opaque version of the exact native file read; no content or local path leaves the server. */
export async function historyRevision(path:string):Promise<string>{
  const file=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW);
  try{
    const s=await file.stat();if(!s.isFile())throw Error('Not a file');
    const bytes=Buffer.alloc(Math.min(s.size,64*1024));await file.read(bytes,0,bytes.length,Math.max(0,s.size-bytes.length));
    return createHash('sha256').update(JSON.stringify([s.dev,s.ino,s.size,s.mtimeMs,createHash('sha256').update(bytes).digest('hex')])).digest('hex');
  }finally{await file.close();}
}
