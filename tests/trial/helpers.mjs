import {createRequire} from 'node:module';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {dirname,resolve} from 'node:path';
import {templates} from '../../public/templates/index.js';
export async function trialDatabase({performanceMigration=true}={}){
 if(process.env.WARAQ_TEST_POSTGRES){
  const url=new URL(process.env.WARAQ_TEST_POSTGRES);
  if(url.hostname!=='127.0.0.1'||!/^\/waraq_refinement_\d+$/.test(url.pathname))throw Error('Only a fresh, loopback refinement database is permitted');
  const {default:postgres}=await import('pg'),pool=new postgres.Pool({connectionString:url.href,max:12,options:'-c search_path=waraq_private,pg_catalog'}),client=await pool.connect();
  const pg={exec:sql=>client.query(sql),query:(sql,args)=>client.query(sql,args),close:async()=>{client.release();await pool.end();}};
  try{
  for(const name of ['0001_trial.sql',...(performanceMigration?['0004_performance.sql']:[]),'0005_responsive_media.sql','0006_report_pagination.sql'])await pg.exec(await readFile(new URL('../../supabase/migrations/'+name,import.meta.url),'utf8'));
  for(const c of new Set(templates.map(t=>t.category)))await pg.query('INSERT INTO categories VALUES($1,1)',[c]);
  for(const t of templates)await pg.query('INSERT INTO templates VALUES($1,$2,1)',[t.id,t.category]);
  const clients=await Promise.all(Array.from({length:4},()=>pool.connect()));
  try{const pids=await Promise.all(clients.map(c=>c.query('SELECT pg_backend_pid() AS pid')));const count=new Set(pids.map(r=>r.rows[0].pid)).size;if(count!==4)throw Error('Independent PostgreSQL connections were not established');console.log('Verified four independent PostgreSQL backend PIDs');console.log('WARAQ_CONNECTION_PROOF '+JSON.stringify({independentConnections:count}));}finally{clients.forEach(c=>c.release());}
  return {pg,pool};
  }catch(error){await pg.close();throw error;}
 }
 const require=createRequire(import.meta.url);
 const pkg=process.env.PGLITE_MODULE||'@electric-sql/pglite';
 const {PGlite}=require(pkg);
 // Installed packages enforce exports; use their public extension entry point.
 // A runtime-supplied absolute package directory needs its resolved sibling file.
 const extension=process.env.PGLITE_MODULE?resolve(dirname(require.resolve(pkg)),'contrib/pgcrypto.cjs'):pkg+'/contrib/pgcrypto';
 const {pgcrypto}=require(extension);
 const pg=new PGlite({extensions:{pgcrypto}});
 await pg.exec(await readFile(new URL('../../supabase/migrations/0001_trial.sql',import.meta.url),'utf8'));
 if(performanceMigration)await pg.exec(await readFile(new URL('../../supabase/migrations/0004_performance.sql',import.meta.url),'utf8'));
 await pg.exec(await readFile(new URL('../../supabase/migrations/0005_responsive_media.sql',import.meta.url),'utf8'));
 await pg.exec(await readFile(new URL('../../supabase/migrations/0006_report_pagination.sql',import.meta.url),'utf8'));
 await pg.query('SET search_path=waraq_private,pg_catalog');
 for(const c of new Set(templates.map(t=>t.category)))await pg.query('INSERT INTO categories VALUES($1,1)',[c]);
 for(const t of templates)await pg.query('INSERT INTO templates VALUES($1,$2,1)',[t.id,t.category]);
 let tail=Promise.resolve();
 const pool={async connect(){let release;const done=new Promise(r=>release=r);const prior=tail;tail=prior.then(()=>done);await prior;return {query:(sql,args)=>pg.query(sql,args),release};}};
 return {pg,pool};
}
export function memoryStorage(){
 const objects=new Map();return {objects,
 async put({id,owner,bytes}){const key=owner+'/'+id;if(objects.has(key))throw Error('Duplicate object');objects.set(key,new Uint8Array(bytes));return {key,size:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')};},
 async get(meta){const b=objects.get(meta.key);if(!b)throw Error('Missing object');return b;},
 async remove(keys){for(const k of keys)objects.delete(k);}
 };
}
