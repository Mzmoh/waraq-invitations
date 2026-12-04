import {transaction} from './store.mjs';
import {localControl} from './control-local.mjs';
import {localAdministration} from './administration-local.mjs';

export function localDatabase(db) {
  return {
    persistAudio:true,
    ...localControl(db),
    ...localAdministration(db),
    readMany:statements=>statements.map(([sql,...args])=>db.prepare(sql).all(...args)),
    one:(sql,...args)=>db.prepare(sql).get(...args),
    all:(sql,...args)=>db.prepare(sql).all(...args),
    run:(sql,...args)=>db.prepare(sql).run(...args),
    batch:statements=>transaction(db,()=>statements.map(([sql,...args])=>db.prepare(sql).run(...args)))
  };
}
