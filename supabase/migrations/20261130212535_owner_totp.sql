-- REVIEW ONLY. Owner approval is required before any hosted execution.
BEGIN;
SET search_path=waraq_private,pg_catalog;
CREATE TABLE owner_factors(
 user_id TEXT PRIMARY KEY REFERENCES admin_identities ON DELETE CASCADE,
 enabled bigint NOT NULL DEFAULT 0 CHECK(enabled IN(0,1)),
 secret_ciphertext TEXT,pending_ciphertext TEXT,pending_expires bigint,pending_session TEXT,
 last_step bigint NOT NULL DEFAULT -1,generation bigint NOT NULL DEFAULT 0 CHECK(generation>=0)
);
CREATE TABLE factor_recovery(user_id TEXT NOT NULL REFERENCES owner_factors ON DELETE CASCADE,hash TEXT NOT NULL,generation bigint NOT NULL,PRIMARY KEY(user_id,hash));
CREATE TABLE factor_challenges(hash TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES admin_identities ON DELETE CASCADE,identity_version bigint NOT NULL,generation bigint NOT NULL,expires bigint NOT NULL,attempts bigint NOT NULL DEFAULT 0 CHECK(attempts>=0));
CREATE INDEX factor_challenge_owner ON factor_challenges(user_id);
CREATE TABLE factor_sessions(hash TEXT PRIMARY KEY REFERENCES admin_sessions ON DELETE CASCADE,generation bigint NOT NULL,method TEXT NOT NULL CHECK(method IN('totp','recovery')),verified_at bigint NOT NULL);

CREATE OR REPLACE FUNCTION waraq_private.current_uid() RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT s.userid FROM waraq_private.sessions s LEFT JOIN waraq_private.admin_identities i ON i.user_id=s.userid
 WHERE s.hash=current_setting('waraq.session_hash',true) AND s.expires>extract(epoch FROM statement_timestamp())*1000
 AND (i.user_id IS NULL OR (i.status='active' AND EXISTS(SELECT 1 FROM waraq_private.admin_sessions a WHERE a.hash=s.hash AND a.user_id=i.user_id AND a.version=i.version)))
 AND NOT EXISTS(SELECT 1 FROM waraq_private.owner_factors f WHERE f.user_id=s.userid AND f.enabled=1 AND NOT EXISTS(SELECT 1 FROM waraq_private.factor_sessions proof WHERE proof.hash=s.hash AND proof.generation=f.generation))
$$;
ALTER FUNCTION waraq_private.admin_command(text,text,jsonb) RENAME TO admin_command_without_mfa;
REVOKE ALL ON FUNCTION waraq_private.admin_command_without_mfa(text,text,jsonb) FROM PUBLIC,anon,authenticated,waraq_app;
CREATE FUNCTION waraq_private.admin_command(kind text,target text,b jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$BEGIN
 IF kind IN('login','security') AND EXISTS(SELECT 1 FROM waraq_private.owner_factors f WHERE f.user_id=target AND f.enabled=1) THEN RAISE EXCEPTION 'CONTROL_AUTH_REQUIRED';END IF;
 RETURN waraq_private.admin_command_without_mfa(kind,target,b);
END $$;
CREATE FUNCTION waraq_private.factor_read(uid text) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$SELECT to_jsonb(f) FROM waraq_private.owner_factors f WHERE f.user_id=uid$$;
CREATE FUNCTION waraq_private.factor_challenge(h text) RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT to_jsonb(c)||jsonb_build_object('secret_ciphertext',f.secret_ciphertext,'last_step',f.last_step) FROM waraq_private.factor_challenges c JOIN waraq_private.owner_factors f ON f.user_id=c.user_id JOIN waraq_private.admin_identities i ON i.user_id=c.user_id
 WHERE c.hash=h AND c.expires>extract(epoch FROM statement_timestamp())*1000 AND c.attempts<=6 AND f.enabled=1 AND f.generation=c.generation AND i.version=c.identity_version AND i.status='active'
$$;
CREATE FUNCTION waraq_private.factor_status(uid text) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$BEGIN
 IF waraq_private.current_uid() IS DISTINCT FROM uid OR NOT waraq_private.is_admin() THEN RAISE EXCEPTION 'MFA_OWNER_ONLY';END IF;
 RETURN jsonb_build_object('enabled',coalesce((SELECT enabled=1 FROM waraq_private.owner_factors WHERE user_id=uid),false),'recoveryRemaining',(SELECT count(*) FROM waraq_private.factor_recovery WHERE user_id=uid),'recoverDeviceAvailable',EXISTS(SELECT 1 FROM waraq_private.factor_sessions WHERE hash=current_setting('waraq.session_hash',true) AND method='recovery' AND verified_at>extract(epoch FROM statement_timestamp())*1000-300000));
END $$;
CREATE FUNCTION waraq_private.factor_command(kind text,target text,b jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE uid text;h text:=current_setting('waraq.session_hash',true);stamp bigint:=floor(extract(epoch FROM clock_timestamp())*1000);i waraq_private.admin_identities;f waraq_private.owner_factors;c waraq_private.factor_challenges;method_name text;generation_new bigint;affected integer;event_name text;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended('waraq:administration',0));uid:=waraq_private.current_uid();
 IF jsonb_typeof(b) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'MFA_INVALID_INPUT';END IF;
 IF kind='cancel' THEN DELETE FROM waraq_private.factor_challenges WHERE hash=b->>'challengeHash';RETURN '{"ok":true}';END IF;
 SELECT * INTO i FROM waraq_private.admin_identities WHERE user_id=target;SELECT * INTO f FROM waraq_private.owner_factors WHERE user_id=target;
 IF kind='challenge' THEN
  IF i.user_id IS NULL OR i.kind<>'owner' OR i.status<>'active' OR i.version<>(b->>'version')::bigint OR f.enabled IS DISTINCT FROM 1 OR f.generation<>(b->>'generation')::bigint OR b->>'challengeHash'!~'^[a-f0-9]{64}$' OR (b->>'expires')::bigint NOT BETWEEN stamp+1000 AND stamp+301000 THEN RAISE EXCEPTION 'MFA_INVALID';END IF;
  DELETE FROM waraq_private.factor_challenges WHERE user_id=target OR expires<=stamp;INSERT INTO waraq_private.factor_challenges VALUES(b->>'challengeHash',target,i.version,f.generation,(b->>'expires')::bigint,0);RETURN '{"ok":true}';
 ELSIF kind='attempt' THEN
  UPDATE waraq_private.factor_challenges SET attempts=attempts+1 WHERE hash=b->>'challengeHash' AND expires>stamp AND attempts<6;GET DIAGNOSTICS affected=ROW_COUNT;IF affected<>1 THEN RAISE EXCEPTION 'MFA_INVALID';END IF;RETURN '{"ok":true}';
 ELSIF kind='complete' THEN
  SELECT * INTO c FROM waraq_private.factor_challenges WHERE hash=b->>'challengeHash' AND expires>stamp AND attempts<=6 FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'MFA_INVALID';END IF;SELECT * INTO i FROM waraq_private.admin_identities WHERE user_id=c.user_id;SELECT * INTO f FROM waraq_private.owner_factors WHERE user_id=c.user_id;
  IF i.status<>'active' OR i.version<>c.identity_version OR f.enabled IS DISTINCT FROM 1 OR f.generation<>c.generation THEN RAISE EXCEPTION 'MFA_INVALID';END IF;
  IF jsonb_typeof(b->'step')='number' AND (b->>'step')::bigint>f.last_step THEN UPDATE waraq_private.owner_factors SET last_step=(b->>'step')::bigint WHERE user_id=c.user_id;method_name:='totp';
  ELSE DELETE FROM waraq_private.factor_recovery WHERE user_id=c.user_id AND hash=b->>'recoveryHash' AND generation=f.generation;GET DIAGNOSTICS affected=ROW_COUNT;IF affected<>1 THEN RAISE EXCEPTION 'MFA_INVALID';END IF;method_name:='recovery';END IF;
  IF b->>'sessionHash'!~'^[a-f0-9]{64}$' OR (b->>'sessionExpires')::bigint NOT BETWEEN stamp+1000 AND stamp+28810000 THEN RAISE EXCEPTION 'MFA_INVALID_INPUT';END IF;
  DELETE FROM waraq_private.factor_challenges WHERE user_id=c.user_id;DELETE FROM waraq_private.sessions WHERE hash=h;INSERT INTO waraq_private.sessions VALUES(b->>'sessionHash',c.user_id,(b->>'sessionExpires')::bigint);INSERT INTO waraq_private.admin_sessions VALUES(b->>'sessionHash',c.user_id,i.version);INSERT INTO waraq_private.factor_sessions VALUES(b->>'sessionHash',f.generation,method_name,stamp);UPDATE waraq_private.admin_identities SET last_login=stamp WHERE user_id=c.user_id;
  INSERT INTO waraq_private.admin_audit_events VALUES(gen_random_uuid()::text,c.user_id,'owner_mfa_login',c.user_id,'','{}',stamp);RETURN '{"ok":true}';
 END IF;
 IF uid IS DISTINCT FROM target OR i.kind IS DISTINCT FROM 'owner' OR NOT waraq_private.is_admin() THEN RAISE EXCEPTION 'MFA_OWNER_ONLY';END IF;
 IF kind='start' THEN
  IF f.enabled=1 THEN RAISE EXCEPTION 'MFA_CONFLICT';END IF;IF coalesce(b->>'ciphertext','')!~'^v1\.' OR (b->>'expires')::bigint NOT BETWEEN stamp+1000 AND stamp+601000 THEN RAISE EXCEPTION 'MFA_INVALID_INPUT';END IF;
  INSERT INTO waraq_private.owner_factors(user_id) VALUES(target) ON CONFLICT DO NOTHING;UPDATE waraq_private.owner_factors SET pending_ciphertext=b->>'ciphertext',pending_expires=(b->>'expires')::bigint,pending_session=h WHERE user_id=target;RETURN '{"ok":true}';
 ELSIF kind='enable' THEN
  IF f.user_id IS NULL OR f.enabled=1 OR f.pending_session IS DISTINCT FROM h OR f.pending_expires<=stamp OR f.pending_ciphertext IS DISTINCT FROM b->>'expectedPending' OR jsonb_typeof(b->'step') IS DISTINCT FROM 'number' OR (b->>'step')::bigint<0 THEN RAISE EXCEPTION 'MFA_CONFLICT';END IF;
  generation_new:=f.generation+1;UPDATE waraq_private.owner_factors SET enabled=1,secret_ciphertext=pending_ciphertext,pending_ciphertext=NULL,pending_expires=NULL,pending_session=NULL,last_step=(b->>'step')::bigint,generation=generation_new WHERE user_id=target;event_name:='owner_mfa_enabled';
 ELSE
  IF f.enabled IS DISTINCT FROM 1 OR f.generation<>(b->>'generation')::bigint THEN RAISE EXCEPTION 'MFA_CONFLICT';END IF;
  IF kind='recover-device' THEN
   IF NOT EXISTS(SELECT 1 FROM waraq_private.factor_sessions WHERE hash=h AND generation=f.generation AND method='recovery' AND verified_at>stamp-300000) THEN RAISE EXCEPTION 'MFA_INVALID';END IF;
  ELSIF jsonb_typeof(b->'step')='number' AND (b->>'step')::bigint>f.last_step THEN UPDATE waraq_private.owner_factors SET last_step=(b->>'step')::bigint WHERE user_id=target;
  ELSE DELETE FROM waraq_private.factor_recovery WHERE user_id=target AND hash=b->>'recoveryHash' AND generation=f.generation;GET DIAGNOSTICS affected=ROW_COUNT;IF affected<>1 THEN RAISE EXCEPTION 'MFA_INVALID';END IF;END IF;
  IF kind IN('disable','recover-device') THEN UPDATE waraq_private.owner_factors SET enabled=0,secret_ciphertext=NULL,pending_ciphertext=NULL,pending_expires=NULL,pending_session=NULL,last_step=-1,generation=generation+1 WHERE user_id=target;DELETE FROM waraq_private.factor_recovery WHERE user_id=target;event_name:=CASE kind WHEN 'disable' THEN 'owner_mfa_disabled' ELSE 'owner_mfa_device_recovered' END;
  ELSIF kind='regenerate' THEN generation_new:=f.generation+1;UPDATE waraq_private.owner_factors SET generation=generation_new WHERE user_id=target;event_name:='owner_mfa_recovery_rotated';
  ELSIF kind='security' THEN
   IF i.version<>(b->>'identityVersion')::bigint OR b->>'username'!~'^[a-z][a-z0-9._-]{3,39}$' OR b->>'password'!~'^[a-f0-9]{32}\.[a-f0-9]{128}$' THEN RAISE EXCEPTION 'MFA_CONFLICT';END IF;
   UPDATE waraq_private.users SET password=b->>'password' WHERE id=target;UPDATE waraq_private.admin_identities SET username=b->>'username',version=version+1 WHERE user_id=target;DELETE FROM waraq_private.account_tokens WHERE userid=target;event_name:='owner_security_changed';
  ELSE RAISE EXCEPTION 'MFA_INVALID_INPUT';END IF;
 END IF;
 IF kind IN('enable','regenerate') THEN
  IF jsonb_typeof(b->'recoveryHashes') IS DISTINCT FROM 'array' OR jsonb_array_length(b->'recoveryHashes')<>10 OR EXISTS(SELECT 1 FROM jsonb_array_elements_text(b->'recoveryHashes') x WHERE x!~'^[a-f0-9]{64}$') THEN RAISE EXCEPTION 'MFA_INVALID_INPUT';END IF;
  DELETE FROM waraq_private.factor_recovery WHERE user_id=target;INSERT INTO waraq_private.factor_recovery SELECT target,x,generation_new FROM jsonb_array_elements_text(b->'recoveryHashes') x;
 END IF;
 DELETE FROM waraq_private.sessions WHERE userid=target;DELETE FROM waraq_private.factor_challenges WHERE user_id=target;INSERT INTO waraq_private.admin_audit_events VALUES(gen_random_uuid()::text,target,event_name,target,'','{}',stamp);RETURN '{"ok":true}';
EXCEPTION WHEN unique_violation THEN RAISE EXCEPTION 'MFA_CONFLICT';END $$;
DO $$DECLARE tab text;BEGIN FOREACH tab IN ARRAY ARRAY['owner_factors','factor_recovery','factor_challenges','factor_sessions'] LOOP EXECUTE format('ALTER TABLE waraq_private.%I ENABLE ROW LEVEL SECURITY',tab);EXECUTE format('ALTER TABLE waraq_private.%I FORCE ROW LEVEL SECURITY',tab);EXECUTE format('REVOKE ALL ON waraq_private.%I FROM PUBLIC,anon,authenticated,waraq_app',tab);END LOOP;END $$;
REVOKE ALL ON FUNCTION waraq_private.admin_command(text,text,jsonb),waraq_private.factor_read(text),waraq_private.factor_challenge(text),waraq_private.factor_status(text),waraq_private.factor_command(text,text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION waraq_private.admin_command(text,text,jsonb),waraq_private.factor_read(text),waraq_private.factor_challenge(text),waraq_private.factor_status(text),waraq_private.factor_command(text,text,jsonb) TO waraq_app;
-- Preserve the state machine; distinguish a staff administrative archive from a customer archive.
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
  PERFORM waraq_private.control_audit(CASE WHEN kind='invitation_manage' THEN 'staff_archived' ELSE 'owner_archived' END,target,'أرشفة الدعوة وإيقاف رابطها.','{}');RETURN '{"ok":true}';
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
COMMIT;
