import { createHash } from 'node:crypto';
import { z } from 'zod';
import { NEWS_TOPICS, NEWS_SECTIONS, NEWS_SECTION_CAPS, NEWS_BRIEF_MAX, NEWS_HEADLINES_MAX, type NewsSection, type NewsStory, type NewsBrief, type NewsCoverage, type NewsGroup, type NewsItem, type NewsSourceView } from '../shared/news';
import { NEWS_SOURCES } from './news-sources';

const TOPIC = z.enum(NEWS_TOPICS as [typeof NEWS_TOPICS[number], ...typeof NEWS_TOPICS[number][]]);
const bounded = (n: number) => z.string().trim().min(1).max(n);
const text = z.object({ en: bounded(1800), fr: bounded(2000) }).strict();
export const ReaderSchema = z.object({
  coverage: z.array(z.object({ sourceId: bounded(100), state: z.enum(['read','empty','partial','failed','not-qualified','paywalled']), note: z.string().max(500).nullable() }).strict()).max(40),
  items: z.array(z.object({
    sourceId: bounded(100), url: bounded(2000), title: bounded(300), publishedAt: z.string().nullable(),
    kind: z.enum(['primary','analysis','community']), scope: z.enum(['full','abstract','excerpt','headline']),
    topics: z.array(TOPIC).min(1).max(5), note: bounded(700),
    claims: z.array(z.object({ text: bounded(250), basis: z.enum(['stated-by-source','reader-inference']) }).strict()).max(3),
    caveats: z.array(bounded(250)).max(3),
    // The reader's candidate section (#266). Optional: a personal packet or an older receipt has none.
    section: z.enum(['models','uses','papers','clinical','other']).optional(),
  }).strict()).max(10),
}).strict();
export const BriefSchema = z.object({
  lede: text,
  stories: z.array(z.object({ headline: text, whatChanged: text, whyItMatters: text, nextStep: text,
    itemIds: z.array(bounded(100)).min(1).max(8), depth: z.enum(['skim','read','deep']), topics: z.array(TOPIC).min(1).max(5), readingMinutes: z.number().int().min(1).max(45),
    priority:z.enum(['act','know','watch']).optional(),takeaway:text.optional(),
  }).strict()).max(8),
  alsoNoted: z.array(bounded(100)).max(12),
  coverageNote:text.optional(),
}).strict();
const shortText=(length:number)=>z.object({en:bounded(length),fr:bounded(length)}).strict();
const SECTION=z.enum(NEWS_SECTIONS as [NewsSection,...NewsSection[]]);
/**
 * The coordinator's answer (#266): at most 12 entries in five fixed sections, each on one or two read items.
 * Depth, topics and minutes are derived by the Board; the model writes only what changed and why it matters.
 */
export const EditorialSchema=z.object({lede:shortText(360),coverageNote:text,
  stories:z.array(z.object({section:SECTION,itemIds:z.array(bounded(100)).min(1).max(2),headline:shortText(140),
    whatChanged:shortText(280),whyItMatters:shortText(280),
    nextStep:shortText(280).optional().describe('try: the exact first step of the 15-minute action. Other sections: omit.'),
    tradeoff:shortText(280).optional().describe('papers: works when X, breaks when Y, costs Z. Other sections: omit.'),
    rank:z.number().int().min(1).max(NEWS_HEADLINES_MAX).optional().describe('Headlines only: 1 = the most important development of the day for him. Rank only what truly matters; no minimum.'),
    priority:z.enum(['act','know','watch'])}).strict()).max(NEWS_BRIEF_MAX*2),
  alsoNoted:z.array(bounded(100)).max(6),
}).strict();
export const WeeklySchema = z.object({ summary: text, changes: z.array(z.object({ topic: TOPIC, direction: z.enum(['more','less']), reason: text }).strict()).max(5) }).strict();

/** Lab news pages carry model releases and product features: they read with the release notes, not the papers. */
export const RELEASE_SOURCE_IDS = ['openai-news','anthropic-news'];
export const publicSources = (): NewsSourceView[] => NEWS_SOURCES.map(({ beat, ...source }) => ({...source, group: source.access === 'personal' ? 'personal' : beat === 'releases' || RELEASE_SOURCE_IDS.includes(source.id) ? 'releases' : beat === 'clinical' ? 'clinical' : beat === 'engineering' || ['meta-ai','mistral-news'].includes(source.id) ? 'engineering' : beat === 'research' ? 'papers' : beat === 'industry' ? 'analysis' : 'community'}));
export const hashId = (value: string) => createHash('sha256').update(value).digest('hex').slice(0,24);
export function canonicalNewsUrl(value: string): string {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password || url.port || !url.hostname.includes('.') || /(^|\.)(localhost|local|internal|test)$/.test(url.hostname) || /^(\d{1,3}\.){3}\d{1,3}$/.test(url.hostname) || url.hostname.includes(':')) throw new Error('NEWS_INVALID_URL');
  for (const key of [...url.searchParams.keys()]) if (/^utm_|^(fbclid|gclid|_bhlid|conversion)$/i.test(key)) url.searchParams.delete(key);
  url.hash = ''; return url.toString().replace(/\/$/, '');
}
/** Resolve a publisher's www alias to the exact URL the web tool actually returned. */
export function visitedNewsUrl(value: string, receipts: Set<string>): string | null {
  const exact = canonicalNewsUrl(value);
  if (receipts.has(exact)) return exact;
  // Exact official redirect verified on 2026-10-15. This is not a domain-wide alias.
  if(exact==='https://learn.chatgpt.com/docs/changelog'&&receipts.has('https://developers.openai.com/codex/changelog'))return exact;
  const wanted = new URL(exact);
  return [...receipts].find(receipt => {
    const actual = new URL(receipt);
    return actual.hostname.replace(/^www\./, '') === wanted.hostname.replace(/^www\./, '')
      && actual.pathname === wanted.pathname && actual.search === wanted.search;
  }) ?? null;
}
function wasRead(source: NewsSourceView, receipts: Set<string>) {
  const bases = [source.url,source.feedUrl].filter(Boolean).map(value => canonicalNewsUrl(value!));
  if(bases.some(base=>visitedNewsUrl(base,receipts)))return true;
  return [...receipts].some(url => bases.some(base => {
    const seen=new URL(url),root=new URL(base),prefix=root.pathname.replace(/\/$/,'');
    return seen.hostname.replace(/^www\./,'')===root.hostname.replace(/^www\./,'')
      && (seen.pathname===root.pathname||seen.pathname.startsWith(prefix+'/'));
  }));
}
/** Only source URLs actually visited by the native web tool can become reading notes. */
export function validateReader(raw: unknown, sources: NewsSourceView[], receipts: Set<string>, now: string): { items: NewsItem[]; coverage: NewsCoverage[] } {
  const data=ReaderSchema.parse(raw), known=new Map(sources.map(s=>[s.id,s]));
  if (data.items.some(i=>!known.has(i.sourceId)) || data.coverage.some(c=>!known.has(c.sourceId))) throw new Error('NEWS_UNKNOWN_SOURCE');
  const unique = new Map<string,NewsItem>(), unconfirmed = new Map<string,number>();
  for (const item of data.items) {
    const url=visitedNewsUrl(item.url, receipts);
    if (!url) { unconfirmed.set(item.sourceId,(unconfirmed.get(item.sourceId)??0)+1);continue; }
    const publishedAt=item.publishedAt && Number.isFinite(Date.parse(item.publishedAt)) ? new Date(item.publishedAt).toISOString() : null;
    if (publishedAt && Date.parse(publishedAt)>Date.parse(now)+86400_000) throw new Error('NEWS_FUTURE_DATE');
    const id=hashId(url);
    const words=[item.note,...item.claims.map(c=>c.text),...item.caveats].join(' ').split(/\s+/).length;
    if (words>100) throw new Error('NEWS_NOTE_TOO_LONG');
    unique.set(id,{...item,id,url,publishedAt,observedAt:now});
  }
  const items=[...unique.values()];
  if (!items.length && unconfirmed.size) throw new Error('NEWS_SOURCE_NOT_VISITED');
  const coverage=sources.map(source=>{
    const report=data.coverage.find(c=>c.sourceId===source.id);
    let state:NewsCoverage['state']=report?.state ?? (source.access==='personal'?'not-qualified':'failed');
    let note=report?.note ?? (source.access==='personal'?'Personal browser feed has not been qualified.':'The reader did not report this source.');
    let reason:string|null=source.access==='personal'?'not-connected':!report?'not-reported':null;
    const read=wasRead(source,receipts);
    if (['read','empty'].includes(state) && !read) { state='partial';reason='index-unconfirmed';note='No native page-open receipt for this source; coverage is not confirmed.'; }
    const excluded=unconfirmed.get(source.id);
    if (excluded) {
      state=items.some(item=>item.sourceId===source.id)?'partial':'failed';
      reason='unconfirmed-link';
      note=`Excluded ${excluded} reading note(s) without a matching native page-open receipt. Only confirmed notes were retained.`;
    }
    return {sourceId:source.id,state,checkedAt:read?now:null,items:items.filter(i=>i.sourceId===source.id).length,note,reason};
  });
  return {items,coverage};
}
const DIAGNOSTIC_LEDE=/partial (edition|coverage)|sources? (failed|were not read)|coverage is|compiled at|couverture (est|partielle)|édition partielle|sources? (non lues|en échec)/i;
const DEPTH:Record<NewsSection,NewsStory['depth']>={models:'read',uses:'skim',papers:'deep',clinical:'read',try:'skim'};
const MINUTES:Record<NewsSection,number>={models:4,uses:3,papers:8,clinical:4,try:15};
/**
 * Reliability first: an entry that breaks a section cap, repeats an item or names an unknown item is dropped, not
 * fatal. A link written in prose still fails the edition, because the Board alone supplies verified links.
 */
export function validateEditorial(raw:unknown,items:NewsItem[]):NewsBrief {
  const data=EditorialSchema.parse(raw),known=new Map(items.map(i=>[i.id,i])),used=new Set<string>(),counts=new Map<NewsSection,number>();
  if(DIAGNOSTIC_LEDE.test(data.lede.en+' '+data.lede.fr))throw Error('NEWS_DIAGNOSTIC_LEDE');
  if(/https?:\/\//i.test(JSON.stringify(data.lede)+JSON.stringify(data.stories)))throw new Error('NEWS_UNVERIFIED_LINK');
  const stories:NewsStory[]=[],ranked:{rank:number;id:string}[]=[];
  // Every later section with a usable entry keeps one of the 12 places, so models and uses never crowd out "try".
  const usable=(section:NewsSection)=>data.stories.some(s=>s.section===section&&s.itemIds.some(id=>known.has(id)));
  const reserved=(after:NewsSection)=>NEWS_SECTIONS.slice(NEWS_SECTIONS.indexOf(after)+1).filter(s=>usable(s)&&!counts.get(s)).length;
  // Page order: the sections in their fixed order, each in the coordinator's own order.
  // #276: a ranked headline is outside the section caps and the 12 places; at most 8 headlines, and no minimum.
  for(const section of NEWS_SECTIONS)for(const entry of data.stories.filter(s=>s.section===section)){
    const ids=[...new Set(entry.itemIds)].filter(id=>known.has(id)),headline=entry.rank!==undefined&&ranked.length<NEWS_HEADLINES_MAX;
    if(!ids.length||ids.some(id=>used.has(id)))continue;
    if(!headline&&((counts.get(section)??0)>=NEWS_SECTION_CAPS[section]||stories.length-ranked.length+reserved(section)>=NEWS_BRIEF_MAX))continue;
    ids.forEach(id=>used.add(id));if(!headline)counts.set(section,(counts.get(section)??0)+1);
    const linked=ids.map(id=>known.get(id)!),empty={en:'',fr:''};
    stories.push({id:hashId(ids.slice().sort().join('|')+'|'+entry.headline.en),section,headline:entry.headline,whatChanged:entry.whatChanged,whyItMatters:entry.whyItMatters,
      nextStep:section==='try'?entry.nextStep??empty:empty,...(section==='papers'&&entry.tradeoff?{tradeoff:entry.tradeoff}:{}),
      itemIds:ids,depth:DEPTH[section],topics:[...new Set(linked.flatMap(i=>i.topics))].slice(0,5),readingMinutes:MINUTES[section],priority:entry.priority,takeaway:entry.whatChanged});
    if(headline)ranked.push({rank:entry.rank!,id:stories.at(-1)!.id});
  }
  const alsoNoted=[...new Set(data.alsoNoted)].filter(id=>known.has(id)&&!used.has(id));
  const headlines=ranked.map((r,i)=>({...r,i})).sort((a,b)=>a.rank-b.rank||a.i-b.i).map(r=>r.id);
  return {lede:data.lede,stories,alsoNoted,coverageNote:data.coverageNote,...(headlines.length?{headlines}:{})};
}
export function validateBrief(raw: unknown, items: NewsItem[]):NewsBrief {
  const brief=BriefSchema.parse(raw), known=new Set(items.map(i=>i.id)), used=new Set<string>();
  for(const id of [...brief.alsoNoted,...brief.stories.flatMap(s=>s.itemIds)])if(!known.has(id))throw new Error('NEWS_UNKNOWN_REFERENCE');
  const stories=brief.stories.map(story=>{
    if(story.itemIds.some(id=>used.has(id)))throw new Error('NEWS_DUPLICATE_STORY');
    story.itemIds.forEach(id=>used.add(id));
    // References are structured IDs; the coordinator cannot inject new source links.
    if(/https?:\/\//i.test(JSON.stringify(story)))throw new Error('NEWS_UNVERIFIED_LINK');
    return {...story,id:hashId(story.itemIds.slice().sort().join('|')+'|'+story.headline.en)};
  });
  if(/https?:\/\//i.test(JSON.stringify(brief.lede)))throw new Error('NEWS_UNVERIFIED_LINK');
  return {...brief,stories,alsoNoted:[...new Set(brief.alsoNoted)].filter(id=>!used.has(id))};
}
export function mergeNewsItems(rows:NewsItem[]):NewsItem[] {
  const unique=new Map<string,NewsItem>();
  for(const item of rows){const previous=unique.get(item.id);if(!previous||previous.scope==='headline'||previous.kind==='community'&&item.kind==='primary')unique.set(item.id,item);}
  return [...unique.values()];
}
export const NEWS_GROUPS:NewsGroup[]=['releases','papers','engineering','clinical','analysis','community'];
