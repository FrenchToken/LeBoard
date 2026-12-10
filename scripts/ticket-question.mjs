// Ticket participation cards (learning decision 2026-10-26). Typed fields become an ordinary
// board.question/1 document, so storage, ownership, tokens and revisions stay unchanged.
// Keep authored prose separate from ticket bookkeeping. Options and a recommendation only on a blocker.
// The server runs ticketDocument for creation and every revision (server/app.ts); the helper only
// publishes the schema. Limits mirror QuestionSchema in server/attention.ts.
const MODES={design:'Design',understand:'Understand',build:'Build'};
import { boardPaths } from './config-paths.mjs';
import { join } from 'node:path';
import { CARD_STANDARD, CHECKS_RULE, PARTS_RULE, EVIDENCE_RULE } from './screen-rule.mjs';
const RULES=join(boardPaths().learningRoot,'skills/teach-while-building/SKILL.md')+', section Ticket participation';
const str=(description,extra={})=>({type:'string',description,...extra});
const exampleStep={type:'object',properties:{at:{type:'string'},actor:{type:'string'},text:{type:'string'}},required:['text'],additionalProperties:false};
const optionMetricSchema = {
  type: 'object',
  properties: {
    label: str('Metric label, e.g. "p95 latency".'),
    value: str('Measured value with unit, e.g. "11 ms" or "Not measured".'),
    delta: str('Optional delta vs baseline, e.g. "-84%".'),
    tone: { type: 'string', enum: ['good', 'warn', 'bad', 'neutral'], description: 'Visual tone.' },
  },
  required: ['label', 'value'],
  additionalProperties: false,
};
const optionVisualFields = {
  previewHtml: str('Inline live HTML/SVG preview for this option (scale 1, uses Board CSS vars --bg/--surface/--text/--accent; morphs smoothly on option click).'),
  metrics: { type: 'array', maxItems: 6, items: optionMetricSchema, description: 'Key structured metrics for this option.' },
  pros: { type: 'array', maxItems: 5, items: { type: 'string' }, description: 'Concise advantages of this option.' },
  cons: { type: 'array', maxItems: 5, items: { type: 'string' }, description: 'Concise trade-offs or risks of this option.' },
};
export const ticketFields={
  content:{type:'array',maxItems:12,items:{type:'object'},description:'Free content blocks: text, code, prompt, samples, table, bars, diagram, html, references. See docs/agent-pages.md. Figures are inert. Every block but text shows in the right pane, beside the question. With parts, give each block part: "<part id>": it shows only while that part is on screen; a block with no part is refused (QUESTION_PICTURE_NO_PART). No picture: send none.'},
  visualHtml:str('Optional card-level live HTML/SVG preview rendered at scale 1 in the dark/light native right pane (uses Board CSS vars --bg, --surface, --text, --accent).'),
  visualCaption:str('Optional short title/caption for the visual stage.'),
  visualHeight:{type:'integer',minimum:80,maximum:900,description:'Optional explicit initial height (px) for visualHtml.'},
  decision:{type:'object',description:'Study the Board draws: 2 to 4 options in all, « Keep today » included, as columns side by side. Scenario, lenses with one cell per option, optional shared timing bars, and sealed agentView. Each cell has optionId, a count-only summary, and free blocks. Include mechanism, tradeoff and risk lenses. Bench bars use the same max and unit per metric, with command and date; null means not measured. See docs/agent-pages.md.'},
  importance:{type:'string',enum:['important','not-important'],description:'Proposed importance. Default: blocker → important; otherwise not-important. The Coach can override it.'},
  learning:{type:'string',enum:['high','low','none'],description:'Learning value, independent of importance. Default: participation → high; otherwise low. none: no learning at all (for example a La Régie decision); the card keeps no competence and is never consolidated.'},
  stakes:{type:'string',enum:['blocker','participation'],description:'First line of the card (Owner, 01/11). blocker: work cannot continue without his answer. participation: work continues; this is for him to design or learn. Never mixed. A participation card carries its context in the card. Add `page` only when the question truly needs drawn context.'},
  page:str('Optional. An Artifacts page, only when the question truly needs context: a real system trace or several steps. Publish it first with board_publish_artifact (reason question): http://127.0.0.1:<port>/artifacts/<id>#<step>. With a page, the card only points to it. A small question needs no page. Keep the context specific to this question.'),
  mode:{type:'string',enum:Object.keys(MODES),description:'design: an open decision, he proposes an approach. understand: he predicts or explains one step he does not know yet. build: he writes the reserved code or test. understand and build are practice: only the Tutor posts them (PRACTICE_TUTOR_ONLY).'},
  subject:str('What the work is about, for example "compaction" or "sandbox deletion". Required even with a ticket: a Design dialogue can start before any ticket exists.'),
  ticket:str('Optional ticket reference, for example "atlas_app#946". The Board copies the card and his answer to that ticket\'s thread (#374); you write nothing twice.'),
  private:{type:'boolean',description:'Private card: the ticket thread and its GitHub copy show « question privée » and the card link, never the question or the answer.'},
  step:{type:'integer',minimum:1,description:'Optional position of this request in the ticket.'},
  of:{type:'integer',minimum:1,description:'Optional number of requests planned. Omit when the dialogue does not know it.'},
  title:str('The title as Owner will read it. The board adds no prefix.'),
  goal:str('Ticket goal, stored as metadata. Include useful context in your own prose.'),
  answerUse:str('What you will do with his answer, stored as metadata.'),
  context:{type:'array',minItems:1,maxItems:8,description:'Optional authored context, shown before the question in this order. Write natural prose; define unfamiliar words inline.',
    items:{type:'object',properties:{type:{type:'string',const:'text'},md:str('Safe Markdown prose.',{minLength:1,maxLength:3000})},required:['type','md'],additionalProperties:false}},
  example:{type:'object',description:'Optional structured example, after your prose. Use only when steps, a comparison table, or input and output help. Never include the answer. Give exactly one of steps, table, or input and output, and an optional title.',
    properties:{title:{type:'string'},steps:{type:'array',items:exampleStep},
      table:{type:'object',properties:{columns:{type:'array',items:{type:'string'}},rows:{type:'array',items:{type:'array',items:{type:'string'}}}},required:['columns','rows'],additionalProperties:false},
      input:{type:'string'},output:{type:'string'}},additionalProperties:false},
  ask:str('One request, as one open question or one instruction. No list. For participation: no options, no hint of your preference.'),
  onlyYou:str('Optional. Why only he can decide, when he could wonder. For system choices, follow docs/design-direction.md section 5: decide alone only when behaviour and measured results stay the same.'),
  comesFrom:str('Optional. What he asked or what caused this, only when the question alone would not make sense to him.'),
  standsNow:str('Optional. One sentence on what exists now, only when he needs it to answer.'),
  estimatedMinutes:{type:'integer',minimum:1,maximum:120,description:'Optional answer duration in minutes. Today reads this field for the matrix duration label.'},
  options:{type:'array',minItems:2,maxItems:5,description:'A blocker with a choice: every option. Add previewHtml, metrics, pros, cons so Owner sees the exact visual impact.',items:{type:'object',properties:{id:{type:'string'},label:{type:'string'},consequence:{type:'string'},cost:{type:'string'},...optionVisualFields,recommended:{type:'object',properties:{reason:{type:'string'}},required:['reason'],additionalProperties:false}},required:['id','label'],additionalProperties:false}},
  parts:{type:'array',minItems:2,maxItems:8,description:'Related questions in one Inbox card with one Send. Give comesFrom (goal) and standsNow (work context). Every part allows free text. A step is an anchor on page.',items:{type:'object',properties:{id:str('Unique part id.'),title:str('Optional short heading.'),ask:str('One question.'),visualHtml:str('Part-level live HTML/SVG preview (scale 1, Board theme vars).'),visualCaption:str('Optional visual stage title.'),visualHeight:{type:'integer',minimum:80,maximum:900},options:{type:'array',minItems:2,maxItems:5,items:{type:'object',properties:{id:str('Option id.'),label:str('Button label.'),consequence:str('What changes.'),cost:str('Cost.'),...optionVisualFields,preview:{type:'object',properties:{choice:str('Live page choice: exactly partId=optionId for this option.',{maxLength:161})},required:['choice'],additionalProperties:false},recommended:{type:'object',properties:{reason:str('Hidden reason, shown on request.')},required:['reason'],additionalProperties:false}},required:['id','label'],additionalProperties:false}},step:str('Optional page anchor, without #.'),context:{type:'array',maxItems:8,items:{type:'object'},description:'This question\'s own context, shown beside this part only. Reference first: {type:"ref",kind:"page-step|document|file-range|table-row|project|ticket",ref,range?}; else draw: {type:"figure",html|draw|rows|steps,when?:"<part>=<option>"}, one state per option; text last. See the ask-owner skill, references/board.md.'}},required:['id','ask'],additionalProperties:false}},
  preview:{type:'object',description:'Optional, and only when he cannot decide without seeing it: one scene for today and one per option id. A yes or no needs none. A scene has rows (real state, the same names in every scene), steps (what happens next), or html (a small static picture of the real screen, no script). See the ask-owner skill.',properties:{today:{type:'object'},options:{type:'object'}},required:['today','options'],additionalProperties:false},
  practice:{type:'object',description:'A practice question (Understand or Build mode, learning): only the Tutor posts it (PRACTICE_TUTOR_ONLY). It lives in a course page at a step: give page as /bibliotheque/<id>#<heading> or /artifacts/<id>#<step>, where the first block after the step is a figure (PRACTICE_NEEDS_PAGE, QUESTION_PRACTICE_NO_CONTEXT). See the cours skill, practice questions.',
    properties:{course:{type:'object',properties:{id:str('Programme or course, as he reads it, for example "HealthBench".'),lesson:str('The lesson.'),step:str('The programme step id.')},required:['id','lesson','step'],additionalProperties:false},
      kind:{type:'string',enum:['new','reprise','variant'],description:'new: first contact; the step explains, then asks; no chips. reprise: seen but not passed, or not seen for more than 7 days; 1 to 3 recall chips. variant: a new case at least 24 h after his last Send, nothing else on the page; no chips.'},
      recalls:{type:'array',maxItems:3,items:{type:'object',properties:{ref:str('Where the fact is: a Board link.'),label:str('The fact, in a few words.'),lastSeenAt:str('Optional; the Board reads its own lastSeen.'),concept:str('Its concept.')},required:['ref','label'],additionalProperties:false}},
      sizeOfAnswer:str('The answer size, for example "a score and one sentence".'),minutes:{type:'integer',minimum:1,maximum:10},
      capabilityId:str('The capability trained; a variant keeps it.'),taskId:str('This task; a variant changes it.'),assesses:str('The concept assessed; in concepts.'),sealed:{type:'boolean',const:true,description:'The result and the reference stay closed until Send.'}},
    required:['course','kind','sizeOfAnswer','minutes','capabilityId','taskId','sealed'],additionalProperties:false},
  kind:{type:'string',enum:['fact'],description:'fact: a question about a fact (where something is, whether something happened, what he prefers, a permission). Plain short buttons, never the comparison table. Leave it out for a choice between actions. A fact card may link a page (a draft to judge); the page need not switch.'},
  decisionSubject:{type:'string',enum:['ui','system','other'],description:'Optional, for a blocker with options (a decision): what it is about. ui: it changes a screen. system: it changes how the system works. other: anything else. Stored as document.subject.'},
  liveExempt:str('Only for a blocker with choices that links a page: why the options have no visual effect on that page (for example "which provider"). Stored on the card.',{maxLength:300}),
  understand:{type:'string',enum:['predict','explain'],description:'For understand only: predict (default) or explain.'},
  terms:{type:'array',items:{type:'object',properties:{term:{type:'string'},meaning:{type:'string'}},required:['term','meaning'],additionalProperties:false}},
  code:{type:'object',properties:{lang:{type:'string'},source:{type:'string'},highlight:{type:'array',items:{type:'integer'}},path:{type:'string'},commit:{type:'string'}},required:['lang','source'],additionalProperties:false},
  file:str('Build metadata: the file that holds the reserved part. Include the useful location in your authored context.'),
  reservedSymbol:str('Build: the function or test that is reserved, marked TODO(owner).'),
  codeRevision:str('Build: the commit the reserved part is based on.'),
  contract:str('Build metadata: the expected behaviour his code or test must satisfy. Explain it in your authored context.'),
  concepts:{type:'array',minItems:1,maxItems:6,items:{type:'string'},description:'Library tree topics this card needs.'},
  competence:str('The competence id from competences.md, for example "core:agent-loop". Required when learning is high (the default for participation). Optional when learning is low; omit it when learning is none.'),
};
const REQUIRED=['stakes','mode','subject','title','goal','answerUse','ask'];
const description=`${CARD_STANDARD} ${CHECKS_RULE} Ask Owner a request during ticket work. Here the example fields sit at the top level, and subject is decisionSubject. ${PARTS_RULE} Apply ${RULES} first. `+
  EVIDENCE_RULE+' '+
  'Use content for free blocks and decision for a system comparison. The Board hides agentView and recommendations on every card until he asks for them (The standard of a card); the user chooses directly. Ask the agent requests a revision of this same card; Continue with the agent uses your existing conversation inside Inbox. '+
  'Set stakes first: blocker or participation, never mixed. A small question stays a card: put its context in `context` and `example`. Publish an Artifacts page only when the question truly needs context (a real system trace, several steps; question context guidance), then pass it as page; the card then only points to it. '+
  'A card that is not about a screen is read cold first. CARD_NOT_CLEAR_COLD: the reader had to guess; guessed lists what, reason says why. Fix those points in the card, then call again. Write clear, concrete questions. A small factual yes or no needs one line and options. Add comesFrom and standsNow for the goal and current step. The current participation schema forbids recommendations, options and expected answers; do not bypass that constraint. Keep system decisions on the card. For other questions, answerIn chat can request a conversational answer, recorded with board_link_answer. The board preserves your title and prose, stores ticket bookkeeping as metadata, marks it practice during work, and keeps the usual lifecycle: keep requestId stable, then use board_await_answer, board_revise_question with ticket, or board_cancel_question with the returned questionId and token.';
export const ticketTool={name:'board_ask_ticket',description,
  inputSchema:{type:'object',properties:{requestId:{type:'string',description:'Stable UUID. Reuse for retries of this exact request.'},answerIn:{type:'string',enum:['chat'],description:'Prefer an answer in your own conversation, recorded with board_link_answer. Card answers stay allowed. Preserved on revision.'},...ticketFields,waitSeconds:{type:'integer',minimum:0,maximum:45}},
    required:['requestId',...REQUIRED],additionalProperties:false}};

export class TicketCardError extends Error {}
const fail=reason=>{throw new TicketCardError(`TICKET_CARD: ${reason}`);};
const own=(object,key)=>Object.prototype.hasOwnProperty.call(object,key);
const text=(value,name,max)=>{
  if(typeof value!=='string'||!value.trim())fail(`\`${name}\` is required and must be text.`);
  if(value.trim().length>max)fail(`\`${name}\` has ${value.trim().length} characters; keep it under ${max}.`);
  return value.trim();
};
const optionalText=(value,name,max)=>value===undefined?undefined:text(value,name,max);
const object=(value,name)=>{if(!value||typeof value!=='object'||Array.isArray(value))fail(`\`${name}\` must be an object.`);return value;};
const keys=(value,allowed,name)=>{for(const key of Object.keys(value))if(!allowed.includes(key))fail(`\`${name}\` has an unknown field \`${key}\`. A ticket card has no options or recommendation.`);};
const integer=(value,name)=>{if(value!==undefined&&(!Number.isInteger(value)||value<1))fail(`\`${name}\` must be a whole number from 1.`);return value;};
const markdown=(md,name)=>{if(md.length>3000)fail(`${name} renders ${md.length} characters; keep it under 3000 (fewer rows or shorter cells).`);return md;};
const PAGE_URL=/^http:\/\/127\.0\.0\.1:\d{1,5}\/(?:artifacts|bibliotheque)\/[a-z0-9][a-z0-9-]{0,79}(#[A-Za-z][\w-]{0,80})?$/;
const LIST_LINE=/^\s*(\d+[.)]|[-*•])\s+/;
const cell=value=>String(value).replaceAll('|','\\|').replaceAll('\n',' ');

function exampleBlock(raw){
  const example=object(raw,'example');keys(example,['title','steps','table','input','output'],'example');
  const title=optionalText(example.title,'example.title',120)??'Example';
  const kinds=['steps','table','input'].filter(k=>example[k]!==undefined);
  if(kinds.length!==1||(example.output!==undefined&&example.input===undefined))fail('`example` needs exactly one of steps, table, or input and output.');
  if(example.steps){
    if(!Array.isArray(example.steps)||!example.steps.length||example.steps.length>12)fail('`example.steps` needs 1 to 12 steps.');
    return{type:'steps',title,steps:example.steps.map((raw,i)=>{
      const s=object(raw,`example.steps[${i}]`);keys(s,['at','actor','text'],`example.steps[${i}]`);
      const at=optionalText(s.at,`example.steps[${i}].at`,40),actor=optionalText(s.actor,`example.steps[${i}].actor`,80);
      const body=text(s.text,`example.steps[${i}].text`,750);
      return{id:`e${i+1}`,...(actor?{actor}:{}),text:at?`${at} · ${body}`:body};
    })};
  }
  if(example.table){
    const table=object(example.table,'example.table');keys(table,['columns','rows'],'example.table');
    const {columns,rows}=table;
    if(!Array.isArray(columns)||!columns.length||!Array.isArray(rows)||!rows.length||rows.length>12)fail('`example.table` needs columns and 1 to 12 rows.');
    if(rows.some(r=>!Array.isArray(r)||r.length!==columns.length))fail('Every `example.table` row needs one cell per column.');
    return{type:'text',md:markdown([`**${title}**`,'',`| ${columns.map(cell).join(' | ')} |`,`| ${columns.map(()=>'---').join(' | ')} |`,...rows.map(r=>`| ${r.map(cell).join(' | ')} |`)].join('\n'),'The `example.table`')};
  }
  return{type:'text',md:markdown(`**${title}**\n\nInput: ${text(example.input,'example.input',1400)}\n\nOutput: ${text(example.output,'example.output',1400)}`,'The `example`')};
}

/** Builds a board.question/1 document, or throws TICKET_CARD with the exact reason. */
export function ticketDocument(raw){
  const a=object(raw,'ticket');
  keys(a,Object.keys(ticketFields),'ticket');
  if(a.importance!==undefined&&!['important','not-important'].includes(a.importance))fail('`importance` must be important or not-important.');
  if(a.learning!==undefined&&!['high','low','none'].includes(a.learning))fail('`learning` must be high, low or none.');
  if(typeof a.mode!=='string'||!own(MODES,a.mode))fail('`mode` must be design, understand or build.');
  if(a.stakes!=='blocker'&&a.stakes!=='participation')fail('`stakes` must be blocker (work cannot continue without him) or participation (work continues; he designs or learns). Never mixed.');
  const page=optionalText(a.page,'page',300);
  if(page&&!PAGE_URL.test(page))fail('`page` must be a Board page URL: http://127.0.0.1:<port>/artifacts/<id>#<step>, or a native document: http://127.0.0.1:<port>/bibliotheque/<id>#<heading>.');
  // A page is optional (Owner, 02/11). With a page, the card only points to it.
  if(a.stakes==='participation'&&page){
    for(const f of ['example','code','terms'])if(a[f]!==undefined)fail(`A participation card only points to its page: move \`${f}\` into the page.`);
    const prose=(Array.isArray(a.context)?a.context:[]).map(b=>typeof b?.md==='string'?b.md.trim():'').join(' ');
    if(prose.length>400)fail(`A participation card only points to its page: \`context\` has ${prose.length} characters; keep it under 400 and put the explanation in the page.`);
  }
  const ask=text(a.ask,'ask',600);
  if(ask.split('\n').filter(line=>LIST_LINE.test(line)).length>=2)fail('One request per card: `ask` contains a list. Post the next request after his answer.');
  // A competence goes with learning (#111): required for high learning, never stored for none.
  const learning=a.learning??(a.stakes==='participation'?'high':'low');
  if(learning==='high'&&a.competence===undefined)fail('`competence` is required when learning is high (the default for participation). Give an id from competences.md, or set learning to low or none.');
  const competence=learning==='none'||a.competence===undefined?undefined:text(a.competence,'competence',80);
  if(competence!==undefined&&!/^[a-z0-9-]+:[a-z0-9-]+$/.test(competence))fail('`competence` must be an id from competences.md, for example core:agent-loop.');
  if(a.private!==undefined&&typeof a.private!=='boolean')fail('`private` is true or false.');
  const subject=text(a.subject,'subject',60),ticket=optionalText(a.ticket,'ticket',40);
  const step=integer(a.step,'step'),of=integer(a.of,'of');
  if(of&&!step)fail('`of` needs `step`.');
  if(step&&of&&step>of)fail('`step` cannot be greater than `of`.');
  const title=text(a.title,'title',80);
  if(a.estimatedMinutes!==undefined&&(!Number.isInteger(a.estimatedMinutes)||a.estimatedMinutes<1||a.estimatedMinutes>120))fail('`estimatedMinutes` must be an integer from 1 to 120.');
  const metadata={stakes:a.stakes,...(page?{page}:{}),mode:a.mode,subject,goal:text(a.goal,'goal',300),answerUse:text(a.answerUse,'answerUse',300),...(competence?{competence}:{}),
    ...(ticket?{ticket}:{}),...(step?{step}:{}),...(of?{of}:{}),...(a.private===true?{private:true}:{})};
  if(a.understand!==undefined&&(a.mode!=='understand'||!['predict','explain'].includes(a.understand)))fail('`understand` is predict or explain, for understand requests only.');
  if(a.understand!==undefined)metadata.understand=a.understand;
  let terms;
  if(a.terms!==undefined){
    if(!Array.isArray(a.terms)||a.terms.length>12)fail('`terms` holds at most 12 definitions.');
    terms=a.terms.map((raw,i)=>{const t=object(raw,`terms[${i}]`);keys(t,['term','meaning'],`terms[${i}]`);return{term:text(t.term,`terms[${i}].term`,100),meaning:text(t.meaning,`terms[${i}].meaning`,400)};});
  }
  const context=[];
  if(a.context!==undefined){
    if(!Array.isArray(a.context)||!a.context.length||a.context.length>8)fail('`context` needs 1 to 8 text blocks.');
    for(const [i,raw] of a.context.entries()){
      const block=object(raw,`context[${i}]`);keys(block,['type','md'],`context[${i}]`);
      if(block.type!=='text')fail('`context` accepts text blocks only. Use `example` or `code` for structured content.');
      context.push({type:'text',md:text(block.md,`context[${i}].md`,3000)});
    }
  }
  if(a.mode==='build'){
    const v=Object.fromEntries(['file','reservedSymbol','codeRevision','contract'].map(f=>[f,text(a[f],f,f==='contract'?1200:200)]));
    Object.assign(metadata,v);
  }else if(['file','reservedSymbol','codeRevision','contract'].some(f=>a[f]!==undefined))fail('`file`, `reservedSymbol`, `codeRevision` and `contract` apply to build requests only.');
  if(a.example!==undefined)context.push(exampleBlock(a.example));
  if(a.code!==undefined){
    const code=object(a.code,'code');keys(code,['lang','source','highlight','path','commit'],'code');
    const source=text(code.source,'code.source',8000),lines=source.split('\n').length;
    if(lines>40)fail(`\`code.source\` has ${lines} lines; keep one excerpt under 40 lines and link the rest.`);
    if(code.highlight!==undefined&&(!Array.isArray(code.highlight)||code.highlight.length>80||code.highlight.some(n=>!Number.isInteger(n)||n<1||n>Math.min(80,lines))))fail('`code.highlight` lists line numbers inside the excerpt.');
    const path=optionalText(code.path,'code.path',300),commit=optionalText(code.commit,'code.commit',80);
    if(commit&&!path)fail('`code.commit` needs `code.path`.');
    context.push({type:'code',lang:text(code.lang,'code.lang',30),source,...(code.highlight?{highlight:code.highlight}:{}),...(path?{ref:{path,...(commit?{commit}:{})}}:{})});
  }
  if(context.length>8)fail('The rendered context has more than 8 blocks. Shorten `context`, `example` or `code`.');
  if(a.stakes==='participation')for(const f of ['options','preview','decision'])if(a[f]!==undefined)fail(`A participation card has no \`${f}\`: he answers in his own words. Put the case in \`example\`, or in a page.`);
  if(a.preview!==undefined&&a.options===undefined)fail('`preview` shows options: give `options` too.');
  if(a.parts!==undefined) {
    if(!Array.isArray(a.parts)||a.parts.length<2||a.parts.length>8)fail('`parts` needs 2 to 8 questions.');
    if(a.mode==='build')fail('A parts card cannot reserve code.');
    for(const f of ['options','preview'])if(a[f]!==undefined)fail(`A parts card uses per-part choices, not \`${f}\`.`);
    const seen=new Set();
    for(const [i,raw] of a.parts.entries()) {
      const p=object(raw,`part ${i+1}`),name=`part "${p.id??i+1}"`;
      keys(p,['id','title','ask','options','step','context','visualHtml','visualCaption','visualHeight','preview'],name);text(p.id,`${name}.id`,80);text(p.ask,`${name}.ask`,600);
      if(seen.has(p.id))fail(`${name}: Duplicate part id.`);seen.add(p.id);
      if(p.step&&!page)fail(`${name}: A step needs a page.`);
      if(a.stakes==='participation'&&p.options!==undefined)fail(`${name}: A participation question has no options or recommendation.`);
    }
  }
  const choice=a.stakes==='blocker'&&(a.options!==undefined||a.parts?.some(p=>p.options));
  const document={schema:'board.question/1',format:choice?'choose':a.mode==='understand'&&a.understand!=='explain'?'predict':'open',purpose:choice?'decision':'practice',activityContext:'work',...(a.estimatedMinutes!==undefined?{estimatedMinutes:a.estimatedMinutes}:{}),
    title,ask,...(a.visualHtml!==undefined?{visualHtml:optionalText(a.visualHtml,'visualHtml',32_768)}:{}),...(a.visualCaption!==undefined?{visualCaption:optionalText(a.visualCaption,'visualCaption',160)}:{}),...(a.visualHeight!==undefined?{visualHeight:a.visualHeight}:{}),...(a.content!==undefined?{content:a.content}:{}),...(a.decision!==undefined?{decision:a.decision}:{}),...(a.parts!==undefined?{parts:a.parts}:{}),...(a.onlyYou!==undefined?{onlyYou:optionalText(a.onlyYou,'onlyYou',200)}:{}),...(a.comesFrom!==undefined?{comesFrom:optionalText(a.comesFrom,'comesFrom',280)}:{}),...(a.standsNow!==undefined?{standsNow:optionalText(a.standsNow,'standsNow',320)}:{}),...(a.options!==undefined?{options:a.options}:{}),...(a.preview!==undefined?{preview:a.preview}:{}),ticket:metadata,...(terms?.length?{terms}:{}),context,accepts:{text:true,...(a.mode==='build'?{code:true}:{})}};
  if(a.decisionSubject!==undefined){if(!choice)fail('`decisionSubject` applies to a blocker with options only.');if(!['ui','system','other'].includes(a.decisionSubject))fail('`decisionSubject` must be ui, system or other.');document.subject=a.decisionSubject;}
  if(a.kind!==undefined){if(a.kind!=='fact'||!choice)fail('`kind` is "fact", for a blocker with options only.');document.kind='fact';}
  if(a.liveExempt!==undefined){if(!choice)fail('`liveExempt` applies to a blocker with options only.');document.liveExempt=text(a.liveExempt,'liveExempt',300);}
  // #350: a practice question's home and kind. The server guard (server/question-practice.ts) checks it in full.
  if(a.practice!==undefined){if(a.stakes!=='participation')fail('`practice` belongs to a participation card.');document.practice=object(a.practice,'practice');}
  if(a.importance!==undefined)document.importance=a.importance;
  if(a.learning!==undefined)document.learning=a.learning;
  // #409: Library tree topics; the server resolves them against the tree (server/question-concepts.ts).
  if(a.concepts!==undefined){if(!Array.isArray(a.concepts)||!a.concepts.length||a.concepts.length>6||a.concepts.some(id=>typeof id!=='string'||!id.trim()))fail('`concepts` holds 1 to 6 Library tree topic ids, for example ["matmul-flops"].');document.concepts=a.concepts.map(id=>id.trim());}
  const size=Buffer.byteLength(JSON.stringify(document));
  if(size>128*1024)fail(`The card is ${size} bytes; keep it under 128 KiB.`);
  return document;
}

/** New cards are identified by metadata, never by their authored title. */
export function isTicketCard(doc){
  return!!doc&&typeof doc==='object'&&!!doc.ticket&&typeof doc.ticket==='object'&&!Array.isArray(doc.ticket);
}

/** Stored cards from before ticket metadata keep their revision protection without rewriting their hashes. */
export function isLegacyTicketCard(doc){
  return!isTicketCard(doc)&&!!doc&&typeof doc==='object'&&doc.purpose==='practice'&&doc.activityContext==='work'
    &&typeof doc.title==='string'&&/^\s*(design|understand|build)\s*·/i.test(doc.title)
    &&typeof doc.why==='string'&&/^Goal: [\s\S]+ Your answer: [\s\S]+ Trains: [a-z0-9-]+:[a-z0-9-]+\.$/.test(doc.why);
}
