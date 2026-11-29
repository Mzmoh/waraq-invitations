import assert from 'node:assert/strict';
import {writeFile,mkdir} from 'node:fs/promises';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
const label=process.env.AUDIT_LABEL||'after',root=resolve(process.env.AUDIT_ROOT||'.'),dir='test-results/unslop/'+label;
const {createApp}=await import(pathToFileURL(resolve(root,'server/index.mjs'))),{server,db}=await createApp({database:':memory:',controlCenter:true});
await mkdir(dir,{recursive:true});await new Promise(r=>server.listen(0,'127.0.0.1',r));const base='http://127.0.0.1:'+server.address().port;
try{
 const signup=await fetch(base+'/api/auth/register',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:'sql@example.test',password:'synthetic-sql-password'})}),user=(await signup.json()).user,cookie=signup.headers.getSetCookie().map(c=>c.split(';')[0]).join('; ');db.prepare("UPDATE users SET role='admin' WHERE id=?").run(user.id);
 const insert=db.prepare('INSERT INTO invitations(id,owner,slug,templateId,data,settings,updatedAt) VALUES(?,?,?,?,?,?,?)');db.exec('BEGIN');for(let n=0;n<400;n++)insert.run('sql-'+String(n).padStart(4,'0'),user.id,'sql-slug-'+n,'royal-navy-wax-seal',JSON.stringify({title:'دعوة صناعية '+n}),'{}',new Date(2026,0,1,0,0,n).toISOString());db.exec('COMMIT');
 const original=db.prepare.bind(db),statements=new Map();let calls=[];
 db.prepare=sql=>{const statement=original(sql);return new Proxy(statement,{get(target,key){const method=Reflect.get(target,key,target);if(typeof method!=='function')return method;return(...args)=>{const start=performance.now();try{return Reflect.apply(method,target,args);}finally{if(['get','all','run'].includes(key)){calls.push({sql,ms:performance.now()-start});statements.set(sql,args);}}};}});};
 const results=[];for(let sample=-5;sample<50;sample++){calls=[];const start=performance.now(),r=await fetch(base+'/api/control/admin/invitations?sort=name',{headers:{cookie}}),text=await r.text(),data=JSON.parse(text);assert.equal(r.status,200);assert.equal(data.total,400);assert.equal(data.items.length,20);assert.equal(r.headers.get('cache-control'),'private, no-store');if(sample>=0)results.push({sample,apiMs:performance.now()-start,sqlMs:calls.reduce((s,c)=>s+c.ms,0),queries:calls.length,bytes:Buffer.byteLength(text)});}
 db.prepare=original;const plans=[];for(const[sql,args]of statements){if(!/^SELECT/i.test(sql))continue;plans.push({sql,plan:original('EXPLAIN QUERY PLAN '+sql).all(...args)});}
 await writeFile(dir+'/sql.json',JSON.stringify({label,node:process.version,environment:'Loopback SQLite, 400 synthetic rows, 5 warmups, 50 measured requests, same name sort; SQL execution excludes preparation and transport',results,plans},null,2));console.log(label,'50 API/SQL samples,',results[0].queries,'statements,',results[0].bytes,'bytes,',plans.length,'EXPLAIN plans');
}finally{await new Promise(r=>{server.close(r);server.closeAllConnections();});}
