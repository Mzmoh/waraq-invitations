import{randomUUID}from'node:crypto';import{transaction}from'./store.mjs';import{fail}from'./validation.mjs';
export function localFactors(db,actor){
 const one=(s,...a)=>db.prepare(s).get(...a),run=(s,...a)=>db.prepare(s).run(...a),all=(s,...a)=>db.prepare(s).all(...a);
 const state=id=>one('SELECT * FROM owner_factors WHERE user_id=?',id);
 const clear=id=>{run('DELETE FROM sessions WHERE userId=?',id);run('DELETE FROM factor_challenges WHERE user_id=?',id);};
 const command=(kind,target,b,hash)=>transaction(db,()=>{
  const now=Date.now(),u=actor(hash),i=one('SELECT * FROM admin_identities WHERE user_id=?',target),f=state(target);
  const audit=(event,id)=>run('INSERT INTO admin_audit_events VALUES(?,?,?,?,?,?,?)',randomUUID(),id,event,id,'','{}',now);
  const recovery=(id,generation)=>{if(!Array.isArray(b.recoveryHashes)||b.recoveryHashes.length!==10||b.recoveryHashes.some(h=>!/^[a-f0-9]{64}$/.test(h)))fail(422,'INVALID_INPUT','رموز الاسترداد غير صالحة.');run('DELETE FROM factor_recovery WHERE user_id=?',id);for(const h of b.recoveryHashes)run('INSERT INTO factor_recovery VALUES(?,?,?)',id,h,generation);};
  const consume=(id,factor)=>{if(b.step!==undefined&&Number.isInteger(b.step)&&b.step>factor.last_step){run('UPDATE owner_factors SET last_step=? WHERE user_id=?',b.step,id);return 'totp';}if(b.recoveryHash&&run('DELETE FROM factor_recovery WHERE user_id=? AND hash=? AND generation=?',id,b.recoveryHash,factor.generation).changes)return 'recovery';fail(401,'MFA_INVALID','رمز التحقق غير صالح أو استُخدم سابقًا.');};
  if(kind==='challenge'){
   if(!i||i.kind!=='owner'||i.status!=='active'||i.version!==b.version||!f?.enabled||f.generation!==b.generation)fail(401,'MFA_INVALID','أعد تسجيل الدخول.');
   run('DELETE FROM factor_challenges WHERE user_id=?',target);run('INSERT INTO factor_challenges VALUES(?,?,?,?,?,0)',b.challengeHash,target,i.version,f.generation,b.expires);return {ok:true};
  }
  if(kind==='attempt'){
   const c=one('SELECT * FROM factor_challenges WHERE hash=? AND expires>? AND attempts<6',b.challengeHash,now);if(!c)fail(401,'MFA_INVALID','انتهت محاولة الدخول؛ سجّل الدخول مجددًا.');run('UPDATE factor_challenges SET attempts=attempts+1 WHERE hash=?',b.challengeHash);return {ok:true};
  }
  if(kind==='complete'){
   const c=one('SELECT * FROM factor_challenges WHERE hash=? AND expires>? AND attempts<=6',b.challengeHash,now),identity=c?one('SELECT * FROM admin_identities WHERE user_id=?',c.user_id):null,factor=c?state(c.user_id):null;
   if(!c||identity?.status!=='active'||identity.version!==c.identity_version||!factor?.enabled||factor.generation!==c.generation)fail(401,'MFA_INVALID','أعد تسجيل الدخول.');
   const method=consume(c.user_id,factor);run('DELETE FROM factor_challenges WHERE user_id=?',c.user_id);run('DELETE FROM sessions WHERE hash=?',hash);run('INSERT INTO sessions VALUES(?,?,?)',b.sessionHash,c.user_id,b.sessionExpires);run('INSERT INTO admin_sessions VALUES(?,?,?)',b.sessionHash,c.user_id,identity.version);run('INSERT INTO factor_sessions VALUES(?,?,?,?)',b.sessionHash,factor.generation,method,now);run('UPDATE admin_identities SET last_login=? WHERE user_id=?',now,c.user_id);audit('owner_mfa_login',c.user_id);return {ok:true};
  }
  if(u?.principal!=='owner'||u.id!==target)fail(403,'OWNER_ONLY','للـمالك فقط.');
  if(kind==='start'){
   if(f?.enabled)fail(409,'MFA_ENABLED','التحقق بخطوتين مفعّل بالفعل.');run('INSERT OR IGNORE INTO owner_factors(user_id) VALUES(?)',target);run('UPDATE owner_factors SET pending_ciphertext=?,pending_expires=?,pending_session=? WHERE user_id=?',b.ciphertext,b.expires,hash,target);return {ok:true};
  }
  if(kind==='enable'){
   if(!f||f.enabled||f.pending_session!==hash||f.pending_expires<=now||f.pending_ciphertext!==b.expectedPending||!Number.isInteger(b.step)||b.step<0)fail(409,'MFA_CONFLICT','أعد إعداد تطبيق المصادقة.');
   const generation=f.generation+1;run('UPDATE owner_factors SET enabled=1,secret_ciphertext=pending_ciphertext,pending_ciphertext=NULL,pending_expires=NULL,pending_session=NULL,last_step=?,generation=? WHERE user_id=?',b.step,generation,target);recovery(target,generation);clear(target);audit('owner_mfa_enabled',target);return {ok:true};
  }
  if(!f?.enabled||f.generation!==b.generation)fail(409,'MFA_CONFLICT','أعد التحقق من هويتك.');
  if(kind==='recover-device'){
   if(!one("SELECT hash FROM factor_sessions WHERE hash=? AND generation=? AND method='recovery' AND verified_at>?",hash,f.generation,now-300000))fail(403,'MFA_REAUTH_REQUIRED','تتطلب الاستعادة دخولًا حديثًا برمز استرداد.');
  }else consume(target,f);
  if(kind==='regenerate'){const generation=f.generation+1;recovery(target,generation);run('UPDATE owner_factors SET generation=? WHERE user_id=?',generation,target);clear(target);audit('owner_mfa_recovery_rotated',target);return {ok:true};}
  if(['disable','recover-device'].includes(kind)){run('UPDATE owner_factors SET enabled=0,secret_ciphertext=NULL,pending_ciphertext=NULL,pending_expires=NULL,pending_session=NULL,last_step=-1,generation=generation+1 WHERE user_id=?',target);run('DELETE FROM factor_recovery WHERE user_id=?',target);clear(target);audit(kind==='disable'?'owner_mfa_disabled':'owner_mfa_device_recovered',target);return {ok:true};}
  if(kind==='security'){
   if(i.version!==b.identityVersion)fail(409,'MFA_CONFLICT','أعد التحقق من هويتك.');if(one('SELECT 1 FROM admin_identities WHERE username=? AND user_id<>?',b.username,target))fail(409,'IDENTITY_IN_USE','اسم المستخدم مستخدم.');run('UPDATE users SET password=? WHERE id=?',b.password,target);run('UPDATE admin_identities SET username=?,version=version+1 WHERE user_id=?',b.username,target);run('DELETE FROM account_tokens WHERE userId=?',target);clear(target);audit('owner_security_changed',target);return {ok:true};
  }
  fail(404,'NOT_FOUND','الإجراء غير متاح.');
 });
 return{factorCancel:hash=>run('DELETE FROM factor_challenges WHERE hash=?',hash),factorRead:state,factorCommand:command,factorChallenge:hash=>one("SELECT c.*,f.secret_ciphertext,f.last_step FROM factor_challenges c JOIN owner_factors f ON f.user_id=c.user_id JOIN admin_identities i ON i.user_id=c.user_id WHERE c.hash=? AND c.expires>? AND c.attempts<=6 AND f.enabled=1 AND f.generation=c.generation AND i.version=c.identity_version AND i.status='active'",hash,Date.now()),factorStatus:(id,hash)=>({enabled:!!state(id)?.enabled,recoveryRemaining:Number(one('SELECT count(*) AS n FROM factor_recovery WHERE user_id=?',id).n),recoverDeviceAvailable:!!one("SELECT hash FROM factor_sessions WHERE hash=? AND method='recovery' AND verified_at>?",hash,Date.now()-300000)})};
}
