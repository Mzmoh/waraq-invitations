import {randomUUID} from 'node:crypto';
import {transaction} from './store.mjs';
import {fail} from './validation.mjs';
import {localAdministration} from './administration-local.mjs';

export function localControl(db){
 const one=(s,...a)=>db.prepare(s).get(...a),all=(s,...a)=>db.prepare(s).all(...a),run=(s,...a)=>db.prepare(s).run(...a);
 const conflict=()=>fail(409,'CONTROL_CONFLICT','تغيّرت الحالة. أعد تحميل البيانات قبل اتخاذ القرار.');
 return {
  controlEnabled:()=>!!one('SELECT enabled FROM control_policy WHERE id=1')?.enabled,
  controlAction:(action,target,b,user)=>transaction(db,()=>{
   const stamp=Date.now(),actor=one('SELECT id,role FROM users WHERE id=?',user.id);if(!actor)fail(401,'AUTH_REQUIRED','سجل الدخول.');
   if(!['request','cancel','archive','read'].includes(action)||(action==='read'&&localAdministration(db).administrativeActor(user._sessionHash)?.principal==='staff'))localAdministration(db).requireAdministrativeAction(user.id,user._sessionHash,action);
   if(!one('SELECT enabled FROM control_policy WHERE id=1').enabled)fail(403,'CONTROL_DISABLED','إدارة الإيجار غير مفعلة.');
   const audit=(kind,object,reason='',details={})=>run('INSERT INTO admin_audit_events VALUES(?,?,?,?,?,?,?)',randomUUID(),user.id,kind,object,reason,JSON.stringify(details),stamp);
   const notify=(owner,request,message)=>run('INSERT INTO notifications VALUES(?,?,?,?,?,NULL)',randomUUID(),owner,request,message,stamp);
   if(action==='request'){
    const i=one('SELECT * FROM invitations WHERE id=? AND owner=?',target,user.id);if(!i)fail(404,'NOT_FOUND','الدعوة غير متوفرة.');
    if(one("SELECT id FROM publication_requests WHERE invitation=? AND status='pending'",target))conflict();
    const settings=JSON.parse(one("SELECT value FROM platform_settings WHERE key='rental'").value),price=settings.packages.find(p=>p.days===b.days);if(!price)fail(422,'INVALID_INPUT','مدة الإيجار غير متوفرة.');
    const v=one('SELECT v.* FROM template_versions v JOIN invitation_template_versions p ON p.version_id=v.id WHERE p.invitation=?',target)||one('SELECT v.* FROM template_versions v JOIN template_catalog c ON c.current_version=v.id WHERE c.template_id=?',i.templateId);
    if(!v)fail(409,'TEMPLATE_VERSION_REQUIRED','نسخة القالب غير جاهزة.');
    const id=randomUUID(),snapshot=JSON.stringify({templateId:i.templateId,templateDefinition:JSON.parse(v.definition),data:JSON.parse(i.data),settings:JSON.parse(i.settings)});
    run("INSERT INTO publication_requests(id,invitation,owner,days,note,snapshot,pin_hash,price_amount,price_currency,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)",id,target,user.id,b.days,b.note,snapshot,i.pinHash,price.amount,settings.currency,stamp);
    run('INSERT INTO request_assets SELECT ?,asset FROM invitation_assets WHERE invitation=?',id,target);
    for(const admin of all("SELECT u.id FROM users u LEFT JOIN admin_identities i ON i.user_id=u.id WHERE (i.kind='owner' AND i.status='active') OR (u.role='admin' AND i.user_id IS NULL AND NOT EXISTS(SELECT 1 FROM admin_identities WHERE kind='owner')) OR (i.kind='staff' AND i.status='active' AND EXISTS(SELECT 1 FROM staff_permissions p WHERE p.user_id=u.id AND p.permission='requests.read') AND EXISTS(SELECT 1 FROM staff_permissions p WHERE p.user_id=u.id AND p.permission='notifications.read'))"))notify(admin.id,id,'طلب نشر جديد بانتظار المراجعة.');
    return {id,status:'pending'};
   }
   if(['approve','reject','cancel'].includes(action)){
    const r=one('SELECT * FROM publication_requests WHERE id=?',target);if(!r||(action==='cancel'&&r.owner!==user.id))fail(404,'NOT_FOUND','الطلب غير متوفر.');
    if(r.status!=='pending'||r.version!==b.version)conflict();
    const state=action==='approve'?'approved':action==='reject'?'rejected':'cancelled';
    run('UPDATE publication_requests SET status=?,reason=?,decided_at=?,decided_by=?,version=version+1,financial_status=? WHERE id=?',state,b.reason||'',stamp,user.id,b.financialVerified?'manual_verified':r.financial_status,target);
    if(action==='approve'){
     if(b.reviewed!==true)fail(422,'INVALID_INPUT','راجع الدعوة قبل الموافقة.');
     run("UPDATE invitation_leases SET status='superseded',version=version+1 WHERE invitation=? AND status='active'",r.invitation);
     run('INSERT INTO invitation_leases VALUES(?,?,?,?,?,?,?,?,?,?,?)',randomUUID(),r.invitation,r.id,stamp,stamp+r.days*86400000,'active',r.snapshot,r.pin_hash,1,stamp,user.id);
     const old=one('SELECT updatedAt FROM invitations WHERE id=?',r.invitation);run("UPDATE invitations SET status='published',updatedAt=? WHERE id=?",new Date(Math.max(stamp,Date.parse(old.updatedAt)+1)).toISOString(),r.invitation);
    }
    audit('request_'+state,r.id,b.reason||'',{invitation:r.invitation,days:r.days,financial_status:b.financialVerified?'manual_verified':r.financial_status});notify(r.owner,r.id,action==='approve'?'تمت الموافقة وبدأ إيجار دعوتك.':action==='reject'?'رُفض طلب النشر: '+b.reason:'أُلغي طلب النشر.');return {id:r.id,status:state};
   }
   if(['archive','invitation_manage'].includes(action)){
    const i=action==='invitation_manage'?one('SELECT id FROM invitations WHERE id=?',target):one('SELECT id FROM invitations WHERE id=? AND owner=?',target,user.id);if(!i)fail(404,'NOT_FOUND','الدعوة غير متوفرة.');
    run("UPDATE invitation_leases SET status='revoked',version=version+1 WHERE invitation=? AND status='active'",target);
    run("UPDATE publication_requests SET status='cancelled',decided_at=?,decided_by=?,reason='أرشفة الدعوة',version=version+1 WHERE invitation=? AND status='pending'",stamp,user.id,target);
    run("UPDATE invitations SET status='archived',updatedAt=? WHERE id=?",new Date(stamp).toISOString(),target);audit(action==='invitation_manage'?'staff_archived':'owner_archived',target,'أرشفة الدعوة وإيقاف رابطها.');return {ok:true};
   }
   if(['extend','revoke'].includes(action)){
    const l=one('SELECT * FROM invitation_leases WHERE id=?',target);if(!l)fail(404,'NOT_FOUND','الإيجار غير متوفر.');if(l.status!=='active'||l.version!==b.version)conflict();
    const end=action==='extend'?Math.max(stamp,l.ends_at)+b.days*86400000:l.ends_at;
    run('UPDATE invitation_leases SET status=?,ends_at=?,version=version+1 WHERE id=?',action==='revoke'?'revoked':'active',end,target);audit('lease_'+action,target,b.reason,{before:l.ends_at,after:end});const r=one('SELECT owner FROM publication_requests WHERE id=?',l.request_id);notify(r.owner,l.request_id,action==='revoke'?'عُطّل رابط الدعوة: '+b.reason:'مُدد إيجار الدعوة إلى '+new Date(end).toISOString());return {ok:true,ends_at:end};
   }
   if(action==='settings'){run("UPDATE platform_settings SET value=? WHERE key='rental'",JSON.stringify(b),);audit('settings_updated','rental','تحديث الإعدادات والأسعار وروابط التواصل.');return {ok:true};}
   if(action==='read'){const changed=run('UPDATE notifications SET read_at=? WHERE id=? AND recipient=?',stamp,target,user.id);if(!changed.changes)fail(404,'NOT_FOUND','الإشعار غير متوفر.');return {ok:true};}
   if(action==='template_version'){
    const existing=one('SELECT id FROM templates WHERE id=?',target);if(!existing)run('INSERT INTO templates VALUES (?,?,0)',target,b.definition.category);
    const version=(one('SELECT max(version) AS version FROM template_versions WHERE template_id=?',target)?.version||0)+1,id=target+':'+version;
    const definition={...b.definition,id:target,version,_builtin:false};run('INSERT INTO template_versions VALUES(?,?,?,?,?,?)',id,target,version,JSON.stringify(definition),stamp,user.id);
    run("INSERT OR IGNORE INTO template_catalog VALUES(?,?,'draft',0,0)",target,id);
    run('INSERT INTO template_drafts VALUES(?,?) ON CONFLICT(template_id) DO UPDATE SET version_id=excluded.version_id',target,id);audit('template_version_created',id,'نسخة مسودة جديدة.');return {id:target,version};
   }
   if(action==='template_update'){
    const c=one('SELECT * FROM template_catalog WHERE template_id=?',target);if(!c)fail(404,'NOT_FOUND','القالب غير متوفر.');const draft=one('SELECT v.* FROM template_drafts d JOIN template_versions v ON v.id=d.version_id WHERE d.template_id=?',target),v=draft||one('SELECT * FROM template_versions WHERE id=?',c.current_version);if(v.version!==b.version)conflict();
    const status=b.status==='draft'?c.status:b.status,current=b.status==='published'?v.id:c.current_version;
    run('UPDATE template_catalog SET current_version=?,status=?,sort_order=?,featured=? WHERE template_id=?',current,status,b.sort_order,+b.featured,target);run('UPDATE templates SET published=?,category=? WHERE id=?',+(status==='published'),JSON.parse(one('SELECT definition FROM template_versions WHERE id=?',current).definition).category,target);if(b.status==='published')run('DELETE FROM template_drafts WHERE template_id=?',target);audit('template_'+b.status,target,'تحديث إتاحة القالب وترتيبه.',{version:b.version,featured:b.featured,sort_order:b.sort_order});return {ok:true};
   }
   fail(404,'NOT_FOUND','الإجراء غير متوفر.');
  })
 };
}
