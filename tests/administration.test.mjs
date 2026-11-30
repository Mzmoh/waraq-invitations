import {test} from 'node:test';import assert from 'node:assert/strict';
import {createApp} from '../server/index.mjs';import {bootstrapOwner} from '../server/owner-bootstrap.mjs';import {administrationScenario,ownerFixture} from './helpers/administration-scenario.mjs';
test('Owner username authentication and staff least privilege are enforced during active sessions',async()=>{
 const{server,db}=await createApp({database:':memory:',controlCenter:true,origin:'https://invite.waraq.example.test'});await new Promise(r=>server.listen(0,'127.0.0.1',r));const base='http://127.0.0.1:'+server.address().port;
 const call=async(path,method='GET',data,cookie='')=>{const r=await fetch(base+'/api'+path,{method,headers:{cookie,...(data?{'Content-Type':'application/json'}:{})},body:data?JSON.stringify(data):undefined});return{status:r.status,body:await r.json(),cookie:r.headers.getSetCookie().map(x=>x.split(';')[0]).join('; ')};};
 try{
 await bootstrapOwner(db,ownerFixture);await assert.rejects(()=>bootstrapOwner(db,ownerFixture));
 const customer=await call('/auth/register','POST',{email:'customer-rbac@example.test',password:'synthetic-customer-password'}),c=(p,m,d)=>call(p,m,d,customer.cookie);
 const inv=(await c('/invitations','POST',{templateId:'royal-navy-wax-seal',data:{title:'طلب اختبار الصلاحيات',startAt:'2035-01-01T12:00:00Z'}})).body.invitation;
 const request=(await c('/control/requests','POST',{invitationId:inv.id,days:7,note:'اختبار',termsAccepted:true})).body.id;
 assert.equal((await c('/control/invitations/'+inv.id+'/share')).status,404);
 const result=await administrationScenario(call,{customerCookie:customer.cookie,invitation:inv.id,request});
 const share=await c('/control/invitations/'+inv.id+'/share');assert.equal(share.status,200);assert.equal(share.body.url,'https://invite.waraq.example.test/i/'+inv.slug);assert.ok(!JSON.stringify(share.body).includes('pinHash'));assert.equal(share.body.templateDefinition.id,inv.templateId);
 const record=(await c('/invitations/'+inv.id)).body.invitation;assert.equal((await c('/invitations/'+inv.id,'PATCH',{expectedUpdatedAt:record.updatedAt,data:{...record.data,title:'تعديل غير معتمد'}})).status,200);assert.equal((await c('/control/invitations/'+inv.id+'/share')).body.data.title,'طلب اختبار الصلاحيات');
 db.prepare("UPDATE invitation_leases SET ends_at=? WHERE invitation=?").run(Date.now()-1,inv.id);assert.equal((await c('/control/invitations/'+inv.id+'/share')).status,404);assert.equal((await call('/public/'+inv.slug)).status,410);
 let lease=db.prepare('SELECT * FROM invitation_leases WHERE invitation=?').get(inv.id);const owner=(p,m,d)=>call(p,m,d,result.ownerCookie);
 assert.equal((await owner('/control/admin/leases/'+lease.id+'/extend','POST',{version:lease.version,days:7,reason:'تجديد اختباري'})).status,200);assert.equal((await c('/control/invitations/'+inv.id+'/share')).body.url,share.body.url);
 lease=db.prepare('SELECT * FROM invitation_leases WHERE id=?').get(lease.id);assert.equal((await owner('/control/admin/leases/'+lease.id+'/revoke','POST',{version:lease.version,reason:'تعطيل اختباري'})).status,200);assert.equal((await c('/control/invitations/'+inv.id+'/share')).status,404);assert.equal((await call('/public/'+inv.slug)).status,410);
 const renewal=(await c('/control/requests','POST',{invitationId:inv.id,days:7,note:'مراجعة جديدة',termsAccepted:true})).body;assert.equal((await owner('/control/admin/requests/'+renewal.id+'/approve','POST',{version:1,reviewed:true})).status,200);const renewed=await c('/control/invitations/'+inv.id+'/share');assert.equal(renewed.body.url,share.body.url);assert.equal(renewed.body.data.title,'تعديل غير معتمد');
 assert.equal(db.prepare('SELECT count(*) AS n FROM staff_invites').get().n,0);
 assert.ok(result.staffId);
 }finally{await new Promise(r=>{server.close(r);server.closeAllConnections();});}
});
test('Staff presets, one-use invitation rotation, expiry, session cancellation and admin login throttles',async()=>{
 const{server,db}=await createApp({database:':memory:',controlCenter:true});await bootstrapOwner(db,ownerFixture);await new Promise(r=>server.listen(0,'127.0.0.1',r));const base='http://127.0.0.1:'+server.address().port;
 const call=async(path,method='GET',data,cookie='')=>{const r=await fetch(base+'/api'+path,{method,headers:{cookie,...(data?{'Content-Type':'application/json'}:{})},body:data?JSON.stringify(data):undefined});return{status:r.status,body:await r.json(),cookie:r.headers.getSetCookie().map(x=>x.split(';')[0]).join('; ')};};
 try{const login=await call('/administration/login','POST',ownerFixture),o=(p,m,d)=>call(p,m,d,login.cookie),catalog=(await o('/administration/staff')).body;
 for(const role of ['designer','support','operations']){
  const username='preset.'+role,password='Synthetic-Preset!Passphrase-2026',created=await o('/administration/staff','POST',{username,email:role+'@example.test',name:'اختبار '+role,roleLabel:role,permissions:catalog.presets[role]});assert.equal(created.status,200);
  const first=created.body.invitation.token,id=created.body.id;
  let rotated=await o('/administration/staff/'+id+'/invite','POST',{version:1});assert.equal(rotated.status,200);assert.equal((await call('/administration/accept','POST',{token:first,password})).status,400);
  if(role==='designer'){db.prepare('UPDATE staff_invites SET expires=? WHERE user_id=?').run(Date.now()-1,id);assert.equal((await call('/administration/accept','POST',{token:rotated.body.invitation.token,password})).status,400);rotated=await o('/administration/staff/'+id+'/invite','POST',{version:2});assert.equal(rotated.status,200);}
  assert.equal((await call('/administration/accept','POST',{token:rotated.body.invitation.token,password})).status,200);const s=await call('/administration/login','POST',{username,password});assert.equal(s.status,200);
  for(const[view,permission]of [['accounts','accounts.read'],['invitations','invitations.read'],['requests','requests.read'],['leases','leases.read'],['templates','templates.read'],['settings','pricing.read'],['audit','audit.read'],['overview','reports.read']])assert.equal((await call('/control/admin/'+view,'GET',undefined,s.cookie)).status,catalog.presets[role].includes(permission)?200:403,role+' '+view);
  const row=(await o('/administration/staff')).body.items.find(r=>r.user_id===id);assert.equal((await o('/administration/staff/'+id+'/revoke','POST',{version:row.version})).status,200);assert.equal((await call('/control/admin/requests','GET',undefined,s.cookie)).status,401);
 }
 assert.equal((await o('/administration/staff','POST',{username:'illegal.staff',email:'illegal@example.test',name:'تصعيد',permissions:['owner.manage']})).status,422);
 for(let n=0;n<8;n++)assert.equal((await call('/administration/login','POST',{username:'missing.user',password:'not-a-real-password'})).status,401);
 assert.equal((await call('/administration/login','POST',{username:'missing.user',password:'not-a-real-password'})).status,429);
 }finally{await new Promise(r=>{server.close(r);server.closeAllConnections();});}
});
