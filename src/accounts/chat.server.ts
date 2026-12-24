import { randomUUID } from "node:crypto";
import type { ChatAction, ChatHistory, ChatMessage, ChatThread } from "../api/contracts/chat.ts";
import { enforceLimit, isBlocked } from "../community/base.server.ts";
import type { PgDatabase } from "../database/postgres.ts";
import { AccountError } from "./errors.server.ts";
import { conflict, eraseMessage, lockPair, subscribers, unavailable, validateText, visibleTo } from "./chat-social.server.ts";

export class ChatStore {
  constructor(private readonly db: PgDatabase) {}

  async inbox(me: string): Promise<ChatThread[]> {
    const rows = await this.db.prepare(`
      SELECT t.id, t.title, t.owner_uid::text AS owner, host.name AS host, peer.name AS peer,
        m.status, other.status AS peer_status, m.activity, m.muted,
        CASE WHEN m.muted THEN 0 ELSE (SELECT count(*) FROM wg_chat_messages s
          WHERE s.thread=t.id AND s.seq>greatest(m.read_seq,m.since_seq)
          AND s.sender<>m.uid AND s.body IS NOT NULL AND m.status='joined' AND ${visibleTo("s.sender","m.uid")}) END AS unread
      FROM wg_chat_members m JOIN wg_chat_threads t ON t.id=m.thread
      JOIN wg_public_profiles p ON p.uid=t.owner_uid JOIN "user" host ON host.id=p.user_id
      LEFT JOIN wg_chat_members other ON other.thread=t.id AND t.peer_uid IS NOT NULL AND other.uid<>m.uid
      LEFT JOIN wg_public_profiles pp ON pp.uid=other.uid LEFT JOIN "user" peer ON peer.id=pp.user_id
      LEFT JOIN wg_chat_preferences prefs ON prefs.uid=m.uid
      WHERE m.uid=$1 AND m.status IN ('invited','joined')
        AND (t.peer_uid IS NULL OR (other.status IN ('joined','invited') AND ${visibleTo("other.uid","m.uid")}))
        AND (m.status<>'invited' OR (${visibleTo("t.owner_uid","m.uid")} AND
          CASE WHEN t.peer_uid IS NULL THEN coalesce(prefs.invites,true) ELSE coalesce(prefs.direct,true) END))
      ORDER BY m.activity DESC,t.id`).all(me);
    return rows.map(r => ({
      id:r.id, group:r.title !== null, title:r.title ?? r.peer, owner:r.owner, ownerName:r.host,
      state:r.status === "invited" ? "invited" : r.peer_status === "invited" ? "waiting" : "joined",
      unread:r.unread, updated:r.activity.getTime(), muted:r.muted,
    }));
  }

  // 同一事务内锁住会话，避免成员退出与取历史交错。引用与正文都要经过本次入群和屏蔽检查。
  async history(me: string, id: string, before?: number): Promise<ChatHistory> {
    return this.db.transaction(async () => {
      const self = await this.db.prepare(`
        SELECT m.since_seq, t.owner_uid::text AS owner, t.peer_uid IS NULL AS is_group FROM wg_chat_threads t
        JOIN wg_chat_members m ON t.id=m.thread
        WHERE t.id=$1 AND m.uid=$2 AND m.status='joined'
          AND (t.peer_uid IS NULL OR EXISTS (SELECT 1 FROM wg_chat_members b
            WHERE b.thread=t.id AND b.uid<>m.uid AND b.status='joined' AND ${visibleTo("m.uid","b.uid")})) FOR SHARE OF t`).get(id,me);
      if (!self) unavailable();
      const members = await this.db.prepare(`
        SELECT m.uid::text AS uid,u.name,m.status,m.read_seq,
          EXISTS(SELECT 1 FROM wg_social_blocks WHERE owner=$3 AND target=m.uid) AS blocked
        FROM wg_chat_members m JOIN wg_public_profiles p USING(uid) JOIN "user" u ON u.id=p.user_id
        WHERE thread=$1 AND (m.status='joined' OR ($2 AND m.status='invited')) ORDER BY m.uid`).all(id,self.owner===me,me);
      const rows = await this.db.prepare(`
        SELECT s.seq,s.sender::text AS sender,u.name,s.body,s.spoiler,s.sent,s.moderated,
          s.sender=$2 AND s.body IS NOT NULL AND s.sent>now()-interval '2 minutes' AS recall,
          s.reply_seq,q.body AS quote,q.spoiler AS quote_spoiler,author.name AS quote_name,
          s.poll_options,s.poll_closed
        FROM wg_chat_messages s JOIN wg_public_profiles p ON p.uid=s.sender JOIN "user" u ON u.id=p.user_id
        LEFT JOIN wg_chat_messages q ON q.thread=s.thread AND q.seq=s.reply_seq AND q.seq>$3
          AND q.body IS NOT NULL AND ${visibleTo("q.sender","$2")}
        LEFT JOIN wg_public_profiles qp ON qp.uid=q.sender LEFT JOIN "user" author ON author.id=qp.user_id
        WHERE s.thread=$1 AND s.seq>$3 AND ($4::bigint IS NULL OR s.seq<$4) AND ${visibleTo("s.sender","$2")}
        ORDER BY s.seq DESC LIMIT 41`).all(id,me,self.since_seq,before ?? null);
      const messages: ChatMessage[] = rows.slice(0,40).reverse().map(r => ({
        seq:r.seq, sender:r.sender, name:r.name, text:r.body, spoiler:r.spoiler, sent:r.sent.getTime(),
        canRecall:r.recall, moderated:r.moderated, reactions:[],
        reply:r.reply_seq ? {seq:r.reply_seq, text:r.quote, name:r.quote_name ?? "", spoiler:r.quote_spoiler ?? false} : null,
        poll:r.poll_options ? {
          closed:r.poll_closed, choice:null, options:r.poll_options.map((label:string) => ({label,votes:0})),
        } : null,
      }));
      const page = new Map(messages.map(m => [m.seq,m]));
      if (messages.length) {
        const reactions = await this.db.prepare(`SELECT r.seq,r.emoji,count(*) AS n,bool_or(r.uid=$2) AS mine
          FROM wg_chat_reactions r WHERE r.thread=$1 AND r.seq=ANY($3::bigint[]) AND ${visibleTo("r.uid","$2")}
          GROUP BY r.seq,r.emoji ORDER BY r.seq,r.emoji`).all(id,me,[...page.keys()]);
        for (const r of reactions) page.get(r.seq)!.reactions.push({emoji:r.emoji,count:r.n,mine:r.mine});
      }
      const polls = messages.filter(m => m.poll).map(m => m.seq);
      if (polls.length) {
        const votes = await this.db.prepare(`SELECT v.seq,v.choice,count(*) AS n,bool_or(v.uid=$2) AS mine
          FROM wg_chat_votes v WHERE v.thread=$1 AND v.seq=ANY($3::bigint[]) AND ${visibleTo("v.uid","$2")}
          GROUP BY v.seq,v.choice`).all(id,me,polls);
        for (const v of votes) {
          const poll = page.get(v.seq)!.poll!;
          poll.options[v.choice].votes=v.n;
          if (v.mine) poll.choice=v.choice;
        }
      }
      return {
        members:members.map(m => ({uid:m.uid,name:m.name,invited:m.status==="invited",blocked:m.blocked,
          read:self.is_group && m.uid!==me ? 0 : m.read_seq})),
        messages, more:rows.length>40,
      };
    });
  }

  private async limit(me: string, category: "invite" | "send") {
    const row = await this.db.prepare(`
      INSERT INTO wg_chat_limits AS l VALUES ($1,$2,date_trunc('minute',now()),1)
      ON CONFLICT(uid,category) DO UPDATE SET period=excluded.period,
        used=CASE WHEN l.period=excluded.period THEN l.used+1 ELSE 1 END
      RETURNING used`).get(me,category);
    if (row!.used > (category === "invite" ? 8 : 45)) throw new AccountError(429, "CHAT_LIMIT");
  }

  private async recipient(me: string, uid: string, group: boolean, published = true) {
    await lockPair(this.db,me,uid);
    if (await isBlocked(this.db,me,uid)) unavailable();
    const row = await this.db.prepare(`SELECT p.published,c.direct,c.invites FROM wg_public_profiles p
      LEFT JOIN wg_chat_preferences c ON c.uid=p.uid WHERE p.uid=$1`).get(uid);
    if (!row || (published && !row.published) || (group ? row.invites : row.direct) === false) unavailable();
  }

  private async message(me: string, id: string, seq: number, since: number) {
    if (seq<=since) conflict();
    const row = await this.db.prepare(`SELECT s.sender::text AS sender,s.body,s.sent,s.poll_closed,s.poll_options,
      s.sent>now()-interval '2 minutes' AS recent FROM wg_chat_messages s
      WHERE s.thread=$1 AND s.seq=$2 AND ${visibleTo("s.sender","$3")}`).get(id,seq,me);
    if (!row) conflict();
    return row;
  }

  async change(me: string, input: ChatAction) {
    return this.db.transaction(async () => {
      const id = "id" in input ? input.id : randomUUID();
      const silent = {id,notify:[] as string[]};
      if (input.action === "direct" || input.action === "create") {
        const peer = input.action === "direct" ? input.uid : null;
        if (peer) await this.recipient(me,peer,false);
        if (input.action === "create") validateText(input.title);
        const created = await this.db.prepare(`INSERT INTO wg_chat_threads(id,owner_uid,peer_uid,title,client_id)
          VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING RETURNING id`).get(id, me, peer,
          input.action === "create" ? input.title : null, input.action === "create" ? input.clientId : null);
        if (!created) {
          const existing = input.action === "create"
            ? await this.db.prepare("SELECT id FROM wg_chat_threads WHERE owner_uid=$1 AND client_id=$2 AND title=$3").get(me,input.clientId,input.title)
            : await this.db.prepare(`SELECT t.id FROM wg_chat_threads t
                WHERE ((owner_uid=$1 AND peer_uid=$2) OR (owner_uid=$2 AND peer_uid=$1))
                AND NOT EXISTS (SELECT 1 FROM wg_chat_members m WHERE m.thread=t.id AND m.status IN ('declined','left'))`).get(me,peer);
          if (!existing) unavailable();
          return {id:String(existing.id), notify:[] as string[]};
        }
        await this.limit(me,"invite");
        await this.db.prepare("INSERT INTO wg_chat_members(thread,uid,status) VALUES ($1,$2,'joined')").run(id,me);
        if (peer) await this.db.prepare("INSERT INTO wg_chat_members(thread,uid,status) VALUES ($1,$2,'invited')").run(id,peer);
        return {id,notify:peer ? [me,peer] : [me]};
      }

      const t = await this.db.prepare("SELECT seq,owner_uid::text AS owner,peer_uid IS NULL AS is_group FROM wg_chat_threads WHERE id=$1 FOR UPDATE").get(id);
      if (!t) unavailable();
      const members = await this.db.prepare(`SELECT uid::text AS uid,status,since_seq FROM wg_chat_members
        WHERE thread=$1 AND status IN ('invited','joined')`).all(id);
      const self = members.find(m => m.uid === me);
      if (!self || (!t.is_group && members.length !== 2)) unavailable();
      if (!t.is_group) {
        const peer = members.find(m => m.uid !== me)!.uid;
        if (input.action==="send" || input.action==="react") await this.recipient(me,peer,false,false);
        else if (await isBlocked(this.db,me,peer)) unavailable();
      }
      const notify: string[] = [];
      if (input.action === "accept" || input.action === "decline") {
        if (self.status !== "invited") conflict();
        if (input.action === "accept") await this.recipient(t.owner,me,t.is_group,false);
        await this.db.prepare("UPDATE wg_chat_members SET status=$3,since_seq=$4,read_seq=$4 WHERE thread=$1 AND uid=$2")
          .run(id,me,input.action === "accept" ? "joined" : "declined",t.seq);
        notify.push(me);
      } else {
        if (self.status !== "joined") unavailable();
        switch (input.action) {
          case "invite":
            if (!t.is_group || t.owner !== me) unavailable();
            if (members.length >= 50) conflict();
            await this.recipient(me,input.uid,true);
            await this.limit(me,"invite");
            if (!(await this.db.prepare(`INSERT INTO wg_chat_members AS m(thread,uid,status) VALUES ($1,$2,'invited')
              ON CONFLICT(thread,uid) DO UPDATE SET status='invited',muted=false WHERE m.status='left'`).run(id,input.uid)).changes) conflict();
            notify.push(input.uid);
            break;
          case "remove":
            if (!t.is_group || t.owner !== me || input.uid === me || !members.some(m=>m.uid===input.uid)) unavailable();
            await this.db.prepare("UPDATE wg_chat_members SET status='left' WHERE thread=$1 AND uid=$2").run(id,input.uid);
            notify.push(input.uid);
            break;
          case "leave":
            if (t.is_group && t.owner === me) conflict();
            await this.db.prepare("UPDATE wg_chat_members SET status='left' WHERE thread=$1 AND uid=$2").run(id,me);
            if (!t.is_group) return {id,notify:members.map(m=>String(m.uid))};
            notify.push(me);
            break;
          case "disband":
            if (!t.is_group || t.owner !== me) unavailable();
            await this.db.prepare("DELETE FROM wg_chat_threads WHERE id=$1").run(id);
            return {id,notify:members.map(m=>String(m.uid))};
          case "mute":
            if (!t.is_group) unavailable();
            await this.db.prepare("UPDATE wg_chat_members SET muted=$3 WHERE thread=$1 AND uid=$2").run(id,me,input.muted);
            return {id,notify:[me]};
          default: {
            if (!t.is_group && members.some(m=>m.status!=="joined")) unavailable();
            if (input.action === "send" || input.action === "poll") {
              const poll = input.action === "poll";
              if (poll && !t.is_group) unavailable();
              const text = poll ? input.question : input.text;
              validateText(text,!poll);
              if (poll) {
                for (const label of input.options) validateText(label);
                if (new Set(input.options).size!==input.options.length) throw new AccountError(400,"CHAT_INVALID");
              }
              const previous = await this.db.prepare("SELECT seq FROM wg_chat_messages WHERE thread=$1 AND sender=$2 AND nonce=$3").get(id,me,input.clientId);
              if (previous) return silent;
              const reply = poll ? undefined : input.replyTo;
              if (reply && !(await this.message(me,id,reply,self.since_seq)).body) conflict();
              await this.limit(me,"send");
              await this.db.prepare(`INSERT INTO wg_chat_messages(thread,seq,sender,nonce,body,spoiler,reply_seq,poll_options)
                VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb)`)
                .run(id,t.seq+1,me,input.clientId,text,input.spoiler,reply ?? null,poll ? JSON.stringify(input.options) : null);
              await this.db.prepare("UPDATE wg_chat_threads SET seq=seq+1 WHERE id=$1").run(id);
            } else {
              const target = await this.message(me,id,input.seq,self.since_seq);
              if (input.action === "read") {
                const result = await this.db.prepare("UPDATE wg_chat_members SET read_seq=$3 WHERE thread=$1 AND uid=$2 AND read_seq<$3").run(id,me,input.seq);
                return {id,notify:result.changes ? (t.is_group ? [me] : members.map(m=>String(m.uid))) : []};
              }
              if (!target.body) conflict();
              switch (input.action) {
                case "recall":
                  if (target.sender!==me || !target.recent) conflict();
                  await eraseMessage(this.db,id,input.seq,false);
                  return {id,notify:await subscribers(this.db,id,me,input.seq,me,true)};
                case "report": {
                  if (target.sender===me) conflict();
                  validateText(input.reason,true);
                  const result = await this.db.prepare(`INSERT INTO wg_chat_reports(thread,seq,reporter,sender,body,poll_options,sent,reason)
                    SELECT thread,seq,$3,sender,body,poll_options,sent,$4 FROM wg_chat_messages WHERE thread=$1 AND seq=$2
                    ON CONFLICT(reporter,thread,seq) DO NOTHING`).run(id,input.seq,me,input.reason);
                  if (result.changes) await enforceLimit(this.db,me,"chat-report",5);
                  return {id,notify:[me]};
                }
                case "react": {
                  const result = input.active
                    ? await this.db.prepare("INSERT INTO wg_chat_reactions VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING").run(id,input.seq,me,input.emoji)
                    : await this.db.prepare("DELETE FROM wg_chat_reactions WHERE thread=$1 AND seq=$2 AND uid=$3 AND emoji=$4").run(id,input.seq,me,input.emoji);
                  if (!result.changes) return silent;
                  await enforceLimit(this.db,me,"chat-reaction",40);
                  break;
                }
                case "vote": {
                  if (!t.is_group || !target.poll_options || input.choice>=target.poll_options.length) conflict();
                  const prior = await this.db.prepare("SELECT choice FROM wg_chat_votes WHERE thread=$1 AND seq=$2 AND uid=$3").get(id,input.seq,me);
                  if (prior?.choice===input.choice) return silent;
                  if (prior || target.poll_closed) conflict();
                  await enforceLimit(this.db,me,"chat-vote",30);
                  await this.db.prepare("INSERT INTO wg_chat_votes VALUES ($1,$2,$3,$4)").run(id,input.seq,me,input.choice);
                  break;
                }
                case "closePoll":
                  if (!t.is_group || !target.poll_options || (me!==t.owner && me!==target.sender)) unavailable();
                  if (target.poll_closed) return silent;
                  await this.db.prepare("UPDATE wg_chat_messages SET poll_closed=true WHERE thread=$1 AND seq=$2").run(id,input.seq);
                  break;
              }
              return {id,notify:await subscribers(this.db,id,me,input.seq,target.sender)};
            }
          }
        }
      }
      notify.push(...await subscribers(this.db,id,me));
      await this.db.prepare("UPDATE wg_chat_threads SET updated=now() WHERE id=$1").run(id);
      await this.db.prepare("UPDATE wg_chat_members SET activity=now() WHERE thread=$1 AND uid=ANY($2::bigint[])").run(id,notify);
      return {id,notify};
    });
  }
}
