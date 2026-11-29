// Local synthetic review environment only. Never run against a hosted database.
import {mkdirSync,existsSync,readFileSync,writeFileSync} from 'node:fs';
import {resolve,sep} from 'node:path';import{randomBytes}from'node:crypto';import{createApp}from'../server/index.mjs';
if(!process.argv.includes('--demo')||process.env.NODE_ENV==='production')throw Error('Use --demo in a non-production local environment.');
delete process.env.ADMIN_EMAIL;delete process.env.ADMIN_PASSWORD;
const local=resolve('.local'),dir=resolve(process.env.CONTROL_PREVIEW_DIR||'.local/control-center'),port=Number(process.env.CONTROL_PREVIEW_PORT||4317);
if(!dir.startsWith(local+sep)||!Number.isInteger(port)||port<1024||port>65535)throw Error('Preview must use a .local subdirectory and an unprivileged local port.');
mkdirSync(dir,{recursive:true});const file=resolve(dir,'preview-login.json');
const login=existsSync(file)?JSON.parse(readFileSync(file,'utf8')):{email:'owner@local.waraq.example.test',password:randomBytes(24).toString('base64url')};
const base='http://127.0.0.1:'+port;
const{server,db}=await createApp({database:resolve(dir,'synthetic-preview.sqlite'),origin:base,controlCenter:true,mail:{}});await new Promise(r=>server.listen(port,'127.0.0.1',r));
const call=async(path,method,data,cookie='')=>{const r=await fetch(base+'/api'+path,{method,headers:{cookie,'Content-Type':'application/json'},body:data?JSON.stringify(data):undefined});const b=await r.json();if(!r.ok)throw Error('Synthetic preview setup failed: '+r.status);return{body:b,cookie:r.headers.getSetCookie().map(c=>c.split(';')[0]).join('; ')};};
if(!db.prepare('SELECT id FROM users WHERE email=?').get(login.email)){
 const owner=await call('/auth/register','POST',login);db.prepare("UPDATE users SET role='admin' WHERE email=?").run(login.email);
 const customer=await call('/auth/register','POST',{email:'customer@local.waraq.example.test',password:randomBytes(24).toString('base64url')});
 for(const [index,title]of['حكاية ليلى وعمر','دعوة تخرّج مريم','أمسية من الورد'].entries()){
  const i=(await call('/invitations','POST',{templateId:['royal-navy-wax-seal','golden-diploma','blush-floral-envelope'][index],data:{title,startAt:'2035-10-21T15:34:37Z',timeZone:'Asia/Baghdad',place:'قاعة تجريبية — بيانات صناعية فقط'}},customer.cookie)).body.invitation;
  const request=(await call('/control/requests','POST',{invitationId:i.id,days:7,note:'طلب تجريبي للمراجعة المحلية فقط.',termsAccepted:true},customer.cookie)).body;
  if(index===0)await call('/control/admin/requests/'+request.id+'/approve','POST',{version:1,reviewed:true},owner.cookie);
 }
}
writeFileSync(file,JSON.stringify({...login,url:base+'/admin'},null,2),{mode:0o600});console.log('WARAQ Control Center synthetic preview: '+base+'/admin');console.log('Local generated review login: '+file);
for(const signal of['SIGINT','SIGTERM'])process.once(signal,()=>server.close());
