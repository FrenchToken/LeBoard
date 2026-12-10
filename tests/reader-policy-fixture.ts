import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ReaderSessionPolicy } from '../shared/personal-agents';

export function writeReaderPolicy(data:string,sessions:ReaderSessionPolicy[]){
  mkdirSync(data,{recursive:true});
  const bytes=JSON.stringify({schema:'master-board.reader-work-policy/1',revision:'work-sessions/2',generatedAt:'2026-10-26T10:00:00Z',sessions});
  writeFileSync(join(data,'work-policy.json'),bytes);
  return {revision:'work-sessions/2' as const,sha256:createHash('sha256').update(bytes).digest('hex')};
}
