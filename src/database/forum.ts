import type { Migration } from "./migrations.ts";

export const forumMigrations: Migration[] = [{ id: "019-community-forum", sql: `
CREATE TABLE wg_forum_posts (
  id uuid PRIMARY KEY,
  uid bigint NOT NULL REFERENCES wg_public_profiles(uid) ON DELETE CASCADE,
  nonce uuid NOT NULL, UNIQUE(uid,nonce),
  root uuid REFERENCES wg_forum_posts(id) ON DELETE CASCADE,
  quoted uuid REFERENCES wg_forum_posts(id) ON DELETE SET NULL,
  work text, title text, body text NOT NULL, spoiler boolean NOT NULL,
  created timestamptz NOT NULL DEFAULT now(), updated timestamptz NOT NULL DEFAULT now(),
  revision integer NOT NULL DEFAULT 1,
  deleted boolean NOT NULL DEFAULT false, hidden boolean NOT NULL DEFAULT false,
  CHECK ((root IS NULL AND title IS NOT NULL AND quoted IS NULL) OR
         (root IS NOT NULL AND root<>id AND title IS NULL))
);
CREATE INDEX wg_forum_thread ON wg_forum_posts(root,created,id) WHERE NOT hidden AND NOT deleted;
CREATE INDEX wg_forum_work ON wg_forum_posts(work,created DESC) WHERE root IS NULL;
CREATE INDEX wg_forum_author ON wg_forum_posts(uid,created DESC);
CREATE INDEX wg_forum_quotes ON wg_forum_posts(quoted) WHERE quoted IS NOT NULL;
CREATE TABLE wg_forum_likes (
  post uuid REFERENCES wg_forum_posts(id) ON DELETE CASCADE,
  uid bigint REFERENCES wg_public_profiles(uid) ON DELETE CASCADE,
  created timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(post,uid)
);
CREATE INDEX wg_forum_liker ON wg_forum_likes(uid);
CREATE TABLE wg_forum_follows (
  owner bigint REFERENCES wg_public_profiles(uid) ON DELETE CASCADE,
  target bigint REFERENCES wg_public_profiles(uid) ON DELETE CASCADE,
  created timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(owner,target), CHECK(owner<>target)
);
CREATE INDEX wg_forum_followed ON wg_forum_follows(target);
-- 自填的游玩状态只对本人可见。不给社区查询拼接书架、游戏历史或存档。
CREATE TABLE wg_forum_progress (
  uid bigint REFERENCES wg_public_profiles(uid) ON DELETE CASCADE,
  work text, status text NOT NULL CHECK(status IN ('wanted','playing','paused','cleared','completed','dropped')),
  PRIMARY KEY(uid,work)
);
CREATE TABLE wg_forum_reviews (
  id uuid PRIMARY KEY,
  uid bigint NOT NULL REFERENCES wg_public_profiles(uid) ON DELETE CASCADE,
  work text NOT NULL, UNIQUE(uid,work),
  score smallint CHECK(score BETWEEN 1 AND 10), recommended boolean,
  body text NOT NULL, spoiler boolean NOT NULL,
  created timestamptz NOT NULL DEFAULT now(), updated timestamptz NOT NULL DEFAULT now(),
  revision integer NOT NULL DEFAULT 1,
  deleted boolean NOT NULL DEFAULT false, hidden boolean NOT NULL DEFAULT false,
  CHECK (deleted OR (score IS NOT NULL AND recommended IS NOT NULL))
);
CREATE INDEX wg_forum_review_work ON wg_forum_reviews(work,created DESC) WHERE NOT hidden AND NOT deleted;
-- 举报只保存所选版本的快照。帖子中的引用和作者私人状态都不进入证据。
CREATE TABLE wg_forum_reports (
  id uuid PRIMARY KEY, reporter bigint NOT NULL REFERENCES wg_public_profiles(uid) ON DELETE CASCADE,
  author bigint NOT NULL REFERENCES wg_public_profiles(uid) ON DELETE CASCADE,
  kind text NOT NULL CHECK(kind IN ('post','review')), target uuid NOT NULL, revision integer NOT NULL,
  work text, evidence jsonb NOT NULL, reason text NOT NULL, created timestamptz NOT NULL DEFAULT now(),
  status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','dismissed','removed')),
  resolution text, reviewer bigint REFERENCES wg_public_profiles(uid) ON DELETE SET NULL, reviewed timestamptz,
  UNIQUE(reporter,kind,target,revision), CHECK(reporter<>author)
);
CREATE INDEX wg_forum_pending ON wg_forum_reports(status,created);
CREATE INDEX wg_forum_report_author ON wg_forum_reports(author);
` }];
