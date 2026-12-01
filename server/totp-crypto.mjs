import{randomBytes,createCipheriv,createDecipheriv,createHash}from'node:crypto';
import{generateSecret,generateURI,verify}from'otplib';
import{fail}from'./validation.mjs';
export const factorDigest=value=>createHash('sha256').update(value).digest('hex');
export function factorCrypto(value){
 const key=typeof value==='string'&&/^[A-Za-z0-9+/]{43}=$/.test(value)?Buffer.from(value,'base64'):null;
 const requireKey=()=>{if(!key||key.length!==32)fail(503,'MFA_KEY_UNAVAILABLE','مفتاح حماية التحقق بخطوتين غير متاح. تواصل مع مسؤول التشغيل.');};
 return{
  available:!!key&&key.length===32,
  secret:()=>{requireKey();return generateSecret();},
  uri:(username,secret)=>generateURI({issuer:'WARAQ',label:username,secret,algorithm:'sha1',digits:6,period:30}),
  seal:(secret,user)=>{requireKey();const iv=randomBytes(12),c=createCipheriv('aes-256-gcm',key,iv);c.setAAD(Buffer.from('WARAQ:TOTP:v1:'+user));const ciphertext=Buffer.concat([c.update(secret,'utf8'),c.final()]);return ['v1',iv.toString('base64url'),c.getAuthTag().toString('base64url'),ciphertext.toString('base64url')].join('.');},
  open:(sealed,user)=>{requireKey();try{const[v,iv,tag,body]=String(sealed).split('.');if(v!=='v1')throw Error();const c=createDecipheriv('aes-256-gcm',key,Buffer.from(iv,'base64url'));c.setAAD(Buffer.from('WARAQ:TOTP:v1:'+user));c.setAuthTag(Buffer.from(tag,'base64url'));return Buffer.concat([c.update(Buffer.from(body,'base64url')),c.final()]).toString('utf8');}catch{fail(503,'MFA_KEY_UNAVAILABLE','تعذّر فتح إعداد التحقق بخطوتين. يلزم استعادة المفتاح الصحيح.');}},
  verify:async(secret,code,lastStep=-1)=>{if(typeof code!=='string'||!/^\d{6}$/.test(code))return null;const r=await verify({secret,token:code,epochTolerance:[30,0],...(Number(lastStep)>=0?{afterTimeStep:Number(lastStep)}:{})});return r.valid?r.timeStep:null;}
 };
}
export function recoverySet(user){const codes=Array.from({length:10},()=>randomBytes(16).toString('hex').match(/.{4}/g).join('-'));return{codes,hashes:codes.map(c=>recoveryDigest(user,c))};}
export function recoveryDigest(user,value){if(typeof value!=='string'||!/^(?:[a-f0-9]{4}-){7}[a-f0-9]{4}$/i.test(value))return null;return factorDigest('WARAQ:recovery:'+user+':'+value.toLowerCase());}
