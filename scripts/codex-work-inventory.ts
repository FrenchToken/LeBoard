#!/usr/bin/env node
import {homedir,tmpdir} from 'node:os';
import {NativeSessions} from '../server/native-sessions';
import {CodexActivity} from '../server/codex-activity';
import {codexWorkInventory,inspectWorktree} from '../server/codex-work-inventory';
import {boardOrigin} from './board-port.mjs';
import type {WorkspaceSnapshot} from '../shared/contracts';

const args=process.argv.slice(2),value=(name:string)=>{const i=args.indexOf(name);return i>=0?args[i+1]:undefined;};
const repository=value('--repository');
if(!repository||!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository))throw Error('Usage: node --import tsx scripts/codex-work-inventory.ts --repository owner/repo [--url http://127.0.0.1:<port>]');
const url=new URL(value('--url')??boardOrigin());
if(url.protocol!=='http:'||!['127.0.0.1','localhost','[::1]'].includes(url.hostname)||url.username||url.password)throw Error('A loopback Board URL is required');
const response=await fetch(new URL('/api/workspace?refresh=1',url),{signal:AbortSignal.timeout(30000)});if(!response.ok)throw Error(`Workspace read failed: ${response.status}`);
const workspace=await response.json() as WorkspaceSnapshot,home=homedir();
const native=new NativeSessions({home,dataDir:tmpdir(),port:Number(url.port)||80,demo:false,config:{sessionRoots:[]}});
const fresh=await native.codexPresence();if(!fresh.available)throw Error('Native Codex presence is unavailable');
const live=new Map(fresh.records.map(r=>['codex:'+r.id,r]));
const worktrees=new Map<string,Awaited<ReturnType<typeof inspectWorktree>>>();
const selected=[];
for(const prior of workspace.sessions.filter(s=>s.provider==='codex'&&live.has(s.id))){
 const s={...prior,directory:live.get(prior.id)!.cwd??prior.directory};if(!s.directory)continue;
 if(!worktrees.has(s.directory!))worktrees.set(s.directory!,await inspectWorktree(s.directory!));
 if(worktrees.get(s.directory!)?.repository.toLowerCase()===repository.toLowerCase())selected.push({...s,presence:live.get(s.id)!.presence});
}
const tracker=new CodexActivity(home,()=>native.codexPresence(),id=>native.reference(id));
let activity=await tracker.read(selected);
for(let pass=1;pass<10&&activity.some(a=>a.reason==='Reconciling native rollout records.');pass++)activity=await tracker.read(selected);
const rows=await codexWorkInventory(selected,workspace.tickets,repository,activity,id=>native.reference(id),async directory=>worktrees.get(directory)??null);
activity=await tracker.read(selected);for(const row of rows)row.activity=activity.find(a=>a.sessionId===row.sessionId)??null;
const after=await native.codexPresence();if(!after.available)throw Error('Native Codex presence became unavailable during inventory');
const present=new Set(after.records.map(r=>'codex:'+r.id));
for(const row of rows){
 const owner=after.records.filter(r=>'codex:'+r.id===row.sessionId);
 if(row.activity&&Date.parse(row.activity.expiresAt)<=Date.parse(after.observedAt))row.activity={...row.activity,state:'unknown',since:null,reason:'Native activity observation expired during inventory.'};
 if(row.activity?.native&&(owner.length!==1||owner[0].presence.pid!==row.activity.native.writerPid||owner[0].presence.startedAt!==row.activity.native.writerStartedAt))row.activity={...row.activity,state:'unknown',since:null,reason:'Native writer changed during inventory.'};
}
process.stdout.write(JSON.stringify({observedAt:after.observedAt,repository,assignmentsChanged:false,sessions:rows.filter(r=>present.has(r.sessionId)),disconnectedDuringInventory:rows.filter(r=>!present.has(r.sessionId)).map(r=>r.sessionId)},null,2)+'\n');
