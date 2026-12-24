import type { Migration } from './migrations.ts';
export const accountInsightMigrations: Migration[] = [{ id: '014-account-insights', sql: `
CREATE TABLE wg_account_activity (
 session_id text PRIMARY KEY REFERENCES session(id) ON DELETE CASCADE,
 user_id text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
 last_active_at bigint NOT NULL
);
CREATE INDEX wg_account_activity_owner ON wg_account_activity(user_id);
CREATE TABLE wg_recovery_confirmations (
 user_id text PRIMARY KEY REFERENCES "user"(id) ON DELETE CASCADE,
 code_group text NOT NULL,
 confirmed_at bigint NOT NULL
);
` }];
