import {canonicalInvitationURL} from '../public/qr-url.js';
import {allowed,isOwner,requirePermission} from './administration-policy.mjs';
import {templates as builtinTemplates} from '../public/templates/index.js';
import {fail,str,integer,validateData} from './validation.mjs';
const absent=()=>fail(404,'NOT_FOUND','المحتوى غير متوفر.');
const categories=new Set(builtinTemplates.map(t=>t.category));
const plainTitle=v=>{const s=str(v,100,1);if(/[<>"`\u0000-\u001f]/.test(s))fail(422,'INVALID_INPUT','اسم القالب يجب أن يكون نصًا فقط.');return s;};
function social(value,hosts){if(!value)return '';let u;try{u=new URL(value);}catch{fail(422,'INVALID_INPUT','رابط التواصل غير صالح.');}if(u.protocol!=='https:'||u.username||u.password||!hosts.includes(u.hostname.toLowerCase()))fail(422,'INVALID_INPUT','استخدم رابط HTTPS رسميًا للخدمة.');return u.href;}
export function rentalSettings(body){
 if(!Array.isArray(body.packages)||!body.packages.length||body.packages.length>12)fail(422,'INVALID_INPUT','حدد من مدة إلى 12 مدة.');
 const packages=body.packages.map(p=>({days:integer(p.days,1,365),amount:p.amount===null?null:integer(p.amount,0,100000000)}));if(new Set(packages.map(p=>p.days)).size!==packages.length)fail(422,'INVALID_INPUT','المدد مكررة.');
 if(typeof body.currency!=='string'||!Intl.supportedValuesOf('currency').includes(body.currency))fail(422,'INVALID_INPUT','اختر رمز عملة معتمدًا.');
 return{packages,currency:body.currency,terms:str(body.terms,2000,10),instagram:social(body.instagram,['instagram.com','www.instagram.com']),tiktok:social(body.tiktok,['tiktok.com','www.tiktok.com']),whatsapp:social(body.whatsapp,['wa.me','api.whatsapp.com'])};
}
export function controlCenter(db,auth,{publicOrigin}={}){
 const {one,all}=db,enabled=async()=>!!await db.controlEnabled?.();
 const config=async()=>({...JSON.parse((await one("SELECT value FROM platform_settings WHERE key='rental'"))?.value||'{}'),enabled:await enabled(),shareOrigin:(()=>{try{return new URL(canonicalInvitationURL(new URL("/i/origin-check",publicOrigin).href)).origin;}catch{return null;}})()});
 const leaseState=(i,l)=>i.status==='archived'?'cancelled':!l?'private':l.status==='revoked'?'revoked':Number(l.ends_at)<=Date.now()?'expired':Number(l.starts_at)>Date.now()?'approved':'active';
 const state=async i=>{const l=await one("SELECT id,status,starts_at,ends_at,version FROM invitation_leases WHERE invitation=? AND status IN ('active','revoked') ORDER BY created_at DESC,id DESC LIMIT 1",i.id);return{state:leaseState(i,l),lease:l?{id:l.id,starts_at:Number(l.starts_at),ends_at:Number(l.ends_at),status:l.status,version:l.version}:null};};
 async function published(slug){
  if(db.controlPublished)return db.controlPublished(slug);
  const row=await one("SELECT i.id,i.slug,i.templateId,l.snapshot,l.pin_hash,l.ends_at FROM invitations i JOIN invitation_leases l ON l.invitation=i.id WHERE i.slug=? AND i.status='published' AND l.status='active' AND l.starts_at<=? AND l.ends_at>?",slug,Date.now(),Date.now());if(!row)return null;const snap=JSON.parse(row.snapshot);return{id:row.id,slug:row.slug,templateId:snap.templateId,data:JSON.stringify(snap.data),settings:JSON.stringify(snap.settings),pinHash:row.pin_hash,templateDefinition:snap.templateDefinition,leaseExpiresAt:Number(row.ends_at)};
 }
 async function canAsset(req,id){
  if(db.controlAssetAllowed)return !!await db.controlAssetAllowed(id);
  const rows=await all("SELECT i.id,i.slug,l.pin_hash,l.snapshot FROM request_assets a JOIN invitation_leases l ON l.request_id=a.request_id JOIN invitations i ON i.id=l.invitation WHERE a.asset_id=? AND i.status='published' AND l.status='active' AND l.starts_at<=? AND l.ends_at>?",id,Date.now(),Date.now());return rows.some(r=>JSON.parse(r.snapshot).settings.privacy!=='pin'||auth.hasGrant(req,{id:r.id,slug:r.slug,pinHash:r.pin_hash}));
 }
 async function unavailable(slug){if(db.controlPublicState)return db.controlPublicState(slug);const row=await one("SELECT i.status,l.status AS lease_status,l.ends_at FROM invitations i JOIN invitation_leases l ON l.invitation=i.id WHERE i.slug=? ORDER BY CASE WHEN l.status='active' THEN 0 ELSE 1 END,l.created_at DESC,l.id DESC LIMIT 1",slug);return !row?null:row.status==='archived'||row.lease_status==='revoked'?'revoked':Number(row.ends_at)<=Date.now()?'expired':null;}
 const cleanRequest=r=>{if(!r)return r;const {pin_hash,...safe}=r;return{...safe,snapshot:JSON.parse(r.snapshot)};};
 function decorate(i,l){return{id:i.id,email:i.email,title:i.title,template_id:i.templateId,state:leaseState(i,l),lease_id:l?.id,lease_version:l?.version,ends_at:l?Number(l.ends_at):null};}
 async function route(req,res,path,body){
  if(path==='/api/control/config'&&req.method==='GET')return await enabled()?config():{enabled:false};
  if(!await enabled())absent();
  const user=await auth.user(req);if(!user)fail(401,'AUTH_REQUIRED','سجل الدخول للمتابعة.');
  const url=new URL(req.url,'http://localhost'),pieces=path.split('/').filter(Boolean).slice(2),admin=pieces[0]==='admin';if(admin&&!isOwner(user)&&user.principal!=='staff')fail(403,'FORBIDDEN','هذه الصفحة للإدارة.');
  const [base,id,action]=admin?pieces.slice(1):pieces,method=req.method;
  if(!admin&&user.principal==='staff')fail(403,'FORBIDDEN','حساب الموظف يستخدم واجهات الإدارة المصرح بها فقط.');
  if(admin){const permission=method==='GET'?{overview:'reports.read',accounts:'accounts.read',invitations:'invitations.read',requests:'requests.read',leases:'leases.read',templates:'templates.read',notifications:'notifications.read',settings:'pricing.read',audit:'audit.read'}[base]:base==='requests'?{approve:'requests.approve',reject:'requests.reject'}[action]:base==='leases'?{extend:'leases.extend',revoke:'leases.revoke'}[action]:base==='invitations'&&action==='archive'?'invitations.manage':base==='templates'?'templates.publish':base==='template-versions'?'templates.create':base==='settings'?'pricing.update':base==='notifications'&&action==='read'?'notifications.read':null;if(!permission)absent();requirePermission(user,permission);}
  if(admin&&base==='invitations'&&id&&action==='archive'&&method==='POST')return db.controlAction('invitation_manage',id,{},user);

  const page=integer(Number(url.searchParams.get('page')||1),1,100000),limit=20,offset=(page-1)*limit,q=str(url.searchParams.get('q')||'',100),sort=url.searchParams.get('sort')||'newest';if(!['newest','oldest','name'].includes(sort))fail(422,'INVALID_INPUT','الترتيب غير صالح.');
  const own=admin?'1=1':'i.owner=?',ownArgs=admin?[]:[user.id],requestOwn=admin?'1=1':'r.owner=?',order=sort==='oldest'?'ASC':'DESC';
  const statusFilter=url.searchParams.get('status')||'all';if(base==='requests'&&!['all','pending','approved','rejected','cancelled'].includes(statusFilter))fail(422,'INVALID_INPUT','حالة الطلب غير صالحة.');
  const paging=(items,total)=>({items,total:Number(total),page,hasMore:offset+items.length<Number(total)});
  if(admin&&base==='leases'&&method==='GET'){const where=' WHERE l.snapshot LIKE ?',args=['%'+q+'%'];const rows=await all("SELECT l.id AS lease_id,l.invitation,l.status,l.starts_at,l.ends_at,l.version AS lease_version,json_extract(l.snapshot,'$.data.title') AS title FROM invitation_leases l"+where+' ORDER BY '+(sort==='name'?"json_extract(l.snapshot,'$.data.title') ASC,l.id ASC":'l.created_at '+order+',l.id '+order)+' LIMIT ? OFFSET ?',...args,limit,offset);return paging(rows,(await one('SELECT count(*) AS n FROM invitation_leases l'+where,...args)).n);}
  if(base==='overview'&&method==='GET'){
   if(admin&&db.administrativeOverview){const overview=await db.administrativeOverview();if(overview)return overview;}
   const inviteCount=Number((await one('SELECT count(*) AS n FROM invitations i WHERE '+own,...ownArgs)).n),counts={accounts:admin?Number((await one('SELECT count(*) AS n FROM users')).n):undefined,active:0,expired:0,pending:Number((await one("SELECT count(*) AS n FROM publication_requests r WHERE "+requestOwn+" AND status='pending'",...ownArgs)).n)};
   // Fixed-size aggregate queries; no invitation data or media is loaded for statistics.
   const grouped=await all("SELECT CASE WHEN l.ends_at>? THEN 'active' ELSE 'expired' END AS state,count(*) AS n FROM invitation_leases l JOIN invitations i ON i.id=l.invitation WHERE "+own+" AND i.status='published' AND l.status='active' GROUP BY CASE WHEN l.ends_at>? THEN 'active' ELSE 'expired' END",Date.now(),...ownArgs,Date.now());for(const g of grouped)counts[g.state]=Number(g.n);
   counts.invitations=inviteCount;
   const cutoff=Date.now()-7*86400000,requests=await all('SELECT r.created_at-(r.created_at%86400000) AS day_start,count(*) AS n FROM publication_requests r WHERE '+requestOwn+' AND r.created_at>=? GROUP BY r.created_at-(r.created_at%86400000)',...ownArgs,cutoff),series=Array.from({length:7},(_,n)=>{const start=new Date();start.setUTCHours(0,0,0,0);start.setUTCDate(start.getUTCDate()-6+n);const lo=start.getTime();return{day:start.toISOString().slice(5,10),count:Number(requests.find(r=>Number(r.day_start)===lo)?.n||0)};});
   const recent=await all("SELECT r.id,r.invitation,r.status,r.days,json_extract(r.snapshot,'$.data.title') AS title FROM publication_requests r WHERE "+requestOwn+' ORDER BY r.created_at DESC,r.id DESC LIMIT 5',...ownArgs);return{counts,series,recent:admin&&!allowed(user,'requests.read')?[]:recent};
  }
  if(base==='accounts'&&admin&&method==='GET'){
   const where=' WHERE u.email LIKE ?',args=['%'+q+'%'];const rows=await all('SELECT u.id,u.email,u.role,(SELECT count(*) FROM invitations i WHERE i.owner=u.id) AS invitation_count FROM users u'+where+' ORDER BY '+('u.email '+(sort==='oldest'?'DESC':'ASC'))+' LIMIT ? OFFSET ?',...args,limit,offset);const kinds=await db.administrativeKinds?.()||{};return paging(rows.map(r=>({...r,administrativeKind:kinds[r.id]||null})),(await one('SELECT count(*) AS n FROM users u'+where,...args)).n);
  }
  if(base==='invitations'&&id&&action==='share'&&method==='GET'){
   const origin=(await config()).shareOrigin;if(!origin)fail(409,'PUBLIC_ORIGIN_REQUIRED','بطاقة QR تحتاج رابط HTTPS عامًا مضبوطًا؛ المعاينة المحلية ليست رابط ضيوف.');
   const row=db.controlShare?await db.controlShare(id):await one("SELECT i.slug,l.snapshot FROM invitations i JOIN invitation_leases l ON l.invitation=i.id WHERE i.id=? AND i.status='published' AND l.status='active' AND l.starts_at<=? AND l.ends_at>? AND (i.owner=? OR ?=1)",id,Date.now(),Date.now(),user.id,admin?1:0);
   if(!row)absent();const snapshot=typeof row.snapshot==='string'?JSON.parse(row.snapshot):row.snapshot;return{url:canonicalInvitationURL(new URL('/i/'+row.slug,origin).href),data:{title:snapshot.data.title,startAt:snapshot.data.startAt,timeZone:snapshot.data.timeZone,language:snapshot.data.language,privacy:snapshot.settings.privacy},templateDefinition:snapshot.templateDefinition};
  }
  if(base==='invitations'&&method==='GET'){

    if(id){const i=await one('SELECT i.* FROM invitations i WHERE i.id=? AND '+own,id,...ownArgs);if(!i)absent();const pin=await one('SELECT v.definition FROM invitation_template_versions p JOIN template_versions v ON v.id=p.version_id WHERE p.invitation=?',id),invitation={id:i.id,slug:i.slug,templateId:i.templateId,data:JSON.parse(i.data),settings:JSON.parse(i.settings),templateDefinition:pin?JSON.parse(pin.definition):undefined};if(admin)return{invitation};return{...await state(i),requests:await all('SELECT id,status,days,reason,version,created_at,decided_at,financial_status,price_amount,price_currency FROM publication_requests WHERE invitation=? ORDER BY created_at DESC,id DESC LIMIT 20',id),invitation};}
   const rows=await all("SELECT i.id,i.status,i.templateId,i.updatedAt,json_extract(i.data,'$.title') AS title,u.email FROM invitations i JOIN users u ON u.id=i.owner WHERE "+own+' AND (i.data LIKE ? OR u.email LIKE ?) ORDER BY '+(sort==='name'?"json_extract(i.data,'$.title') ASC,i.id ASC":'i.updatedAt '+order+',i.id '+order)+' LIMIT ? OFFSET ?',...ownArgs,'%'+q+'%','%'+q+'%',limit,offset),total=(await one('SELECT count(*) AS n FROM invitations i JOIN users u ON u.id=i.owner WHERE '+own+' AND (i.data LIKE ? OR u.email LIKE ?)',...ownArgs,'%'+q+'%','%'+q+'%')).n;
   const leases=rows.length?await all("SELECT id,invitation,status,version,starts_at,ends_at FROM invitation_leases WHERE invitation IN ("+rows.map(()=>'?').join(',')+") AND status IN('active','revoked') ORDER BY created_at DESC,id DESC",...rows.map(r=>r.id)):[],leaseMap=new Map();for(const l of leases)if(!leaseMap.has(l.invitation))leaseMap.set(l.invitation,l);return paging(rows.map(r=>decorate(r,leaseMap.get(r.id))),total);
  }
  if(base==='requests'){
   if(method==='GET'){
    if(id){const r=await one('SELECT r.*,u.email FROM publication_requests r JOIN users u ON u.id=r.owner WHERE r.id=? AND '+requestOwn,id,...ownArgs);if(!r)absent();return{request:cleanRequest(r)};}
    const where=' WHERE '+requestOwn+" AND (json_extract(r.snapshot,'$.data.title') LIKE ? OR u.email LIKE ?)"+(statusFilter==='all'?'':' AND r.status=?'),args=[...ownArgs,'%'+q+'%','%'+q+'%',...(statusFilter==='all'?[]:[statusFilter])],from=' FROM publication_requests r JOIN users u ON u.id=r.owner';
    const rows=await all("SELECT r.id,r.invitation,r.status,r.days,r.created_at,r.version,u.email,json_extract(r.snapshot,'$.data.title') AS title"+from+where+' ORDER BY '+(sort==='name'?"json_extract(r.snapshot,'$.data.title') ASC,r.id ASC":'r.created_at '+order+',r.id '+order)+' LIMIT ? OFFSET ?',...args,limit,offset);return paging(rows,(await one('SELECT count(*) AS n'+from+where,...args)).n);
   }
   if(!admin&&!id&&method==='POST'){
    if(body.termsAccepted!==true)fail(422,'INVALID_INPUT','وافِق على شروط الإيجار أولًا.');const i=await one('SELECT data FROM invitations WHERE id=? AND owner=?',body.invitationId,user.id);if(!i)absent();validateData(JSON.parse(i.data),true);return db.controlAction('request',str(body.invitationId,100,1),{days:integer(body.days,1,365),note:str(body.note||'',2000),termsAccepted:true},user);
   }
   if(id&&method==='POST'&&((admin&&['approve','reject'].includes(action))||(!admin&&action==='cancel'))){const clean={version:integer(body.version,1,1000000),reason:action==='reject'?str(body.reason,1000,3):'',reviewed:body.reviewed===true,financialVerified:body.financialVerified===true};return db.controlAction(action,id,clean,user);}
  }
  if(base==='leases'&&admin&&method==='POST'&&['extend','revoke'].includes(action))return db.controlAction(action,id,{version:integer(body.version,1,1000000),reason:str(body.reason,1000,3),...(action==='extend'?{days:integer(body.days,1,365)}:{})},user);
  if(base==='notifications'){
   if(method==='GET'){const where=' WHERE recipient=? AND message LIKE ?',args=[user.id,'%'+q+'%'];const rows=await all('SELECT id,recipient,request_id,message,created_at,read_at FROM notifications'+where+' ORDER BY '+(sort==='name'?'message ASC,id ASC':'created_at '+order+',id '+order)+' LIMIT ? OFFSET ?',...args,limit,offset);return paging(rows,(await one('SELECT count(*) AS n FROM notifications'+where,...args)).n);}
   if(id&&action==='read'&&method==='POST')return db.controlAction('read',id,{},user);
  }
  if(base==='settings'&&admin){if(method==='GET')return{settings:await config()};if(method==='PATCH')return db.controlAction('settings','rental',rentalSettings(body),user);}
  if(base==='audit'&&admin&&method==='GET'){const from=' FROM admin_audit_events a JOIN users u ON u.id=a.actor',where=' WHERE (a.action LIKE ? OR a.target LIKE ? OR a.reason LIKE ? OR u.email LIKE ?)',args=Array(4).fill('%'+q+'%');const rows=await all('SELECT a.id,a.action,a.target,a.reason,a.created_at,u.email'+from+where+' ORDER BY '+(sort==='name'?'a.action ASC,a.id ASC':'a.created_at '+order+',a.id '+order)+' LIMIT ? OFFSET ?',...args,limit,offset);return paging(rows,(await one('SELECT count(*) AS n'+from+where,...args)).n);}
  if(base==='templates'&&admin){
   if(method==='GET'){const from=' FROM template_catalog c LEFT JOIN template_drafts draft ON draft.template_id=c.template_id JOIN template_versions v ON v.id=COALESCE(draft.version_id,c.current_version)',where=' WHERE (v.definition LIKE ? OR c.template_id LIKE ?)',args=['%'+q+'%','%'+q+'%'];const rows=await all('SELECT c.*,v.version,v.definition,draft.version_id AS draft_version'+from+where+' ORDER BY '+(sort==='name'?"json_extract(v.definition,'$.titleAr') ASC,c.template_id ASC":'c.sort_order ASC,c.template_id')+' LIMIT ? OFFSET ?',...args,limit,offset);return paging(rows.map(r=>{const d=JSON.parse(r.definition);return{template_id:r.template_id,version:r.version,title_ar:d.titleAr,title_en:d.titleEn,thumbnail:d.thumbnail,base_id:d.baseId||d.id,category:d.category,definition:d,status:r.draft_version?'draft':r.status,featured:!!r.featured,sort_order:r.sort_order};}),(await one('SELECT count(*) AS n'+from+where,...args)).n);}
   if(id&&method==='PATCH'){if(!['draft','published','hidden'].includes(body.status)||typeof body.featured!=='boolean')fail(422,'INVALID_INPUT','حالة القالب غير صالحة.');return db.controlAction('template_update',id,{status:body.status,version:integer(body.version,1,100000),sort_order:integer(body.sort_order,0,100000),featured:body.featured},user);}
  }
  if(base==='template-versions'&&admin&&method==='POST'){
   if(body.licenseConfirmed!==true)fail(422,'INVALID_INPUT','أكّد ترخيص الأصول.');if(Object.keys(body).some(k=>!['templateId','baseId','titleAr','titleEn','category','cover','licenseConfirmed'].includes(k)))fail(422,'INVALID_INPUT','تعريف القالب يحتوي حقولًا غير مسموحة.');
   const base=builtinTemplates.find(t=>t.id===body.baseId),id=str(body.templateId,80,3);if(!base||!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id)||!categories.has(body.category)||!builtinTemplates.some(t=>t.thumbnail===body.cover))fail(422,'INVALID_INPUT','اختر قالبًا وأصولًا معتمدة.');
   return db.controlAction('template_version',id,{licenseConfirmed:true,definition:{...base,id,baseId:base.id,titleAr:plainTitle(body.titleAr),titleEn:plainTitle(body.titleEn),category:body.category,thumbnail:body.cover,preview:'/templates/'+id}},user);
  }
  absent();
 }
 async function catalog(){const rows=await all("SELECT v.definition,c.sort_order,c.featured FROM template_catalog c JOIN template_versions v ON v.id=c.current_version WHERE c.status='published' ORDER BY c.featured DESC,c.sort_order ASC,c.template_id");return rows.map(r=>({...JSON.parse(r.definition),sort_order:r.sort_order,featured:!!r.featured}));}
 return{enabled,config,route,published,canAsset,state,catalog,unavailable};
}
