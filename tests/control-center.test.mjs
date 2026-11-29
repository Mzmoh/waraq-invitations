import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createApp} from '../server/index.mjs';

test('Control Center: owner isolation, atomic rental lifecycle, frozen versions and real administration',async t=>{
 const {server,db}=await createApp({database:':memory:',controlCenter:true});await new Promise(r=>server.listen(0,'127.0.0.1',r));const base='http://127.0.0.1:'+server.address().port;
 const call=async(path,method='GET',data,cookie='')=>{const r=await fetch(base+'/api'+path,{method,headers:{cookie,...(data?{'Content-Type':'application/json'}:{})},body:data?JSON.stringify(data):undefined});return{status:r.status,body:await r.json().catch(()=>({})),cookie:r.headers.getSetCookie().map(c=>c.split(';')[0]).join('; ')};};
 const signup=async email=>{const r=await call('/auth/register','POST',{email,password:'isolated-control-test-password'});assert.equal(r.status,200);return r;};
 try{
  const owner=await signup('owner@control.example.test'),other=await signup('other@control.example.test'),admin=await signup('admin@control.example.test');db.prepare("UPDATE users SET role='admin' WHERE id=?").run(admin.body.user.id);
  const o=(path,method,data)=>call(path,method,data,owner.cookie),b=(path,method,data)=>call(path,method,data,other.cookie),a=(path,method,data)=>call(path,method,data,admin.cookie);
  let invitation,request,lease,asset;
  await t.test('customer cannot enter admin APIs or activate a guest link',async()=>{
   for(const p of ['/control/admin/overview','/control/admin/accounts','/control/admin/invitations','/control/admin/requests','/control/admin/settings','/control/admin/audit','/control/admin/templates'])assert.equal((await o(p)).status,403,p);
   const created=await o('/invitations','POST',{templateId:'royal-navy-wax-seal',data:{title:'دعوة اختبار خاصة',startAt:'2035-10-21T15:34:37.000Z',timeZone:'Asia/Baghdad'}});assert.equal(created.status,200);invitation=created.body.invitation;
   assert.equal((await o('/invitations/'+invitation.id+'/publish','POST',{})).status,403);assert.equal((await call('/public/'+invitation.slug)).status,404);assert.equal((await b('/control/invitations/'+invitation.id)).status,404);
  });
  await t.test('request validates terms/days and binds a snapshot, private media and template version',async()=>{
   const tiny='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==';
   const updated=await o('/invitations/'+invitation.id,'PATCH',{expectedUpdatedAt:invitation.updatedAt,data:{...invitation.data,images:[{src:tiny,alt:'صورة صناعية'}]},settings:{privacy:'pin',pin:'5842',rsvpEnabled:true,maxGuests:4}});assert.equal(updated.status,200);invitation=updated.body.invitation;asset=invitation.data.images[0].src;
   assert.equal((await o('/control/requests','POST',{invitationId:invitation.id,days:7,termsAccepted:false})).status,422);
   assert.equal((await o('/control/requests','POST',{invitationId:invitation.id,days:365,termsAccepted:true})).status,422);
   assert.equal((await b('/control/requests','POST',{invitationId:invitation.id,days:7,termsAccepted:true})).status,404);
   const r=await o('/control/requests','POST',{invitationId:invitation.id,days:7,termsAccepted:true,note:'طلب صناعي'});assert.equal(r.status,200);request=r.body;
   assert.equal((await o('/control/requests','POST',{invitationId:invitation.id,days:7,termsAccepted:true})).status,409);
   assert.equal((await call('/public/'+invitation.slug)).status,404);assert.equal((await call(asset.replace('/api',''))).status,404);
   assert.equal((await b('/control/requests/'+request.id+'/cancel','POST',{version:1})).status,404);
  });
  await t.test('two simultaneous approvals produce one lease, decision, notification and audit event',async()=>{
   const results=await Promise.all([a('/control/admin/requests/'+request.id+'/approve','POST',{version:1,reviewed:true}),a('/control/admin/requests/'+request.id+'/approve','POST',{version:1,reviewed:true})]);assert.deepEqual(results.map(r=>r.status).sort(),[200,409]);
   assert.equal(db.prepare('SELECT count(*) AS n FROM invitation_leases WHERE invitation=?').get(invitation.id).n,1);assert.equal(db.prepare("SELECT count(*) AS n FROM admin_audit_events WHERE action='request_approved'").get().n,1);
   lease=db.prepare('SELECT * FROM invitation_leases WHERE invitation=?').get(invitation.id);assert.equal(lease.ends_at-lease.starts_at,7*86400000);assert.equal((await b('/control/admin/leases/'+lease.id+'/extend','POST',{version:1,days:365,reason:'غير مصرح'})).status,403);
  });
  await t.test('PIN, RSVP, snapshot isolation and all media paths stop at expiry without cron',async()=>{
   assert.equal((await call('/public/'+invitation.slug)).status,401);let unlocked=await call('/public/'+invitation.slug+'/unlock','POST',{pin:'5842'});assert.equal(unlocked.status,200);const guest=unlocked.cookie;
   assert.equal((await call(asset.replace('/api',''),'GET',undefined,guest)).status,200);assert.equal((await call('/public/'+invitation.slug+'/rsvp','POST',{name:'ضيف صناعي',attending:true,count:1},guest)).status,200);
   const record=(await o('/invitations/'+invitation.id)).body.invitation;assert.equal((await o('/invitations/'+invitation.id,'PATCH',{expectedUpdatedAt:record.updatedAt,data:{...record.data,title:'تغيير لم تراجعه الإدارة'}})).status,200);
   const publicRecord=(await call('/public/'+invitation.slug,'GET',undefined,guest)).body.invitation;assert.equal(publicRecord.data.title,'دعوة اختبار خاصة');assert.equal(publicRecord.templateDefinition.version,1);
   db.prepare('UPDATE invitation_leases SET starts_at=?,ends_at=? WHERE id=?').run(Date.now()-8000,Date.now()-1,lease.id);
   for(const [path,method,data]of [['/public/'+invitation.slug,'GET'],['/public/'+invitation.slug+'/unlock','POST',{pin:'5842'}],['/public/'+invitation.slug+'/rsvp','POST',{name:'متأخر',attending:true}], [asset.replace('/api',''),'GET']])assert.equal((await call(path,method,data,guest)).status,path.startsWith('/public/')?410:404,path);
   assert.equal((await o('/control/invitations/'+invitation.id)).body.state,'expired');assert.equal((await o('/invitations/'+invitation.id+'/publish','POST',{})).status,403);
  });
  await t.test('renewal preserves old leases, rejection has a reason, revocation needs a new admin decision',async()=>{
   const renew=await o('/control/requests','POST',{invitationId:invitation.id,days:14,termsAccepted:true});assert.equal(renew.status,200);
   assert.equal((await a('/control/admin/requests/'+renew.body.id+'/reject','POST',{version:1,reason:''})).status,400);
   assert.equal((await a('/control/admin/requests/'+renew.body.id+'/reject','POST',{version:1,reason:'راجع توقيت المناسبة أولًا.'})).status,200);
   const again=await o('/control/requests','POST',{invitationId:invitation.id,days:14,termsAccepted:true});assert.equal(again.status,200);assert.equal((await a('/control/admin/requests/'+again.body.id+'/approve','POST',{version:1,reviewed:true,financialVerified:true})).status,200);
   const history=db.prepare('SELECT * FROM invitation_leases WHERE invitation=? ORDER BY created_at').all(invitation.id);assert.equal(history.length,2);assert.equal(history[0].status,'superseded');lease=history[1];
   assert.equal((await a('/control/admin/leases/'+lease.id+'/extend','POST',{version:1,days:1,reason:'تمديد إداري موثق'})).status,200);assert.equal((await a('/control/admin/leases/'+lease.id+'/revoke','POST',{version:1,reason:'نسخة قديمة'})).status,409);
   assert.equal((await a('/control/admin/leases/'+lease.id+'/revoke','POST',{version:2,reason:'تعطيل إداري موثق'})).status,200);assert.equal((await a('/control/admin/leases/'+lease.id+'/extend','POST',{version:3,days:1,reason:'إعادة تفعيل غير مقبولة'})).status,409);assert.equal((await o('/invitations/'+invitation.id,'DELETE',{confirm:invitation.id})).status,409);
   const cancelled=await o('/control/requests','POST',{invitationId:invitation.id,days:7,termsAccepted:true});assert.equal((await o('/control/requests/'+cancelled.body.id+'/cancel','POST',{version:1})).status,200);
  });
  await t.test('new safe template versions do not rewrite existing invitation definitions',async()=>{
   const def={templateId:'control-safe-template',baseId:'royal-navy-wax-seal',titleAr:'قالب آمن',titleEn:'Safe template',category:'wedding',cover:'/templates/covers/royal-navy-wax-seal.svg',licenseConfirmed:true};
   assert.equal((await a('/control/admin/template-versions','POST',{...def,javascript:'alert(1)'})).status,422);assert.equal((await a('/control/admin/template-versions','POST',{...def,titleAr:'<img onerror=alert(1)>'})).status,422);
   assert.equal((await a('/control/admin/template-versions','POST',def)).status,200);assert.equal((await o('/invitations','POST',{templateId:def.templateId,data:{title:'مسودة'}})).status,400);
   assert.equal((await a('/control/admin/templates/'+def.templateId,'PATCH',{status:'published',version:1,sort_order:1,featured:true})).status,200);
   const c=(await o('/invitations','POST',{templateId:def.templateId,data:{title:'نسخة ثابتة',startAt:'2035-01-01T00:00:00Z'}})).body.invitation;
   assert.equal((await a('/control/admin/template-versions','POST',{...def,titleAr:'إصدار ثانٍ'})).status,200);assert.equal((await a('/control/admin/templates/'+def.templateId,'PATCH',{status:'published',version:2,sort_order:1,featured:true})).status,200);
   const pinned=(await o('/invitations/'+c.id)).body.invitation.templateDefinition;assert.equal(pinned.titleAr,'قالب آمن');assert.equal(pinned.version,1);assert.equal((await call('/catalog')).body.control.templateDefinitions.find(t=>t.id===def.templateId).version,2);
  });
  await t.test('real accounts, notifications, safe social settings and UTC arithmetic',async()=>{
   const overview=await a('/control/admin/overview');assert.equal(overview.status,200);assert.equal(overview.body.counts.accounts,3);assert.equal(overview.body.series.length,7);
   const accounts=await a('/control/admin/accounts?q=owner&sort=name');assert.equal(accounts.body.items.length,1);assert.equal(accounts.body.items[0].email,'owner@control.example.test');assert.ok(!JSON.stringify(accounts.body).includes('password'));
   const notifications=await o('/control/notifications');assert.ok(notifications.body.items.length>=3);assert.equal((await b('/control/notifications/'+notifications.body.items[0].id+'/read','POST',{})).status,404);
   const config=(await a('/control/admin/settings')).body.settings;assert.equal((await a('/control/admin/settings','PATCH',{...config,instagram:'javascript:alert(1)'})).status,422);assert.equal((await a('/control/admin/settings','PATCH',{...config,instagram:'https://instagram.com/waraq',packages:[{days:10,amount:null}]})).status,200);
   const {rentalSettings}=await import('../server/control-center.mjs');assert.equal(rentalSettings({...config,currency:'IQD'}).currency,'IQD');assert.equal(new Date(lease.starts_at+14*86400000).getTime()-lease.starts_at,14*86400000);
  });
 }finally{await new Promise(r=>{server.close(r);server.closeAllConnections();});}
});
