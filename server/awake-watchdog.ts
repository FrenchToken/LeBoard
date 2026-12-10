/**
 * A deadline that counts only the time the Mac is awake.
 *
 * A plain `setTimeout` counts sleep: on 3 Nov the Reader started at each maintenance DarkWake
 * (about every 17 min, a few seconds to 3 min awake), and its 30 min export watchdog fired while
 * the exporter had run for only a few minutes. Here each poll adds the time since the last poll. A gap longer
 * than `sleepGapMs` is sleep (the process was frozen): it adds one poll interval, the most a process can have
 * been awake around that gap without another poll. So many short wakes still add up (Sol, PR 52: 200 wakes of
 * 10 s between 17 min sleeps must time out), while a night of sleep adds almost nothing.
 */
export interface AwakeWatchdogOptions {now?:()=>number;pollMs?:number;sleepGapMs?:number;setInterval?:(fn:()=>void,ms:number)=>{unref?:()=>void}&unknown;clearInterval?:(handle:any)=>void}
export function awakeWatchdog(limitMs:number,onExpire:()=>void,options:AwakeWatchdogOptions={}){
  const now=options.now??Date.now,pollMs=options.pollMs??15_000,sleepGapMs=options.sleepGapMs??Math.max(4*pollMs,60_000);
  const every=options.setInterval??((fn:()=>void,ms:number)=>setInterval(fn,ms)),clear=options.clearInterval??((h:any)=>clearInterval(h));
  let last=now(),awake=0,done=false;
  const poll=()=>{
    if(done)return;
    const at=now(),gap=at-last;last=at;
    if(gap>0)awake+=gap<=sleepGapMs?gap:pollMs;
    if(awake>=limitMs){done=true;clear(handle);onExpire();}
  };
  const handle=every(poll,pollMs);(handle as {unref?:()=>void}).unref?.();
  return {poll,awakeMs:()=>awake,stop:()=>{if(!done){done=true;clear(handle);}}};
}
