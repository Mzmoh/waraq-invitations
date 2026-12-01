import{factorCrypto,recoverySet,recoveryDigest}from'./totp-crypto.mjs';import{fail,str}from'./validation.mjs';
export function ownerFactorService(db,auth,{totpKey}={}){
 const crypto=factorCrypto(totpKey),read=id=>db.factorRead?.(id);
 const key=()=>{if(!crypto.available)fail(503,'MFA_KEY_UNAVAILABLE','يلزم إعداد مفتاح حماية التحقق بخطوتين خارج قاعدة البيانات.');};
 async function reauthenticate(user,body,req){await auth.limit('mfa-sensitive|'+user.id,6,900);const credential=await db.adminCredential(user.username||'');if(!credential||!await auth.passwordMatches(str(body.currentPassword,128,1),credential.password))fail(401,'REAUTH_REQUIRED','أعد إدخال كلمة المرور الحالية.');return credential;}
 async function proof(user,f,body){key();if(body.recovery===true){const hash=recoveryDigest(user.id,body.code);if(!hash)fail(401,'MFA_INVALID','رمز الاسترداد غير صالح.');return{recoveryHash:hash};}const step=await crypto.verify(crypto.open(f.secret_ciphertext,user.id),body.code,f.last_step);if(step===null)fail(401,'MFA_INVALID','الرمز غير صالح أو استُخدم سابقًا. انتظر الرمز التالي وتحقق من ساعة جهازك.');return{step};}
 return{
  read,
  async startLogin(req,res,credential){const f=await read(credential.user_id);if(!f?.enabled)return false;key();await auth.beginFactor(req,res,credential,f);return true;},
  async verifyLogin(req,res,body){
   await auth.limit('mfa-login-ip|'+(req.clientAddress||req.socket.remoteAddress||'local'),12,300);const challengeHash=auth.factorHash(req);await auth.limit('mfa-login-challenge|'+challengeHash,6,300);
   await db.factorCommand('attempt','',{challengeHash},auth.sessionHash(req));const c=await db.factorChallenge(challengeHash);if(!c)fail(401,'MFA_INVALID','انتهت محاولة الدخول؛ سجّل الدخول مجددًا.');key();const verified=await proof({id:c.user_id},c,body);await auth.finishFactor(req,res,verified);return{ok:true,kind:'owner'};
  },
  async status(user,req){return{...await db.factorStatus?.(user.id,auth.sessionHash(req))||{enabled:false,recoveryRemaining:0,recoverDeviceAvailable:false},keyAvailable:crypto.available};},
  async sensitiveSecurity(user,req,res,body,credential,values){const f=await read(user.id);if(!f?.enabled)return false;const verified=await proof(user,f,body);await db.factorCommand('security',user.id,{...values,...verified,generation:Number(f.generation),identityVersion:Number(credential.version)},auth.sessionHash(req));await auth.logout(req,res);return true;},
  async route(user,req,res,action,body){
   if(user.principal!=='owner')fail(403,'OWNER_ONLY','هذه الإعدادات لمالك المنصة فقط.');const hash=auth.sessionHash(req);await reauthenticate(user,body,req);key();const f=await read(user.id);
   if(action==='setup'){
    if(f?.enabled)fail(409,'MFA_ENABLED','التحقق بخطوتين مفعّل بالفعل.');const secret=crypto.secret();await db.factorCommand('start',user.id,{ciphertext:crypto.seal(secret,user.id),expires:Date.now()+600000},hash);return{uri:crypto.uri(user.username,secret),expiresIn:600};
   }
   if(action==='confirm'){
    if(!f||f.enabled||f.pending_session!==hash||Number(f.pending_expires)<=Date.now())fail(409,'MFA_CONFLICT','أعد إعداد تطبيق المصادقة.');const step=await crypto.verify(crypto.open(f.pending_ciphertext,user.id),body.code);if(step===null)fail(401,'MFA_INVALID','رمز التطبيق غير صحيح.');const recovery=recoverySet(user.id);await db.factorCommand('enable',user.id,{step,expectedPending:f.pending_ciphertext,recoveryHashes:recovery.hashes},hash);await auth.logout(req,res);return{ok:true,recoveryCodes:recovery.codes};
   }
   if(!['disable','regenerate','recover-device'].includes(action))fail(404,'NOT_FOUND','الإجراء غير متاح.');if(!f?.enabled)fail(409,'MFA_DISABLED','التحقق بخطوتين غير مفعّل.');
   const verified=action==='recover-device'?{}:await proof(user,f,body),recovery=action==='regenerate'?recoverySet(user.id):null;await db.factorCommand(action,user.id,{...verified,generation:Number(f.generation),...(recovery?{recoveryHashes:recovery.hashes}:{})},hash);await auth.logout(req,res);return{ok:true,...(recovery?{recoveryCodes:recovery.codes}:{})};
  }
 };
}
