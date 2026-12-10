import test from 'node:test';
import assert from 'node:assert/strict';
import { awakeWatchdog } from '../server/awake-watchdog';

test('the Reader export watchdog counts awake time, not the night the Mac slept (3 Nov READER_EXPORT_TIMEOUT)',()=>{
  let clock=0,expired=0;const fake={now:()=>clock,setInterval:()=>({}),clearInterval:()=>{}};
  const dog=awakeWatchdog(30*60_000,()=>expired++,{...fake,pollMs:15_000});
  // A DarkWake: 3 min awake, then 17 min asleep, again and again for 2 h of wall time.
  for(let cycle=0;cycle<6;cycle++){
    for(let s=0;s<12;s++){clock+=15_000;dog.poll();}
    clock+=17*60_000;dog.poll();
  }
  // 18 min awake, plus at most one poll interval for each of the 6 sleeps.
  assert.equal(expired,0,'about 18 min awake in 2 h');assert.equal(dog.awakeMs(),18*60_000+6*15_000);
  // Awake and stuck: it still stops after 30 awake minutes, once.
  for(let s=0;s<60;s++){clock+=15_000;dog.poll();}
  assert.equal(expired,1);dog.poll();assert.equal(expired,1);
});

test('a stopped watchdog never fires',()=>{
  let clock=0,expired=false;const dog=awakeWatchdog(60_000,()=>{expired=true;},{now:()=>clock,setInterval:()=>({}),clearInterval:()=>{},pollMs:15_000});
  dog.stop();for(let s=0;s<10;s++){clock+=15_000;dog.poll();}assert.equal(expired,false);
});

test('Sol, PR 52: many short wakes add up; 200 wakes of 10 s between 17 min sleeps time out',()=>{
  let clock=0,expired=0,firedAtWake=-1;const dog=awakeWatchdog(30*60_000,()=>{expired++;},{now:()=>clock,setInterval:()=>({}),clearInterval:()=>{},pollMs:15_000});
  for(let wake=0;wake<200;wake++){
    clock+=17*60_000;dog.poll();// the overdue timer fires once at each wake
    clock+=10_000;// awake 10 s, asleep again before the next 15 s poll
    if(expired&&firedAtWake<0)firedAtWake=wake;
  }
  assert.equal(expired,1,'33 min awake in all: it times out, once');
  assert.ok(firedAtWake>0&&firedAtWake<200);
});
