import test from 'node:test';
import assert from 'node:assert/strict';
import {readLocale} from '../src/i18n/locale';
import {systemText} from '../src/i18n/system';

function stored(values:Record<string,string>,run:()=>void){
 const prior=Object.getOwnPropertyDescriptor(globalThis,'localStorage');
 Object.defineProperty(globalThis,'localStorage',{configurable:true,value:{getItem:(k:string)=>values[k]??null,setItem:(k:string,v:string)=>{values[k]=v}}});
 try{run()}finally{if(prior)Object.defineProperty(globalThis,'localStorage',prior);else Reflect.deleteProperty(globalThis,'localStorage')}
}

test('English is the default even when earlier board display preferences exist',()=>{
 const values={'master-board.usage.range':'14','master-board.theme':'dark'};
 stored(values,()=>{assert.equal(readLocale(),'en');assert.equal((values as Record<string,string>)['master-board.locale'],'en')});
});
test('an explicit French preference survives subsequent reads',()=>{
 stored({'master-board.locale':'fr'},()=>{assert.equal(readLocale(),'fr');assert.equal(readLocale(),'fr')});
});
test('board system text is localized while unknown source text and names stay intact',()=>{
 assert.equal(systemText('Connexion Claude Code à actualiser. Ouvre Claude Code puis réessaie.','en'),'Refresh the Claude Code login. Open Claude Code, then retry.');
 assert.equal(systemText('Compte','fr'),'Compte');assert.equal(systemText(null,'en'),null);
 assert.equal(systemText('constructor','en'),'constructor');assert.equal(systemText('Réparer mon application','en'),'Réparer mon application');
 assert.equal(systemText('« Projet familial » n’a pas pu être lu : déplacement indisponible.','en'),'“Projet familial” could not be read: moving is unavailable.');
});
