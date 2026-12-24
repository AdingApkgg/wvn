import type { ChatPrivacy, ChatPrivacyAction, ChatReport, ChatReportScope, ChatReview } from "../api/contracts/chat.ts";
import { enforceLimit } from "../community/base.server.ts";
import type { PgDatabase } from "../database/postgres.ts";
import { AccountError } from "./errors.server.ts";
import { validUid } from "./profiles.server.ts";

export function unavailable(): never { throw new AccountError(404, "CHAT_UNAVAILABLE"); }
export function conflict(): never { throw new AccountError(409, "CHAT_CONFLICT"); }

export function validateText(value: string, multiline = false) {
  const plain = multiline ? value.replace(/\n/g, "") : value;
  if (!plain.replace(/[\s\p{Cf}]/gu, "") || /[\p{Cc}\p{Cs}\u202a-\u202e\u2066-\u2069]/u.test(plain))
    throw new AccountError(400, "CHAT_INVALID");
}

// 只传静态 SQL 列名或参数占位符，所有用户输入均走绑定参数。
export function visibleTo(a: string, b: string) {
  return `NOT EXISTS (SELECT 1 FROM wg_social_blocks x WHERE
    (x.owner=${a} AND x.target=${b}) OR (x.owner=${b} AND x.target=${a}))`;
}

// 私聊和邀请使用与偏好变更相同的锁顺序，等待并发屏蔽提交后再读取设置。
export async function lockPair(db: PgDatabase, me: string, uid: string, exclusive = false) {
  if (!validUid(uid) || uid === me) unavailable();
  if ((await db.prepare(`SELECT 1 FROM wg_public_profiles WHERE uid IN ($1,$2) ORDER BY uid
    FOR ${exclusive ? "NO KEY UPDATE" : "SHARE"}`).all(me, uid)).length !== 2) unavailable();
}

export async function eraseMessage(db: PgDatabase, id: string, seq: number, moderated: boolean) {
  await db.prepare(`UPDATE wg_chat_messages SET body=NULL, spoiler=false, reply_seq=NULL,
    poll_options=NULL,poll_closed=false,moderated=$3 WHERE thread=$1 AND seq=$2`).run(id, seq, moderated);
  await db.prepare("DELETE FROM wg_chat_reactions WHERE thread=$1 AND seq=$2").run(id, seq);
  await db.prepare("DELETE FROM wg_chat_votes WHERE thread=$1 AND seq=$2").run(id, seq);
}

// 静音只抑制提醒。表情和投票变更也不能通知看不到原消息的成员。
export async function subscribers(db: PgDatabase, id: string, actor: string, seq?: number, sender?: string, clear = false) {
  const rows = await db.prepare(`SELECT m.uid::text AS uid FROM wg_chat_members m
    WHERE m.thread=$1 AND m.status='joined' AND (NOT m.muted OR $5::boolean)
      AND ($3::bigint IS NULL OR m.since_seq<$3)
      AND ${visibleTo("m.uid", "$2")} AND ${visibleTo("m.uid", "$4")}`)
    .all(id, actor, seq ?? null, sender ?? actor, clear);
  return rows.map(r => String(r.uid));
}

export class ChatSafety {
  constructor(private readonly db: PgDatabase) {}

  async privacy(me: string): Promise<ChatPrivacy> {
    const prefs = await this.db.prepare("SELECT direct,invites FROM wg_chat_preferences WHERE uid=$1").get(me);
    const rows = await this.db.prepare(`SELECT b.target::text AS uid,u.name FROM wg_social_blocks b
      JOIN wg_public_profiles p ON p.uid=b.target JOIN "user" u ON u.id=p.user_id
      WHERE b.owner=$1 ORDER BY b.created DESC,b.target`).all(me);
    return { direct: prefs?.direct ?? true, invites: prefs?.invites ?? true, blocked: rows.map(r => ({uid:r.uid,name:r.name})) };
  }

  async configure(me: string, input: ChatPrivacyAction) {
    return this.db.transaction(async () => {
      await enforceLimit(this.db, me, "chat-preferences", 30);
      const notify = [me];
      if (input.action === "preferences") {
        await this.db.prepare("SELECT 1 FROM wg_public_profiles WHERE uid=$1 FOR NO KEY UPDATE").get(me);
        await this.db.prepare(`INSERT INTO wg_chat_preferences(uid,direct,invites) VALUES ($1,COALESCE($2::boolean,true),COALESCE($3::boolean,true))
          ON CONFLICT(uid) DO UPDATE SET direct=COALESCE($2,wg_chat_preferences.direct),invites=COALESCE($3,wg_chat_preferences.invites)`)
          .run(me, input.direct ?? null, input.invites ?? null);
      } else {
        if (!validUid(input.uid) || input.uid===me) unavailable();
        if (!input.blocked && !await this.db.prepare("SELECT 1 FROM wg_social_blocks WHERE owner=$1 AND target=$2").get(me,input.uid))
          return {prefs:await this.privacy(me),notify:[]};
        await lockPair(this.db, me, input.uid, true);
        if (input.blocked) {
          // 未公开主页的发起者仍可从邀请或同群消息中屏蔽。不允许用屏蔽列表枚举其他私有账号。
          const known = await this.db.prepare(`SELECT 1 FROM wg_public_profiles p WHERE p.uid=$2 AND
            (p.published OR EXISTS (
              SELECT 1 FROM wg_chat_members m JOIN wg_chat_threads t ON t.id=m.thread
              WHERE m.uid=$1 AND (t.owner_uid=p.uid OR (m.status='joined' AND (
                EXISTS (SELECT 1 FROM wg_chat_members b WHERE b.thread=m.thread AND b.uid=p.uid AND b.status='joined')
                OR EXISTS (SELECT 1 FROM wg_chat_messages s WHERE s.thread=m.thread AND s.sender=p.uid AND s.seq>m.since_seq)
              )))) OR EXISTS (SELECT 1 FROM wg_social_blocks WHERE owner=$1 AND target=$2))`).get(me, input.uid);
          if (!known) unavailable();
        }
        const result = input.blocked
          ? await this.db.prepare("INSERT INTO wg_social_blocks(owner,target) VALUES($1,$2) ON CONFLICT DO NOTHING").run(me,input.uid)
          : await this.db.prepare("DELETE FROM wg_social_blocks WHERE owner=$1 AND target=$2").run(me,input.uid);
        // 双方的现有窗口需要清除不可见正文，重复请求不再次唤醒。
        if (result.changes && await this.db.prepare(`SELECT 1 FROM wg_chat_members m
          JOIN wg_chat_members b USING(thread) WHERE m.uid=$1 AND b.uid=$2
          AND m.status IN ('joined','invited') AND b.status IN ('joined','invited') LIMIT 1`).get(me,input.uid)) {
          notify.push(input.uid);
        }
      }
      return { prefs: await this.privacy(me), notify };
    });
  }

  async reports(me: string, scope: ChatReportScope, before?: number) {
    const mine = scope === "mine";
    const filter = mine ? "reporter=$2" : scope === "pending" ? "status='pending'" : "status<>'pending'";
    const rows = await this.db.prepare(`SELECT id,sender::text AS sender,reason,created,status,resolution,reviewed
      ${mine ? "" : ",body,poll_options,sent,reviewer::text AS reviewer"}
      FROM wg_chat_reports WHERE ($1::bigint IS NULL OR id<$1) AND ${filter} ORDER BY id DESC LIMIT 21`)
      .all(before ?? null, ...(mine ? [me] : []));
    const items: ChatReport[] = rows.slice(0,20).map(r => ({
      id:r.id, sender:r.sender, reason:r.reason, created:r.created.getTime(), status:r.status,
      resolution:r.resolution, reviewed:r.reviewed?.getTime() ?? null,
      evidence: mine ? null : {body:r.body, options:r.poll_options, sent:r.sent.getTime(), reviewer:r.reviewer},
    }));
    return {items, more:rows.length>20};
  }

  // 调用者在 wvn:admin-roles 事务锁内复核管理员身份。报告不会授予读取会话的能力。
  async review(me: string, input: ChatReview) {
    validateText(input.resolution, true);
    const row = await this.db.prepare(`SELECT thread,seq,status,resolution,sender::text AS sender,reporter::text AS reporter
      FROM wg_chat_reports WHERE id=$1 FOR UPDATE`).get(input.report);
    if (!row) unavailable();
    if (row.sender === me || row.reporter === me) throw new AccountError(403,"CHAT_REVIEW_CONFLICT");
    if (row.status !== "pending") {
      if (row.status === input.status && row.resolution === input.resolution) return [];
      conflict();
    }
    const notify: string[] = [row.reporter];
    if (input.status === "removed") {
      const thread = await this.db.prepare("SELECT 1 FROM wg_chat_threads WHERE id=$1 FOR UPDATE").get(row.thread);
      if (thread) {
        await eraseMessage(this.db,row.thread,row.seq,true);
        notify.push(...await subscribers(this.db,row.thread,row.sender,row.seq,row.sender,true));
      }
    }
    await this.db.prepare(`UPDATE wg_chat_reports SET status=$2,resolution=$3,reviewer=$4,reviewed=now() WHERE id=$1`)
      .run(input.report,input.status,input.resolution,me);
    return notify;
  }
}
