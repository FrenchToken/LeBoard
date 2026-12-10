/** Explicit operator action. Dry-run by default; never replays an answer or a native tool call. */
import { parseArgs } from 'node:util';
import { join } from 'node:path';
import { mkdirSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { reconcileRoleInputIncidents } from '../server/managed-input-recovery';
import { PersonalRoleSchema } from '../server/personal-agent-runtime';
const {values}=parseArgs({options:{'data-dir':{type:'string'},home:{type:'string'},role:{type:'string'},apply:{type:'boolean',default:false}}});
if(!values['data-dir']||!values.home||!values.role)throw Error('Use --data-dir, --home and --role; --apply is explicit.');
const role=PersonalRoleSchema.parse(values.role),db=new DatabaseSync(join(values['data-dir'],'board.sqlite'),{readOnly:!values.apply});
try{
  const checked=await reconcileRoleInputIncidents(db,values.home,role);
  if(values.apply){
    const directory=join(values['data-dir'],'input-recovery');mkdirSync(directory,{recursive:true,mode:0o700});
    const previous=checked.filter(r=>r.status==='verified').map(r=>db.prepare('SELECT id,payload FROM input_delivery_incidents WHERE id=?').get(r.incidentId));
    writeFileSync(join(directory,randomUUID()+'.json'),JSON.stringify({at:new Date().toISOString(),role,checked,previous},null,2)+'\n',{mode:0o600,flag:'wx'});
  }
  console.log(JSON.stringify(values.apply?await reconcileRoleInputIncidents(db,values.home,role,true):checked));
}finally{db.close();}
