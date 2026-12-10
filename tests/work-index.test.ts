import test from 'node:test';
import assert from 'node:assert/strict';
import {demoSnapshot} from '../server/demo';
import {projectWork} from '../server/work-projection';
import {indexWork,workEntityView} from '../server/work-index';
import type {ArtifactSummary,CourseView} from '../shared/artifacts';
const at='2026-10-27T10:00:00Z',author='claude:11111111-1111-4111-8111-111111111111';
function fixture(){
 const workspace=demoSnapshot(),a={...workspace.tickets[0],id:'github:A',repository:'org/repo',number:1,url:'https://github.com/org/repo/issues/1',aliases:['github:project-A']},b={...workspace.tickets[1],id:'github:B',repository:'org/repo',number:2,url:'https://github.com/org/repo/issues/2',aliases:[]};
 workspace.tickets=[a,b];workspace.sessions=[];workspace.inputRequests=[];workspace.threads=[];workspace.projects=[{id:'PVT_A',title:'Harness',number:4,url:'https://github.com/orgs/org/projects/4',statuses:[],available:true}];
 const artifact:ArtifactSummary={id:'explanation',title:'The retry path',kind:'explanation',summary:'An authored mechanism explanation.',revision:'rev-a',creator:{provider:'claude',nativeId:author.slice(7)},links:[{kind:'ticket',id:'github:project-A',label:'Ticket A',url:a.url},{kind:'project',id:'org/projects/4',label:'Harness',url:workspace.projects[0].url}],courseId:'recovery',conceptIds:[],registeredAt:at,externalUrl:null,stored:true,questionCount:0,readAt:null,pinned:false,position:null,warnings:[],format:'document'};
 const course={id:'recovery',title:'Recovery',revision:'course-v1',artifactIds:['explanation'],sections:[{id:'s',title:'Retry',summary:'',conceptIds:[],artifactIds:['explanation']}],concepts:[],consolidation:null} as unknown as CourseView;
 return {workspace,a,b,artifact,course,base:projectWork(workspace,[],[],at)};
}
test('ticket and project aliases normalize; reverse document, author and course links retain separate provenance',()=>{
 const f=fixture(),work=indexWork(f.base,f.workspace,[f.artifact],[f.course]);
 assert.equal(work.tickets[0].artifacts[0].id,'explanation');assert.equal(work.tickets[0].artifacts[0].author?.sessionId,author);
 assert.deepEqual(work.tickets[0].courses[0].viaArtifactIds,['explanation']);assert.equal(work.tickets[1].artifacts.length,0);
 assert.equal(work.sessions.find(s=>s.sessionId===author)!.artifacts[0].id,'explanation');assert.equal(work.sessions.find(s=>s.sessionId===author)!.tickets.length,0);
 const membership=work.index.relations.filter(r=>r.kind==='in-course');assert.equal(membership.length,1);assert.equal(membership[0].provenance.length,3);
 assert.ok(work.index.relations.some(r=>r.kind==='subject'&&r.to.id==='github-project:PVT_A'));
 assert.ok(!work.index.relations.some(r=>r.kind==='author'&&r.from.kind==='course'),'A document author is not automatically the course author');
 assert.ok(work.index.relations.filter(r=>r.from.kind==='artifact').every(r=>r.provenance.every(p=>p.attributedBy===null)));
 assert.equal(workEntityView(work,'course','recovery')!.tickets[0].ticket.id,f.a.id);
 assert.ok(workEntityView(work,'project','github-project:PVT_A')!.entities.some(e=>e.kind==='artifact'&&e.id==='explanation'));
});
test('conflicting ticket evidence and missing project names remain inspectable without an invented edge',()=>{
 const f=fixture();f.artifact.links=[{kind:'ticket',id:f.a.id,label:'Conflict',url:f.b.url!},{kind:'project',id:'unregistered-name',label:'Unknown project'}];
 const work=indexWork(f.base,f.workspace,[f.artifact],[f.course]);
 assert.deepEqual(work.index.unresolved.map(r=>r.reason),['conflicting','missing']);assert.equal(work.tickets[0].artifacts.length,0);assert.equal(work.tickets[1].artifacts.length,0);
 assert.equal(work.index.unresolved[0].provenance.field,'links[0]');assert.equal(work.index.unresolved[0].provenance.revision,'rev-a');
});
test('ambiguous short ticket names require a canonical reference; an exact issue URL disambiguates them',()=>{
 const f=fixture();f.workspace.tickets.push({...f.a,id:'github:other',repository:'another/repo',url:'https://github.com/another/repo/issues/1',aliases:[]});
 f.base=projectWork(f.workspace,[],[],at);f.artifact.links=[{kind:'ticket',id:'repo#1',label:'Ambiguous'}];
 assert.equal(indexWork(f.base,f.workspace,[f.artifact],[]).index.unresolved[0].reason,'ambiguous');
 f.artifact.links[0].url=f.a.url!;assert.equal(indexWork(f.base,f.workspace,[f.artifact],[]).tickets[0].artifacts.length,1);
 f.artifact.links[0].url=f.b.url!;assert.equal(indexWork(f.base,f.workspace,[f.artifact],[]).index.unresolved[0].reason,'conflicting');
});
test('rebuilding after a manifest revision removes old reverse links and never exports learner payloads',()=>{
 const f=fixture();Object.assign(f.artifact,{questions:[{guidance:{solution:'HIDDEN_SOLUTION_CANARY'}}],attempts:[{text:'PRIVATE_ATTEMPT_CANARY'}]});Object.assign(f.course,{attempts:[{text:'PRIVATE_COURSE_CANARY'}]});
 const first=indexWork(f.base,f.workspace,[f.artifact],[f.course]);assert.doesNotMatch(JSON.stringify(first),/HIDDEN_SOLUTION_CANARY|PRIVATE_ATTEMPT_CANARY|PRIVATE_COURSE_CANARY/);
 f.artifact={...f.artifact,revision:'rev-b',links:[{kind:'ticket',id:f.b.id,label:'Ticket B'}]};
 const next=indexWork(first,f.workspace,[f.artifact],[f.course]);assert.equal(next.tickets[0].artifacts.length,0);assert.equal(next.tickets[1].artifacts.length,1);
 assert.equal(next.tickets[1].courses[0].id,'recovery');assert.ok(next.index.relations.filter(r=>r.kind==='subject'&&r.to.kind==='ticket').every(r=>r.provenance[0].revision==='rev-b'));
});
test('unresolved question references appear in the same index without assigning their author',()=>{
 const f=fixture();f.workspace.inputRequests=[{id:'input:unresolved',revision:1,document:{title:'Trace it',ticket:{ticket:'missing/repo#77'}},asker:{sessionId:author},askedAt:at,evidence:{observedAt:at}} as any];
 const work=indexWork(projectWork(f.workspace,[],[],at),f.workspace,[],[]);
 assert.equal(work.index.unresolved[0].from.kind,'question');assert.equal(work.counts.activeAssignments,0);
});
test('course-qualified concept IDs resolve without merging equal short names from different courses',()=>{
 const f=fixture();f.course.concepts=[{id:'retry',title:'Retry mechanism',summary:'',parentId:null,relatedIds:[],prerequisiteIds:[],artifactIds:[]}];
 const second={...f.course,id:'other-recovery'};
 f.artifact.links=[{kind:'concept',id:'recovery.retry',label:'Retry'}];
 let work=indexWork(f.base,f.workspace,[f.artifact],[f.course,second]);
 assert.ok(work.index.relations.some(r=>r.kind==='subject'&&r.to.kind==='concept'&&r.to.id==='recovery.retry'));
 assert.equal(work.index.entities.filter(e=>e.kind==='concept').length,2);
 f.artifact.links=[{kind:'concept',id:'retry',label:'Ambiguous'}];work=indexWork(f.base,f.workspace,[f.artifact],[f.course,second]);
 assert.equal(work.index.unresolved[0].reason,'ambiguous');
});

test('course consolidation citations and declared source URLs connect resources without classifying them as orphaned',()=>{
 const f=fixture();f.artifact={...f.artifact,creator:null,links:[],courseId:null,origin:{kind:'external',url:'https://example.test/original',basis:'declared'}};
 f.course={...f.course,artifactIds:[],sections:[],concepts:[],consolidation:{at,note:'Consolidated from the original.',sources:['https://example.test/original']}};
 const work=indexWork(f.base,f.workspace,[f.artifact],[f.course]);
 assert.ok(work.index.relations.some(r=>r.from.kind==='course'&&r.to.id===f.artifact.id&&r.provenance[0].field==='consolidation.sources[0]'));
 assert.ok(!work.index.lint!.some(x=>x.kind==='orphan'&&x.entity.id===f.artifact.id));
});

test('knowledge lint keeps missing artifact and concept links without reporting external work links as broken',()=>{
 const f=fixture();f.artifact={...f.artifact,courseId:null,summary:'See outside/repo#10 for the work context.',links:[
  {kind:'ticket',id:'outside/repo#10',label:'External ticket'},
  {kind:'artifact',id:'missing-source',label:'Missing source'},
  {kind:'concept',id:'missing-concept',label:'Missing concept'},
  {kind:'project',id:'external-course',label:'Course resource awaiting reclassification'},
  {kind:'pull-request',id:'outside/repo#20',label:'External pull request'},
 ]};
 const work=indexWork(f.base,f.workspace,[f.artifact],[]);
 const broken=work.index.lint!.filter(item=>item.kind==='broken-reference');
 assert.deepEqual(broken.map(item=>item.reference).sort(),['missing-concept','missing-source']);
 const artifactIssue=broken.find(item=>item.reference==='missing-source')!;
 assert.equal(artifactIssue.provenance[0].field,'links[1]');assert.equal(artifactIssue.provenance[0].revision,f.artifact.revision);
 for(const kind of ['ticket','project','pull-request'])assert.ok(work.index.unresolved.some(item=>item.targetKind===kind));
 assert.ok(work.index.unresolved.some(item=>item.targetKind==='ticket'&&item.provenance.field==='summary'));
 assert.ok(work.index.unresolved.some(item=>item.targetKind==='project'&&item.reference==='external-course'),'Course-resource records remain available for Tutor reclassification');
});
