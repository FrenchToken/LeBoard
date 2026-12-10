import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright-core';
import { startArtifactContent } from '../../server/artifact-content';
import { decisionFixture } from './inbox-card-fixture';
import { deckPageHtml, deckParts } from './question-deck-fixture';
import type { InputRequest, QuestionDocument } from '../../shared/attention';

/** Guarded bench only. No native model, service install, real user home, or real Board. */
const home=process.env.CHAT_BENCH_HOME;
if(!home || process.env.HOME!==home || process.env.MASTER_BOARD_NO_JOBS!=='1')throw Error('Run through scripts/chat-bench/run.ts.');
const arg=(name:string)=>{const at=process.argv.indexOf(name);return at<0?null:process.argv[at+1];};
const shots=arg('--shots')??join(home,'inbox-captures'); mkdirSync(shots,{recursive:true});
const before=process.argv.includes('--before');
const {Bench}=await import('../chat-bench/server');
const bench=new Bench(); await bench.start(process.env.CHAT_BENCH_DIST!);
const worker=bench.chat('inbox-review','Review worker',4);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
const content=await startArtifactContent(bench.service.artifacts,bench.service.pages);
const sent:string[]=[];
Object.assign((bench.service.questionAnswers as any).deps,{managed:()=>false,send:async(_target:string,text:string)=>{sent.push(text);return{state:'queued',transport:'native-chat',receiptId:randomUUID(),code:null};}});
const caller={sessionId:worker.id,parent:worker.nativeId,toolUseId:'synthetic-inbox-card',attribution:'confirmed-transcript' as const};
const ask=(document:QuestionDocument)=>bench.service.attention.ask(caller,{requestId:randomUUID(),document});
const published=bench.service.pages.publish({id:'inbox-review-example',title:'Launch review examples',project:'master-board',purpose:'decide',origin:'work',html:deckPageHtml()} as never,{provider:'claude',sessionId:worker.nativeId,path:null});
const legacy:QuestionDocument={schema:'board.question/1',format:'choose',purpose:'decision',title:'Launch review location',ask:'Where should the launch review appear?',comesFrom:'The launch review needs a home.',standsNow:'Choose its place in the workspace.',accepts:{text:true},options:[{id:'home',label:'Home',consequence:'Show it on the home screen.'},{id:'work',label:'Work',consequence:'Show it beside the work.'}],preview:{today:{html:'<p>Review: unassigned</p>'},options:{home:{html:'<p>Review: Home</p>'},work:{html:'<p>Review: Work</p>'}}}};
const deck:QuestionDocument={schema:'board.question/1',format:'choose',purpose:'decision',title:'Three review settings',ask:'Choose the review settings.',comesFrom:'Set up the review screen.',standsNow:'Each option changes the picture below.',accepts:{text:true},parts:deckParts.slice(0,3),context:[{type:'text',md:`[Review examples](${bench.base}/artifacts/${published.id})`}]};
const course:QuestionDocument={schema:'board.question/1',format:'predict',purpose:'practice',activityContext:'study',title:'Queue practice',ask:'Which item leaves this practice queue first?',comesFrom:'Practise reading a queue.',standsNow:'Two items entered in order.',context:[{type:'text',md:'Item A entered before item B.'}],accepts:{text:true}};
const workLearning:QuestionDocument={...course,activityContext:'work',title:'Review queue learning',ask:'Which review leaves the work queue first?',ticket:{mode:'understand',subject:'Review queue',ticket:'sample/board#10',goal:'Keep review order.',answerUse:'Check the explanation.',stakes:'participation'}};
const initial=[ask(legacy),ask(deck),ask(course),ask(workLearning)];
// #463 (20/11): the agent's view is hidden at load on every card, low or high learning; « Show the recommendation » opens it.
const decision=before?initial[0]:ask({...decisionFixture,learning:'high'});
const briefCard=before?initial[0]:ask({...decisionFixture,title:'Launch review storage, brief',learning:'low'});
const shot=(page:Page,name:string)=>page.screenshot({path:join(shots,`${before?'before':'after'}-${name}.png`),fullPage:true});
async function until(check:()=>boolean,why:string,ms=10000){for(const end=Date.now()+ms;!check();){if(Date.now()>end)throw Error(why);await new Promise(r=>setTimeout(r,40));}}
async function open(page:Page,r:InputRequest,query=''){await page.goto(`${bench.base}/inbox/${encodeURIComponent(r.id)}${query}`);await page.locator(before?'.qform':'.inbox-question').waitFor();}
async function layout(page:Page){
  const result=await page.evaluate(()=>{
    const root=document.querySelector<HTMLElement>('.inbox-document')!,question=root.querySelector<HTMLElement>('.inbox-question')!;
    const visible=(el:Element)=>!!(el as HTMLElement).offsetHeight && getComputedStyle(el).visibility!=='hidden';
    const text=[...root.querySelectorAll<HTMLElement>('p,span,h1,h2,h3,button,label,summary')].filter(visible);
    const font=parseFloat(getComputedStyle(question).fontSize);
    const ancestors:HTMLElement[]=[];let node=root.parentElement;while(node){ancestors.push(node);node=node.parentElement;}
    return {font,largest:Math.max(...text.map(el=>parseFloat(getComputedStyle(el).fontSize))),overflow:document.documentElement.scrollWidth>innerWidth+1,
      innerScroll:ancestors.filter(el=>/(auto|scroll|hidden)/.test(getComputedStyle(el).overflowY)&&el.scrollHeight>el.clientHeight+2).map(el=>el.className),
      uppercase:text.filter(el=>getComputedStyle(el).textTransform==='uppercase').map(el=>el.textContent),
      chips:[...document.querySelectorAll<HTMLElement>('.inbox-state')].filter(visible).length};
  });
  assert.equal(result.overflow,false,JSON.stringify(result));assert.deepEqual(result.innerScroll,[]);assert.deepEqual(result.uppercase,[]);
  assert.equal(result.font,20);assert.ok(result.font>=result.largest);assert.equal(result.chips,1);
  assert.equal(await page.getByRole('button',{name:'Contents',exact:true}).count(),0);
  // On a phone the top bar keeps its own height: the card starts on the first screen (#221).
  if(page.viewportSize()!.width<861)assert.ok(await page.evaluate('document.querySelector("main.main").getBoundingClientRect().top+scrollY')<=120,'main starts within 120 px of the top');
  await page.evaluate(()=>window.scrollTo(0,Math.min(400,document.documentElement.scrollHeight-innerHeight)));
  assert.ok(await page.evaluate(()=>document.scrollingElement!.scrollHeight<=innerHeight+1 || document.scrollingElement!.scrollTop>0),'the document scrolls overflowing cards');
  await page.evaluate(()=>window.scrollTo(0,0));
}
// tsx (esbuild keepNames) wraps named functions in page.evaluate with a `__name` helper. The page has no such helper, so define it.
const NAME_SHIM='globalThis.__name = value => value;';
let browser:Browser|undefined;
try{
  browser=await chromium.launch({executablePath:process.env.CHAT_BENCH_CHROMIUM,args:['--use-mock-keychain','--password-store=basic','--no-first-run','--no-default-browser-check']});
  for(const width of [1440,390])for(const theme of ['light','dark'] as const){
    bench.resetDisplay({'master-board:inbox-view':'card'});
    for (const part of deck.parts!) bench.service.attention.saveDraft(initial[1].id,{revision:initial[1].revision,contentHash:initial[1].contentHash,part:{id:part.id}});
    const context=await browser.newContext({viewport:{width,height:900},colorScheme:theme});
    await context.addInitScript(NAME_SHIM);
    await context.addInitScript(({theme})=>{try{localStorage.setItem('master-board.locale','en');localStorage.setItem('master-board.theme',theme);}catch{}},{theme});
    const page=await context.newPage(),errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));
    await open(page,initial[0]);
    if(!before){
      await layout(page);
      await page.locator('.qopts__item').filter({hasText:'Home'}).click();
      await page.frameLocator('.cscene__picture.is-current').getByText('Review: Home',{exact:true}).waitFor();
      assert.equal(await page.locator('.cdeck__today').count(),0);
      await page.reload();await page.locator('.qopts__item.is-checked').waitFor();
      assert.match(await page.locator('.qopts__item.is-checked').innerText(),/Home/);
    }
    await shot(page,`choice-${theme}-${width}`);
    await open(page,initial[1]);
    if(!before){
      assert.match(await page.locator('.inbox-stepper__count').innerText(),/^1\/3$/);
      for(let i=0;i<3;i++){
        const part=deck.parts![i];await page.locator('.inbox-stepper').getByRole('button',{name:new RegExp(`^${i+1}\\.`)}).click();
        const option=part.options!.at(-1)!;await page.locator(`.qpart[data-part="${part.id}"] .qopts__item`).filter({hasText:option.label}).click();
        const frame=page.frames().find(f=>f.url().includes(`/pages/${published.id}/`));assert.ok(frame);
        await frame.waitForFunction(choice=>document.documentElement.dataset.mbLast===choice,`${part.id}=${option.id}`);
        assert.equal(await page.locator('.inbox-stepper [data-state=draft]').count(),i+1);
      }
      await layout(page);await page.reload();await page.locator('.inbox-stepper [data-state=draft]').first().waitFor();
      assert.equal(await page.locator('.inbox-stepper [data-state=draft]').count(),3);
      // The linked page sits in its own pane (wide screens) or opens as a sheet (phone); either way one link opens it in full (#221).
      await page.locator('.inbox-page-pane a.inbox-link-chip',{hasText:'Open full page'}).waitFor({state:'attached'});
      assert.equal(await page.locator('.inbox-page-pane a.inbox-link-chip',{hasText:'Open full page'}).count(),1);
    }
    await shot(page,`deck-${theme}-${width}`);
    if(!before){
      await open(page,decision);assert.equal(await page.locator('.decision-agent').getByText(decisionFixture.decision!.agentView.reason,{exact:false}).count(),0);
      await page.getByRole('button',{name:'Everything',exact:true}).click();assert.equal(await page.locator('.decision-track').count(),2);
      assert.equal(await page.locator('.decision-agent').getByText(decisionFixture.decision!.agentView.reason,{exact:false}).count(),0);
      await page.getByRole('button',{name:'Quiet',exact:true}).click();
      await page.locator('.decision-options button').nth(1).click();
      // Lot 3 (shared/inbox-queues.ts): a high-learning decision keeps the agent's view sealed until he answers: no Reveal.
      assert.equal(await page.getByRole('button',{name:'Show the recommendation',exact:true}).count(),0,'a learning decision stays sealed');
      await shot(page,`decision-${theme}-${width}`);
      await open(page,briefCard);
      assert.equal(await page.locator('.decision-card').getByText(decisionFixture.decision!.agentView.reason,{exact:false}).count(),0,'a low-learning card hides the view at load (20/11)');
      assert.equal(await page.getByRole('button',{name:'Show the recommendation',exact:true}).count(),1);
      assert.equal(await page.evaluate(()=>scrollY),0);
      await shot(page,`decision-brief-${theme}-${width}`);
      // Lot 3: the Tutor's practice opens in place (it sits in « Decide & Learn »); Practice (?group=practice) still lists it alone.
      await open(page,initial[2]);assert.match(page.url(),/inbox/);
      await shot(page,`practice-${theme}-${width}`);
      await open(page,initial[2],'?group=practice');
      await page.locator('.inbox-card-nav__back').click();await page.locator('.qrow').first().waitFor();
      assert.equal(await page.locator('.qrow').count(),1,'Practice contains only the course card');
      assert.equal(await page.locator(`.qrow[data-request="${initial[2].id}"]`).count(),1);
      await page.goto(`${bench.base}/inbox`);
      // Lot 3: two queues. The decisions sit in « Blocking »; the work learning card and the Tutor's practice in « Decide & Learn ».
      await page.locator('.qrow').first().waitFor();
      assert.deepEqual(await page.locator('.inbox__group').evaluateAll(nodes=>nodes.map(node=>node.getAttribute('data-queue'))),['blocking','async']);
      assert.equal(await page.locator(`.inbox__group[data-queue=blocking] .qrow[data-request="${initial[0].id}"]`).count(),1);
      assert.equal(await page.locator(`.inbox__group[data-queue=async] .qrow[data-request="${initial[3].id}"]`).count(),1);
      assert.equal(await page.locator(`.inbox__group[data-queue=async] .qrow[data-request="${initial[2].id}"]`).count(),1,'the Tutor\'s practice sits in Decide & Learn');
      if(width===1440)assert.equal(await page.locator('.inbox-workspace__body.is-docked').count(),1);
      const group=page.locator('.inbox__group[data-queue=blocking] .inbox__group-head button');await group.click();await page.reload();
      assert.equal(await group.getAttribute('aria-expanded'),'false');await group.click();
      await page.getByRole('button',{name:'Decide & Learn',exact:true}).first().click();
      await page.locator('.inbox__group[data-queue=blocking]').waitFor({state:'detached'});
      assert.equal(await page.locator('.inbox__group[data-queue=blocking]').count(),0);
      assert.equal(await page.locator(`.qrow[data-request="${initial[3].id}"]`).count(),1);
      await page.getByRole('button',{name:'All',exact:true}).click();await page.locator('.inbox-focus [aria-pressed=true]',{hasText:'All'}).waitFor();await page.locator('.qrow').first().waitFor();await page.evaluate('window.scrollTo(0,0)');
      await shot(page,`list-${theme}-${width}`);
    }
    assert.deepEqual(errors,[]);await context.close();
  }
  if(!before){
    bench.resetDisplay({'master-board:inbox-view':'card'});
    const context=await browser.newContext({viewport:{width:1440,height:900}});await context.addInitScript(NAME_SHIM);await context.addInitScript(()=>localStorage.setItem('master-board.locale','en'));
    const page=await context.newPage();const q=ask(legacy);await open(page,q);
    await page.locator('.qopts__item').filter({hasText:'Home'}).click();
    await page.locator('.qform__text').fill('Keep the review nearby.');
    await page.locator('.qform__send').click();await page.getByRole('button',{name:'Undo',exact:true}).click();
    assert.equal(bench.service.attention.get(q.id).answer,null);await page.locator('.qform__text').waitFor();
    assert.equal(await page.locator('.qform__text').inputValue(),'Keep the review nearby.');
    await page.locator('.qform__send').click();await until(()=>!!bench.service.attention.get(q.id).answer,'answer did not save');
    await page.waitForFunction(id=>!decodeURIComponent(location.pathname).endsWith(id),q.id);
    await open(page,q,'?tab=answered');assert.equal(await page.locator('.inbox-receipt').getAttribute('open'),null);
    await page.locator('.inbox-receipt summary').click();assert.match(await page.locator('.qreceipt').innerText(),/Keep the review nearby/);
    await shot(page,'answered');
    await open(page,initial[1]);await page.getByRole('button',{name:'Comment on the page',exact:true}).click();
    await page.locator('.note-composer textarea').fill('This comment remains a draft.');
    await page.locator('.qform__send').click();await page.getByRole('button',{name:'Undo',exact:true}).click();
    await page.locator('.note-composer textarea').waitFor();assert.equal(await page.locator('.note-composer textarea').inputValue(),'This comment remains a draft.');
    await shot(page,'comment-draft-after-undo');
    const batchA=ask(legacy),batchB=ask({...legacy,title:'Second launch review'});
    await open(page,batchA);await page.locator('.qopts__item').filter({hasText:'Home'}).click();
    await open(page,batchB);await page.locator('.qopts__item').filter({hasText:'Work'}).click();
    await page.getByRole('button',{name:'Send all',exact:true}).click();await page.getByRole('button',{name:'Undo',exact:true}).click();
    assert.equal(bench.service.attention.get(batchA.id).answer,null);assert.equal(bench.service.attention.get(batchB.id).answer,null);
    await page.getByRole('button',{name:'Send all',exact:true}).click();await until(()=>!!bench.service.attention.get(batchA.id).answer&&!!bench.service.attention.get(batchB.id).answer,'batch answers did not save');
    const dismissed=ask(legacy);await open(page,dismissed);await page.locator('.qform__close').click();await page.getByRole('button',{name:'Close the question',exact:true}).click();
    await until(()=>bench.service.attention.get(dismissed.id).closed?.by==='user','dismiss did not close the card');
    const eight=ask({...deck,parts:deckParts,title:'Eight review settings'});await open(page,eight);
    for(let i=0;i<deckParts.length;i++){
      const part=deckParts[i];await page.locator('.inbox-stepper').getByRole('button',{name:new RegExp(`^${i+1}\\.`)}).click();
      await page.locator(`.qpart[data-part="${part.id}"] .qopts__item`).filter({hasText:part.options![0].label}).click();
      const frame=page.frames().find(f=>f.url().includes(`/pages/${published.id}/`))!;
      await frame.waitForFunction(choice=>document.documentElement.dataset.mbLast===choice,`${part.id}=${part.options![0].id}`);
    }
    assert.equal(await page.locator('.inbox-stepper [data-state=draft]').count(),8);await page.reload();await page.locator('.inbox-stepper [data-state=draft]').first().waitFor();
    assert.equal(await page.locator('.inbox-stepper [data-state=draft]').count(),8);
    await page.keyboard.press('ArrowLeft');assert.match(await page.locator('.inbox-stepper__count').innerText(),/^7\/8$/);
    await page.locator('.qform__send').click();await until(()=>bench.service.attention.get(eight.id).answer?.parts?.length===8,'eight answers did not save');
    const talk=ask(legacy);await open(page,talk);await page.getByRole('button',{name:'Continue with the agent',exact:true}).click();
    const next=bench.nextTurn();await page.getByLabel('Message the asking agent').fill('Show the review order.');await page.getByRole('button',{name:'Send message',exact:true}).click();
    const turn=await next;assert.equal(turn.input.nativeId,worker.nativeId);assert.match(turn.input.text,/Show the review order/);turn.token('The review stays in arrival order.');
    await page.locator('.inbox-thread').getByText('The review stays in arrival order.',{exact:true}).waitFor();assert.match(page.url(),/\/inbox\//);turn.finish();
    await page.locator('.inbox-thread').getByText('The review stays in arrival order.',{exact:true}).waitFor();
    await page.getByRole('button',{name:'Ask the agent',exact:true}).click();await page.getByLabel('What should the agent make clearer?').fill('Draw the retry path.');
    const clarificationTurn=bench.nextTurn();await page.getByRole('button',{name:'Ask for a clearer card',exact:true}).click();
    const clarifier=await clarificationTurn;await until(()=>bench.service.attention.get(talk.id).clarifications?.at(-1)?.state==='clarifying','clarification not accepted');
    await page.waitForFunction(id=>!decodeURIComponent(location.pathname).endsWith(id),talk.id);
    const revised=bench.service.attention.revise(talk.id,caller,1,{...legacy,content:[{type:'text',text:'The retry uses the same draft key.'}]});clarifier.finish();
    await page.getByRole('button',{name:/clarified · Open/}).waitFor({timeout:15000});
    assert.ok(!decodeURIComponent(new URL(page.url()).pathname).endsWith(talk.id),'arrival does not steal focus');
    await page.getByRole('button',{name:/clarified · Open/}).click();await page.getByText('Added after your question',{exact:true}).waitFor();
    assert.equal(revised.id,talk.id);await shot(page,'clarified');
    // The existing agent-owned chat-answer link closes the same card.
    bench.service.attention.linkChatAnswer(talk.id,caller,{revision:revised.revision,message:{at:new Date().toISOString(),id:'synthetic-chat-answer',text:'Use Home.'}});
    await page.waitForFunction(id=>!decodeURIComponent(location.pathname).endsWith(id),talk.id,{timeout:15000});
    // Observers can read and compare. They cannot write drafts, send or ask for clarification.
    const observed=ask(legacy);await open(page,observed,'?observer=1');assert.equal(await page.locator('.qform__send').isDisabled(),true);
    assert.equal(await page.getByRole('button',{name:'Ask the agent',exact:true}).isDisabled(),true);
    await context.close();
    console.error('pass: Inbox layout, Practice, groups, previews, drafts, Undo, answer receipts, inline native reply, clarification and observer controls.');
  }
}finally{await browser?.close();await content.close();await bench.stop();}
