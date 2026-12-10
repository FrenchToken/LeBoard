import { chromium } from 'playwright-core';
import { latencyFixture } from '../api-latency-fixture';

// Explicitly run in a browser-capable environment. This script creates its own synthetic Board and temporary browser profile.
// node --import tsx scripts/e2e/api-latency.ts
// Set CHAT_BENCH_CHROMIUM to an installed Chromium executable. No browser or package is installed here.
if(!process.env.CHAT_BENCH_CHROMIUM)throw Error('Set CHAT_BENCH_CHROMIUM to an installed Chromium executable.');
const fixture=await latencyFixture(true);
let browser:Awaited<ReturnType<typeof chromium.launch>>|undefined;
try{
  browser=await chromium.launch({executablePath:process.env.CHAT_BENCH_CHROMIUM,headless:true});
  const page=await browser.newPage();
  const requested=new Set<string>();
  page.on('request',request=>{const url=new URL(request.url());if(url.pathname.startsWith('/api/'))requested.add(url.pathname+url.search);});
  const apiReads:{path:string;ms:number;bytes:number}[]=[];
  page.on('response',response=>{
    const url=new URL(response.url());if(!url.pathname.startsWith('/api/')||url.pathname==='/api/live')return;
    const request=response.request();
    void response.finished().then(async()=>{const timing=request.timing();apiReads.push({path:url.pathname+url.search,ms:timing.responseEnd,bytes:(await response.body()).length});}).catch(()=>{});
  });
  // Observer mode suppresses every client write and job trigger.
  const start=performance.now();
  await page.goto(fixture.bench.base+'/?observer=1',{waitUntil:'domcontentloaded'});
  await page.getByText('Read the synthetic saved row',{exact:true}).first().waitFor({state:'visible'});
  const todayContentMs=performance.now()-start;
  await page.waitForTimeout(1500);
  const unrelated=[...requested].filter(path=>{
    const url=new URL(path,'http://synthetic.invalid');
    return url.pathname==='/api/work-brief'||url.pathname==='/api/personal-agents'&&url.searchParams.get('view')!=='shell';
  });
  if(unrelated.length)throw Error('Today fetched full recall or role bodies.');
  console.log(JSON.stringify({fixture:'Synthetic page; no real Board',todayContentMs,apiReads},null,2));
  if(todayContentMs>1000)throw Error('Today content exceeded one second.');
}finally{await browser?.close();await fixture.close();}
