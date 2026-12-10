import { brieflyWait } from './scan-pace';
import { randomUUID } from 'node:crypto';
import { desktopConversations, type DesktopSession } from './native-apps';
import type { PersonalAgentRuntime } from './personal-agent-runtime';
import type { PersonalRole } from '../shared/personal-agents';
import { bindExistingRoleConversation } from './personal-agent-binding';

export class DesktopRoleBindingError extends Error {
  constructor(readonly code:string){super(code);}
}
/** Follow only an explicitly bound Desktop conversation's provider-declared continuation.
 * No title matching, history copying, process launch or model call. An idle old Board owner is released first. */
export class DesktopRoleBindings {
  private inFlight:Promise<void>|null=null;
  private checkedAt=0;
  private failures=new Map<PersonalRole,string>();
  constructor(private roles:PersonalAgentRuntime,private read:()=>Promise<DesktopSession[]>,private now=()=>Date.now()){}
  failure(role:PersonalRole){return this.failures.get(role)??null;}
  async sync(force=false):Promise<void>{
    if(this.inFlight)return this.inFlight;
    if(!force&&this.now()-this.checkedAt<10_000)return;
    this.inFlight=this.run().finally(()=>{this.checkedAt=this.now();this.inFlight=null;});return this.inFlight;
  }
  /** For a page: the first answer waits for the first check. After that it waits briefly, and a slow check runs behind it. */
  freshen():Promise<void>{
    if(!this.checkedAt)return this.sync();
    return brieflyWait(this.sync());
  }
  private async run(){
    const bound=this.roles.all().filter(role=>role.desktopId||role.mode==='manual');if(!bound.length)return;
    let rows:DesktopSession[];
    try{rows=desktopConversations(await this.read());}catch{for(const role of bound)if(role.desktopId)this.failures.set(role.role,'PERSONAL_DESKTOP_UNAVAILABLE');return;}
    for(const previous of bound){
      try{
        const current=this.roles.snapshot(previous.role);
        if(!current.desktopId){
          const exact=rows.filter(row=>row.nativeId===current.nativeId&&row.local&&!row.archived);
          if(exact.length===1)bindExistingRoleConversation(this.roles.db,{requestId:randomUUID(),role:current.role,expectedNativeId:current.nativeId,nativeId:current.nativeId,desktopId:exact[0].desktopId,source:'provider-identity'});
          continue;
        }
        const found=rows.filter(row=>row.desktopId===current.desktopId&&row.local&&!row.archived);
        if(found.length!==1)throw new DesktopRoleBindingError('PERSONAL_DESKTOP_UNAVAILABLE');
        const target=found[0];
        if(target.nativeId!==current.nativeId){
          if(!target.priorNativeIds?.includes(current.nativeId))throw new DesktopRoleBindingError('PERSONAL_DESKTOP_IDENTITY_CHANGED');
          // A running turn refuses this transition. Its work is never interrupted or asserted complete here.
          if(current.mode!=='manual'&&!this.roles.oneThread)await this.roles.setMode(current.role,{mode:'manual',requestId:randomUUID()});
          bindExistingRoleConversation(this.roles.db,{requestId:randomUUID(),role:current.role,expectedNativeId:current.nativeId,nativeId:target.nativeId,desktopId:current.desktopId,source:'provider-continuation',anyMode:this.roles.oneThread});
        }
        this.failures.delete(current.role);
      }catch(error){
        // A Board turn is running: the move follows when it ends. That is not an unavailable role.
        if(error instanceof Error&&'code' in error&&error.code==='PERSONAL_RUN_BUSY'){this.failures.delete(previous.role);continue;}
        this.failures.set(previous.role,error instanceof Error&&'code' in error?String(error.code):'PERSONAL_DESKTOP_UNAVAILABLE');}
    }
  }
}
