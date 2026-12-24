import type { Migration } from './migrations.ts';
export const notificationMigrations: Migration[] = [{ id: '011-account-notifications', sql: `
CREATE TABLE wg_notification_state(
 owner text PRIMARY KEY REFERENCES "user"(id) ON DELETE CASCADE,
 updates boolean NOT NULL DEFAULT true,moderation boolean NOT NULL DEFAULT true,
 saves boolean NOT NULL DEFAULT true,quota boolean NOT NULL DEFAULT true,
 review_cursor bigint NOT NULL DEFAULT 0,conflict_cursor bigint NOT NULL DEFAULT 0,
 favorite_cursor text NOT NULL DEFAULT '',last_refresh bigint NOT NULL DEFAULT 0,
 catalog_ok boolean NOT NULL DEFAULT false,quota_level integer NOT NULL DEFAULT 0,
 quota_cycle bigint NOT NULL DEFAULT 0,updates_epoch bigint NOT NULL DEFAULT 0,
 updates_since bigint NOT NULL DEFAULT 0,rebuild_versions text NOT NULL DEFAULT '{}'
);
CREATE TABLE wg_notification_baselines(
 owner text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,work_id text NOT NULL,
 subscription text NOT NULL,versions text NOT NULL,epoch bigint NOT NULL DEFAULT 0,PRIMARY KEY(owner,work_id)
);
CREATE TABLE wg_notifications(
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 owner text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,event_key text NOT NULL,
 category text NOT NULL CHECK(category IN('updates','moderation','saves','quota')),
 object_id text NOT NULL,event_type text NOT NULL,work_id text,version_id text,
 versions text NOT NULL DEFAULT '[]',created_at bigint NOT NULL,read_at bigint,
 UNIQUE(owner,event_key)
);
CREATE INDEX wg_notifications_owner_page ON wg_notifications(owner,id DESC);
CREATE INDEX wg_notifications_owner_age ON wg_notifications(owner,created_at);
CREATE INDEX wg_notification_favorites ON wg_work_reactions(user_id,kind,work_id);
CREATE INDEX wg_notification_review_events ON wg_share_audit(share,id);
CREATE INDEX wg_notification_review_owner ON wg_save_shares(owner,id);
CREATE INDEX wg_notification_conflicts ON wg_save_revisions(owner,revision_order) WHERE conflict=1;
` }];
