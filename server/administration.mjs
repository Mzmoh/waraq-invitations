import {ownerFactorService} from './totp-service.mjs';
import {randomUUID,randomBytes,createHash} from 'node:crypto';
import {permissions,presets,cleanUsername,cleanPermissions,strongPassword,isOwner} from './administration-policy.mjs';
import {fail,str,integer} from './validation.mjs';
const digest=value=>createHash('sha256').update(value).digest('hex');
export function administration(db,auth,options={}){
 const factors=ownerFactorService(db,auth,options);
 return async(req,res,path,body)=>{
  const method=req.method,ip=req.clientAddress||req.socket.remoteAddress||'local',hash=auth.sessionHash(req);
  if(!db.adminCommand)fail(503,'ADMINISTRATION_UNAVAILABLE','تحتاج هذه البيئة هجرة الإدارة المعتمدة.');
  if(path==='/api/administration/factor/verify'&&method==='POST')return factors.verifyLogin(req,res,body);
  if(path==='/api/administration/login'&&method==='POST'){
   await auth.limit('admin-login:ip|'+ip,12,900);const username=cleanUsername(body.username);await auth.limit('admin-login:user|'+username,8,900);
   const credential=await db.adminCredential(username),pass=typeof body.password==='string'&&body.password.length<=128?body.password:'';
   const valid=await auth.passwordMatches(pass,credential?.password||'0'.repeat(32)+'.'+'0'.repeat(128));
   if(!valid||!credential||credential.status!=='active')fail(401,'BAD_CREDENTIALS','تحقق من اسم المستخدم وكلمة المرور.');
   if(credential.kind==='owner'&&await factors.startLogin(req,res,credential))return{mfaRequired:true};
   await auth.administrativeSession(req,res,credential);return {ok:true,kind:credential.kind};
  }
  if(path==='/api/administration/accept'&&method==='POST'){
   await auth.limit('staff-accept|'+ip,10,900);const invite=str(body.token,100,32);strongPassword(body.password);
   return db.adminCommand('accept','',{inviteHash:digest(invite),password:await auth.hashPassword(body.password)},hash);
  }
  const user=await auth.user(req);if(!user)fail(401,'AUTH_REQUIRED','سجّل الدخول الإداري للمتابعة.');
  if(!isOwner(user))fail(403,'OWNER_ONLY','إدارة الموظفين والأمان متاحة لمالك المنصة فقط.');
  if(path==='/api/administration/staff'&&method==='GET')return {items:await db.staffList(hash),permissions,presets};
  if(path==='/api/administration/security'&&method==='GET')return {username:user.username||'',twoFactor:await factors.status(user,req)};
  if(path==='/api/administration/security'&&method==='POST'){
   await auth.limit('owner-security|'+user.id,6,900);const credential=await db.adminCredential(user.username||'');if(!credential||!await auth.passwordMatches(str(body.currentPassword,128,1),credential.password))fail(401,'REAUTH_REQUIRED','أعد إدخال كلمة المرور الحالية.');
   strongPassword(body.password);
   const values={username:cleanUsername(body.username),password:await auth.hashPassword(body.password)};if(await factors.sensitiveSecurity(user,req,res,body,credential,values))return{ok:true};
   const result=await db.adminCommand('security',user.id,{version:credential.version,...values},hash);await auth.logout(req,res);return result;
  }
  if(path.startsWith('/api/administration/factor/')&&method==='POST')return factors.route(user,req,res,path.split('/').at(-1),body);
  const [,,,,id,action]=path.split('/');
  if(id&&action==='activity'&&method==='GET')return {items:await db.staffActivity(str(id,100,1),hash)};
  const token=randomBytes(32).toString('base64url'),invite={inviteHash:digest(token),expires:Date.now()+86400000};
  if(path==='/api/administration/staff'&&method==='POST'){
   const email=str(body.email,254,3).toLowerCase();if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))fail(422,'INVALID_EMAIL','راجع البريد الإلكتروني.');
   const result=await db.adminCommand('create',randomUUID(),{username:cleanUsername(body.username),email,name:str(body.name,100,1),roleLabel:str(body.roleLabel||'',60),permissions:cleanPermissions(body.permissions),password:await auth.hashPassword(randomBytes(48).toString('base64url')),...invite},hash);
   return {...result,invitation:{token,expires:invite.expires}};
  }
  if(id&&['update','status','revoke','invite'].includes(action)&&method==='POST'){
   const version=integer(body.version,1,1000000),extra=action==='update'?{permissions:cleanPermissions(body.permissions),name:str(body.name,100,1),roleLabel:str(body.roleLabel||'',60)}:action==='status'?{status:body.status}:action==='invite'?invite:{};
   if(action==='status'&&!['active','suspended'].includes(body.status))fail(422,'INVALID_INPUT','حالة غير صالحة.');
   const result=await db.adminCommand(action,str(id,100,1),{version,...extra},hash);return action==='invite'?{...result,invitation:{token,expires:invite.expires}}:result;
  }
  fail(404,'NOT_FOUND','الإجراء غير متوفر.');
 };
}
