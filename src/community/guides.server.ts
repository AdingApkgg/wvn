import { randomUUID } from "node:crypto";
import { AccountError } from "../accounts/errors.server.ts";
import type { AccountService } from "../accounts/service.server.ts";
import { guideAction, guidesContract, type GuideAction, type GuideView } from "../api/contracts/guides.ts";
import { registerJsonRoute } from "../api/route.server.ts";
import type { PgDatabase } from "../database/postgres.ts";
import { communityActor, enforceLimit, isBlocked } from "./base.server.ts";

type Actor = Awaited<ReturnType<typeof communityActor>>;
type Submission = Extract<GuideAction,{action:"submit"}>;
const missing = (): never => {throw new AccountError(404,"GUIDE_UNAVAILABLE")};
const conflict = (): never => {throw new AccountError(409,"COMMUNITY_CONFLICT")};
function checkVersion(actor:Actor, work:string, version:string|null) {
  const item = actor.works.find(w => w.id === work);
  if (!item || (version !== null && !item.versions.some(v => v.id === version))) missing();
}

// 只从已生效的修订取正文。初稿作者与当前修订人必须都对读者可见。
const visible = `FROM wg_guide_entries e
  JOIN wg_guide_revisions r ON r.entry=e.id AND r.revision=e.revision
  JOIN wg_public_profiles p ON p.uid=e.author AND p.published
  JOIN wg_public_profiles editor ON editor.uid=r.author AND editor.published
  JOIN "user" u ON u.id=p.user_id
  WHERE e.kind='guide' AND e.published AND e.work=$1 AND e.version=$2
  AND NOT EXISTS (SELECT 1 FROM wg_social_blocks b WHERE
    (b.owner=$3 AND b.target IN(e.author,r.author)) OR (b.target=$3 AND b.owner IN(e.author,r.author)))`;
const columns = `e.id, e.author::text AS author, e.revision, u.name, r.data->>'title' AS title`;

async function read(db:PgDatabase, actor:Actor, work:string, version:string, guide:string|undefined, page:number) {
  checkVersion(actor,work,version);
  const args = [work,version,actor.uid];
  const list = await db.prepare(`WITH visible AS (SELECT ${columns},e.updated ${visible}),
    slice AS (SELECT * FROM visible ORDER BY updated DESC,id LIMIT 20 OFFSET $4)
    SELECT (SELECT count(*) FROM visible) AS total,s.* FROM (VALUES (1)) x(i)
    LEFT JOIN slice s ON true ORDER BY s.updated DESC,s.id`).all(...args,(page-1)*20);
  const guides = list.filter(row => row.id).map(({id,title,name,author,revision}) => ({id,title,name,author,revision}));
  const id = guide ?? guides[0]?.id;
  const selected = id ? (await db.prepare(`SELECT ${columns},r.data AS content ${visible} AND e.id=$4`)
    .get<NonNullable<GuideView["selected"]>>(...args,id) ?? missing()) : null;
  // 采纳后的作品资料是管理员维护的公共注释，不公开纠错人的身份或提交说明。
  const fields = await db.prepare(`SELECT e.kind,e.revision,COALESCE(r.data->'values','[]'::jsonb) AS values
    FROM wg_guide_entries e JOIN wg_guide_revisions r ON r.entry=e.id AND r.revision=e.revision
    WHERE e.kind<>'guide' AND e.work=$1 AND (e.version IS NULL OR e.version=$2)`)
    .all<GuideView["fields"][number]>(work,version);
  return {published:actor.published,total:list[0].total,guides,selected,fields};
}

async function submit(db:PgDatabase, actor:Actor, body:Submission) {
  const {uid} = actor;
  if (!actor.published) throw new AccountError(403,"PROFILE_REQUIRED");
  const {id,work,base,content,note} = body;
  checkVersion(actor,work,body.version);
  const {kind} = content, version = kind === "aliases" ? null : body.version;
  if (kind !== "guide" && body.entry) throw new AccountError(400,"GUIDE_INVALID");
  const json = JSON.stringify(content);
  const previous = await db.prepare(`SELECT r.entry,r.author::text AS uid,r.base,r.note,r.data=$2::jsonb AS same,
    e.work,e.version FROM wg_guide_revisions r JOIN wg_guide_entries e ON e.id=r.entry WHERE r.id=$1`).get(id,json);
  if (previous) {
    if (previous.uid!==uid || previous.work!==work || previous.version!==version || previous.note!==note ||
        previous.base!==base || !previous.same || (body.entry && previous.entry!==body.entry)) conflict();
    return {id,entry:previous.entry};
  }
  let entry = body.entry;
  if (kind === "guide") {
    if (!entry) {
      if (base !== 0) conflict();
      entry = randomUUID();
      await db.prepare("INSERT INTO wg_guide_entries(id,kind,work,version,author) VALUES($1,$2,$3,$4,$5)")
        .run(entry,kind,work,version,uid);
    } else {
      const current = await db.prepare(`SELECT e.revision ${visible} AND e.id=$4 FOR UPDATE OF e`)
        .get(work,version,uid,entry) ?? missing();
      if (base !== current.revision) conflict();
    }
  } else {
    await db.prepare(`INSERT INTO wg_guide_entries(id,kind,work,version) VALUES($1,$2,$3,$4)
      ON CONFLICT DO NOTHING`).run(randomUUID(),kind,work,version);
    const current = await db.prepare(`SELECT id,revision FROM wg_guide_entries WHERE
      work=$1 AND version IS NOT DISTINCT FROM $2 AND kind=$3 FOR UPDATE`).get(work,version,kind) ?? missing();
    if (base !== current.revision || (!base && !content.values.length)) conflict();
    entry = current.id;
  }
  if (await db.prepare(`SELECT 1 FROM wg_guide_revisions WHERE entry=$1 AND data=$2::jsonb
    AND (revision=$3 OR (base=$3 AND author=$4 AND status='pending'))`).get(entry,json,base,uid))
    throw new AccountError(409,"GUIDE_UNCHANGED");
  await db.prepare(`INSERT INTO wg_guide_revisions(id,entry,author,base,data,note,status)
    VALUES($1,$2,$3,$4,$5::jsonb,$6,'pending')`).run(id,entry,uid,base,json,note);
  return {id,entry};
}

async function moderate(db:PgDatabase, actor:Actor, body:Exclude<GuideAction,Submission>) {
  if (!actor.admin) throw new AccountError(403,"ADMIN_REQUIRED");
  const {action,id,base} = body, {uid} = actor;
  const r = await db.prepare(`SELECT r.id,r.entry,r.status,r.base,r.revision,e.revision AS head,
    e.work,e.version,e.kind,e.author::text AS creator,r.author::text AS author
    FROM wg_guide_revisions r JOIN wg_guide_entries e ON e.id=r.entry WHERE r.id=$1 FOR UPDATE OF e,r`).get(id) ?? missing();
  checkVersion(actor,r.work,r.version);
  const entry = r.entry as string;
  async function verifyContributors(editor:string|null, checkCurrent=false) {
    const current=checkCurrent && r.kind==="guide" && r.head
      ? (await db.prepare("SELECT author::text AS uid FROM wg_guide_revisions WHERE entry=$1 AND revision=$2").get(entry,r.head))?.uid??null
      : editor;
    const ids=[...new Set(r.kind==="guide"?[r.creator,current,editor]:[editor])];
    if (!editor||ids.includes(null)||(await db.prepare(
        "SELECT 1 FROM wg_public_profiles WHERE uid=ANY($1::bigint[]) AND published ORDER BY uid FOR SHARE"
      ).all(ids)).length!==ids.length || (r.kind==="guide" && (await isBlocked(db,r.creator,editor) || await isBlocked(db,current,editor))))
      throw new AccountError(409,"GUIDE_AUTHOR_UNAVAILABLE");
  }
  if (action === "reject" || action === "approve") {
    if (r.status !== "pending" || r.base !== base) conflict();
    if (action === "reject") {
      // 旧提案仍可附原因驳回，不会改动已发布的版本。
      await db.prepare(`UPDATE wg_guide_revisions SET status='rejected',reviewer=$2,reason=$3,
        decided=now() WHERE id=$1`).run(id,uid,body.reason);
      return {id,entry};
    }
    if (r.head !== base) conflict();
    await verifyContributors(r.author,true);
    await db.prepare(`UPDATE wg_guide_revisions SET revision=base+1,status='approved',reviewer=$2,
      reason=$3,decided=now() WHERE id=$1`).run(id,uid,body.reason??"");
  } else {
    if (!r.revision || r.head!==base || (action==="undo" ? r.revision!==base : r.revision>=base)) conflict();
    // 回退也是新版本。恢复首版之前的空状态时保留编号，不能让旧提案重新匹配。
    const target = action==="undo" ? r.base : r.revision;
    const saved = await db.prepare(`SELECT author::text AS author,data FROM wg_guide_revisions
      WHERE entry=$1 AND revision=$2`).get(entry,target);
    if (target && !saved) conflict();
    if (r.kind==="guide" && saved?.data!=null) await verifyContributors(saved.author);
    await db.prepare(`INSERT INTO wg_guide_revisions(id,entry,author,base,revision,data,note,status,reviewer,reason,decided)
      VALUES($1,$2,$3,$4,$4+1,$5::jsonb,$6,'rollback',$7,$8,now())`)
      .run(randomUUID(),entry,saved?.author??null,base,saved?.data==null?null:JSON.stringify(saved.data),
        target ? "恢复到第 "+target+" 版" : "撤销首次发布",uid,body.reason);
  }
  await db.prepare(`UPDATE wg_guide_entries e SET revision=r.revision,updated=now(),published=(r.data IS NOT NULL)
    FROM wg_guide_revisions r WHERE r.entry=e.id AND e.id=$1 AND r.revision=$2`).run(entry,base+1);
  return {id,entry};
}

export function mountGuides(service:AccountService) {
  const {app,db} = service;
  registerJsonRoute(app,guidesContract.guidesRead,async c => {
    const actor = await communityActor(service,c);
    return c.json(await read(db,actor,c.req.query("work")!,c.req.query("version")!,
      c.req.query("guide"),Number(c.req.query("page") || 1)));
  });
  registerJsonRoute(app,guidesContract.guidesHistory,async c => {
    const actor = await communityActor(service,c);
    const scope = c.req.query("scope")!, work = c.req.query("work"), version = c.req.query("version");
    const mine = scope==="mine";
    if (!mine && !actor.admin) throw new AccountError(403,"ADMIN_REQUIRED");
    const pairs = actor.works.filter(w => !work || w.id===work).flatMap(w =>
      w.versions.filter(v => !version || v.id===version).map(v => ({work:w.id,version:v.id})));
    // 我的提交只含自己的正文和审核结果。完整差异、审核人及历史仅管理员可见。
    const rows = await db.prepare(`WITH available AS (
      SELECT * FROM jsonb_to_recordset($1::jsonb) AS x(work text,version text)
    ), permitted AS (
      SELECT r.id,r.created FROM wg_guide_revisions r JOIN wg_guide_entries e ON e.id=r.entry
      WHERE EXISTS(SELECT 1 FROM available a WHERE a.work=e.work AND (e.version IS NULL OR a.version=e.version))
      AND (($2='mine' AND r.author=$3 AND r.status<>'rollback') OR ($2='pending' AND r.status='pending')
        OR ($2='history' AND r.status<>'pending'))
    ), slice AS (SELECT id FROM permitted ORDER BY created DESC,id LIMIT 10 OFFSET $4)
    SELECT (SELECT count(*) FROM permitted) AS total,r.id,r.entry,e.kind,e.work,e.version,r.author::text AS author,
      CASE WHEN $2<>'mine' THEN r.reviewer::text END AS reviewer,
      r.base,r.revision,e.revision AS current,r.status,r.created,r.decided,r.note,r.reason,
      CASE WHEN $2<>'mine' THEN old.data END AS before,r.data AS after,
      CASE WHEN $2='history' THEN live.data END AS live
      FROM (VALUES(1)) x(i) LEFT JOIN slice s ON true LEFT JOIN wg_guide_revisions r ON r.id=s.id
      LEFT JOIN wg_guide_entries e ON e.id=r.entry
      LEFT JOIN wg_guide_revisions old ON old.entry=e.id AND old.revision=r.base
      LEFT JOIN wg_guide_revisions live ON live.entry=e.id AND live.revision=e.revision
      ORDER BY r.created DESC,r.id`).all(JSON.stringify(pairs),scope,actor.uid,(Number(c.req.query("page") || 1)-1)*10);
    return c.json({total:rows[0].total,rows:rows.filter(r=>r.id).map(({total,created,decided,...r}) => ({
      ...r,created:created.getTime(),decided:decided?.getTime()??null,
    }))});
  });
  registerJsonRoute(app,guidesContract.guidesChange,async c => {
    const action = guideAction.parse(await c.req.json());
    const actor = await communityActor(service,c);
    const result = await db.transaction(async () => {
      if (action.action==="submit") {
        await enforceLimit(db,actor.uid,"guides",12);
        return submit(db,actor,action);
      }
      if (!await service.admins.isAdmin(actor.userId)) throw new AccountError(403,"ADMIN_REQUIRED");
      await enforceLimit(db,actor.uid,"guides-review",60);
      return moderate(db,actor,action);
    },{lock:action.action==="submit" ? "wvn:guide-request:"+action.id : "wvn:admin-roles"});
    return c.json(result);
  },{invalidCode:"GUIDE_INVALID"});
}
