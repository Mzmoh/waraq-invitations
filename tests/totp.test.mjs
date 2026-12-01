import{test}from'node:test';import assert from'node:assert/strict';import{randomBytes}from'node:crypto';import{generate}from'otplib';
import{createApp}from'../server/index.mjs';import{bootstrapOwner}from'../server/owner-bootstrap.mjs';import{ownerFixture}from'./helpers/administration-scenario.mjs';import{factorCrypto}from'../server/totp-crypto.mjs';
test('Owner TOTP login accepts a fresh standard code and rejects replay, partial sessions, expiry and guessing',async()=>{
 const{server,db}=await createApp({database:':memory:',controlCenter:true,totpKey:randomBytes(32).toString('base64')});await bootstrapOwner(db,ownerFixture);await new Promise(r=>server.listen(0,'127.0.0.1',r));const base='http://127.0.0.1:'+server.address().port;
 const call=async(path,method='GET',body,cookie='')=>{const r=await fetch(base+'/api'+path,{method,headers:{cookie,...(body?{'Content-Type':'application/json'}:{})},body:body?JSON.stringify(body):undefined});return{status:r.status,body:await r.json(),cookie:r.headers.getSetCookie().map(c=>c.split(';')[0]).join('; ')};};
 try{
  const login=await call('/administration/login','POST',ownerFixture),setup=await call('/administration/factor/setup','POST',{currentPassword:ownerFixture.password},login.cookie),secret=new URL(setup.body.uri).searchParams.get('secret');
  // A real accepted previous-window code lets the next current code be fresh
  // without installing a test clock or an application authentication bypass.
  const previous=await generate({secret,epoch:Math.floor(Date.now()/1000)-30});assert.equal((await call('/administration/factor/confirm','POST',{currentPassword:ownerFixture.password,code:previous},login.cookie)).status,200);
  const pending=await call('/administration/login','POST',ownerFixture);const code=await generate({secret}),verified=await call('/administration/factor/verify','POST',{code},pending.cookie);assert.equal(verified.status,200,JSON.stringify(verified.body));assert.equal((await call('/administration/staff','GET',undefined,verified.cookie)).status,200);
  const second=await call('/administration/login','POST',ownerFixture);assert.equal((await call('/administration/factor/verify','POST',{code},second.cookie)).status,401);
  assert.equal((await call('/auth/login','POST',{email:ownerFixture.email,password:ownerFixture.password})).status,401);
  db.prepare('UPDATE factor_challenges SET expires=?').run(Date.now()-1);assert.equal((await call('/administration/factor/verify','POST',{code},second.cookie)).status,401);
  const third=await call('/administration/login','POST',ownerFixture);for(let n=0;n<6;n++)assert.equal((await call('/administration/factor/verify','POST',{code:'invalid'},third.cookie)).status,401);assert.equal((await call('/administration/factor/verify','POST',{code},third.cookie)).status,429);
  assert.equal(db.prepare('SELECT max(attempts) AS n FROM factor_challenges').get().n,6);assert.equal((await call('/administration/staff','GET',undefined,third.cookie)).status,401);assert.equal((await call('/administration/staff','GET',undefined,verified.cookie)).status,200);
 }finally{await new Promise(r=>{server.close(r);server.closeAllConnections();});}
});
test('TOTP uses authenticated encryption with external key, account binding and standard verifier',async()=>{
 const crypto=factorCrypto(randomBytes(32).toString('base64')),secret=crypto.secret(),cipher=crypto.seal(secret,'synthetic-owner');assert.equal(crypto.open(cipher,'synthetic-owner'),secret);assert.ok(!cipher.includes(secret));assert.throws(()=>crypto.open(cipher,'other-owner'));assert.throws(()=>factorCrypto(randomBytes(32).toString('base64')).open(cipher,'synthetic-owner'));assert.throws(()=>factorCrypto().secret());const code=await generate({secret});const step=await crypto.verify(secret,code);assert.ok(Number.isInteger(step));assert.equal(await crypto.verify(secret,code,step),null);
});
test('Owner MFA setup is confirmed, pending login has no authority, recovery is atomic and sensitive changes revoke sessions',async()=>{
 const totpKey=randomBytes(32).toString('base64'),{server,db}=await createApp({database:':memory:',controlCenter:true,totpKey});await bootstrapOwner(db,ownerFixture);await new Promise(r=>server.listen(0,'127.0.0.1',r));const base='http://127.0.0.1:'+server.address().port;
 const call=async(path,method='GET',body,cookie='')=>{const r=await fetch(base+'/api'+path,{method,headers:{cookie,...(body?{'Content-Type':'application/json'}:{})},body:body?JSON.stringify(body):undefined});return{status:r.status,body:await r.json(),cookie:r.headers.getSetCookie().map(c=>c.split(';')[0]).join('; ')};};
 try{
 const customer=await call('/auth/register','POST',{email:'mfa-customer@example.test',password:'synthetic-customer-password'});assert.equal((await call('/administration/factor/setup','POST',{currentPassword:ownerFixture.password},customer.cookie)).status,403);
 const login=await call('/administration/login','POST',ownerFixture),owner=(p,m,b)=>call(p,m,b,login.cookie);
 assert.equal((await owner('/administration/factor/setup','POST',{currentPassword:'incorrect-password'})).status,401);
 const setup=await owner('/administration/factor/setup','POST',{currentPassword:ownerFixture.password});assert.equal(setup.status,200,JSON.stringify(setup.body));const secret=new URL(setup.body.uri).searchParams.get('secret');assert.equal((await owner('/administration/security')).body.twoFactor.enabled,false);
 const ciphertext=db.prepare('SELECT pending_ciphertext FROM owner_factors').get().pending_ciphertext;assert.ok(!ciphertext.includes(secret));const code=await generate({secret});
 const enabled=await owner('/administration/factor/confirm','POST',{currentPassword:ownerFixture.password,code});assert.equal(enabled.status,200,JSON.stringify(enabled.body));assert.equal(enabled.body.recoveryCodes.length,10);assert.equal((await owner('/me')).body.user,null);assert.equal(db.prepare('SELECT enabled FROM owner_factors').get().enabled,1);
 const recoveryCodes=enabled.body.recoveryCodes;assert.ok(!JSON.stringify(db.prepare('SELECT * FROM factor_recovery').all()).includes(recoveryCodes[0]));
 const first=await call('/administration/login','POST',ownerFixture);assert.equal(first.status,200);assert.equal(first.body.mfaRequired,true);assert.ok(first.cookie.includes('invite_mfa='));assert.ok(!first.cookie.includes('invite_session='));assert.equal((await call('/me','GET',undefined,first.cookie)).body.user,null);assert.equal((await call('/control/admin/overview','GET',undefined,first.cookie)).status,401);
 assert.equal((await call('/administration/factor/verify','POST',{code},first.cookie)).status,401,'Setup OTP cannot be reused at login');
 const race=await Promise.all([call('/administration/factor/verify','POST',{code:recoveryCodes[0],recovery:true},first.cookie),call('/administration/factor/verify','POST',{code:recoveryCodes[0],recovery:true},first.cookie)]);assert.deepEqual(race.map(r=>r.status).sort(),[200,401]);const session=race.find(r=>r.status===200).cookie;assert.equal((await call('/me','GET',undefined,session)).body.user.principal,'owner');
 assert.equal((await call('/administration/security','POST',{username:ownerFixture.username,currentPassword:ownerFixture.password,password:'Synthetic-New-Password!2026'},session)).status,401,'Password alone cannot change MFA-protected security');
 assert.equal((await call('/administration/security','GET',undefined,session)).body.twoFactor.recoverDeviceAvailable,true);
 const recovered=await call('/administration/factor/recover-device','POST',{currentPassword:ownerFixture.password},session);assert.equal(recovered.status,200,JSON.stringify(recovered.body));assert.equal((await call('/me','GET',undefined,session)).body.user,null);assert.equal(db.prepare('SELECT enabled FROM owner_factors').get().enabled,0);assert.equal(db.prepare('SELECT count(*) AS n FROM factor_recovery').get().n,0);
 }finally{await new Promise(r=>{server.close(r);server.closeAllConnections();});}
});
