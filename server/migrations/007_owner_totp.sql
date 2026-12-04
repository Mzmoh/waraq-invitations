CREATE TABLE IF NOT EXISTS owner_factors(
 user_id TEXT PRIMARY KEY REFERENCES admin_identities ON DELETE CASCADE,
 enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN(0,1)),
 secret_ciphertext TEXT,pending_ciphertext TEXT,pending_expires INTEGER,pending_session TEXT,
 last_step INTEGER NOT NULL DEFAULT -1,generation INTEGER NOT NULL DEFAULT 0 CHECK(generation>=0)
);
CREATE TABLE IF NOT EXISTS factor_recovery(user_id TEXT NOT NULL REFERENCES owner_factors ON DELETE CASCADE,hash TEXT NOT NULL,generation INTEGER NOT NULL,PRIMARY KEY(user_id,hash));
CREATE TABLE IF NOT EXISTS factor_challenges(hash TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES admin_identities ON DELETE CASCADE,identity_version INTEGER NOT NULL,generation INTEGER NOT NULL,expires INTEGER NOT NULL,attempts INTEGER NOT NULL DEFAULT 0 CHECK(attempts>=0));
CREATE INDEX IF NOT EXISTS factor_challenge_owner ON factor_challenges(user_id);
CREATE TABLE IF NOT EXISTS factor_sessions(hash TEXT PRIMARY KEY REFERENCES admin_sessions ON DELETE CASCADE,generation INTEGER NOT NULL,method TEXT NOT NULL CHECK(method IN('totp','recovery')),verified_at INTEGER NOT NULL);
