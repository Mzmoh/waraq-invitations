import {localFactors} from './totp-local.mjs';
import {randomUUID} from 'node:crypto';
import {transaction} from './store.mjs';
import {fail} from './validation.mjs';
import {permissions,actionPermission,allowed,isOwner,cleanPermissions} from './administration-policy.mjs';
export function localAdministration(db){
 const one=(s,...a)=>db.prepare(s).get(...a),all=(s,...a)=>db.prepare(s).all(...a),run=(s,...a)=>db.prepare(s).run(...a);
 const identity=id=>one('SELECT * FROM admin_identities WHERE user_id=?',id);
 function profile(user,hash){
  const i=identity(user.id);
  if(!i)return {...user,principal:user.role==='admin'&&!one("SELECT 1 FROM admin_identities WHERE kind='owner'")?'legacy-owner':'customer',permissions:[]};
  if(one('SELECT enabled FROM owner_factors WHERE user_id=?',user.id)?.enabled&&!one('SELECT hash FROM factor_sessions WHERE hash=? AND generation=(SELECT generation FROM owner_factors WHERE user_id=?)',hash,user.id))return null;
  if(i.status!=='active'||!one('SELECT hash FROM admin_sessions WHERE hash=? AND user_id=? AND version=?',hash,user.id,i.version))return null;
  return {...user,principal:i.kind,username:i.username,name:i.name,permissions:i.kind==='owner'?permissions:all('SELECT permission FROM staff_permissions WHERE user_id=? ORDER BY permission',user.id).map(p=>p.permission)};
 }
 function actor(hash){const u=one('SELECT u.id,u.email,u.role FROM sessions s JOIN users u ON u.id=s.userId WHERE s.hash=? AND s.expires>?',hash,Date.now());return u?profile(u,hash):null;}
 function command(kind,target,b,hash){return transaction(db,()=>{
  const stamp=Date.now(),user=actor(hash),i=identity(target);
  const audit=(action,id,details={})=>run('INSERT INTO admin_audit_events VALUES(?,?,?,?,?,?,?)',randomUUID(),user.id,action,id,'',JSON.stringify(details),stamp);
  if(kind==='login'){
   if(one('SELECT enabled FROM owner_factors WHERE user_id=?',target)?.enabled)fail(401,'MFA_REQUIRED','أكمل العامل الثاني.');
   if(!i||i.status!=='active'||i.version!==b.version)fail(401,'BAD_CREDENTIALS','تعذّر تسجيل الدخول.');
   run('DELETE FROM sessions WHERE hash=?',hash);run('INSERT INTO sessions VALUES(?,?,?)',b.hash,target,b.expires);run('INSERT INTO admin_sessions VALUES(?,?,?)',b.hash,target,i.version);run('UPDATE admin_identities SET last_login=? WHERE user_id=?',stamp,target);return {ok:true};
  }
  if(kind==='accept'){
   const invitation=one('SELECT * FROM staff_invites WHERE hash=? AND expires>?',b.inviteHash,stamp);
   if(!invitation)fail(400,'TOKEN_INVALID','رابط الدعوة غير صالح أو منتهي.');
   const account=identity(invitation.user_id);if(account?.status!=='invited')fail(400,'TOKEN_INVALID','رابط الدعوة غير صالح أو منتهي.');
   run('UPDATE users SET password=? WHERE id=?',b.password,account.user_id);run("UPDATE admin_identities SET status='active',version=version+1 WHERE user_id=?",account.user_id);run('DELETE FROM staff_invites WHERE user_id=?',account.user_id);return {ok:true};
  }
  if(!user||!isOwner(user))fail(403,'OWNER_ONLY','هذا الإجراء لمالك المنصة فقط.');
  if(['create','update'].includes(kind))cleanPermissions(b.permissions);
  if(kind==='create'){
   if(one('SELECT 1 FROM users WHERE email=?',b.email)||one('SELECT 1 FROM admin_identities WHERE username=?',b.username))fail(409,'IDENTITY_IN_USE','اسم المستخدم أو البريد مستخدم.');
   run('INSERT INTO users(id,email,password) VALUES(?,?,?)',target,b.email,b.password);
   run("INSERT INTO admin_identities(user_id,username,kind,name,status,role_label,created_at) VALUES(?,?,'staff',?,'invited',?,?)",target,b.username,b.name,b.roleLabel,stamp);
   for(const p of b.permissions)run('INSERT INTO staff_permissions VALUES(?,?)',target,p);
   run('INSERT INTO staff_invites VALUES(?,?,?)',b.inviteHash,target,b.expires);audit('staff_created',target,{permissions:b.permissions});return {id:target};
  }
  if(kind==='security'){
   if(one('SELECT enabled FROM owner_factors WHERE user_id=?',target)?.enabled)fail(401,'MFA_REQUIRED','أعد التحقق بالعامل الثاني.');
   if(user.principal!=='owner'||target!==user.id||!i||i.version!==b.version)fail(409,'CONTROL_CONFLICT','أعد التحقق من هويتك.');
   if(one('SELECT 1 FROM admin_identities WHERE username=? AND user_id<>?',b.username,target))fail(409,'IDENTITY_IN_USE','اسم المستخدم مستخدم.');
   run('UPDATE admin_identities SET username=?,version=version+1 WHERE user_id=?',b.username,target);run('UPDATE users SET password=? WHERE id=?',b.password,target);run('DELETE FROM sessions WHERE userId=?',target);run('DELETE FROM account_tokens WHERE userId=?',target);audit('owner_security_changed',target);return {ok:true};
  }
  if(!i||i.kind!=='staff')fail(404,'NOT_FOUND','الموظف غير متوفر.');
  if(i.version!==b.version)fail(409,'CONTROL_CONFLICT','تغيّرت بيانات الموظف؛ أعد تحميلها.');
  if(kind==='update'){
   const before=all('SELECT permission FROM staff_permissions WHERE user_id=?',target).map(p=>p.permission);run('DELETE FROM staff_permissions WHERE user_id=?',target);for(const p of b.permissions)run('INSERT INTO staff_permissions VALUES(?,?)',target,p);
   run('UPDATE admin_identities SET name=?,role_label=?,version=version+1 WHERE user_id=?',b.name,b.roleLabel,target);audit('staff_permissions_changed',target,{before,after:b.permissions});
  }else if(kind==='status'){
   if(i.status==='invited')fail(409,'CONTROL_CONFLICT','لم يقبل الموظف دعوته بعد.');run('UPDATE admin_identities SET status=?,version=version+1 WHERE user_id=?',b.status,target);audit('staff_'+b.status,target);
  }else if(kind==='revoke'){run('UPDATE admin_identities SET version=version+1 WHERE user_id=?',target);audit('staff_sessions_revoked',target);}
  else if(kind==='invite'){if(i.status!=='invited')fail(409,'CONTROL_CONFLICT','الحساب مفعّل.');run('DELETE FROM staff_invites WHERE user_id=?',target);run('INSERT INTO staff_invites VALUES(?,?,?)',b.inviteHash,target,b.expires);run('UPDATE admin_identities SET version=version+1 WHERE user_id=?',target);audit('staff_invitation_rotated',target);}
  else fail(404,'NOT_FOUND','الإجراء غير متوفر.');
  run('DELETE FROM sessions WHERE userId=?',target);return {ok:true};
 });}
 return {
  ...localFactors(db,actor),
  administrativeKinds:()=>Object.fromEntries(all('SELECT user_id,kind FROM admin_identities').map(r=>[r.user_id,r.kind])),
  administrativeUser:profile,administrativeActor:actor,
  adminCredential:username=>one('SELECT i.*,u.password,u.email,u.role FROM admin_identities i JOIN users u ON u.id=i.user_id WHERE i.username=?',username),
  adminEnrolled:id=>!!identity(id),adminCommand:command,
  staffList:hash=>{if(!isOwner(actor(hash)))fail(403,'OWNER_ONLY','للمالك فقط.');return all("SELECT i.*,u.email FROM admin_identities i JOIN users u ON u.id=i.user_id WHERE kind='staff' ORDER BY created_at DESC,user_id").map(i=>({...i,permissions:all('SELECT permission FROM staff_permissions WHERE user_id=?',i.user_id).map(p=>p.permission)}));},
  staffActivity:(id,hash)=>{if(!isOwner(actor(hash)))fail(403,'OWNER_ONLY','للمالك فقط.');return all('SELECT id,action,target,reason,details,created_at FROM admin_audit_events WHERE actor=? ORDER BY created_at DESC,id DESC LIMIT 50',id);},
  requireAdministrativeAction:(id,hash,action)=>{const u=actor(hash);if(u?.id!==id||!allowed(u,actionPermission[action]))fail(403,'FORBIDDEN','لا تملك صلاحية هذا الإجراء.');run('UPDATE admin_identities SET last_activity=? WHERE user_id=?',Date.now(),id);}
 };
}
