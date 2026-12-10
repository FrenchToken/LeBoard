/* Sourced native drawings for the replay examples. Facts live beside each example.
   No network, fonts, random geometry, or accumulated animation state. */
(function (S) {
  'use strict';
  const E = S.samples = {};
  const C = { ink: 'var(--ink)', muted: 'var(--muted)', line: 'var(--line)', bg: 'var(--surface)',
    blue: 'var(--data)', violet: 'var(--value)', gold: 'var(--quantity)', red: 'var(--cost)', green: 'var(--result)' };
  const N = S.node;
  const G = (p, x = 0, y = 0, scale = 1) => N(p, 'g', { transform: `translate(${x},${y}) scale(${scale})` });
  function text(p, x, y, value, size = 30, color = C.ink, anchor = 'start', mono = false) {
    const n = S.label(p, x, y, value, size, mono ? 'mo' : '');
    n.style.fill = color; n.setAttribute('text-anchor', anchor); return n;
  }
  function line(p, x1, y1, x2, y2, color = C.line, width = 2, dash = '') {
    return N(p, 'line', { x1, y1, x2, y2, stroke: color, 'stroke-width': width,
      'stroke-dasharray': dash, 'vector-effect': 'non-scaling-stroke' });
  }
  function path(p, d, color = C.ink, width = 2, fill = 'none', dash = '') {
    return N(p, 'path', { d, fill, stroke: color, 'stroke-width': width,
      'stroke-dasharray': dash, 'stroke-linecap': 'round', 'stroke-linejoin': 'round',
      'vector-effect': 'non-scaling-stroke' });
  }
  function rect(p, x, y, w, h, fill = 'none', stroke = C.line, r = 0) {
    return N(p, 'rect', { x, y, width: w, height: h, fill, stroke, rx: r,
      'stroke-width': 1.8, 'vector-effect': 'non-scaling-stroke' });
  }
  function circle(p, x, y, r, fill = C.bg, stroke = C.ink) {
    return N(p, 'circle', { cx: x, cy: y, r, fill, stroke, 'stroke-width': 2,
      'vector-effect': 'non-scaling-stroke' });
  }
  function arrow(p, a, b, color = C.ink, dash = '') {
    line(p, ...a, ...b, color, 2, dash);
    const theta = Math.atan2(b[1] - a[1], b[0] - a[0]);
    const wing = d => [b[0] - 13 * Math.cos(theta + d), b[1] - 13 * Math.sin(theta + d)];
    path(p, `M${wing(.45)} L${b} L${wing(-.45)}`, color);
  }
  function sketch(p, x, y, w, h, color = C.ink, fill = C.bg) {
    path(p, `M${x+2} ${y+1} Q${x+w*.52} ${y-3} ${x+w-1} ${y+2} L${x+w+2} ${y+h-2} Q${x+w*.48} ${y+h+3} ${x-1} ${y+h-1} Z`,color,2,fill);
    path(p, `M${x+4} ${y-1} L${x+w+1} ${y+3} L${x+w-1} ${y+h+2} L${x+2} ${y+h-3}`,color,.7);
  }
  function file(p, x, y, w, h, name, rows = [], color = C.ink) {
    const g = G(p, x, y);
    path(g, `M0 0 H${w-28} L${w} 28 V${h} H0Z M${w-28} 0 V28 H${w}`,color,2,C.bg);
    if (name) text(g, 22, 48, name, 28, color);
    rows.forEach((v, i) => text(g, 22, 95 + i*39, v, 26, C.ink, 'start', true));
    // Ruled contents remain visible when a nested file is too small for words.
    // These marks represent bytes, not invented JSON or measured file size.
    const ruledY = rows.length ? 112 + rows.length * 39 : 80;
    for (let i = 0; ruledY + i * 18 < h - 15; i++)
      line(g, 22, ruledY + i * 18, w - 30 - (i % 3) * 22, ruledY + i * 18, color, .9);
    return g;
  }
  function chip(p, x, y, w, h, label, color = C.ink) {
    const g = G(p,x,y); rect(g,0,0,w,h,C.bg,color,7);
    for(let i=1;i<8;i++) { const u=w*i/8;line(g,u,-8,u,0,color);line(g,u,h,u,h+8,color); }
    for(let i=1;i<5;i++) { const v=h*i/5;line(g,-8,v,0,v,color);line(g,w,v,w+8,v,color); }
    for(let i=0;i<4;i++)for(let j=0;j<2;j++)rect(g,16+i*(w-32)/4,15+j*(h-30)/2,(w-44)/4,(h-42)/2,'var(--surface-2)',C.line,2);
    if(label)text(g,w/2,h+42,label,28,color,'middle'); return g;
  }
  function memory(p,x,y,w,h,parts,total) {
    let left=x;
    parts.forEach(part=>{const width=w*part.value/total;
      rect(p,left,y,width,h,part.color,C.bg);
      if(part.hatch)for(let xx=left;xx<left+width;xx+=10)line(p,xx,y+3,Math.min(xx+8,left+width),y+h-3,C.bg,.7);
      left+=width;
    }); rect(p,x,y,w,h,'none',C.ink);
    return { left:x, width:w, total };
  }
  function pod(p,x,y,w,h,label,ip,port,color=C.blue) {
    const g=G(p,x,y);
    path(g,`M${h/2} 0 H${w-h/2} Q${w} 0 ${w} ${h/2} Q${w} ${h} ${w-h/2} ${h} H${h/2} Q0 ${h} 0 ${h/2} Q0 0 ${h/2} 0Z`,color,2,'var(--surface-2)');
    chip(g,27,24,62,50,'',color);
    text(g,112,46,label,30,color);text(g,112,84,ip,26,C.ink,'start',true);
    if(port){rect(g,w/2-48,-20,96,34,C.bg,color,5);text(g,w/2,6,port,25,color,'middle',true);}
    return g;
  }
  E.path = function (g) {
    // Same host, addresses and placement as still 1. DNS is a side lookup.
    const browser=G(g,70,82);
    sketch(browser,0,0,405,205);
    for(let i=0;i<3;i++)circle(browser,20+i*19,18,4,C.line,C.line);
    line(browser,12,38,393,38,C.line);
    text(browser,24,78,'shop.example.com',29,C.ink,'start',true);
    path(browser,'M20 98 H381 M20 181 H381',C.line,1);
    for(let i=0;i<3;i++){const x=30+i*119;path(browser,`M${x} 162 L${x} 119 L${x+63} 118 L${x+65} 162 Z`,C.line,1.4);path(browser,`M${x+14} 118 Q${x+30} 92 ${x+48} 118`,C.line,1.4);}
    path(browser,'M0 205 L-25 226 H430 L405 205',C.ink,2,'var(--surface-2)');
    text(g,70,58,'Browser',34);
    sketch(g,635,95,586,126,C.violet,'var(--surface-2)');
    text(g,660,134,'DNS',30,C.violet); text(g,660,185,'shop.example.com → 203.0.113.10',26,C.ink,'start',true);
    arrow(g,[482,152],[624,152],C.violet,'6 7');text(g,505,130,'lookup',24,C.muted);
    sketch(g,130,385,360,110,C.violet,'var(--surface-2)');
    path(g,'M159 425 H175 M175 425 L200 410 M175 425 H200 M175 425 L200 440',C.violet);
    text(g,220,423,'Load balancer',28,C.violet);text(g,155,471,'203.0.113.10:443',27,C.ink,'start',true);
    path(g,'M594 285 Q1200 278 1838 285 L1840 801 Q1200 807 592 800Z',C.muted,1.6,'none','12 10');
    text(g,617,328,'k3s cluster',30,C.muted);
    // Machine housings contain ports, CPUs, memory and their live application.
    [620,1030,1440].forEach((x,i)=>{
      sketch(g,x,390,365,375,C.muted,'var(--surface-2)');
      line(g,x+10,418,x+355,418,C.muted);
      for(let k=0;k<4;k++)rect(g,x+18+k*36,432,26,26,C.bg,C.muted,3);
      for(let k=0;k<16;k++)rect(g,x+18+k*20,696,15,17,C.bg,C.line,1);
      text(g,x+18,747,`node ${i+1} · 10.0.1.${11+i}`,25,C.ink,'start',true);
      text(g,x+18,675,'4 vCPU · 16 GiB',25,C.muted);
    });
    pod(g,644,526,317,104,'Traefik','Ingress',null,C.violet);
    pod(g,1054,526,317,104,'shop-api','10.42.1.7','8080');
    pod(g,1464,526,317,104,'shop-api','10.42.2.5','8080');
    // Service is a routing record, not a packet hop.
    text(g,1306,115,'Service · shop-api',30,C.violet);
    text(g,1306,155,'10.43.27.104:80',27,C.ink,'start',true);
    line(g,1306,176,1815,176,C.line);
    text(g,1306,214,'10.42.1.7:8080',27,C.blue,'start',true);
    text(g,1306,254,'10.42.2.5:8080',27,C.muted,'start',true);
    text(g,641,366,'shop.example.com → shop-api',26,C.violet,'start',true);
    const route=[[485,272],[310,367],[540,552],[1005,494],[1212,483]];
    path(g,'M310 309 V375 M490 445 Q553 446 558 529 L632 563 M962 564 Q1000 568 1000 488 H1212 V501',C.muted,2.4);
    path(g,'M1540 276 V335 H1622 V503',C.violet,1.4,'none','6 8');
    const ghosts=route.map((a,i)=>circle(g,...a,8,C.red,C.red));
    const token=G(g);rect(token,-56,-21,112,42,C.red,C.bg,8);
    text(token,0,10,'GET /',27,C.bg,'middle',true);
    const caption=text(g,72,816,'',30,C.red);
    const stages=['Resolve the host','Connect on HTTPS 443','Ingress reads the hostname','Ingress selects a Service endpoint','Arrive on node 2 · port 8080'];
    return progress=>{
      const p=S.clamp(progress,0,4),i=Math.floor(p),f=p-i,n=route[Math.min(i+1,4)];
      token.setAttribute('transform',`translate(${S.lerp(route[i][0],n[0],f)},${S.lerp(route[i][1],n[1],f)})`);
      ghosts.forEach((v,j)=>v.style.opacity=j<i?.18+.1*j:0);
      caption.textContent=stages[Math.round(p)];
    };
  };
  E.amount = function (g) {
    text(g,100,83,'KV cache · Llama 3.1 8B',42);
    text(g,100,132,'“Read this paper and …” · 8,000 tokens',29,C.muted);
    // Fixed footprint, thickness proportional to 2 × layers × KV heads × head width.
    const makeSlab=(x,y,heads,ghost)=>{
      const h=heads*7.0, w=520, dx=150,dy=-91, q=G(g,x,y);
      const fill=ghost?'var(--surface-2)':'var(--slab)';
      path(q,`M0 0 H${w} L${w+dx} ${dy} H${dx}Z`,C.blue,1.5,fill,ghost?'6 7':'');
      path(q,`M0 0 H${w} V${h} H0Z`,C.blue,1.5,fill,ghost?'6 7':'');
      path(q,`M${w} 0 L${w+dx} ${dy} V${dy+h} L${w} ${h}Z`,C.blue,1.5,fill,ghost?'6 7':'');
      for(let i=1;i<32;i++)line(q,w*i/32,0,w*i/32,h,C.line,.6);
      for(let i=1;i<heads*2;i++)line(q,0,h*i/(heads*2),w,h*i/(heads*2),C.line,.6);
      line(q,0,h/2,w,h/2,C.violet,2);
      for(let i=1;i<16;i++)line(q,dx+w*i/16,dy,w*i/16,0,C.line,.7);
      text(q,-28,h*.32,'K',30,C.blue,'end');text(q,-28,h*.85,'V',30,C.violet,'end');
      line(q,w+dx+25,dy,w+dx+25,dy+h,C.muted);
      line(q,w+dx+16,dy,w+dx+34,dy,C.muted);line(q,w+dx+16,dy+h,w+dx+34,dy+h,C.muted);
      text(q,w+dx+47,dy+h/2+8,`${heads} heads`,28,C.muted);
      text(q,w/2+dx*.35,-35,ghost?'4.19 GB':'1.05 GB',50,ghost?C.muted:C.gold,'middle');
      return q;
    };
    const tall=makeSlab(1030,354,32,true);
    makeSlab(170,555,8,false);
    text(g,170,675,'32 layers',28,C.muted);text(g,500,675,'8,000 tokens',28,C.muted);
    text(g,1090,688,'Same tokens · same layers',29,C.muted);
    const times=text(g,1080,773,'4× thicker',56,C.gold);
    text(g,100,790,'128 KiB / token = 2 × 32 × 8 × 128 × 2 B',30);
    // Four query heads share each cached K/V head. These are connections, not empty bars.
    text(g,1095,93,'32 query heads · 8 KV heads',29,C.muted);
    for(let h=0;h<8;h++){
      for(let q=0;q<4;q++){const x=1110+h*76+q*14;circle(g,x,137,4,C.blue,C.blue);line(g,x,142,1130+h*76,179,C.line,.8);}
      circle(g,1130+h*76,184,8,C.violet,C.violet);
    }
    return p=>{tall.style.opacity=.35+.65*S.clamp(p-1,0,1);times.style.opacity=S.clamp(p-1,0,1);};
  };
  const xs=[1,2,3],ys=[2,4,5],eta=.05;
  const loss=w=>xs.reduce((a,x,i)=>a+(w*x-ys[i])**2,0)/3;
  const slope=w=>(28*w-50)/3;
  const weights=[0,5/6,23/18];
  const fmt=n=>n.toFixed(2).replace('-', '−');
  function dataPlot(p,x,y,w=620,h=400) {
    const pt=(a,b)=>[x+a*w/3.6,y+h-b*h/6];
    for(let i=1;i<=5;i++)line(p,x,y+h-i*h/6,x+w,y+h-i*h/6,C.line,1);
    arrow(p,[x,y+h],[x+w+20,y+h],C.muted);arrow(p,[x,y+h],[x,y-20],C.muted);
    text(p,x+w+25,y+h+10,'x',27,C.muted);text(p,x-30,y-30,'y',27,C.muted);
    xs.forEach((a,i)=>{circle(p,...pt(a,ys[i]),7,C.ink,C.ink);text(p,...[pt(a,ys[i])[0]-10,pt(a,ys[i])[1]-23],`(${a}, ${ys[i]})`,28,C.ink,'end');text(p,pt(a,0)[0],y+h+36,String(a),25,C.muted,'middle');});
    return pt;
  }
  E.transform = function (g) {
    text(g,105,80,'Fit the same three points',38);text(g,1060,80,'The squared error becomes a height',34);
    const pt=dataPlot(g,135,180,620,430);
    const model=path(g,'',C.blue,3),gaps=xs.map(()=>line(g,0,0,0,0,C.gold,2));
    const gapLabels=xs.map(()=>text(g,0,0,'',27,C.gold));
    const bx=1050,by=625,bw=690,bh=440;
    const bowl=(w,l)=>[bx+w*bw/3.5,by-l*bh/16];
    arrow(g,[bx,by],[1790,by],C.muted);arrow(g,[bx,by],[bx,165],C.muted);
    let d='';for(let i=0;i<=140;i++){const w=i*3.4/140;d+=(i?' L':'M')+bowl(w,loss(w));}path(g,d,C.gold,2.4);
    text(g,1785,667,'w',28,C.blue);text(g,1045,151,'L(w)',30,C.gold);
    const history=weights.map(w=>circle(g,...bowl(w,loss(w)),7,'none',C.blue));
    const ball=circle(g,0,0,13,C.blue,C.bg),stem=line(g,0,0,0,0,C.blue,1.5),tangent=line(g,0,0,0,0,C.violet,3);
    const wlabel=text(g,255,708,'',36,C.blue),llabel=text(g,1060,708,'',36,C.gold);
    const grad=text(g,1055,760,'',29,C.violet);
    const equation=text(g,135,787,'w ← w − 0.05 × slope',30,C.muted);
    return progress=>{
      const p=S.clamp(progress,0,2),w=S.sample(weights,p),j=Math.floor(p),b=bowl(w,loss(w));
      model.setAttribute('d',`M${pt(0,0)} L${pt(3.3,3.3*w)}`);
      xs.forEach((x,i)=>{const a=pt(x,w*x),z=pt(x,ys[i]);S.attrs(gaps[i],{x1:a[0],y1:a[1],x2:z[0],y2:z[1]});S.attrs(gapLabels[i],{x:a[0]+17,y:(a[1]+z[1])/2});gapLabels[i].textContent=fmt(Math.abs(w*x-ys[i]));});
      S.attrs(ball,{cx:b[0],cy:b[1]});S.attrs(stem,{x1:b[0],y1:b[1],x2:b[0],y2:by});
      const dw=.18,a=bowl(w-dw,loss(w)-slope(w)*dw),z=bowl(w+dw,loss(w)+slope(w)*dw);
      S.attrs(tangent,{x1:a[0],y1:a[1],x2:z[0],y2:z[1]});
      history.forEach((v,i)=>v.style.opacity=i<j?.25:0);
      wlabel.textContent=`y = ${fmt(w)}x`;llabel.textContent=`L = ${fmt(loss(w))}`;
      grad.textContent=`slope ${fmt(slope(w))}`;equation.style.opacity=p>.95?1:0;
    };
  };
  E.loop = function (g) {
    // The same fit as still 4, displayed as a repeated computation.
    text(g,85,75,'One training step returns to the same model',38);
    const pts=[[465,330],[1450,330],[1450,670],[465,670]];
    path(g,'M790 245 C1090 245 1120 245 1150 245 M1590 410 C1750 430 1750 575 1590 590 M1150 680 H790 M280 590 C130 555 130 430 280 410',C.muted,2,'none','8 9');
    const plot=G(g,280,170),pt=dataPlot(plot,0,0,400,210);
    const fit=path(plot,'',C.blue,2.5);
    text(g,280,137,'1 · Predict',31,C.blue);
    text(g,1160,137,'2 · Measure the error',31,C.gold);
    const bars=xs.map((_,i)=>rect(g,1190+i*117,350,75,0,'var(--slab)',C.gold));
    const nums=xs.map((_,i)=>text(g,1227+i*117,397,'',27,C.gold,'middle'));
    const L=text(g,1210,445,'',32,C.gold);
    text(g,1160,560,'3 · Read the slope',31,C.violet);
    const smallBowl=[];for(let i=0;i<=55;i++){const x=i/55*2.3;smallBowl.push([1185+x*140,720-loss(x)*8]);}
    path(g,smallBowl.map((p,i)=>(i?'L':'M')+p).join(' '),C.gold,2);
    const dot=circle(g,0,0,10,C.blue),sl=text(g,1585,667,'',29,C.violet,'middle');
    text(g,280,560,'4 · Update the weight',31,C.blue);
    const update=text(g,280,633,'',39,C.blue),rate=text(g,280,685,'η = 0.05',29,C.muted);
    const cycle=text(g,954,540,'',46,C.ink,'middle');
    text(g,950,588,'(1, 2)  (2, 4)  (3, 5)',27,C.muted,'middle');
    const token=circle(g,0,0,13,C.blue,C.bg);
    return progress=>{
      const p=S.clamp(progress,0,8),k=Math.min(1,Math.floor(p/4)),phase=p-k*4,w=weights[k];
      fit.setAttribute('d',`M${pt(0,0)} L${pt(3.3,3.3*w)}`);
      xs.forEach((x,i)=>{const err=(w*x-ys[i])**2;S.attrs(bars[i],{y:350-err*5,height:err*5});nums[i].textContent=fmt(err);});
      L.textContent=`mean = ${fmt(loss(w))}`;sl.textContent=fmt(slope(w));S.attrs(dot,{cx:1185+w*140,cy:720-loss(w)*8});
      update.textContent=`${fmt(w)} → ${fmt(weights[k+1])}`;rate.textContent=`−0.05 × (${fmt(slope(w))})`;
      cycle.textContent=`Step ${k+1}`;
      const i=Math.floor(phase)%4,f=phase-Math.floor(phase),a=pts[i],b=pts[(i+1)%4];
      S.attrs(token,{cx:S.lerp(a[0],b[0],f),cy:S.lerp(a[1],b[1],f)});
    };
  };
  function modelCall(p,x,y,label,ordinal,cost=true) {
    const q=G(p,x,y);chip(q,0,0,118,70,'',C.blue);
    text(q,59,44,ordinal,30,C.blue,'middle');
    text(q,59,108,label,28,C.ink,'middle');
    if(cost){N(q,'ellipse',{cx:128,cy:9,rx:22,ry:10,fill:'var(--surface-2)',stroke:C.red,'stroke-width':2});path(q,'M106 9 V20 C106 34 150 34 150 20 V9',C.red,1.8,'var(--surface-2)');text(q,128,25,'$',24,C.red,'middle');}
    return q;
  }
  E.comparePanel = function (g,initial,side) {
    // Both panels call this exact same constructor. Only the review count changes.
    file(g,40,64,215,139,'Source document',['pages 1–7'],C.muted);
    file(g,460,64,215,139,'Summary',['3,400 tokens'],C.gold);
    arrow(g,[270,130],[440,130],C.muted);
    modelCall(g,285,78,'summary','1');
    const loop=G(g);
    path(loop,'M567 203 V235 H127 V257',C.red,1.8,'none','6 8');
    const xy=[[68,270],[317,270],[567,270],[567,465],[317,465]];
    const names=['judge','rewrite','judge','rewrite','judge'];
    xy.forEach((p,i)=>modelCall(loop,...p,names[i],String(i+2)));
    path(loop,'M210 303 H295 M455 303 H550 M625 382 V451 M550 503 H459',C.red,1.8,'none','6 8');
    // The third judge ends this maximum path; it does not restart a fourth review.
    path(loop,'M302 503 H225 Q165 503 165 442 V393',C.red,1.8,'none','6 8');
    path(loop,'M152 392 l10 10 22 -26',C.green,2.4);
    const checks=G(g);
    path(checks,'M567 203 V235 H195 V267',C.line,1.5);
    const labels=['Has a title','Non-empty','Not truncated'];
    labels.forEach((label,i)=>{const y=292+i*87;path(checks,`M185 ${y-6} l9 10 20 -23`,C.green,2.4);text(checks,235,y,label,29);line(checks,180,y+28,660,y+28,C.line);});
    text(checks,180,593,'Code checks · no model call',27,C.muted);
    const bill=text(g,40,655,'',43,C.red);
    return values=>{const reviewed=values.reviews>0.5;loop.style.opacity=reviewed?1:0;checks.style.opacity=reviewed?0:1;
      bill.textContent=reviewed?'6 billed model calls':'1 billed model call';
      // Six is the maximum illustrated path, not every successful old pass.
      if(side===0)bill.style.fill=C.red;else bill.style.fill=reviewed?C.red:C.blue;
    };
  };
  E.artifact = function (g) {
    text(g,100,82,'One tool call keeps its provider identity',40);
    text(g,100,137,'Illustrative payload, in the shape of the OpenAI Responses API',28,C.muted);
    const source=file(g,110,195,755,418,'OpenAI function_call',[
      '{ "type": "function_call",',
      '  "id": "fc_1",',
      '  "call_id": "call_1",',
      '  "name": "exec_command",',
      '  "arguments": "{\\"cmd\\":\\"echo hi\\"}"',
      '}'
    ]);
    text(g,1070,226,'tool_calls · row projection',32);
    const rows=[['call_id','call_1'],['tool_name','exec_command'],['input','{"cmd":"echo hi"}']];
    const markers=[];
    rows.forEach(([a,b],i)=>{const y=307+i*104;line(g,1060,y-48,1810,y-48,C.line);text(g,1080,y-12,a,26,C.muted,'start',true);text(g,1080,y+28,b,31,C.ink,'start',true);markers.push(line(g,1058,y-35,1058,y+33,C.blue,3));});
    line(g,1060,570,1810,570,C.line);
    path(g,'M879 369 H1035',C.blue,2,'none','7 8');
    const focus=line(source,9,150,9,186,C.blue,3);
    text(g,110,702,'call_id → call_id',35,C.blue);
    text(g,110,758,'Same call_1 · the provider id fc_1 stays separate',30,C.muted);
    text(g,110,810,'Illustrative payload and row. No live database insert was observed.',25,C.muted);
    return p=>{const i=Math.round(S.clamp(p,0,2));S.attrs(focus,{y1:150+i*39,y2:186+i*39});markers.forEach((v,j)=>v.style.opacity=i===j?1:0);};
  };
  // Cross-level drawings use a common 1600 × 600 local viewport. The next drawing
  // is embedded inside the actual machine, pod, VM, process or directory.
  E.levels = [
    {label:'Cluster', within:[835,235,.44], draw(g){
      path(g,'M8 10 Q800 0 1590 12 L1593 589 L6 590Z',C.muted,1.5,'none','10 9');
      text(g,48,70,'demo cluster (illustrative)',40);text(g,48,121,'namespace: shop',29,C.muted,'start',true);
      for(let i=0;i<2;i++){
        const x=70+i*320;sketch(g,x,227,270,290,C.muted,'var(--surface-2)');
        chip(g,x+35,258,85,70,'',C.muted);for(let j=0;j<8;j++)rect(g,x+25+j*27,380,20,50,C.bg,C.line);
        text(g,x+28,479,i?'data pool':'system pool',28,C.muted);
      }
      text(g,850,196,'app pool · 4 vCPU, 16 GiB nodes',31,C.blue);
      text(g,850,550,'2 nodes, illustrative · not a live inventory',27,C.muted);
    }},
    {label:'Node', within:[900,330,.40], draw(g){
      sketch(g,8,8,1580,580,C.muted,'var(--surface-2)');line(g,25,90,1570,90,C.muted);
      text(g,50,66,'One machine · 4 vCPU · 16 GiB',40);
      for(let i=0;i<4;i++)chip(g,65+i*118,120,80,60,'',C.muted);
      memory(g,65,220,1450,82,[{value:2,color:C.muted},{value:1,color:C.violet},{value:4,color:C.blue},{value:4,color:C.blue},{value:5,color:'var(--surface)'}],16);
      text(g,65,348,'2 GiB reserved for the machine',28,C.muted);text(g,65,393,'1 GiB system pods',28,C.violet);
      text(g,65,447,'2 × 4 GiB app pods',31,C.blue);
      text(g,65,505,'5 GiB free',28,C.ink);
      text(g,65,550,'Illustrative memory split',26,C.muted);
    }},
    {label:'Pod', within:[710,210,.49], draw(g){
      path(g,'M180 12 H1420 Q1585 12 1585 300 Q1585 590 1420 590 H180 Q15 590 15 300 Q15 12 180 12Z',C.blue,2,'var(--surface-2)');
      text(g,90,87,'shop-api · one pod',40,C.blue);
      text(g,90,148,'request = limit · 4 GiB',33);
      memory(g,90,210,490,100,[{value:4,color:C.blue}],4);
      text(g,90,369,'250m CPU request',29,C.muted);
      text(g,90,419,'1 CPU limit',29,C.muted);
      text(g,90,480,'port 8080',32,C.blue,'start',true);
      text(g,750,537,'One container runs in this pod',30,C.muted);
    }},
    {label:'Container', within:[420,100,.70], draw(g){
      // The container's walls: its limits and the kernel it shares, not a blank frame.
      sketch(g,6,8,1580,580,C.muted,C.bg);
      text(g,40,67,'Container · shares the machine’s kernel',39);
      chip(g,60,155,240,130,'',C.muted);
      text(g,60,330,'CPU limit',29,C.muted);
      for(let i=0;i<8;i++)rect(g,60+i*31,370,25,48,'var(--surface-2)',C.muted,2);
      text(g,60,459,'memory limit',29,C.muted);
      rect(g,27,520,1530,48,'var(--surface-2)',C.muted);
      text(g,52,554,'the machine’s kernel',27,C.muted);
      for(let i=0;i<6;i++)line(g,1300+i*35,531,1300+i*35,557,C.muted,2);
    }},
    {label:'Process', within:[1010,245,.33], draw(g){
      text(g,40,67,'The server is a tree of processes',39);
      const names=['init','gunicorn','gunicorn worker','python handler'];
      names.forEach((name,i)=>{
        const x=70+i*58,y=151+i*103;
        if(i)path(g,`M${x-58} ${y-80} V${y-5} H${x-16}`,C.line,2);
        circle(g,x,y-9,12,i===3?C.blue:C.bg,i===3?C.blue:C.muted);
        text(g,x+30,y,name,31,i===3?C.blue:C.ink,'start',true);
      });
      arrow(g,[635,449],[989,391],C.blue,'6 8');text(g,745,414,'writes',29,C.blue);
      text(g,1010,202,'/data',31,C.muted,'start',true);
      text(g,40,574,'HTTP · 0.0.0.0:8080',27,C.muted,'start',true);
    }},
    {label:'File', draw(g){
      text(g,45,69,'The handler writes on the pod’s disk',38);
      path(g,'M75 137 H310 L334 164 H570 V226 H75Z',C.muted,2,'var(--surface-2)');text(g,102,198,'/data',34,C.ink,'start',true);
      path(g,'M145 227 V352 H317',C.line,2);
      file(g,340,280,460,224,'report.json',['regular file','one order report'],C.blue);
      text(g,950,174,'emptyDir · disk',32,C.muted);
      // Disk platter and file tree make the storage layer visible.
      N(g,'ellipse',{cx:1190,cy:240,rx:148,ry:36,fill:C.bg,stroke:C.muted,'stroke-width':2});
      path(g,'M1042 240 V370 C1042 418 1338 418 1338 370 V240',C.muted,2,'var(--surface-2)');
      for(let y=275;y<=345;y+=35)path(g,`M1042 ${y} C1042 ${y+48} 1338 ${y+48} 1338 ${y}`,C.muted,1.2);
      text(g,1190,438,'10 GiB cap',30,C.muted,'middle');
      arrow(g,[804,393],[1008,339],C.blue);
      text(g,950,493,'Lost when the pod is deleted',29,C.muted);
      text(g,45,572,'report.json lives on this pod’s disk, not in the process',27,C.muted,'start',true);
    }}
  ];
})(window.ReplayScenes);
