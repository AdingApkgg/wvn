-- 只增加正式目录专用的签发、变更快照和幂等回执。回退站点时保留审计。
CREATE TABLE IF NOT EXISTS wvn_live_grants (
  id uuid PRIMARY KEY,
  secret_hash text UNIQUE NOT NULL,
  account_id text NOT NULL,
  work_id text NOT NULL,
  version_id text NOT NULL,
  release_id uuid NOT NULL,
  recipe text NOT NULL,
  revision integer NOT NULL,
  scopes text[] NOT NULL,
  expires timestamptz NOT NULL,
  revoked timestamptz
);
CREATE INDEX IF NOT EXISTS wvn_live_grants_by_account ON wvn_live_grants(account_id, expires);
CREATE TABLE IF NOT EXISTS wvn_live_releases (
  id uuid PRIMARY KEY,
  account_id text NOT NULL,
  work_id text NOT NULL,
  version_id text NOT NULL,
  artifact text NOT NULL,
  previous_default text,
  previous_recipe text,
  previous_status text NOT NULL CHECK(previous_status IN ('published','hidden')),
  before_recipe text NOT NULL,
  after_recipe text NOT NULL,
  revision integer UNIQUE NOT NULL,
  rolled_back_at integer UNIQUE,
  published_at timestamptz DEFAULT clock_timestamp() NOT NULL
);
CREATE INDEX IF NOT EXISTS wvn_live_heads ON wvn_live_releases(work_id,revision DESC);
CREATE TABLE IF NOT EXISTS wvn_live_operations (
  principal uuid NOT NULL REFERENCES wvn_live_grants(id),
  request_key text NOT NULL,
  fingerprint text NOT NULL,
  action text NOT NULL,
  result jsonb NOT NULL,
  created_at timestamptz DEFAULT clock_timestamp() NOT NULL,
  PRIMARY KEY(principal,request_key)
);
