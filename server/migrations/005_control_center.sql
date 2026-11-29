-- Additive schema only. Existing publication behavior stays off until explicitly enabled.
CREATE TABLE IF NOT EXISTS control_policy(id INTEGER PRIMARY KEY CHECK(id=1),enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN(0,1)));
INSERT OR IGNORE INTO control_policy VALUES(1,0);
CREATE TABLE IF NOT EXISTS platform_settings(key TEXT PRIMARY KEY,value TEXT NOT NULL);
INSERT OR IGNORE INTO platform_settings VALUES('rental','{"packages":[{"days":7,"amount":null},{"days":14,"amount":null},{"days":30,"amount":null}],"currency":"IQD","terms":"يبدأ الإيجار من وقت الموافقة الإدارية. ينتهي وصول الضيوف والردود والوسائط عند انتهاء المدة. لا توجد بوابة دفع مرتبطة؛ التحقق المالي يدوي فقط.","instagram":"","tiktok":"","whatsapp":""}');
CREATE TABLE IF NOT EXISTS template_versions(
 id TEXT PRIMARY KEY,template_id TEXT NOT NULL REFERENCES templates,version INTEGER NOT NULL CHECK(version>0),
 definition TEXT NOT NULL CHECK(json_valid(definition)),created_at INTEGER NOT NULL,created_by TEXT REFERENCES users,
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
 snapshot TEXT NOT NULL CHECK(json_valid(snapshot)),pin_hash TEXT NOT NULL DEFAULT '',
 price_amount INTEGER CHECK(price_amount IS NULL OR price_amount>=0),price_currency TEXT NOT NULL,
 financial_status TEXT NOT NULL DEFAULT 'manual_unverified' CHECK(financial_status IN('manual_unverified','manual_verified')),
 reason TEXT NOT NULL DEFAULT '',created_at INTEGER NOT NULL,decided_at INTEGER,decided_by TEXT REFERENCES users,version INTEGER NOT NULL DEFAULT 1 CHECK(version>0)
);
CREATE UNIQUE INDEX IF NOT EXISTS one_pending_publication ON publication_requests(invitation) WHERE status='pending';
CREATE TABLE IF NOT EXISTS request_assets(request_id TEXT NOT NULL REFERENCES publication_requests,asset_id TEXT NOT NULL REFERENCES assets,PRIMARY KEY(request_id,asset_id));
CREATE INDEX IF NOT EXISTS request_asset_retention ON request_assets(asset_id);
CREATE INDEX IF NOT EXISTS publication_owner_page ON publication_requests(owner,created_at DESC,id DESC);
CREATE INDEX IF NOT EXISTS publication_status_page ON publication_requests(status,created_at DESC,id DESC);
CREATE TABLE IF NOT EXISTS invitation_leases(
 id TEXT PRIMARY KEY,invitation TEXT NOT NULL REFERENCES invitations,request_id TEXT UNIQUE NOT NULL REFERENCES publication_requests,
 starts_at INTEGER NOT NULL,ends_at INTEGER NOT NULL CHECK(ends_at>starts_at),
 status TEXT NOT NULL DEFAULT 'active' CHECK(status IN('active','superseded','revoked')),
 snapshot TEXT NOT NULL CHECK(json_valid(snapshot)),pin_hash TEXT NOT NULL DEFAULT '',
 version INTEGER NOT NULL DEFAULT 1 CHECK(version>0),created_at INTEGER NOT NULL,approved_by TEXT NOT NULL REFERENCES users
);
CREATE UNIQUE INDEX IF NOT EXISTS one_current_lease ON invitation_leases(invitation) WHERE status='active';
CREATE INDEX IF NOT EXISTS lease_expiry ON invitation_leases(status,ends_at);
CREATE TABLE IF NOT EXISTS admin_audit_events(
 id TEXT PRIMARY KEY,actor TEXT NOT NULL REFERENCES users,action TEXT NOT NULL,target TEXT NOT NULL,reason TEXT NOT NULL,details TEXT NOT NULL CHECK(json_valid(details)),created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS control_audit_page ON admin_audit_events(created_at DESC,id DESC);
CREATE TABLE IF NOT EXISTS notifications(
 id TEXT PRIMARY KEY,recipient TEXT NOT NULL REFERENCES users,request_id TEXT REFERENCES publication_requests,
 message TEXT NOT NULL,created_at INTEGER NOT NULL,read_at INTEGER
);
CREATE INDEX IF NOT EXISTS notification_owner_page ON notifications(recipient,created_at DESC,id DESC);
CREATE TRIGGER IF NOT EXISTS lease_required_for_rsvp BEFORE INSERT ON responses
WHEN (SELECT enabled FROM control_policy WHERE id=1)=1
AND NOT EXISTS(SELECT 1 FROM invitation_leases l JOIN invitations i ON i.id=l.invitation WHERE l.invitation=NEW.invitation AND i.status='published' AND l.status='active' AND l.starts_at<=CAST((julianday('now')-2440587.5)*86400000 AS INTEGER) AND l.ends_at>CAST((julianday('now')-2440587.5)*86400000 AS INTEGER))
BEGIN SELECT RAISE(ABORT,'RENTAL_EXPIRED'); END;
