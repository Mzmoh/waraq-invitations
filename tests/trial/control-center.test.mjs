import{factorScenario}from'../helpers/totp-scenario.mjs';import{randomBytes}from'node:crypto';
import {administrationScenario,ownerFixture} from '../helpers/administration-scenario.mjs';import {hashPassword} from '../../server/auth.mjs';
import {test} from 'node:test';import assert from 'node:assert/strict';import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {trialDatabase,memoryStorage} from './helpers.mjs';import {createTrialHandler} from '../../server/trial/handler.mjs';
test('PostgreSQL Control Center: real migrations, lease authority and restrictive RLS',async t=>{
 const {pg,pool}=await trialDatabase(),storage=memoryStorage();
 try{
  await pg.exec("CREATE ROLE anon; CREATE ROLE authenticated;");
  await pg.exec(await readFile(new URL('../../supabase/migrations/0007_control_center.sql',import.meta.url),'utf8'));
  await pg.exec(await readFile(new URL('../../supabase/migrations/0008_builtin_template_versions.sql',import.meta.url),'utf8'));
  await pg.query('UPDATE waraq_private.control_policy SET enabled=1 WHERE id=1');
  const handler=createTrialHandler({pool,storage,env:{PUBLIC_ORIGIN:'https://control.test',WARAQ_TRIAL_ONLY:'true',COOKIE_SECURE:'true',WARAQ_CONTROL_CENTER:'true'},htmlLoader:async()=>'<html><head><title>Control</title></head></html>'});
  const call=async(path,method='GET',data,cookie='')=>{const r=await handler(new Request('https://control.test/api'+path,{method,headers:{cookie,...(data?{'Content-Type':'application/json'}:{})},body:data?JSON.stringify(data):undefined}));const raw=await r.text();return{status:r.status,body:r.headers.get('content-type')?.includes('json')?JSON.parse(raw):raw,cookie:r.headers.getSetCookie().map(x=>x.split(';')[0]).join('; ')};};
  const signup=async email=>{const r=await call('/auth/register','POST',{email,password:'control-isolated-test-password'});assert.equal(r.status,200,JSON.stringify(r.body));return r;};
  const owner=await signup('owner@control.test'),admin=await signup('admin@control.test'),other=await signup('other@control.test');await pg.query("UPDATE waraq_private.users SET role='admin' WHERE id=$1",[admin.body.user.id]);
  const o=(p,m,d)=>call(p,m,d,owner.cookie),a=(p,m,d)=>call(p,m,d,admin.cookie),b=(p,m,d)=>call(p,m,d,other.cookie);let inv,request,guest,asset,lease;
  await t.test('admin APIs enforce role and creator cannot self-publish',async()=>{
   assert.equal((await o('/control/admin/overview')).status,403);
   const tiny='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==';const r=await o('/invitations','POST',{templateId:'royal-navy-wax-seal',data:{title:'SQL snapshot',startAt:'2035-01-01T12:34:56Z',images:[{src:tiny}]},settings:{privacy:'pin',pin:'5842',rsvpEnabled:true,maxGuests:4}});assert.equal(r.status,200,JSON.stringify(r.body));inv=r.body.invitation;asset=inv.data.images[0].src;
   assert.equal((await o('/invitations/'+inv.id+'/publish','POST',{})).status,403);assert.equal((await call('/public/'+inv.slug)).status,404);assert.equal((await b('/control/invitations/'+inv.id)).status,404);
  });
  await t.test('pending snapshot is private and concurrent approval is a single atomic decision',async()=>{
   const r=await o('/control/requests','POST',{invitationId:inv.id,days:7,note:'طلب اختبار',termsAccepted:true});assert.equal(r.status,200,JSON.stringify(r.body));request=r.body;
   assert.equal((await b('/control/requests/'+request.id+'/cancel','POST',{version:1})).status,404);
   const competing=process.env.WARAQ_TEST_POSTGRES?4:2;
   const approvals=await Promise.all(Array.from({length:competing},()=>a('/control/admin/requests/'+request.id+'/approve','POST',{version:1,reviewed:true})));assert.deepEqual(approvals.map(x=>x.status).sort(),[200,...Array(competing-1).fill(409)],JSON.stringify(approvals));
   assert.equal(Number((await pg.query("SELECT count(*) AS n FROM admin_audit_events WHERE action='request_approved' AND target=$1",[request.id])).rows[0].n),1);
   assert.equal(Number((await pg.query('SELECT count(*) AS n FROM notifications WHERE recipient=$1 AND request_id=$2',[owner.body.user.id,request.id])).rows[0].n),1);
   const leases=await pg.query('SELECT * FROM waraq_private.invitation_leases');assert.equal(leases.rows.length,1);lease=leases.rows[0];assert.equal(Number(lease.ends_at)-Number(lease.starts_at),7*86400000);
   const compatibleShare=await o('/control/invitations/'+inv.id+'/share');assert.equal(compatibleShare.status,200,JSON.stringify(compatibleShare.body));assert.equal(compatibleShare.body.url,'https://control.test/i/'+inv.slug);assert.ok(!JSON.stringify(compatibleShare.body).includes('5842'));
   if(process.env.WARAQ_TEST_POSTGRES)console.log('WARAQ_APPROVAL_PROOF '+JSON.stringify({statuses:approvals.map(r=>r.status).sort(),leases:leases.rows.length,audit:Number((await pg.query("SELECT count(*) AS n FROM admin_audit_events WHERE action='request_approved' AND target=$1",[request.id])).rows[0].n),notifications:Number((await pg.query('SELECT count(*) AS n FROM notifications WHERE recipient=$1 AND request_id=$2',[owner.body.user.id,request.id])).rows[0].n)}));
   assert.equal((await call('/public/'+inv.slug)).status,401);const unlock=await call('/public/'+inv.slug+'/unlock','POST',{pin:'5842'});assert.equal(unlock.status,200,JSON.stringify(unlock.body));guest=unlock.cookie;
   assert.equal((await call(asset.replace('/api',''),'GET',undefined,guest)).status,200);assert.equal((await call('/public/'+inv.slug+'/rsvp','POST',{name:'SQL guest',attending:true,count:1},guest)).status,200);
  });
  await t.test('guest sees approved snapshot, expiry blocks PIN, media and RSVP without cron',async()=>{
   const r=await o('/invitations/'+inv.id,'PATCH',{expectedUpdatedAt:(await o('/invitations/'+inv.id)).body.invitation.updatedAt,data:{...inv.data,title:'Unapproved draft'}});assert.equal(r.status,200,JSON.stringify(r.body));assert.equal((await call('/public/'+inv.slug,'GET',undefined,guest)).body.invitation.data.title,'SQL snapshot');
   await pg.query('UPDATE waraq_private.invitation_leases SET starts_at=$1,ends_at=$2 WHERE id=$3',[Date.now()-6000,Date.now()-1,lease.id]);
   for(const[path,method,data]of [['/public/'+inv.slug,'GET'],['/public/'+inv.slug+'/unlock','POST',{pin:'5842'}],['/public/'+inv.slug+'/rsvp','POST',{name:'late',attending:true}], [asset.replace('/api',''),'GET']])assert.equal((await call(path,method,data,guest)).status,path.startsWith('/public/')?410:404,path);
   assert.equal((await o('/control/invitations/'+inv.id)).body.state,'expired');
  });
  await t.test('RLS itself denies approval and lease tampering even below the HTTP layer',async()=>{
   await pg.exec('BEGIN; SET LOCAL ROLE waraq_app');
   try{assert.equal((await pg.query('SELECT * FROM waraq_private.publication_requests')).rows.length,0);await assert.rejects(()=>pg.query("UPDATE waraq_private.invitation_leases SET ends_at=9999999999999"));}finally{await pg.exec('ROLLBACK');}
   assert.equal((await b('/control/admin/leases/'+lease.id+'/extend','POST',{days:1,version:1,reason:'bypass'})).status,403);
   const settings=(await a('/control/admin/settings')).body.settings;assert.equal((await a('/control/admin/settings','PATCH',{...settings,instagram:'https://instagram.com/waraq'})).status,200);
   assert.equal((await a('/control/admin/accounts')).body.items.length,3);assert.ok((await a('/control/admin/audit')).body.items.length>=2);
   assert.equal((await a('/control/admin/audit?q=missing-filter-result')).body.total,0);assert.equal((await a('/control/admin/audit?q=settings_updated')).body.total,1);assert.equal((await a('/control/admin/notifications?q=missing-filter-result')).body.total,0);assert.equal((await a('/control/admin/notifications?q='+encodeURIComponent('طلب'))).body.total,1);
   if(process.env.WARAQ_TEST_POSTGRES){const plans=[];for(const[label,sql,args]of [['accounts',"SELECT u.id,u.email,u.role,(SELECT count(*) FROM invitations i WHERE i.owner=u.id) AS invitation_count FROM users u WHERE u.email LIKE $1 ORDER BY u.email ASC LIMIT 20 OFFSET 0",['%control.test%']],['lease_metadata',"SELECT id,status,starts_at,ends_at,version FROM invitation_leases WHERE invitation=$1 AND status IN ('active','revoked') ORDER BY created_at DESC,id DESC LIMIT 1",[inv.id]]])plans.push({label,sql,plan:(await pg.query('EXPLAIN (ANALYZE,BUFFERS,FORMAT JSON) '+sql,args)).rows[0]['QUERY PLAN']});await mkdir('test-results/unslop',{recursive:true});await writeFile('test-results/unslop/postgres-plans.json',JSON.stringify({role:'local test administrator; structural plans, not an RLS latency benchmark',fixture:{users:3,invitations:1},plans},null,2));}
  });
 await t.test('owner/staff migration enforces immediate RBAC and revocation with the same real backend',async()=>{
  await pg.exec(await readFile(new URL('../../supabase/migrations/0009_owner_staff.sql',import.meta.url),'utf8'));
  const uid='owner-rbac-isolated';await pg.query("INSERT INTO users(id,email,password,role) VALUES($1,$2,$3,'admin')",[uid,ownerFixture.email,await hashPassword(ownerFixture.password)]);
  await pg.query("INSERT INTO admin_identities(user_id,username,kind,name,status,created_at) VALUES($1,$2,'owner','مالك اختبار','active',$3)",[uid,ownerFixture.username,Date.now()]);
  const customer=await signup('rbac-customer@control.test'),c=(p,m,d)=>call(p,m,d,customer.cookie);
  const invitation=(await c('/invitations','POST',{templateId:'royal-navy-wax-seal',data:{title:'PostgreSQL RBAC',startAt:'2035-01-01T12:00:00Z'}})).body.invitation;
  const request=(await c('/control/requests','POST',{invitationId:invitation.id,days:7,note:'isolated RBAC',termsAccepted:true})).body.id;
  const result=await administrationScenario(call,{customerCookie:customer.cookie,invitation:invitation.id,request});
  const share=await c('/control/invitations/'+invitation.id+'/share');assert.equal(share.status,200,JSON.stringify(share.body));assert.equal(share.body.url,'https://control.test/i/'+invitation.slug);
  await pg.query("INSERT INTO notifications(id,recipient,message,created_at) VALUES('rbac-private-notice',$1,'synthetic staff notification',$2)",[result.staffId,Date.now()]);
  const client=await pool.connect();try{await client.query('BEGIN');await client.query('SET LOCAL ROLE waraq_app');const{createHash}=await import('node:crypto');await client.query("SELECT set_config('waraq.session_hash',$1,true)",[createHash('sha256').update(result.staffCookie.split('=')[1]).digest('hex')]);
   assert.equal((await client.query("SELECT waraq_private.has_permission('requests.approve') AS allowed")).rows[0].allowed,false);assert.equal((await client.query("SELECT id FROM waraq_private.notifications WHERE id='rbac-private-notice'")).rows.length,0);
   await assert.rejects(()=>client.query("SELECT waraq_private.control_action('approve',$1,'{\"version\":1,\"reviewed\":true}')",[request]),/CONTROL_FORBIDDEN/);await client.query('ROLLBACK');
   await client.query('BEGIN');await client.query('SET LOCAL ROLE waraq_app');await client.query("SELECT set_config('waraq.session_hash',$1,true)",[createHash('sha256').update(result.staffCookie.split('=')[1]).digest('hex')]);await assert.rejects(()=>client.query("UPDATE waraq_private.staff_permissions SET permission='requests.approve' WHERE user_id=$1",[result.staffId]),/permission denied/);await client.query('ROLLBACK');
  }finally{client.release();}
  console.log('WARAQ_RBAC_PROOF '+JSON.stringify({independentPostgres:!!process.env.WARAQ_TEST_POSTGRES,permissionRevocation:true,parallelOwnerEdits:[200,409],staffApprovals:result.approvalStatuses,ownerOnly:true}));
  const{permissions}=await import('../../server/administration-policy.mjs'),{createHash}=await import('node:crypto');
  for(const permission of permissions){
   await pg.query('DELETE FROM staff_permissions WHERE user_id=$1',[result.staffId]);await pg.query('INSERT INTO staff_permissions VALUES($1,$2)',[result.staffId,permission]);
   const connection=await pool.connect();try{await connection.query('BEGIN');await connection.query('SET LOCAL ROLE waraq_app');await connection.query("SELECT set_config('waraq.session_hash',$1,true)",[createHash('sha256').update(result.staffCookie.split('=')[1]).digest('hex')]);const checks=(await connection.query('SELECT p, waraq_private.has_permission(p) AS allowed FROM unnest($1::text[]) p',[permissions])).rows;for(const check of checks)assert.equal(check.allowed,check.p===permission);await connection.query('ROLLBACK');}finally{connection.release();}
  }
  await pg.query('DELETE FROM staff_permissions WHERE user_id=$1',[result.staffId]);
 });
 await t.test('owner TOTP migration protects pending sessions, replay and recovery across independent PostgreSQL connections',async()=>{
  const{readdir}=await import('node:fs/promises');const migration=(await readdir(new URL('../../supabase/migrations',import.meta.url))).find(n=>n.endsWith('_owner_totp.sql'));await pg.exec(await readFile(new URL('../../supabase/migrations/'+migration,import.meta.url),'utf8'));
  const handler=createTrialHandler({pool,storage,env:{PUBLIC_ORIGIN:'https://control.test',WARAQ_TRIAL_ONLY:'true',COOKIE_SECURE:'true',WARAQ_CONTROL_CENTER:'true',WARAQ_TOTP_KEY:randomBytes(32).toString('base64')},htmlLoader:async()=>'<html></html>'});
  const mfaCall=async(path,method='GET',body,cookie='')=>{const r=await handler(new Request('https://control.test/api'+path,{method,headers:{cookie,...(body?{'Content-Type':'application/json'}:{})},body:body?JSON.stringify(body):undefined}));return{status:r.status,body:await r.json(),cookie:r.headers.getSetCookie().map(c=>c.split(';')[0]).join('; ')};};
  const proof=await factorScenario(mfaCall,{username:'owner.changed',password:'Isolated-New!Owner-Passphrase'},async()=>{
   const identity=(await pg.query("SELECT user_id,version FROM admin_identities WHERE username='owner.changed'")).rows[0],hash=randomBytes(32).toString('hex');await pg.query('INSERT INTO sessions VALUES($1,$2,$3)',[hash,identity.user_id,Date.now()+60000]);await pg.query('INSERT INTO admin_sessions VALUES($1,$2,$3)',[hash,identity.user_id,identity.version]);const connection=await pool.connect();try{await connection.query('BEGIN');await connection.query('SET LOCAL ROLE waraq_app');await connection.query("SELECT set_config('waraq.session_hash',$1,true)",[hash]);assert.equal((await connection.query('SELECT waraq_private.current_uid() AS uid')).rows[0].uid,null);await assert.rejects(()=>connection.query("SELECT waraq_private.admin_command('login',$1,$2::jsonb)",[identity.user_id,JSON.stringify({version:Number(identity.version),hash,expires:Date.now()+60000})]),/CONTROL_AUTH_REQUIRED/);await connection.query('ROLLBACK');await connection.query('BEGIN');await connection.query('SET LOCAL ROLE waraq_app');await assert.rejects(()=>connection.query("SELECT waraq_private.admin_command_without_mfa('login',$1,'{}')",[identity.user_id]),/permission denied/);await connection.query('ROLLBACK');}finally{connection.release();await pg.query('DELETE FROM sessions WHERE hash=$1',[hash]);}
  });console.log('WARAQ_TOTP_PROOF '+JSON.stringify({independentPostgres:!!process.env.WARAQ_TEST_POSTGRES,...proof,rawSessionWithoutFactorDenied:true,legacyCommandDenied:true}));
  const staffId=(await pg.query("SELECT user_id FROM admin_identities WHERE username='review.staff'")).rows[0].user_id;await pg.query("INSERT INTO staff_permissions VALUES($1,'invitations.manage')",[staffId]);const staff=await mfaCall('/administration/login','POST',{username:'review.staff',password:'Isolated-Staff!Passphrase-2026'}),target=(await pg.query('SELECT id FROM invitations ORDER BY id LIMIT 1')).rows[0].id;
  assert.equal((await mfaCall('/control/admin/invitations/'+target+'/archive','POST',{},staff.cookie)).status,200);const event=(await pg.query("SELECT actor,action FROM admin_audit_events WHERE target=$1 AND action='staff_archived'",[target])).rows;assert.equal(event.length,1);assert.equal(event[0].actor,staffId);
 });
 }finally{await pg.close();}
});
