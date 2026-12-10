import axesFile from '../shared/learning-axes.json';
import test from 'node:test';
import assert from 'node:assert/strict';
import type { ArtifactAttempt, ArtifactDetail, ArtifactReview, ArtifactSummary, CourseConcept, CourseView } from '../shared/artifacts';
import type { NativeDocument } from '../shared/native-documents';
import domainsFile from '../src/config/knowledge-domains.json';
import { learningAxes, type AxisConfig } from '../src/lib/learningAxes';
import {
  apprendreModel, capabilityConcept, collectionLabel, collectionOf, collectionUnit, conceptAttempts, conceptQuestions, conceptsByDomain, conceptsOfSource,
  belongsToLearn, isolatedResources, knowledgeConcepts, synthesisConcepts, namingHeading, seenIn, sourceCollections, sourceOrigin, synthesisOf, synthesisHome, learningQuestion, readingParams, type KnowledgeDomains,
} from '../src/lib/knowledge';
import { currentBranch, type TreeNode } from '../src/lib/tree';
import { parseRoute, paths } from '../src/router';
import { isLesson } from '../src/lib/nativeDocument';

Object.assign(learningAxes, axesFile);

/* Synthetic space: two series (lessons and sessions), one Pope page, isolated sheets, one synthesis, one ticket page. */

const at = (day: number) => `2026-10-${String(day).padStart(2, '0')}T20:00:00Z`;
function doc(id: string, title: string, extra: Partial<ArtifactSummary> = {}): ArtifactSummary {
  return {
    id, title, kind: 'course', summary: '', revision: `rev-${id}`, creator: null, links: [], courseId: null, conceptIds: [], registeredAt: at(20), externalUrl: null,
    stored: true, questionCount: 0, readAt: null, pinned: false, position: null, warnings: [], origin:{kind:'external',url:null,basis:'declared'}, ...extra,
  };
}
function concept(id: string, title: string, artifactIds: string[] = [], extra: Partial<CourseConcept> = {}): CourseConcept {
  return { id, title, summary: `About ${title}.`, parentId: null, relatedIds: [], prerequisiteIds: [], artifactIds, ...extra };
}
function course(id: string, title: string, artifacts: ArtifactSummary[], concepts: CourseConcept[], sectionConcepts: Record<string, string[]> = {}): CourseView {
  return {
    schema: 'master-board.course/1', id, title, goal: '', summary: '', concepts,
    sections: artifacts.map(artifact => ({ id: `s-${artifact.id}`, title: artifact.title, summary: '', conceptIds: sectionConcepts[artifact.id] ?? [], artifactIds: [artifact.id] })),
    artifactIds: artifacts.map(artifact => artifact.id), consolidation: null,
    revision: `rev-${id}`, source: `${id}.json`, warnings: [], artifacts, attempts: [], next: [],
  };
}

const l1 = doc('cs336-l1', 'CS336 cours 1 · Du texte aux tokens', { courseId: 'cs336', conceptIds: ['tokenization'], questionCount: 2 });
const l2 = doc('cs336-l2', 'CS336 cours 2 · Le budget du GPU', { courseId: 'cs336', conceptIds: ['arithmetic-intensity', 'matmul-flops'], questionCount: 3 });
const s0 = doc('mse-00', 'MS&E435 séance 0 · Où est l’argent', { courseId: 'mse', conceptIds: ['value-triangle'] });
const s1 = doc('mse-01', 'MS&E435 séance 1 · Usines d’IA', { courseId: 'mse', conceptIds: ['capex'] });
const pope = doc('pope', 'Calculs de systèmes LLM · Reiner Pope × CS336', { courseId: 'pope-course', conceptIds: ['rappels'] });
const sheet = doc('cs336-l2-fiche', 'CS336 cours 2 · fiche de révision', { kind: 'explanation', conceptIds: ['arithmetic-intensity'], registeredAt: at(24) });
const older = doc('old-sheet', 'Old sheet', { kind: 'explanation', conceptIds: ['tokenization'], registeredAt: at(10) });
const synthesis = doc('savoir-arithmetic-intensity', 'Intensité arithmétique', { kind: 'explanation', conceptIds: ['arithmetic-intensity'], registeredAt: at(25) });
const ticket = doc('atlas-ticket-page', 'Ticket #745 explainer', { kind: 'explanation',origin:{kind:'work',url:null,basis:'declared'}, links: [{ kind: 'ticket', id: '745', label: '#745' }] });
const listedOnly = doc('listed-only', 'Listed by a course only', { kind: 'explanation', courseIds: ['other'] });

const cs336 = course('cs336', 'CS336 · Construire un modèle de langage', [l1, l2],
  [concept('tokenization', 'Tokenisation (BPE)', [l1.id]), concept('matmul-flops', 'Coût d’une matmul', [l2.id]), concept('arithmetic-intensity', 'Intensité arithmétique', [l2.id])],
  { [l2.id]: ['arithmetic-intensity', 'matmul-flops'] });
const mse = course('mse', 'MS&E435 · Économie du supercycle de l’IA', [s0, s1], [concept('value-triangle', 'Le triangle de valeur de l’IA', [s0.id]), concept('capex', 'Capex', [s1.id])]);
const popeCourse = course('pope-course', 'Calculs de systèmes LLM', [pope], [concept('rappels', 'Rappels CS336', [pope.id]), concept('tokenization', 'Tokens again', [pope.id])]);
const library = [l1, l2, s0, s1, pope, sheet, older, synthesis, ticket, listedOnly];

test('only declared external sources and consolidated pages belong to Learn; concepts and course membership do not establish origin', () => {
  assert.equal(belongsToLearn(l1), true);
  assert.equal(belongsToLearn(sheet), true);
  assert.equal(belongsToLearn(synthesis), true);
  assert.equal(belongsToLearn(doc('savoir-x', 'Concept page',{origin:undefined})), true);
  assert.equal(belongsToLearn(listedOnly), true);
  assert.equal(belongsToLearn({...listedOnly,origin:undefined}), false);
  assert.equal(belongsToLearn(doc(ticket.id,ticket.title,{...ticket,conceptIds:['tokenization'],courseId:'cs336'})), false);
  assert.equal(belongsToLearn(doc('atlas-redis', 'Redis and PostgreSQL', { kind: 'explanation',origin:undefined })), false);
});

test('each registered course is an ordered collection, named by its code, counted in its own word', () => {
  const collections = sourceCollections([cs336, mse, popeCourse]);
  assert.deepEqual(collections.map(item => item.label), ['CS336', 'MS&E435', 'Calculs de systèmes LLM']);
  assert.deepEqual(collections[0].docs.map(item => item.title), ['Cours 1 · Du texte aux tokens', 'Cours 2 · Le budget du GPU']);
  assert.equal(collections[0].unit, 'cours');
  assert.equal(collections[1].unit, 'séances');
  // One document, or titles without a shared word: no word is guessed.
  assert.equal(collections[2].unit, null);
  assert.equal(collectionUnit(['Cours 1 · a', 'Séance 2 · b']), null);
  assert.equal(collectionUnit(['Palier 0 · a', 'Palier 1 · b', 'Palier 2 · c']), 'paliers');
  assert.equal(collectionLabel('Calculs de systèmes LLM'), 'Calculs de systèmes LLM');
  assert.equal(collectionLabel('Économie · une série'), 'Économie · une série');
  // A synthesis listed by a course stays in Savoir; a listed document the library lacks is kept, named by its ID.
  const withExtra = { ...cs336, artifactIds: [...cs336.artifactIds, 'savoir-arithmetic-intensity', 'missing-doc'] };
  const [extra] = sourceCollections([withExtra]);
  assert.deepEqual(extra.docs.map(item => [item.id, item.artifact?.id ?? null]), [['cs336-l1', 'cs336-l1'], ['cs336-l2', 'cs336-l2'], ['missing-doc', null]]);
  assert.equal(collectionOf(collections, 'mse-01')?.id, 'mse');
  assert.equal(collectionOf(collections, 'cs336-l2-fiche'), null);
});

test('isolated resources are the learning documents no collection lists, newest first, without syntheses or tickets', () => {
  const collections = sourceCollections([cs336, mse, popeCourse]);
  assert.deepEqual(isolatedResources(library, collections).map(item => item.id), ['cs336-l2-fiche', 'listed-only', 'old-sheet']);
});

test('work evidence stays indexed under its concept without becoming an external lesson or creating a concept',()=>{
  const work={...ticket,context:'study' as const,courseId:'cs336',conceptIds:['tokenization','unconsolidated']};
  const mixed={...cs336,artifacts:[...cs336.artifacts,work],artifactIds:[...cs336.artifactIds,work.id]};
  const model=apprendreModel([mixed],[...library,work]);
  assert.equal(isLesson(work),false);assert.equal(belongsToLearn(work),false);
  assert.ok(!model.collections.flatMap(c=>c.docs).some(d=>d.id===work.id));assert.ok(!model.isolated.some(d=>d.id===work.id));
  assert.ok(model.evidence.some(d=>d.id===work.id));assert.ok(model.registry.has(work.id));assert.ok(model.documents.some(d=>d.id===work.id));
  assert.ok(!model.concepts.some(c=>c.id==='unconsolidated'));
  const groups=seenIn(model.conceptById.get('tokenization')!,model.collections,model.isolated,new Map(),model.evidence);
  assert.ok(groups.some(g=>g.area==='work'&&g.docs.some(d=>d.artifactId===work.id)));
  const lectureDuringWork:ArtifactSummary={...l1,context:'work',creator:{provider:'claude',nativeId:'10000000-0000-4000-8000-000000000001'}};
  assert.equal(belongsToLearn(lectureDuringWork),true,'An agent-authored lecture explanation is still an external source');
});

test('the fresh library origin overrides a cached course copy in both directions',()=>{
  const work={...l1,origin:{kind:'work' as const,url:null,basis:'declared' as const}};
  const moved=apprendreModel([cs336],[work,l2]);
  assert.ok(!moved.collections[0].docs.some(d=>d.id===l1.id));assert.ok(moved.evidence.some(d=>d.id===l1.id));
  const staleCourse={...cs336,artifacts:cs336.artifacts.map(a=>({...a,origin:undefined}))};
  const classified=apprendreModel([staleCourse],[l1,l2]);
  assert.deepEqual(classified.collections[0].docs.map(d=>d.id),[l1.id,l2.id]);
  const onlyWork=course('work','Work collection',[work],[concept('tokenization','Tokenization',[work.id])]);
  assert.equal(apprendreModel([onlyWork],[work]).collections.length,0);assert.equal(onlyWork.artifactIds[0],work.id);
});

test('work decisions are not practice; eligible work attempts remain available without changing their route',()=>{
  const route={context:'work' as const,recipient:'author' as const,target:null,learningEligible:true,basis:'authored' as const};
  assert.equal(learningQuestion(ticket,{purpose:'practice',responseRoute:route}),true);
  assert.equal(learningQuestion(ticket,{purpose:'decision',responseRoute:route}),false);
  assert.equal(learningQuestion(ticket,{purpose:'practice',responseRoute:{...route,learningEligible:false}}),false);
  assert.equal(learningQuestion(ticket,{purpose:'practice'}),false);
  const params=readingParams('?question=q1&revision=abc&view=original&at=section-one&unrelated=discard');
  assert.deepEqual(params,{question:'q1',revision:'abc',view:'original',at:'section-one'});
});

test('concepts merge by ID across courses; each goes to its home domain in the radar order, the rest « à classer »', () => {
  const concepts = knowledgeConcepts([cs336, mse, popeCourse]);
  const tokenization = concepts.find(item => item.id === 'tokenization');
  assert.deepEqual(tokenization?.courseIds, ['cs336', 'pope-course']);
  assert.deepEqual(tokenization?.artifactIds, ['cs336-l1', 'pope']);
  assert.equal(tokenization?.title, 'Tokenisation (BPE)');
  const domains: KnowledgeDomains = { version: 1, concepts: {
    tokenization: { home: 'architectures' }, 'arithmetic-intensity': { home: 'ml-systems', linked: ['architectures', 'ml-systems', 'nowhere'] },
    'value-triangle': { home: 'hardware-economics' }, capex: { home: 'not-an-axis' },
  } };
  const grouped = conceptsByDomain(concepts, learningAxes, domains);
  assert.deepEqual(grouped.domains.map(domain => domain.id), learningAxes.axes.map(axis => axis.id));
  assert.deepEqual(grouped.domains.find(domain => domain.id === 'ml-systems')?.concepts.map(item => item.id), ['arithmetic-intensity']);
  assert.deepEqual(grouped.unsorted.map(item => item.id), ['matmul-flops', 'capex', 'rappels']);
  // Linked domains: real axes only, never the home itself.
  assert.deepEqual(grouped.placeOf.get('arithmetic-intensity'), { home: 'ml-systems', linked: ['architectures'] });
});

test('the provisional domain file names real axes only', () => {
  const axes = new Set((learningAxes as AxisConfig).axes.map(axis => axis.id));
  const file = domainsFile as KnowledgeDomains;
  for (const [id, entry] of Object.entries(file.concepts)) {
    assert.ok(axes.has(entry.home), `${id}: ${entry.home}`);
    for (const linked of entry.linked ?? []) assert.ok(axes.has(linked) && linked !== entry.home, `${id}: ${linked}`);
  }
  assert.ok(Object.keys(file.concepts).length >= 52);
});

/* Documents read in full: questions with capabilities, a heading naming the concept, one locked worked part, one answer. */

const q = (id: string, title: string, capabilityId?: string) => ({ id, title, prompt: 'Compute.', purpose: 'practice' as const, intent: 'understanding' as const,
  taskId: `task-${id}`, revealPolicy: 'review-only' as const, revision: `fp-${id}`, ...(capabilityId ? { capabilityId } : {}) });
function review(result: ArtifactReview['result'], status: ArtifactReview['status'] = 'completed'): ArtifactReview {
  return { id: `r-${result}`, attemptId: 'a', provider: 'codex', nativeId: null, conversationId: 'c', turnId: 't', status, feedback: 'Fine.', result, basis: '', createdAt: at(21), finishedAt: at(21), error: null };
}
function attempt(id: string, artifactId: string, questionId: string, day: number, reviews: ArtifactReview[] = []): ArtifactAttempt {
  return { id, artifactId, revision: `rev-${artifactId}`, questionId, taskId: `task-${questionId}`, questionRevision: `fp-${questionId}`, text: 'My answer.',
    assistance: 'none', createdAt: at(day), reviews, recorded: null };
}
function detail(artifact: ArtifactSummary, questions: ReturnType<typeof q>[], blocks: NativeDocument['blocks'], attempts: ArtifactAttempt[] = []): ArtifactDetail {
  return { artifact, questions, contentUrl: null, drafts: [], attempts, document: { schema: 'master-board.document/1', lang: 'fr', blocks } };
}

const l2Detail = detail(l2, [
  q('k04', 'Vérifier 4 · Générer pour 1', 'concept:cs336.arithmetic-intensity'), q('e01', 'Exercice 1 · Une matmul', 'concept:cs336.matmul-flops'), q('e09', 'Exercice 9 · Les deux temps', 'concept:cs336.arithmetic-intensity'),
], [
  { type: 'heading', id: 'vue', level: 2, text: 'Vue d’ensemble' },
  { type: 'text', id: 'vue-minutes', markdown: 'La vidéo : [cours 2](https://www.youtube.com/watch?v=kuYAsz7zspQ&t=118s), puis [un papier](https://arxiv.org/abs/2001.08361).' },
  { type: 'heading', id: 'c3', level: 3, text: '3 · Calcul ou mémoire : intensité arithmétique et roofline' },
  { type: 'heading', id: 'verifier', level: 2, text: 'Vérifier' },
  { type: 'question', id: 'ask-k04', questionId: 'k04' },
  { type: 'question', id: 'ask-e01', questionId: 'e01' },
  { type: 'question', id: 'ask-e09', questionId: 'e09' },
], [attempt('a1', l2.id, 'e09', 21, [review('partial')]), attempt('a2', l2.id, 'e09', 23), attempt('a3', l2.id, 'e01', 22, [review('pass')])]);
// Its only heading naming the concept is worked material still closed: never read, never shown.
const sheetDetail = detail(sheet, [q('s1', '3.1 · Matrice × vecteur', 'concept:other-course.arithmetic-intensity'), q('s2', 'Skill check', 'skill:core:evals')], [
  { type: 'heading', id: 'intro', level: 2, text: 'Vue d’ensemble' },
  { type: 'question', id: 'ask-s1', questionId: 's1' },
  { type: 'heading', id: 'worked', level: 2, text: 'Corrigé : intensité arithmétique', requiresFeedbackFor: 's1' },
]);

test('a capability names a concept as `concept:<course>.<concept>` or bare; other capabilities name none', () => {
  assert.deepEqual(capabilityConcept('concept:cs336-language-modeling.tokenization'), { courseId: 'cs336-language-modeling', conceptId: 'tokenization' });
  assert.deepEqual(capabilityConcept('tokenization'), { courseId: null, conceptId: 'tokenization' });
  assert.equal(capabilityConcept('skill:core:evals'), null);
  assert.equal(capabilityConcept(''), null);
  assert.equal(capabilityConcept(undefined), null);
});

test('« Vérifier » lists the questions whose capability is the concept, document by document; « Ton travail » their answers, newest first', () => {
  const questions = conceptQuestions('arithmetic-intensity', [l2Detail, sheetDetail]);
  assert.deepEqual(questions.map(item => `${item.artifactId}/${item.questionId}`), ['cs336-l2/k04', 'cs336-l2/e09', 'cs336-l2-fiche/s1']);
  const work = conceptAttempts(questions, [l2Detail, sheetDetail]);
  // e01 checks another concept: its answer is not this concept's work.
  assert.deepEqual(work.map(item => item.attempt.id), ['a2', 'a1']);
  assert.equal(work[0].reply.state, 'none');
  assert.equal(work[1].reply.verdict, 'partial');
  assert.equal(work[1].questionTitle, 'Exercice 9 · Les deux temps');
});

test('« Vu dans »: every source that sees the concept, grouped by collection, at the heading naming it or its first question', () => {
  const collections = sourceCollections([cs336, mse, popeCourse]);
  const isolated = isolatedResources(library, collections);
  const concepts = knowledgeConcepts([cs336, mse, popeCourse]);
  const intensity = concepts.find(item => item.id === 'arithmetic-intensity')!;
  // Before the documents are read: listed from the course files and the documents' own concepts, without a place.
  const early = seenIn(intensity, collections, isolated, new Map());
  assert.deepEqual(early.map(group => [group.collection?.id ?? null, group.docs.map(item => [item.artifactId, item.place])]),
    [['cs336', [['cs336-l2', null]]], [null, [['cs336-l2-fiche', null]]]]);
  const read = seenIn(intensity, collections, isolated, new Map([[l2.id, l2Detail], [sheet.id, sheetDetail]]));
  assert.deepEqual(read[0].docs[0].place, { kind: 'heading', blockId: 'c3', text: '3 · Calcul ou mémoire : intensité arithmétique et roofline' });
  // The sheet names it only in locked worked material: its first question instead, never the locked heading.
  assert.deepEqual(read[1].docs[0].place, { kind: 'question', questionId: 's1', text: '3.1 · Matrice × vecteur' });
  // A document seen only through a question on the concept is listed too.
  const asks = detail(doc('quiz', 'Quiz', { conceptIds: ['other'] }), [q('z', 'Z', 'arithmetic-intensity')], []);
  const withQuiz = seenIn(intensity, collections, [...isolated, asks.artifact], new Map([[asks.artifact.id, asks]]));
  assert.ok(withQuiz.at(-1)?.docs.some(item => item.artifactId === 'quiz'));
  assert.equal(seenIn({ id: 'none', title: 'Nothing', artifactIds: [] }, collections, isolated, new Map()).length, 0);
});

test('a heading names a concept when it contains its title, whatever the case, accents or numbering', () => {
  const document: NativeDocument = { schema: 'master-board.document/1', lang: 'fr', blocks: [
    { type: 'heading', id: 'a', level: 2, text: '1 · Le triangle de valeur de l’IA' },
    { type: 'heading', id: 'b', level: 3, text: 'Mixture of experts, en bref' },
    { type: 'heading', id: 'c', level: 2, text: 'Palier 0 · Rappels CS336' },
  ] };
  // The part before « : » names it when it has two words or more; one word alone (« Adam ») does not.
  assert.equal(namingHeading('Rappels CS336 : FLOPs, octets, C/W', document)?.blockId, 'c');
  assert.equal(namingHeading('Mixture : un routeur', document), null);
  assert.equal(namingHeading('Le triangle de valeur de l\'IA', document)?.blockId, 'a');
  assert.equal(namingHeading('MIXTURE OF EXPERTS', document)?.blockId, 'b');
  // Whole words only: « expert » is not « experts », and a title under four letters names nothing.
  assert.equal(namingHeading('expert', document), null);
  assert.equal(namingHeading('MoE', document), null);
});

test('the original is only the declared resource URL; citations and hosted artifact URLs establish no source origin', () => {
  assert.deepEqual(sourceOrigin({...l2,origin:{kind:'external',url:'https://www.youtube.com/watch?v=kuYAsz7zspQ&t=118s',basis:'declared'}}), { type: 'video', url: 'https://www.youtube.com/watch?v=kuYAsz7zspQ' });
  assert.deepEqual(sourceOrigin(doc('p','Paper',{origin:{kind:'external',url:'https://arxiv.org/abs/2203.15556',basis:'declared'}})),{type:'paper',url:'https://arxiv.org/abs/2203.15556'});
  assert.equal(sourceOrigin(doc('x', 'Citation only', { externalUrl: 'https://open.spotify.com/episode/1',origin:undefined })), null);
  assert.equal(sourceOrigin(doc('y', 'Local source')), null);
  assert.equal(sourceOrigin(doc(ticket.id,ticket.title,{...ticket,externalUrl:'https://arxiv.org/abs/2203.15556'})),null);
});

test('a concept page finds its synthesis by the `savoir-` convention; a source names the concepts it feeds', () => {
  assert.equal(synthesisOf('arithmetic-intensity', library)?.id, 'savoir-arithmetic-intensity');
  assert.equal(synthesisOf('tokenization', library), null);
  const concepts = knowledgeConcepts([cs336, mse, popeCourse]);
  assert.deepEqual(conceptsOfSource(l2, concepts).map(item => item.id), ['arithmetic-intensity', 'matmul-flops']);
  assert.deepEqual(conceptsOfSource(pope, concepts).map(item => item.id), ['rappels', 'tokenization']);
});

test('a synthesis opens its canonical concept rather than masquerading as an external source',()=>{
  assert.equal(synthesisHome(synthesis,library),'arithmetic-intensity');
  assert.equal(synthesisHome({...synthesis,conceptIds:[]},library),null);
  assert.equal(synthesisHome(l2,library),null);
  const replacement={...synthesis,id:'savoir-replacement',registeredAt:at(26)};
  assert.equal(synthesisHome(synthesis,[...library,replacement]),null,'Historical alternate pages remain readable in Documents');
});

test('the space model: syntheses apart, every learning document once, nothing from tickets', () => {
  const model = apprendreModel([cs336, mse, popeCourse], library);
  assert.deepEqual(model.syntheses.map(item => item.id), ['savoir-arithmetic-intensity']);
  assert.ok(!model.documents.some(item => item.id === 'atlas-ticket-page'));
  assert.equal(new Set(model.documents.map(item => item.id)).size, model.documents.length);
  // Either read may be missing: the other still gives what it can.
  assert.equal(apprendreModel(null, library).collections.length, 0);
  assert.equal(apprendreModel([cs336], null).collections[0].docs.length, 2);
});

test('the tree opens the branch of the current row, and a current page with children', () => {
  const nodes: TreeNode[] = [
    { id: 'g', label: 'Collections', variant: 'group', children: [
      { id: 'c', label: 'CS336', children: [
        { id: 'd1', label: 'Cours 1', to: '/1', load: { key: 'k', read: async () => [] } },
        { id: 'd2', label: 'Cours 2', to: '/2', current: 'page', children: [{ id: 's', label: 'Vérifier', current: 'location' }] },
      ] },
    ] },
    { id: 'i', label: 'Ressources isolées', variant: 'group', children: [{ id: 'x', label: 'Fiche' }] },
  ];
  assert.deepEqual(currentBranch(nodes).sort(), ['c', 'd2', 'g']);
  assert.deepEqual(currentBranch([{ id: 'a', label: 'A', to: '/a' }]), []);
});

test('Apprendre addresses: three tabs, a document in its collection, and every old address untouched', () => {
  assert.deepEqual(parseRoute('/apprendre'), { view: 'apprendre', tab: null, id: null, sub: null, query: '' });
  // #292: `/learn` is the Learn entry's English name; it opens the main Learning page like `/apprendre`.
  assert.deepEqual(parseRoute('/learn?observer=1'), { view: 'apprendre', tab: null, id: null, sub: null, query: '?observer=1' });
  assert.equal(parseRoute('/learn/x').view, 'missing');
  assert.deepEqual(parseRoute('/apprendre/sources/cs336/cs336-l2?question=e09'), { view: 'apprendre', tab: 'sources', id: 'cs336', sub: 'cs336-l2', query: '?question=e09' });
  assert.deepEqual(parseRoute('/apprendre/sources/cs336-l2-fiche'), { view: 'apprendre', tab: 'sources', id: 'cs336-l2-fiche', sub: null, query: '' });
  assert.deepEqual(parseRoute('/apprendre/savoir/arithmetic-intensity'), { view: 'apprendre', tab: 'savoir', id: 'arithmetic-intensity', sub: null, query: '' });
  assert.deepEqual(parseRoute('/apprendre/progres?axe=evals'), { view: 'apprendre', tab: 'progres', id: null, sub: null, query: '?axe=evals' });
  assert.equal(parseRoute('/apprendre/savoir/a/b').view, 'missing');
  assert.equal(parseRoute('/apprendre/autre').view, 'missing');
  assert.equal(parseRoute('/cours/cs336/cs336-l2').view, 'courses');
  assert.equal(parseRoute('/bibliotheque/x').view, 'library');
  assert.equal(parseRoute('/apprentissage').view, 'learning');
  assert.equal(paths.sources('cs336', 'cs336-l2', { question: 'e09' }, 's-c3'), '/apprendre/sources/cs336/cs336-l2?question=e09#s-c3');
  assert.equal(paths.sources(), '/apprendre/sources');
  assert.equal(paths.learn(), '/apprendre');
  assert.equal(paths.savoir('a b'), '/apprendre/savoir/a%20b');
  assert.equal(paths.progres(null, 'evals'), '/apprendre/progres?axe=evals');
});

test('a consolidated page defines its concept when no course lists it', () => {
  const pages = [
    { id: 'savoir-k8s', title: 'VM, nœud, pod, conteneur', summary: 'Qui contient qui.', conceptIds: ['k8s-vm-node-pod-container', 'other'] },
    { id: 'savoir-known', title: 'Ignored', summary: '', conceptIds: ['arithmetic-intensity'] },
  ];
  const added = synthesisConcepts(pages, new Set(['arithmetic-intensity']));
  assert.deepEqual(added.map(concept => [concept.id, concept.title, concept.courseIds.length]), [['k8s-vm-node-pod-container', 'VM, nœud, pod, conteneur', 0]]);
});
