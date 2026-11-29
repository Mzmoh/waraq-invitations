-- REVIEW ONLY: do not apply to an existing service without an approved migration plan.
SET search_path=waraq_private,pg_catalog;
-- Additive schema only. Existing publication behavior stays off until explicitly enabled.
CREATE TABLE IF NOT EXISTS control_policy(id INTEGER PRIMARY KEY CHECK(id=1),enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN(0,1)));
INSERT INTO control_policy VALUES(1,0) ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS platform_settings(key TEXT PRIMARY KEY,value TEXT NOT NULL);
INSERT INTO platform_settings VALUES('rental','{"packages":[{"days":7,"amount":null},{"days":14,"amount":null},{"days":30,"amount":null}],"currency":"IQD","terms":"يبدأ الإيجار من وقت الموافقة الإدارية. ينتهي وصول الضيوف والردود والوسائط عند انتهاء المدة. لا توجد بوابة دفع مرتبطة؛ التحقق المالي يدوي فقط.","instagram":"","tiktok":"","whatsapp":""}') ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS template_versions(
 id TEXT PRIMARY KEY,template_id TEXT NOT NULL REFERENCES templates,version INTEGER NOT NULL CHECK(version>0),
 definition TEXT NOT NULL CHECK(jsonb_typeof(definition::jsonb)='object'),created_at bigint NOT NULL,created_by TEXT REFERENCES users,
 UNIQUE(template_id,version)
);
CREATE TABLE IF NOT EXISTS template_catalog(
 template_id TEXT PRIMARY KEY REFERENCES templates,current_version TEXT NOT NULL REFERENCES template_versions,
 status TEXT NOT NULL CHECK(status IN('draft','published','hidden')),sort_order INTEGER NOT NULL DEFAULT 0,featured INTEGER NOT NULL DEFAULT 0 CHECK(featured IN(0,1))
);
CREATE TABLE IF NOT EXISTS invitation_template_versions(invitation TEXT PRIMARY KEY REFERENCES invitations ON DELETE CASCADE,version_id TEXT NOT NULL REFERENCES template_versions);
CREATE TABLE IF NOT EXISTS template_drafts(template_id TEXT PRIMARY KEY REFERENCES templates,version_id TEXT NOT NULL REFERENCES template_versions);
CREATE TABLE IF NOT EXISTS publication_requests(
 id TEXT PRIMARY KEY,invitation TEXT NOT NULL REFERENCES invitations,owner TEXT NOT NULL REFERENCES users,
 days INTEGER NOT NULL CHECK(days BETWEEN 1 AND 365),note TEXT NOT NULL DEFAULT '',
 status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN('pending','approved','rejected','cancelled')),
 snapshot TEXT NOT NULL CHECK(jsonb_typeof(snapshot::jsonb)='object'),pin_hash TEXT NOT NULL DEFAULT '',
 price_amount INTEGER CHECK(price_amount IS NULL OR price_amount>=0),price_currency TEXT NOT NULL,
 financial_status TEXT NOT NULL DEFAULT 'manual_unverified' CHECK(financial_status IN('manual_unverified','manual_verified')),
 reason TEXT NOT NULL DEFAULT '',created_at bigint NOT NULL,decided_at bigint,decided_by TEXT REFERENCES users,version INTEGER NOT NULL DEFAULT 1 CHECK(version>0)
);
CREATE UNIQUE INDEX IF NOT EXISTS one_pending_publication ON publication_requests(invitation) WHERE status='pending';
CREATE TABLE IF NOT EXISTS request_assets(request_id TEXT NOT NULL REFERENCES publication_requests,asset_id TEXT NOT NULL REFERENCES assets,PRIMARY KEY(request_id,asset_id));
CREATE INDEX IF NOT EXISTS request_asset_retention ON request_assets(asset_id);
CREATE INDEX IF NOT EXISTS publication_owner_page ON publication_requests(owner,created_at DESC,id DESC);
CREATE INDEX IF NOT EXISTS publication_status_page ON publication_requests(status,created_at DESC,id DESC);
CREATE TABLE IF NOT EXISTS invitation_leases(
 id TEXT PRIMARY KEY,invitation TEXT NOT NULL REFERENCES invitations,request_id TEXT UNIQUE NOT NULL REFERENCES publication_requests,
 starts_at bigint NOT NULL,ends_at bigint NOT NULL CHECK(ends_at>starts_at),
 status TEXT NOT NULL DEFAULT 'active' CHECK(status IN('active','superseded','revoked')),
 snapshot TEXT NOT NULL CHECK(jsonb_typeof(snapshot::jsonb)='object'),pin_hash TEXT NOT NULL DEFAULT '',
 version INTEGER NOT NULL DEFAULT 1 CHECK(version>0),created_at bigint NOT NULL,approved_by TEXT NOT NULL REFERENCES users
);
CREATE UNIQUE INDEX IF NOT EXISTS one_current_lease ON invitation_leases(invitation) WHERE status='active';
CREATE INDEX IF NOT EXISTS lease_expiry ON invitation_leases(status,ends_at);
CREATE TABLE IF NOT EXISTS admin_audit_events(
 id TEXT PRIMARY KEY,actor TEXT NOT NULL REFERENCES users,action TEXT NOT NULL,target TEXT NOT NULL,reason TEXT NOT NULL,details TEXT NOT NULL CHECK(jsonb_typeof(details::jsonb)='object'),created_at bigint NOT NULL
);
CREATE INDEX IF NOT EXISTS control_audit_page ON admin_audit_events(created_at DESC,id DESC);
CREATE TABLE IF NOT EXISTS notifications(
 id TEXT PRIMARY KEY,recipient TEXT NOT NULL REFERENCES users,request_id TEXT REFERENCES publication_requests,
 message TEXT NOT NULL,created_at bigint NOT NULL,read_at bigint
);
CREATE INDEX IF NOT EXISTS notification_owner_page ON notifications(recipient,created_at DESC,id DESC);

CREATE FUNCTION waraq_private.control_enabled() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$ SELECT enabled=1 FROM waraq_private.control_policy WHERE id=1 $$;
CREATE FUNCTION waraq_private.control_lease_visible(inv text) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE l waraq_private.invitation_leases; i waraq_private.invitations; stamp bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 SELECT * INTO i FROM waraq_private.invitations WHERE id=inv AND status='published';IF NOT FOUND THEN RETURN false;END IF;
 SELECT * INTO l FROM waraq_private.invitation_leases WHERE invitation=inv AND status='active' AND starts_at<=stamp AND ends_at>stamp;IF NOT FOUND THEN RETURN false;END IF;
 i.pinhash:=l.pin_hash;RETURN l.snapshot::jsonb#>>'{settings,privacy}'<>'pin' OR waraq_private.pin_granted(i);
END $$;
CREATE FUNCTION waraq_private.control_asset_allowed(media text) RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT EXISTS(SELECT 1 FROM waraq_private.request_assets a JOIN waraq_private.invitation_leases l ON l.request_id=a.request_id WHERE a.asset_id=media AND waraq_private.control_lease_visible(l.invitation) AND l.status='active')
$$;
CREATE FUNCTION waraq_private.control_publication(s text) RETURNS TABLE(id text,slug text,templateid text,pinhash text,data text,settings text,templatedefinition text,leaseexpiresat bigint) LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE l waraq_private.invitation_leases;i waraq_private.invitations;visible boolean;stamp bigint:=floor(extract(epoch FROM clock_timestamp())*1000);
BEGIN
 IF NOT waraq_private.control_enabled() THEN RETURN;END IF;
 SELECT x.* INTO i FROM waraq_private.invitations x WHERE x.slug=s AND x.status='published';IF NOT FOUND THEN RETURN;END IF;
 SELECT x.* INTO l FROM waraq_private.invitation_leases x WHERE x.invitation=i.id AND x.status='active' AND x.starts_at<=stamp AND x.ends_at>stamp;IF NOT FOUND THEN RETURN;END IF;
 visible:=waraq_private.control_lease_visible(i.id);
 RETURN QUERY SELECT i.id,i.slug,(l.snapshot::jsonb->>'templateId'),l.pin_hash,CASE WHEN visible THEN (l.snapshot::jsonb->'data')::text ELSE '{}' END,CASE WHEN visible THEN (l.snapshot::jsonb->'settings')::text ELSE '{"privacy":"pin"}' END,CASE WHEN visible THEN (l.snapshot::jsonb->'templateDefinition')::text ELSE NULL END,l.ends_at;
END $$;
CREATE FUNCTION waraq_private.control_rsvp_allowed(inv text,people integer) RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT waraq_private.control_lease_visible(inv) AND EXISTS(SELECT 1 FROM waraq_private.invitation_leases l WHERE l.invitation=inv AND l.status='active' AND coalesce((l.snapshot::jsonb#>>'{settings,rsvpEnabled}')::boolean,false) AND people<=coalesce((l.snapshot::jsonb#>>'{settings,maxGuests}')::integer,0))
$$;
CREATE FUNCTION waraq_private.control_public_state(s text) RETURNS text LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT CASE WHEN i.status='archived' OR l.status='revoked' THEN 'revoked' WHEN l.ends_at<=floor(extract(epoch FROM clock_timestamp())*1000)::bigint THEN 'expired' ELSE NULL END FROM waraq_private.invitations i JOIN waraq_private.invitation_leases l ON l.invitation=i.id WHERE i.slug=s AND waraq_private.control_enabled() ORDER BY CASE WHEN l.status='active' THEN 0 ELSE 1 END,l.created_at DESC,l.id DESC LIMIT 1
$$;
CREATE OR REPLACE FUNCTION waraq_private.guest_metadata(s text) RETURNS TABLE(id text,slug text,templateid text,pinhash text,data text,settings text) LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT x.id,x.slug,x.templateid,x.pinhash,x.data,x.settings FROM waraq_private.control_publication(s) x WHERE waraq_private.control_enabled()
 UNION ALL SELECT i.id,i.slug,i.templateid,i.pinhash,'{}'::text,'{"privacy":"pin"}'::text FROM waraq_private.invitations i JOIN waraq_private.templates t ON t.id=i.templateid JOIN waraq_private.categories c ON c.id=t.category WHERE NOT waraq_private.control_enabled() AND i.slug=s AND i.status='published' AND t.published=1 AND c.published=1 AND i.settings::jsonb->>'privacy'='pin'
$$;
CREATE FUNCTION waraq_private.control_audit(kind text,object text,why text,extra jsonb) RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog AS $$
 INSERT INTO waraq_private.admin_audit_events VALUES(pg_catalog.gen_random_uuid()::text, waraq_private.current_uid(),kind,object,coalesce(why,''),extra::text,floor(extract(epoch FROM clock_timestamp())*1000)::bigint)
$$;
CREATE FUNCTION waraq_private.control_notify(recipient_id text,request_id text,message_text text) RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog AS $$
 INSERT INTO waraq_private.notifications VALUES(pg_catalog.gen_random_uuid()::text,recipient_id,request_id,message_text,floor(extract(epoch FROM clock_timestamp())*1000)::bigint,NULL)
$$;

CREATE FUNCTION waraq_private.control_action(kind text,target text,b jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE uid text:=waraq_private.current_uid();stamp bigint:=floor(extract(epoch FROM clock_timestamp())*1000);i waraq_private.invitations;r waraq_private.publication_requests;l waraq_private.invitation_leases;v waraq_private.template_versions;c waraq_private.template_catalog;d jsonb;cfg jsonb;price jsonb;snap jsonb;rid text;vid text;revision integer;days integer;why text;state text;ending bigint;admin_id text;affected integer;
BEGIN
 IF uid IS NULL THEN RAISE EXCEPTION 'CONTROL_AUTH_REQUIRED';END IF;
 IF NOT waraq_private.control_enabled() THEN RAISE EXCEPTION 'CONTROL_DISABLED';END IF;
 IF jsonb_typeof(b)<>'object' THEN RAISE EXCEPTION 'CONTROL_INVALID_INPUT';END IF;
 IF kind NOT IN('request','cancel','archive','read') AND NOT waraq_private.is_admin() THEN RAISE EXCEPTION 'CONTROL_FORBIDDEN';END IF;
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
  FOR admin_id IN SELECT u.id FROM waraq_private.users u WHERE u.role='admin' LOOP PERFORM waraq_private.control_notify(admin_id,rid,'طلب نشر جديد بانتظار المراجعة.');END LOOP;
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
 ELSIF kind='archive' THEN
  SELECT * INTO i FROM waraq_private.invitations WHERE id=target AND owner=uid FOR UPDATE;IF NOT FOUND THEN RAISE EXCEPTION 'CONTROL_NOT_FOUND';END IF;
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

-- New tables are private. Writes only pass through the authenticated command function.
CREATE FUNCTION waraq_private.control_version_readable(ver text) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT waraq_private.is_admin() OR EXISTS(SELECT 1 FROM waraq_private.template_catalog c WHERE c.current_version=ver AND c.status='published') OR EXISTS(SELECT 1 FROM waraq_private.invitation_template_versions p JOIN waraq_private.invitations i ON i.id=p.invitation WHERE p.version_id=ver AND i.owner=waraq_private.current_uid())
$$;
CREATE FUNCTION waraq_private.control_can_pin(inv text,ver text) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT EXISTS(SELECT 1 FROM waraq_private.invitations i JOIN waraq_private.template_versions v ON v.template_id=i.templateid WHERE i.id=inv AND i.owner=waraq_private.current_uid() AND v.id=ver AND (EXISTS(SELECT 1 FROM waraq_private.template_catalog c WHERE c.current_version=ver AND c.status='published') OR EXISTS(SELECT 1 FROM waraq_private.invitation_template_versions p JOIN waraq_private.invitations old ON old.id=p.invitation WHERE p.version_id=ver AND old.owner=waraq_private.current_uid())))
$$;
DO $$DECLARE tab text;BEGIN FOREACH tab IN ARRAY ARRAY['control_policy','platform_settings','template_versions','template_catalog','template_drafts','invitation_template_versions','publication_requests','request_assets','invitation_leases','admin_audit_events','notifications'] LOOP EXECUTE format('ALTER TABLE waraq_private.%I ENABLE ROW LEVEL SECURITY',tab);EXECUTE format('REVOKE ALL ON waraq_private.%I FROM PUBLIC,anon,authenticated',tab);EXECUTE format('GRANT SELECT ON waraq_private.%I TO waraq_app',tab);END LOOP;END $$;
CREATE POLICY control_flag_read ON waraq_private.control_policy FOR SELECT TO waraq_app USING(true);
CREATE POLICY control_settings_read ON waraq_private.platform_settings FOR SELECT TO waraq_app USING(true);
CREATE POLICY control_catalog_read ON waraq_private.template_catalog FOR SELECT TO waraq_app USING(status='published' OR waraq_private.is_admin());
CREATE POLICY control_version_read ON waraq_private.template_versions FOR SELECT TO waraq_app USING(waraq_private.control_version_readable(id));
CREATE POLICY control_draft_read ON waraq_private.template_drafts FOR SELECT TO waraq_app USING(waraq_private.is_admin());
CREATE POLICY control_pin_read ON waraq_private.invitation_template_versions FOR SELECT TO waraq_app USING(waraq_private.is_admin() OR EXISTS(SELECT 1 FROM waraq_private.invitations i WHERE i.id=invitation AND i.owner=(SELECT waraq_private.current_uid())));
GRANT INSERT ON waraq_private.invitation_template_versions TO waraq_app;
CREATE POLICY control_pin_create ON waraq_private.invitation_template_versions FOR INSERT TO waraq_app WITH CHECK(waraq_private.control_can_pin(invitation,version_id));
CREATE POLICY control_request_read ON waraq_private.publication_requests FOR SELECT TO waraq_app USING(owner=(SELECT waraq_private.current_uid()) OR waraq_private.is_admin());
CREATE POLICY control_lease_read ON waraq_private.invitation_leases FOR SELECT TO waraq_app USING(waraq_private.is_admin() OR invitation IN(SELECT id FROM waraq_private.invitations WHERE owner=(SELECT waraq_private.current_uid())));
CREATE POLICY control_request_asset_read ON waraq_private.request_assets FOR SELECT TO waraq_app USING(waraq_private.is_admin() OR request_id IN(SELECT id FROM waraq_private.publication_requests WHERE owner=(SELECT waraq_private.current_uid())));
CREATE POLICY control_audit_read ON waraq_private.admin_audit_events FOR SELECT TO waraq_app USING(waraq_private.is_admin());
CREATE POLICY control_notification_read ON waraq_private.notifications FOR SELECT TO waraq_app USING(recipient=(SELECT waraq_private.current_uid()));
CREATE POLICY control_admin_accounts ON waraq_private.users FOR SELECT TO waraq_app USING(waraq_private.control_enabled() AND waraq_private.is_admin());
DROP POLICY invitation_read ON waraq_private.invitations;
CREATE POLICY invitation_read ON waraq_private.invitations FOR SELECT TO waraq_app USING(owner=(SELECT waraq_private.current_uid()) OR (waraq_private.control_enabled() AND waraq_private.is_admin()) OR (NOT waraq_private.control_enabled() AND status='published' AND EXISTS(SELECT 1 FROM waraq_private.templates t JOIN waraq_private.categories c ON c.id=t.category WHERE t.id=templateid AND t.published=1 AND c.published=1) AND (settings::jsonb->>'privacy'<>'pin' OR waraq_private.pin_granted(invitations))));
DROP POLICY asset_read ON waraq_private.assets;
CREATE POLICY asset_read ON waraq_private.assets FOR SELECT TO waraq_app USING(owner=(SELECT waraq_private.current_uid()) OR (waraq_private.control_enabled() AND (waraq_private.is_admin() OR waraq_private.control_asset_allowed(id))) OR (NOT waraq_private.control_enabled() AND EXISTS(SELECT 1 FROM waraq_private.invitation_assets a JOIN waraq_private.invitations i ON i.id=a.invitation WHERE a.asset=assets.id AND i.status='published')));
CREATE POLICY control_asset_retention ON waraq_private.assets AS RESTRICTIVE FOR DELETE TO waraq_app USING(NOT waraq_private.control_enabled() OR NOT EXISTS(SELECT 1 FROM waraq_private.request_assets a WHERE a.asset_id=assets.id));
DROP POLICY reply_insert ON waraq_private.responses;
CREATE POLICY reply_insert ON waraq_private.responses FOR INSERT TO waraq_app WITH CHECK((waraq_private.control_enabled() AND waraq_private.control_rsvp_allowed(invitation,count)) OR (NOT waraq_private.control_enabled() AND EXISTS(SELECT 1 FROM waraq_private.invitations i JOIN waraq_private.templates t ON t.id=i.templateid JOIN waraq_private.categories c ON c.id=t.category WHERE i.id=invitation AND i.status='published' AND t.published=1 AND c.published=1 AND (i.settings::jsonb->>'rsvpEnabled')::boolean AND count<=(i.settings::jsonb->>'maxGuests')::integer)));
DROP POLICY report_insert ON waraq_private.reports;
CREATE POLICY report_insert ON waraq_private.reports FOR INSERT TO waraq_app WITH CHECK((waraq_private.control_enabled() AND waraq_private.control_lease_visible(invitation)) OR (NOT waraq_private.control_enabled() AND EXISTS(SELECT 1 FROM waraq_private.invitations i WHERE i.id=invitation AND i.status='published')));
DROP POLICY receipt_access ON waraq_private.response_receipts;
CREATE POLICY receipt_access ON waraq_private.response_receipts TO waraq_app USING((waraq_private.control_enabled() AND waraq_private.control_lease_visible(invitation)) OR (NOT waraq_private.control_enabled() AND EXISTS(SELECT 1 FROM waraq_private.invitations i WHERE i.id=invitation AND i.status='published'))) WITH CHECK((waraq_private.control_enabled() AND waraq_private.control_rsvp_allowed(invitation,0)) OR (NOT waraq_private.control_enabled() AND EXISTS(SELECT 1 FROM waraq_private.invitations i WHERE i.id=invitation AND i.status='published' AND (i.settings::jsonb->>'rsvpEnabled')::boolean)));
REVOKE ALL ON FUNCTION waraq_private.control_enabled(),waraq_private.control_lease_visible(text),waraq_private.control_asset_allowed(text),waraq_private.control_publication(text),waraq_private.control_rsvp_allowed(text,integer),waraq_private.control_audit(text,text,text,jsonb),waraq_private.control_notify(text,text,text),waraq_private.control_action(text,text,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION waraq_private.control_enabled(),waraq_private.control_lease_visible(text),waraq_private.control_asset_allowed(text),waraq_private.control_publication(text),waraq_private.control_rsvp_allowed(text,integer),waraq_private.control_action(text,text,jsonb) TO waraq_app;
REVOKE ALL ON FUNCTION waraq_private.control_version_readable(text),waraq_private.control_can_pin(text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION waraq_private.control_version_readable(text),waraq_private.control_can_pin(text,text) TO waraq_app;
REVOKE ALL ON FUNCTION waraq_private.control_public_state(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION waraq_private.control_public_state(text) TO waraq_app;
