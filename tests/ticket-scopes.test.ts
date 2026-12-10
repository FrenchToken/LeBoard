import test from 'node:test';
import assert from 'node:assert/strict';
import {projectTicket,projectSlug,resolveScope,moveKey} from '../src/lib/tickets';
import type {Ticket,TicketProject} from '../shared/contracts';
const a:TicketProject={id:'org-project',number:4,title:'Org',url:'',statuses:['Backlog','En cours'],available:true};
const b:TicketProject={...a,id:'user-project',title:'User'};
test('one issue has independent project projections and ambiguous numeric links never pick an owner',()=>{
 const t={id:'github:issue',status:'Ouvert',projects:[{projectId:a.id,itemId:'a',status:'En cours'},{projectId:b.id,itemId:'b',status:'Backlog'}]} as Ticket;
 const pa=projectTicket(t,a)!,pb=projectTicket(t,b)!;
 assert.equal(pa.status,'En cours');assert.equal(pb.status,'Backlog');assert.notEqual(moveKey(pa),moveKey(pb));assert.equal(t.status,'Ouvert');
 assert.equal(projectSlug(a),'org-project');assert.equal(resolveScope('4',[a,b]).kind,'unknown');assert.equal(resolveScope('4',[a]).kind,'project');assert.equal(resolveScope('user-project',[a,b]).kind,'project');
});
