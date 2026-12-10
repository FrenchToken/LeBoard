import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';
import { NativeApps, desktopSessionForOpen } from './native-apps';

const exec=promisify(execFile);
export function claudeDesktopLink(nativeId:string,desktopId:string|null):string{
  if(!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(nativeId))throw Error('NATIVE_ID_MISSING');
  if(desktopId!==null){
    if(!/^local_[a-z0-9-]{1,64}$/i.test(desktopId))throw Error('NATIVE_DESKTOP_ID_INVALID');
    return `claude://code/continue?session=${encodeURIComponent(desktopId)}`;
  }
  return `claude://resume?session=${encodeURIComponent(nativeId)}`;
}
export interface HostProcess {pid:number;ppid:number;tty:string|null;command:string}
export interface TerminalTab {id:string;tty:string}
export interface TmuxPane {socket:string|null;session:string;name:string;window:string;pane:string;pid:number;tty:string;dead:boolean}
export interface TmuxClient {socket:string|null;session:string;tty:string;name:string;pid:number}
export interface TerminalInventory {processes:HostProcess[];panes:TmuxPane[];clients:TmuxClient[]}
export interface NativeLaunchSettings {available?:boolean;model?:string;effort?:string;sandbox?:'read-only'|'workspace-write';claudePermission?:'default'|'plan'|'dontAsk'|'acceptEdits'|'auto'}
export interface TerminalHost {
  inventory():Promise<TerminalInventory>;
  tabs():Promise<TerminalTab[]>;
  focus(id:string):Promise<void>;
  revealPane(pane:TmuxPane,inventory:TerminalInventory,tabs:TerminalTab[]):Promise<'iterm'|'iterm-tmux'>;
  launch(provider:'claude'|'codex',mode:'resume'|'fork'|'attach',id:string,cwd:string,name:string,settings?:NativeLaunchSettings):Promise<TmuxPane>;
  showCodex(id:string,ownerPid?:number|null):Promise<void>;
  showClaude?(id:string,cwd:string,existingOwner?:boolean):Promise<void>;
}
export const shellQuote=(value:string)=>`'${value.replace(/'/g,`'"'"'`)}'`;
export function parseProcesses(text:string):HostProcess[] {
  return text.split('\n').flatMap(line=>{const m=line.trim().match(/^(\d+)\s+(\d+)\s+(\S+)\s+(.+)$/);return m?[{pid:Number(m[1]),ppid:Number(m[2]),tty:m[3]==='??'?null:`/dev/${m[3]}`,command:m[4]}]:[];});
}
export function descendant(processes:HostProcess[],pid:number,ancestor:number):boolean {
  const seen=new Set<number>();const map=new Map(processes.map(p=>[p.pid,p]));
  while(pid>1&&!seen.has(pid)){if(pid===ancestor)return true;seen.add(pid);pid=map.get(pid)?.ppid??0;}return false;
}
export function matchingPane(inventory:TerminalInventory,pid:number):TmuxPane|undefined {
  const process=inventory.processes.find(p=>p.pid===pid);
  return inventory.panes.find(p=>!p.dead&&(p.tty===process?.tty||descendant(inventory.processes,pid,p.pid)));
}
export function matchingTab(inventory:TerminalInventory,pid:number,tabs:TerminalTab[]):TerminalTab|undefined {
  const byPid=new Map(inventory.processes.map(p=>[p.pid,p])),seen=new Set<number>();
  // A headless child must not borrow the parent's interactive conversation.
  if(!byPid.get(pid)?.tty)return undefined;
  let first=true;
  while(pid>1&&!seen.has(pid)){
    seen.add(pid);const p=byPid.get(pid);if(!p)return;
    if(!first&&/(^|\/)(codex|claude)(?:\s|$)/.test(p.command))return;
    const tab=tabs.find(t=>t.tty===p.tty);if(tab)return tab;
    first=false;pid=p.ppid;
  }
}
// Select-only for existing tabs. This script never writes to an existing terminal.
const SCRIPT=`on run argv
 set actionName to item 1 of argv
 set separator to ASCII character 9
 with timeout of 6 seconds
  if actionName is "list" then
   if application "iTerm" is not running then return ""
   tell application "iTerm"
    set terminalLines to ""
    repeat with w in windows
     repeat with t in tabs of w
      repeat with s in sessions of t
       set terminalLines to terminalLines & (id of s as text) & separator & (tty of s as text) & linefeed
      end repeat
     end repeat
    end repeat
    return terminalLines
   end tell
  else if actionName is "focus" then
   tell application "iTerm"
    repeat with w in windows
     repeat with t in tabs of w
      repeat with s in sessions of t
       if id of s is item 2 of argv then
        select s
        select t
        select w
        activate
        return "focused"
       end if
      end repeat
     end repeat
    end repeat
   end tell
   error "Terminal no longer present"
  else if actionName is "new" then
   tell application "iTerm"
    if (count of windows) is 0 then
     set w to create window with default profile command (item 2 of argv)
     set s to current session of w
    else
     tell current window
      set t to create tab with default profile command (item 2 of argv)
     end tell
     set s to current session of t
    end if
    activate
    return id of s as text
   end tell
  end if
 end timeout
end run`;
export class MacTerminalHost implements TerminalHost {
  constructor(private apps:Pick<NativeApps,'claude'>=new NativeApps(homedir()),
    private command:(binary:string,args:string[],timeout:number,cwd?:string)=>Promise<string>=async(binary,args,timeout,cwd)=>(await exec(binary,args,{timeout,cwd,maxBuffer:2*1024*1024})).stdout){}
  private async run(binary:string,args:string[],timeout=7000,cwd?:string):Promise<string>{return this.command(binary,args,timeout,cwd);}
  private async script(args:string[]):Promise<string>{return this.run('/usr/bin/osascript',['-e',SCRIPT,...args],8500);}
  private tmux(socket:string|null,args:string[]):Promise<string>{return this.run('tmux',[...(socket?['-L',socket]:[]),...args]);}
  async inventory():Promise<TerminalInventory>{
    const processes=parseProcesses(await this.run('ps',['-axo','pid=,ppid=,tty=,comm=']));
    const panes:TmuxPane[]=[],clients:TmuxClient[]=[];
    for(const socket of [null,'master-board']){
      try{
        const [p,c]=await Promise.all([this.tmux(socket,['list-panes','-a','-F','#{session_id}|#{window_id}|#{pane_id}|#{pane_pid}|#{pane_tty}|#{pane_dead}|#{session_name}']),this.tmux(socket,['list-clients','-F','#{session_id}|#{client_tty}|#{client_name}|#{client_pid}'])]);
        for(const line of p.trim().split('\n')){const [session,window,pane,pid,tty,dead,name]=line.split('|');if(/^\$\d+$/.test(session)&&/^@\d+$/.test(window)&&/^%\d+$/.test(pane)&&/^\/dev\/tty\w+$/.test(tty))panes.push({socket,session,name,window,pane,pid:Number(pid),tty,dead:dead==='1'});}
        for(const line of c.trim().split('\n')){const [session,tty,name,pid]=line.split('|');if(session&&tty&&name)clients.push({socket,session,tty,name,pid:Number(pid)});}
      }catch{/* An absent tmux socket is normal. An observed owner is never resumed just because its pane is missing. */}
    }
    return {processes,panes,clients};
  }
  async tabs():Promise<TerminalTab[]>{return (await this.script(['list'])).trim().split('\n').flatMap(row=>{const[id,tty]=row.split('\t');return id&&/^\/dev\/tty\w+$/.test(tty)?[{id,tty}]:[];});}
  async focus(id:string):Promise<void>{await this.script(['focus',id]);}
  async revealPane(pane:TmuxPane,inventory:TerminalInventory,tabs:TerminalTab[]):Promise<'iterm-tmux'>{
    await this.tmux(pane.socket,['select-window','-t',pane.window]);
    await this.tmux(pane.socket,['select-pane','-t',pane.pane]);
    const connected=inventory.clients.filter(c=>c.socket===pane.socket&&c.session===pane.session).map(client=>({client,tab:tabs.find(t=>t.tty===client.tty)??matchingTab(inventory,client.pid,tabs)})).find(c=>c.tab);
    if(connected){await this.focus(connected.tab!.id);return 'iterm-tmux';}
    const binary=(await this.run('/usr/bin/which',['tmux'])).trim();
    const args=[binary,...(pane.socket?['-L',pane.socket]:[]),'attach-session','-t',pane.session];
    await this.script(['new',`/bin/sh -c ${shellQuote(`exec ${args.map(shellQuote).join(' ')}`)}`]);return 'iterm-tmux';
  }
  async launch(provider:'claude'|'codex',mode:'resume'|'fork'|'attach',id:string,cwd:string,name:string,settings:NativeLaunchSettings={}):Promise<TmuxPane>{
    const launcher=join(dirname(dirname(fileURLToPath(import.meta.url))),'scripts/native-terminal.mjs');
    await this.tmux('master-board',['-f','/dev/null','new-session','-d','-s',name,'-c',cwd,process.execPath,launcher,provider,mode,id,JSON.stringify(settings)]);
    const inv=await this.inventory();
    const pane=inv.panes.find(p=>p.socket==='master-board'&&p.name===name);
    if(!pane||pane.dead)throw Error('NATIVE_LAUNCH_UNCERTAIN');return pane;
  }
  async showCodex(id:string,ownerPid?:number|null):Promise<void>{
    const command=ownerPid?(await this.run('ps',['-p',String(ownerPid),'-o','comm='])).trim():'';
    const application=command.match(/^(.*\/(?:ChatGPT|Codex)\.app)\//)?.[1];
    await this.run('/usr/bin/open',[...(application?['-a',application]:[]),`codex://threads/${id}`]);
  }
  async showClaude(id:string,cwd:string,existingOwner=false):Promise<void>{
    const rows=await this.apps.claude().catch(error=>{if(error?.code==='ENOENT')return [];throw error;});
    const entry=desktopSessionForOpen(rows,id);
    if(entry&&!entry.local)throw Error('NATIVE_DESKTOP_REMOTE');
    if(existingOwner&&!entry)throw Error('NATIVE_DESKTOP_ID_UNAVAILABLE');
    if(entry){
      await this.run('/usr/bin/open',[claudeDesktopLink(id,entry.desktopId)]);
      return;
    }
    // Import an idle CLI conversation through the provider's supported command.
    // Its acknowledgement confirms navigation delivery, not a new model turn.
    const output=await this.run('python3',[fileURLToPath(new URL('../scripts/native-desktop.py',import.meta.url)),id],15000,cwd);
    if(!output.includes(`Opening session ${id} in Claude Desktop`))throw Error('NATIVE_OPEN_UNCONFIRMED');
  }
}
