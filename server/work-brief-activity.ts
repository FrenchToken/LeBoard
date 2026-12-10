import type { Runtime } from './config';
import type { WorkBriefSnapshot } from '../shared/work-brief';
import { collectWork, workDate } from './work-brief-source';
import { demoWorkActivity } from './work-brief-demo';

/** On-demand local projection. No model call and no change to the frozen morning edition. */
export class WorkBriefActivity {
  private value:WorkBriefSnapshot['activityToday']=null;
  private pending=false;
  constructor(private runtime:Runtime,private excluded:()=>ReadonlySet<string>=()=>new Set()){}
  /** Context preview reuses the page's existing activity read; it never triggers a scan. */
  peek(){return this.runtime.demo?demoWorkActivity(new Date()):this.value;}
  snapshot(now=new Date(),enabled=true){
    if(this.runtime.demo)return {activityToday:demoWorkActivity(now),activityLoading:false};
    const date=workDate(now);
    if(this.value?.date!==date)this.value=null;
    if(!enabled)return {activityToday:this.value,activityLoading:this.pending};
    if(!this.runtime.demo&&!this.pending&&(!this.value||now.getTime()-Date.parse(this.value.observedAt)>90_000)){
      this.pending=true;
      const tomorrow=new Date(Date.parse(date)+86400_000).toISOString().slice(0,10);
      void collectWork(this.runtime.home,tomorrow,this.excluded()).then(packet=>{
        this.value={date,observedAt:new Date().toISOString(),warnings:packet.coverage.warnings,sessions:packet.sources.map(s=>({...s.session,latestText:s.messages.at(-1)?.text.slice(0,600)??''}))};
      }).catch(()=>{this.value={date,observedAt:new Date().toISOString(),warnings:['ACTIVITY_SOURCE_UNAVAILABLE'],sessions:[]};}).finally(()=>{this.pending=false;});
    }
    return {activityToday:this.value,activityLoading:this.pending};
  }
}
