-- REVIEW ONLY. Additive administration migration; never apply to hosted data without owner approval.
SET search_path=waraq_private,pg_catalog;
-- Additive local migration. Hosted PostgreSQL has a separate reviewed migration.
CREATE TABLE admin_identities(
 user_id TEXT PRIMARY KEY REFERENCES users ON DELETE CASCADE,
 username TEXT NOT NULL UNIQUE,
 kind TEXT NOT NULL CHECK(kind IN('owner','staff')),
 name TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN('invited','active','suspended')),
 role_label TEXT NOT NULL DEFAULT '', version bigint NOT NULL DEFAULT 1 CHECK(version>0),
 last_login bigint,last_activity bigint,created_at bigint NOT NULL
);
CREATE UNIQUE INDEX single_platform_owner ON admin_identities(kind) WHERE kind='owner';
CREATE INDEX admin_identity_page ON admin_identities(kind,created_at DESC,user_id);
CREATE TABLE staff_permissions(user_id TEXT NOT NULL REFERENCES admin_identities ON DELETE CASCADE,permission TEXT NOT NULL,PRIMARY KEY(user_id,permission));
CREATE TABLE admin_sessions(hash TEXT PRIMARY KEY REFERENCES sessions ON DELETE CASCADE,user_id TEXT NOT NULL REFERENCES admin_identities ON DELETE CASCADE,version bigint NOT NULL);
CREATE INDEX admin_session_user ON admin_sessions(user_id);
CREATE TABLE staff_invites(hash TEXT PRIMARY KEY,user_id TEXT NOT NULL UNIQUE REFERENCES admin_identities ON DELETE CASCADE,expires bigint NOT NULL);

ALTER TABLE staff_permissions ADD CONSTRAINT known_staff_permission CHECK(permission IN ('accounts.read','invitations.read','invitations.manage','requests.read','requests.approve','requests.reject','leases.read','leases.extend','leases.revoke','templates.read','templates.create','templates.publish','pricing.read','pricing.update','notifications.read','audit.read','reports.read'));
ALTER TABLE admin_identities ADD CONSTRAINT canonical_admin_username CHECK(username ~ '^[a-z][a-z0-9._-]{3,39}$');
CREATE OR REPLACE FUNCTION waraq_private.current_uid() RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT s.userid FROM waraq_private.sessions s LEFT JOIN waraq_private.admin_identities i ON i.user_id=s.userid
 WHERE s.hash=current_setting('waraq.session_hash',true) AND s.expires>extract(epoch FROM statement_timestamp())*1000
 AND (i.user_id IS NULL OR (i.status='active' AND EXISTS(SELECT 1 FROM waraq_private.admin_sessions a WHERE a.hash=s.hash AND a.user_id=i.user_id AND a.version=i.version)))
$$;
CREATE FUNCTION waraq_private.owner_uid() RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT u.id FROM waraq_private.users u WHERE u.id=waraq_private.current_uid() AND
 (EXISTS(SELECT 1 FROM waraq_private.admin_identities i WHERE i.user_id=u.id AND i.kind='owner') OR (u.role='admin' AND NOT EXISTS(SELECT 1 FROM waraq_private.admin_identities owner_identity WHERE owner_identity.kind='owner')))
$$;
CREATE OR REPLACE FUNCTION waraq_private.is_admin() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$ SELECT waraq_private.owner_uid() IS NOT NULL $$;
CREATE FUNCTION waraq_private.has_permission(p text) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT waraq_private.is_admin() OR EXISTS(SELECT 1 FROM waraq_private.staff_permissions x JOIN waraq_private.admin_identities i ON i.user_id=x.user_id WHERE i.user_id=waraq_private.current_uid() AND i.kind='staff' AND i.status='active' AND x.permission=p)
$$;
CREATE FUNCTION waraq_private.admin_profile() RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE uid text:=waraq_private.current_uid();i waraq_private.admin_identities;BEGIN
 IF uid IS NULL THEN RETURN NULL;END IF;SELECT * INTO i FROM waraq_private.admin_identities WHERE user_id=uid;
 IF NOT FOUND THEN RETURN jsonb_build_object('principal',CASE WHEN waraq_private.is_admin() THEN 'legacy-owner' ELSE 'customer' END,'permissions','[]'::jsonb);END IF;
 RETURN jsonb_build_object('principal',i.kind,'username',i.username,'name',i.name,'permissions',coalesce((SELECT jsonb_agg(permission ORDER BY permission) FROM waraq_private.staff_permissions WHERE user_id=uid),'[]'::jsonb));END $$;
-- Credential lookup is backend-only, exactly like existing users/password and sessions auth tables.
CREATE FUNCTION waraq_private.admin_credential(n text) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT to_jsonb(i)||jsonb_build_object('password',u.password,'email',u.email,'role',u.role) FROM waraq_private.admin_identities i JOIN waraq_private.users u ON u.id=i.user_id WHERE i.username=n
$$;
CREATE FUNCTION waraq_private.admin_enrolled(uid text) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$SELECT EXISTS(SELECT 1 FROM waraq_private.admin_identities WHERE user_id=uid)$$;
CREATE FUNCTION waraq_private.staff_list() RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$BEGIN
 IF NOT waraq_private.is_admin() THEN RAISE EXCEPTION 'CONTROL_FORBIDDEN';END IF;
 RETURN coalesce((SELECT jsonb_agg(x ORDER BY x.created_at DESC,x.user_id) FROM (SELECT i.*,u.email,coalesce((SELECT jsonb_agg(permission ORDER BY permission) FROM waraq_private.staff_permissions WHERE user_id=i.user_id),'[]'::jsonb) AS permissions FROM waraq_private.admin_identities i JOIN waraq_private.users u ON u.id=i.user_id WHERE kind='staff') x),'[]'::jsonb);END $$;
CREATE FUNCTION waraq_private.staff_activity(uid text) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$BEGIN
 IF NOT waraq_private.is_admin() THEN RAISE EXCEPTION 'CONTROL_FORBIDDEN';END IF;
 RETURN coalesce((SELECT jsonb_agg(x) FROM (SELECT id,action,target,reason,details,created_at FROM waraq_private.admin_audit_events WHERE actor=uid ORDER BY created_at DESC,id DESC LIMIT 50)x),'[]'::jsonb);END $$;
CREATE FUNCTION waraq_private.admin_command(kind text,target text,b jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE uid text;i waraq_private.admin_identities;j waraq_private.admin_identities;t waraq_private.staff_invites;stamp bigint:=floor(extract(epoch FROM clock_timestamp())*1000);before_permissions jsonb;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended('waraq:administration',0));uid:=waraq_private.current_uid();
 IF jsonb_typeof(b)<>'object' THEN RAISE EXCEPTION 'CONTROL_INVALID_INPUT';END IF;
 SELECT * INTO i FROM waraq_private.admin_identities WHERE user_id=target;
 IF kind='login' THEN
  IF i.user_id IS NULL OR i.status<>'active' OR i.version<>(b->>'version')::bigint OR b->>'hash'!~'^[a-f0-9]{64}$' OR (b->>'expires')::bigint NOT BETWEEN stamp+1000 AND stamp+28810000 THEN RAISE EXCEPTION 'CONTROL_AUTH_REQUIRED';END IF;
  DELETE FROM waraq_private.sessions WHERE hash=current_setting('waraq.session_hash',true);
  INSERT INTO waraq_private.sessions VALUES(b->>'hash',target,(b->>'expires')::bigint);INSERT INTO waraq_private.admin_sessions VALUES(b->>'hash',target,i.version);
  UPDATE waraq_private.admin_identities SET last_login=stamp WHERE user_id=target;RETURN '{"ok":true}';
 ELSIF kind='accept' THEN
  SELECT * INTO t FROM waraq_private.staff_invites WHERE hash=b->>'inviteHash' AND expires>stamp FOR UPDATE;
  IF NOT FOUND OR b->>'password'!~'^[a-f0-9]{32}\.[a-f0-9]{128}$' THEN RAISE EXCEPTION 'CONTROL_INVALID_INPUT';END IF;
  SELECT * INTO j FROM waraq_private.admin_identities WHERE user_id=t.user_id AND status='invited';IF NOT FOUND THEN RAISE EXCEPTION 'CONTROL_INVALID_INPUT';END IF;
  UPDATE waraq_private.users SET password=b->>'password' WHERE id=t.user_id;UPDATE waraq_private.admin_identities SET status='active',version=version+1 WHERE user_id=t.user_id;DELETE FROM waraq_private.staff_invites WHERE user_id=t.user_id;RETURN '{"ok":true}';
 END IF;
 IF NOT waraq_private.is_admin() THEN RAISE EXCEPTION 'CONTROL_FORBIDDEN';END IF;
 IF kind IN('create','update') THEN
  IF jsonb_typeof(b->'permissions') IS DISTINCT FROM 'array' OR length(coalesce(b->>'name','')) NOT BETWEEN 1 AND 100 OR length(coalesce(b->>'roleLabel',''))>60 THEN RAISE EXCEPTION 'CONTROL_INVALID_INPUT';END IF;
  -- Reject unknown and duplicate permissions before changing any row.
  IF EXISTS(SELECT 1 FROM jsonb_array_elements_text(b->'permissions') p WHERE p NOT IN('accounts.read','invitations.read','invitations.manage','requests.read','requests.approve','requests.reject','leases.read','leases.extend','leases.revoke','templates.read','templates.create','templates.publish','pricing.read','pricing.update','notifications.read','audit.read','reports.read')) OR (SELECT count(*) FROM jsonb_array_elements_text(b->'permissions'))<>(SELECT count(DISTINCT p) FROM jsonb_array_elements_text(b->'permissions') p) THEN RAISE EXCEPTION 'CONTROL_INVALID_INPUT';END IF;
 END IF;
 IF kind='create' THEN
  INSERT INTO waraq_private.users(id,email,password) VALUES(target,b->>'email',b->>'password');
  INSERT INTO waraq_private.admin_identities(user_id,username,kind,name,status,role_label,created_at) VALUES(target,b->>'username','staff',b->>'name','invited',b->>'roleLabel',stamp);
  INSERT INTO waraq_private.staff_permissions SELECT target,p FROM jsonb_array_elements_text(b->'permissions') p;
  INSERT INTO waraq_private.staff_invites VALUES(b->>'inviteHash',target,(b->>'expires')::bigint);
  PERFORM waraq_private.control_audit('staff_created',target,'',jsonb_build_object('permissions',b->'permissions'));RETURN jsonb_build_object('id',target);
 ELSIF kind='security' THEN
  IF target<>uid OR i.kind<>'owner' OR i.version<>(b->>'version')::bigint THEN RAISE EXCEPTION 'CONTROL_CONFLICT';END IF;
  UPDATE waraq_private.admin_identities SET username=b->>'username',version=version+1 WHERE user_id=target;UPDATE waraq_private.users SET password=b->>'password' WHERE id=target;
  DELETE FROM waraq_private.sessions WHERE userid=target;DELETE FROM waraq_private.account_tokens WHERE userid=target;
  -- Audit directly: sessions were intentionally revoked above.
  INSERT INTO waraq_private.admin_audit_events VALUES(gen_random_uuid()::text,uid,'owner_security_changed',target,'','{}',stamp);RETURN '{"ok":true}';
 END IF;
 IF i.user_id IS NULL OR i.kind<>'staff' THEN RAISE EXCEPTION 'CONTROL_NOT_FOUND';END IF;
 IF i.version<>(b->>'version')::bigint THEN RAISE EXCEPTION 'CONTROL_CONFLICT';END IF;
 IF kind='update' THEN
  SELECT coalesce(jsonb_agg(permission),'[]'::jsonb) INTO before_permissions FROM waraq_private.staff_permissions WHERE user_id=target;
  DELETE FROM waraq_private.staff_permissions WHERE user_id=target;INSERT INTO waraq_private.staff_permissions SELECT target,p FROM jsonb_array_elements_text(b->'permissions') p;
  UPDATE waraq_private.admin_identities SET name=b->>'name',role_label=b->>'roleLabel',version=version+1 WHERE user_id=target;
  PERFORM waraq_private.control_audit('staff_permissions_changed',target,'',jsonb_build_object('before',before_permissions,'after',b->'permissions'));
 ELSIF kind='status' THEN
  IF i.status='invited' OR b->>'status' NOT IN('active','suspended') THEN RAISE EXCEPTION 'CONTROL_CONFLICT';END IF;
  UPDATE waraq_private.admin_identities SET status=b->>'status',version=version+1 WHERE user_id=target;PERFORM waraq_private.control_audit('staff_'||(b->>'status'),target,'','{}');
 ELSIF kind='revoke' THEN
  UPDATE waraq_private.admin_identities SET version=version+1 WHERE user_id=target;PERFORM waraq_private.control_audit('staff_sessions_revoked',target,'','{}');
 ELSIF kind='invite' THEN
  IF i.status<>'invited' THEN RAISE EXCEPTION 'CONTROL_CONFLICT';END IF;
  DELETE FROM waraq_private.staff_invites WHERE user_id=target;INSERT INTO waraq_private.staff_invites VALUES(b->>'inviteHash',target,(b->>'expires')::bigint);UPDATE waraq_private.admin_identities SET version=version+1 WHERE user_id=target;PERFORM waraq_private.control_audit('staff_invitation_rotated',target,'','{}');
 ELSE RAISE EXCEPTION 'CONTROL_NOT_FOUND';END IF;
 DELETE FROM waraq_private.sessions WHERE userid=target;RETURN '{"ok":true}';
EXCEPTION WHEN unique_violation THEN RAISE EXCEPTION 'CONTROL_CONFLICT';END $$;

-- Same lease state machine as 0007; authorization/locking, staff archive and permitted notification recipients change.
CREATE OR REPLACE FUNCTION waraq_private.control_action(kind text,target text,b jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE uid text:=waraq_private.current_uid();stamp bigint:=floor(extract(epoch FROM clock_timestamp())*1000);i waraq_private.invitations;r waraq_private.publication_requests;l waraq_private.invitation_leases;v waraq_private.template_versions;c waraq_private.template_catalog;d jsonb;cfg jsonb;price jsonb;snap jsonb;rid text;vid text;revision integer;days integer;why text;state text;ending bigint;admin_id text;affected integer;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended('waraq:administration',0));uid:=waraq_private.current_uid();
 IF uid IS NULL THEN RAISE EXCEPTION 'CONTROL_AUTH_REQUIRED';END IF;
 IF NOT waraq_private.control_enabled() THEN RAISE EXCEPTION 'CONTROL_DISABLED';END IF;
 IF jsonb_typeof(b)<>'object' THEN RAISE EXCEPTION 'CONTROL_INVALID_INPUT';END IF;
 IF kind NOT IN('request','cancel','archive','read') AND NOT waraq_private.has_permission(CASE kind WHEN 'approve' THEN 'requests.approve' WHEN 'reject' THEN 'requests.reject' WHEN 'extend' THEN 'leases.extend' WHEN 'revoke' THEN 'leases.revoke' WHEN 'settings' THEN 'pricing.update' WHEN 'template_version' THEN 'templates.create' WHEN 'template_update' THEN 'templates.publish' WHEN 'invitation_manage' THEN 'invitations.manage' ELSE '__deny__' END) THEN RAISE EXCEPTION 'CONTROL_FORBIDDEN';END IF;
 UPDATE waraq_private.admin_identities SET last_activity=stamp WHERE user_id=uid;
 IF kind='read' AND EXISTS(SELECT 1 FROM waraq_private.admin_identities identity_row WHERE identity_row.user_id=uid AND identity_row.kind='staff') AND NOT waraq_private.has_permission('notifications.read') THEN RAISE EXCEPTION 'CONTROL_FORBIDDEN';END IF;
 IF kind IN('approve','reject','cancel','extend','revoke','template_update') AND (jsonb_typeof(b->'version') IS DISTINCT FROM 'number' OR coalesce(b->>'version','')!~'^[1-9][0-9]{0,6}$') THEN RAISE EXCEPTION 'CONTROL_INVALID_INPUT';END IF;
 IF kind='request' THEN
  SELECT * INTO i FROM waraq_private.invitations WHERE id=target AND owner=uid FOR UPDATE;IF NOT FOUND THEN RAISE EXCEPTION 'CONTROL_NOT_FOUND';END IF;
  IF EXISTS(SELECT 1 FROM waraq_private.publication_requests WHERE invitation=target AND status='pending') THEN RAISE EXCEPTION 'CONTROL_CONFLICT';END IF;
  days:=(b->>'days')::integer;IF days NOT BETWEEN 1 AND 365 OR b->>'termsAccepted' IS DISTINCT FROM 'true' OR length(coalesce(b->>'note',''))>2000 THEN RAISE EXCEPTION 'CONTROL_INVALID_INPUT';END IF;
  IF length(btrim(coalesce(i.data::jsonb->>'title','')))=0 OR (i.data::jsonb->>'startAt') IS NULL THEN RAISE EXCEPTION 'CONTROL_INVALID_INPUT';END IF;
  PERFORM (i.data::jsonb->>'startAt')::timestamptz;
  SELECT value::jsonb INTO cfg FROM waraq_private.platform_settings WHERE key='rental';SELECT x INTO price FROM jsonb_array_elements(cfg->'packages') x WHERE (x->>'days')::integer=days;IF price IS NULL THEN RAISE EXCEPTION 'CONTROL_INVALID_INPUT';END IF;
  SELECT x.* INTO v FROM waraq_private.template_versions x JOIN waraq_private.invitation_template_versions p ON p.version_id=x.id WHERE p.invitation=i.id;
  IF NOT FOUND THEN SELECT x.* INTO v FROM waraq_private.template_versions x JOIN waraq_private.template_catalog cat ON cat.current_version=x.id WHERE cat.template_id=i.templateid;END IF;
  IF v.id IS NULL THEN RAISE EXCEPTION 'CONTROL_CONFLICT';END IF;
  rid:=pg_catalog.gen_random_uuid()::text;snap:=jsonb_build_object('templateId',i.templateid,'templateDefinition',v.definition::jsonb,'data',i.data::jsonb,'settings',i.settings::jsonb);
  INSERT INTO waraq_private.publication_requests(id,invitation,owner,days,note,snapshot,pin_hash,price_amount,price_currency,created_at) VALUES(rid,i.id,uid,days,coalesce(b->>'note',''),snap::text,i.pinhash,(price->>'amount')::integer,cfg->>'currency',stamp);
  INSERT INTO waraq_private.request_assets SELECT rid,asset FROM waraq_private.invitation_assets WHERE invitation=i.id;
  FOR admin_id IN SELECT u.id FROM waraq_private.users u LEFT JOIN waraq_private.admin_identities a ON a.user_id=u.id WHERE (a.kind='owner' AND a.status='active') OR (u.role='admin' AND a.user_id IS NULL AND NOT EXISTS(SELECT 1 FROM waraq_private.admin_identities owner_identity WHERE owner_identity.kind='owner')) OR (a.kind='staff' AND a.status='active' AND EXISTS(SELECT 1 FROM waraq_private.staff_permissions p WHERE p.user_id=u.id AND p.permission='requests.read') AND EXISTS(SELECT 1 FROM waraq_private.staff_permissions p WHERE p.user_id=u.id AND p.permission='notifications.read')) LOOP PERFORM waraq_private.control_notify(admin_id,rid,'طلب نشر جديد بانتظار المراجعة.');END LOOP;
  RETURN jsonb_build_object('id',rid,'status','pending');
 ELSIF kind IN('approve','reject','cancel') THEN
  SELECT * INTO r FROM waraq_private.publication_requests WHERE id=target;IF NOT FOUND OR (kind='cancel' AND r.owner<>uid) THEN RAISE EXCEPTION 'CONTROL_NOT_FOUND';END IF;
  PERFORM 1 FROM waraq_private.invitations WHERE id=r.invitation FOR UPDATE;
  SELECT * INTO r FROM waraq_private.publication_requests WHERE id=target FOR UPDATE;
  IF r.status<>'pending' OR r.version<>(b->>'version')::integer THEN RAISE EXCEPTION 'CONTROL_CONFLICT';END IF;
  why:=coalesce(b->>'reason','');IF kind='reject' AND (length(btrim(why))<3 OR length(why)>1000) THEN RAISE EXCEPTION 'CONTROL_INVALID_INPUT';END IF;
  IF kind='approve' AND b->>'reviewed' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'CONTROL_INVALID_INPUT';END IF;
  state:=CASE kind WHEN 'approve' THEN 'approved' WHEN 'reject' THEN 'rejected' ELSE 'cancelled' END;
  -- A per-invitation lock also serializes an approval against archive/revoke.
  PERFORM 1 FROM waraq_private.invitations WHERE id=r.invitation FOR UPDATE;
  UPDATE waraq_private.publication_requests SET status=state,reason=why,decided_at=stamp,decided_by=uid,version=version+1,financial_status=CASE WHEN b->>'financialVerified'='true' THEN 'manual_verified' ELSE financial_status END WHERE id=r.id;
  IF kind='approve' THEN
   UPDATE waraq_private.invitation_leases SET status='superseded',version=version+1 WHERE invitation=r.invitation AND status='active';
   INSERT INTO waraq_private.invitation_leases VALUES(pg_catalog.gen_random_uuid()::text,r.invitation,r.id,stamp,stamp+r.days::bigint*86400000,'active',r.snapshot,r.pin_hash,1,stamp,uid);
   UPDATE waraq_private.invitations SET status='published',updatedat=to_char(to_timestamp(stamp/1000.0) AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') WHERE id=r.invitation;
  END IF;
  PERFORM waraq_private.control_audit('request_'||state,r.id,why,jsonb_build_object('invitation',r.invitation,'days',r.days));
  PERFORM waraq_private.control_notify(r.owner,r.id,CASE kind WHEN 'approve' THEN 'تمت الموافقة وبدأ إيجار دعوتك.' WHEN 'reject' THEN 'رُفض طلب النشر: '||why ELSE 'أُلغي طلب النشر.' END);
  RETURN jsonb_build_object('id',r.id,'status',state);
 ELSIF kind IN('archive','invitation_manage') THEN
  SELECT * INTO i FROM waraq_private.invitations WHERE id=target AND (owner=uid OR kind='invitation_manage') FOR UPDATE;IF NOT FOUND THEN RAISE EXCEPTION 'CONTROL_NOT_FOUND';END IF;
  UPDATE waraq_private.invitation_leases SET status='revoked',version=version+1 WHERE invitation=target AND status='active';
  UPDATE waraq_private.publication_requests SET status='cancelled',decided_at=stamp,decided_by=uid,reason='أرشفة الدعوة',version=version+1 WHERE invitation=target AND status='pending';
  UPDATE waraq_private.invitations SET status='archived',updatedat=to_char(to_timestamp(stamp/1000.0) AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') WHERE id=target;
  PERFORM waraq_private.control_audit('owner_archived',target,'أرشفة الدعوة وإيقاف رابطها.','{}');RETURN '{"ok":true}';
 ELSIF kind IN('extend','revoke') THEN
  SELECT * INTO l FROM waraq_private.invitation_leases WHERE id=target FOR UPDATE;IF NOT FOUND THEN RAISE EXCEPTION 'CONTROL_NOT_FOUND';END IF;
  IF l.status<>'active' OR l.version<>(b->>'version')::integer THEN RAISE EXCEPTION 'CONTROL_CONFLICT';END IF;
  why:=coalesce(b->>'reason','');IF length(btrim(why))<3 OR length(why)>1000 THEN RAISE EXCEPTION 'CONTROL_INVALID_INPUT';END IF;
  ending:=l.ends_at;
  IF kind='extend' THEN days:=(b->>'days')::integer;IF days NOT BETWEEN 1 AND 365 THEN RAISE EXCEPTION 'CONTROL_INVALID_INPUT';END IF;ending:=greatest(stamp,l.ends_at)+days::bigint*86400000;END IF;
  UPDATE waraq_private.invitation_leases SET status=CASE kind WHEN 'revoke' THEN 'revoked' ELSE 'active' END,ends_at=ending,version=version+1 WHERE id=target;
  PERFORM waraq_private.control_audit('lease_'||kind,target,why,jsonb_build_object('before',l.ends_at,'after',ending));SELECT owner INTO admin_id FROM waraq_private.publication_requests WHERE id=l.request_id;
  PERFORM waraq_private.control_notify(admin_id,l.request_id,CASE kind WHEN 'revoke' THEN 'عُطّل رابط الدعوة: '||why ELSE 'مُدد إيجار الدعوة.' END);RETURN jsonb_build_object('ok',true,'ends_at',ending);
 ELSIF kind='read' THEN
  UPDATE waraq_private.notifications SET read_at=stamp WHERE id=target AND recipient=uid;GET DIAGNOSTICS affected=ROW_COUNT;IF affected=0 THEN RAISE EXCEPTION 'CONTROL_NOT_FOUND';END IF;RETURN '{"ok":true}';
 ELSIF kind='settings' THEN
  IF jsonb_typeof(b->'packages') IS DISTINCT FROM 'array' OR jsonb_array_length(b->'packages') NOT BETWEEN 1 AND 12 OR coalesce(b->>'currency','')!~'^[A-Z]{3}$' OR length(coalesce(b->>'terms','')) NOT BETWEEN 10 AND 2000 THEN RAISE EXCEPTION 'CONTROL_INVALID_INPUT';END IF;
  IF EXISTS(SELECT 1 FROM jsonb_array_elements(b->'packages') x WHERE (x->>'days')::integer NOT BETWEEN 1 AND 365 OR (x->>'amount')::numeric<0 OR (x->>'amount')::numeric>100000000 OR (x->>'amount')::numeric<>trunc((x->>'amount')::numeric)) THEN RAISE EXCEPTION 'CONTROL_INVALID_INPUT';END IF;
  IF (SELECT count(DISTINCT x->>'days') FROM jsonb_array_elements(b->'packages') x)<>jsonb_array_length(b->'packages') THEN RAISE EXCEPTION 'CONTROL_INVALID_INPUT';END IF;
  IF coalesce(b->>'instagram','')<>'' AND b->>'instagram'!~'^https://(www\.)?instagram\.com(/|$)' OR coalesce(b->>'tiktok','')<>'' AND b->>'tiktok'!~'^https://(www\.)?tiktok\.com(/|$)' OR coalesce(b->>'whatsapp','')<>'' AND b->>'whatsapp'!~'^https://(wa\.me|api\.whatsapp\.com)(/|$)' THEN RAISE EXCEPTION 'CONTROL_INVALID_INPUT';END IF;
  cfg:=jsonb_build_object('packages',b->'packages','currency',b->>'currency','terms',b->>'terms','instagram',coalesce(b->>'instagram',''),'tiktok',coalesce(b->>'tiktok',''),'whatsapp',coalesce(b->>'whatsapp',''));
  UPDATE waraq_private.platform_settings SET value=cfg::text WHERE key='rental';PERFORM waraq_private.control_audit('settings_updated','rental','تحديث الإعدادات والأسعار وروابط التواصل.','{}');RETURN '{"ok":true}';
 ELSIF kind='template_version' THEN
  IF target!~'^[a-z0-9]+(-[a-z0-9]+)*$' OR length(target) NOT BETWEEN 3 AND 80 OR b->>'licenseConfirmed' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'CONTROL_INVALID_INPUT';END IF;
  d:=b->'definition';IF length(coalesce(d->>'titleAr','')) NOT BETWEEN 1 AND 100 OR length(coalesce(d->>'titleEn','')) NOT BETWEEN 1 AND 100 OR (d->>'titleAr')~'[<>"`]' OR (d->>'titleEn')~'[<>"`]' THEN RAISE EXCEPTION 'CONTROL_INVALID_INPUT';END IF;
  SELECT * INTO v FROM waraq_private.template_versions WHERE template_id=d->>'baseId' AND version=1 AND definition::jsonb->>'_builtin'='true';IF NOT FOUND THEN RAISE EXCEPTION 'CONTROL_INVALID_INPUT';END IF;
  IF NOT EXISTS(SELECT 1 FROM waraq_private.categories WHERE id=d->>'category') OR NOT EXISTS(SELECT 1 FROM waraq_private.template_versions WHERE version=1 AND definition::jsonb->>'_builtin'='true' AND definition::jsonb->>'thumbnail'=d->>'thumbnail') THEN RAISE EXCEPTION 'CONTROL_INVALID_INPUT';END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('template:'||target,0));
  INSERT INTO waraq_private.templates VALUES(target,d->>'category',0) ON CONFLICT DO NOTHING;
  SELECT coalesce(max(version),0)+1 INTO revision FROM waraq_private.template_versions WHERE template_id=target;vid:=target||':'||revision;
  cfg:=v.definition::jsonb||jsonb_build_object('id',target,'baseId',d->>'baseId','version',revision,'_builtin',false,'titleAr',d->>'titleAr','titleEn',d->>'titleEn','category',d->>'category','thumbnail',d->>'thumbnail','preview','/templates/'||target);
  INSERT INTO waraq_private.template_versions VALUES(vid,target,revision,cfg::text,stamp,uid);
  INSERT INTO waraq_private.template_catalog VALUES(target,vid,'draft',0,0) ON CONFLICT DO NOTHING;
  INSERT INTO waraq_private.template_drafts VALUES(target,vid) ON CONFLICT(template_id) DO UPDATE SET version_id=EXCLUDED.version_id;
  PERFORM waraq_private.control_audit('template_version_created',vid,'نسخة مسودة جديدة.','{}');RETURN jsonb_build_object('id',target,'version',revision);
 ELSIF kind='template_update' THEN
  PERFORM pg_advisory_xact_lock(hashtextextended('template:'||target,0));
  SELECT * INTO c FROM waraq_private.template_catalog WHERE template_id=target FOR UPDATE;IF NOT FOUND THEN RAISE EXCEPTION 'CONTROL_NOT_FOUND';END IF;
  SELECT x.* INTO v FROM waraq_private.template_versions x WHERE x.id=coalesce((SELECT version_id FROM waraq_private.template_drafts WHERE template_id=target),c.current_version);
  IF v.version<>(b->>'version')::integer THEN RAISE EXCEPTION 'CONTROL_CONFLICT';END IF;
  state:=b->>'status';IF state NOT IN('draft','published','hidden') OR (b->>'sort_order')::integer NOT BETWEEN 0 AND 100000 OR jsonb_typeof(b->'featured')<>'boolean' THEN RAISE EXCEPTION 'CONTROL_INVALID_INPUT';END IF;
  UPDATE waraq_private.template_catalog SET current_version=CASE WHEN state='published' THEN v.id ELSE current_version END,status=CASE WHEN state='draft' THEN status ELSE state END,sort_order=(b->>'sort_order')::integer,featured=CASE WHEN b->>'featured'='true' THEN 1 ELSE 0 END WHERE template_id=target;
  UPDATE waraq_private.templates SET published=CASE WHEN (SELECT status FROM waraq_private.template_catalog WHERE template_id=target)='published' THEN 1 ELSE 0 END,category=(SELECT ver.definition::jsonb->>'category' FROM waraq_private.template_catalog cat JOIN waraq_private.template_versions ver ON ver.id=cat.current_version WHERE cat.template_id=target) WHERE id=target;
  IF state='published' THEN DELETE FROM waraq_private.template_drafts WHERE template_id=target;END IF;
  PERFORM waraq_private.control_audit('template_'||state,target,'تحديث إتاحة القالب وترتيبه.',jsonb_build_object('version',v.version));RETURN '{"ok":true}';
 END IF;
 RAISE EXCEPTION 'CONTROL_NOT_FOUND';
EXCEPTION WHEN unique_violation THEN RAISE EXCEPTION 'CONTROL_CONFLICT';
END $$;


DO $$DECLARE tab text;BEGIN FOREACH tab IN ARRAY ARRAY['admin_identities','staff_permissions','admin_sessions','staff_invites'] LOOP EXECUTE format('ALTER TABLE waraq_private.%I ENABLE ROW LEVEL SECURITY',tab);EXECUTE format('ALTER TABLE waraq_private.%I FORCE ROW LEVEL SECURITY',tab);EXECUTE format('REVOKE ALL ON waraq_private.%I FROM PUBLIC,anon,authenticated',tab);END LOOP;END $$;
-- No direct administrative writes: only authenticated owner commands. Auth metadata
-- is server infrastructure, never exposed via the Supabase Data API.
CREATE POLICY identity_owner_read ON admin_identities FOR SELECT TO waraq_app USING(waraq_private.is_admin() OR user_id=waraq_private.current_uid());
CREATE POLICY permission_owner_read ON staff_permissions FOR SELECT TO waraq_app USING(waraq_private.is_admin() OR user_id=waraq_private.current_uid());
GRANT SELECT ON admin_identities,staff_permissions TO waraq_app;
CREATE POLICY staff_invitation_read ON invitations FOR SELECT TO waraq_app USING(waraq_private.has_permission('invitations.read') OR waraq_private.has_permission('requests.read') OR waraq_private.has_permission('leases.read'));
CREATE POLICY staff_request_read ON publication_requests FOR SELECT TO waraq_app USING(waraq_private.has_permission('requests.read'));
CREATE POLICY staff_lease_read ON invitation_leases FOR SELECT TO waraq_app USING(waraq_private.has_permission('leases.read') OR waraq_private.has_permission('invitations.read'));
CREATE POLICY staff_version_read ON template_versions FOR SELECT TO waraq_app USING(waraq_private.has_permission('templates.read') OR waraq_private.has_permission('invitations.read') OR waraq_private.has_permission('requests.read'));
CREATE POLICY staff_catalog_read ON template_catalog FOR SELECT TO waraq_app USING(waraq_private.has_permission('templates.read'));
CREATE POLICY staff_draft_read ON template_drafts FOR SELECT TO waraq_app USING(waraq_private.has_permission('templates.read'));
CREATE POLICY staff_pin_read ON invitation_template_versions FOR SELECT TO waraq_app USING(waraq_private.has_permission('invitations.read') OR waraq_private.has_permission('requests.read'));
CREATE POLICY staff_asset_read ON assets FOR SELECT TO waraq_app USING(waraq_private.control_enabled() AND (waraq_private.has_permission('requests.read') OR waraq_private.has_permission('invitations.read')));
CREATE POLICY staff_audit_read ON admin_audit_events FOR SELECT TO waraq_app USING(waraq_private.has_permission('audit.read'));
-- Existing backend_auth on users is the pre-existing credential lookup trust boundary.
-- Browser anon/authenticated roles retain zero private-schema privileges.
REVOKE ALL ON FUNCTION owner_uid(),has_permission(text),admin_profile(),admin_credential(text),admin_enrolled(text),staff_list(),staff_activity(text),admin_command(text,text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION owner_uid(),has_permission(text),admin_profile(),admin_credential(text),admin_enrolled(text),staff_list(),staff_activity(text),admin_command(text,text,jsonb) TO waraq_app;

CREATE FUNCTION waraq_private.control_share(inv text) RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT jsonb_build_object('slug',i.slug,'snapshot',l.snapshot) FROM waraq_private.invitations i JOIN waraq_private.invitation_leases l ON l.invitation=i.id
 WHERE i.id=inv AND i.status='published' AND l.status='active' AND l.starts_at<=extract(epoch FROM statement_timestamp())*1000 AND l.ends_at>extract(epoch FROM statement_timestamp())*1000
 AND (i.owner=waraq_private.current_uid() OR waraq_private.has_permission('invitations.read')) AND waraq_private.control_enabled()
$$;
REVOKE ALL ON FUNCTION waraq_private.control_share(text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION waraq_private.control_share(text) TO waraq_app;
CREATE FUNCTION waraq_private.administrative_overview() RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE stamp bigint:=floor(extract(epoch FROM statement_timestamp())*1000);recent jsonb;series jsonb;BEGIN
 IF NOT waraq_private.has_permission('reports.read') THEN RAISE EXCEPTION 'CONTROL_FORBIDDEN';END IF;
 SELECT coalesce(jsonb_agg(x),'[]') INTO recent FROM (SELECT r.id,r.invitation,r.status,r.days,r.snapshot::jsonb#>>'{data,title}' AS title FROM waraq_private.publication_requests r WHERE waraq_private.has_permission('requests.read') ORDER BY r.created_at DESC,r.id DESC LIMIT 5)x;
 SELECT jsonb_agg(jsonb_build_object('day',to_char(d,'MM-DD'),'count',(SELECT count(*) FROM waraq_private.publication_requests WHERE created_at>=extract(epoch FROM d)*1000 AND created_at<extract(epoch FROM d+interval '1 day')*1000)) ORDER BY d) INTO series FROM generate_series(date_trunc('day',statement_timestamp() AT TIME ZONE 'UTC')-interval '6 days',date_trunc('day',statement_timestamp() AT TIME ZONE 'UTC'),interval '1 day')d;
 RETURN jsonb_build_object('counts',jsonb_build_object('accounts',(SELECT count(*) FROM waraq_private.users),'invitations',(SELECT count(*) FROM waraq_private.invitations),'pending',(SELECT count(*) FROM waraq_private.publication_requests WHERE status='pending'),'active',(SELECT count(*) FROM waraq_private.invitation_leases l JOIN waraq_private.invitations i ON i.id=l.invitation WHERE i.status='published' AND l.status='active' AND l.ends_at>stamp),'expired',(SELECT count(*) FROM waraq_private.invitation_leases l JOIN waraq_private.invitations i ON i.id=l.invitation WHERE i.status='published' AND l.status='active' AND l.ends_at<=stamp)),'series',series,'recent',recent);
END $$;
REVOKE ALL ON FUNCTION waraq_private.administrative_overview() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION waraq_private.administrative_overview() TO waraq_app;
CREATE FUNCTION waraq_private.administrative_kinds() RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$BEGIN
 IF NOT waraq_private.has_permission('accounts.read') THEN RAISE EXCEPTION 'CONTROL_FORBIDDEN';END IF;
 RETURN coalesce((SELECT jsonb_object_agg(user_id,kind) FROM waraq_private.admin_identities),'{}'::jsonb);
END $$;
REVOKE ALL ON FUNCTION waraq_private.administrative_kinds() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION waraq_private.administrative_kinds() TO waraq_app;
CREATE POLICY staff_notification_scope ON waraq_private.notifications AS RESTRICTIVE FOR SELECT TO waraq_app
USING(NOT EXISTS(SELECT 1 FROM waraq_private.admin_identities identity_row WHERE identity_row.user_id=waraq_private.current_uid() AND identity_row.kind='staff') OR waraq_private.has_permission('notifications.read'));
