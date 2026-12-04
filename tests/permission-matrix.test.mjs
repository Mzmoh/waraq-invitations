import{test}from'node:test';import assert from'node:assert/strict';import{createApp}from'../server/index.mjs';import{bootstrapOwner}from'../server/owner-bootstrap.mjs';import{ownerFixture}from'./helpers/administration-scenario.mjs';import{permissions}from'../server/administration-policy.mjs';
test('Every one of the 17 server permissions is deny-by-default and independent of browser/session claims',async()=>{
 const{server,db}=await createApp({database:':memory:',controlCenter:true});await bootstrapOwner(db,ownerFixture);await new Promise(r=>server.listen(0,'127.0.0.1',r));const base='http://127.0.0.1:'+server.address().port;
 const call=async(path,method='GET',body,cookie='')=>{const r=await fetch(base+'/api'+path,{method,headers:{cookie,...(body?{'Content-Type':'application/json'}:{})},body:body?JSON.stringify(body):undefined});return{status:r.status,body:await r.json(),cookie:r.headers.getSetCookie().map(c=>c.split(';')[0]).join('; ')};};
 const cases=[['accounts.read','accounts'],['invitations.read','invitations'],['invitations.manage','invitations/missing/archive','POST',{}],['requests.read','requests'],['requests.approve','requests/missing/approve','POST',{version:1,reviewed:true}],['requests.reject','requests/missing/reject','POST',{version:1,reason:'synthetic rejection'}],['leases.read','leases'],['leases.extend','leases/missing/extend','POST',{version:1,days:1,reason:'synthetic extension'}],['leases.revoke','leases/missing/revoke','POST',{version:1,reason:'synthetic revoke'}],['templates.read','templates'],['templates.create','template-versions','POST',{}],['templates.publish','templates/missing','PATCH',{}],['pricing.read','settings'],['pricing.update','settings','PATCH',{}],['notifications.read','notifications'],['audit.read','audit'],['reports.read','overview']];assert.deepEqual(new Set(cases.map(c=>c[0])),new Set(permissions));
 try{
 const owner=await call('/administration/login','POST',ownerFixture),created=await call('/administration/staff','POST',{username:'matrix.staff',email:'matrix@example.test',name:'موظف صناعي',permissions:[]},owner.cookie),password='Synthetic-Matrix!Staff2026';assert.equal(created.status,200);await call('/administration/accept','POST',{token:created.body.invitation.token,password});const staff=await call('/administration/login','POST',{username:'matrix.staff',password});assert.equal(staff.status,200);
 // Mutate the authoritative database while reusing the exact same session.
 // Each API must read fresh permissions, not a cached client claim.
 for(const permission of[null,...permissions]){
 db.prepare('DELETE FROM staff_permissions WHERE user_id=?').run(created.body.id);if(permission)db.prepare('INSERT INTO staff_permissions VALUES(?,?)').run(created.body.id,permission);
 for(const[required,path,method,body]of cases){const response=await call('/control/admin/'+path,method,body,staff.cookie);if(permission!==required)assert.equal(response.status,403,`${permission}: ${required}`);else assert.ok([200,404,422].includes(response.status),`${permission}: expected authorized validation/read, got ${response.status}`);}
 }
 for(const permission of permissions)db.prepare('INSERT OR IGNORE INTO staff_permissions VALUES(?,?)').run(created.body.id,permission);
 for(const path of['/administration/staff','/administration/security'])assert.equal((await call(path,'GET',undefined,staff.cookie)).status,403);
 assert.equal((await call('/administration/factor/setup','POST',{currentPassword:password},staff.cookie)).status,403);
 assert.equal((await call('/administration/staff','POST',{kind:'owner',username:'another.owner',permissions},staff.cookie)).status,403);
 }finally{await new Promise(r=>{server.close(r);server.closeAllConnections();});}
});
