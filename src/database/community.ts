import type { Migration } from "./migrations.ts";

export const communityMigrations:Migration[]=[{id:"016-community",sql:`
CREATE TABLE wg_social_blocks (
 owner bigint REFERENCES wg_public_profiles(uid) ON DELETE CASCADE,
 target bigint REFERENCES wg_public_profiles(uid) ON DELETE CASCADE,
 created timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(owner,target), CHECK(owner<>target)
);
CREATE INDEX wg_social_block_target ON wg_social_blocks(target,owner);
CREATE TABLE wg_social_limits (
 uid bigint REFERENCES wg_public_profiles(uid) ON DELETE CASCADE,
 kind text,period timestamptz NOT NULL,hits integer NOT NULL,PRIMARY KEY(uid,kind)
);
CREATE TABLE wg_book_lists (
 id uuid PRIMARY KEY, owner bigint NOT NULL REFERENCES wg_public_profiles(uid) ON DELETE CASCADE,
 title text NOT NULL, intro text NOT NULL, published boolean NOT NULL DEFAULT false,
 updated timestamptz NOT NULL DEFAULT now(), revision integer NOT NULL DEFAULT 1
);
CREATE INDEX wg_book_list_owner ON wg_book_lists(owner,updated DESC);
CREATE TABLE wg_book_picks (
 list_id uuid REFERENCES wg_book_lists(id) ON DELETE CASCADE, work text,
 position smallint NOT NULL, note text NOT NULL, PRIMARY KEY(list_id,work), UNIQUE(list_id,position)
);
CREATE INDEX wg_book_work ON wg_book_picks(work);
CREATE TABLE wg_book_stars (
 list_id uuid REFERENCES wg_book_lists(id) ON DELETE CASCADE,
 uid bigint REFERENCES wg_public_profiles(uid) ON DELETE CASCADE,
 created timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(list_id,uid)
);
CREATE TABLE wg_community_updates (
 uid bigint REFERENCES wg_public_profiles(uid) ON DELETE CASCADE, work text,
 seen jsonb NOT NULL, created timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(uid,work)
);
CREATE TABLE wg_community_checkins (
 uid bigint REFERENCES wg_public_profiles(uid) ON DELETE CASCADE,
 day date NOT NULL, PRIMARY KEY(uid,day)
);
CREATE TABLE wg_reader_board (
 uid bigint PRIMARY KEY REFERENCES wg_public_profiles(uid) ON DELETE CASCADE,
 joined timestamptz NOT NULL DEFAULT now()
);
`}];
