import test from 'node:test';
import assert from 'node:assert/strict';
import { canonicalNewsUrl, visitedNewsUrl, validateReader, validateBrief, validateEditorial, hashId } from '../server/news-validation';
import type { NewsSourceView } from '../shared/news';
const source:NewsSourceView={id:'paper',name:'Paper',group:'papers',url:'https://arxiv.org/list/cs.AI/recent',feedUrl:null,kind:'primary',access:'public',note:''};
const at='2026-10-14T10:00:00Z',url='https://arxiv.org/abs/2610.12345';
const item={sourceId:'paper',url,title:'An evaluated method',publishedAt:at,kind:'primary',scope:'abstract',topics:['evaluation'],note:'The authors report a comparison.',claims:[{text:'The abstract reports a benchmark.',basis:'stated-by-source'}],caveats:['Only the abstract was read.']};
const report={coverage:[{sourceId:'paper',state:'read',note:null}],items:[item]};
test('canonical article links reject local and credential URLs while retaining meaningful query IDs',()=>{
 for(const bad of ['http://example.com','https://localhost/x','https://127.0.0.1/x','https://[::1]/x','https://u:p@example.com','https://example.com:9999/a','javascript:alert(1)'])assert.throws(()=>canonicalNewsUrl(bad));
 assert.equal(canonicalNewsUrl('https://www.youtube.com/watch?v=abc&utm_source=x#t=2'),'https://www.youtube.com/watch?v=abc');
});
test('notes require a native article-open receipt and coverage is separate from discovery',()=>{
 assert.throws(()=>validateReader(report,[source],new Set(),at),/NEWS_SOURCE_NOT_VISITED/);
 const read=validateReader(report,[source],new Set([url]),at);assert.equal(read.items[0].scope,'abstract');assert.equal(read.coverage[0].state,'partial');assert.equal(read.coverage[0].checkedAt,null);
 const checked=validateReader(report,[source],new Set([url,source.url]),at);assert.equal(checked.coverage[0].state,'read');assert.equal(checked.coverage[0].checkedAt,at);
});
test('a www alias resolves to the actual visited article, without accepting another path or search-only source',()=>{
 const visited='https://research.google/blog/observed';
 assert.equal(visitedNewsUrl('https://www.research.google/blog/observed',new Set([visited])),visited);
 assert.equal(visitedNewsUrl('https://www.research.google/blog/invented',new Set([visited])),null);
 assert.equal(visitedNewsUrl('https://unrelated.google/blog/observed',new Set([visited])),null);
});
test('publisher www aliases and the verified exact Codex changelog redirect keep their read receipts',()=>{
 assert.equal(visitedNewsUrl('https://learn.chatgpt.com/docs/changelog',new Set(['https://developers.openai.com/codex/changelog'])),'https://learn.chatgpt.com/docs/changelog');
 assert.equal(visitedNewsUrl('https://learn.chatgpt.com/docs/other',new Set(['https://developers.openai.com/codex/changelog'])),null);
 const src={...source,url:'https://www.arxiv.org/list/cs.AI/recent'};
 assert.equal(validateReader(report,[src],new Set([url,source.url]),at).coverage[0].state,'read');
});
test('new editorial summaries separate concrete news from collection diagnostics',()=>{
 const items=validateReader(report,[source],new Set([url]),at).items;
 const text={en:'A new agent evaluation method',fr:'Une nouvelle méthode pour évaluer les agents'};
 const raw={lede:text,coverageNote:{en:'Some sources were unavailable.',fr:'Certaines sources étaient indisponibles.'},stories:[{section:'papers',headline:text,whatChanged:text,whyItMatters:text,tradeoff:text,itemIds:[hashId(url)],priority:'know'}],alsoNoted:[]};
 const brief=validateEditorial(raw,items);
 assert.equal(brief.stories[0].priority,'know');assert.equal(brief.stories[0].section,'papers');assert.deepEqual(brief.stories[0].tradeoff,text);assert.equal(brief.stories[0].depth,'deep');
 assert.throws(()=>validateEditorial({...raw,lede:{en:'Coverage is partial. Sources were not read.',fr:'Édition partielle.'}},items),/NEWS_DIAGNOSTIC_LEDE/);
 assert.throws(()=>validateEditorial({...raw,lede:{en:'x'.repeat(361),fr:'Une actualité'}},items));
 assert.throws(()=>validateEditorial({...raw,stories:[{...raw.stories[0],whyItMatters:{en:'See https://invented.example',fr:'Voir'}}]},items),/NEWS_UNVERIFIED_LINK/);
});
test('an unconfirmed note cannot discard confirmed notes or claim full source coverage',()=>{
 const other={...source,id:'other',url:'https://example.com/news'};
 const raw={coverage:[...report.coverage,{sourceId:'other',state:'read',note:null}],items:[item,{...item,url:'https://arxiv.org/abs/unconfirmed'},{...item,sourceId:'other',url:'https://example.com/not-opened'}]};
 const result=validateReader(raw,[source,other],new Set([url,source.url,other.url]),at);
 assert.deepEqual(result.items.map(item=>item.url),[url]);
 assert.equal(result.coverage[0].state,'partial');assert.equal(result.coverage[0].items,1);
 assert.equal(result.coverage[1].state,'failed');assert.equal(result.coverage[1].items,0);
 assert.match(result.coverage[0].note!,/Excluded 1 reading note/);
 assert.match(result.coverage[1].note!,/without a matching native page-open receipt/);
});
test('unknown sources and future publications cannot enter an edition',()=>{
 assert.throws(()=>validateReader({...report,items:[{...item,sourceId:'made-up'}]},[source],new Set([url]),at),/NEWS_UNKNOWN_SOURCE/);
 assert.throws(()=>validateReader({...report,items:[{...item,publishedAt:'2028-01-01'}]},[source],new Set([url]),at),/NEWS_FUTURE_DATE/);
});
test('coordinator references are restricted to read items and deduplicated across stories',()=>{
 const items=validateReader(report,[source],new Set([url]),at).items,text={en:'A useful change',fr:'Un changement utile'};
 const story={headline:text,whatChanged:text,whyItMatters:text,nextStep:text,itemIds:[hashId(url)],depth:'read',topics:['evaluation'],readingMinutes:5};
 const brief={lede:text,stories:[story],alsoNoted:[hashId(url)]};
 assert.equal(validateBrief(brief,items).alsoNoted.length,0);
 assert.throws(()=>validateBrief({...brief,stories:[{...story,itemIds:['made-up']}]},items),/NEWS_UNKNOWN_REFERENCE/);
 assert.throws(()=>validateBrief({...brief,stories:[story,story]},items),/NEWS_DUPLICATE_STORY/);
 assert.throws(()=>validateBrief({...brief,lede:{en:'Read https://invented.example',fr:'Lire'}},items),/NEWS_UNVERIFIED_LINK/);
});

test('native output schemas omit the unsupported dialect marker without weakening their fields',async()=>{
 const {nativeNewsSchema}=await import('../server/news-native');const {BriefSchema}=await import('../server/news-validation');
 const schema=JSON.parse(nativeNewsSchema(BriefSchema));assert.equal(schema.$schema,undefined);assert.equal(schema.type,'object');assert.equal(schema.additionalProperties,false);assert.ok(schema.required.includes('stories'));assert.ok(schema.properties.stories.items.required.includes('itemIds'));
});

test('native Claude run input includes cache classes exactly once and never guesses missing counters',async()=>{
 const {claudeNewsInput}=await import('../server/news-native');
 assert.equal(claudeNewsInput({input_tokens:2,cache_creation_input_tokens:3287,cache_read_input_tokens:0}),3289);
 assert.equal(claudeNewsInput({input_tokens:999,cache_creation_input_tokens:999,cache_read_input_tokens:999,iterations:[{input_tokens:2,cache_creation_input_tokens:100,cache_read_input_tokens:1000},{input_tokens:3,cache_creation_input_tokens:0,cache_read_input_tokens:2000}]}),3105);
 assert.equal(claudeNewsInput({input_tokens:2}),null);
});

test('a quiet day does not erase previously covered article URLs',async()=>{
 const {DatabaseSync}=await import('node:sqlite');const {NewsStore}=await import('../server/news-store');const {previousNewsUrls}=await import('../server/news-pipeline');
 const db=new DatabaseSync(':memory:');const store=new NewsStore(db);
 try{
  for(const [date,urls] of [['2026-09-01',['https://example.com/old']],['2026-10-12',['https://example.com/recent']],['2026-10-13',[]],['2026-10-14',['https://example.com/current']]] as [string,string[]][]){
   db.prepare('INSERT INTO news_editions(id,date,payload) VALUES(?,?,?)').run(date,date,JSON.stringify({brief:{stories:[]},items:urls.map(url=>({url}))}));
  }
  assert.deepEqual(previousNewsUrls(store,'2026-10-14'),['https://example.com/recent']);
 }finally{db.close()}
});
