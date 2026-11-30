// New synthetic loopback-only review environment. Never opens the old preview DB.
import {mkdirSync,existsSync,readFileSync,writeFileSync} from 'node:fs';
import {resolve} from 'node:path';import {randomBytes} from 'node:crypto';
import {createApp} from '../server/index.mjs';import {bootstrapOwner} from '../server/owner-bootstrap.mjs';import {presets} from '../server/administration-policy.mjs';
if(!process.argv.includes('--demo')||process.env.NODE_ENV==='production')throw Error('Explicit --demo in a local non-production environment is required');
delete process.env.ADMIN_EMAIL;delete process.env.ADMIN_PASSWORD;
const dir=resolve('.local/owner-staff-preview'),port=4339,origin='http://127.0.0.1:'+port,file=resolve(dir,'review-credentials.json');mkdirSync(dir,{recursive:true});
const credentials=existsSync(file)?JSON.parse(readFileSync(file,'utf8')):{owner:{username:'owner.review',email:'owner@isolated.waraq.example.test',password:randomBytes(32).toString('base64url')},staff:{}};
const {server,db}=await createApp({database:resolve(dir,'synthetic.sqlite'),origin,shareOrigin:'https://invite.waraq.example.test',controlCenter:true,mail:{}});
if(!db.prepare("SELECT 1 FROM admin_identities WHERE kind='owner'").get())await bootstrapOwner(db,credentials.owner);
await new Promise(r=>server.listen(port,'127.0.0.1',r));
const call=async(path,data,cookie='')=>{const r=await fetch(origin+'/api'+path,{method:'POST',headers:{cookie,'Content-Type':'application/json'},body:JSON.stringify(data)}),body=await r.json();if(!r.ok)throw Error('Synthetic setup failed: '+r.status+' '+(body.code||''));return{body,cookie:r.headers.getSetCookie().map(c=>c.split(';')[0]).join('; ')};};
try{
const owner=(await call('/administration/login',credentials.owner)).cookie;
if(!db.prepare("SELECT 1 FROM users WHERE email='customer@isolated.waraq.example.test'").get()){
 const customer=await call('/auth/register',{email:'customer@isolated.waraq.example.test',password:randomBytes(32).toString('base64url')});
 for(const[index,templateId]of['royal-navy-wax-seal','golden-diploma','clouds-and-stars'].entries()){
  const invitation=(await call('/invitations',{templateId,data:{title:['ليلى وعمر — معاينة صناعية','تخرّج مريم — معاينة صناعية','بشرى مولود — معاينة صناعية'][index],startAt:'2035-10-21T15:34:37Z',timeZone:'Asia/Baghdad',place:'مكان تجريبي'},settings:{privacy:'public'}},customer.cookie)).body.invitation;
  const request=(await call('/control/requests',{invitationId:invitation.id,days:7,note:'بيانات صناعية للمراجعة المحلية فقط.',termsAccepted:true},customer.cookie)).body;
  if(index===0)await call('/control/admin/requests/'+request.id+'/approve',{version:1,reviewed:true},owner);
 }
}
for(const[role,permissions]of Object.entries(presets))if(!db.prepare('SELECT 1 FROM admin_identities WHERE username=?').get('demo.'+role)){
 const username='demo.'+role,password=randomBytes(32).toString('base64url');const created=(await call('/administration/staff',{username,email:role+'@isolated.waraq.example.test',name:'موظف تجريبي — '+role,roleLabel:role,permissions},owner)).body;
 await call('/administration/accept',{token:created.invitation.token,password});credentials.staff[role]={username,password};
}
writeFileSync(file,JSON.stringify({...credentials,url:origin+'/admin/login',fixture:'Synthetic local accounts only; QR .example.test links are not hosted'},null,2),{mode:0o600});
console.log('Synthetic owner/staff review: '+origin+'/admin/login');console.log('Generated local review credentials: '+file);console.log('QR demo URLs use reserved .example.test and are not publicly hosted.');
}catch(e){await new Promise(r=>server.close(r));throw e;}
for(const signal of ['SIGINT','SIGTERM'])process.once(signal,()=>server.close());
