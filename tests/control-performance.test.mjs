import{test}from'node:test';import assert from'node:assert/strict';import{createApp}from'../server/index.mjs';
test('Control tables remain paged and use constant query counts with 400 synthetic invitations',async()=>{
 const{server,db}=await createApp({database:':memory:',controlCenter:true});await new Promise(r=>server.listen(0,'127.0.0.1',r));const base='http://127.0.0.1:'+server.address().port;
 try{const signup=await fetch(base+'/api/auth/register',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:'performance@control.example.test',password:'isolated-performance-password'})}),user=(await signup.json()).user,cookie=signup.headers.getSetCookie().map(c=>c.split(';')[0]).join('; ');db.prepare("UPDATE users SET role='admin' WHERE id=?").run(user.id);
  const insert=db.prepare('INSERT INTO invitations(id,owner,slug,templateId,data,settings,updatedAt) VALUES(?,?,?,?,?,?,?)');db.exec('BEGIN');for(let n=0;n<400;n++)insert.run('perf-'+n,user.id,'slug-'+n,'royal-navy-wax-seal',JSON.stringify({title:'دعوة صناعية '+n}),'{}',new Date(2026,0,1,0,0,n).toISOString());db.exec('COMMIT');
  const original=db.prepare.bind(db),queries=[];db.prepare=s=>{queries.push(s);return original(s);};
  const r=await fetch(base+'/api/control/admin/invitations',{headers:{cookie}}),text=await r.text(),data=JSON.parse(text);assert.equal(r.status,200);assert.equal(data.items.length,20);assert.equal(data.total,400);assert.ok(data.hasMore);assert.ok(Buffer.byteLength(text)<12000);assert.ok(queries.length<=7,'bounded SQL statement count: '+queries.length);assert.ok(!text.includes('snapshot'));assert.ok(!queries.some(s=>/SELECT i\.\*/.test(s)));
  console.log('Control page: '+queries.length+' SQL statements, '+Buffer.byteLength(text)+' bytes, 20/400 rows; loopback test, not a field-performance score.');
  // Identical titles must retain a unique tiebreaker between adjacent pages.
  db.prepare('UPDATE invitations SET data=?').run(JSON.stringify({title:'نفس الاسم'}));
  const pages=await Promise.all([1,2].map(async page=>(await(await fetch(base+'/api/control/admin/invitations?sort=name&page='+page,{headers:{cookie}})).json()).items.map(i=>i.id)));
  assert.equal(new Set(pages.flat()).size,40);assert.deepEqual(pages.flat(),[...pages.flat()].sort());
 }finally{await new Promise(r=>{server.close(r);server.closeAllConnections();});}
});
