import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement as h, Fragment } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { PrivateGroup, PrivateRows } from '../src/components/PrivateRows';
import { PrivateGuard } from '../src/lib/privacy';
import { I18nProvider } from '../src/i18n';
import { setPrivateWords, emptyPrivateWords } from '../shared/private-text';

const hidden='SyntheticRestricted',rows=[hidden+' one',hidden+' two','Public row',hidden+' three',hidden+' four'];
function render(fields:(s:string)=>unknown[],children:(s:string)=>ReturnType<typeof h>,extra:Record<string,unknown>={}){
 setPrivateWords({words:[hidden],phrases:[],allow:[]});
 try{return renderToStaticMarkup(h(I18nProvider,{children:h('ul',null,h(PrivateRows<string>,{items:rows,fields,children,as:'li',...extra}))}));}
 finally{setPrivateWords(emptyPrivateWords());}
}
const counts=(html:string)=>[...html.matchAll(/(\d+) private/g)].map(m=>Number(m[1]));

test('consecutive masked list rows merge around a visible row without exposing text or links',()=>{
 const html=render(s=>[s],s=>h('li',null,h('a',{href:`/synthetic/${s}`},s)));
 assert.deepEqual(counts(html),[2,2]);assert.doesNotMatch(html,/SyntheticRestricted/);assert.match(html,/Public row/);
});

test('guards wrapped by a parent list item and fragment merge in the parent PrivateRows',()=>{
 const html=render(()=>[],s=>h('li',null,h(Fragment,null,h(PrivateGuard,{fields:[s],children:h('a',{href:`/synthetic/${s}`},s)}))));
 assert.deepEqual(counts(html),[2,2]);assert.doesNotMatch(html,/SyntheticRestricted/);assert.match(html,/Public row/);
 assert.equal((html.match(/<li/g)??[]).length,3,'no empty private wrappers remain');
});

test('visible wrapper text remains a boundary; it is not swallowed by a private child',()=>{
 const html=render(()=>[],s=>h('li',null,'Public context',h(PrivateGuard,{fields:[s],children:h('a',{href:'/'},s)})));
 assert.equal((html.match(/Public context/g)??[]).length,5);assert.doesNotMatch(html,/SyntheticRestricted/);
});

test('wrapped private groups add their counts and atEnd keeps visible rows before the group',()=>{
 const html=render(()=>[],s=>s.startsWith(hidden)?h('li',null,h(PrivateGroup,{count:3})):h('li',null,s),{atEnd:true});
 assert.deepEqual(counts(html),[12]);assert.ok(html.indexOf('Public row')<html.indexOf('12 private'));
});
