CREATE SCHEMA IF NOT EXISTS wvn_machine;
SET search_path TO wvn_machine;
CREATE TABLE IF NOT EXISTS principals (
 id uuid PRIMARY KEY, subject text NOT NULL, audience text NOT NULL CHECK (audience IN ('partner','admin')),
 scopes text[] NOT NULL, secret_hash text NOT NULL UNIQUE, expires timestamptz NOT NULL, revoked timestamptz
);
-- 原有 operator 令牌的绑定字段为 NULL。站内管理员的令牌固定到签发时的登记源。
ALTER TABLE principals
 ADD COLUMN IF NOT EXISTS dashboard_account text,
 ADD COLUMN IF NOT EXISTS dashboard_work text,
 ADD COLUMN IF NOT EXISTS dashboard_version text,
 ADD COLUMN IF NOT EXISTS dashboard_recipe text;
CREATE INDEX IF NOT EXISTS dashboard_principals ON principals(dashboard_account)
 WHERE dashboard_account IS NOT NULL;
CREATE TABLE IF NOT EXISTS sources (
 work text PRIMARY KEY, recipe text NOT NULL, version text NOT NULL UNIQUE, title text NOT NULL,
 claim uuid UNIQUE, owner text, until_at timestamptz
);
CREATE TABLE IF NOT EXISTS releases (
 id uuid PRIMARY KEY, work text NOT NULL REFERENCES sources(work), owner text NOT NULL, version text NOT NULL,
 conversion uuid UNIQUE NOT NULL, artifact text NOT NULL, manifest text NOT NULL, status text NOT NULL,
 revision integer NOT NULL, previous uuid, validation jsonb, verification jsonb, published_revision integer
);
CREATE TABLE IF NOT EXISTS jobs (
 id uuid PRIMARY KEY, kind text NOT NULL, work text NOT NULL REFERENCES sources(work),
 principal uuid NOT NULL REFERENCES principals(id), owner text NOT NULL, claim uuid,
 release uuid REFERENCES releases(id), status text NOT NULL, submitted timestamptz NOT NULL DEFAULT now(),
 started timestamptz, lease timestamptz, finished timestamptz, result jsonb, error text,
 request jsonb NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS one_active ON jobs(work) WHERE status IN ('queued','running','verifying');
CREATE TABLE IF NOT EXISTS catalog (
 singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton), revision integer NOT NULL, body bytea NOT NULL,
 heads jsonb NOT NULL, pending uuid
);
CREATE TABLE IF NOT EXISTS idempotency (
 subject text NOT NULL, key text NOT NULL, fingerprint text NOT NULL, result jsonb NOT NULL,
 PRIMARY KEY(subject,key)
);
CREATE TABLE IF NOT EXISTS audit (
 seq bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, at timestamptz NOT NULL DEFAULT clock_timestamp(),
 principal uuid, action text NOT NULL, details jsonb NOT NULL
);
CREATE TABLE IF NOT EXISTS manifests (digest text PRIMARY KEY, body bytea NOT NULL);
CREATE UNIQUE INDEX IF NOT EXISTS reserved_version ON releases(version) WHERE status NOT IN ('failed','rolled-back','stopped');
ALTER TABLE releases ADD COLUMN IF NOT EXISTS previous_body bytea;
