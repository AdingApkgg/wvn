import { z } from 'zod';
import { randomUUID } from 'node:crypto';
import type { PgDatabase } from '../database/postgres.ts';

export type RoomActor = { userId: string; sessionId: string; displayName: string; authVersion?: number };
export type RoomEvent = { seq: number; id: string | null; actor: string; kind: string; target: string | null; data: unknown };
export class RoomError extends Error {
  constructor(readonly status: number, readonly code: string) { super(code); }
}
const fail = (status: number, code: string): never => { throw new RoomError(status, code); };
export function identifier(value: unknown) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(value)) fail(400, 'invalid_identifier');
  return value as string;
}
function event(row: any): RoomEvent {
  return { seq: row.seq, id: row.message_id, actor: row.actor_user_id, kind: row.kind, target: row.target_user_id, data: row.data };
}
function canonical(value: any): string {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object') return '{' + Object.keys(value).sort().map(k => JSON.stringify(k) + ':' + canonical(value[k])).join(',') + '}';
  return JSON.stringify(value);
}

/** 房间行锁串行化成员变更及序号；进程内连接表不参与权限判断。 */
const label=z.string().trim().min(1).max(100).refine(v=>!/[\p{Cc}\p{Cf}\p{Cs}]/u.test(v));
const anchor={version:z.string().max(128),position:z.number().int().nonnegative().safe()};
const ballot={...anchor,poll:z.string().uuid()};
const decision=z.discriminatedUnion("action",[
  z.object({...anchor,action:z.literal("chat"),messageId:z.string().uuid(),
    text:z.string().trim().min(1).max(280).refine(v=>!/[\p{Cc}\p{Cf}\p{Cs}]/u.test(v))}).strict(),
  z.object({...anchor,action:z.literal("advance")}).strict(),
  z.object({...anchor,action:z.literal("checkpoint"),label}).strict(),
  z.object({...anchor,action:z.literal("open"),question:label,choices:z.array(label).min(2).max(8),
    duration:z.union([z.literal(60),z.literal(300),z.literal(900)])}).strict(),
  z.object({...ballot,action:z.literal("vote"),choice:z.number().int().nonnegative()}).strict(),
  z.object({...ballot,action:z.literal("confirm"),choice:z.number().int().nonnegative()}).strict(),
  z.object({...ballot,action:z.literal("cancel")}).strict(),
  z.object({...anchor,action:z.literal("transfer"),target:z.string().min(1).max(128)}).strict()
]);

export class RoomStore {
  constructor(readonly db: PgDatabase, readonly isPublishedVersion: (id: string) => Promise<boolean>) {}
  private async room(id: string, lock = false) {
    const row = await this.db.prepare('SELECT * FROM rooms WHERE id=$1' + (lock ? ' FOR UPDATE' : '')).get(identifier(id));
    return row ?? fail(404, 'room_not_found');
  }
  async member(id: string, actor: RoomActor, allowClosed = false) {
    const room = await this.room(id);
    const member = await this.db.prepare('SELECT * FROM room_members WHERE room_id=$1 AND user_id=$2').get(id, actor.userId);
    if (!member?.active || member.banned) fail(403, 'not_a_member');
    if (!allowClosed && room.status !== 'open') fail(410, 'room_closed');
    return room;
  }
  private async append(id: string, actor: RoomActor, kind: string, data: unknown, messageId: string | null = null, target: string | null = null) {
    const updated = await this.db.prepare('UPDATE rooms SET seq=seq+1 WHERE id=$1 RETURNING seq').get(id);
    const row = await this.db.prepare(`INSERT INTO room_events(room_id,seq,actor_user_id,message_id,kind,target_user_id,data)
      VALUES($1,$2,$3,$4,$5,$6,$7::jsonb) RETURNING *`).get(id, updated!.seq, actor.userId, messageId, kind, target, JSON.stringify(data));
    return event(row);
  }
  async create(actor: RoomActor, versionId: unknown) {
    const version = identifier(versionId);
    if (!await this.isPublishedVersion(version)) fail(404, 'version_not_found');
    return this.db.transaction(async () => {
      const id = randomUUID();
      await this.db.prepare('INSERT INTO rooms(id,owner_user_id,version_id) VALUES($1,$2,$3)').run(id, actor.userId, version);
      await this.db.prepare('INSERT INTO room_members(room_id,user_id,display_name) VALUES($1,$2,$3)').run(id, actor.userId, actor.displayName.slice(0,80));
      await this.append(id, actor, 'room.created', { userId: actor.userId });
      return this.snapshot(id, actor);
    });
  }
  async join(id: string, actor: RoomActor, expectedVersion?:unknown) {
    return this.db.transaction(async () => {
      const room = await this.room(id, true);
      if (room.status !== 'open') fail(410, 'room_closed');
      if (expectedVersion !== undefined && expectedVersion !== room.version_id) fail(409, "version_mismatch");
      if (!await this.isPublishedVersion(room.version_id)) fail(404, 'version_not_found');
      const old = await this.db.prepare('SELECT * FROM room_members WHERE room_id=$1 AND user_id=$2').get(id, actor.userId);
      if (old?.banned) fail(403, 'member_banned');
      if (!old?.active) {
        const count = await this.db.prepare('SELECT count(*)::integer AS n FROM room_members WHERE room_id=$1 AND active').get(id);
        if (count!.n >= 8) fail(409, 'room_full');
        await this.db.prepare(`INSERT INTO room_members(room_id,user_id,display_name) VALUES($1,$2,$3)
          ON CONFLICT(room_id,user_id) DO UPDATE SET active=true,display_name=EXCLUDED.display_name,joined_at=now()`)
          .run(id, actor.userId, actor.displayName.slice(0,80));
        await this.append(id, actor, 'member.joined', { userId: actor.userId, displayName: actor.displayName.slice(0,80) });
      }
      return this.snapshot(id, actor);
    });
  }
  async leave(id: string, actor: RoomActor) {
    return this.db.transaction(async () => {
      await this.room(id, true);
      const room = await this.member(id, actor);
      if (room.owner_user_id === actor.userId) fail(409, 'owner_must_close');
      await this.db.prepare('UPDATE room_members SET active=false WHERE room_id=$1 AND user_id=$2').run(id, actor.userId);
      // 暂时退出不计票，但保留选票，重入仍只能选择原来的一项。
      return this.append(id, actor, 'member.left', { userId: actor.userId });
    });
  }
  async kick(id: string, actor: RoomActor, target: unknown) {
    const userId = identifier(target);
    return this.db.transaction(async () => {
      await this.room(id, true);
      const room = await this.member(id, actor);
      if (room.owner_user_id !== actor.userId || userId === actor.userId) fail(403, 'owner_required');
      const result = await this.db.prepare('UPDATE room_members SET active=false,banned=true WHERE room_id=$1 AND user_id=$2 AND active').run(id, userId);
      if (!result.changes) fail(404, 'member_not_found');
      return this.append(id, actor, 'member.kicked', { userId });
    });
  }
  async close(id: string, actor: RoomActor) {
    return this.db.transaction(async () => {
      await this.room(id, true);
      const room = await this.member(id, actor, true);
      if (room.owner_user_id !== actor.userId) fail(403, 'owner_required');
      if (room.status === 'closed') return { closed: true };
      await this.resetPoll(id);
      await this.db.prepare("UPDATE rooms SET status='closed' WHERE id=$1").run(id);
      await this.append(id, actor, 'room.closed', {});
      return { closed: true };
    });
  }
  private async resetPoll(id:string) {
    await this.db.prepare("UPDATE room_polls SET status='cancelled' WHERE room=$1 AND status='open'").run(id);
  }
  private async poll(room:Record<string,any>,actor:RoomActor) {
    const p=await this.db.prepare("SELECT * FROM room_polls WHERE room=$1 ORDER BY opened DESC LIMIT 1").get(room.id);
    if (!p) return null;
    const votes=await this.db.prepare(`SELECT b.choice,count(*) AS n,bool_or(b.voter=$2) AS mine
      FROM room_ballots b JOIN room_members m ON m.user_id=b.voter AND m.room_id=$3
      WHERE b.poll=$1 AND m.active AND NOT m.banned GROUP BY b.choice`).all(p.id,actor.userId,room.id);
    return {id:String(p.id),question:String(p.question),choices:p.choices as string[],result:p.result as number|null,
      expires:p.expires.getTime() as number, position:Number(p.position),
      counts:(p.final_counts as number[]|null)??(p.choices as string[]).map((_,i)=>Number(votes.find(v=>v.choice===i)?.n??0)),
      mine:(votes.find(v=>v.mine)?.choice??null) as number|null,
      status:p.status==="open"&&p.expires.getTime()<=Date.now()?"expired":String(p.status)};
  }

  async decide(id:string,actor:RoomActor,input:unknown){
    const parsed=decision.safeParse(input);
    if(!parsed.success)throw new RoomError(400,"bad_decision");
    const d=parsed.data;
    return this.db.transaction(async()=>{
      await this.room(id,true);
      const room=await this.member(id,actor);
      if(d.version!==room.version_id||d.position!==room.state_seq)fail(409,"stale_position");
      if(!await this.isPublishedVersion(room.version_id))fail(404,"version_not_found");
      if(d.action!=="vote"&&d.action!=="chat"&&room.owner_user_id!==actor.userId)fail(403,"owner_required");
      const poll=await this.poll(room,actor);
      if(d.action==="chat"){
        const previous=await this.db.prepare("SELECT kind,data FROM room_events WHERE room_id=$1 AND actor_user_id=$2 AND message_id=$3").get(id,actor.userId,d.messageId);
        if(previous){
          if(previous.kind!=="chat"||previous.data.text!==d.text)fail(409,"message_id_conflict");
        }else{
          const recent=await this.db.prepare("SELECT 1 FROM room_events WHERE room_id=$1 AND actor_user_id=$2 AND kind='chat' AND created_at>now()-interval '10 seconds' LIMIT 1 OFFSET 7").get(id,actor.userId);
          if(recent)fail(429,"chat_rate_limited");
          await this.append(id,actor,"chat",{text:d.text},d.messageId);
        }
      }else if(d.action==="advance"){
        if(poll?.status==="open"||(poll?.status==="expired"&&poll.counts.some(Boolean)&&Date.now()<poll.expires+120000))fail(409,"poll_active");
        const next=await this.append(id,actor,"reading.advance",{position:d.position,version:d.version,at:Date.now()});
        await this.db.prepare("UPDATE rooms SET state_seq=$2 WHERE id=$1").run(id,next.seq);
      }else if(d.action==="checkpoint"){
        const state={checkpoint:d.label};
        await this.resetPoll(id);
        const event=await this.append(id,actor,"state",state);
        await this.db.prepare("UPDATE rooms SET state=$2::jsonb,state_seq=$3 WHERE id=$1").run(id,JSON.stringify(state),event.seq);
      }else if(d.action==="transfer"){
        const target=await this.db.prepare("SELECT 1 FROM room_members WHERE room_id=$1 AND user_id=$2 AND active AND NOT banned").get(id,d.target);
        if(!target||d.target===actor.userId)fail(400,"invalid_target");
        await this.resetPoll(id);
        await this.db.prepare("UPDATE rooms SET owner_user_id=$2 WHERE id=$1").run(id,d.target);
        await this.append(id,actor,"owner.changed",{userId:d.target});
      }else if(d.action==="open"){
        if(poll?.status==="open")fail(409,"poll_active");
        if(new Set(d.choices).size!==d.choices.length)fail(400,"duplicate_choice");
        await this.resetPoll(id);
        const key=randomUUID(),event=await this.append(id,actor,"poll.opened",{poll:key,position:d.position});
        await this.db.prepare(`INSERT INTO room_polls (id,room,owner,version,position,opened,question,choices,expires,status)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8::jsonb,now()+$9*interval '1 second','open')`)
          .run(key,id,actor.userId,d.version,d.position,event.seq,d.question,JSON.stringify(d.choices),d.duration);
      }else{
        if(!poll||poll.id!==d.poll||poll.position!==d.position||
          (poll.status!=="open"&&!(poll.status==="expired"&&d.action!=="vote"&&Date.now()<poll.expires+120000)))throw new RoomError(409,"stale_poll");
        if(d.action==="cancel"){
          await this.resetPoll(id);
          await this.append(id,actor,"poll.cancelled",{poll:d.poll});
        }else if(d.choice>=poll.choices.length)fail(400,"invalid_choice");
        else if(d.action==="vote"){
          if(poll.mine!==null&&poll.mine!==d.choice)fail(409,"already_voted");
          if(poll.mine===null){
            await this.db.prepare("INSERT INTO room_ballots VALUES($1,$2,$3)").run(d.poll,actor.userId,d.choice);
            await this.append(id,actor,"poll.changed",{poll:d.poll});
          }
        }else{
          if(!poll.counts[d.choice]||poll.counts[d.choice]!==Math.max(...poll.counts))fail(409,"not_leading");
          await this.db.prepare("UPDATE room_polls SET result=$1,status='confirmed',final_counts=$3::jsonb WHERE id=$2").run(d.choice,d.poll,JSON.stringify(poll.counts));
          // 只广播房主确认的剧情决定，不向游戏沙箱注入点击、脚本或存档。
          const result=await this.append(id,actor,"poll.confirmed",{poll:d.poll,version:d.version,
            position:d.position,choice:d.choice,label:poll.choices[d.choice]});
          await this.db.prepare('UPDATE rooms SET state_seq=$2 WHERE id=$1').run(id,result.seq);
        }
      }
      return this.snapshot(id,actor);
    });
  }
  private async joined(id:string,user:string){
    const row=await this.db.prepare("SELECT seq FROM room_events WHERE room_id=$1 AND actor_user_id=$2 AND kind='member.joined' ORDER BY seq DESC LIMIT 1").get(id,user);
    return row?.seq??0;
  }
  async snapshot(id: string, actor: RoomActor) {
    return this.db.transaction(async () => {
      await this.room(id, true);
      const room = await this.member(id, actor, true);
      const members = await this.db.prepare('SELECT user_id AS "userId",display_name AS "displayName" FROM room_members WHERE room_id=$1 AND active ORDER BY joined_at,user_id').all(id);
      const messages=(await this.db.prepare("SELECT seq,actor_user_id AS actor,data->>'text' AS text FROM room_events WHERE room_id=$1 AND kind='chat' AND seq>$2 ORDER BY seq DESC LIMIT 30").all(id,await this.joined(id,actor.userId))).reverse();
      return { id, messages, ownerUserId: room.owner_user_id, versionId: room.version_id, status: room.status, seq: room.seq, state: room.state, stateSeq: room.state_seq, members, poll:await this.poll(room,actor) };
    });
  }
  async sync(id: string, actor: RoomActor, after: number, includeSnapshot = true) {
    if (!Number.isSafeInteger(after) || after < 0) fail(400, 'invalid_sequence');
    return this.db.transaction(async () => {
      await this.room(id, true);
      const room = await this.member(id, actor, true);
      if (after > room.seq) fail(409, 'sequence_ahead');
      const joined=await this.joined(id,actor.userId);
      const rows = await this.db.prepare('SELECT * FROM room_events WHERE room_id=$1 AND seq>$2 ORDER BY seq LIMIT 16').all(id, after);
      return {
        ...(includeSnapshot ? { snapshot: await this.snapshot(id, actor) } : {}),
        events: rows.filter(r=>r.kind!=="chat"||r.seq>joined).filter(r => !r.target_user_id || r.target_user_id === actor.userId || r.actor_user_id === actor.userId).map(event),
        cursor: rows.at(-1)?.seq ?? after, head: room.seq,
      };
    });
  }
  async send(id: string, actor: RoomActor, input: any) {
    const messageId = identifier(input?.id);
    const kind = input?.kind;
    if (!['state','offer','answer','ice'].includes(kind)) fail(400, 'invalid_event');
    const data = input.data ?? {};
    if (Buffer.byteLength(JSON.stringify(data)) > 10_240) fail(413, 'event_too_large');
    const target = kind === 'state' ? null : identifier(input.target);
    return this.db.transaction(async () => {
      await this.room(id, true);
      const room = await this.member(id, actor);
      if (kind === 'state' && room.owner_user_id !== actor.userId) fail(403, 'owner_required');
      if (target) {
        if (target === actor.userId) fail(400, 'invalid_target');
        const member = await this.db.prepare('SELECT active,banned FROM room_members WHERE room_id=$1 AND user_id=$2').get(id, target);
        if (!member?.active || member.banned) fail(403, 'target_not_a_member');
      }
      const previous = await this.db.prepare('SELECT * FROM room_events WHERE room_id=$1 AND actor_user_id=$2 AND message_id=$3').get(id, actor.userId, messageId);
      if (previous) {
        if (previous.kind !== kind || previous.target_user_id !== target || canonical(previous.data) !== canonical(data)) fail(409, 'message_id_conflict');
        return event(previous);
      }
      const result = await this.append(id, actor, kind, data, messageId, target);
      if (kind === 'state') await this.resetPoll(id);
      if (kind === 'state') await this.db.prepare('UPDATE rooms SET state=$2::jsonb,state_seq=$3 WHERE id=$1').run(id, JSON.stringify(data), result.seq);
      return result;
    });
  }
}
