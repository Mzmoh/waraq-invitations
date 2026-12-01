import{test}from'node:test';import assert from'node:assert/strict';import{DatabaseSync}from'node:sqlite';import{remoteDatabase}from'../worker/database.mjs';
test('Legacy Worker cannot downgrade enrolled owner/staff or grant old admins owner authority',async()=>{
 const sql=new DatabaseSync(':memory:'),db=remoteDatabase({prepare:statement=>({bind:(...args)=>({first:async()=>sql.prepare(statement).get(...args)??null})})});
 const old={id:'legacy',role:'admin'},owner={id:'owner',role:'admin'},staff={id:'staff',role:'creator'};
 try{assert.equal((await db.administrativeUser(old)).principal,'legacy-owner');sql.exec('CREATE TABLE admin_identities(user_id TEXT PRIMARY KEY,kind TEXT); INSERT INTO admin_identities VALUES(\'owner\',\'owner\'),(\'staff\',\'staff\');');assert.equal(await db.administrativeUser(owner),null);assert.equal(await db.administrativeUser(staff),null);assert.equal((await db.administrativeUser(old)).principal,'customer');assert.equal(await db.adminEnrolled(owner.id),true);assert.equal(await db.adminEnrolled(staff.id),true);assert.equal(await db.adminEnrolled(old.id),false);}finally{sql.close();}
});
