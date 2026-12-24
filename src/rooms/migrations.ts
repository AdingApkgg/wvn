import type { Migration } from '../database/migrations.ts';

export const roomMigrations: Migration[] = [{ id: '005-rooms-postgres', sql: `
CREATE TABLE rooms (
 id text PRIMARY KEY, owner_user_id text NOT NULL, version_id text NOT NULL,
 status text NOT NULL DEFAULT 'open' CHECK(status IN ('open','closed')),
 seq bigint NOT NULL DEFAULT 0 CHECK(seq>=0), state jsonb NOT NULL DEFAULT '{}',
 state_seq bigint NOT NULL DEFAULT 0, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE room_members (
 room_id text NOT NULL REFERENCES rooms(id), user_id text NOT NULL, display_name text NOT NULL,
 active boolean NOT NULL DEFAULT true, banned boolean NOT NULL DEFAULT false,
 joined_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(room_id,user_id)
);
CREATE TABLE room_events (
 room_id text NOT NULL REFERENCES rooms(id), seq bigint NOT NULL,
 actor_user_id text NOT NULL, message_id text, kind text NOT NULL,
 target_user_id text, data jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(room_id,seq), UNIQUE(room_id,actor_user_id,message_id)
);
CREATE INDEX room_members_active ON room_members(user_id,room_id) WHERE active;
` }, {id:'020-room-decisions',sql:`
CREATE TABLE room_polls(
 id uuid PRIMARY KEY, room text NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
 owner text NOT NULL, version text NOT NULL, position bigint NOT NULL, opened bigint NOT NULL,
 question text NOT NULL, choices jsonb NOT NULL, expires timestamptz NOT NULL,
 result integer, status text NOT NULL CHECK(status IN ('open','confirmed','cancelled'))
);
CREATE INDEX room_poll_latest ON room_polls(room,opened DESC);
CREATE TABLE room_ballots(
 poll uuid REFERENCES room_polls(id) ON DELETE CASCADE,
 voter text, choice integer NOT NULL, PRIMARY KEY(poll,voter)
);
`}, {id:'021-room-poll-tally',sql:`
ALTER TABLE room_polls ADD COLUMN final_counts jsonb;
-- 只在截止后的首次成员变化时固化票数。成员更新和账号注销都先持有房间行锁。
CREATE FUNCTION room_freeze_tally() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE room_polls p SET final_counts=(
    SELECT jsonb_agg((
      SELECT count(*) FROM room_ballots b JOIN room_members m ON m.room_id=p.room AND m.user_id=b.voter
        WHERE b.poll=p.id AND b.choice=i AND m.active AND NOT m.banned
    ) ORDER BY i) FROM generate_series(0,jsonb_array_length(p.choices)-1) opts(i)
  ) WHERE p.room=OLD.room_id AND p.status='open' AND p.final_counts IS NULL AND p.expires<=clock_timestamp();
  IF TG_OP='DELETE' THEN
    DELETE FROM room_ballots b USING room_polls p WHERE p.room=OLD.room_id AND b.poll=p.id AND b.voter=OLD.user_id;
    DELETE FROM room_polls WHERE room=OLD.room_id AND owner=OLD.user_id;
    -- 投票确认也会推进 state_seq，但不改变最后一次位置上报的作者。
    UPDATE rooms SET state='{}'::jsonb,seq=seq+1,state_seq=seq+1 WHERE id=OLD.room_id AND OLD.user_id=
      (SELECT actor_user_id FROM room_events WHERE room_id=OLD.room_id AND kind='state' ORDER BY seq DESC LIMIT 1);
    IF FOUND THEN
      UPDATE room_polls SET status='cancelled' WHERE room=OLD.room_id AND status='open';
      -- WS 按序号增量同步。补一条匿名位置事件，让已连接成员和重连成员都能清除旧位置。
      INSERT INTO room_events(room_id,seq,actor_user_id,kind,data)
        SELECT id,seq,'deleted','state','{}'::jsonb FROM rooms WHERE id=OLD.room_id;
    END IF;
    RETURN OLD;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER room_members_before_change BEFORE UPDATE OF active,banned OR DELETE ON room_members
  FOR EACH ROW EXECUTE FUNCTION room_freeze_tally();
`}];
