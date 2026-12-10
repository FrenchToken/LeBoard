/*
 * #409 (F2), part C: the Board's own measure of a page's teaching regions. The browser answers, not hand-written rules:
 * - Candidates: an IntersectionObserver (root: the frame's viewport) on the regions this version declares as teaching.
 *   It accounts for ancestors that clip and for zero-sized or display:none boxes: only a region with a positive
 *   intersection is a candidate. The Board also says what it shows of the frame; a candidate outside it is left out.
 * - Seen: each candidate is hit-tested. A grid of 3 × 3 points, inset from the edges, inside the part of the region the
 *   Board shows; document.elementFromPoint gives the element under each point, and a point hits when that element is the
 *   region or inside it. `share` is the part of the points that hit. Hit-testing follows clip-path of any shape, clips on
 *   body, transforms, overlays and visibility: hidden. Element.checkVisibility({opacityProperty, visibilityProperty,
 *   contentVisibilityAuto}) false gives 0 (opacity: 0). A region that is a closed <details> shows only its summary: 0.
 *   Known limits (hit-testing answers « what would a click reach », not « what is painted »): an opaque overlay with
 *   pointer-events: none lets the region count; a transparent overlay that takes clicks stops it; a mask with holes
 *   still hits; a region with pointer-events: none never hits.
 * - Priority, then turns: each tick (400 ms) first measures the regions he touched, while they hold priority: a click,
 *   focus or selection for 10 s; the region under the pointer while the pointer is over it and moved within the last
 *   5 s. Then the regions nearest the centre of what the Board shows, as many as half the 4 ms budget allows at the
 *   measured cost of one measure; the others take turns, the one measured longest ago first, in the rest of the budget.
 *   The elapsed time is checked before every measure: a measure starts only while under 4 ms and, after the first, only
 *   if its measured cost still ends within 4 ms; otherwise the tick stops and the next one resumes with the regions
 *   measured longest ago. A tick lasts at most the budget plus one measure (the first after a layout change can be
 *   expensive).
 * - The cadence is measured, not promised: each region in the report carries `every`, its measured interval between two
 *   measures (or since it came into view). A region whose interval is longer than 1.2 s is `unmeasured`: neither seen
 *   nor not seen. The Board records that state on its own (src/lib/conceptViews.ts); `slowest` is the longest interval.
 * - Only positive observations count: a run is how long a region has been seen in a row, from measures each within 1.2 s
 *   of the one before; `reached` turns true once it covers 3 s (a report changes only when `reached`, `unmeasured`, a
 *   share or a box does, not every tick). A negative measure, a gap longer than 1.2 s, leaving the view, or the page
 *   being hidden, frozen, left or restored from the back/forward cache ends it. The Board credits a region only once it
 *   is `reached`.
 * - Little work: no observer and no timer for a page that declares no teaching region (the Board opens no port then);
 *   the timer runs only while the Board shows part of the frame, the document is visible and a candidate exists; a
 *   report is sent only when something changed (a region, its share or its box, to the pixel).
 * Protocol, on a private MessagePort the Board hands the page once loaded:
 *   Board → page  {type: 'master-board:regions-port', steps, generation} (the port in `ports`; every declared region;
 *                                                                       every report carries the generation back)
 *   Board → page  {type: 'view', top, bottom, left, right}             each half second: what the Board shows of the frame,
 *                                                                       in the frame's viewport coordinates (empty: hidden)
 *   page → Board  {type: 'gone', generation}                        on pagehide: the last report no longer holds
 *   page → Board  {type: 'regions', generation, width, height, slowest, ms,
 *                  regions: [{step, top, left, width, height, share, reached, unmeasured, every}]}
 *                                                                       `ms`: the longest tick since the last report
 * Known limit (decided 18/11 for #409): this script shares the page's JavaScript realm. A page script that replaces a
 * built-in after it runs (Array.prototype.push, Map.prototype.get, MessagePort.prototype.postMessage, ...) can fake or
 * drop a report, and one that calls focus() or sets the selection moves the priority (those events are the browser's
 * own). Pages are written by our agents: a page that games its own sensor is an authoring defect (docs/agent-pages.md),
 * not an attack this script can stop from inside the page. An event a page script dispatches (isTrusted false) never
 * moves the priority.
 * Unknown stays unknown: if IntersectionObserver, elementFromPoint, checkVisibility or another function it keeps is
 * missing, or is not the browser's own when this script runs, it reports nothing. It is injected after the Board's link
 * script and before the page's scripts; when a page script comes before <head>, the server does not inject it
 * (server/artifact-content.ts). Its message listener is the first one a page script could compete with, and it stops the
 * event, so the page never sees the port. The Board decides what he reached (src/lib/conceptViews.ts).
 */
export const PAGE_REGIONS = `<script>(function(){if(typeof Element==='undefined'||typeof Document==='undefined'||typeof EventTarget==='undefined'||typeof Node==='undefined')return;`
  + `var EP=Element.prototype,DP=Document.prototype,rect=EP.getBoundingClientRect,attr=EP.getAttribute,all=DP.querySelectorAll,hit=DP.elementFromPoint,`
  + `seen=EP.checkVisibility,inside=Node.prototype.contains,closest=EP.closest,selection=DP.getSelection,IO=window.IntersectionObserver,text=Function.prototype.toString,`
  + `on=EventTarget.prototype.addEventListener,every=window.setInterval,stop=window.clearInterval,clock=window.performance&&performance.now?performance.now.bind(performance):Date.now,`
  + `port=null,wanted=[],view=null,io=null,timer=null,live=new Set(),watched=new Set(),shares=new Map(),runs=new Map(),meas=new Map(),enter=new Map(),`
  + `pick=null,pickAt=0,over=null,overAt=0,moved=0,cost=0,last='',worst=0,gen=0,TICK=400,BUDGET=4,GAP=1200,REACHED=3000,HOLD=10000,HOVER=5000;`
  + `function own(f){try{return typeof f==='function'&&/\\{\\s*\\[native code\\]\\s*\\}\\s*$/.test(text.call(f));}catch(e){return false;}}`
  + `var trusted=[rect,attr,all,hit,seen,inside,closest,selection,IO,on,every,stop].every(own);`
  + `function watch(){var list=all.call(document,'[data-mb-step]');for(var i=0;i<list.length;i++){var el=list[i];if(!watched.has(el)&&wanted.indexOf(attr.call(el,'data-mb-step'))>=0){watched.add(el);io.observe(el);}}}`
  + `function shown(){return view&&view.bottom-view.top>=1&&view.right-view.left>=1&&document.visibilityState==='visible';}`
  // Forget every observation: the page was hidden, frozen, left or restored from the back/forward cache.
  + `function forget(){shares.clear();runs.clear();meas.clear();enter.clear();last='';}`
  + `function drop(el){shares.delete(el);runs.delete(el);meas.delete(el);enter.delete(el);}`
  + `function candidates(){var out=[];live.forEach(function(el){if(!el.isConnected){live.delete(el);drop(el);return;}var r=rect.call(el),`
  + `p={top:Math.max(r.top,view.top),left:Math.max(r.left,view.left),bottom:Math.min(r.bottom,view.bottom),right:Math.min(r.right,view.right)};`
  + `if(p.bottom-p.top>=1&&p.right-p.left>=1)out.push({el:el,r:r,p:p,i:out.length});});return out;}`
  + `function measure(x){if(!seen.call(x.el,{opacityProperty:true,visibilityProperty:true,contentVisibilityAuto:true})||closest.call(x.el,'details:not([open])'))return 0;var hits=0;`
  + `for(var a=1;a<=3;a++)for(var b=1;b<=3;b++){var e=hit.call(document,x.p.left+(x.p.right-x.p.left)*(a/4),x.p.top+(x.p.bottom-x.p.top)*(b/4));if(e&&(e===x.el||inside.call(x.el,e)))hits++;}return hits/9;}`
  // The regions he touched (while they hold priority) and the regions nearest the centre of what the Board shows are
  // measured first, every tick, as many as half the budget allows at the measured cost of one measure; the others take
  // turns in the rest of the 4 ms, the one measured longest ago first. The elapsed time is checked before every measure,
  // the priority ones too: the first measure after a layout change can be the expensive one, so the tick stops at the
  // budget and the next one resumes. Each region's interval between two measures is measured, not promised: a region in
  // view whose interval is longer than 1.2 s is `unmeasured` (neither seen nor not seen).
  // A run is a series of positive measures of one region, each within GAP (1.2 s) of the one before: anything else starts
  // it again. `reached` once it covers 3 s; a region that leaves the view, or a negative measure, ends it.
  + `function regionOf(t){var el=t&&t.nodeType===1?t:t&&t.parentElement;while(el){el=closest.call(el,'[data-mb-step]');if(!el)return null;if(watched.has(el))return el;el=el.parentElement;}return null;}`
  // Only the browser's own input events move the priority (isTrusted): an event a page script dispatches changes nothing.
  + `function real(e){return !!e&&e.isTrusted===true;}`
  + `function choose(t){var el=regionOf(t);if(el){pick=el;pickAt=clock();}}`
  + `function touch(e){if(real(e))choose(e.target);}`
  + `function hover(e){if(!real(e))return;over=regionOf(e.target);overAt=moved=clock();}`
  // The touched regions that still hold priority, the latest first: a click, focus or selection for 10 s; the region under
  // the pointer while the pointer is over it and moved within the last 5 s.
  + `function touched(t){var out=[];if(pick&&t-pickAt<=HOLD)out.push({el:pick,at:pickAt});if(over&&t-moved<=HOVER&&!(out.length&&out[0].el===over))out.push({el:over,at:overAt});`
  + `return out.sort(function(a,b){return b.at-a.at;}).map(function(x){return x.el;});}`
  // Room for one more measure in this tick: the first one while under budget; the next ones only if the measured cost
  // of one measure still ends within the budget.
  + `function room(t0,done){var e=clock()-t0;return e<BUDGET&&(!done||e+cost<=BUDGET);}`
  + `function at(x){var o=meas.get(x.el);return o?o.at:-1;}`
  + `function one(x){var a=clock(),s=measure(x),now=clock(),r=runs.get(x.el),o=meas.get(x.el);cost=cost?cost*0.75+(now-a)*0.25:Math.max(now-a,0.01);`
  + `meas.set(x.el,{at:now,every:now-(o?o.at:enter.get(x.el))});shares.set(x.el,s);`
  + `if(s>=0.5){if(r&&now-r.last<=GAP)r.last=now;else runs.set(x.el,{since:now,last:now});}else runs.delete(x.el);}`
  + `function tick(){if(!shown()){forget();schedule();return;}var t0=clock(),c=candidates(),inView=new Set();for(var i=0;i<c.length;i++){inView.add(c[i].el);if(!enter.has(c[i].el))enter.set(c[i].el,t0);}`
  + `enter.forEach(function(v,el){if(!inView.has(el))drop(el);});`
  + `var held=touched(t0),cx=(view.left+view.right)/2,cy=(view.top+view.bottom)/2;c.forEach(function(x){var dx=(x.p.left+x.p.right)/2-cx,dy=(x.p.top+x.p.bottom)/2-cy;var k=held.indexOf(x.el);x.d=k>=0?k-held.length:dx*dx+dy*dy;});`
  + `var order=c.slice().sort(function(a,b){return a.d-b.d;}),n=Math.min(order.length,cost?Math.max(1,Math.floor(BUDGET/2/cost)):1),first=order.slice(0,n),rest=order.slice(n),k,m=0;`
  // A tick cut short: the measured cost has grown, so the next tick's priority set is smaller, and the others take their
  // turn, the one measured longest ago first.
  + `for(k=0;k<first.length&&room(t0,k);k++)one(first[k]);`
  + `rest.sort(function(a,b){return at(a)-at(b)||a.i-b.i;});while(m<rest.length&&room(t0,k+m))one(rest[m++]);`
  + `var now2=clock(),slowest=0;runs.forEach(function(r,el){if(now2-r.last>GAP)runs.delete(el);});`
  + `var out=[],key='';for(var j=0;j<c.length;j++){var y=c[j],sh=shares.get(y.el),o=meas.get(y.el),every=o?Math.max(o.every,now2-o.at):now2-enter.get(y.el),unmeasured=every>GAP;`
  + `slowest=Math.max(slowest,every);if(sh===undefined&&!unmeasured)continue;var step=attr.call(y.el,'data-mb-step'),ru=runs.get(y.el),reached=!unmeasured&&!!ru&&ru.last-ru.since>=REACHED;`
  + `out.push({step:step,top:y.r.top,left:y.r.left,width:y.r.width,height:y.r.height,share:sh===undefined?0:sh,reached:reached,unmeasured:unmeasured,every:Math.round(every)});`
  + `key+=step+':'+Math.round(y.r.top)+','+Math.round(y.r.left)+','+Math.round(y.r.width)+','+Math.round(y.r.height)+','+(sh===undefined?'-':sh)+','+(reached?1:0)+(unmeasured?'u':'')+';';}`
  + `key+='|'+document.documentElement.clientWidth+'x'+document.documentElement.clientHeight;var spent=clock()-t0;if(spent>worst)worst=spent;`
  // `ms`: the longest tick since the last report, so a slow tick that changed nothing is still reported.
  + `if(key!==last){last=key;port.postMessage({type:'regions',generation:gen,width:document.documentElement.clientWidth,height:document.documentElement.clientHeight,`
  + `slowest:Math.round(slowest),ms:worst,regions:out});worst=0;}if(!c.length)schedule(false);}`
  + `function onView(m){var v=m.data;if(v&&v.type==='view'&&[v.top,v.bottom,v.left,v.right].every(isFinite)){var first=!view;view=v;watch();schedule();if(first&&timer!==null)tick();}}`
  + `function schedule(want){var go=want!==false&&port&&shown()&&live.size>0;if(go&&timer===null){timer=every(tick,TICK);}else if(!go&&timer!==null){stop(timer);timer=null;}}`
  + `on.call(window,'message',function(e){if(!e.data||e.data.type!=='master-board:regions-port')return;e.stopImmediatePropagation();if(e.source!==parent||!e.ports||!e.ports[0])return;`
  // A second port from the Board (the frame's load event came after its first height report): it replaces the first,
  // the measures go on, and the next tick reports to it. Only the Board's window is `parent`.
  + `var g=typeof e.data.generation==='number'?e.data.generation:0;if(port){if(io){var old=port;port=e.ports[0];gen=g;port.onmessage=onView;last='';try{old.close();}catch(x){}}return;}`
  + `port=e.ports[0];gen=g;if(!trusted)return;wanted=Array.isArray(e.data.steps)?e.data.steps.filter(function(s){return typeof s==='string';}):[];if(!wanted.length)return;`
  + `io=new IO(function(entries){for(var k=0;k<entries.length;k++){var en=entries[k],ir=en.intersectionRect;`
  + `if(en.isIntersecting&&ir.width>0&&ir.height>0)live.add(en.target);else{live.delete(en.target);drop(en.target);}}if(!live.size&&timer!==null)tick();schedule();},{threshold:[0,0.01,0.25,0.5,0.75,1]});watch();`
  + `['pointerdown','focusin','click'].forEach(function(t){on.call(document,t,touch,true);});on.call(document,'pointerover',hover,true);`
  + `on.call(document,'pointermove',function(e){if(real(e))moved=clock();},true);on.call(document,'pointerout',function(e){if(real(e)&&!e.relatedTarget)over=null;},true);`
  + `on.call(document,'selectionchange',function(e){if(!real(e))return;var sl=selection.call(document);if(sl&&sl.anchorNode)choose(sl.anchorNode);},true);`
  + `port.onmessage=onView;`
  + `on.call(document,'visibilitychange',function(){if(document.visibilityState!=='visible')forget();schedule();},true);on.call(document,'freeze',function(){forget();},true);`
  + `on.call(window,'pagehide',function(){forget();if(port)port.postMessage({type:'gone',generation:gen});},true);on.call(window,'pageshow',function(){forget();schedule();},true);`
  + `['scroll','resize','toggle','transitionend'].forEach(function(t){on.call(window,t,function(){schedule();},true);});},true);})();</script>`;
