import {test} from 'node:test';import assert from 'node:assert/strict';import{createApp}from'../server/index.mjs';
test('Control notification and audit filters affect rows and totals with stable sorting',async()=>{
 const{server,db}=await createApp({database:':memory:',controlCenter:true});await new Promise(r=>server.listen(0,'127.0.0.1',r));const base='http://127.0.0.1:'+server.address().port;
 try{
  const signup=await fetch(base+'/api/auth/register',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:'filters@example.test',password:'synthetic-filter-password'})}),user=(await signup.json()).user,cookie=signup.headers.getSetCookie().map(c=>c.split(';')[0]).join('; ');db.prepare("UPDATE users SET role='admin' WHERE id=?").run(user.id);
  const notice=db.prepare('INSERT INTO notifications(id,recipient,request_id,message,created_at,read_at) VALUES(?,?,NULL,?,?,NULL)'),audit=db.prepare('INSERT INTO admin_audit_events(id,actor,action,target,reason,details,created_at) VALUES(?,?,?,?,?,?,?)');
  for(const[id,text,time]of[['b','رسالة اختبار',20],['a','رسالة اختبار',10],['c','مختلف',30]]){notice.run(id,user.id,text,time);audit.run(id,user.id,id==='c'?'lease_revoked':'request_approved','invitation-'+id,text,'{}',time);}
  const get=async path=>{const r=await fetch(base+'/api/control/admin/'+path,{headers:{cookie}});assert.equal(r.status,200);return r.json();};
  const n=await get('notifications?q='+encodeURIComponent('رسالة')+'&sort=name');assert.equal(n.total,2);assert.deepEqual(n.items.map(r=>r.id),['a','b']);assert.equal((await get('notifications?q=missing')).total,0);assert.deepEqual((await get('notifications?sort=oldest')).items.map(r=>r.id),['a','b','c']);
  const a=await get('audit?q=request_approved&sort=name');assert.equal(a.total,2);assert.deepEqual(a.items.map(r=>r.id),['a','b']);assert.equal((await get('audit?q=missing')).total,0);assert.equal((await get('audit?q='+encodeURIComponent('مختلف'))).total,1);assert.equal((await get('audit?q=filters%40example.test')).total,3);
 }finally{await new Promise(r=>{server.close(r);server.closeAllConnections();});}
});
