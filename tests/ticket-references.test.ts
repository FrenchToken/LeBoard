import test from 'node:test';
import assert from 'node:assert/strict';
import {demoSnapshot} from '../server/demo';
import {extractTicketReferences,requestTicketReferences,artifactTicketText,courseTicketText} from '../server/ticket-references';
import {projectWork} from '../server/work-projection';
import {indexWork} from '../server/work-index';
import type {InputRequest} from '../shared/attention';
import type {ArtifactSummary,CourseView} from '../shared/artifacts';
const at='2026-10-27T10:00:00Z';
function fixture(){const workspace=demoSnapshot();workspace.sessions=[];workspace.threads=[];workspace.inputRequests=[];
 workspace.tickets=[1,2].map(n=>({...workspace.tickets[0],id:'github:'+n,repository:'org/atlas_app',number:n,url:`https://github.com/org/atlas_app/issues/${n}`,aliases:[]}));return workspace;}
const request=(text:string):InputRequest=>({id:'input:old',revision:1,contentHash:'unchanged',document:null,text,asker:{sessionId:'codex:11111111-1111-4111-8111-111111111111',attribution:'native'},askedAt:at,closed:null,answer:null,evidence:{source:'Original request',ref:'call',observedAt:at}} as InputRequest);

test('full and known short references and issue URLs link; numbers, branches and PR URLs do not',()=>{
 const w=fixture(),r=extractTicketReferences([{field:'text',text:'org/atlas_app#1, atlas_app#2; https://github.com/org/atlas_app/issues/1#issuecomment-7. Ignore #1, 2, codex/941-fix and https://github.com/org/atlas_app/pull/2.'}],w.tickets);
 assert.deepEqual(new Set(r.links.map(l=>l.ticketId)),new Set(['github:1','github:2']));assert.equal(r.links.length,3);assert.deepEqual(r.unresolved,[]);
 assert.ok(r.links.every(l=>l.field==='text'));
 assert.deepEqual(extractTicketReferences([{field:'text',text:'file.ts#1 unrelated#2'}],w.tickets).links,[]);
});
test('a short repository name is ambiguous even if only one repository has that issue number loaded',()=>{
 const w=fixture();w.tickets.push({...w.tickets[1],id:'github:other',repository:'other/atlas_app',url:'https://github.com/other/atlas_app/issues/2'});
 const r=extractTicketReferences([{field:'title',text:'atlas_app#1; org/atlas_app#1; unknown/repo#10'}],w.tickets);
 assert.equal(r.links.length,1);assert.equal(r.links[0].ticketId,'github:1');assert.deepEqual(r.unresolved.map(r=>r.reason),['ambiguous','missing']);
});
test('old open and answered requests acquire subject links without changing records, assignments or counts',()=>{
 const w=fixture(),open=request('Compare atlas_app#1 and org/atlas_app#2.'),answered={...request('Follow org/atlas_app#2.'),id:'input:answered',answer:{savedAt:at,text:'PRIVATE_ANSWER org/atlas_app#1'} as any};
 w.inputRequests=[open,answered];const before=JSON.stringify(w.inputRequests),work=projectWork(w,[],[],at),index=indexWork(work,w,[],[]);
 assert.equal(work.tickets[0].requests.length,1);assert.equal(work.tickets[1].requests.length,2);assert.equal(work.counts.openRequests,1);assert.equal(work.counts.activeAssignments,0);
 assert.equal(work.tickets[1].requests[1].status,'answered');assert.equal(JSON.stringify(w.inputRequests),before);
 const edge=index.index.relations.find(r=>r.from.id==='input:answered'&&r.to.kind==='ticket')!;assert.equal(edge.to.id,'github:2');assert.equal(edge.provenance[0].field,'text');
 assert.doesNotMatch(JSON.stringify(index),/PRIVATE_ANSWER/);
 assert.equal(requestTicketReferences({...open,closed:{at,by:'source-cancelled'}},w.tickets).links.length,0);
});
test('document title and context provenance survive; ambiguous references remain unresolved',()=>{
 const w=fixture(),r={...request('No ticket here'),document:{title:'Follow org/atlas_app#1',ask:'Trace the retry',context:[{type:'text',md:'Compare https://github.com/org/atlas_app/issues/2.'}]}} as InputRequest;
 const found=requestTicketReferences(r,w.tickets);assert.deepEqual(found.links.map(l=>l.field),['document.title','document.context[0].md']);
 w.tickets.push({...w.tickets[0],id:'github:other',repository:'other/atlas_app'});w.inputRequests=[request('atlas_app#1')];
 const index=indexWork(projectWork(w,[],[],at),w,[],[]);assert.equal(index.index.unresolved[0].reason,'ambiguous');assert.equal(index.index.unresolved[0].provenance.field,'text');
});
test('public artifact text and course text backfill links; hidden guidance, feedback blocks and attempts stay excluded',()=>{
 const w=fixture(),manifest={title:'A public page',summary:'No metadata ticket',questions:[{title:'Trace it',prompt:'Follow org/atlas_app#1',context:'Public context',reference:'PRIVATE_REFERENCE org/atlas_app#2',guidance:{solution:'PRIVATE_SOLUTION org/atlas_app#2'}}]} as any;
 const doc={schema:'master-board.document/1',lang:'en',lead:'Public lead',blocks:[{type:'text',id:'public',markdown:'See atlas_app#1.'},{type:'text',id:'gated',markdown:'PRIVATE_GATED org/atlas_app#2',requiresFeedbackFor:'q'},{type:'aid',id:'aid',questionId:'q',stage:'solution'}]} as any;
 const fields=artifactTicketText(manifest,doc);assert.doesNotMatch(JSON.stringify(fields),/PRIVATE_REFERENCE|PRIVATE_SOLUTION|PRIVATE_GATED/);
 assert.deepEqual(new Set(extractTicketReferences(fields,w.tickets).links.map(l=>l.ticketId)),new Set(['github:1']));
 const artifact={id:'page',...manifest,revision:'rev',links:[],conceptIds:[],creator:null,courseId:null,registeredAt:at} as ArtifactSummary;
 const course={id:'course',title:'Recovery',goal:'Fix org/atlas_app#2',summary:'Summary',concepts:[],sections:[],artifactIds:[],consolidation:null,revision:'course-rev',attempts:[{text:'PRIVATE_ATTEMPT org/atlas_app#1'}]} as unknown as CourseView;
 assert.equal(courseTicketText(course).some(f=>f.text.includes('PRIVATE_ATTEMPT')),false);
 const indexed=indexWork(projectWork(w,[],[],at),w,[artifact],[course],[{id:artifact.id,revision:'rev',fields,problems:[]}]);
 assert.equal(indexed.tickets[0].artifacts[0].id,'page');assert.equal(indexed.tickets[1].artifacts.length,0);assert.equal(indexed.tickets[1].courses[0].id,'course');assert.deepEqual(indexed.tickets[1].courses[0].viaArtifactIds,[]);
 const relation=indexed.index.relations.find(r=>r.from.kind==='course'&&r.to.kind==='ticket')!;assert.equal(relation.provenance[0].field,'goal');
 assert.doesNotMatch(JSON.stringify(indexed),/PRIVATE_ATTEMPT|PRIVATE_REFERENCE|PRIVATE_SOLUTION|PRIVATE_GATED/);
});
