-- Additive local migration. Hosted PostgreSQL has a separate reviewed migration.
CREATE TABLE IF NOT EXISTS admin_identities(
 user_id TEXT PRIMARY KEY REFERENCES users ON DELETE CASCADE,
 username TEXT NOT NULL UNIQUE COLLATE NOCASE,
 kind TEXT NOT NULL CHECK(kind IN('owner','staff')),
 name TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN('invited','active','suspended')),
 role_label TEXT NOT NULL DEFAULT '', version INTEGER NOT NULL DEFAULT 1 CHECK(version>0),
 last_login INTEGER,last_activity INTEGER,created_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS single_platform_owner ON admin_identities(kind) WHERE kind='owner';
CREATE INDEX IF NOT EXISTS admin_identity_page ON admin_identities(kind,created_at DESC,user_id);
CREATE TABLE IF NOT EXISTS staff_permissions(user_id TEXT NOT NULL REFERENCES admin_identities ON DELETE CASCADE,permission TEXT NOT NULL,PRIMARY KEY(user_id,permission));
CREATE TABLE IF NOT EXISTS admin_sessions(hash TEXT PRIMARY KEY REFERENCES sessions ON DELETE CASCADE,user_id TEXT NOT NULL REFERENCES admin_identities ON DELETE CASCADE,version INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS admin_session_user ON admin_sessions(user_id);
CREATE TABLE IF NOT EXISTS staff_invites(hash TEXT PRIMARY KEY,user_id TEXT NOT NULL UNIQUE REFERENCES admin_identities ON DELETE CASCADE,expires INTEGER NOT NULL);
