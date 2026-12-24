import type { Migration } from "./migrations.ts";

export const chatSocialMigrations: Migration[] = [{ id: "017-chat-social", sql: `
CREATE TABLE wg_chat_preferences (
  uid bigint PRIMARY KEY REFERENCES wg_public_profiles(uid) ON DELETE CASCADE,
  direct boolean NOT NULL DEFAULT true,
  invites boolean NOT NULL DEFAULT true
);
ALTER TABLE wg_chat_members ADD COLUMN muted boolean NOT NULL DEFAULT false,
  ADD COLUMN activity timestamptz NOT NULL DEFAULT now();
UPDATE wg_chat_members m SET activity=t.updated FROM wg_chat_threads t WHERE t.id=m.thread;

-- 引用只保存同一会话内的序号，原消息被撤回或不可见时没有副本。
ALTER TABLE wg_chat_messages ADD COLUMN reply_seq bigint CHECK(reply_seq>0 AND reply_seq<seq),
  ADD COLUMN poll_options jsonb CHECK(jsonb_array_length(poll_options) BETWEEN 2 AND 8),
  ADD COLUMN poll_closed boolean NOT NULL DEFAULT false,
  ADD COLUMN moderated boolean NOT NULL DEFAULT false;

CREATE TABLE wg_chat_reactions (
  thread uuid NOT NULL, seq bigint NOT NULL,
  uid bigint REFERENCES wg_public_profiles(uid) ON DELETE CASCADE,
  emoji text NOT NULL,
  PRIMARY KEY(thread,seq,uid,emoji),
  FOREIGN KEY(thread,seq) REFERENCES wg_chat_messages(thread,seq) ON DELETE CASCADE
);
CREATE TABLE wg_chat_votes (
  thread uuid NOT NULL, seq bigint NOT NULL,
  uid bigint REFERENCES wg_public_profiles(uid) ON DELETE CASCADE,
  choice integer NOT NULL CHECK(choice BETWEEN 0 AND 7),
  PRIMARY KEY(thread,seq,uid),
  FOREIGN KEY(thread,seq) REFERENCES wg_chat_messages(thread,seq) ON DELETE CASCADE
);

-- 解散群或撤回消息后仍能审核已提交的快照，不存引用原文、其他消息和投票人信息。
CREATE TABLE wg_chat_reports (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  thread uuid NOT NULL, seq bigint NOT NULL,
  reporter bigint NOT NULL REFERENCES wg_public_profiles(uid) ON DELETE CASCADE,
  sender bigint NOT NULL REFERENCES wg_public_profiles(uid) ON DELETE CASCADE,
  body text NOT NULL, poll_options jsonb, sent timestamptz NOT NULL,
  reason text NOT NULL, created timestamptz NOT NULL DEFAULT now(),
  status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','dismissed','removed')),
  resolution text, reviewer bigint REFERENCES wg_public_profiles(uid) ON DELETE SET NULL,
  reviewed timestamptz,
  UNIQUE(reporter,thread,seq), CHECK(reporter<>sender)
);
CREATE INDEX wg_chat_report_mine ON wg_chat_reports(reporter,id DESC);
CREATE INDEX wg_chat_report_pending ON wg_chat_reports(id DESC) WHERE status='pending';
` }];
