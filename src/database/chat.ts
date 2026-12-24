import type { Migration } from "./migrations.ts";

export const chatMigrations: Migration[] = [{ id: "015-reader-chat", sql: `
CREATE TABLE wg_chat_threads (
  id uuid PRIMARY KEY,
  owner_uid bigint NOT NULL REFERENCES wg_public_profiles(uid) ON DELETE CASCADE,
  peer_uid bigint REFERENCES wg_public_profiles(uid) ON DELETE CASCADE,
  title text, client_id uuid,
  seq bigint NOT NULL DEFAULT 0,
  updated timestamptz NOT NULL DEFAULT now(),
  CHECK ((peer_uid IS NULL AND title IS NOT NULL AND client_id IS NOT NULL)
      OR (peer_uid IS NOT NULL AND peer_uid<>owner_uid AND title IS NULL AND client_id IS NULL)),
  UNIQUE(owner_uid, client_id)
);
CREATE UNIQUE INDEX wg_chat_pair ON wg_chat_threads
  (least(owner_uid,peer_uid),greatest(owner_uid,peer_uid)) WHERE peer_uid IS NOT NULL;
CREATE TABLE wg_chat_members (
  thread uuid REFERENCES wg_chat_threads ON DELETE CASCADE,
  uid bigint REFERENCES wg_public_profiles(uid) ON DELETE CASCADE,
  status text NOT NULL CHECK(status IN ('joined','invited','declined','left')),
  since_seq bigint NOT NULL DEFAULT 0,
  read_seq bigint NOT NULL DEFAULT 0,
  PRIMARY KEY(thread,uid)
);
CREATE INDEX wg_chat_inbox ON wg_chat_members(uid,status);
CREATE TABLE wg_chat_messages (
  thread uuid REFERENCES wg_chat_threads ON DELETE CASCADE,
  seq bigint NOT NULL,
  sender bigint NOT NULL REFERENCES wg_public_profiles(uid) ON DELETE CASCADE,
  nonce uuid NOT NULL,
  body text CHECK(char_length(body) BETWEEN 1 AND 2000),
  spoiler boolean NOT NULL,
  sent timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(thread,seq),
  UNIQUE(thread,sender,nonce)
);
CREATE TABLE wg_chat_limits (
  uid bigint REFERENCES wg_public_profiles(uid) ON DELETE CASCADE,
  category text NOT NULL, period timestamptz NOT NULL, used integer NOT NULL,
  PRIMARY KEY(uid,category)
);
` }];
